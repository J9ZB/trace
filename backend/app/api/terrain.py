"""Terrain & horizon API (SPEC §11): viewpoints, horizons, height grid, map tiles, skyline comparison, exports."""

from __future__ import annotations

import json
import re
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, Field

from app.api.deps import require_case
from app.core.case import CaseContext
from app.core.jobs import job_to_dict
from app.models import Evidence
from app.services import enhance
from app.services import terrain as tr
from app.services import terrain_export as ex
from app.services import terrain_lab as lab
from app.services.pdf import PdfError

router = APIRouter(prefix="/api/terrain", tags=["terrain"])
KNOWN = (*lab.KNOWN, PdfError)


def _bad(exc: Exception) -> HTTPException:
    return HTTPException(404 if "no longer exists" in str(exc) else 400, str(exc))


def _ev(ctx: CaseContext, evidence_id: int) -> Evidence:
    with ctx.session() as s:
        ev = s.get(Evidence, evidence_id)
    if not ev:
        raise HTTPException(404, "Evidence not found")
    if ev.kind not in ("image", "video"):
        raise HTTPException(400, "This item is not a picture or a video")
    return ev


@router.get("/tiles/{z}/{x}/{y}.png")
def tile(z: int, x: int, y: int) -> Response:
    try:
        return Response(tr.tile_bytes(z, x, y), media_type="image/png",
                        headers={"Cache-Control": "private, max-age=86400"})
    except tr.TerrainError as exc:
        raise HTTPException(404, str(exc)) from exc


@router.get("/viewpoints")
def viewpoints(ctx: CaseContext = Depends(require_case)) -> list[dict[str, Any]]:
    return lab.list_viewpoints(ctx)


class ViewpointIn(BaseModel):
    name: str = Field("", max_length=120)
    lat: float = Field(allow_inf_nan=False)
    lon: float = Field(allow_inf_nan=False)
    observer_m: float = Field(1.6, allow_inf_nan=False)
    range_km: float = Field(25, allow_inf_nan=False)
    sea_flat: bool = True
    source_evidence_id: int | None = None


class ViewpointEdit(BaseModel):
    name: str | None = Field(None, max_length=120)
    lat: float | None = Field(None, allow_inf_nan=False)
    lon: float | None = Field(None, allow_inf_nan=False)
    observer_m: float | None = Field(None, allow_inf_nan=False)
    range_km: float | None = Field(None, allow_inf_nan=False)
    sea_flat: bool | None = None


@router.post("/viewpoints")
def add_viewpoint(body: ViewpointIn, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    try:
        return lab.add_viewpoint(ctx, body.model_dump())
    except KNOWN as exc:
        raise _bad(exc) from exc


@router.patch("/viewpoints/{vid}")
def edit_viewpoint(vid: int, body: ViewpointEdit, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    try:
        return lab.edit_viewpoint(ctx, vid, body.model_dump(exclude_none=True))
    except KNOWN as exc:
        raise _bad(exc) from exc


@router.delete("/viewpoints/{vid}")
def delete_viewpoint(vid: int, ctx: CaseContext = Depends(require_case)) -> dict[str, bool]:
    try:
        lab.delete_viewpoint(ctx, vid)
    except KNOWN as exc:
        raise _bad(exc) from exc
    return {"ok": True}


class Ids(BaseModel):
    ids: list[int] = Field(max_length=200)


@router.post("/horizon")
def horizon(body: Ids, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    try:
        return job_to_dict(lab.compute(ctx, body.ids))
    except KNOWN as exc:
        raise _bad(exc) from exc


@router.get("/viewpoints/{vid}/grid")
def grid(vid: int, radius_m: float = Query(5000, ge=500, le=50_000), n: int = Query(257, ge=33, le=513),
         ctx: CaseContext = Depends(require_case)) -> Response:
    """Heights (float32, row by row from the north-west) for the 3D view."""
    try:
        v = lab.get_viewpoint(ctx, vid)
        h, meta = tr.height_grid(v.lat, v.lon, radius_m, n, v.sea_flat)
    except KNOWN as exc:
        raise _bad(exc) from exc
    return Response(h.tobytes(), media_type="application/octet-stream", headers={
        "X-Trace-Meta": json.dumps(meta), "Cache-Control": "no-store"})


@router.get("/photos")
def photos(ctx: CaseContext = Depends(require_case)) -> list[dict[str, Any]]:
    return lab.list_photos(ctx)


@router.get("/picture/{evidence_id}")
def picture(evidence_id: int, frame: int | None = Query(None, ge=0),
            ctx: CaseContext = Depends(require_case)) -> Response:
    """The photo or video frame upright, to draw the skyline on."""
    try:
        img, _ = lab.upright(ctx, _ev(ctx, evidence_id), frame)
    except KNOWN as exc:
        raise _bad(exc) from exc
    return Response(enhance.encode_png(enhance.thumbnail(img, 2400), 1), media_type="image/png")


@router.get("/skyline/{evidence_id}")
def skyline(evidence_id: int, frame: int | None = Query(None, ge=0),
            ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    try:
        return lab.get_skyline(ctx, _ev(ctx, evidence_id), frame)
    except KNOWN as exc:
        raise _bad(exc) from exc


class SkylineIn(BaseModel):
    trace: list[float | None] = Field(max_length=2000)
    trace_source: str = Field("hand", pattern=r"^(|hand|auto|auto\+hand)$")
    fov_deg: float = Field(allow_inf_nan=False)
    fov_source: str = Field("", pattern="^(|exif|manual)$")
    heading_deg: float | None = Field(None, allow_inf_nan=False)
    tolerance_deg: float = Field(180, gt=0, le=180)


@router.put("/skyline/{evidence_id}")
def save_skyline(evidence_id: int, body: SkylineIn, frame: int | None = Query(None, ge=0),
                 ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    try:
        return lab.save_skyline(ctx, _ev(ctx, evidence_id), frame, body.model_dump())
    except KNOWN as exc:
        raise _bad(exc) from exc


@router.post("/skyline/{evidence_id}/detect")
def detect(evidence_id: int, frame: int | None = Query(None, ge=0),
           ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    """A proposal only: nothing is stored until the examiner saves it."""
    try:
        return {"trace": lab.detect(ctx, _ev(ctx, evidence_id), frame)}
    except KNOWN as exc:
        raise _bad(exc) from exc


@router.post("/skyline/{evidence_id}/compare")
def compare(evidence_id: int, frame: int | None = Query(None, ge=0),
            ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    try:
        return job_to_dict(lab.compare(ctx, _ev(ctx, evidence_id), frame))
    except KNOWN as exc:
        raise _bad(exc) from exc


@router.post("/export/csv")
def export_csv(body: Ids, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    try:
        return ex.horizon_csv(ctx, body.ids)
    except KNOWN as exc:
        raise _bad(exc) from exc


class ReportIn(Ids):
    evidence_id: int | None = None
    frame: int | None = Field(None, ge=0)


@router.post("/export/report")
def export_report(body: ReportIn, ctx: CaseContext = Depends(require_case)) -> list[dict[str, Any]]:
    try:
        return ex.report(ctx, body.ids, _ev(ctx, body.evidence_id) if body.evidence_id else None, body.frame)
    except KNOWN as exc:
        raise _bad(exc) from exc


@router.get("/exports/{name}")
def export_file(name: str, ctx: CaseContext = Depends(require_case)) -> FileResponse:
    if not re.fullmatch(r"terrain-[\w-]+\.(jpg|csv|pdf|md)", name) or not (ctx.exports / name).is_file():
        raise HTTPException(404, "Export not found")
    return FileResponse(ctx.exports / name, filename=name)
