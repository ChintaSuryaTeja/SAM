import os
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlsplit


@dataclass(frozen=True)
class Settings:
    database_url: str
    origin: str = "http://127.0.0.1:5173"
    dist: Path = Path("dist")
    r2_bucket: str | None = None
    r2_endpoint: str | None = None
    upload_dir: Path = Path(".sam-local/uploads")

    def __post_init__(self) -> None:
        url = urlsplit(self.origin)
        if (
            self.origin != f"{url.scheme}://{url.netloc}"
            or not url.hostname
            or url.username is not None
            or (
                url.scheme != "https"
                and (
                    url.scheme != "http"
                    or url.hostname not in {"127.0.0.1", "localhost", "::1"}
                )
            )
        ):
            raise ValueError(
                "SAM_ORIGIN must be an HTTPS origin or a loopback HTTP origin"
            )
        if bool(self.r2_endpoint) != bool(self.r2_bucket):
            raise ValueError("Set both SAM_R2_ENDPOINT and SAM_R2_FILE_BUCKET")
        if self.r2_endpoint and not self.r2_endpoint.startswith("https://"):
            raise ValueError("SAM_R2_ENDPOINT must use HTTPS")

    @property
    def secure(self) -> bool:
        return self.origin.startswith("https://")

    @property
    def cookie(self) -> str:
        return "__Host-sam_session" if self.secure else "sam_dev_session"

    @classmethod
    def from_env(cls) -> "Settings":
        return cls(
            database_url=os.environ["SAM_DATABASE_URL"],
            origin=os.getenv("SAM_ORIGIN", "http://127.0.0.1:5173"),
            dist=Path(os.getenv("SAM_DIST", "dist")),
            r2_bucket=os.getenv("SAM_R2_FILE_BUCKET"),
            r2_endpoint=os.getenv("SAM_R2_ENDPOINT"),
            upload_dir=Path(os.getenv("SAM_UPLOAD_DIR", ".sam-local/uploads")),
        )
