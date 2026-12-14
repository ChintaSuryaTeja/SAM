from collections.abc import AsyncGenerator, Awaitable, Callable
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated, Literal
from uuid import UUID

from anyio import create_task_group
from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from sqlalchemy import create_engine, select, text
from sqlalchemy.orm import sessionmaker

from sam_api.auth import (
    SESSION_AGE,
    CurrentIdentity,
    Database,
    OptionalIdentity,
    count_login,
    require_identity,
    require_origin,
    start_session,
)
from sam_api.canvas import canvas_routes
from sam_api.database import Member, StoredFile
from sam_api.files import (
    SAMPLE_PDF,
    UploadStorage,
    deliver_file,
    r2_client,
    run_upload_cleanup,
)
from sam_api.images import image_routes
from sam_api.projects import project_routes
from sam_api.settings import Settings


class Health(BaseModel):
    status: Literal["ok"] = "ok"


class Credentials(BaseModel):
    email: Annotated[str, Field(min_length=1, max_length=254)]
    password: Annotated[str, Field(min_length=1, max_length=256, repr=False)]


class MemberProfile(BaseModel):
    id: UUID
    display_name: str
    avatar_color: str


class SessionProfile(BaseModel):
    member: MemberProfile
    csrf_token: str


def html(path: Path) -> FileResponse:
    if not path.is_file():
        raise HTTPException(503, "Build the SAM frontend before serving it")
    return FileResponse(path, media_type="text/html")


def create_app(settings: Settings | None = None) -> FastAPI:
    config = settings or Settings.from_env()
    engine = create_engine(
        config.database_url, pool_pre_ping=True, hide_parameters=True
    )
    protected = APIRouter(prefix="/api", dependencies=[Depends(require_identity)])
    storage = r2_client(config.r2_endpoint) if config.r2_endpoint else None
    uploads = UploadStorage(config.upload_dir, storage, config.r2_bucket)
    sessions = sessionmaker(engine)

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncGenerator[None]:
        try:
            async with create_task_group() as tasks:
                tasks.start_soon(run_upload_cleanup, sessions, uploads)
                yield
                tasks.cancel_scope.cancel()
        finally:
            if storage is not None:
                storage.close()
            engine.dispose()

    app = FastAPI(
        title="SAM", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan
    )
    app.state.settings = config
    app.state.sessions = sessions

    @app.exception_handler(RequestValidationError)
    async def invalid_request(_: Request, __: RequestValidationError) -> JSONResponse:
        return JSONResponse({"detail": "Invalid request data"}, status_code=422)

    @app.middleware("http")
    async def response_headers(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "same-origin"
        response.headers["X-Frame-Options"] = "DENY"
        if not request.url.path.startswith("/assets/"):
            response.headers["Cache-Control"] = "no-store"
        return response

    @app.get("/internal/health")
    def health(db: Database) -> Health:
        db.execute(text("SELECT 1 FROM members LIMIT 1"))
        return Health()

    @app.post(
        "/api/auth/login", status_code=204, dependencies=[Depends(require_origin)]
    )
    def login(credentials: Credentials, request: Request, db: Database) -> Response:
        count_login(
            db, request.client.host if request.client else "unknown", datetime.now(UTC)
        )
        token = start_session(
            db,
            credentials.email,
            credentials.password,
            request.cookies.get(config.cookie, ""),
        )
        response = Response(status_code=204)
        response.set_cookie(
            config.cookie,
            token,
            max_age=int(SESSION_AGE.total_seconds()),
            httponly=True,
            secure=config.secure,
            samesite="lax",
        )
        return response

    @protected.get("/auth/session")
    def session(identity: CurrentIdentity) -> SessionProfile:
        member = identity.member
        return SessionProfile(
            member=MemberProfile(
                id=member.id,
                display_name=member.display_name,
                avatar_color=member.avatar_color,
            ),
            csrf_token=identity.csrf_token,
        )

    @protected.post("/auth/logout", status_code=204)
    def logout(identity: CurrentIdentity, db: Database) -> Response:
        db.delete(identity.session)
        db.commit()
        response = Response(status_code=204)
        response.delete_cookie(
            config.cookie, httponly=True, secure=config.secure, samesite="lax"
        )
        return response

    @protected.api_route("/files/{file_id}", methods=["GET", "HEAD"])
    def file_response(file_id: str, request: Request, db: Database) -> Response:
        record = db.get(StoredFile, file_id)
        if record is None:
            raise HTTPException(404, "File not found")
        return deliver_file(
            request, record, storage, config.r2_bucket, config.upload_dir
        )

    @protected.api_route("/prototype/field-notes.pdf", methods=["GET", "HEAD"])
    def prototype_reference(request: Request, db: Database) -> Response:
        return file_response(SAMPLE_PDF, request, db)

    @protected.get("/members")
    def members(db: Database) -> list[MemberProfile]:
        return [
            MemberProfile(
                id=member.id,
                display_name=member.display_name,
                avatar_color=member.avatar_color,
            )
            for member in db.scalars(
                select(Member)
                .where(Member.active)
                .order_by(Member.display_name, Member.id)
            )
        ]

    protected.include_router(image_routes(uploads))
    protected.include_router(project_routes(uploads))
    scene_http, scene_sockets = canvas_routes(sessions, config)
    protected.include_router(scene_http)
    app.include_router(protected)
    app.include_router(scene_sockets)

    @app.api_route("/sign-in", methods=["GET", "HEAD"])
    def sign_in_page(identity: OptionalIdentity) -> Response:
        if identity:
            return RedirectResponse("/", status_code=303)
        return html(config.dist / "index.html")

    @app.api_route("/", methods=["GET", "HEAD"])
    @app.api_route("/prototype", methods=["GET", "HEAD"])
    @app.api_route("/projects/{project_id:uuid}", methods=["GET", "HEAD"])
    def private_page(identity: OptionalIdentity) -> Response:
        if identity is None:
            return RedirectResponse("/sign-in", status_code=303)
        return html(config.dist / "index.html")

    app.mount(
        "/assets",
        StaticFiles(directory=config.dist / "assets", check_dir=False),
        name="assets",
    )
    return app
