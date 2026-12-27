"""Analysis runs: extract metadata for evidence that has not been analysed (or everything when
forced), recompute duplicate groups, regenerate exports/report.csv and exports/summary.md."""

from __future__ import annotations

import json
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

from sqlmodel import col, delete, func, select

from app.core import config
from app.core.case import CaseContext
from app.core.jobs import JobContext
from app.core.words import count
from app.models import Evidence, Metadata, PHash, Post, PostMedia, utcnow_iso
from app.services import dupes, report, tools
from app.services.metadata import ANALYSIS_VERSION, extract

_locks: dict[Path, threading.Lock] = {}
_locks_guard = threading.Lock()
BATCH = 40


def _lock_for(ctx: CaseContext) -> threading.Lock:
    with _locks_guard:
        return _locks.setdefault(ctx.root, threading.Lock())


def thumb_path(ctx: CaseContext, ev: Evidence) -> Path:
    return ctx.derived / "thumbs" / f"{ev.sha256}.jpg"


def pending_ids(ctx: CaseContext, force: bool = False) -> list[int]:
    with ctx.session() as s:
        if force:
            return [i for i in s.exec(select(Evidence.id).order_by(col(Evidence.id))) if i is not None]
        stmt = (select(Evidence.id).outerjoin(Metadata, col(Metadata.evidence_id) == col(Evidence.id))
                .where((col(Metadata.evidence_id).is_(None)) | (col(Metadata.analysis_version) < ANALYSIS_VERSION))
                .order_by(col(Evidence.id)))
        return [i for i in s.exec(stmt) if i is not None]


def coverage(ctx: CaseContext) -> dict[str, Any]:
    with ctx.session() as s:
        total = s.exec(select(func.count()).select_from(Evidence)).one()
        done = s.exec(select(func.count()).select_from(Metadata)
                      .where(col(Metadata.analysis_version) >= ANALYSIS_VERSION)).one()
    return {"total": total, "analysed": done, "pending": total - done,
            "fraction": (done / total) if total else 1.0}


def run(ctx: CaseContext, job: JobContext | None = None, force: bool = False,
        evidence_ids: list[int] | None = None) -> dict[str, Any]:
    with _lock_for(ctx):
        return _run_locked(ctx, job, force, evidence_ids)


def _run_locked(ctx: CaseContext, job: JobContext | None, force: bool,
                evidence_ids: list[int] | None) -> dict[str, Any]:
    case = ctx.info()
    ids = evidence_ids if evidence_ids is not None else pending_ids(ctx, force)
    with ctx.session() as s:
        evs = [e for e in s.exec(select(Evidence).where(col(Evidence.id).in_(ids)).order_by(col(Evidence.id)))]
    total = len(evs)
    errors: dict[int, list[str]] = {}
    tool_problems: set[str] = set()
    done = 0

    def report_progress(msg: str) -> None:
        if job:
            job.update(0.95 * done / max(total, 1), msg)

    if job:
        job.update(0, f"Reading {count(total, 'file')}…", force=True)

    with ThreadPoolExecutor(max_workers=4, thread_name_prefix="trace-analyse") as pool:
        for b in range(0, total, BATCH):
            batch = evs[b:b + BATCH]
            if job:
                job.check_cancelled()
            # one ExifTool process per batch
            paths = [ctx.root / e.stored_path for e in batch]
            exif_by_path: dict[str, dict[str, Any]] = {}
            try:
                exif_by_path = tools.exiftool_batch(paths)
            except tools.ToolMissing as exc:
                tool_problems.add(str(exc))
            except Exception as exc:  # noqa: BLE001 - keep going with other extractors
                tool_problems.add(f"ExifTool failed: {exc}")

            hints = platform_hints(ctx, [e.id or 0 for e in batch])

            def work(ev: Evidence, p: Path, exif: dict[str, dict[str, Any]] = exif_by_path,
                     h: dict[int, dict[str, Any]] = hints) -> tuple[Evidence, Any]:
                return ev, extract(p, ev.kind, ev.mime, exif.get(str(p)), ev.source_mtime,
                                   case.timezone_default, thumb_path(ctx, ev), h.get(ev.id or 0))

            for ev, res in pool.map(lambda a: work(*a), zip(batch, paths, strict=True)):
                if job and job.cancelled:
                    break
                for e in res.errors:
                    if "not found — install" in e:
                        tool_problems.add(e)
                item_errors = [e for e in res.errors if "not found — install" not in e]
                if item_errors:
                    errors[ev.id or 0] = item_errors
                _save(ctx, ev, res, item_errors)
                done += 1
                report_progress(f"Analysed {done}/{total}: {ev.original_name}")
            if job:
                job.check_cancelled()

    if job:
        job.update(0.96, "Finding duplicates…", force=True)
    threshold = config.load_settings().phash_threshold
    dup = dupes.compute(ctx, threshold)
    n_groups = dupes.persist(ctx, dup)

    with ctx.session() as s:
        info = ctx.info()
        info.last_analysed_at = utcnow_iso()
        s.add(info)
        s.commit()

    if job:
        job.update(0.98, "Writing report.csv and summary.md…", force=True)
    files = report.write_reports(ctx)

    result = {"analysed": done, "requested": total, "errors": {str(k): v for k, v in errors.items()},
              "tool_problems": sorted(tool_problems), "duplicate_groups": n_groups,
              "phash_threshold": threshold, "reports": files, "forced": force}
    ctx.audit.log("analysis.run", "case", case.id or "", {
        "analysed": done, "requested": total, "evidence_ids": [e.id for e in evs][:5000],
        "errors": len(errors), "tool_problems": sorted(tool_problems), "duplicate_groups": n_groups,
        "phash_threshold": threshold, "analysis_version": ANALYSIS_VERSION, "forced": force})
    ctx.audit.log("report.generate", "case", case.id or "", {"files": files})
    if job:
        job.update(1.0, f"{count(done, 'file')} read, {count(n_groups, 'group')} of duplicates", force=True)
    return result


EXPORT_NAME = {"facebook": "Facebook", "instagram": "Instagram", "tiktok": "TikTok"}


def platform_hints(ctx: CaseContext, ids: list[int]) -> dict[int, dict[str, Any]]:
    """Capture time and location that a platform export recorded for each media item (if any)."""
    out: dict[int, dict[str, Any]] = {}
    with ctx.session() as s:
        rows = s.exec(select(PostMedia, Post).join(Post, col(Post.id) == col(PostMedia.post_id))
                      .where(col(PostMedia.evidence_id).in_(ids))).all()
    for pm, post in rows:
        eid = pm.evidence_id or 0
        name = EXPORT_NAME.get(post.platform, post.platform)
        h = out.setdefault(eid, {})
        if pm.taken_at_utc and (not h.get("taken") or pm.taken_at_utc < h["taken"]):
            h["taken"] = pm.taken_at_utc
            h["taken_label"] = f"{name} export media_metadata taken_timestamp (UTC)"
        if pm.lat is not None and pm.lon is not None and "lat" not in h:
            h.update({"lat": pm.lat, "lon": pm.lon, "gps_label": f"{name} export media_metadata exif_data"})
    return out


def _save(ctx: CaseContext, ev: Evidence, res: Any, errors: list[str]) -> None:
    fields = {k: v for k, v in res.fields.items() if k in Metadata.model_fields}
    with ctx.session() as s:
        m = s.get(Metadata, ev.id) or Metadata(evidence_id=ev.id or 0)
        for k in Metadata.model_fields:
            if k != "evidence_id":
                setattr(m, k, Metadata.model_fields[k].default)
        for k, v in fields.items():
            setattr(m, k, v)
        m.analysed_at = utcnow_iso()
        m.analysis_version = ANALYSIS_VERSION
        m.errors_json = json.dumps(errors)
        s.add(m)
        s.exec(delete(PHash).where(col(PHash.evidence_id) == ev.id))  # type: ignore[call-overload]
        for h in res.hashes:
            s.add(PHash(evidence_id=ev.id or 0, **h))
        s.commit()
