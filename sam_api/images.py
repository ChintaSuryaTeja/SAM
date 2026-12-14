import logging
from datetime import UTC, datetime
from hashlib import sha256
from io import BytesIO
from re import compile
from uuid import UUID, uuid4

from anyio import CapacityLimiter, to_thread
from botocore.exceptions import BotoCoreError, ClientError
from fastapi import APIRouter, HTTPException, Request
from PIL import Image, ImageOps
from pydantic import BaseModel
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from sam_api.auth import CurrentIdentity, Database
from sam_api.database import PendingUpload, StoredFile
from sam_api.files import UPLOAD_GRACE, UploadStorage, clean_uploads

MAX_IMAGE_BYTES = 20 * 1024 * 1024
MAX_IMAGE_PIXELS = 40_000_000
MAX_IMAGE_EDGE = 2048
IMAGE_ID = compile(r"image-[0-9a-f]{64}")
IMAGE_MEDIA_TYPE = "image/webp"
IMAGE_PREFIX = "canvas-images/"
logger = logging.getLogger(__name__)


class CanvasImage(BaseModel):
    id: str
    width: int
    height: int


def encode_image(source: BytesIO) -> tuple[BytesIO, int, int]:
    result = BytesIO()
    try:
        with Image.open(source, formats=["JPEG", "PNG", "WEBP"]) as original:
            if original.width * original.height > MAX_IMAGE_PIXELS:
                raise HTTPException(413, "Choose an image of 40 megapixels or fewer.")
            if getattr(original, "n_frames", 1) != 1:
                raise HTTPException(422, "Choose a still JPEG, PNG, or WebP image.")
            with ImageOps.exif_transpose(original) as oriented:
                has_alpha = (
                    "A" in oriented.getbands() or "transparency" in oriented.info
                )
                with oriented.convert("RGBA" if has_alpha else "RGB") as image:
                    image.thumbnail(
                        (MAX_IMAGE_EDGE, MAX_IMAGE_EDGE), Image.Resampling.LANCZOS
                    )
                    image.save(result, "WEBP", quality=84)
                    width, height = image.size
    except Image.DecompressionBombError:
        raise HTTPException(413, "Choose an image of 40 megapixels or fewer.") from None
    except (OSError, ValueError, SyntaxError):
        raise HTTPException(422, "Choose a valid JPEG, PNG, or WebP image.") from None
    result.seek(0)
    return result, width, height


def save_image(
    db: Session, member: UUID, source: BytesIO, storage: UploadStorage
) -> CanvasImage:
    data, width, height = encode_image(source)
    with data:
        digest = sha256(member.bytes)
        digest.update(data.getbuffer())
        asset = CanvasImage(
            id=f"image-{digest.hexdigest()}", width=width, height=height
        )
        if db.get(StoredFile, asset.id) is not None:
            return asset

        key = f"{IMAGE_PREFIX}{uuid4().hex}.webp"
        db.add(
            PendingUpload(
                object_key=key, cleanup_after=datetime.now(UTC) + UPLOAD_GRACE
            )
        )
        try:
            db.commit()
            with db.begin():
                pending = db.get(PendingUpload, key, with_for_update=True)
                if pending is None:
                    raise HTTPException(503, "The upload expired. Try again.")
                created = db.scalar(
                    insert(StoredFile)
                    .values(
                        id=asset.id,
                        object_key=key,
                        media_type=IMAGE_MEDIA_TYPE,
                        created_by_id=member,
                        updated_by_id=member,
                    )
                    .on_conflict_do_nothing(index_elements=[StoredFile.id])
                    .returning(StoredFile.id)
                )
                if created is not None:
                    storage.save(key, data, IMAGE_MEDIA_TYPE)
                db.delete(pending)
        except (BotoCoreError, ClientError, OSError, SQLAlchemyError) as error:
            db.rollback()
            # An interrupted R2 request may finish after this handler returns.
            status = (
                error.response.get("ResponseMetadata", {}).get("HTTPStatusCode", 0)
                if isinstance(error, ClientError)
                else 0
            )
            if not isinstance(error, BotoCoreError) and status < 500:
                try:
                    clean_uploads(db, storage, key)
                except SQLAlchemyError:
                    logger.warning("Could not check a failed image upload. Will retry.")
            if isinstance(error, SQLAlchemyError):
                raise HTTPException(
                    503, "Could not save the image. Try again."
                ) from None
            raise HTTPException(502, "Could not store the image. Try again.") from None
    return asset


def image_routes(storage: UploadStorage) -> APIRouter:
    router = APIRouter()
    processing = CapacityLimiter(2)

    @router.post("/canvas-images", status_code=201)
    async def upload_image(
        request: Request, db: Database, identity: CurrentIdentity
    ) -> CanvasImage:
        with BytesIO() as source:
            async for chunk in request.stream():
                if source.tell() + len(chunk) > MAX_IMAGE_BYTES:
                    raise HTTPException(413, "Choose an image of 20 MiB or smaller.")
                source.write(chunk)
            source.seek(0)
            return await to_thread.run_sync(
                save_image, db, identity.member.id, source, storage, limiter=processing
            )

    return router
