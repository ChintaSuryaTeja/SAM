import httpx
import pytest

from sam_api.main import app


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


@pytest.mark.anyio
async def test_health() -> None:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://sam.test"
    ) as client:
        response = await client.get("/api/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


@pytest.mark.anyio
async def test_prototype_reference_supports_byte_ranges() -> None:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://sam.test"
    ) as client:
        response = await client.get(
            "/api/prototype/field-notes.pdf", headers={"Range": "bytes=0-7"}
        )

    assert response.status_code == 206
    assert response.headers["content-type"] == "application/pdf"
    assert response.content == b"%PDF-1.4"
