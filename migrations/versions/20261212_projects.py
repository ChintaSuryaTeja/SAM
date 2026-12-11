"""Add projects, their ordered tabs, and pending uploads."""

import sqlalchemy as sa
from alembic import op

revision = "20261212_projects"
down_revision = "20261212_private_foundation"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "projects",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("problem_statement", sa.String(240), nullable=False),
        sa.Column("pdf_title", sa.String(256), nullable=False),
        sa.Column(
            "pdf_file_id",
            sa.String(80),
            sa.ForeignKey("stored_files.id"),
            nullable=False,
            unique=True,
        ),
        sa.Column("request_id", sa.Uuid(), nullable=False),
        sa.Column("request_digest", sa.String(64), nullable=False),
        sa.Column(
            "created_by_id", sa.Uuid(), sa.ForeignKey("members.id"), nullable=False
        ),
        sa.Column(
            "updated_by_id", sa.Uuid(), sa.ForeignKey("members.id"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.Column("archived_at", sa.DateTime(timezone=True)),
        sa.UniqueConstraint("created_by_id", "request_id"),
    )
    op.create_table(
        "project_tabs",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "project_id",
            sa.Uuid(),
            sa.ForeignKey("projects.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("name", sa.String(80), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.UniqueConstraint("project_id", "position"),
    )
    op.create_table(
        "pending_uploads",
        sa.Column("object_key", sa.String(512), primary_key=True),
        sa.Column("cleanup_after", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index(
        "ix_pending_uploads_cleanup_after", "pending_uploads", ["cleanup_after"]
    )


def downgrade() -> None:
    op.drop_table("pending_uploads")
    op.drop_table("project_tabs")
    op.drop_table("projects")
