"""Sun checks inside a project: a photo as input, and results that are kept with their inputs and a log entry."""

from __future__ import annotations

import json
from datetime import date, time
from typing import Any

from sqlmodel import col, select

from app.core.case import CaseContext
from app.models import Evidence, Metadata, SunCheck
from app.services import sun, terrain_lab

KINDS = ("day", "times", "places")


def _picture(ctx: CaseContext, evidence_id: int) -> tuple[Evidence, Metadata | None]:
    with ctx.session() as s:
        ev = s.get(Evidence, evidence_id)
        if not ev:
            raise sun.SunError("This item no longer exists")
        if ev.kind not in ("image", "video"):
            raise sun.SunError("Choose a picture or a video")
        return ev, s.exec(select(Metadata).where(Metadata.evidence_id == evidence_id)).first()


def photo_info(ctx: CaseContext, evidence_id: int, frame: int | None) -> dict[str, Any]:
    ev, md = _picture(ctx, evidence_id)
    w, h = terrain_lab.picture_size(ctx, ev, frame)
    return {"id": ev.id, "name": ev.original_name, "kind": ev.kind, "width": w, "height": h,
            "hints": terrain_lab.camera_hints(md, w / h),
            "lat": md.gps_lat if md else None, "lon": md.gps_lon if md else None,
            "taken": md.capture_time_utc if md else None}


def measure(ctx: CaseContext, v: dict[str, Any]) -> dict[str, Any]:
    ev, _ = _picture(ctx, v["evidence_id"])
    w, h = terrain_lab.picture_size(ctx, ev, v.get("frame"))
    return sun.measure(w, h, v["fov"], v["fov_error_pct"], v["base"], v.get("top"), v["tip"], v.get("horizon"),
                       v["click_px"], v.get("heading"), v.get("heading_error") or 0)


def run(kind: str, v: dict[str, Any]) -> dict[str, Any]:
    if kind == "day":
        return sun.day(v["lat"], v["lon"], v["date"], v["time"], v["tz"])
    shadow = sun.shadow_from(v["shadow"])
    if kind == "times":
        return sun.times(v["lat"], v["lon"], shadow, v["date"], v.get("date_to") or v["date"], v["tz"])
    if kind != "places":
        raise sun.SunError("Unknown kind of check")
    t, note = sun.to_utc(v["date"], v["time"], v["tz"])
    out = sun.places(shadow, t)
    out["warnings"] = [note] if note else []
    if v.get("lat") is not None and v.get("lon") is not None:
        out["here"] = sun.fits(shadow, t, v["lat"], v["lon"])
    return out


def _plain(v: Any) -> Any:
    if isinstance(v, date | time):
        return v.isoformat()
    raise TypeError(type(v))


def _row(c: SunCheck) -> dict[str, Any]:
    d = c.model_dump(exclude={"inputs_json", "result_json"})
    return {**d, "inputs": json.loads(c.inputs_json), "result": json.loads(c.result_json)}


def saved(ctx: CaseContext) -> list[dict[str, Any]]:
    with ctx.session() as s:
        rows = [_row(c) for c in s.exec(select(SunCheck).order_by(col(SunCheck.id).desc())).all()]
    for r in rows:  # the list only shows the short facts; the rest is computed again when one is opened
        r["result"] = {k: r["result"].get(k) for k in ("times", "azimuth", "elevation", "width_km", "possible")}
    return rows


def save(ctx: CaseContext, kind: str, name: str, v: dict[str, Any]) -> dict[str, Any]:
    """The server computes the result again, so what is kept always belongs to the inputs kept with it."""
    result = run(kind, v)
    photo = v.get("photo")
    if photo:
        ev, _ = _picture(ctx, photo["evidence_id"])
        photo = {**photo, "name": ev.original_name, "sha256": ev.sha256}
        v = {**v, "photo": photo}
    c = SunCheck(name=" ".join(name.split()) or "Sun check", kind=kind,
                 inputs_json=json.dumps(v, default=_plain, ensure_ascii=False),
                 result_json=json.dumps(result, ensure_ascii=False))
    short = {k: x for k, x in result.items() if k not in ("path", "days", "band", "caveats")}
    with ctx.audit.together() as (s, append):
        s.add(c)
        s.flush()
        append("sun.save", "sun_check", str(c.id), {"name": c.name, "kind": kind, "inputs": json.loads(c.inputs_json),
                                                    "result": short})
        s.refresh(c)
        return _row(c)


def delete(ctx: CaseContext, check_id: int) -> None:
    with ctx.audit.together() as (s, append):
        c = s.get(SunCheck, check_id)
        if not c:
            raise sun.SunError("This check no longer exists")
        was = {"name": c.name, "kind": c.kind, "inputs": json.loads(c.inputs_json)}
        s.delete(c)
        append("sun.delete", "sun_check", str(check_id), was)
