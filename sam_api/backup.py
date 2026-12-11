import argparse
import os
import shutil
import subprocess
import sys
from contextlib import closing
from datetime import UTC, datetime
from hashlib import file_digest
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import TYPE_CHECKING
from uuid import uuid4

from sqlalchemy.engine import URL, make_url

from sam_api.files import r2_client

if TYPE_CHECKING:
    from mypy_boto3_s3 import S3Client


def dump_database(database_url: str, destination: Path) -> None:
    url = make_url(database_url)
    target = URL.create(
        "postgresql",
        username=url.username,
        host=url.host,
        port=url.port,
        database=url.database,
        query=url.query,
    )
    environment = dict(os.environ)
    if url.password is not None:
        environment["PGPASSWORD"] = url.password
    subprocess.run(
        [
            "pg_dump",
            "--dbname",
            target.render_as_string(),
            "--format=custom",
            "--no-password",
            "--no-owner",
            "--no-acl",
            "--exclude-table-data=*.login_sessions",
            "--exclude-table-data=*.login_windows",
            "--exclude-table-data=*.pending_uploads",
            "--file",
            str(destination),
        ],
        env=environment,
        check=True,
    )
    subprocess.run(
        ["pg_restore", "--list", str(destination)],
        stdout=subprocess.DEVNULL,
        check=True,
    )


def archive_checksum(path: Path) -> str:
    with path.open("rb") as archive:
        return file_digest(archive, "sha256").hexdigest()


def upload_backup(client: "S3Client", bucket: str, key: str, path: Path) -> str:
    checksum = archive_checksum(path)
    client.upload_file(
        str(path), bucket, key, ExtraArgs={"Metadata": {"sha256": checksum}}
    )
    stored = client.head_object(Bucket=bucket, Key=key)
    if (
        stored["Metadata"].get("sha256") != checksum
        or stored["ContentLength"] != path.stat().st_size
    ):
        raise RuntimeError("The stored backup failed verification")
    return checksum


def fetch_backup(client: "S3Client", bucket: str, key: str, path: Path) -> None:
    client.download_file(bucket, key, str(path))
    metadata = client.head_object(Bucket=bucket, Key=key)
    if archive_checksum(path) != metadata["Metadata"].get("sha256"):
        raise RuntimeError("The downloaded backup failed checksum verification")


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Create or retrieve a private SAM database backup"
    )
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("create")
    commands.add_parser("fetch").add_argument("key")
    args = parser.parse_args()

    bucket = os.environ["SAM_BACKUP_BUCKET"]
    with (
        TemporaryDirectory(prefix="sam-backup-") as directory,
        closing(r2_client(os.environ["SAM_R2_ENDPOINT"])) as client,
    ):
        archive = Path(directory) / "sam.dump"
        if args.command == "create":
            dump_database(os.environ["SAM_DATABASE_URL"], archive)
            timestamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
            key = f"database/sam-{timestamp}-{uuid4().hex[:8]}.dump"
            checksum = upload_backup(client, bucket, key, archive)
            print(
                f"Uploaded {key} ({archive.stat().st_size} bytes, SHA-256 {checksum})"
            )
        else:
            fetch_backup(client, bucket, args.key, archive)
            with archive.open("rb") as source:
                shutil.copyfileobj(source, sys.stdout.buffer)


if __name__ == "__main__":
    main()
