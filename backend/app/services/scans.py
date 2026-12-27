"""Background scans over evidence: OCR and object detection on images and sampled video frames (SPEC §8).

Each scan records a ScanState row per item with the settings it ran with, so an item is rescanned only when
it is new, when the settings or the scanner version change, or when the examiner forces it.
"""

from __future__ import annotations

import json
import threading
from typing import Any

import numpy as np
from sqlmodel import col, delete, select

from app.core import config
from app.core.case import CaseContext, current_case
from app.core.jobs import JobContext, JobError
from app.models import Detection, Evidence, OcrResult, ScanState, utcnow_iso
from app.services import frames, objects, ocr, search, viewer

KINDS = ("ocr", "objects")
_locks: dict[tuple[str, str], threading.Lock] = {}
_locks_guard = threading.Lock()


def _lock(ctx: CaseContext, kind: str) -> threading.Lock:
    with _locks_guard:
        return _locks.setdefault((str(ctx.root), kind), threading.Lock())


def scan_settings(kind: str) -> dict[str, Any]:
    s = config.load_settings()
    common = {"every_s": s.scan_every_seconds, "max_frames": s.scan_max_frames}
    if kind == "ocr":
        return {**common, "languages": s.ocr_languages, "version": ocr.OCR_VERSION}
    return {**common, "model": s.yolo_model, "min_conf": s.yolo_confidence, "version": objects.OBJECTS_VERSION}


def check_ready(kind: str) -> None:
    """Raise OcrUnavailable / ModelUnavailable when the scanner cannot run at all."""
    if kind == "ocr":
        ocr.resolve()
    else:
        objects.session()


def sample_frames(ctx: CaseContext, ev: Evidence) -> list[int | None]:
    """[None] for an image; for a video, frame indices every N seconds (at most M, spread evenly)."""
    if ev.kind == "image":
        return [None]
    s = config.load_settings()
    idx = viewer.video_index(ctx, ev)
    count = int(idx["count"])
    if count <= 0:
        return []
    step = max(1, round(float(idx.get("fps") or 25) * s.scan_every_seconds))
    picks = list(range(0, count, step))
    if len(picks) > s.scan_max_frames:
        picks = sorted({int(round(v)) for v in np.linspace(0, count - 1, s.scan_max_frames)})
    return list(picks)


def candidates(ctx: CaseContext, kind: str, force: bool = False, ids: list[int] | None = None) -> list[Evidence]:
    want = json.dumps(scan_settings(kind), sort_keys=True)
    with ctx.session() as s:
        q = select(Evidence).where(col(Evidence.kind).in_(("image", "video"))).order_by(col(Evidence.id))
        if ids:
            q = q.where(col(Evidence.id).in_(ids))
        evs = list(s.exec(q).all())
        done = {st.evidence_id: st for st in s.exec(select(ScanState).where(ScanState.kind == kind)).all()}
    if force:
        return evs
    return [e for e in evs if e.id not in done or done[e.id].settings_json != want]


def coverage(ctx: CaseContext, kind: str) -> dict[str, Any]:
    want = json.dumps(scan_settings(kind), sort_keys=True)
    with ctx.session() as s:
        total = len(s.exec(select(Evidence.id).where(col(Evidence.kind).in_(("image", "video")))).all())
        states = s.exec(select(ScanState).where(ScanState.kind == kind)).all()
    current = [st for st in states if st.settings_json == want]
    return {"total": total, "scanned": len(current), "stale": len(states) - len(current),
            "errors": [{"evidence_id": st.evidence_id, "error": st.error} for st in states if st.error]}


def _ocr_item(ctx: CaseContext, ev: Evidence, picks: list[int | None]) -> tuple[list[OcrResult], int]:
    rows: list[OcrResult] = []
    last = None
    idx = viewer.video_index(ctx, ev) if ev.kind == "video" else None
    for n in picks:
        rgb, _info = viewer.load_source(ctx, ev, n)
        res = ocr.read_text(rgb)
        norm = search.normalize(res["text"])
        if not norm.strip() or norm == last:  # nothing read, or the same text as the previous sampled frame
            continue
        last = norm
        rows.append(OcrResult(
            evidence_id=ev.id or 0, frame_index=n,
            frame_ms=None if n is None or idx is None else round(frames.frame_time(idx, n) * 1000),
            text=res["text"], lang=res["lang"], boxes_json=json.dumps(res["boxes"], ensure_ascii=False),
            confidence=res["confidence"], width=res["width"], height=res["height"]))
    return rows, len(rows)


def _objects_item(ctx: CaseContext, ev: Evidence, picks: list[int | None]) -> tuple[list[Detection], int]:
    rows: list[Detection] = []
    name = config.load_settings().yolo_model
    idx = viewer.video_index(ctx, ev) if ev.kind == "video" else None
    for n in picks:
        rgb, _info = viewer.load_source(ctx, ev, n)
        for d in objects.detect(rgb):
            rows.append(Detection(
                evidence_id=ev.id or 0, frame_index=n,
                frame_ms=None if n is None or idx is None else round(frames.frame_time(idx, n) * 1000),
                width=int(rgb.shape[1]), height=int(rgb.shape[0]), model=name, **d))
    return rows, len(rows)


def run(ctx: CaseContext, kind: str, job: JobContext | None = None, force: bool = False,
        ids: list[int] | None = None) -> dict[str, Any]:
    if kind not in KINDS:
        raise JobError(f"Unknown scan {kind}")
    try:
        check_ready(kind)
    except (ocr.OcrUnavailable, objects.ModelUnavailable) as exc:
        raise JobError(str(exc)) from exc
    with _lock(ctx, kind):
        todo = candidates(ctx, kind, force, ids)
        settings = scan_settings(kind)
        sig = json.dumps(settings, sort_keys=True)
        model: type[OcrResult] | type[Detection] = OcrResult if kind == "ocr" else Detection
        done, found, failed = [], 0, []
        for i, ev in enumerate(todo):
            if job:
                job.check_cancelled()
                doing = "Reading text" if kind == "ocr" else "Finding objects"
                job.update(i / max(1, len(todo)), f"{doing}: {ev.original_name}")
            cur = current_case()
            if cur is None or cur.root != ctx.root:  # the case was closed while we were working
                break
            err = ""
            rows: list[Any] = []
            picks: list[int | None] = []
            try:
                picks = sample_frames(ctx, ev)
                rows, n = _ocr_item(ctx, ev, picks) if kind == "ocr" else _objects_item(ctx, ev, picks)
            except (viewer.ViewerError, frames.FrameError, OSError, ValueError, RuntimeError) as exc:
                err, n = str(exc)[:500], 0
                failed.append(ev.id)
            with ctx.session() as s:
                s.exec(delete(model).where(col(model.evidence_id) == ev.id))  # type: ignore[arg-type]
                for r in rows:
                    s.add(r)
                st = s.get(ScanState, (ev.id, kind)) or ScanState(evidence_id=ev.id or 0, kind=kind)
                st.settings_json, st.version, st.frames, st.found, st.error = sig, settings["version"], \
                    len(picks), n, err
                st.scanned_at = utcnow_iso()
                s.add(st)
                s.commit()
            done.append(ev.id)
            found += n
        tools = {"tesseract": ocr.tesseract_version()} if kind == "ocr" else {
            "model": objects.model_info().get("sha256", ""), "runtime": objects.model_info().get("runtime", "")}
        result = {"kind": kind, "scanned": len(done), "found": found, "failed": failed, "settings": settings}
        if done:
            ctx.audit.log(f"{kind}.run", "evidence", "", {**result, "evidence_ids": done, "tools": tools})
        return result



def start(ctx: CaseContext, kind: str, force: bool = False, ids: list[int] | None = None) -> Any:
    from app.core.jobs import manager

    label = ("Reading text" if kind == "ocr" else "Finding objects") + (" again" if force else "")
    return manager.submit(f"scan.{kind}", lambda j: run(ctx, kind, j, force, ids), ctx.root, label)


def autostart(ctx: CaseContext, ids: list[int] | None = None) -> list[str]:
    """After analysis: start the scans that can run (missing tools are reported on the screens, not here)."""
    import os

    if os.environ.get("TRACE_NO_AUTOSCAN") or not config.load_settings().auto_scan:
        return []
    started = []
    for kind in KINDS:
        try:
            check_ready(kind)
        except (ocr.OcrUnavailable, objects.ModelUnavailable):
            continue
        if candidates(ctx, kind, False, ids):
            started.append(start(ctx, kind, False, ids).id)
    return started
