import asyncio
import json
import re
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Annotated, cast
from uuid import UUID, uuid4

from anyio import to_thread
from fastapi import APIRouter, HTTPException, Request, WebSocket, WebSocketDisconnect
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    JsonValue,
    ValidationError,
    model_validator,
)
from sqlalchemy import select
from sqlalchemy.orm import Session, sessionmaker, undefer

from sam_api.auth import CurrentIdentity, Database, find_identity
from sam_api.canvas_lists import CanvasList
from sam_api.database import Member, Project, ProjectTab, StoredFile
from sam_api.files import SAMPLE_PDF
from sam_api.images import IMAGE_ID, IMAGE_MEDIA_TYPE, IMAGE_PREFIX
from sam_api.settings import Settings

MAX_PATCH_BYTES = 2 * 1024 * 1024
MAX_SCENE_BYTES = 8 * 1024 * 1024
MAX_PREVIEW_BYTES = 192 * 1024
PATH = "/projects/{project_id}/tabs/{tab_id}/canvas"
TYPES = {
    "rectangle",
    "diamond",
    "ellipse",
    "text",
    "line",
    "arrow",
    "freedraw",
    "embeddable",
    "frame",
    "image",
}

Element = dict[str, JsonValue]
Room = tuple[UUID, UUID]


def coordinate(value: JsonValue) -> bool:
    return (
        isinstance(value, (int, float))
        and not isinstance(value, bool)
        and -1e8 <= value <= 1e8
    )


def points_are_valid(value: JsonValue) -> bool:
    return isinstance(value, list) and all(
        isinstance(point, list)
        and len(point) == 2
        and all(coordinate(axis) for axis in point)
        for point in value
    )


def validate_quote(card: dict[str, JsonValue]) -> None:
    text = card.get("text")
    source = card.get("source")
    if (
        not isinstance(text, str)
        or not text.strip()
        or len(text) > 8000
        or not isinstance(source, dict)
    ):
        raise ValueError("Invalid canvas quote")
    document_id = source.get("documentId")
    title = source.get("title")
    page = source.get("page")
    legacy = document_id == SAMPLE_PDF and "title" not in source
    if (
        not isinstance(document_id, str)
        or (
            document_id != SAMPLE_PDF and not re.fullmatch(r"[0-9a-f]{32}", document_id)
        )
        or (
            not legacy
            and (not isinstance(title, str) or not title.strip() or len(title) > 256)
        )
        or type(page) is not int
        or not 1 <= page <= 2**53 - 1
    ):
        raise ValueError("Invalid canvas quote source")


def validate_element(element: Element) -> str:
    element_id = element.get("id")
    kind = element.get("type")
    groups = element.get("groupIds")
    file_id = element.get("fileId")
    if (
        not isinstance(element_id, str)
        or not 0 < len(element_id) <= 128
        or not isinstance(kind, str)
        or kind not in TYPES
        or not isinstance(element.get("isDeleted"), bool)
        or not isinstance(groups, list)
        or any(not isinstance(group, str) for group in groups)
        or not all(
            coordinate(element.get(key))
            for key in ("x", "y", "width", "height", "angle")
        )
        or type(element.get("version")) is not int
        or type(element.get("versionNonce")) is not int
        or (
            kind in {"line", "arrow", "freedraw"}
            and not points_are_valid(element.get("points"))
        )
        or (kind == "text" and not isinstance(element.get("text"), str))
        or (
            kind == "image"
            and (
                not isinstance(file_id, str)
                or not IMAGE_ID.fullmatch(file_id)
                or element.get("status") != "saved"
            )
        )
        or (
            kind == "embeddable"
            and element.get("link") != "https://sam.invalid/canvas-card"
        )
    ):
        raise ValueError("Invalid canvas element")
    if kind == "embeddable":
        custom = element.get("customData")
        card = custom.get("sam") if isinstance(custom, dict) else None
        if isinstance(card, dict):
            if card.get("kind") == "list":
                CanvasList.model_validate(card)
            elif card.get("kind") == "quote":
                validate_quote(card)
    return element_id


class Profile(BaseModel):
    id: UUID
    display_name: str
    avatar_color: str

    @classmethod
    def from_member(cls, member: Member) -> "Profile":
        return cls(
            id=member.id,
            display_name=member.display_name,
            avatar_color=member.avatar_color,
        )


class Record(BaseModel):
    revision: int
    element: Element
    creator: Profile
    editor: Profile


class Scene(BaseModel):
    revision: int
    records: list[Record]


class Change(BaseModel):
    base: Annotated[int, Field(strict=True, ge=0)]
    element: Element


class Patch(BaseModel):
    empty_only: bool = False
    changes: Annotated[list[Change], Field(min_length=1, max_length=3000)]

    @model_validator(mode="after")
    def check_elements(self) -> "Patch":
        ids = [validate_element(change.element) for change in self.changes]
        if len(ids) != len(set(ids)):
            raise ValueError("Duplicate element ID")
        return self


class Cursor(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)
    x: Annotated[float, Field(ge=-1e8, le=1e8)]
    y: Annotated[float, Field(ge=-1e8, le=1e8)]


class Preview(BaseModel):
    cursor: Cursor | None
    elements: Annotated[list[Element], Field(max_length=100)]

    @model_validator(mode="after")
    def check_elements(self) -> "Preview":
        for element in self.elements:
            validate_element(element)
        return self


@dataclass
class Peer:
    profile: Profile
    queue: asyncio.Queue[dict[str, JsonValue]] = field(
        default_factory=lambda: asyncio.Queue(maxsize=32)
    )
    overloaded: bool = False


class LiveCanvas:
    def __init__(self) -> None:
        self.rooms: dict[Room, dict[str, Peer]] = {}

    def publish(
        self, room: Room, message: dict[str, JsonValue], exclude: str = ""
    ) -> None:
        for key, peer in self.rooms.get(room, {}).items():
            if key == exclude or peer.overloaded:
                continue
            if peer.queue.full():
                if message["type"] != "preview":
                    peer.overloaded = True
                continue
            peer.queue.put_nowait(message)


def tab_for(db: Session, project_id: UUID, tab_id: UUID) -> ProjectTab:
    tab = db.scalar(
        select(ProjectTab)
        .options(undefer(ProjectTab.scene))
        .where(ProjectTab.id == tab_id, ProjectTab.project_id == project_id)
    )
    if tab is None:
        raise HTTPException(404, "Canvas tab not found")
    return tab


def save_changes(db: Session, room: Room, profile: Profile, patch: Patch) -> Scene:
    # Tab management takes the same project lock before it can delete a tab.
    project = db.get(Project, room[0], with_for_update=True)
    if project is None:
        raise HTTPException(404, "Canvas tab not found")
    tab = tab_for(db, *room)
    image_ids = {
        cast(str, change.element["fileId"])
        for change in patch.changes
        if change.element["type"] == "image" and not change.element["isDeleted"]
    }
    if image_ids:
        available = set(
            db.scalars(
                select(StoredFile.id).where(
                    StoredFile.id.in_(image_ids),
                    StoredFile.media_type == IMAGE_MEDIA_TYPE,
                    StoredFile.object_key.startswith(IMAGE_PREFIX),
                )
            )
        )
        if available != image_ids:
            raise HTTPException(422, "One or more canvas images are unavailable.")
    scene = dict(tab.scene)
    next_revision = tab.scene_revision + 1
    result: list[Record] = []
    changed = False
    for change in patch.changes:
        key = cast(str, change.element["id"])
        previous = Record.model_validate(scene[key]) if key in scene else None
        if previous and previous.element == change.element:
            # A retry after a lost acknowledgement can safely reuse this result.
            result.append(previous)
            continue
        if patch.empty_only and tab.scene_revision:
            raise HTTPException(409, "The shared canvas already has changes.")
        if change.base != (previous.revision if previous else 0):
            raise HTTPException(409, "A teammate edited one of the same elements.")
        record = Record(
            revision=next_revision,
            element=change.element,
            creator=previous.creator if previous else profile,
            editor=profile,
        )
        scene[key] = record.model_dump(mode="json")
        result.append(record)
        changed = True
    if changed:
        if len(json.dumps(scene, ensure_ascii=False).encode("utf-8")) > MAX_SCENE_BYTES:
            raise HTTPException(413, "This canvas has reached its save limit.")
        tab.scene = scene
        tab.scene_revision = next_revision
        project.updated_at = datetime.now(UTC)
        project.updated_by_id = profile.id
        db.commit()
        return Scene(revision=next_revision, records=result)
    return Scene(revision=tab.scene_revision, records=result)


def socket_profile(
    socket: WebSocket, sessions: sessionmaker[Session], config: Settings, room: Room
) -> Profile | None:
    with sessions() as db:
        identity = find_identity(socket, db, config)
        if identity is None:
            return None
        if (
            db.scalar(
                select(ProjectTab.id).where(
                    ProjectTab.project_id == room[0], ProjectTab.id == room[1]
                )
            )
            is None
        ):
            return None
        return Profile.from_member(identity.member)


def canvas_routes(
    sessions: sessionmaker[Session], config: Settings
) -> tuple[APIRouter, APIRouter]:
    http = APIRouter()
    sockets = APIRouter(prefix="/api")
    live = LiveCanvas()

    @http.get(PATH)
    def load_scene(project_id: UUID, tab_id: UUID, db: Database) -> Scene:
        tab = tab_for(db, project_id, tab_id)
        return Scene(
            revision=tab.scene_revision,
            records=[Record.model_validate(record) for record in tab.scene.values()],
        )

    @http.patch(PATH)
    async def update_scene(
        project_id: UUID, tab_id: UUID, request: Request, identity: CurrentIdentity
    ) -> Scene:
        payload = bytearray()
        async for chunk in request.stream():
            if len(payload) + len(chunk) > MAX_PATCH_BYTES:
                raise HTTPException(413, "These changes exceed the canvas save limit.")
            payload.extend(chunk)
        try:
            patch = Patch.model_validate_json(payload)
        except ValidationError as error:
            raise HTTPException(422, "Invalid canvas changes.") from error
        room = (project_id, tab_id)
        profile = Profile.from_member(identity.member)

        def write() -> Scene:
            with sessions() as db:
                return save_changes(db, room, profile, patch)

        result = await to_thread.run_sync(write)
        live.publish(room, {"type": "scene", "scene": result.model_dump(mode="json")})
        return result

    @sockets.websocket(PATH + "/live")
    async def connect(socket: WebSocket, project_id: UUID, tab_id: UUID) -> None:
        room = (project_id, tab_id)
        if socket.headers.get("origin") != config.origin:
            await socket.close(code=1008)
            return
        profile = await to_thread.run_sync(
            socket_profile, socket, sessions, config, room
        )
        if profile is None:
            await socket.close(code=1008)
            return

        await socket.accept()
        key = uuid4().hex
        peer = Peer(profile)
        peers = live.rooms.setdefault(room, {})
        members: dict[str, JsonValue] = {key: profile.model_dump(mode="json")}
        members.update(
            {
                other: entry.profile.model_dump(mode="json")
                for other, entry in peers.items()
            }
        )
        peer.queue.put_nowait({"type": "ready", "id": key, "members": members})
        peers[key] = peer
        live.publish(
            room,
            {"type": "join", "id": key, "member": profile.model_dump(mode="json")},
            key,
        )

        async def send() -> None:
            while not peer.overloaded:
                await socket.send_json(await peer.queue.get())
            await socket.close(code=1013)

        async def receive() -> None:
            now = asyncio.get_running_loop().time
            last_update = 0.0
            while True:
                packet = await socket.receive()
                if packet["type"] == "websocket.disconnect":
                    return
                raw = packet.get("text")
                received = now()
                if (
                    not isinstance(raw, str)
                    or len(raw.encode()) > MAX_PREVIEW_BYTES
                    or received - last_update < 0.025
                ):
                    continue
                last_update = received
                try:
                    preview = Preview.model_validate_json(raw)
                except ValidationError:
                    continue
                live.publish(
                    room,
                    {
                        "type": "preview",
                        "id": key,
                        "preview": preview.model_dump(mode="json"),
                    },
                    key,
                )

        async def keep_authorized() -> None:
            while True:
                await asyncio.sleep(10)
                if (
                    await to_thread.run_sync(
                        socket_profile, socket, sessions, config, room
                    )
                    is None
                ):
                    await socket.close(code=1008)
                    return

        tasks = [
            asyncio.create_task(work()) for work in (send, receive, keep_authorized)
        ]
        try:
            done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                task.result()
        except (WebSocketDisconnect, OSError, RuntimeError):
            pass
        finally:
            del peers[key]
            if not peers:
                del live.rooms[room]
            live.publish(room, {"type": "leave", "id": key})
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)

    return http, sockets
