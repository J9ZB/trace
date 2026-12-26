"""Report API (SPEC §3, §14): one document from what is pinned."""

from __future__ import annotations

import re
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from app.api.deps import require_case
from app.core.case import CaseContext
from app.core.jobs import job_to_dict, manager
from app.services import full_report
from app.services.doc_out import png_bytes

router = APIRouter(prefix="/api/report", tags=["report"])


@router.get("/pictures")
def pictures(ctx: CaseContext = Depends(require_case)) -> list[dict[str, Any]]:
    return full_report.pictures(ctx)


class ReportIn(BaseModel):
    title: str = Field("", max_length=200)
    scope: str = Field("", max_length=20_000)
    pinned: bool = True
    items: bool = True
    timeline: bool = True
    log: bool = True
    pictures: list[str] = Field(default_factory=list, max_length=50)
    board_png: str | None = Field(None, max_length=90_000_000)


@router.post("")
def make(body: ReportIn, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    try:
        board = png_bytes(body.board_png) if body.board_png else None
    except ValueError as exc:
        raise HTTPException(400, "The picture of the board is damaged") from exc
    want = body.model_dump(exclude={"board_png"})
    want["pictures"] = list(dict.fromkeys(body.pictures))
    return job_to_dict(manager.submit("report", lambda job: full_report.write(ctx, job, want, board), ctx.root,
                                      "Making the report"))


@router.get("/exports/{name}")
def export_file(name: str, ctx: CaseContext = Depends(require_case)) -> FileResponse:
    ok = re.fullmatch(r"report-[\w-]+\.(pdf|md|jpg|png|csv)", name) or full_report.PICTURE.fullmatch(name)
    if not ok or not (ctx.exports / name).is_file():
        raise HTTPException(404, "Export not found")
    return FileResponse(ctx.exports / name, filename=name)
