"""Phase 0 foundation tables: case_info, account, evidence, auditlog, job.

Revision ID: 0001
Revises:
Create Date: 2026-12-04
"""

import sqlalchemy as sa
from alembic import op

revision = "0001"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "case_info",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("name", sa.String, nullable=False),
        sa.Column("slug", sa.String, nullable=False),
        sa.Column("description", sa.String, nullable=False, server_default=""),
        sa.Column("created_at", sa.String, nullable=False),
        sa.Column("timezone_default", sa.String, nullable=False, server_default="UTC"),
        sa.Column("examiner_name", sa.String, nullable=False, server_default=""),
    )
    op.create_table(
        "account",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("platform", sa.String, nullable=False),
        sa.Column("handle", sa.String, nullable=False),
        sa.Column("display_name", sa.String, nullable=False, server_default=""),
        sa.Column("profile_url", sa.String, nullable=False, server_default=""),
        sa.Column("notes", sa.String, nullable=False, server_default=""),
    )
    op.create_table(
        "evidence",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("kind", sa.String, nullable=False, index=True),
        sa.Column("original_name", sa.String, nullable=False),
        sa.Column("original_path", sa.String, nullable=False, server_default=""),
        sa.Column("stored_path", sa.String, nullable=False),
        sa.Column("sha256", sa.String, nullable=False, unique=True, index=True),
        sa.Column("md5", sa.String, nullable=False),
        sa.Column("size", sa.Integer, nullable=False),
        sa.Column("mime", sa.String, nullable=False),
        sa.Column("imported_at", sa.String, nullable=False),
        sa.Column("source", sa.String, nullable=False, server_default="file"),
        sa.Column("source_ref", sa.String, nullable=False, server_default=""),
        sa.Column("account_id", sa.Integer, sa.ForeignKey("account.id"), nullable=True),
        sa.Column("post_id", sa.Integer, nullable=True),
        sa.Column("notes", sa.String, nullable=False, server_default=""),
    )
    op.create_table(
        "auditlog",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("ts_utc", sa.String, nullable=False, index=True),
        sa.Column("actor", sa.String, nullable=False),
        sa.Column("action", sa.String, nullable=False, index=True),
        sa.Column("target_type", sa.String, nullable=False, server_default=""),
        sa.Column("target_id", sa.String, nullable=False, server_default=""),
        sa.Column("details_json", sa.String, nullable=False, server_default="{}"),
        sa.Column("prev_hash", sa.String, nullable=False),
        sa.Column("entry_hash", sa.String, nullable=False),
    )
    op.create_table(
        "job",
        sa.Column("id", sa.String, primary_key=True),
        sa.Column("type", sa.String, nullable=False),
        sa.Column("status", sa.String, nullable=False),
        sa.Column("progress", sa.Float, nullable=False, server_default="0"),
        sa.Column("message", sa.String, nullable=False, server_default=""),
        sa.Column("created_at", sa.String, nullable=False),
        sa.Column("finished_at", sa.String, nullable=True),
        sa.Column("error", sa.String, nullable=True),
        sa.Column("result_json", sa.String, nullable=True),
    )


def downgrade() -> None:
    for t in ("job", "auditlog", "evidence", "account", "case_info"):
        op.drop_table(t)
