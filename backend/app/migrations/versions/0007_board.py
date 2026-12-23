"""Phase 6: investigation board (cards, groups, threads, revision).

Revision ID: 0007
Revises: 0006
Create Date: 2026-12-23
"""

import sqlalchemy as sa
from alembic import op

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "boardcard",
        sa.Column("id", sa.String, primary_key=True),
        sa.Column("type", sa.String, nullable=False, index=True),
        sa.Column("ref_id", sa.Integer),
        sa.Column("x", sa.Float, nullable=False, server_default="0"),
        sa.Column("y", sa.Float, nullable=False, server_default="0"),
        sa.Column("w", sa.Float, nullable=False, server_default="220"),
        sa.Column("h", sa.Float, nullable=False, server_default="180"),
        sa.Column("data_json", sa.String, nullable=False, server_default="{}"),
        sa.Column("created_at", sa.String, nullable=False, server_default=""),
    )
    op.create_table(
        "boardgroup",
        sa.Column("id", sa.String, primary_key=True),
        sa.Column("name", sa.String, nullable=False, server_default=""),
        sa.Column("color", sa.String, nullable=False, server_default="#2dd4bf"),
        sa.Column("card_ids_json", sa.String, nullable=False, server_default="[]"),
    )
    op.create_table(
        "boardedge",
        sa.Column("id", sa.String, primary_key=True),
        sa.Column("source_card", sa.String, sa.ForeignKey("boardcard.id"), nullable=False, index=True),
        sa.Column("target_card", sa.String, sa.ForeignKey("boardcard.id"), nullable=False, index=True),
        sa.Column("label", sa.String, nullable=False, server_default=""),
        sa.Column("relation", sa.String, nullable=False, server_default="related"),
        sa.Column("color", sa.String, nullable=False, server_default="#94a3b8"),
        sa.Column("style", sa.String, nullable=False, server_default="solid"),
    )
    op.create_table(
        "boardstate",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("revision", sa.Integer, nullable=False, server_default="0"),
    )


def downgrade() -> None:
    for t in ("boardstate", "boardedge", "boardgroup", "boardcard"):
        op.drop_table(t)
