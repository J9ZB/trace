"""Objects screen (SPEC §8): YOLO detections browsed by label, per-item boxes, "find similar scene"."""

from __future__ import annotations

from collections import defaultdict
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlmodel import col, select

from app.api.deps import require_case
from app.core import config
from app.core.case import CaseContext
from app.core.jobs import job_to_dict, manager
from app.models import Detection, Evidence, PHash
from app.services import objects, scans

router = APIRouter(prefix="/api/objects", tags=["objects"])
METHOD = "YOLO11n (COCO, 80 labels) via ONNX Runtime CPU; confidence is the model's class score"


def _det(d: Detection) -> dict[str, Any]:
    return {"id": d.id, "label": d.label, "confidence": d.confidence, "x": d.x, "y": d.y, "w": d.w, "h": d.h,
            "frame_index": d.frame_index, "frame_ms": d.frame_ms, "width": d.width, "height": d.height}


@router.get("/status")
def status(ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    s = config.load_settings()
    info = objects.model_info()
    return {"ready": info["available"], "model": info, "min_confidence": s.yolo_confidence, "method": METHOD,
            "problem": "" if info["available"] else
            f"Object detection model not found ({info['name']}.onnx). Run scripts\\get-models.ps1.",
            "coverage": scans.coverage(ctx, "objects"),
            "running": any(j.type == "scan.objects" and j.status in ("queued", "running") for j in manager.list()),
            "sample": {"every_s": s.scan_every_seconds, "max_frames": s.scan_max_frames}}


class ScanRequest(BaseModel):
    force: bool = False
    evidence_ids: list[int] | None = None


@router.post("/run")
def run(body: ScanRequest, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    try:
        objects.session()
    except objects.ModelUnavailable as exc:
        raise HTTPException(400, str(exc)) from exc
    return job_to_dict(scans.start(ctx, "objects", body.force, body.evidence_ids))


@router.get("/labels")
def labels(min_conf: float = Query(0.4, ge=0, le=1), ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    with ctx.session() as s:
        rows = s.exec(select(Detection.label, Detection.evidence_id).where(Detection.confidence >= min_conf)).all()
    dets: dict[str, int] = defaultdict(int)
    items: dict[str, set[int]] = defaultdict(set)
    for label, eid in rows:
        dets[label] += 1
        items[label].add(eid)
    out: list[dict[str, Any]] = [{"label": k, "detections": dets[k], "items": len(items[k])} for k in dets]
    out.sort(key=lambda d: (-d["items"], -d["detections"], d["label"]))
    return {"labels": out, "min_conf": min_conf, "method": METHOD}


@router.get("/items")
def items(label: str = "", every: bool = False, min_conf: float = Query(0.4, ge=0, le=1),
          ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    """Evidence items with detections (of any label, or of the ones given, split by commas), best detection
    first, boxes included. With `every`, a picture must hold all the given labels."""
    wanted = [x for x in label.split(",") if x]
    with ctx.session() as s:
        q = select(Detection).where(Detection.confidence >= min_conf)
        if wanted:
            q = q.where(col(Detection.label).in_(wanted))
        dets = s.exec(q.order_by(col(Detection.confidence).desc())).all()
        evs = {e.id: e for e in s.exec(select(Evidence).where(
            col(Evidence.id).in_({d.evidence_id for d in dets}))).all()} if dets else {}
    grouped: dict[int, list[Detection]] = defaultdict(list)
    for d in dets:
        grouped[d.evidence_id].append(d)
    out: list[dict[str, Any]] = []
    for eid, ds in grouped.items():
        ev = evs.get(eid)
        if not ev or every and not {d.label for d in ds}.issuperset(wanted):
            continue
        best = ds[0]
        on_frame = [_det(d) for d in ds if d.frame_index == best.frame_index]
        out.append({"evidence_id": eid, "name": ev.original_name, "kind": ev.kind, "count": len(ds),
                    "best": _det(best), "labels": sorted({d.label for d in ds}), "boxes": on_frame,
                    "frames": sorted({d.frame_index for d in ds if d.frame_index is not None})})
    out.sort(key=lambda r: -r["best"]["confidence"])
    return {"items": out, "label": label, "min_conf": min_conf, "method": METHOD}


@router.get("/evidence/{evidence_id}")
def for_evidence(evidence_id: int, min_conf: float = Query(0.25, ge=0, le=1),
                 ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    with ctx.session() as s:
        if not s.get(Evidence, evidence_id):
            raise HTTPException(404, "File not found")
        dets = s.exec(select(Detection).where(Detection.evidence_id == evidence_id,
                                              Detection.confidence >= min_conf)
                      .order_by(col(Detection.frame_index), col(Detection.confidence).desc())).all()
    return {"evidence_id": evidence_id, "detections": [_det(d) for d in dets], "method": METHOD}


def _ham(a: str, b: str) -> int:
    return bin(int(a, 16) ^ int(b, 16)).count("1")


@router.get("/similar/{evidence_id}")
def similar(evidence_id: int, min_conf: float = Query(0.4, ge=0, le=1), limit: int = Query(12, ge=1, le=50),
            ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    """Indicator: images / videos that look alike (closest pHash over sampled frames) and show the same kinds of
    object (Jaccard overlap of detected labels). score = 0.6 × (1 − distance/64) + 0.4 × overlap."""
    with ctx.session() as s:
        if not s.get(Evidence, evidence_id):
            raise HTTPException(404, "File not found")
        hashes: dict[int, list[str]] = defaultdict(list)
        for h in s.exec(select(PHash)).all():
            hashes[h.evidence_id].append(h.phash)
        lab: dict[int, set[str]] = defaultdict(set)
        for label, eid in s.exec(select(Detection.label, Detection.evidence_id)
                                 .where(Detection.confidence >= min_conf)).all():
            lab[eid].add(label)
        evs = {e.id: e for e in s.exec(select(Evidence).where(col(Evidence.kind).in_(("image", "video")))).all()}
    mine = hashes.get(evidence_id, [])
    if not mine:
        return {"items": [], "problem": "This file has not been read yet. Press Analyse now on the Metadata page.",
                "method": similar.__doc__}
    out: list[dict[str, Any]] = []
    for eid, hs in hashes.items():
        if eid == evidence_id or eid not in evs:
            continue
        dist = min(_ham(a, b) for a in mine for b in hs)
        a_l, b_l = lab.get(evidence_id, set()), lab.get(eid, set())
        union = a_l | b_l
        overlap = len(a_l & b_l) / len(union) if union else 0.0
        score = 0.6 * (1 - dist / 64) + 0.4 * overlap
        out.append({"evidence_id": eid, "name": evs[eid].original_name, "kind": evs[eid].kind,
                    "phash_distance": dist, "label_overlap": round(overlap, 3),
                    "shared_labels": sorted(a_l & b_l), "score": round(score, 3)})
    out.sort(key=lambda r: (-r["score"], r["phash_distance"]))
    return {"items": out[:limit], "labels": sorted(lab.get(evidence_id, set())), "indicator": True,
            "method": " ".join((similar.__doc__ or "").split())}
