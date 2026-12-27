from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel
from sqlmodel import col, select

from app.api.deps import require_case
from app.core import config
from app.core.case import CaseContext
from app.core.jobs import JobContext, job_to_dict, manager
from app.models import Evidence, Metadata
from app.services import analysis, dupes, landmark_export, report, scans

router = APIRouter(prefix="/api/analysis", tags=["analysis"])


class RunRequest(BaseModel):
    force: bool = False
    evidence_ids: list[int] | None = None


def start_analysis(ctx: CaseContext, force: bool = False, evidence_ids: list[int] | None = None) -> dict[str, Any]:
    label = "Reading all files again" if force else "Reading new files"

    def work(j: JobContext) -> Any:
        result = analysis.run(ctx, j, force, evidence_ids)
        scans.autostart(ctx, evidence_ids)  # OCR + objects follow analysis (SPEC §8)
        return result

    job = manager.submit("analysis.run", work, ctx.root, label)
    return job_to_dict(job)


@router.post("/run")
def run(body: RunRequest, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    return start_analysis(ctx, body.force, body.evidence_ids)


@router.get("/coverage")
def get_coverage(ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    return {**analysis.coverage(ctx), "last_analysed_at": ctx.info().last_analysed_at,
            "running": any(j.type == "analysis.run" and j.status in ("queued", "running") for j in manager.list())}


@router.get("/summary")
def summary(account_id: int | None = None, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    with ctx.session() as s:
        base = select(Evidence, Metadata).outerjoin(Metadata, col(Metadata.evidence_id) == col(Evidence.id))
        if account_id is not None:
            base = base.where(Evidence.account_id == account_id)
        rows = s.exec(base).all()

    def analysed(m: Metadata | None) -> bool:
        return m is not None and m.analysis_version >= analysis.ANALYSIS_VERSION
    imgs = [(e, m) for e, m in rows if e.kind == "image"]
    vids = [(e, m) for e, m in rows if e.kind == "video"]
    # file-modified times only say when a copy was saved, so they do not widen the capture range
    times = sorted(m.capture_time_utc for e, m in rows
                   if analysed(m) and m and m.capture_time_utc and not m.capture_time_weak)
    dup = dupes.compute(ctx, config.load_settings().phash_threshold)
    return {
        "images": {"total": len(imgs), "analysed": sum(1 for _, m in imgs if analysed(m))},
        "videos": {"total": len(vids), "analysed": sum(1 for _, m in vids if analysed(m))},
        "audio": sum(1 for e, _ in rows if e.kind == "audio"),
        "other": sum(1 for e, _ in rows if e.kind not in ("image", "video", "audio")),
        "duplicate_groups": len(dup["clusters"]),
        "gps_tagged": len([1 for _, m in rows if m is not None and m.gps_lat is not None]),
        "video_duration": round(sum(float(m.duration or 0) for _, m in vids if m is not None), 3),
        "date_range": [times[0], times[-1]] if times else None,
        "weak_times": len([1 for _, m in rows if m is not None and m.capture_time_weak]),
        "coverage": analysis.coverage(ctx),
        "last_analysed_at": ctx.info().last_analysed_at,
    }


IMAGE_COLS = ["evidence_id", "original_name", "size", "width", "height", "make", "model", "software",
              "capture_time_utc", "capture_time_source", "capture_time_weak", "has_gps", "has_exif",
              "metadata_stripped", "jpeg_quality", "thumb_mismatch", "thumb_distance", "mime", "sha256"]
VIDEO_COLS = ["evidence_id", "original_name", "size", "duration", "fps", "codec", "width", "height", "rotation",
              "capture_time_utc", "capture_time_source", "encoder", "audio_codec", "audio_channels", "sample_rate",
              "keyframes", "bitrate", "container", "has_gps", "mime", "sha256"]


def _stat_rows(ctx: CaseContext, kind: str) -> list[dict[str, Any]]:
    out = []
    with ctx.session() as s:
        for e, m in s.exec(select(Evidence, Metadata).join(Metadata, col(Metadata.evidence_id) == col(Evidence.id))
                           .where(Evidence.kind == kind).order_by(col(Evidence.id))):
            r = {**m.model_dump(exclude={"raw_exiftool_json", "ffprobe_json", "jpeg_qtables_json"}),
                 "original_name": e.original_name, "size": e.size, "mime": e.mime, "sha256": e.sha256,
                 "has_gps": m.gps_lat is not None, "errors": json.loads(m.errors_json or "[]")}
            out.append(r)
    return out


@router.get("/images")
def image_stats(ctx: CaseContext = Depends(require_case)) -> list[dict[str, Any]]:
    return _stat_rows(ctx, "image")


@router.get("/videos")
def video_stats(ctx: CaseContext = Depends(require_case)) -> list[dict[str, Any]]:
    return _stat_rows(ctx, "video")


LOCATION_COLS = ["evidence_id", "original_name", "kind", "lat", "lon", "alt", "source", "capture_time_utc"]


@router.get("/locations.{kind}")
def locations_file(kind: str, ctx: CaseContext = Depends(require_case)) -> Response:
    """Every file with a stored location, for Excel (CSV) or Google Earth (KML)."""
    if kind not in ("csv", "kml"):
        raise HTTPException(404)
    data = gps_points(ctx)
    body = (report.to_csv(data, LOCATION_COLS).encode() if kind == "csv"
            else landmark_export.points_kml(f"{ctx.info().name}: locations", data))
    ctx.audit.log("analysis.export_locations", "case", "", {"format": kind, "rows": len(data)})
    return Response(body, media_type="text/csv" if kind == "csv" else "application/vnd.google-earth.kml+xml",
                    headers={"Content-Disposition": f'attachment; filename="{ctx.info().slug}-locations.{kind}"'})


@router.get("/{kind}.csv")
def stats_csv(kind: str, ctx: CaseContext = Depends(require_case)) -> Response:
    if kind not in ("images", "videos"):
        raise HTTPException(404)
    cols = IMAGE_COLS if kind == "images" else VIDEO_COLS
    data = _stat_rows(ctx, kind[:-1])
    body = report.to_csv(data, cols)
    ctx.audit.log("analysis.export_csv", "case", "", {"table": kind, "rows": len(data)})
    return Response(body, media_type="text/csv",
                    headers={"Content-Disposition": f'attachment; filename="{ctx.info().slug}-{kind}.csv"'})


@router.get("/gps")
def gps_points(ctx: CaseContext = Depends(require_case)) -> list[dict[str, Any]]:
    with ctx.session() as s:
        rows = s.exec(select(Evidence, Metadata).join(Metadata, col(Metadata.evidence_id) == col(Evidence.id))
                      .where(col(Metadata.gps_lat).is_not(None)).order_by(col(Evidence.id))).all()
    return [{"evidence_id": e.id, "original_name": e.original_name, "kind": e.kind, "lat": m.gps_lat,
             "lon": m.gps_lon, "alt": m.gps_alt, "source": m.gps_source, "capture_time_utc": m.capture_time_utc}
            for e, m in rows]


@router.get("/duplicates")
def duplicates(threshold: int | None = Query(None, ge=0, le=32),
               ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    t = threshold if threshold is not None else config.load_settings().phash_threshold
    res = dupes.compute(ctx, t)
    ids = {m["evidence_id"] for c in res["clusters"] for m in c["members"]}
    with ctx.session() as s:
        info = {e.id: {"original_name": e.original_name, "kind": e.kind, "size": e.size}
                for e in s.exec(select(Evidence).where(col(Evidence.id).in_(ids)))}
        metas = {m.evidence_id: m for m in s.exec(select(Metadata).where(col(Metadata.evidence_id).in_(ids)))}
    for c in res["clusters"]:
        for m in c["members"]:
            md = metas.get(m["evidence_id"])
            m.update(info.get(m["evidence_id"], {}))
            m.update({"width": md.width if md else None, "height": md.height if md else None,
                      "duration": md.duration if md else None,
                      "capture_time_utc": md.capture_time_utc if md else None})
    res["default_threshold"] = config.load_settings().phash_threshold
    return res


@router.get("/files/{name}")
def report_file(name: str, ctx: CaseContext = Depends(require_case)) -> FileResponse:
    if name not in ("report.csv", "summary.md"):
        raise HTTPException(404)
    f = ctx.exports / name
    if not f.exists():
        raise HTTPException(404, "Not made yet. Read the metadata first.")
    media = "text/csv; charset=utf-8" if name.endswith(".csv") else "text/markdown; charset=utf-8"
    return FileResponse(f, media_type=media, filename=f"{ctx.info().slug}-{name}", content_disposition_type="inline")

