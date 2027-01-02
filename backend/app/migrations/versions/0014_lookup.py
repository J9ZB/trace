"""Phase 16: the questions of the Look up page, with the answers of every source.

Revision ID: 0014
Revises: 0013
Create Date: 2027-01-02
"""

import sqlalchemy as sa
from alembic import op

revision = "0014"
down_revision = "0013"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "lookup", sa.Column("id", sa.Integer, primary_key=True),
        *[sa.Column(name, sa.String, nullable=False, server_default=default) for name, default in (
            ("kind", ""), ("target", ""), ("status", "running"), ("results_json", "{}"), ("created_at", ""))],
        sqlite_autoincrement=True)


def downgrade() -> None:
    op.drop_table("lookup")
