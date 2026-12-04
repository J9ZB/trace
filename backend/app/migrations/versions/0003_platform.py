"""Phase 2: posts, post media, web captures, examination sessions, account fields.

Revision ID: 0003
Revises: 0002
Create Date: 2026-12-04
"""

import sqlalchemy as sa
from alembic import op

revision = "0003"
down_revision = "0002"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("account") as b:
        b.add_column(sa.Column("platform_user_id", sa.String, nullable=False, server_default=""))
        b.add_column(sa.Column("source", sa.String, nullable=False, server_default="manual"))
        b.add_column(sa.Column("created_at", sa.String, nullable=False, server_default=""))
    with op.batch_alter_table("case_info") as b:
        b.add_column(sa.Column("current_account_id", sa.Integer, nullable=True))

    op.create_table(
        "post",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("account_id", sa.Integer, sa.ForeignKey("account.id"), index=True),
        sa.Column("platform", sa.String, nullable=False, index=True),
        sa.Column("kind", sa.String, nullable=False, server_default="post"),
        sa.Column("post_url", sa.String, nullable=False, server_default=""),
        sa.Column("title", sa.String, nullable=False, server_default=""),
        sa.Column("text", sa.String, nullable=False, server_default=""),
        sa.Column("posted_at_utc", sa.String, index=True),
        sa.Column("posted_time_source", sa.String, nullable=False, server_default=""),
        sa.Column("posted_time_input", sa.String, nullable=False, server_default=""),
        sa.Column("hashtags_json", sa.String, nullable=False, server_default="[]"),
        sa.Column("mentions_json", sa.String, nullable=False, server_default="[]"),
        sa.Column("links_json", sa.String, nullable=False, server_default="[]"),
        sa.Column("place_json", sa.String),
        sa.Column("raw_json", sa.String, nullable=False, server_default="{}"),
        sa.Column("source", sa.String, nullable=False, server_default="manual"),
        sa.Column("source_ref", sa.String, nullable=False, server_default=""),
        sa.Column("fingerprint", sa.String, nullable=False, unique=True, index=True),
        sa.Column("created_at", sa.String, nullable=False),
        sa.Column("notes", sa.String, nullable=False, server_default=""),
    )
    op.create_table(
        "postmedia",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("post_id", sa.Integer, sa.ForeignKey("post.id"), nullable=False, index=True),
        sa.Column("evidence_id", sa.Integer, sa.ForeignKey("evidence.id"), index=True),
        sa.Column("position", sa.Integer, nullable=False, server_default="0"),
        sa.Column("uri", sa.String, nullable=False, server_default=""),
        sa.Column("taken_at_utc", sa.String),
        sa.Column("uploaded_at_utc", sa.String),
        sa.Column("upload_ip", sa.String),
        sa.Column("lat", sa.Float),
        sa.Column("lon", sa.Float),
        sa.Column("camera", sa.String),
        sa.Column("title", sa.String, nullable=False, server_default=""),
        sa.Column("description", sa.String, nullable=False, server_default=""),
        sa.Column("raw_json", sa.String, nullable=False, server_default="{}"),
    )
    op.create_table(
        "capture",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("url", sa.String, nullable=False),
        sa.Column("final_url", sa.String, nullable=False, server_default=""),
        sa.Column("title", sa.String, nullable=False, server_default=""),
        sa.Column("captured_at", sa.String, nullable=False, index=True),
        sa.Column("finished_at", sa.String),
        sa.Column("http_status", sa.Integer),
        sa.Column("headers_json", sa.String, nullable=False, server_default="{}"),
        sa.Column("redirects_json", sa.String, nullable=False, server_default="[]"),
        sa.Column("evidence_ids_json", sa.String, nullable=False, server_default="{}"),
        sa.Column("sha256s_json", sa.String, nullable=False, server_default="{}"),
        sa.Column("browser", sa.String, nullable=False, server_default=""),
        sa.Column("media_status", sa.String, nullable=False, server_default=""),
        sa.Column("highlights_json", sa.String, nullable=False, server_default="[]"),
        sa.Column("account_id", sa.Integer, sa.ForeignKey("account.id")),
        sa.Column("post_id", sa.Integer, sa.ForeignKey("post.id")),
        sa.Column("notes", sa.String, nullable=False, server_default=""),
    )
    op.create_table(
        "examsession",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("examiner", sa.String, nullable=False, server_default=""),
        sa.Column("started_at", sa.String, nullable=False),
        sa.Column("ended_at", sa.String),
        sa.Column("account_id", sa.Integer, sa.ForeignKey("account.id")),
        sa.Column("notes", sa.String, nullable=False, server_default=""),
    )
    op.create_index("ix_evidence_account_id", "evidence", ["account_id"])
    op.create_index("ix_evidence_source", "evidence", ["source"])


def downgrade() -> None:
    op.drop_index("ix_evidence_source", "evidence")
    op.drop_index("ix_evidence_account_id", "evidence")
    for t in ("examsession", "capture", "postmedia", "post"):
        op.drop_table(t)
    with op.batch_alter_table("case_info") as b:
        b.drop_column("current_account_id")
    with op.batch_alter_table("account") as b:
        b.drop_column("created_at")
        b.drop_column("source")
        b.drop_column("platform_user_id")
