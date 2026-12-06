"""Texts screen (SPEC §8): OCR status and runs, full-text search, entities, hashtag/mention cloud."""

from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlmodel import col, select

from app.api.deps import require_case
from app.core import config
from app.core.case import CaseContext
from app.core.jobs import job_to_dict, manager
from app.models import Evidence, OcrResult
from app.services import ocr, scans, search

router = APIRouter(prefix="/api/texts", tags=["texts"])


def _running(kind: str) -> bool:
    return any(j.type == f"scan.{kind}" and j.status in ("queued", "running") for j in manager.list())


@router.get("/status")
def status(ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    s = config.load_settings()
    ready, problem = True, ""
    try:
        ocr.resolve()
    except ocr.OcrUnavailable as exc:
        ready, problem = False, str(exc)
    return {"ready": ready, "problem": problem, "languages": s.ocr_languages,
            "available_languages": sorted(ocr.available_languages()), "tesseract": ocr.tesseract_version(),
            "coverage": scans.coverage(ctx, "ocr"), "running": _running("ocr"),
            "sample": {"every_s": s.scan_every_seconds, "max_frames": s.scan_max_frames}}


class ScanRequest(BaseModel):
    force: bool = False
    evidence_ids: list[int] | None = None


@router.post("/run")
def run(body: ScanRequest, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    try:
        ocr.resolve()
    except ocr.OcrUnavailable as exc:
        raise HTTPException(400, str(exc)) from exc
    return job_to_dict(scans.start(ctx, "ocr", body.force, body.evidence_ids))


@router.get("/search")
def do_search(q: str = Query("", max_length=500), kinds: str = "", limit: int = Query(100, ge=1, le=500),
              ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    want = [k for k in kinds.split(",") if k in search.KINDS] if kinds else None
    return search.search(ctx, q, want, limit)


@router.get("/entities")
def get_entities(ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    return search.entities(ctx)


@router.get("/tags")
def get_tags(ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    return search.tag_cloud(ctx)


@router.get("/evidence/{evidence_id}")
def evidence_ocr(evidence_id: int, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    """All OCR text of one item (every stored frame for a video), with word boxes, for the viewer overlay."""
    with ctx.session() as s:
        if not s.get(Evidence, evidence_id):
            raise HTTPException(404, "Evidence not found")
        rows = s.exec(select(OcrResult).where(OcrResult.evidence_id == evidence_id)
                      .order_by(col(OcrResult.frame_index))).all()
    return {"evidence_id": evidence_id, "results": [
        {"id": r.id, "frame_index": r.frame_index, "frame_ms": r.frame_ms, "text": r.text, "lang": r.lang,
         "confidence": r.confidence, "width": r.width, "height": r.height, "boxes": json.loads(r.boxes_json)}
        for r in rows]}


class OcrSettings(BaseModel):
    languages: list[str] = Field(min_length=1, max_length=8)


@router.put("/settings")
def put_settings(body: OcrSettings) -> dict[str, Any]:
    have = ocr.available_languages()
    bad = [lang for lang in body.languages if lang not in have]
    if bad:
        raise HTTPException(400, f"No language data for: {', '.join(bad)}")
    s = config.load_settings()
    s.ocr_languages = list(dict.fromkeys(body.languages))
    config.save_settings(s)
    return {"languages": s.ocr_languages}
