"""Phase 3: timeline events and hidden timeline items.

Revision ID: 0004
Revises: 0003
Create Date: 2026-12-04
"""

import sqlalchemy as sa
from alembic import op

revision = "0004"
down_revision = "0003"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "timelineevent",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("kind", sa.String, nullable=False, server_default="external"),
        sa.Column("time_utc", sa.String, nullable=False, index=True),
        sa.Column("time_end_utc", sa.String),
        sa.Column("time_input", sa.String, nullable=False, server_default=""),
        sa.Column("title", sa.String, nullable=False, server_default=""),
        sa.Column("description", sa.String, nullable=False, server_default=""),
        sa.Column("color", sa.String, nullable=False, server_default=""),
        sa.Column("evidence_id", sa.Integer, sa.ForeignKey("evidence.id")),
        sa.Column("post_id", sa.Integer, sa.ForeignKey("post.id")),
        sa.Column("source", sa.String, nullable=False, server_default="manual"),
        sa.Column("created_at", sa.String, nullable=False, server_default=""),
    )
    op.create_table(
        "timelinehidden",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("item_key", sa.String, nullable=False, unique=True),
        sa.Column("created_at", sa.String, nullable=False, server_default=""),
    )


def downgrade() -> None:
    op.drop_table("timelinehidden")
    op.drop_table("timelineevent")
