from __future__ import annotations

from fastapi import HTTPException

from app.core.case import CaseContext, current_case


def require_case() -> CaseContext:
    ctx = current_case()
    if ctx is None:
        raise HTTPException(status_code=409, detail="No case is open. Open or create a case first.")
    return ctx
