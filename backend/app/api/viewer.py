"""Viewer API (SPEC §7): pixels of images / video frames, recipes (filters + forensic views), viewport resampling
with a chosen interpolation, derived versions and grabbed frames, exports, and "open file location"."""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel

from app.api.deps import require_case
from app.core.case import CaseContext
from app.models import Evidence
from app.services import enhance, frames
from app.services import viewer as vw

router = APIRouter(prefix="/api/viewer", tags=["viewer"])

PNG_HEADERS = {"Cache-Control": "private, max-age=3600"}


def _ev(ctx: CaseContext, evidence_id: int) -> Evidence:
    with ctx.session() as s:
        ev = s.get(Evidence, evidence_id)
    if not ev:
        raise HTTPException(404, "Evidence not found")
    if ev.kind not in vw.VIEWABLE_KINDS:
        raise HTTPException(400, f"The viewer opens images and video; this item is {ev.kind}")
    return ev


def _recipe(raw: str | None) -> Any:
    if not raw:
        return []
    try:
        return json.loads(raw)
    except ValueError as exc:
        raise HTTPException(400, "The recipe is not valid JSON") from exc


def _fail(exc: Exception) -> HTTPException:
    return HTTPException(400, str(exc))


def _header_report(report: dict[str, Any]) -> str:
    slim = {**report, "steps": [{k: v for k, v in st.items() if k != "sample_pairs"} for st in report["steps"]]}
    return json.dumps(slim, ensure_ascii=True, separators=(",", ":"))


@router.get("/ops")
def ops() -> dict[str, Any]:
    return {"ops": enhance.ops_schema(), "interpolations": list(enhance.INTERPOLATIONS),
            "tool_versions": enhance.tool_versions(), "max_steps": enhance.MAX_STEPS}


@router.get("/{evidence_id}/info")
def info(evidence_id: int, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    ev = _ev(ctx, evidence_id)
    out: dict[str, Any] = {"evidence": ev.model_dump(), "kind": ev.kind, "derived": vw.list_derived(ctx, evidence_id)}
    try:
        if ev.kind == "video":
            idx = vw.video_index(ctx, ev)
            out["video"] = frames.public_index(idx)
            out["width"], out["height"] = idx["width"], idx["height"]
            out["notes"] = ([f"Rotation metadata ({idx['rotation']}°) is not applied: pixels are shown as stored"]
                            if idx.get("rotation") else [])
        else:
            img, src = vw.load_source(ctx, ev, None)
            out["width"], out["height"] = int(img.shape[1]), int(img.shape[0])
            out["notes"] = src.get("notes", [])
            out["orientation"] = src.get("orientation")
    except vw.ViewerError as exc:
        raise _fail(exc) from exc
    return out


@router.get("/{evidence_id}/render")
def render(evidence_id: int, recipe: str | None = None, frame: int | None = None,
           max_side: int | None = Query(None, ge=16, le=4096),
           ctx: CaseContext = Depends(require_case)) -> Response:
    ev = _ev(ctx, evidence_id)
    try:
        img, report, data = vw.render(ctx, ev, frame, _recipe(recipe))
    except vw.ViewerError as exc:
        raise _fail(exc) from exc
    if max_side:
        img, data = enhance.thumbnail(img, max_side), None
    png = vw.png_of(img, data)
    return Response(png, media_type="image/png", headers={
        **PNG_HEADERS, "X-Trace-Report": _header_report(report),
        "X-Trace-Width": str(report["width"]), "X-Trace-Height": str(report["height"]),
        "Access-Control-Expose-Headers": "X-Trace-Report, X-Trace-Width, X-Trace-Height"})


@router.get("/{evidence_id}/view")
def view(evidence_id: int, x0: float, y0: float, scale: float = Query(..., gt=0, le=256),
         w: int = Query(..., ge=1, le=4096), h: int = Query(..., ge=1, le=4096),
         interp: str = Query("bicubic", pattern="^(nearest|bilinear|bicubic|lanczos)$"),
         recipe: str | None = None, frame: int | None = None,
         ctx: CaseContext = Depends(require_case)) -> Response:
    """The visible window, enlarged with the chosen interpolation (existing pixels only)."""
    ev = _ev(ctx, evidence_id)
    try:
        img, _report, _data = vw.render(ctx, ev, frame, _recipe(recipe))
    except vw.ViewerError as exc:
        raise _fail(exc) from exc
    out = enhance.resample_view(img, x0, y0, scale, w, h, interp)
    return Response(enhance.encode_png(out, 1), media_type="image/png", headers=PNG_HEADERS)


@router.get("/{evidence_id}/frame/{n}")
def frame_image(evidence_id: int, n: int, max_side: int = Query(160, ge=16, le=4096),
                ctx: CaseContext = Depends(require_case)) -> Response:
    ev = _ev(ctx, evidence_id)
    if ev.kind != "video":
        raise HTTPException(400, "Not a video")
    try:
        img, _info = vw.load_source(ctx, ev, n)
    except vw.ViewerError as exc:
        raise _fail(exc) from exc
    return Response(enhance.encode_png(enhance.thumbnail(img, max_side), 1), media_type="image/png",
                    headers=PNG_HEADERS)


class SaveIn(BaseModel):
    recipe: list[dict[str, Any]] = []
    frame: int | None = None
    label: str = ""


@router.get("/{evidence_id}/derived")
def list_derived(evidence_id: int, ctx: CaseContext = Depends(require_case)) -> list[dict[str, Any]]:
    _ev(ctx, evidence_id)
    return vw.list_derived(ctx, evidence_id)


@router.post("/{evidence_id}/derived")
def save(evidence_id: int, body: SaveIn, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    ev = _ev(ctx, evidence_id)
    try:
        rec, created = vw.save_derived(ctx, ev, body.frame, body.recipe, body.label)
    except vw.ViewerError as exc:
        raise _fail(exc) from exc
    return {"derived": rec, "created": created}


@router.get("/derived/{derived_id}")
def get_derived(derived_id: int, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    try:
        return vw.derived_dict(vw.get_derived(ctx, derived_id))
    except vw.ViewerError as exc:
        raise HTTPException(404, str(exc)) from exc


@router.get("/derived/{derived_id}/file")
def derived_file(derived_id: int, download: bool = False, ctx: CaseContext = Depends(require_case)) -> FileResponse:
    try:
        d = vw.get_derived(ctx, derived_id)
        p = vw.derived_file(ctx, d)
    except vw.ViewerError as exc:
        raise HTTPException(404, str(exc)) from exc
    name = f"derived-{d.id}-{d.sha256[:12]}.png"
    return FileResponse(p, media_type=d.mime, filename=name if download else None,
                        content_disposition_type="attachment" if download else "inline", headers=PNG_HEADERS)


@router.get("/derived/{derived_id}/thumb")
def derived_thumb(derived_id: int, max_side: int = Query(240, ge=16, le=1024),
                  ctx: CaseContext = Depends(require_case)) -> Response:
    try:
        d = vw.get_derived(ctx, derived_id)
        img = enhance.decode_png(vw.derived_file(ctx, d).read_bytes())
    except vw.ViewerError as exc:
        raise HTTPException(404, str(exc)) from exc
    return Response(enhance.encode_png(enhance.thumbnail(img, max_side), 1), media_type="image/png",
                    headers=PNG_HEADERS)


@router.post("/derived/{derived_id}/verify")
def verify(derived_id: int, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    try:
        return vw.verify_derived(ctx, vw.get_derived(ctx, derived_id))
    except (vw.ViewerError, frames.FrameError, enhance.RecipeError) as exc:
        raise _fail(exc) from exc


class ExportIn(BaseModel):
    recipe: list[dict[str, Any]] = []
    frame: int | None = None


@router.post("/{evidence_id}/export")
def export_view(evidence_id: int, body: ExportIn, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    ev = _ev(ctx, evidence_id)
    try:
        img, report, data = vw.render(ctx, ev, body.frame, body.recipe)
        recipe = enhance.validate_recipe(body.recipe)
    except (vw.ViewerError, enhance.RecipeError) as exc:
        raise _fail(exc) from exc
    return vw.export_png(ctx, f"ev{ev.id}", vw.png_of(img, data), {
        "evidence_id": ev.id, "parent_sha256": ev.sha256, "frame_index": body.frame if ev.kind == "video" else None,
        "recipe": recipe, "pixel_sha256": enhance.pixel_sha256(img), "width": report["width"],
        "height": report["height"], "tool_versions": enhance.tool_versions()})


@router.post("/derived/{derived_id}/export")
def export_derived(derived_id: int, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    try:
        d = vw.get_derived(ctx, derived_id)
        png = vw.derived_file(ctx, d).read_bytes()
    except vw.ViewerError as exc:
        raise HTTPException(404, str(exc)) from exc
    return vw.export_png(ctx, f"derived{d.id}", png, {"derived_id": d.id, "evidence_id": d.evidence_id,
                                                      "derived_sha256": d.sha256})


@router.get("/exports/{name}")
def get_export(name: str, download: bool = False, ctx: CaseContext = Depends(require_case)) -> FileResponse:
    if "/" in name or "\\" in name or not name.startswith("viewer-") or not name.endswith(".png"):
        raise HTTPException(400, "Bad export name")
    p = ctx.exports / name
    if not p.is_file():
        raise HTTPException(404, "Export not found")
    return FileResponse(p, media_type="image/png", filename=name if download else None,
                        content_disposition_type="attachment" if download else "inline")


class RevealIn(BaseModel):
    evidence_id: int | None = None
    derived_id: int | None = None
    export_name: str | None = None


@router.post("/reveal")
def reveal(body: RevealIn, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    """Open Windows Explorer with the stored file selected (the file itself is not opened or changed)."""
    try:
        if body.derived_id is not None:
            p = vw.derived_file(ctx, vw.get_derived(ctx, body.derived_id))
        elif body.evidence_id is not None:
            with ctx.session() as s:
                ev = s.get(Evidence, body.evidence_id)
            if not ev:
                raise HTTPException(404, "Evidence not found")
            p = vw.original_path(ctx, ev)
        elif body.export_name is not None:
            p = ctx.exports / Path(body.export_name).name
            if not p.is_file():
                raise HTTPException(404, "Export not found")
        else:
            raise HTTPException(400, "Say which file to show")
    except vw.ViewerError as exc:
        raise HTTPException(404, str(exc)) from exc
    opened = False
    if sys.platform == "win32" and not os.environ.get("TRACE_NO_REVEAL"):
        subprocess.Popen(f'explorer /select,"{Path(p)}"')  # noqa: S602 - path comes from the case DB
        opened = True
    return {"path": str(p), "opened": opened}
