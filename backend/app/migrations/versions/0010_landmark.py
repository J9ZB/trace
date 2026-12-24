"""Phase 9: Landmark maps with pins and measurements, and text marked on web pages.

Revision ID: 0010
Revises: 0009
Create Date: 2026-12-24
"""

import sqlalchemy as sa
from alembic import op

revision = "0010"
down_revision = "0009"
branch_labels = None
depends_on = None


def _text(name: str, default: str = "") -> sa.Column:
    return sa.Column(name, sa.String, nullable=False, server_default=default)


def upgrade() -> None:
    op.create_table("mapproject", sa.Column("id", sa.Integer, primary_key=True), _text("name"), _text("created_at"),
                    sqlite_autoincrement=True)
    op.create_table(
        "mappin",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("project_id", sa.Integer, sa.ForeignKey("mapproject.id"), nullable=False, index=True),
        sa.Column("lat", sa.Float, nullable=False),
        sa.Column("lon", sa.Float, nullable=False),
        _text("label"),
        _text("note"),
        _text("colour", "#2dd4bf"),
        _text("icon", "pin"),
        sa.Column("evidence_id", sa.Integer, sa.ForeignKey("evidence.id"), index=True),
        sa.Column("frame", sa.Integer),
        sa.Column("crop_json", sa.String),
        _text("how"),
        _text("created_at"),
        _text("updated_at"),
        sqlite_autoincrement=True,  # a deleted pin's number is not given out again: cards on the board point to it
    )
    op.create_table(
        "mapshape",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("project_id", sa.Integer, sa.ForeignKey("mapproject.id"), nullable=False, index=True),
        _text("kind"),
        _text("label"),
        _text("colour", "#ffa047"),
        _text("points_json", "[]"),
        sa.Column("pin_a", sa.Integer, sa.ForeignKey("mappin.id"), index=True),
        sa.Column("pin_b", sa.Integer, sa.ForeignKey("mappin.id"), index=True),
        _text("created_at"),
        sqlite_autoincrement=True,
    )
    op.create_table(
        "highlight",
        sa.Column("id", sa.Integer, primary_key=True),
        _text("url"),
        _text("title"),
        _text("text"),
        _text("before"),
        _text("after"),
        _text("note"),
        _text("sha256"),
        sa.Column("created_at", sa.String, nullable=False, server_default="", index=True),
        sa.Column("capture_id", sa.Integer, sa.ForeignKey("capture.id"), index=True),
        sqlite_autoincrement=True,
    )


def downgrade() -> None:
    for table in ("highlight", "mapshape", "mappin", "mapproject"):
        op.drop_table(table)
