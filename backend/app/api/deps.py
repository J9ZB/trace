from __future__ import annotations

from fastapi import Header, HTTPException, Query

from app.core.case import CaseContext, current_case

_DIGITS = "0123456789abcdefghijklmnopqrstuvwxyz"


def case_tag(path: str, created_at: str) -> str:
    """The short name the UI puts on picture and sound addresses. Same sum as caseTag() in lib/caseSwitch.ts."""
    h = 5381
    for ch in f"{path}|{created_at}":
        h = ((h * 33) & 0xFFFFFFFF) ^ ord(ch)
    out = ""
    while h:
        h, d = divmod(h, 36)
        out = _DIGITS[d] + out
    return out or "0"


def require_case(case: str | None = Query(None, include_in_schema=False),
                 x_trace_project: str | None = Header(None, include_in_schema=False)) -> CaseContext:
    ctx = current_case()
    if ctx is None:
        raise HTTPException(status_code=409, detail="Nothing is open. Go to Home and open your workspace.")
    # Every project counts its items from 1. A picture asked for just before a switch must not be answered
    # with the file that has the same number in the next project.
    # The same goes for a change sent from a second window that has not noticed the switch yet.
    for tag in (case, x_trace_project):
        if tag and tag != case_tag(str(ctx.root), ctx.info().created_at):
            raise HTTPException(status_code=410, detail="Another project is open now. Nothing was changed.")
    return ctx
