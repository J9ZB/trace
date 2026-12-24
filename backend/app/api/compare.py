"""Compare two different pictures (SPEC §20)."""

from __future__ import annotations

import re
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, Field

from app.api.deps import require_case
from app.core.case import CaseContext
from app.services import compare, enhance

router = APIRouter(prefix="/api/compare", tags=["compare"])


@router.get("/picture/{evidence_id}")
def picture(evidence_id: int, frame: int | None = None, ctx: CaseContext = Depends(require_case)) -> Response:
    try:
        _, img = compare.picture(ctx, evidence_id, frame)
    except compare.CompareError as exc:
        raise HTTPException(422, str(exc)) from exc
    return Response(enhance.encode_png(img, 1), media_type="image/png",
                    headers={"Cache-Control": "private, max-age=3600"})


class Pair(BaseModel):
    a: int
    a_frame: int | None = Field(None, ge=0)
    b: int
    b_frame: int | None = Field(None, ge=0)


@router.post("/line-up")
def line_up(body: Pair, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    try:
        _, a = compare.picture(ctx, body.a, body.a_frame)
        _, b = compare.picture(ctx, body.b, body.b_frame)
        return compare.line_up(a, b)
    except compare.CompareError as exc:
        raise HTTPException(422, str(exc)) from exc


class ExportIn(Pair):
    mode: Literal["across", "down", "side", "blend", "difference"]
    amount: float = Field(0.5, ge=0, le=1)
    matrix: list[list[float]] | None = None


@router.post("/export")
def export(body: ExportIn, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    m = body.matrix
    if m is not None and (len(m) != 3 or any(len(r) != 3 or any(abs(v) > 1e6 or v != v for v in r) for r in m)):
        raise HTTPException(422, "The matrix must be 3 by 3")
    try:
        return compare.export(ctx, (body.a, body.a_frame), (body.b, body.b_frame), body.mode, body.amount, m)
    except compare.CompareError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.get("/exports/{name}")
def exported(name: str, ctx: CaseContext = Depends(require_case)) -> FileResponse:
    if not re.fullmatch(r"compare-[\w-]+\.png", name) or not (ctx.exports / name).is_file():
        raise HTTPException(404, "This file is not in the exports folder")
    return FileResponse(ctx.exports / name, filename=name)
