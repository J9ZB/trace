"""Phase 1: metadata, perceptual hashes, duplicate groups, source mtime.

Revision ID: 0002
Revises: 0001
Create Date: 2026-12-04
"""

import sqlalchemy as sa
from alembic import op

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("evidence") as b:
        b.add_column(sa.Column("source_mtime", sa.String, nullable=True))
    with op.batch_alter_table("case_info") as b:
        b.add_column(sa.Column("last_analysed_at", sa.String, nullable=True))

    op.create_table(
        "metadata",
        sa.Column("evidence_id", sa.Integer, sa.ForeignKey("evidence.id"), primary_key=True),
        sa.Column("raw_exiftool_json", sa.String),
        sa.Column("ffprobe_json", sa.String),
        sa.Column("capture_time_utc", sa.String, index=True),
        sa.Column("capture_time_source", sa.String),
        sa.Column("capture_time_weak", sa.Boolean, nullable=False, server_default=sa.false()),
        sa.Column("tz_offset", sa.String),
        sa.Column("gps_lat", sa.Float),
        sa.Column("gps_lon", sa.Float),
        sa.Column("gps_alt", sa.Float),
        sa.Column("gps_source", sa.String),
        sa.Column("make", sa.String),
        sa.Column("model", sa.String),
        sa.Column("software", sa.String),
        sa.Column("width", sa.Integer),
        sa.Column("height", sa.Integer),
        sa.Column("duration", sa.Float),
        sa.Column("fps", sa.Float),
        sa.Column("codec", sa.String),
        sa.Column("bitrate", sa.Integer),
        sa.Column("audio_channels", sa.Integer),
        sa.Column("sample_rate", sa.Integer),
        sa.Column("has_exif", sa.Boolean),
        sa.Column("metadata_stripped", sa.Boolean),
        sa.Column("jpeg_quality", sa.Integer),
        sa.Column("jpeg_qtables_json", sa.String),
        sa.Column("thumb_mismatch", sa.Boolean),
        sa.Column("thumb_distance", sa.Integer),
        sa.Column("pixel_sha256", sa.String),
        sa.Column("rotation", sa.Integer),
        sa.Column("encoder", sa.String),
        sa.Column("keyframes", sa.Integer),
        sa.Column("audio_codec", sa.String),
        sa.Column("container", sa.String),
        sa.Column("analysed_at", sa.String),
        sa.Column("analysis_version", sa.Integer, nullable=False, server_default="0"),
        sa.Column("errors_json", sa.String, nullable=False, server_default="[]"),
    )
    op.create_table(
        "phash",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("evidence_id", sa.Integer, sa.ForeignKey("evidence.id"), nullable=False, index=True),
        sa.Column("frame_index", sa.Integer, nullable=False, server_default="0"),
        sa.Column("frame_ms", sa.Integer),
        sa.Column("phash", sa.String, nullable=False),
        sa.Column("dhash", sa.String, nullable=False),
        sa.Column("ahash", sa.String, nullable=False),
    )
    op.create_table(
        "duplicategroup",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("method", sa.String, nullable=False),
        sa.Column("threshold", sa.Integer, nullable=False, server_default="0"),
        sa.Column("created_at", sa.String, nullable=False),
    )
    op.create_table(
        "duplicatemember",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("group_id", sa.Integer, sa.ForeignKey("duplicategroup.id"), nullable=False, index=True),
        sa.Column("evidence_id", sa.Integer, sa.ForeignKey("evidence.id"), nullable=False),
        sa.Column("distance", sa.Float, nullable=False, server_default="0"),
    )


def downgrade() -> None:
    for t in ("duplicatemember", "duplicategroup", "phash", "metadata"):
        op.drop_table(t)
    with op.batch_alter_table("case_info") as b:
        b.drop_column("last_analysed_at")
    with op.batch_alter_table("evidence") as b:
        b.drop_column("source_mtime")
