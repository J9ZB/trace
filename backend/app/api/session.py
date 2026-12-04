"""Examination sessions: who worked on the case, when, and on which subject account."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlmodel import col, select

from app.api.deps import require_case
from app.core.case import CaseContext
from app.models import ExamSession, utcnow_iso

router = APIRouter(prefix="/api/session", tags=["session"])


class StartIn(BaseModel):
    notes: str = ""


def _active(ctx: CaseContext) -> ExamSession | None:
    with ctx.session() as s:
        return s.exec(select(ExamSession).where(col(ExamSession.ended_at).is_(None))
                      .order_by(col(ExamSession.id).desc())).first()


@router.get("")
def get_sessions(ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    with ctx.session() as s:
        rows = s.exec(select(ExamSession).order_by(col(ExamSession.id).desc()).limit(200)).all()
    active = next((r for r in rows if r.ended_at is None), None)
    return {"active": active.model_dump() if active else None, "history": [r.model_dump() for r in rows]}


@router.post("/start")
def start_session(body: StartIn, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    if _active(ctx):
        raise HTTPException(409, "A session is already running; stop it first")
    info = ctx.info()
    sess = ExamSession(examiner=ctx.examiner(), account_id=info.current_account_id, notes=body.notes.strip())
    with ctx.session() as s:
        s.add(sess)
        s.commit()
        s.refresh(sess)
    ctx.audit.log("session.start", "session", sess.id or "", sess.model_dump(exclude={"id"}))
    return get_sessions(ctx)


@router.post("/stop")
def stop_session(ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    act = _active(ctx)
    if not act:
        raise HTTPException(409, "No session is running")
    with ctx.session() as s:
        row = s.get(ExamSession, act.id)
        assert row is not None
        row.ended_at = utcnow_iso()
        s.add(row)
        s.commit()
        s.refresh(row)
    ctx.audit.log("session.stop", "session", row.id or "", {"started_at": row.started_at, "ended_at": row.ended_at})
    return get_sessions(ctx)
