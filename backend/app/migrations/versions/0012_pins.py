"""Phase 10: pins, a personal shortlist in named sections, and the report made from it.

Revision ID: 0012
Revises: 0011
Create Date: 2026-12-26
"""

import sqlalchemy as sa
from alembic import op

revision = "0012"
down_revision = "0011"
branch_labels = None
depends_on = None


def _text(name: str, default: str = "") -> sa.Column:
    return sa.Column(name, sa.String, nullable=False, server_default=default)


def upgrade() -> None:
    op.create_table(
        "pinsection", sa.Column("id", sa.Integer, primary_key=True), _text("name"), _text("text"),
        sa.Column("position", sa.Integer, nullable=False, server_default="0"), _text("created_at"),
        sqlite_autoincrement=True)
    op.create_table(
        "pinned", sa.Column("id", sa.Integer, primary_key=True), _text("kind"),
        sa.Column("ref_id", sa.Integer, nullable=False), sa.Column("frame", sa.Integer), _text("title"),
        _text("note"), sa.Column("section_id", sa.Integer, sa.ForeignKey("pinsection.id"), index=True),
        sa.Column("position", sa.Integer, nullable=False, server_default="0"), _text("created_at"),
        sqlite_autoincrement=True)
    op.create_index("ix_pinned_kind_ref", "pinned", ["kind", "ref_id"])


def downgrade() -> None:
    op.drop_table("pinned")
    op.drop_table("pinsection")
