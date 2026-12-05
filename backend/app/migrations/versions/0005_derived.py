"""Phase 4: derived files made by the viewer (processed versions, grabbed frames).

Revision ID: 0005
Revises: 0004
Create Date: 2026-12-05
"""

import sqlalchemy as sa
from alembic import op

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "derived",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("evidence_id", sa.Integer, sa.ForeignKey("evidence.id"), nullable=False, index=True),
        sa.Column("kind", sa.String, nullable=False, server_default="version"),
        sa.Column("label", sa.String, nullable=False, server_default=""),
        sa.Column("recipe_json", sa.String, nullable=False, server_default="[]"),
        sa.Column("report_json", sa.String, nullable=False, server_default="{}"),
        sa.Column("frame_index", sa.Integer),
        sa.Column("frame_time", sa.Float),
        sa.Column("stored_path", sa.String, nullable=False),
        sa.Column("sha256", sa.String, nullable=False, index=True),
        sa.Column("md5", sa.String, nullable=False),
        sa.Column("size", sa.Integer, nullable=False),
        sa.Column("pixel_sha256", sa.String, nullable=False),
        sa.Column("width", sa.Integer, nullable=False),
        sa.Column("height", sa.Integer, nullable=False),
        sa.Column("mime", sa.String, nullable=False, server_default="image/png"),
        sa.Column("parent_sha256", sa.String, nullable=False, server_default=""),
        sa.Column("tool_versions_json", sa.String, nullable=False, server_default="{}"),
        sa.Column("created_at", sa.String, nullable=False, server_default=""),
        sa.Column("notes", sa.String, nullable=False, server_default=""),
    )


def downgrade() -> None:
    op.drop_table("derived")
