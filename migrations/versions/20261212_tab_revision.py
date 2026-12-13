"""Track revisions of each project's tab list."""

import sqlalchemy as sa
from alembic import op

revision = "20261212_tab_revision"
down_revision = "20261212_projects"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "projects",
        sa.Column("tabs_revision", sa.Integer(), nullable=False, server_default="0"),
    )


def downgrade() -> None:
    op.drop_column("projects", "tabs_revision")
