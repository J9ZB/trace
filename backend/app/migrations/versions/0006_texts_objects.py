"""Phase 5: OCR results, object detections, scan state and the full-text search index.

Revision ID: 0006
Revises: 0005
Create Date: 2026-12-06
"""

import sqlalchemy as sa
from alembic import op

revision = "0006"
down_revision = "0005"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "ocrresult",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("evidence_id", sa.Integer, sa.ForeignKey("evidence.id"), nullable=False, index=True),
        sa.Column("frame_index", sa.Integer),
        sa.Column("frame_ms", sa.Integer),
        sa.Column("text", sa.String, nullable=False, server_default=""),
        sa.Column("lang", sa.String, nullable=False, server_default=""),
        sa.Column("boxes_json", sa.String, nullable=False, server_default="[]"),
        sa.Column("confidence", sa.Float, nullable=False, server_default="0"),
        sa.Column("width", sa.Integer, nullable=False, server_default="0"),
        sa.Column("height", sa.Integer, nullable=False, server_default="0"),
        sa.Column("created_at", sa.String, nullable=False, server_default=""),
    )
    op.create_table(
        "detection",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("evidence_id", sa.Integer, sa.ForeignKey("evidence.id"), nullable=False, index=True),
        sa.Column("frame_index", sa.Integer),
        sa.Column("frame_ms", sa.Integer),
        sa.Column("label", sa.String, nullable=False, index=True),
        sa.Column("class_id", sa.Integer, nullable=False, server_default="0"),
        sa.Column("confidence", sa.Float, nullable=False, server_default="0"),
        sa.Column("x", sa.Float, nullable=False, server_default="0"),
        sa.Column("y", sa.Float, nullable=False, server_default="0"),
        sa.Column("w", sa.Float, nullable=False, server_default="0"),
        sa.Column("h", sa.Float, nullable=False, server_default="0"),
        sa.Column("width", sa.Integer, nullable=False, server_default="0"),
        sa.Column("height", sa.Integer, nullable=False, server_default="0"),
        sa.Column("model", sa.String, nullable=False, server_default=""),
        sa.Column("created_at", sa.String, nullable=False, server_default=""),
    )
    op.create_table(
        "scanstate",
        sa.Column("evidence_id", sa.Integer, sa.ForeignKey("evidence.id"), primary_key=True),
        sa.Column("kind", sa.String, primary_key=True),
        sa.Column("settings_json", sa.String, nullable=False, server_default="{}"),
        sa.Column("version", sa.Integer, nullable=False, server_default="0"),
        sa.Column("frames", sa.Integer, nullable=False, server_default="0"),
        sa.Column("found", sa.Integer, nullable=False, server_default="0"),
        sa.Column("error", sa.String, nullable=False, server_default=""),
        sa.Column("scanned_at", sa.String, nullable=False, server_default=""),
    )
    # Full-text index over OCR text, post text, notes and captured page text. Rebuilt from the tables
    # (services/search.py), so it never holds anything the tables do not. ``body`` is normalised text.
    op.execute(
        "CREATE VIRTUAL TABLE search_fts USING fts5("
        "doc_key UNINDEXED, kind UNINDEXED, ref_id UNINDEXED, title, body, "
        "tokenize = 'unicode61 remove_diacritics 2')"
    )
    op.create_table(
        "searchstate",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("signature", sa.String, nullable=False, server_default=""),
        sa.Column("docs", sa.Integer, nullable=False, server_default="0"),
        sa.Column("built_at", sa.String, nullable=False, server_default=""),
    )


def downgrade() -> None:
    op.drop_table("searchstate")
    op.execute("DROP TABLE IF EXISTS search_fts")
    op.drop_table("scanstate")
    op.drop_table("detection")
    op.drop_table("ocrresult")
