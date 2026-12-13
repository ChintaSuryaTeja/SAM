from datetime import datetime
from uuid import UUID, uuid4

from pydantic import JsonValue
from sqlalchemy import DateTime, ForeignKey, String, UniqueConstraint, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    pass


class Member(Base):
    __tablename__ = "members"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    email: Mapped[str] = mapped_column(String(254), unique=True)
    display_name: Mapped[str] = mapped_column(String(80))
    avatar_color: Mapped[str] = mapped_column(String(7))
    password_hash: Mapped[str]
    active: Mapped[bool] = mapped_column(default=True)


class LoginSession(Base):
    __tablename__ = "login_sessions"

    token_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    member_id: Mapped[UUID] = mapped_column(ForeignKey("members.id"), index=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)


class LoginWindow(Base):
    __tablename__ = "login_windows"

    client: Mapped[str] = mapped_column(String(64), primary_key=True)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
    attempts: Mapped[int]


class StoredFile(Base):
    __tablename__ = "stored_files"

    id: Mapped[str] = mapped_column(String(80), primary_key=True)
    object_key: Mapped[str] = mapped_column(String(512), unique=True)
    media_type: Mapped[str] = mapped_column(String(80))
    created_by_id: Mapped[UUID] = mapped_column(ForeignKey("members.id"))
    updated_by_id: Mapped[UUID] = mapped_column(ForeignKey("members.id"))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class Project(Base):
    __tablename__ = "projects"
    __table_args__ = (UniqueConstraint("created_by_id", "request_id"),)

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    name: Mapped[str] = mapped_column(String(120))
    problem_statement: Mapped[str] = mapped_column(String(240))
    pdf_title: Mapped[str] = mapped_column(String(256))
    pdf_file_id: Mapped[str] = mapped_column(ForeignKey("stored_files.id"), unique=True)
    request_id: Mapped[UUID]
    request_digest: Mapped[str] = mapped_column(String(64))
    tabs_revision: Mapped[int] = mapped_column(server_default="0")
    created_by_id: Mapped[UUID] = mapped_column(ForeignKey("members.id"))
    updated_by_id: Mapped[UUID] = mapped_column(ForeignKey("members.id"))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )
    archived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class ProjectTab(Base):
    __tablename__ = "project_tabs"
    __table_args__ = (UniqueConstraint("project_id", "position"),)

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    project_id: Mapped[UUID] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE")
    )
    name: Mapped[str] = mapped_column(String(80))
    position: Mapped[int]
    scene_revision: Mapped[int] = mapped_column(server_default="0")
    scene: Mapped[dict[str, JsonValue]] = mapped_column(
        JSONB, server_default="{}", deferred=True
    )


class PendingUpload(Base):
    __tablename__ = "pending_uploads"

    object_key: Mapped[str] = mapped_column(String(512), primary_key=True)
    cleanup_after: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
