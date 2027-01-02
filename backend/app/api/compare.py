"""Compare two different pictures (SPEC §20)."""

from __future__ import annotations

import base64
import io
import re
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse, Response
from PIL import Image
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


class Laid(Pair):
    amount: float = Field(0.5, ge=0, le=1)
    matrix: list[list[float]] | None = None


class ExportIn(Laid):
    mode: Literal["across", "down", "side", "blend", "difference", "changes"]


def _matrix(m: list[list[float]] | None) -> list[list[float]] | None:
    if m is not None and (len(m) != 3 or any(len(r) != 3 or any(abs(v) > 1e6 or v != v for v in r) for r in m)):
        raise HTTPException(422, "The matrix must be 3 by 3")
    return m


@router.post("/changes")
def changes(body: Laid, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    """What is different in B, marked on A, in a size for the screen."""
    m = _matrix(body.matrix)
    try:
        a, b = (compare.picture(ctx, *p)[1] for p in ((body.a, body.a_frame), (body.b, body.b_frame)))
    except compare.CompareError as exc:
        raise HTTPException(422, str(exc)) from exc
    if max(a.shape[:2]) > compare.CHANGE_SIDE:
        a = enhance.thumbnail(a, compare.CHANGE_SIDE)
    img, share = compare.changes(a, b, body.amount, m)
    out = io.BytesIO()
    Image.fromarray(img).save(out, "JPEG", quality=92)
    return {"picture": "data:image/jpeg;base64," + base64.b64encode(out.getvalue()).decode(), "share": round(share, 4)}


@router.post("/export")
def export(body: ExportIn, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    m = _matrix(body.matrix)
    try:
        return compare.export(ctx, (body.a, body.a_frame), (body.b, body.b_frame), body.mode, body.amount, m)
    except compare.CompareError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.get("/exports/{name}")
def exported(name: str, ctx: CaseContext = Depends(require_case)) -> FileResponse:
    if not re.fullmatch(r"compare-[\w-]+\.png", name) or not (ctx.exports / name).is_file():
        raise HTTPException(404, "This file is not in the exports folder")
    return FileResponse(ctx.exports / name, filename=name)
