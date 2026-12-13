"""Store versioned shared scenes on project tabs."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "20261214_canvas_scene"
down_revision = "20261212_tab_revision"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "project_tabs",
        sa.Column("scene_revision", sa.Integer(), nullable=False, server_default="0"),
    )
    op.add_column(
        "project_tabs", sa.Column("scene", JSONB(), nullable=False, server_default="{}")
    )


def downgrade() -> None:
    op.drop_column("project_tabs", "scene")
    op.drop_column("project_tabs", "scene_revision")
