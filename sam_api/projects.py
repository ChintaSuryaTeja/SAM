import json
import logging
from collections.abc import AsyncGenerator, Sequence
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from typing import Annotated, BinaryIO, Literal, cast
from uuid import UUID, uuid4

from anyio import sleep, to_thread
from botocore.exceptions import BotoCoreError, ClientError
from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import BaseModel, Field
from pypdf import PdfReader
from pypdf.errors import PyPdfError
from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session, sessionmaker
from starlette.datastructures import UploadFile
from starlette.formparsers import MultiPartException, MultiPartParser

from sam_api.auth import CurrentIdentity, Database
from sam_api.database import Member, PendingUpload, Project, ProjectTab, StoredFile
from sam_api.files import UploadStorage

DEFAULT_TABS = ("Research notes", "Ideas", "Features", "Architecture")
MAX_PDF_BYTES = 50 * 1024 * 1024
UPLOAD_GRACE = timedelta(minutes=10)
logger = logging.getLogger(__name__)


class Editor(BaseModel):
    display_name: str
    avatar_color: str


class ProjectSummary(BaseModel):
    id: UUID
    name: str
    problem_statement: str
    pdf_title: str
    updated_at: datetime
    last_editor: Editor


class TabSummary(BaseModel):
    id: UUID
    name: str


class ProjectDetail(ProjectSummary):
    pdf_url: str
    archived_at: datetime | None
    tabs_revision: int
    tabs: list[TabSummary]


class TabEdit(BaseModel):
    revision: int = Field(ge=0, strict=True)


class AddTab(TabEdit):
    action: Literal["add"]
    name: str = Field(max_length=80)


class RenameTab(TabEdit):
    action: Literal["rename"]
    tab_id: UUID
    name: str = Field(max_length=80)


class MoveTab(TabEdit):
    action: Literal["move"]
    tab_id: UUID
    direction: Literal["left", "right"]


class DeleteTab(TabEdit):
    action: Literal["delete"]
    tab_id: UUID


TabChange = Annotated[
    AddTab | RenameTab | MoveTab | DeleteTab, Field(discriminator="action")
]


def summary(project: Project, editor: Member) -> ProjectSummary:
    return ProjectSummary(
        id=project.id,
        name=project.name,
        problem_statement=project.problem_statement,
        pdf_title=project.pdf_title,
        updated_at=project.updated_at.astimezone(UTC),
        last_editor=Editor(
            display_name=editor.display_name, avatar_color=editor.avatar_color
        ),
    )


def project_detail(db: Session, project_id: UUID) -> ProjectDetail:
    # The outer join can return a null tab even though the ORM model is non-nullable.
    rows = cast(
        Sequence[tuple[Project, Member, ProjectTab | None]],
        db.execute(
            select(Project, Member, ProjectTab)
            .join(Member, Project.updated_by_id == Member.id)
            .outerjoin(ProjectTab, ProjectTab.project_id == Project.id)
            .where(Project.id == project_id)
            .order_by(ProjectTab.position)
        ).all(),
    )
    if not rows:
        raise HTTPException(404, "Project not found")
    project, editor, _ = rows[0]
    return ProjectDetail(
        **summary(project, editor).model_dump(),
        pdf_url=f"/api/files/{project.pdf_file_id}",
        archived_at=project.archived_at,
        tabs_revision=project.tabs_revision,
        tabs=[
            TabSummary(id=tab.id, name=tab.name)
            for _, _, tab in rows
            if tab is not None
        ],
    )


def clean_line(value: str) -> str:
    return " ".join(value.replace("\x00", " ").split())


def tab_name(value: str) -> str:
    name = clean_line(value)
    if not name:
        raise HTTPException(422, "Enter a tab name.")
    return name


def change_tabs(
    db: Session, project_id: UUID, member_id: UUID, change: TabChange
) -> ProjectDetail:
    project = db.get(Project, project_id, with_for_update=True)
    if project is None:
        raise HTTPException(404, "Project not found")
    if change.revision != project.tabs_revision:
        raise HTTPException(
            409, "A teammate changed the tabs. Review the latest tabs and try again."
        )

    tabs = db.scalars(
        select(ProjectTab)
        .where(ProjectTab.project_id == project_id)
        .order_by(ProjectTab.position)
    ).all()
    next_position = tabs[-1].position + 1 if tabs else 0
    if isinstance(change, AddTab):
        db.add(
            ProjectTab(
                project_id=project_id,
                name=tab_name(change.name),
                position=next_position,
            )
        )
    else:
        index = next(
            (index for index, tab in enumerate(tabs) if tab.id == change.tab_id), None
        )
        if index is None:
            raise HTTPException(404, "Tab not found")
        tab = tabs[index]
        if isinstance(change, RenameTab):
            tab.name = tab_name(change.name)
        elif isinstance(change, MoveTab):
            adjacent = index + (-1 if change.direction == "left" else 1)
            if not 0 <= adjacent < len(tabs):
                raise HTTPException(
                    422, "The tab is already at the end of the list in that direction."
                )
            neighbor = tabs[adjacent]
            old_position = tab.position
            destination = neighbor.position
            # Vacate both positions in sequence to satisfy the unique constraint.
            tab.position = next_position
            db.flush()
            neighbor.position = old_position
            db.flush()
            tab.position = destination
        else:
            if len(tabs) == 1:
                raise HTTPException(422, "Keep at least one tab in the project.")
            db.delete(tab)

    project.tabs_revision += 1
    project.updated_by_id = member_id
    project.updated_at = datetime.now(UTC)
    db.flush()
    detail = project_detail(db, project_id)
    db.commit()
    return detail


def read_pdf(file: BinaryIO, filename: str) -> str:
    fallback = (
        clean_line(filename.replace("\\", "/").rsplit("/", 1)[-1]) or "Reference PDF"
    )
    try:
        if file.read(5) != b"%PDF-":
            raise PyPdfError("Missing PDF signature")
        file.seek(0)
        reader = PdfReader(file, strict=True)
        if reader.is_encrypted:
            raise HTTPException(
                422, "Remove the password protection from the PDF and try again."
            )
        if not reader.pages:
            raise PyPdfError("A PDF must have at least one page")
        # Resolve the page tree and page objects without extracting text or rendering pages.
        for page in reader.pages:
            if page.get("/Type") != "/Page":
                raise PyPdfError("Invalid page")
        metadata = reader.metadata
        title = clean_line(metadata.title or "") if metadata else ""
    except (
        PyPdfError,
        ValueError,
        TypeError,
        AttributeError,
        KeyError,
        IndexError,
        OverflowError,
        RecursionError,
    ):
        raise HTTPException(
            422, "Choose a readable PDF with at least one page."
        ) from None
    return (title or fallback)[:256]


class UploadTooLarge(MultiPartException):
    pass


async def bounded_body(request: Request) -> AsyncGenerator[bytes]:
    remaining = MAX_PDF_BYTES + 64 * 1024
    async for chunk in request.stream():
        remaining -= len(chunk)
        if remaining < 0:
            raise UploadTooLarge("PDF is too large")
        yield chunk


def oversize() -> HTTPException:
    return HTTPException(413, "Choose a PDF that is 50 MiB or smaller.")


def clean_uploads(db: Session, storage: UploadStorage, key: str | None = None) -> None:
    now = datetime.now(UTC)
    eligible = (
        PendingUpload.object_key == key if key else PendingUpload.cleanup_after <= now
    )
    with db.begin():
        pending = db.scalars(
            select(PendingUpload)
            .where(eligible)
            .order_by(PendingUpload.cleanup_after)
            .limit(20)
            .with_for_update(skip_locked=True)
        ).all()
        for upload in pending:
            try:
                storage.delete(upload.object_key)
            except (BotoCoreError, ClientError, OSError):
                logger.warning(
                    "Could not clean up a pending project upload. Will retry."
                )
                upload.cleanup_after = now + UPLOAD_GRACE
            else:
                db.delete(upload)


async def run_upload_cleanup(
    sessions: sessionmaker[Session], storage: UploadStorage
) -> None:
    def sweep() -> None:
        try:
            with sessions() as db:
                clean_uploads(db, storage)
        except SQLAlchemyError:
            logger.warning("Could not check pending project uploads. Will retry.")

    while True:
        await to_thread.run_sync(sweep)
        await sleep(60)


class SubmissionExists(Exception):
    pass


def existing_project(
    db: Session, member_id: UUID, request_id: UUID, request_digest: str
) -> ProjectDetail | None:
    row = db.execute(
        select(Project.id, Project.request_digest).where(
            Project.created_by_id == member_id, Project.request_id == request_id
        )
    ).one_or_none()
    if row is None:
        return None
    if row.request_digest != request_digest:
        raise HTTPException(
            409, "This submission was already used for another project."
        )
    return project_detail(db, row.id)


def create_project(
    db: Session,
    member_id: UUID,
    request_id: UUID,
    name: str,
    problem: str,
    pdf: UploadFile,
    storage: UploadStorage,
    response: Response,
) -> ProjectDetail:
    file = pdf.file
    filename = pdf.filename or ""
    if pdf.size is not None and pdf.size > MAX_PDF_BYTES:
        raise oversize()
    digest = sha256(json.dumps([name, problem, filename]).encode())
    while chunk := file.read(1024 * 1024):
        digest.update(chunk)
    request_digest = digest.hexdigest()
    existing = existing_project(db, member_id, request_id, request_digest)
    if existing is not None:
        response.status_code = 200
        return existing

    file.seek(0)
    title = read_pdf(file, filename)
    file.seek(0)
    file_id = uuid4().hex
    key = f"projects/{file_id}.pdf"
    db.add(
        PendingUpload(object_key=key, cleanup_after=datetime.now(UTC) + UPLOAD_GRACE)
    )
    try:
        db.commit()
        with db.begin():
            pending = db.get(PendingUpload, key, with_for_update=True)
            if pending is None:
                raise HTTPException(503, "The upload expired. Try again.")
            db.add(
                StoredFile(
                    id=file_id,
                    object_key=key,
                    media_type="application/pdf",
                    created_by_id=member_id,
                    updated_by_id=member_id,
                )
            )
            db.flush()
            project_id = db.scalar(
                insert(Project)
                .values(
                    name=name,
                    problem_statement=problem,
                    pdf_title=title,
                    pdf_file_id=file_id,
                    request_id=request_id,
                    request_digest=request_digest,
                    created_by_id=member_id,
                    updated_by_id=member_id,
                )
                .on_conflict_do_nothing(
                    index_elements=[Project.created_by_id, Project.request_id]
                )
                .returning(Project.id)
            )
            if project_id is None:
                raise SubmissionExists
            db.add_all(
                ProjectTab(project_id=project_id, name=tab, position=position)
                for position, tab in enumerate(DEFAULT_TABS)
            )
            db.flush()
            storage.save_pdf(key, file)
            db.delete(pending)
            detail = project_detail(db, project_id)
    except (
        SubmissionExists,
        BotoCoreError,
        ClientError,
        OSError,
        SQLAlchemyError,
    ) as error:
        # Finalization and removal of the pending record commit together. Cleanup can
        # only see abandoned uploads, even if the database committed but lost its reply.
        # Transport errors can leave a PUT in flight. The periodic sweep waits before deleting.
        db.rollback()
        r2_status = 0
        if isinstance(error, ClientError):
            metadata = error.response.get("ResponseMetadata")
            if metadata:
                r2_status = metadata.get("HTTPStatusCode", 0)
        if not isinstance(error, BotoCoreError) and r2_status < 500:
            try:
                clean_uploads(db, storage, key)
            except SQLAlchemyError:
                logger.warning("Could not check a failed upload. Will retry.")
        if isinstance(error, SubmissionExists):
            existing = existing_project(db, member_id, request_id, request_digest)
            if existing is not None:
                response.status_code = 200
                return existing
        if isinstance(error, (BotoCoreError, ClientError, OSError)):
            raise HTTPException(502, "Could not store the PDF. Try again.") from None
        raise HTTPException(503, "Could not save the project. Try again.") from None
    return detail


def project_routes(storage: UploadStorage) -> APIRouter:
    router = APIRouter(prefix="/projects")

    @router.get("")
    def list_projects(
        db: Database, q: str = Query(default="", max_length=120)
    ) -> list[ProjectSummary]:
        statement = (
            select(Project, Member)
            .join(Member, Project.updated_by_id == Member.id)
            .where(Project.archived_at.is_(None))
            .order_by(Project.updated_at.desc(), Project.id)
        )
        if q.strip():
            statement = statement.where(
                Project.name.icontains(q.strip(), autoescape=True)
            )
        return [summary(project, editor) for project, editor in db.execute(statement)]

    @router.get("/{project_id}")
    def get_project(project_id: UUID, db: Database) -> ProjectDetail:
        return project_detail(db, project_id)

    @router.patch("/{project_id}/tabs")
    def edit_tabs(
        project_id: UUID, change: TabChange, db: Database, identity: CurrentIdentity
    ) -> ProjectDetail:
        return change_tabs(db, project_id, identity.member.id, change)

    @router.post("", status_code=201)
    async def add_project(
        request: Request,
        response: Response,
        db: Database,
        identity: CurrentIdentity,
    ) -> ProjectDetail:
        if (
            request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
            != "multipart/form-data"
        ):
            raise HTTPException(
                422, "Provide a project name, problem statement, and PDF."
            )
        try:
            form = await MultiPartParser(
                request.headers,
                bounded_body(request),
                max_files=1,
                max_fields=3,
                max_part_size=1024,
            ).parse()
        except UploadTooLarge:
            raise oversize() from None
        except MultiPartException:
            raise HTTPException(422, "The project form could not be read.") from None
        try:
            name, problem, request_id, pdf = (
                form.get(field)
                for field in (
                    "name",
                    "problem_statement",
                    "request_id",
                    "pdf",
                )
            )
            if not isinstance(name, str) or not 1 <= len(name.strip()) <= 120:
                raise HTTPException(422, "Enter a project name of 1 to 120 characters.")
            if not isinstance(problem, str) or not 1 <= len(problem.strip()) <= 240:
                raise HTTPException(
                    422, "Enter a one-line problem statement of 1 to 240 characters."
                )
            if (
                clean_line(name) == ""
                or not clean_line(problem)
                or len(problem.strip().splitlines()) != 1
            ):
                raise HTTPException(
                    422, "Enter a project name and a one-line problem statement."
                )
            if not isinstance(pdf, UploadFile):
                raise HTTPException(422, "Choose a reference PDF.")
            try:
                submission = UUID(request_id) if isinstance(request_id, str) else None
            except ValueError:
                submission = None
            if submission is None:
                raise HTTPException(
                    422,
                    "The submission ID is missing or invalid. Reopen the form and try again.",
                )
            return await to_thread.run_sync(
                create_project,
                db,
                identity.member.id,
                submission,
                clean_line(name),
                clean_line(problem),
                pdf,
                storage,
                response,
            )
        finally:
            await form.close()

    @router.post("/{project_id}/archive", status_code=204)
    def archive_project(
        project_id: UUID, db: Database, identity: CurrentIdentity
    ) -> Response:
        now = datetime.now(UTC)
        changed = db.scalar(
            update(Project)
            .where(Project.id == project_id, Project.archived_at.is_(None))
            .values(archived_at=now, updated_at=now, updated_by_id=identity.member.id)
            .returning(Project.id)
        )
        if changed is None and db.get(Project, project_id) is None:
            raise HTTPException(404, "Project not found")
        db.commit()
        return Response(status_code=204)

    return router
