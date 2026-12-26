"""Phase 10: numbers of deleted viewpoints and audio results are not given out again, because pins point to them.

Revision ID: 0013
Revises: 0012
Create Date: 2026-12-26
"""

import sqlalchemy as sa
from alembic import op

revision = "0013"
down_revision = "0012"
branch_labels = None
depends_on = None

TABLES = {"viewpoint": "horizon", "audioresult": "audio"}  # table: the kind of pin that points to it


def upgrade() -> None:
    conn = op.get_bind()
    for table, kind in TABLES.items():
        with op.batch_alter_table(table, recreate="always", table_kwargs={"sqlite_autoincrement": True}):
            pass
        # a pin may already point to a number that is gone
        top = conn.execute(sa.text(
            f"SELECT max(coalesce((SELECT max(id) FROM {table}), 0), "
            "coalesce((SELECT max(ref_id) FROM pinned WHERE kind = :kind), 0))"), {"kind": kind}).scalar()
        conn.execute(sa.text("DELETE FROM sqlite_sequence WHERE name = :t"), {"t": table})
        conn.execute(sa.text("INSERT INTO sqlite_sequence (name, seq) VALUES (:t, :n)"), {"t": table, "n": top})


def downgrade() -> None:
    for table in TABLES:
        with op.batch_alter_table(table, recreate="always"):
            pass
