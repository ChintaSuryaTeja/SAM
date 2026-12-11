import argparse
import re
from contextlib import closing
from getpass import getpass

from sqlalchemy import create_engine, delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from sam_api.auth import hasher, normalize_email
from sam_api.database import LoginSession, LoginWindow, Member, StoredFile
from sam_api.files import SAMPLE_FILES, SAMPLE_FOLDER, r2_client
from sam_api.settings import Settings


def add_member(db: Session, email: str, name: str, color: str, password: str) -> Member:
    if not 1 <= len(name.strip()) <= 80:
        raise ValueError("Enter a display name of 1 to 80 characters")
    if not re.fullmatch(r"#[a-fA-F0-9]{6}", color):
        raise ValueError("Enter a color in #RRGGBB format")
    member = Member(
        email=normalize_email(email),
        display_name=name.strip(),
        avatar_color=color,
        password_hash=password_hash(password),
    )
    db.add(member)
    try:
        db.flush()
    except IntegrityError:
        raise ValueError("An account already exists with that email") from None
    return member


def password_hash(password: str) -> str:
    if not 15 <= len(password) <= 256:
        raise ValueError("Use a password of 15 to 256 characters")
    return hasher.hash(password)


def revoke_sessions(db: Session, member: Member) -> None:
    db.execute(delete(LoginSession).where(LoginSession.member_id == member.id))


def find_member(db: Session, email: str) -> Member:
    member = db.scalar(
        select(Member).where(Member.email == normalize_email(email)).with_for_update()
    )
    if member is None:
        raise ValueError("No account exists with that email")
    return member


def read_password() -> str:
    password = getpass("Password: ")
    if password != getpass("Confirm password: "):
        raise ValueError("Passwords do not match")
    return password


def seed_samples(db: Session, settings: Settings, member: Member) -> None:
    for file_id, (object_key, media_type) in SAMPLE_FILES.items():
        record = db.get(StoredFile, file_id)
        if record is None:
            db.add(
                StoredFile(
                    id=file_id,
                    object_key=object_key,
                    media_type=media_type,
                    created_by_id=member.id,
                    updated_by_id=member.id,
                )
            )
        else:
            record.updated_by_id = member.id

    if settings.r2_bucket and settings.r2_endpoint:
        with closing(r2_client(settings.r2_endpoint)) as storage:
            for object_key, media_type in SAMPLE_FILES.values():
                with (SAMPLE_FOLDER / object_key).open("rb") as sample:
                    storage.put_object(
                        Bucket=settings.r2_bucket,
                        Key=object_key,
                        Body=sample,
                        ContentType=media_type,
                    )


def main() -> None:
    parser = argparse.ArgumentParser(description="Manage the SAM workspace")
    commands = parser.add_subparsers(dest="command", required=True)
    create = commands.add_parser("add-member")
    create.add_argument("email")
    create.add_argument("name")
    create.add_argument("color")
    for command in ("reset-password", "activate", "deactivate", "seed-samples"):
        commands.add_parser(command).add_argument("email")
    commands.add_parser("clear-restored-sessions")
    args = parser.parse_args()

    settings = Settings.from_env()
    engine = create_engine(settings.database_url, hide_parameters=True)
    try:
        with Session(engine) as db, db.begin():
            match args.command:
                case "add-member":
                    add_member(db, args.email, args.name, args.color, read_password())
                case "reset-password":
                    replacement = password_hash(read_password())
                    member = find_member(db, args.email)
                    member.password_hash = replacement
                    revoke_sessions(db, member)
                case "activate" | "deactivate":
                    member = find_member(db, args.email)
                    member.active = args.command == "activate"
                    revoke_sessions(db, member)
                case "seed-samples":
                    seed_samples(db, settings, find_member(db, args.email))
                case "clear-restored-sessions":
                    db.execute(delete(LoginSession))
                    db.execute(delete(LoginWindow))
                case _:
                    parser.error("Unknown command")
    except ValueError as error:
        parser.error(str(error))
    finally:
        engine.dispose()
    print("Done.")


if __name__ == "__main__":
    main()
