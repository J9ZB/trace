"""Phase 8: viewpoints with their horizon, and skylines drawn on pictures.

Revision ID: 0009
Revises: 0008
Create Date: 2026-12-24
"""

import sqlalchemy as sa
from alembic import op

revision = "0009"
down_revision = "0008"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "viewpoint",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("label", sa.String, nullable=False),
        sa.Column("name", sa.String, nullable=False, server_default=""),
        sa.Column("lat", sa.Float, nullable=False),
        sa.Column("lon", sa.Float, nullable=False),
        sa.Column("observer_m", sa.Float, nullable=False, server_default="1.6"),
        sa.Column("range_km", sa.Float, nullable=False, server_default="25"),
        sa.Column("sea_flat", sa.Boolean, nullable=False, server_default=sa.true()),
        sa.Column("source_evidence_id", sa.Integer, sa.ForeignKey("evidence.id"), index=True),
        sa.Column("horizon_json", sa.String),
        sa.Column("computed_at", sa.String),
        sa.Column("created_at", sa.String, nullable=False, server_default=""),
    )
    op.create_table(
        "skyline",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("evidence_id", sa.Integer, sa.ForeignKey("evidence.id"), nullable=False, index=True),
        sa.Column("frame", sa.Integer),
        sa.Column("trace_json", sa.String, nullable=False, server_default="[]"),
        sa.Column("trace_source", sa.String, nullable=False, server_default=""),
        sa.Column("fov_deg", sa.Float, nullable=False, server_default="60"),
        sa.Column("fov_source", sa.String, nullable=False, server_default=""),
        sa.Column("heading_deg", sa.Float),
        sa.Column("tolerance_deg", sa.Float, nullable=False, server_default="180"),
        sa.Column("result_json", sa.String),
        sa.Column("evidence_sha256", sa.String, nullable=False, server_default=""),
        sa.Column("created_at", sa.String, nullable=False, server_default=""),
        sa.Column("updated_at", sa.String, nullable=False, server_default=""),
    )


def downgrade() -> None:
    op.drop_table("skyline")
    op.drop_table("viewpoint")
