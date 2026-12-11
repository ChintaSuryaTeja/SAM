from pathlib import Path
from typing import Literal

from fastapi import FastAPI
from fastapi.responses import FileResponse
from pydantic import BaseModel

app = FastAPI(title="SAM")
sample_pdf = Path(__file__).parent / "samples" / "field-notes.pdf"


class Health(BaseModel):
    status: Literal["ok"] = "ok"


@app.get("/api/health")
def health() -> Health:
    return Health()


@app.get("/api/prototype/field-notes.pdf", include_in_schema=False)
def prototype_reference() -> FileResponse:
    return FileResponse(sample_pdf, media_type="application/pdf")
