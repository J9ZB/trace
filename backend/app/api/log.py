from __future__ import annotations

import csv
import io
import json
from typing import Any

from fastapi import APIRouter, Depends, Query
from fastapi.responses import Response
from sqlmodel import col, func, select

from app.api.deps import require_case
from app.core.case import CaseContext
from app.models import AuditLog

router = APIRouter(prefix="/api/log", tags=["log"])


def _filtered(action: str | None, target_type: str | None, since: str | None, until: str | None,
              q: str | None) -> Any:
    stmt = select(AuditLog)
    if action:
        stmt = stmt.where(col(AuditLog.action).startswith(action))
    if target_type:
        stmt = stmt.where(AuditLog.target_type == target_type)
    if since:
        stmt = stmt.where(AuditLog.ts_utc >= since)
    if until:
        stmt = stmt.where(AuditLog.ts_utc <= until)
    if q:
        stmt = stmt.where(col(AuditLog.details_json).like(f"%{q}%") | col(AuditLog.target_id).like(f"%{q}%"))
    return stmt


@router.get("")
def list_log(
    action: str | None = None,
    target_type: str | None = None,
    since: str | None = None,
    until: str | None = None,
    q: str | None = None,
    offset: int = 0,
    limit: int = Query(200, le=2000),
    ctx: CaseContext = Depends(require_case),
) -> dict[str, Any]:
    stmt = _filtered(action, target_type, since, until, q)
    with ctx.session() as s:
        total = s.exec(select(func.count()).select_from(stmt.subquery())).one()
        rows = s.exec(stmt.order_by(col(AuditLog.id).desc()).offset(offset).limit(limit)).all()
        actions = sorted(set(s.exec(select(AuditLog.action).distinct()).all()))
        targets = sorted(t for t in set(s.exec(select(AuditLog.target_type).distinct()).all()) if t)
    items = []
    for r in rows:
        d = r.model_dump()
        d["details"] = json.loads(r.details_json or "{}")
        items.append(d)
    return {"total": total, "items": items, "actions": actions, "target_types": targets}


@router.post("/verify")
def verify(ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    result = ctx.audit.verify()
    # Record the check itself (the new entry chains from whatever is there now).
    ctx.audit.log("log.verify", "log", "", {"ok": result["ok"], "count": result["count"],
                                            "breaks": [b["id"] for b in result["breaks"]],
                                            "last_hash": result["last_hash"]})
    return result


@router.get("/export")
def export_log(format: str = Query("csv", pattern="^(csv|jsonl)$"),
               ctx: CaseContext = Depends(require_case)) -> Response:
    with ctx.session() as s:
        rows = s.exec(select(AuditLog).order_by(col(AuditLog.id))).all()
    slug = ctx.info().slug
    fields = ["id", "ts_utc", "actor", "action", "target_type", "target_id", "details_json",
              "prev_hash", "entry_hash"]
    if format == "jsonl":
        body = "".join(json.dumps(r.model_dump(), ensure_ascii=False) + "\n" for r in rows)
        media, ext = "application/x-ndjson", "jsonl"
    else:
        buf = io.StringIO()
        w = csv.DictWriter(buf, fieldnames=fields)
        w.writeheader()
        for r in rows:
            w.writerow(r.model_dump())
        body, media, ext = "﻿" + buf.getvalue(), "text/csv", "csv"
    ctx.audit.log("log.export", "log", "", {"format": format, "entries": len(rows)})
    return Response(body, media_type=media,
                    headers={"Content-Disposition": f'attachment; filename="{slug}-audit-log.{ext}"'})
