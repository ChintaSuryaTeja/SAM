from asyncio import gather
from collections.abc import Iterator
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from io import BytesIO
from pathlib import Path
from unittest.mock import Mock
from uuid import uuid4

import httpx
import pytest
from botocore.response import StreamingBody
from botocore.stub import ANY, Stubber
from PIL import Image
from pypdf import PdfWriter
from sqlalchemy import create_engine, select, update
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from sam_api.auth import LOGIN_ATTEMPTS, digest
from sam_api.database import (
    LoginSession,
    Member,
    PendingUpload,
    Project,
    ProjectTab,
    StoredFile,
)
from sam_api.files import SAMPLE_FOLDER, UploadStorage, clean_uploads, r2_client
from sam_api.main import create_app
from sam_api.manage import revoke_sessions
from sam_api.settings import Settings
from tests.support import TEST_MEMBERS, TEST_PASSWORD, migrated_test_schema

ORIGIN = "https://sam.test"
PDF = "/api/files/workshop-field-notes"
IMAGE = "/api/files/verification-image"
SESSION = "/api/auth/session"


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


@pytest.fixture
def settings() -> Iterator[Settings]:
    with migrated_test_schema(ORIGIN) as config:
        yield config


def browser(settings: Settings) -> httpx.AsyncClient:
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=create_app(settings)), base_url=ORIGIN
    )


async def log_in(
    client: httpx.AsyncClient,
    email: str = TEST_MEMBERS[0][0],
    password: str = TEST_PASSWORD,
    origin: str = ORIGIN,
) -> httpx.Response:
    return await client.post(
        "/api/auth/login",
        json={"email": email, "password": password},
        headers={"Origin": origin},
    )


@pytest.mark.anyio
async def test_public_page_and_protected_routes(
    settings: Settings, tmp_path: Path
) -> None:
    shell = "<!doctype html><title>SAM test shell</title>"
    (tmp_path / "index.html").write_text(shell, encoding="utf-8")
    async with browser(replace(settings, dist=tmp_path)) as client:
        assert (await client.get("/internal/health")).json() == {"status": "ok"}
        sign_in = await client.get("/sign-in")
        assert sign_in.status_code == 200
        assert sign_in.text == shell
        home = await client.get("/")
        assert home.status_code == 303
        assert home.headers["location"] == "/sign-in"
        assert home.headers["cache-control"] == "no-store"
        for path in (
            SESSION,
            PDF,
            IMAGE,
            "/api/prototype/field-notes.pdf",
            "/api/projects",
            "/api/files/missing",
        ):
            assert (await client.get(path)).status_code == 401
        assert (await client.head(PDF)).status_code == 401
        assert (await client.get("/docs")).status_code == 404

        for email, name, color in TEST_MEMBERS:
            login = await log_in(client, email.upper())
            assert login.status_code == 204
            cookie = login.headers["set-cookie"]
            for attribute in (
                "__Host-sam_session=",
                "HttpOnly",
                "Secure",
                "SameSite=lax",
                "Path=/",
            ):
                assert attribute in cookie
            profile = (await client.get(SESSION)).json()["member"]
            assert profile == {
                "id": profile["id"],
                "display_name": name,
                "avatar_color": color,
            }
        workspace = await client.get("/")
        assert workspace.status_code == 200
        assert workspace.text == shell
        assert (await client.get("/sign-in")).headers["location"] == "/"


@pytest.mark.anyio
async def test_protected_files_support_pdf_ranges(settings: Settings) -> None:
    async with browser(settings) as client:
        assert (await log_in(client)).status_code == 204
        for url in (PDF, "/api/prototype/field-notes.pdf"):
            response = await client.get(url, headers={"Range": "bytes=0-7"})
            assert response.status_code == 206
            assert response.headers["content-type"] == "application/pdf"
            assert response.headers["cache-control"] == "no-store"
            assert response.content == b"%PDF-1.4"
        assert (await client.head(PDF)).headers["content-type"] == "application/pdf"
        assert (await client.get(IMAGE)).content.startswith(b"\x89PNG\r\n\x1a\n")
        assert (await client.get("/api/files/missing")).status_code == 404

    engine = create_engine(settings.database_url)
    with Session(engine) as db:
        record = db.get(StoredFile, "workshop-field-notes")
        founder = db.scalar(select(Member).where(Member.email == TEST_MEMBERS[0][0]))
        assert record is not None and founder is not None
        assert record.created_by_id == record.updated_by_id == founder.id
    engine.dispose()


@pytest.mark.anyio
async def test_csrf_logout_and_session_rotation(settings: Settings) -> None:
    async with browser(settings) as client:
        assert (
            await log_in(client, origin="https://unrelated.test")
        ).status_code == 403
        assert (await log_in(client)).status_code == 204
        old_token = client.cookies[settings.cookie]
        assert (await log_in(client)).status_code == 204
        token = client.cookies[settings.cookie]
        assert token != old_token
        session = (await client.get(SESSION)).json()
        assert (
            await client.post("/api/auth/logout", headers={"Origin": ORIGIN})
        ).status_code == 403
        headers = {"Origin": ORIGIN, "X-SAM-CSRF": session["csrf_token"]}
        assert (
            await client.post("/api/auth/logout", headers=headers)
        ).status_code == 204
        for expired_token in (token, old_token):
            assert (
                await client.get(
                    PDF, headers={"Cookie": f"{settings.cookie}={expired_token}"}
                )
            ).status_code == 401


@pytest.mark.anyio
async def test_expiry_reset_and_deactivation(settings: Settings) -> None:
    engine = create_engine(settings.database_url)
    async with browser(settings) as client:
        assert (await log_in(client)).status_code == 204
        token = client.cookies[settings.cookie]
        with Session(engine) as db, db.begin():
            saved = db.get(LoginSession, digest(token))
            assert saved is not None
            saved.expires_at = datetime.now(UTC) - timedelta(seconds=1)
        assert (await client.get(PDF)).status_code == 401

        assert (await log_in(client)).status_code == 204
        with Session(engine) as db, db.begin():
            member = db.scalar(select(Member).where(Member.email == TEST_MEMBERS[0][0]))
            assert member is not None
            revoke_sessions(db, member)
        assert (await client.get(IMAGE)).status_code == 401
        assert (await log_in(client)).status_code == 204
        with Session(engine) as db, db.begin():
            db.execute(
                update(Member)
                .where(Member.email == TEST_MEMBERS[0][0])
                .values(active=False)
            )
        assert (await client.get(SESSION)).status_code == 401
        assert (await log_in(client)).status_code == 401
    engine.dispose()


@pytest.mark.anyio
async def test_failed_logins_are_generic_and_rate_limited(settings: Settings) -> None:
    async with browser(settings) as client:
        invalid = await client.post(
            "/api/auth/login",
            json={"email": TEST_MEMBERS[0][0], "password": "sensitive" * 50},
            headers={"Origin": ORIGIN},
        )
        assert invalid.status_code == 422
        assert "sensitive" not in invalid.text
        for attempt in range(LOGIN_ATTEMPTS):
            email = "missing@example.test" if attempt % 2 else TEST_MEMBERS[0][0]
            response = await log_in(client, email, "incorrect-password")
            assert response.status_code == 401
            assert response.json() == {"detail": "Email or password is incorrect"}
        blocked = await log_in(client)
        assert blocked.status_code == 429
        assert int(blocked.headers["retry-after"]) > 0


@pytest.mark.anyio
async def test_r2_file_requests_are_authorized_before_storage(
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    config = Settings(
        settings.database_url,
        ORIGIN,
        r2_bucket="sam-test",
        r2_endpoint="https://r2.example.test",
    )
    monkeypatch.setenv("AWS_ACCESS_KEY_ID", "stub-key")
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", "stub-secret")
    storage = r2_client("https://r2.example.test")
    monkeypatch.setattr("sam_api.main.r2_client", Mock(return_value=storage))
    with Stubber(storage) as stub:
        async with browser(config) as client:
            assert (await client.get(PDF)).status_code == 401
            assert (await client.head(IMAGE)).status_code == 401
            assert (await log_in(client)).status_code == 204

            stub.add_response(
                "get_object",
                {
                    "Body": StreamingBody(BytesIO(b"%PDF-1.4"), 8),
                    "ContentRange": "bytes 0-7/100",
                    "ContentLength": 8,
                },
                {"Bucket": "sam-test", "Key": "field-notes.pdf", "Range": "bytes=0-7"},
            )
            result = await client.get(PDF, headers={"Range": "bytes=0-7"})
            assert result.status_code == 206
            assert result.headers["content-range"] == "bytes 0-7/100"
            assert result.content == b"%PDF-1.4"

            stub.add_response(
                "head_object",
                {"ContentLength": 24},
                {"Bucket": "sam-test", "Key": "verification.png"},
            )
            result = await client.head(IMAGE)
            assert result.status_code == 200
            assert result.headers["content-type"] == "image/png"
            assert result.headers["content-length"] == "24"
            stub.assert_no_pending_responses()
    storage.close()


async def mutation_headers(
    client: httpx.AsyncClient, email: str = TEST_MEMBERS[0][0]
) -> dict[str, str]:
    assert (await log_in(client, email)).status_code == 204
    return {
        "Origin": ORIGIN,
        "X-SAM-CSRF": (await client.get(SESSION)).json()["csrf_token"],
    }


def project_form(name: str = "Field guide 100%") -> dict[str, str]:
    return {
        "name": name,
        "problem_statement": "How can the team find its notes?",
        "request_id": str(uuid4()),
    }


def assert_failed_upload_is_private(db: Session, folder: Path) -> None:
    assert db.scalars(select(Project)).all() == []
    assert db.scalars(select(ProjectTab)).all() == []
    assert (
        db.scalars(
            select(StoredFile).where(StoredFile.object_key.startswith("projects/"))
        ).all()
        == []
    )
    assert list(folder.rglob("*.pdf")) == []


@pytest.mark.anyio
async def test_project_creation_sharing_search_and_archiving(
    settings: Settings, tmp_path: Path
) -> None:
    (tmp_path / "index.html").write_text("SAM project shell", encoding="utf-8")
    config = replace(settings, dist=tmp_path)
    path = "/api/projects"
    form = project_form()
    source = (SAMPLE_FOLDER / "field-notes.pdf").read_bytes()
    files = {"pdf": ("field-notes.pdf", source, "application/pdf")}
    async with (
        browser(config) as founder,
        browser(config) as teammate,
        browser(config) as visitor,
    ):
        assert (await visitor.post(path, data=form, files=files)).status_code == 401
        headers = await mutation_headers(founder)
        rejected = await founder.post(
            path, data=form, files=files, headers={"Origin": ORIGIN}
        )
        assert rejected.status_code == 403
        first, retry = await gather(
            *(
                founder.post(path, data=form, files=files, headers=headers)
                for _ in range(2)
            )
        )
        assert sorted((first.status_code, retry.status_code)) == [200, 201]
        detail = first.json()
        assert retry.json() == detail
        assert detail["last_editor"]["display_name"] == "Founder One"
        assert [tab["name"] for tab in detail["tabs"]] == [
            "Research notes",
            "Ideas",
            "Features",
            "Architecture",
        ]
        assert len({tab["id"] for tab in detail["tabs"]}) == 4
        pdf_url = detail["pdf_url"]
        page_url = f"/projects/{detail['id']}"
        assert (await founder.get(page_url)).text == "SAM project shell"
        assert (await visitor.get(page_url)).headers["location"] == "/sign-in"
        assert (await visitor.head(pdf_url)).status_code == 401
        assert (await visitor.get(path + "/" + detail["id"])).status_code == 401
        assert len(list(config.upload_dir.rglob("*.pdf"))) == 1
        assert (
            await founder.post(
                path, data={**form, "name": "Different"}, files=files, headers=headers
            )
        ).status_code == 409

        teammate_headers = await mutation_headers(teammate, TEST_MEMBERS[1][0])
        assert len((await teammate.get(path, params={"q": "  fIeLd  "})).json()) == 1
        assert (await teammate.get(path, params={"q": "%"})).json()[0]["id"] == detail[
            "id"
        ]
        assert (await teammate.get(path, params={"q": "_"})).json() == []
        partial = await teammate.get(pdf_url, headers={"Range": "bytes=0-7"})
        assert partial.status_code == 206 and partial.content == source[:8]
        assert (await teammate.head(pdf_url)).headers[
            "content-type"
        ] == "application/pdf"
        archive_path = f"{path}/{detail['id']}/archive"
        assert (
            await teammate.post(archive_path, headers={"Origin": ORIGIN})
        ).status_code == 403
        assert (
            await teammate.post(archive_path, headers=teammate_headers)
        ).status_code == 204
        assert (await founder.post(archive_path, headers=headers)).status_code == 204
        assert (await founder.get(path, params={"q": "field"})).json() == []
        archived = (await founder.get(f"{path}/{detail['id']}")).json()
        assert archived["archived_at"] is not None
        assert archived["last_editor"]["display_name"] == "Founder Two"
        assert (await founder.get(pdf_url)).content == source


@pytest.mark.anyio
async def test_tab_changes_are_private_ordered_and_revision_checked(
    settings: Settings,
) -> None:
    collection = "/api/projects"
    source = (SAMPLE_FOLDER / "field-notes.pdf").read_bytes()
    files = {"pdf": ("field-notes.pdf", source, "application/pdf")}
    async with (
        browser(settings) as founder,
        browser(settings) as teammate,
        browser(settings) as visitor,
    ):
        headers = await mutation_headers(founder)
        teammate_headers = await mutation_headers(teammate, TEST_MEMBERS[1][0])
        created = await founder.post(
            collection, data=project_form(), files=files, headers=headers
        )
        assert created.status_code == 201
        project = created.json()
        other = await founder.post(
            collection, data=project_form(), files=files, headers=headers
        )
        assert other.status_code == 201
        path = f"{collection}/{project['id']}"
        tabs_path = f"{path}/tabs"
        action = {"action": "add", "name": "  Decisions  ", "revision": 0}

        assert (await visitor.patch(tabs_path, json=action)).status_code == 401
        assert (
            await founder.patch(tabs_path, json=action, headers={"Origin": ORIGIN})
        ).status_code == 403
        assert (
            await founder.patch(
                tabs_path, json={**action, "name": "   "}, headers=headers
            )
        ).status_code == 422
        added = await teammate.patch(tabs_path, json=action, headers=teammate_headers)
        assert added.status_code == 200
        detail = added.json()
        assert detail["last_editor"]["display_name"] == "Founder Two"
        assert detail["tabs_revision"] == 1
        assert detail["tabs"][:-1] == project["tabs"]
        tab = detail["tabs"][-1]
        assert tab["name"] == "Decisions"

        rename = {"action": "rename", "tab_id": tab["id"], "revision": 1}
        responses = await gather(
            founder.patch(
                tabs_path, json={**rename, "name": "Decision log"}, headers=headers
            ),
            teammate.patch(
                tabs_path,
                json={**rename, "name": "Open decisions"},
                headers=teammate_headers,
            ),
        )
        assert sorted(response.status_code for response in responses) == [200, 409]
        renamed = next(
            response.json() for response in responses if response.status_code == 200
        )
        assert renamed["tabs_revision"] == 2 and renamed["tabs"][-1]["id"] == tab["id"]
        assert (await founder.get(path)).json() == renamed

        move = {
            "action": "move",
            "tab_id": tab["id"],
            "revision": 2,
            "direction": "left",
        }
        foreign = {**move, "tab_id": other.json()["tabs"][0]["id"]}
        assert (
            await founder.patch(tabs_path, json=foreign, headers=headers)
        ).status_code == 404
        moved = await founder.patch(tabs_path, json=move, headers=headers)
        assert moved.status_code == 200
        current = moved.json()
        assert current["tabs"] == renamed["tabs"][:-2] + renamed["tabs"][-2:][::-1]

        for removed in current["tabs"][1:]:
            deleted = await founder.patch(
                tabs_path,
                headers=headers,
                json={
                    "action": "delete",
                    "tab_id": removed["id"],
                    "revision": current["tabs_revision"],
                },
            )
            assert deleted.status_code == 200
            current = deleted.json()
        assert current["tabs"] == project["tabs"][:1]
        reject_last = await founder.patch(
            tabs_path,
            headers=headers,
            json={
                "action": "delete",
                "tab_id": current["tabs"][0]["id"],
                "revision": current["tabs_revision"],
            },
        )
        assert reject_last.status_code == 422
        assert (await teammate.get(path)).json() == current


@pytest.mark.anyio
async def test_canvas_saves_merge_by_element_and_keep_author_attribution(
    settings: Settings,
) -> None:
    source = (SAMPLE_FOLDER / "field-notes.pdf").read_bytes()
    async with (
        browser(settings) as founder,
        browser(settings) as teammate,
        browser(settings) as visitor,
    ):
        first_headers = await mutation_headers(founder)
        second_headers = await mutation_headers(teammate, TEST_MEMBERS[1][0])
        project = await founder.post(
            "/api/projects",
            data=project_form(),
            files={"pdf": ("field-notes.pdf", source, "application/pdf")},
            headers=first_headers,
        )
        assert project.status_code == 201
        detail = project.json()
        root = f"/api/projects/{detail['id']}"
        path = f"{root}/tabs/{detail['tabs'][0]['id']}/canvas"
        other_tab = f"{root}/tabs/{detail['tabs'][1]['id']}/canvas"
        assert (await visitor.get(path)).status_code == 401
        assert (
            await founder.get(
                f"/api/projects/{uuid4()}/tabs/{detail['tabs'][0]['id']}/canvas"
            )
        ).status_code == 404
        assert (await founder.get(path)).json() == {"revision": 0, "records": []}

        def element(
            element_id: str, x: int = 0, deleted: bool = False
        ) -> dict[str, object]:
            return {
                "id": element_id,
                "type": "rectangle",
                "isDeleted": deleted,
                "groupIds": [],
                "x": x,
                "y": 0,
                "width": 64,
                "height": 64,
                "angle": 0,
                "version": x + 1,
                "versionNonce": x + 10,
            }

        def change(
            element_id: str, base: int = 0, x: int = 0, deleted: bool = False
        ) -> dict[str, object]:
            return {
                "changes": [{"base": base, "element": element(element_id, x, deleted)}]
            }

        assert (
            await founder.patch(
                path, json=change("forbidden"), headers={"Origin": ORIGIN}
            )
        ).status_code == 403
        assert (await visitor.patch(path, json=change("anonymous"))).status_code == 401
        assert (
            await founder.patch(
                path,
                json={"changes": [{"base": 0, "element": {"id": "bad"}}]},
                headers=first_headers,
            )
        ).status_code == 422
        first, simultaneous = await gather(
            founder.patch(path, json=change("one"), headers=first_headers),
            teammate.patch(path, json=change("two"), headers=second_headers),
        )
        assert first.status_code == simultaneous.status_code == 200
        base = first.json()["records"][0]["revision"]
        assert {first.json()["revision"], simultaneous.json()["revision"]} == {1, 2}
        before = (await founder.get(path)).json()
        assert (
            await founder.patch(
                path,
                json={**change("legacy"), "empty_only": True},
                headers=first_headers,
            )
        ).status_code == 409

        edited = await teammate.patch(
            path, json=change("one", base, 80), headers=second_headers
        )
        assert edited.status_code == 200
        record = edited.json()["records"][0]
        assert record["creator"]["display_name"] == "Founder One"
        assert record["editor"]["display_name"] == "Founder Two"
        assert (await founder.get(root)).json()["last_editor"][
            "display_name"
        ] == "Founder Two"

        stale = await founder.patch(
            path,
            json={
                "changes": [
                    {"base": 0, "element": element("never-saved")},
                    {"base": base, "element": element("one", 150)},
                ]
            },
            headers=first_headers,
        )
        assert stale.status_code == 409
        retry = await teammate.patch(
            path, json=change("one", base, 80), headers=second_headers
        )
        assert retry.json() == edited.json()
        after = (await founder.get(path)).json()
        assert after["revision"] == before["revision"] + 1
        assert {entry["element"]["id"] for entry in after["records"]} == {"one", "two"}
        assert (await founder.get(other_tab)).json()["records"] == []

        deleted = await teammate.patch(
            path,
            json=change("one", record["revision"], 80, True),
            headers=second_headers,
        )
        assert deleted.json()["records"][0]["element"]["isDeleted"] is True
        assert (
            await founder.patch(
                path, json=change("one", record["revision"], 90), headers=first_headers
            )
        ).status_code == 409
        removed = await teammate.patch(
            root + "/tabs",
            headers=second_headers,
            json={"action": "delete", "tab_id": detail["tabs"][0]["id"], "revision": 0},
        )
        assert removed.status_code == 200
        assert (await founder.get(path)).status_code == 404


@pytest.mark.anyio
async def test_canvas_quote_metadata_is_validated_and_preserved(
    settings: Settings,
) -> None:
    sample = (SAMPLE_FOLDER / "field-notes.pdf").read_bytes()
    async with browser(settings) as founder:
        headers = await mutation_headers(founder)
        project = await founder.post(
            "/api/projects",
            data=project_form(),
            files={"pdf": ("field-notes.pdf", sample, "application/pdf")},
            headers=headers,
        )
        assert project.status_code == 201
        detail = project.json()
        document_id = detail["pdf_file_id"]
        assert detail["pdf_url"] == f"/api/files/{document_id}"
        path = f"/api/projects/{detail['id']}/tabs/{detail['tabs'][0]['id']}/canvas"
        source = {"documentId": document_id, "page": 2, "title": detail["pdf_title"]}
        card = {"kind": "quote", "text": "Keep the source close.", "source": source}

        def patch(quote: object, element_id: str = "quote") -> dict[str, object]:
            return {
                "changes": [
                    {
                        "base": 0,
                        "element": {
                            "id": element_id,
                            "type": "embeddable",
                            "isDeleted": False,
                            "groupIds": [],
                            "x": 0,
                            "y": 0,
                            "width": 298,
                            "height": 168,
                            "angle": 0,
                            "version": 1,
                            "versionNonce": 1,
                            "link": "https://sam.invalid/canvas-card",
                            "customData": {"sam": quote},
                        },
                    }
                ]
            }

        for invalid in (
            {**card, "text": " "},
            {**card, "text": "x" * 8001},
            {**card, "source": {**source, "documentId": "/untrusted.pdf"}},
            {**card, "source": {**source, "page": True}},
            {**card, "source": {**source, "page": 0}},
            {**card, "source": {**source, "page": 1.5}},
            {**card, "source": {"documentId": document_id, "page": 2}},
        ):
            assert (
                await founder.patch(path, headers=headers, json=patch(invalid))
            ).status_code == 422
        assert (await founder.get(path)).json() == {"revision": 0, "records": []}

        legacy = {**card, "source": {"documentId": "workshop-field-notes", "page": 2}}
        assert (
            await founder.patch(path, headers=headers, json=patch(card))
        ).status_code == 200
        assert (
            await founder.patch(
                path, headers=headers, json=patch(legacy, "prototype-quote")
            )
        ).status_code == 200
        saved = (await founder.get(path)).json()["records"]
        assert {
            item["element"]["id"]: item["element"]["customData"]["sam"]
            for item in saved
        } == {
            "quote": card,
            "prototype-quote": legacy,
        }


@pytest.mark.anyio
async def test_pdf_validation_and_image_only_documents(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    locked = BytesIO()
    writer = PdfWriter()
    writer.add_blank_page(width=100, height=100)
    writer.encrypt("test-password")
    writer.write(locked)
    image_pdf = BytesIO()
    Image.new("RGB", (50, 50), "white").save(image_pdf, "PDF")

    async with browser(settings) as client:
        headers = await mutation_headers(client)
        path = "/api/projects"
        form = project_form()
        assert (
            await client.post(
                path,
                files={key: (None, value) for key, value in form.items()},
                headers=headers,
            )
        ).status_code == 422
        for data in (b"", b"%PDF-1.7\ninvalid", locked.getvalue()):
            rejected = await client.post(
                path,
                data=form,
                files={"pdf": ("sample.pdf", data, "application/pdf")},
                headers=headers,
            )
            assert rejected.status_code == 422
        with monkeypatch.context() as patch:
            patch.setattr("sam_api.projects.MAX_PDF_BYTES", 500)
            oversized = await client.post(
                path,
                data=form,
                files={"pdf": ("sample.pdf", b"0" * 1000)},
                headers=headers,
            )
            assert oversized.status_code == 413
            oversized_request = await client.post(
                path,
                data=form,
                files={"pdf": ("sample.pdf", b"0" * 70000)},
                headers=headers,
            )
            assert oversized_request.status_code == 413
        assert (await client.get(path)).json() == []
        assert list(settings.upload_dir.rglob("*.pdf")) == []

        created = await client.post(
            path,
            data=form,
            files={
                "pdf": ("scan.pdf", image_pdf.getvalue(), "application/octet-stream")
            },
            headers=headers,
        )
        assert created.status_code == 201
        assert created.json()["pdf_title"] == "scan.pdf"


@pytest.mark.anyio
async def test_canvas_image_conversion_access_and_retry(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    endpoint = "/api/canvas-images"
    source = BytesIO()
    with Image.new("RGBA", (3000, 1500), (40, 100, 180, 90)) as image:
        exif = image.getexif()
        exif[274] = 6
        exif[270] = "Private metadata"
        image.save(source, "PNG", exif=exif)
    original = source.getvalue()
    async with browser(settings) as client, browser(settings) as teammate:
        assert (await client.post(endpoint, content=original)).status_code == 401
        assert (await client.get("/api/members")).status_code == 401
        headers = await mutation_headers(client)
        assert (await client.post(endpoint, content=original)).status_code == 403
        assert (
            await client.post(endpoint, content=b"not an image", headers=headers)
        ).status_code == 422
        with monkeypatch.context() as patch:
            patch.setattr("sam_api.images.MAX_IMAGE_BYTES", 32)
            assert (
                await client.post(endpoint, content=original, headers=headers)
            ).status_code == 413
        with monkeypatch.context() as patch:
            patch.setattr("sam_api.images.MAX_IMAGE_PIXELS", 100)
            assert (
                await client.post(endpoint, content=original, headers=headers)
            ).status_code == 413
        assert list(settings.upload_dir.rglob("*.webp")) == []

        first, repeated = await gather(
            client.post(endpoint, content=original, headers=headers),
            client.post(endpoint, content=original, headers=headers),
        )
        assert first.status_code == repeated.status_code == 201
        assert repeated.json() == first.json()
        assert (first.json()["width"], first.json()["height"]) == (1024, 2048)
        assert len(list(settings.upload_dir.rglob("*.webp"))) == 1
        image_url = f"/api/files/{first.json()['id']}"
        assert (await teammate.get(image_url)).status_code == 401
        assert (await log_in(teammate, TEST_MEMBERS[1][0])).status_code == 204
        roster = (await teammate.get("/api/members")).json()
        assert {row["display_name"] for row in roster} == {
            entry[1] for entry in TEST_MEMBERS
        }
        assert all(set(row) == {"id", "display_name", "avatar_color"} for row in roster)
        encoded = await teammate.get(image_url)
        assert encoded.headers["content-type"] == "image/webp"
        assert encoded.headers["cache-control"] == "no-store"
        with Image.open(BytesIO(encoded.content)) as image:
            assert image.format == "WEBP"
            assert image.mode == "RGBA"
            assert image.getchannel("A").getextrema() == (90, 90)
            assert not image.getexif()

        save = UploadStorage.save

        def broken_save(
            storage: UploadStorage, key: str, file: BytesIO, media_type: str
        ) -> None:
            save(storage, key, file, media_type)
            raise OSError("Simulate a failed write after bytes reach storage")

        with BytesIO() as another, Image.new("RGB", (2, 2), "red") as image:
            image.save(another, "PNG")
            monkeypatch.setattr(UploadStorage, "save", broken_save)
            assert (
                await client.post(endpoint, content=another.getvalue(), headers=headers)
            ).status_code == 502
        assert len(list(settings.upload_dir.rglob("*.webp"))) == 1
        with Session(create_engine(settings.database_url)) as db:
            assert not db.scalars(select(PendingUpload)).all()
            assert (
                len(
                    db.scalars(
                        select(StoredFile).where(StoredFile.media_type == "image/webp")
                    ).all()
                )
                == 1
            )


@pytest.mark.anyio
async def test_database_failure_removes_uploaded_bytes(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    source = (SAMPLE_FOLDER / "field-notes.pdf").read_bytes()
    files = {"pdf": ("field-notes.pdf", source, "application/pdf")}
    async with browser(settings) as client:
        headers = await mutation_headers(client)
        with monkeypatch.context() as patch:

            def fail_after_upload(_: Session, __: object) -> None:
                assert len(list(settings.upload_dir.rglob("*.pdf"))) == 1
                raise SQLAlchemyError("Simulate database failure after writing the PDF")

            patch.setattr("sam_api.projects.project_detail", fail_after_upload)
            result = await client.post(
                "/api/projects", data=project_form(), files=files, headers=headers
            )
            assert result.status_code == 503
    engine = create_engine(settings.database_url)
    with Session(engine) as db:
        assert_failed_upload_is_private(db, settings.upload_dir)
        assert db.scalars(select(PendingUpload)).all() == []
    engine.dispose()


@pytest.mark.anyio
async def test_r2_upload_and_cleanup_retry(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    config = replace(
        settings, r2_bucket="sam-test", r2_endpoint="https://r2.example.test"
    )
    assert config.r2_endpoint is not None
    monkeypatch.setenv("AWS_ACCESS_KEY_ID", "stub-key")
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", "stub-secret")
    storage = r2_client(config.r2_endpoint)
    monkeypatch.setattr("sam_api.main.r2_client", Mock(return_value=storage))
    put = {
        "Bucket": "sam-test",
        "Key": ANY,
        "Body": ANY,
        "ContentType": "application/pdf",
    }
    source = (SAMPLE_FOLDER / "field-notes.pdf").read_bytes()
    files = {"pdf": ("field-notes.pdf", source, "application/pdf")}
    engine = create_engine(settings.database_url)
    with Stubber(storage) as stub:
        stub.add_client_error(
            "put_object", "AccessDenied", http_status_code=403, expected_params=put
        )
        stub.add_client_error(
            "delete_object",
            "ServiceUnavailable",
            http_status_code=503,
            expected_params={"Bucket": "sam-test", "Key": ANY},
        )
        async with browser(config) as client:
            headers = await mutation_headers(client)
            failed = await client.post(
                "/api/projects", data=project_form(), files=files, headers=headers
            )
            assert failed.status_code == 502
            with Session(engine) as db, db.begin():
                assert_failed_upload_is_private(db, settings.upload_dir)
                pending = db.scalars(select(PendingUpload)).one()
                key = pending.object_key
                pending.cleanup_after = datetime.now(UTC) - timedelta(seconds=1)
            stub.add_response("delete_object", {}, {"Bucket": "sam-test", "Key": key})
            with Session(engine) as db:
                clean_uploads(
                    db, UploadStorage(config.upload_dir, storage, config.r2_bucket)
                )
                assert db.scalars(select(PendingUpload)).all() == []

            stub.add_response("put_object", {}, put)
            created = await client.post(
                "/api/projects", data=project_form(), files=files, headers=headers
            )
            assert created.status_code == 201
            with Session(engine) as db:
                record = db.scalars(
                    select(StoredFile).where(
                        StoredFile.object_key.startswith("projects/")
                    )
                ).one()
                assert db.scalars(select(PendingUpload)).all() == []
            stub.add_response(
                "get_object",
                {
                    "Body": StreamingBody(BytesIO(source), len(source)),
                    "ContentLength": len(source),
                },
                {"Bucket": "sam-test", "Key": record.object_key},
            )
            assert (await client.get(created.json()["pdf_url"])).content == source

            stub.add_response("put_object", {}, {**put, "ContentType": "image/webp"})
            uploaded = await client.post(
                "/api/canvas-images",
                content=(SAMPLE_FOLDER / "verification.png").read_bytes(),
                headers=headers,
            )
            assert uploaded.status_code == 201
            with Session(engine) as db:
                image_record = db.get(StoredFile, uploaded.json()["id"])
                assert image_record and image_record.object_key.startswith(
                    "canvas-images/"
                )
                assert db.scalars(select(PendingUpload)).all() == []
            with BytesIO() as output, Image.new("RGB", (2, 2), "green") as image:
                image.save(output, "WEBP")
                webp = output.getvalue()
            stub.add_response(
                "get_object",
                {
                    "Body": StreamingBody(BytesIO(webp), len(webp)),
                    "ContentLength": len(webp),
                },
                {"Bucket": "sam-test", "Key": image_record.object_key},
            )
            delivery = await client.get(f"/api/files/{image_record.id}")
            assert delivery.headers["content-type"] == "image/webp"
            assert delivery.content == webp
        stub.assert_no_pending_responses()
    storage.close()
    engine.dispose()
