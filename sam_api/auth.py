import re
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from hmac import compare_digest
from secrets import token_urlsafe
from typing import Annotated, cast

from argon2 import PasswordHasher
from argon2.exceptions import VerificationError
from fastapi import Depends, HTTPException, Request
from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session, sessionmaker
from starlette.requests import HTTPConnection

from sam_api.database import LoginSession, LoginWindow, Member
from sam_api.settings import Settings

SESSION_AGE = timedelta(days=7)
LOGIN_WINDOW = timedelta(minutes=5)
LOGIN_ATTEMPTS = 12
hasher = PasswordHasher(time_cost=2, memory_cost=19_456, parallelism=1)
dummy_hash = hasher.hash(token_urlsafe())


def normalize_email(email: str) -> str:
    normalized = email.strip().casefold()
    if len(normalized) > 254 or not re.fullmatch(
        r"[^\s@]+@[^\s@]+\.[^\s@]+", normalized
    ):
        raise ValueError("Enter a valid email address")
    return normalized


def digest(token: str) -> str:
    return sha256(token.encode()).hexdigest()


def get_settings(request: Request) -> Settings:
    return cast(Settings, request.app.state.settings)


def db_session(request: Request) -> Iterator[Session]:
    factory = cast(sessionmaker[Session], request.app.state.sessions)
    with factory() as session:
        yield session


Database = Annotated[Session, Depends(db_session, scope="function")]
AppSettings = Annotated[Settings, Depends(get_settings)]


def require_origin(request: Request, settings: AppSettings) -> None:
    if request.headers.get("origin") != settings.origin:
        raise HTTPException(403, "Invalid request origin")


@dataclass(frozen=True)
class Identity:
    member: Member
    session: LoginSession
    csrf_token: str


def find_identity(
    request: HTTPConnection, db: Database, settings: AppSettings
) -> Identity | None:
    token = request.cookies.get(settings.cookie, "")
    if not re.fullmatch(r"[A-Za-z0-9_-]{43}", token):
        return None
    row = db.execute(
        select(Member, LoginSession)
        .join(LoginSession, LoginSession.member_id == Member.id)
        .where(
            LoginSession.token_hash == digest(token),
            LoginSession.expires_at > datetime.now(UTC),
            Member.active.is_(True),
        )
    ).one_or_none()
    return Identity(row[0], row[1], digest(f"csrf:{token}")) if row else None


def require_identity(
    request: Request,
    settings: AppSettings,
    identity: Annotated[Identity | None, Depends(find_identity)],
) -> Identity:
    if identity is None:
        raise HTTPException(401, "Sign in to continue")
    if request.method not in {"GET", "HEAD", "OPTIONS"}:
        require_origin(request, settings)
        token = request.headers.get("x-sam-csrf", "")
        if not token.isascii() or not compare_digest(token, identity.csrf_token):
            raise HTTPException(403, "Invalid request token")
    return identity


CurrentIdentity = Annotated[Identity, Depends(require_identity)]
OptionalIdentity = Annotated[Identity | None, Depends(find_identity)]


def count_login(db: Session, client: str, now: datetime) -> None:
    cutoff = now - LOGIN_WINDOW
    db.execute(delete(LoginWindow).where(LoginWindow.started_at <= cutoff))
    increment = (
        insert(LoginWindow)
        .values(client=client, started_at=now, attempts=1)
        .on_conflict_do_update(
            index_elements=[LoginWindow.client],
            set_={"attempts": LoginWindow.attempts + 1},
        )
        .returning(LoginWindow.attempts, LoginWindow.started_at)
    )
    attempts, started_at = db.execute(increment).one()
    db.commit()
    if attempts > LOGIN_ATTEMPTS:
        remaining = max(1, int((started_at + LOGIN_WINDOW - now).total_seconds()))
        raise HTTPException(
            429, "Try again in a few minutes", headers={"Retry-After": str(remaining)}
        )


def start_session(db: Session, email: str, password: str, prior_token: str) -> str:
    try:
        email = normalize_email(email)
    except ValueError:
        email = ""
    member = db.scalar(select(Member).where(Member.email == email).with_for_update())
    try:
        hasher.verify(member.password_hash if member else dummy_hash, password)
    except VerificationError:
        raise HTTPException(401, "Email or password is incorrect") from None
    if not member or not member.active:
        raise HTTPException(401, "Email or password is incorrect")

    now = datetime.now(UTC)
    db.execute(delete(LoginSession).where(LoginSession.expires_at <= now))
    if prior_token:
        db.execute(
            delete(LoginSession).where(LoginSession.token_hash == digest(prior_token))
        )
    if hasher.check_needs_rehash(member.password_hash):
        member.password_hash = hasher.hash(password)
    token = token_urlsafe(32)
    db.add(
        LoginSession(
            token_hash=digest(token), member_id=member.id, expires_at=now + SESSION_AGE
        )
    )
    db.commit()
    return token
