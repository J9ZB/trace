"""Viewpoints, their horizons, and skylines drawn on pictures: storage, jobs and audit entries (SPEC §11)."""

from __future__ import annotations

import hashlib
import json
import math
from collections.abc import Callable
from typing import Any

import numpy as np
from sqlalchemy import func
from sqlmodel import col, select

from app.core.case import CaseContext
from app.core.jobs import JobContext, JobError, SubJob, manager
from app.models import AuditLog, Evidence, Job, Metadata, Skyline, Viewpoint, utcnow_iso
from app.services import horizon as hz
from app.services import terrain as tr
from app.services import viewer as vw

ADD = "terrain.viewpoint_add"
INPUTS = ("lat", "lon", "observer_m", "range_km", "sea_flat")
KNOWN = (tr.TerrainError, hz.HorizonError, vw.ViewerError)


def user_errors(fn: Callable[[JobContext], Any]) -> Callable[[JobContext], Any]:
    def run(job: JobContext) -> Any:
        try:
            return fn(job)
        except KNOWN as exc:
            raise JobError(str(exc)) from exc
    return run


# ---------------------------------------------------------------- viewpoints

def letters(n: int) -> str:
    """0 -> A, 25 -> Z, 26 -> AA."""
    out = ""
    n += 1
    while n:
        n, r = divmod(n - 1, 26)
        out = chr(65 + r) + out
    return out


def title(v: Viewpoint) -> str:
    return f"{v.label} ({v.name})" if v.name else v.label


def viewpoint_dict(v: Viewpoint, full: bool = True) -> dict[str, Any]:
    d = v.model_dump(exclude={"horizon_json"})
    h = json.loads(v.horizon_json) if v.horizon_json else None
    d["description"] = tr.describe(title(v), h["stats"]) if h else None
    if h and not full:
        h = {k: x for k, x in h.items() if k not in ("angle_deg", "distance_m", "height_m")}
    d["horizon"] = h
    return d


def list_viewpoints(ctx: CaseContext) -> list[dict[str, Any]]:
    with ctx.session() as s:
        return [viewpoint_dict(v) for v in s.exec(select(Viewpoint).order_by(col(Viewpoint.id))).all()]


def get_viewpoint(ctx: CaseContext, vid: int) -> Viewpoint:
    with ctx.session() as s:
        v = s.get(Viewpoint, vid)
    if not v:
        raise tr.TerrainError("This viewpoint no longer exists")
    return v


def _check(v: Viewpoint) -> None:
    tr.check_point(v.lat, v.lon)
    if not 0 <= v.observer_m <= 10_000:
        raise tr.TerrainError("The observer height must be between 0 and 10,000 m")
    if not 0.1 <= v.range_km <= tr.MAX_RANGE_KM:
        raise tr.TerrainError(f"The range must be between 0.1 and {tr.MAX_RANGE_KM:g} km")


def add_viewpoint(ctx: CaseContext, values: dict[str, Any]) -> dict[str, Any]:
    v = Viewpoint(label="", **values)
    v.name = v.name.strip()
    _check(v)
    with ctx.audit.together() as (s, append):
        if v.source_evidence_id is not None and not s.get(Evidence, v.source_evidence_id):
            raise tr.TerrainError("The item this place came from no longer exists")
        # counted from the log, so a deleted letter is never given to another place
        used = s.exec(select(func.count()).select_from(AuditLog).where(AuditLog.action == ADD)).one()
        v.label = letters(int(used))
        s.add(v)
        s.flush()
        append(ADD, "viewpoint", str(v.id), {
            "label": v.label, "name": v.name, "source_evidence_id": v.source_evidence_id,
            **{k: getattr(v, k) for k in INPUTS}})
        s.refresh(v)
        return viewpoint_dict(v)


def edit_viewpoint(ctx: CaseContext, vid: int, values: dict[str, Any]) -> dict[str, Any]:
    with ctx.audit.together() as (s, append):
        v = s.get(Viewpoint, vid)
        if not v:
            raise tr.TerrainError("This viewpoint no longer exists")
        if isinstance(values.get("name"), str):
            values["name"] = values["name"].strip()
        changed = {k: [getattr(v, k), x] for k, x in values.items() if getattr(v, k) != x}
        if changed:
            for k, (_, x) in changed.items():
                setattr(v, k, x)
            _check(v)
            if any(k in INPUTS for k in changed):
                v.horizon_json = v.computed_at = None
                if "lat" in changed or "lon" in changed:
                    v.source_evidence_id = None  # it is no longer the place in that file
            s.add(v)
            append("terrain.viewpoint_edit", "viewpoint", str(vid), {"label": v.label, "changed": changed})
            s.refresh(v)
        return viewpoint_dict(v)


def delete_viewpoint(ctx: CaseContext, vid: int) -> None:
    with ctx.audit.together() as (s, append):
        v = s.get(Viewpoint, vid)
        if not v:
            raise tr.TerrainError("This viewpoint no longer exists")
        s.delete(v)
        append("terrain.viewpoint_delete", "viewpoint", str(vid),
               {"label": v.label, "name": v.name, **{k: getattr(v, k) for k in INPUTS}})


def _compute(ctx: CaseContext, vid: int, job: JobContext) -> dict[str, Any]:
    v = get_viewpoint(ctx, vid)
    if v.horizon_json:
        return dict(json.loads(v.horizon_json))
    used = {k: getattr(v, k) for k in INPUTS}
    h = tr.compute_horizon(v.lat, v.lon, v.observer_m, v.range_km * 1000, v.sea_flat,
                           lambda f, m: job.update(f, f"{v.label}: {m}"), job.check_cancelled)
    with ctx.audit.together() as (s, append):
        now = s.get(Viewpoint, vid)
        if not now or {k: getattr(now, k) for k in INPUTS} != used:
            raise tr.TerrainError(f"Viewpoint {v.label} was changed during the calculation. Start it again.")
        now.horizon_json, now.computed_at = json.dumps(h), utcnow_iso()
        s.add(now)
        append("terrain.horizon", "viewpoint", str(vid), {
            "label": v.label, **used, "stats": h["stats"], "ground_m": h["ground_m"], "tiles": h["tiles"],
            "zooms": h["zooms"], "tiles_sha256": h["tiles_sha256"], "source": h["source"], "method": h["method"]})
    return h


def compute(ctx: CaseContext, ids: list[int]) -> Job:
    names = [get_viewpoint(ctx, i).label for i in ids]
    if not ids:
        raise tr.TerrainError("Add a viewpoint first")

    def run(job: JobContext) -> dict[str, Any]:
        for n, i in enumerate(ids):
            job.check_cancelled()
            _compute(ctx, i, SubJob(job, n / len(ids), (n + 1) / len(ids)))
        tr.prune_cache()
        return {"viewpoints": ids}

    return manager.submit("terrain.horizon", user_errors(run), ctx.root, "Horizon: " + ", ".join(names))


# ---------------------------------------------------------------- pictures

def list_photos(ctx: CaseContext) -> list[dict[str, Any]]:
    """Pictures and videos, with the place stored in the file when there is one."""
    with ctx.session() as s:
        rows = s.exec(select(Evidence, Metadata).join(Metadata, col(Metadata.evidence_id) == Evidence.id, isouter=True)
                      .where(col(Evidence.kind).in_(("image", "video"))).order_by(col(Evidence.id))).all()
        drawn = {(k.evidence_id) for k in s.exec(select(Skyline)).all() if k.trace_json != "[]"}
        return [{"id": ev.id, "name": ev.original_name, "kind": ev.kind, "has_skyline": ev.id in drawn,
                 "lat": md.gps_lat if md else None, "lon": md.gps_lon if md else None} for ev, md in rows]


def _number(raw: dict[str, Any], *names: str) -> float | None:
    """First usable number among ExifTool tags, whatever their group."""
    for name in names:
        for k, v in raw.items():
            if k.rsplit(":", 1)[-1] == name:
                try:
                    f = float(v)
                except (TypeError, ValueError):
                    continue
                if math.isfinite(f):
                    return f
    return None


def camera_hints(md: Metadata | None, aspect: float) -> dict[str, Any]:
    raw = json.loads(md.raw_exiftool_json) if md and md.raw_exiftool_json else {}
    if isinstance(raw, list):
        raw = raw[0] if raw else {}
    out: dict[str, Any] = {"fov": None, "fov_note": None, "heading": None, "heading_note": None,
                           "focal_mm": _number(raw, "FocalLength")}
    f35 = _number(raw, "FocalLengthIn35mmFormat", "FocalLengthIn35mmFilm")
    if f35 and f35 > 0:
        fov = hz.fov_from_35mm(f35, aspect)
        if hz.FOV_MIN <= fov <= hz.FOV_MAX:
            zoom = _number(raw, "DigitalZoomRatio")
            out["fov"] = round(fov, 1)
            out["fov_note"] = (f"From the 35 mm equivalent focal length in the file ({f35:g} mm). Only right if the "
                               "picture was not cropped." + (f" The file also reports {zoom:g}× digital zoom."
                                                             if zoom and zoom > 1.01 else ""))
    head = _number(raw, "GPSImgDirection")
    if head is not None and 0 <= head <= 360:
        ref = next((str(v) for k, v in raw.items() if k.endswith("GPSImgDirectionRef")), "")
        out["heading"] = round(head % 360, 1)
        out["heading_note"] = "Compass direction stored in the file" + (
            " (magnetic north, not true north)" if ref.upper().startswith("M") else "") + (
            ". Phone compasses are often 10° to 20° off.")
    return out


# EXIF orientation: (mirrored left to right first, then quarter turns to the left)
ORIENTATION = {2: (True, 0), 3: (False, 2), 4: (True, 2), 5: (True, 1), 6: (False, 3), 7: (True, 3), 8: (False, 1)}


def upright(ctx: CaseContext, ev: Evidence, frame: int | None) -> tuple[np.ndarray, str | None]:
    """The picture as the camera was held, with a note when it had to be turned. The original file stays as it is.

    A skyline has one height per column, so a photo that is stored sideways cannot be used as stored.
    """
    img, info = vw.load_source(ctx, ev, frame)
    if ev.kind == "video":
        raw = vw.video_index(ctx, ev).get("rotation") or 0
        mirror, turns = False, round(float(raw) / 90) % 4
        what = f"rotation {raw}"
    else:
        mirror, turns = ORIENTATION.get(info.get("orientation") or 1, (False, 0))
        what = f"EXIF orientation {info.get('orientation')}"
    if not (mirror or turns):
        return img, None
    if mirror:
        img = img[:, ::-1]
    return np.ascontiguousarray(np.rot90(img, turns)), f"Shown upright, as the file asks for ({what})."


def picture_size(ctx: CaseContext, ev: Evidence, frame: int | None) -> tuple[int, int]:
    img, _ = upright(ctx, ev, frame)
    return int(img.shape[1]), int(img.shape[0])


def _sha(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()


def _frame(ev: Evidence, frame: int | None) -> int | None:
    return (frame or 0) if ev.kind == "video" else None


def _row(s: Any, evidence_id: int, frame: int | None) -> Skyline | None:
    q = select(Skyline).where(Skyline.evidence_id == evidence_id)
    q = q.where(col(Skyline.frame).is_(None) if frame is None else Skyline.frame == frame)
    return s.exec(q).first()  # type: ignore[no-any-return]


def _stamp(v: Viewpoint) -> dict[str, Any]:
    return {"id": v.id, "label": v.label, "name": v.name, **{k: getattr(v, k) for k in INPUTS}}


def get_skyline(ctx: CaseContext, ev: Evidence, frame: int | None) -> dict[str, Any]:
    frame = _frame(ev, frame)
    img, turned = upright(ctx, ev, frame)
    h, w = img.shape[:2]
    with ctx.session() as s:
        hints = camera_hints(s.get(Metadata, ev.id), w / h)
        row = _row(s, ev.id or 0, frame)
        out: dict[str, Any] = {
            "evidence_id": ev.id, "name": ev.original_name, "kind": ev.kind, "frame": frame, "width": w, "height": h,
            "turned": turned, "columns": hz.COLS, "hints": hints, "trace": [None] * hz.COLS, "trace_source": "",
            "fov_deg": hints["fov"] or 60.0, "fov_source": "exif" if hints["fov"] else "",
            "heading_deg": None, "tolerance_deg": 180.0, "result": None, "stale": False}
        if row:
            out.update(trace=json.loads(row.trace_json) or out["trace"], trace_source=row.trace_source,
                       fov_deg=row.fov_deg, fov_source=row.fov_source, heading_deg=row.heading_deg,
                       tolerance_deg=row.tolerance_deg, updated_at=row.updated_at)
            if row.result_json:
                out["result"] = json.loads(row.result_json)
                now = {v.id: _stamp(v) for v in s.exec(select(Viewpoint)).all()}
                was = {p["id"]: p for p in out["result"]["viewpoints"]}
                names = ("label", "name")
                out["stale"] = {i: {k: x for k, x in p.items() if k not in names} for i, p in now.items()} != {
                    i: {k: x for k, x in p.items() if k not in names} for i, p in was.items()}
    return out


def save_skyline(ctx: CaseContext, ev: Evidence, frame: int | None, values: dict[str, Any]) -> dict[str, Any]:
    frame = _frame(ev, frame)
    trace = values["trace"]
    hz.check_trace(trace)
    if not hz.FOV_MIN <= values["fov_deg"] <= hz.FOV_MAX:
        raise hz.HorizonError(f"The field of view must be between {hz.FOV_MIN:g}° and {hz.FOV_MAX:g}°")
    if values["heading_deg"] is not None:
        values["heading_deg"] %= 360
    vw.check_viewable(ev)
    new = {"trace_json": json.dumps([None if v is None else round(v, 5) for v in trace]),
           **{k: values[k] for k in ("trace_source", "fov_deg", "fov_source", "heading_deg", "tolerance_deg")}}
    with ctx.audit.together() as (s, append):
        row = _row(s, ev.id or 0, frame) or Skyline(evidence_id=ev.id or 0, frame=frame, evidence_sha256=ev.sha256)
        if row.id is None or any(getattr(row, k) != v for k, v in new.items()):
            for k, v in new.items():
                setattr(row, k, v)
            row.result_json = None  # it belonged to the earlier values
            row.updated_at = utcnow_iso()
            s.add(row)
            append("terrain.skyline", "evidence", str(ev.id), {
                "frame": frame, "columns": sum(v is not None for v in trace), "evidence_sha256": ev.sha256,
                "trace_sha256": _sha(new["trace_json"]), **{k: v for k, v in new.items() if k != "trace_json"}})
    return get_skyline(ctx, ev, frame)


def detect(ctx: CaseContext, ev: Evidence, frame: int | None) -> list[float | None]:
    img, _ = upright(ctx, ev, _frame(ev, frame))
    return hz.find_skyline(img)


def compare(ctx: CaseContext, ev: Evidence, frame: int | None) -> Job:
    frame = _frame(ev, frame)
    with ctx.session() as s:
        row = _row(s, ev.id or 0, frame)
        ids = [v.id or 0 for v in s.exec(select(Viewpoint).order_by(col(Viewpoint.id))).all()]
    if not row:
        raise hz.HorizonError("Draw the skyline first")
    if not ids:
        raise hz.HorizonError("Add a viewpoint first")
    trace = json.loads(row.trace_json)
    if sum(v is not None for v in trace) < hz.MIN_COLS:
        raise hz.HorizonError("Draw a longer piece of the skyline first")
    used = {k: getattr(row, k) for k in ("trace_json", "fov_deg", "fov_source", "heading_deg", "tolerance_deg")}

    def run(job: JobContext) -> dict[str, Any]:
        width, height = picture_size(ctx, ev, frame)
        points, stamps, notes = [], [], []
        for n, i in enumerate(ids):
            hor = _compute(ctx, i, SubJob(job, 0.7 * n / len(ids), 0.7 * (n + 1) / len(ids)))
            v = get_viewpoint(ctx, i)
            stamps.append({**_stamp(v), "tiles_sha256": hor["tiles_sha256"]})
            notes += [f"{v.label}: {w}" for w in hor["warnings"]]
            points.append({"id": i, "label": v.label, "name": v.name, "angle_deg": hor["angle_deg"]})
        sub = SubJob(job, 0.7, 1)
        res = hz.compare(trace, width / height, row.fov_deg, points, row.heading_deg, row.tolerance_deg, sub.update,
                         job.check_cancelled)
        res.update(viewpoints=[{k: x for k, x in p.items() if k != "tiles_sha256"} for p in stamps],
                   tiles={p["label"]: p["tiles_sha256"] for p in stamps}, created_at=utcnow_iso(),
                   width=width, height=height, warnings=notes, attribution=tr.ATTRIBUTION)
        with ctx.audit.together() as (s, append):
            now = _row(s, ev.id or 0, frame)
            if not now or {k: getattr(now, k) for k in used} != used:
                raise hz.HorizonError("The skyline was changed during the comparison. Start it again.")
            now.result_json = json.dumps(res)
            s.add(now)
            append("terrain.compare", "evidence", str(ev.id), {
                "frame": frame, "evidence_sha256": ev.sha256, "trace_sha256": _sha(row.trace_json),
                "fov_deg": row.fov_deg, "fov_source": row.fov_source,
                "heading_deg": row.heading_deg, "tolerance_deg": row.tolerance_deg, "columns": res["columns"],
                "ranking": [{k: r[k] for k in ("label", "heading", "pitch", "roll", "rms", "score")}
                            for r in res["ranking"]],
                "confidence": res["confidence"], "viewpoints": stamps, "method": res["method"]})
        return {"evidence_id": ev.id, "frame": frame}

    return manager.submit("terrain.compare", user_errors(run), ctx.root, f"Skyline comparison: {ev.original_name}")
