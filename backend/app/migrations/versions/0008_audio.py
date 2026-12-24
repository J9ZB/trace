"""Phase 7: Audio Lab annotations and analysis results.

Revision ID: 0008
Revises: 0007
Create Date: 2026-12-24
"""

import sqlalchemy as sa
from alembic import op

revision = "0008"
down_revision = "0007"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "audioannotation",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("evidence_id", sa.Integer, sa.ForeignKey("evidence.id"), nullable=False, index=True),
        sa.Column("shape", sa.String, nullable=False),
        sa.Column("t_start", sa.Float, nullable=False),
        sa.Column("t_end", sa.Float, nullable=False),
        sa.Column("f_low", sa.Float, nullable=False),
        sa.Column("f_high", sa.Float, nullable=False),
        sa.Column("points_json", sa.String, nullable=False, server_default="[]"),
        sa.Column("label", sa.String, nullable=False, server_default=""),
        sa.Column("color", sa.String, nullable=False, server_default="#f59e0b"),
        sa.Column("created_at", sa.String, nullable=False, server_default=""),
    )
    op.create_table(
        "audioresult",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("evidence_id", sa.Integer, sa.ForeignKey("evidence.id"), nullable=False, index=True),
        sa.Column("kind", sa.String, nullable=False, index=True),
        sa.Column("channel", sa.String, nullable=False, server_default="mono"),
        sa.Column("recipe_json", sa.String, nullable=False, server_default="[]"),
        sa.Column("settings_json", sa.String, nullable=False, server_default="{}"),
        sa.Column("result_json", sa.String, nullable=False, server_default="{}"),
        sa.Column("evidence_sha256", sa.String, nullable=False, server_default=""),
        sa.Column("tool_versions_json", sa.String, nullable=False, server_default="{}"),
        sa.Column("created_at", sa.String, nullable=False, server_default=""),
    )


def downgrade() -> None:
    op.drop_table("audioresult")
    op.drop_table("audioannotation")
