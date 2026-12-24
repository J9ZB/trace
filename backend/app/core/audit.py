"""Append-only, hash-chained audit log.

entry_hash = sha256(prev_hash + canonical_json(entry)) where entry holds every stored column
except the two hashes. The first entry chains from GENESIS. A mirror of every entry is appended
to log/audit.jsonl so a tampered database row can be compared to what was originally written.
"""

from __future__ import annotations

import json
import threading
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from functools import partial
from typing import TYPE_CHECKING, Any

from sqlalchemy import event
from sqlmodel import Session, col, select

from app.core.hashing import canonical_json, sha256_text
from app.models import AuditLog, utcnow_iso

if TYPE_CHECKING:
    from app.core.case import CaseContext

GENESIS = "0" * 64


def entry_payload(row: AuditLog) -> dict[str, Any]:
    return {
        "id": row.id,
        "ts_utc": row.ts_utc,
        "actor": row.actor,
        "action": row.action,
        "target_type": row.target_type,
        "target_id": row.target_id,
        "details_json": row.details_json,
    }


def compute_hash(prev_hash: str, row: AuditLog) -> str:
    return sha256_text(prev_hash + canonical_json(entry_payload(row)))


class AuditLogger:
    def __init__(self, ctx: CaseContext) -> None:
        self.ctx = ctx
        self._lock = threading.Lock()

    def log(
        self,
        action: str,
        target_type: str = "",
        target_id: str | int = "",
        details: dict[str, Any] | None = None,
        actor: str | None = None,
    ) -> AuditLog:
        with self.together() as (s, append):
            return append(action, target_type, target_id, details, actor)

    @contextmanager
    def together(self) -> Iterator[tuple[Session, Callable[..., AuditLog]]]:
        """A session plus an `append` that commits the session's changes and their log entry in ONE transaction,
        so a change can never be saved without its entry. The lock is taken before the first write."""
        with self._lock, self.ctx.session() as s:
            unsaved: list[bool] = []
            event.listen(s, "after_flush", lambda *_: unsaved.append(True))
            event.listen(s, "after_commit", lambda *_: unsaved.clear())
            yield s, partial(self._append, s)
            if unsaved or s.new or s.dirty or s.deleted:
                raise RuntimeError("A change was made after its log entry and would be lost: change first, then append")

    def _append(
        self,
        s: Session,
        action: str,
        target_type: str = "",
        target_id: str | int = "",
        details: dict[str, Any] | None = None,
        actor: str | None = None,
    ) -> AuditLog:
        last = s.exec(select(AuditLog).order_by(col(AuditLog.id).desc()).limit(1)).first()
        prev_hash = last.entry_hash if last else GENESIS
        next_id = (last.id or 0) + 1 if last else 1
        row = AuditLog(
            id=next_id,
            ts_utc=utcnow_iso(),
            actor=actor or self.ctx.examiner(),
            action=action,
            target_type=target_type,
            target_id=str(target_id),
            details_json=canonical_json(details or {}),
            prev_hash=prev_hash,
            entry_hash="",
        )
        row.entry_hash = compute_hash(prev_hash, row)
        s.add(row)
        s.commit()
        s.refresh(row)
        with open(self.ctx.audit_jsonl, "a", encoding="utf-8") as f:
            f.write(json.dumps(row.model_dump(), ensure_ascii=False) + "\n")
        return row

    def verify(self) -> dict[str, Any]:
        """Re-walk the chain. Reports every break with the row id and what is wrong."""
        mirror: dict[int, dict[str, Any]] = {}
        if self.ctx.audit_jsonl.exists():
            with open(self.ctx.audit_jsonl, encoding="utf-8") as f:
                for line in f:
                    line = line.strip()
                    if line:
                        try:
                            obj = json.loads(line)
                            mirror[int(obj["id"])] = obj
                        except (ValueError, KeyError):
                            continue

        breaks: list[dict[str, Any]] = []
        with self.ctx.session() as s:
            rows = list(s.exec(select(AuditLog).order_by(col(AuditLog.id))))
        expected_prev = GENESIS
        expected_id = 1
        for row in rows:
            if row.id != expected_id:
                breaks.append({"id": row.id, "reason": "id_gap",
                               "message": f"Entries {expected_id}–{(row.id or 0) - 1} are missing"})
            if row.prev_hash != expected_prev:
                breaks.append({"id": row.id, "reason": "prev_hash_mismatch",
                               "message": "prev_hash does not match the previous entry's hash "
                                          "(an entry was removed, inserted or reordered)",
                               "expected": expected_prev, "found": row.prev_hash})
            recomputed = compute_hash(row.prev_hash, row)
            if recomputed != row.entry_hash:
                diff: dict[str, Any] = {}
                m = mirror.get(row.id or 0)
                if m:
                    for k, v in row.model_dump().items():
                        if k in m and m[k] != v:
                            diff[k] = {"logged": m[k], "now": v}
                breaks.append({"id": row.id, "reason": "content_modified",
                               "message": "Entry content no longer matches its hash",
                               "expected": row.entry_hash, "found": recomputed, "changed_fields": diff})
            expected_prev = row.entry_hash
            expected_id = (row.id or 0) + 1
        return {
            "ok": not breaks,
            "count": len(rows),
            "last_hash": expected_prev if rows else GENESIS,
            "first_break_id": breaks[0]["id"] if breaks else None,
            "breaks": breaks,
            "verified_at": utcnow_iso(),
        }
