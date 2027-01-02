"""3D models: make one from a picture, and what the 3D window needs to know about a file (SPEC §20, §24)."""

from __future__ import annotations

import io
import re
import threading
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import FileResponse
from PIL import Image
from pydantic import BaseModel, Field

from app.api.analysis import start_analysis
from app.api.deps import require_case
from app.core.case import CaseContext
from app.core.jobs import JobContext, job_to_dict, manager
from app.models import Evidence
from app.services import analysis, maker_files, model_maker, model_obj, reverse_search
from app.services import landmark as lm

router = APIRouter(prefix="/api/models3d", tags=["models3d"])
MOST_THUMB = 8 << 20
SETUP = "model3d.setup"
_setup_lock = threading.Lock()


def _ev(ctx: CaseContext, evidence_id: int) -> Evidence:
    with ctx.session() as s:
        ev = s.get(Evidence, evidence_id)
    if not ev:
        raise HTTPException(404, "This item no longer exists")
    return ev


def _setup_job() -> str | None:
    return next((j.id for j in manager.list() if j.type == SETUP and j.status in ("queued", "running")), None)


@router.get("/status")
def status() -> dict[str, Any]:
    found = model_maker.status()
    return {**found, "setup_job": _setup_job(),
            "download": 0 if found["ready"] else sum(f.size for f in maker_files.wanted())}


@router.post("/setup")
def setup() -> dict[str, Any]:
    """Downloads the 3D maker. Asked for twice, it goes on with the download that runs."""
    with _setup_lock:
        if (running := _setup_job()) and (job := manager.get(running)):
            return job_to_dict(job)
        return job_to_dict(manager.submit(SETUP, maker_files.setup, None, "3D maker"))


class MakeIn(BaseModel):
    evidence_id: int
    frame: int | None = Field(None, ge=0)
    crop: list[float] | None = Field(None, min_length=4, max_length=4)
    quality: Literal["quick", "detailed"] = "detailed"
    triangles: int | None = Field(None, ge=1000, le=1_000_000)  # None: what suits the quality
    colours: bool = True


@router.post("/make")
def make(body: MakeIn, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    ready = model_maker.status()
    if not ready["ready"]:
        raise HTTPException(400, ready["problem"])
    ev = _ev(ctx, body.evidence_id)
    try:
        picture = model_maker.picture(ctx, ev, body.frame, body.crop)
    except (reverse_search.ReverseError, lm.LandmarkError) as exc:
        raise HTTPException(400, str(exc)) from exc
    origin = {"from_id": ev.id, "from_name": ev.original_name, "from_kind": ev.kind, "from_sha256": ev.sha256,
              "frame": body.frame if ev.kind == "video" else None, "crop": body.crop}

    triangles = body.triangles or model_maker.QUALITY[body.quality].triangles

    def work(j: JobContext) -> dict[str, Any]:
        made = model_maker.make(ctx, j, ev, picture, body.quality, triangles, body.colours, origin)
        start_analysis(ctx, evidence_ids=[made["id"]])
        return made

    return job_to_dict(manager.submit("model3d.make", work, ctx.root, f"3D model of {ev.original_name}",
                                      one_at_a_time=True))


@router.get("/{evidence_id}/info")
def info(evidence_id: int, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    ev = _ev(ctx, evidence_id)
    if ev.kind != "model3d":
        raise HTTPException(400, "This item is not a 3D model")
    made = model_maker.origin_of(ev)
    source = None
    if made:
        with ctx.session() as s:
            source = s.get(Evidence, made.get("from_id"))
    return {"id": ev.id, "name": ev.original_name, "size": ev.size, "sha256": ev.sha256, "mime": ev.mime, "made": made,
            "source_exists": bool(source and made and source.sha256 == made.get("from_sha256")),
            "has_thumb": analysis.thumb_path(ctx, ev).exists()}


@router.post("/{evidence_id}/obj")
def as_obj(evidence_id: int, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    """A copy as OBJ in the exports folder."""
    ev = _ev(ctx, evidence_id)
    if not model_maker.origin_of(ev):
        raise HTTPException(400, "Only 3D models that Trace made can be saved as OBJ")
    try:
        return model_obj.export(ctx, ev, model_maker.GUESSED)
    except model_obj.ObjError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.get("/exports/{name}")
def exported(name: str, ctx: CaseContext = Depends(require_case)) -> FileResponse:
    if not re.fullmatch(r"model-[\w-]+\.zip", name) or not (ctx.exports / name).is_file():
        raise HTTPException(404, "This file is not in the exports folder")
    return FileResponse(ctx.exports / name, filename=name)


@router.put("/{evidence_id}/thumb")
async def set_thumb(evidence_id: int, request: Request, ctx: CaseContext = Depends(require_case)) -> dict[str, bool]:
    """The library picture of a 3D file: what the 3D window drew the first time it was opened."""
    ev = _ev(ctx, evidence_id)
    if ev.kind != "model3d":
        raise HTTPException(400, "This item is not a 3D model")
    data = await request.body()
    if len(data) > MOST_THUMB:
        raise HTTPException(413, "The picture is too large")
    try:
        img = Image.open(io.BytesIO(data), formats=["PNG"])
        img.thumbnail((480, 480))
        rgb = img.convert("RGB")
    except (OSError, ValueError, Image.DecompressionBombError) as exc:
        raise HTTPException(400, "This is not a PNG picture") from exc
    p = analysis.thumb_path(ctx, ev)
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(".part")
    rgb.save(tmp, "JPEG", quality=88)
    tmp.replace(p)
    return {"saved": True}
