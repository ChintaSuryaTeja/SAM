from fastapi.testclient import TestClient

from sam_api.main import app


def test_health() -> None:
    with TestClient(app) as client:
        response = client.get("/api/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_prototype_reference_supports_byte_ranges() -> None:
    with TestClient(app) as client:
        response = client.get(
            "/api/prototype/field-notes.pdf", headers={"Range": "bytes=0-7"}
        )

    assert response.status_code == 206
    assert response.headers["content-type"] == "application/pdf"
    assert response.content == b"%PDF-1.4"
