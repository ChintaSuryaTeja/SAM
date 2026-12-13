import os
from collections.abc import Generator
from contextlib import contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

import uvicorn
from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session

from sam_api.main import create_app
from sam_api.manage import add_member, seed_samples
from sam_api.settings import Settings

TEST_PASSWORD = "disposable-test-password"
TEST_MEMBERS = (
    ("one@example.test", "Founder One", "#78a48f"),
    ("two@example.test", "Founder Two", "#bd8f65"),
    ("three@example.test", "Founder Three", "#a4a4d9"),
)
BROWSER_PORT = 8100


@contextmanager
def migrated_test_schema(origin: str) -> Generator[Settings]:
    url = make_url(os.environ["SAM_TEST_DATABASE_URL"])
    if not url.database or not url.database.endswith("_test"):
        raise ValueError(
            "SAM_TEST_DATABASE_URL must point to a disposable *_test PostgreSQL database"
        )
    schema = f"verify_{uuid4().hex}"
    test_url = url.update_query_dict({"options": f"-csearch_path={schema}"})
    admin = create_engine(url, hide_parameters=True)
    engine = create_engine(test_url, hide_parameters=True)
    with admin.begin() as connection:
        connection.execute(text(f'CREATE SCHEMA "{schema}"'))
    previous = os.environ.get("SAM_DATABASE_URL")
    try:
        os.environ["SAM_DATABASE_URL"] = test_url.render_as_string(hide_password=False)
        command.upgrade(Config("alembic.ini"), "head")
        with TemporaryDirectory(prefix="sam-test-uploads-") as upload_dir:
            settings = Settings(
                test_url.render_as_string(hide_password=False),
                origin,
                upload_dir=Path(upload_dir),
            )
            with Session(engine) as db, db.begin():
                for email, name, color in TEST_MEMBERS:
                    member = add_member(db, email, name, color, TEST_PASSWORD)
                    if email == TEST_MEMBERS[0][0]:
                        seed_samples(db, settings, member)
            yield settings
    finally:
        if previous is None:
            os.environ.pop("SAM_DATABASE_URL", None)
        else:
            os.environ["SAM_DATABASE_URL"] = previous
        engine.dispose()
        with admin.begin() as connection:
            connection.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
        admin.dispose()


if __name__ == "__main__":
    with migrated_test_schema(f"http://127.0.0.1:{BROWSER_PORT}") as config:
        uvicorn.run(
            create_app(config), host="127.0.0.1", port=BROWSER_PORT, ws_max_size=262144
        )
