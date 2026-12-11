from collections.abc import Iterator
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from io import BytesIO
from pathlib import Path
from unittest.mock import Mock

import httpx
import pytest
from botocore.response import StreamingBody
from botocore.stub import Stubber
from sqlalchemy import create_engine, select, update
from sqlalchemy.orm import Session

from sam_api.auth import LOGIN_ATTEMPTS, digest
from sam_api.database import LoginSession, Member, StoredFile
from sam_api.files import r2_client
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
