"""Phase 9P: exercises with tasks, clues and ideas, saved sun checks, and a duration on measured lines.

Revision ID: 0011
Revises: 0010
Create Date: 2026-12-24
"""

import sqlalchemy as sa
from alembic import op

revision = "0011"
down_revision = "0010"
branch_labels = None
depends_on = None


def _text(name: str, default: str = "") -> sa.Column:
    return sa.Column(name, sa.String, nullable=False, server_default=default)


def _number(name: str) -> sa.Column:
    return sa.Column(name, sa.Integer, nullable=False, server_default="0")


def _key(name: str, to: str) -> sa.Column:
    return sa.Column(name, sa.Integer, sa.ForeignKey(to), nullable=False, index=True)


def upgrade() -> None:
    op.create_table(
        "exercise", sa.Column("id", sa.Integer, primary_key=True), _text("title"), _text("url"), _text("author"),
        _number("difficulty"), _text("note"), _number("spent_s"), _text("created_at"), sqlite_autoincrement=True)
    op.create_table(
        "exercisemedia", sa.Column("id", sa.Integer, primary_key=True), _key("exercise_id", "exercise.id"),
        _key("evidence_id", "evidence.id"), sa.UniqueConstraint("exercise_id", "evidence_id"))
    op.create_table(
        "exercisetask", sa.Column("id", sa.Integer, primary_key=True), _key("exercise_id", "exercise.id"),
        _text("question"), _text("kind"), _text("answer_json"), _text("sure"), _text("locked_at"),
        _number("locked_spent_s"), _text("hints_json", "[]"), _text("solution_json"), _text("solution_at"),
        _text("result_json"), _text("lesson"), _text("created_at"), sqlite_autoincrement=True)
    op.create_table(
        "clue", sa.Column("id", sa.Integer, primary_key=True), _key("task_id", "exercisetask.id"),
        _text("saw"), _text("means"), _text("checked"), _text("source"), _text("confidence", "medium"),
        sa.Column("evidence_id", sa.Integer, sa.ForeignKey("evidence.id"), index=True),
        sa.Column("frame", sa.Integer), _text("crop_json"), _text("created_at"), _text("updated_at"),
        sqlite_autoincrement=True)
    op.create_table(
        "idea", sa.Column("id", sa.Integer, primary_key=True), _key("task_id", "exercisetask.id"),
        _text("text"), _text("status", "open"), _text("reason"), _text("points_json", "[]"), _text("created_at"),
        _text("updated_at"), sqlite_autoincrement=True)
    op.create_table(
        "suncheck", sa.Column("id", sa.Integer, primary_key=True), _text("name"), _text("kind"),
        _text("inputs_json", "{}"), _text("result_json", "{}"), _text("created_at"), sqlite_autoincrement=True)
    op.add_column("mapshape", sa.Column("duration_s", sa.Float))


def downgrade() -> None:
    with op.batch_alter_table("mapshape") as b:
        b.drop_column("duration_s")
    for table in ("suncheck", "idea", "clue", "exercisetask", "exercisemedia", "exercise"):
        op.drop_table(table)
