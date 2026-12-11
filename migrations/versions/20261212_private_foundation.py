"""Create the private workspace foundation."""

import sqlalchemy as sa
from alembic import op

revision = "20261212_private_foundation"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "members",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("email", sa.String(254), nullable=False, unique=True),
        sa.Column("display_name", sa.String(80), nullable=False),
        sa.Column("avatar_color", sa.String(7), nullable=False),
        sa.Column("password_hash", sa.String(), nullable=False),
        sa.Column("active", sa.Boolean(), nullable=False),
    )
    op.create_table(
        "login_sessions",
        sa.Column("token_hash", sa.String(64), primary_key=True),
        sa.Column("member_id", sa.Uuid(), sa.ForeignKey("members.id"), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_login_sessions_member_id", "login_sessions", ["member_id"])
    op.create_index("ix_login_sessions_expires_at", "login_sessions", ["expires_at"])
    op.create_table(
        "login_windows",
        sa.Column("client", sa.String(64), primary_key=True),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False),
    )
    op.create_index("ix_login_windows_started_at", "login_windows", ["started_at"])
    op.create_table(
        "stored_files",
        sa.Column("id", sa.String(80), primary_key=True),
        sa.Column("object_key", sa.String(512), nullable=False, unique=True),
        sa.Column("media_type", sa.String(80), nullable=False),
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
    )


def downgrade() -> None:
    op.drop_table("stored_files")
    op.drop_table("login_windows")
    op.drop_table("login_sessions")
    op.drop_table("members")
