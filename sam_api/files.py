import logging
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from shutil import copyfileobj
from typing import TYPE_CHECKING, BinaryIO

import boto3
from anyio import sleep, to_thread
from botocore.exceptions import BotoCoreError, ClientError
from fastapi import HTTPException, Request
from fastapi.responses import FileResponse, Response, StreamingResponse
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session, sessionmaker
from starlette.background import BackgroundTask

from sam_api.database import PendingUpload, StoredFile

if TYPE_CHECKING:
    from mypy_boto3_s3 import S3Client

SAMPLE_FOLDER = Path(__file__).resolve().parent / "samples"
SAMPLE_PDF = "workshop-field-notes"
SAMPLE_IMAGE = "verification-image"
UPLOAD_GRACE = timedelta(minutes=10)
logger = logging.getLogger(__name__)
SAMPLE_FILES = {
    SAMPLE_PDF: ("field-notes.pdf", "application/pdf"),
    SAMPLE_IMAGE: ("verification.png", "image/png"),
}


def r2_client(endpoint: str) -> "S3Client":
    if not endpoint.startswith("https://"):
        raise ValueError("SAM_R2_ENDPOINT must use HTTPS")
    return boto3.client("s3", endpoint_url=endpoint, region_name="auto")  # pyright: ignore[reportUnknownMemberType]


def deliver_file(
    request: Request,
    record: StoredFile,
    client: "S3Client | None",
    bucket: str | None,
    upload_dir: Path,
) -> Response:
    if client is not None and bucket is not None:
        return deliver_r2(request, record, client, bucket)
    folder = (
        upload_dir.resolve()
        if record.object_key.startswith(("projects/", "canvas-images/"))
        else SAMPLE_FOLDER
    )
    path = (folder / record.object_key).resolve()
    if not path.is_relative_to(folder) or not path.is_file():
        raise HTTPException(404, "File not found")
    return FileResponse(path, media_type=record.media_type)


class UploadStorage:
    def __init__(self, folder: Path, client: "S3Client | None", bucket: str | None):
        self.folder = folder.resolve()
        self.client = client
        self.bucket = bucket

    def save(self, key: str, file: BinaryIO, media_type: str) -> None:
        if self.client is not None and self.bucket is not None:
            self.client.put_object(
                Bucket=self.bucket, Key=key, Body=file, ContentType=media_type
            )
            return
        path = self.folder / key
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("wb") as target:
            copyfileobj(file, target)

    def delete(self, key: str) -> None:
        if self.client is not None and self.bucket is not None:
            self.client.delete_object(Bucket=self.bucket, Key=key)
            return
        (self.folder / key).unlink(missing_ok=True)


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
                logger.warning("Could not clean up a pending upload. Will retry.")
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
            logger.warning("Could not check pending uploads. Will retry.")

    while True:
        await to_thread.run_sync(sweep)
        await sleep(60)


def deliver_r2(
    request: Request, record: StoredFile, client: "S3Client", bucket: str
) -> Response:
    headers = {"Accept-Ranges": "bytes"}
    try:
        if request.method == "HEAD":
            metadata = client.head_object(Bucket=bucket, Key=record.object_key)
            headers["Content-Length"] = str(metadata["ContentLength"])
            return Response(headers=headers, media_type=record.media_type)
        byte_range = request.headers.get("range")
        if byte_range and byte_range.startswith("bytes=") and "," not in byte_range:
            result = client.get_object(
                Bucket=bucket, Key=record.object_key, Range=byte_range
            )
        else:
            result = client.get_object(Bucket=bucket, Key=record.object_key)
    except (BotoCoreError, ClientError) as error:
        if isinstance(error, ClientError):
            metadata = error.response.get("ResponseMetadata")
            status = metadata.get("HTTPStatusCode") if metadata else None
            if status == 404:
                raise HTTPException(404, "File not found") from None
            if status == 416:
                try:
                    metadata = client.head_object(Bucket=bucket, Key=record.object_key)
                except (BotoCoreError, ClientError):
                    raise HTTPException(502, "File storage unavailable") from None
                raise HTTPException(
                    416,
                    "Range not satisfiable",
                    headers={"Content-Range": f"bytes */{metadata['ContentLength']}"},
                ) from None
        raise HTTPException(502, "File storage unavailable") from None

    body = result["Body"]

    def chunks() -> Iterator[bytes]:
        try:
            yield from body.iter_chunks(chunk_size=64 * 1024)
        finally:
            body.close()

    headers["Content-Length"] = str(result["ContentLength"])
    if "ContentRange" in result:
        headers["Content-Range"] = result["ContentRange"]
    return StreamingResponse(
        chunks(),
        status_code=206 if "Content-Range" in headers else 200,
        media_type=record.media_type,
        headers=headers,
        background=BackgroundTask(body.close),
    )
