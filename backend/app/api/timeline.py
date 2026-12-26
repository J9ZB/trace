"""Timeline (SPEC §6): items from media / posts / user events, user events CRUD, hide/restore, exports."""

from __future__ import annotations

import base64
import binascii
import hashlib
import json
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import FileResponse
from pydantic import BaseModel
from sqlmodel import delete, select

from app.api.deps import require_case
from app.core.case import CaseContext
from app.models import EVENT_KINDS, Evidence, Post, TimelineEvent, TimelineHidden, utcnow_iso
from app.services import timeline as tl

router = APIRouter(prefix="/api/timeline", tags=["timeline"])


@router.get("")
def get_timeline(account_id: int | None = None, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    return tl.build_items(ctx, account_id)


@router.get("/count")
def count(ctx: CaseContext = Depends(require_case)) -> dict[str, int]:
    """How many things are on the timeline, for the button in the menu."""
    return {"count": len(tl.build_items(ctx)["items"])}


# ---------------------------------------------------------------- user events

class EventIn(BaseModel):
    kind: str = "external"
    title: str
    description: str = ""
    time_local: str
    end_local: str | None = None
    tz: str = "UTC"
    color: str = ""
    evidence_id: int | None = None
    post_id: int | None = None


class EventPatch(BaseModel):
    title: str | None = None
    description: str | None = None
    color: str | None = None
    time_local: str | None = None
    end_local: str | None = None
    tz: str | None = None


def _times(local: str, end: str | None, tz: str) -> tuple[str, str | None, str]:
    try:
        start = tl.to_utc(local, tz)
        stop = tl.to_utc(end, tz) if end else None
    except tl.TimeInputError as exc:
        raise HTTPException(400, str(exc)) from exc
    if stop and stop < start:
        raise HTTPException(400, "The end time is before the start time")
    return start, stop, f"{local} {tz}"


def _check_refs(ctx: CaseContext, evidence_id: int | None, post_id: int | None) -> None:
    with ctx.session() as s:
        if evidence_id is not None and not s.get(Evidence, evidence_id):
            raise HTTPException(404, f"Evidence #{evidence_id} not found")
        if post_id is not None and not s.get(Post, post_id):
            raise HTTPException(404, f"Post #{post_id} not found")


@router.post("/events")
def create_event(body: EventIn, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    if body.kind not in EVENT_KINDS:
        raise HTTPException(400, "kind must be external or note")
    if not body.title.strip():
        raise HTTPException(400, "Give the event a title")
    _check_refs(ctx, body.evidence_id, body.post_id)
    start, stop, typed = _times(body.time_local, body.end_local, body.tz)
    ev = TimelineEvent(kind=body.kind, title=body.title.strip(), description=body.description.strip(),
                       time_utc=start, time_end_utc=stop, time_input=typed, color=body.color,
                       evidence_id=body.evidence_id, post_id=body.post_id)
    with ctx.session() as s:
        s.add(ev)
        s.commit()
        s.refresh(ev)
    ctx.audit.log("timeline.event.create", "timeline_event", ev.id or "", ev.model_dump(exclude={"id"}))
    return ev.model_dump()


@router.patch("/events/{event_id}")
def patch_event(event_id: int, body: EventPatch, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    with ctx.session() as s:
        ev = s.get(TimelineEvent, event_id)
        if not ev:
            raise HTTPException(404, "Event not found")
        changes: dict[str, Any] = {k: v.strip() if isinstance(v, str) else v
                                   for k, v in body.model_dump(include={"title", "description", "color"},
                                                               exclude_none=True).items()}
        if "title" in changes and not changes["title"]:
            raise HTTPException(400, "Give the event a title")
        if body.time_local is not None:
            start, stop, typed = _times(body.time_local, body.end_local, body.tz or "UTC")
            changes.update({"time_utc": start, "time_end_utc": stop, "time_input": typed})
        diff = {k: {"from": getattr(ev, k), "to": v} for k, v in changes.items() if getattr(ev, k) != v}
        for k, v in changes.items():
            setattr(ev, k, v)
        s.add(ev)
        s.commit()
        s.refresh(ev)
    if diff:
        ctx.audit.log("timeline.event.update", "timeline_event", event_id, diff)
    return ev.model_dump()


@router.delete("/events/{event_id}")
def delete_event(event_id: int, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    with ctx.session() as s:
        ev = s.get(TimelineEvent, event_id)
        if not ev:
            raise HTTPException(404, "Event not found")
        snapshot = ev.model_dump(exclude={"id"})
        s.delete(ev)
        s.commit()
    ctx.audit.log("timeline.event.delete", "timeline_event", event_id, snapshot)
    return {"deleted": event_id}


class CsvImport(BaseModel):
    csv: str
    filename: str = "events.csv"
    tz: str = "UTC"


@router.post("/events/import")
def import_events(body: CsvImport, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    """Bulk-add external events from a CSV (e.g. a list of known incidents). All rows or none."""
    try:
        rows = tl.parse_events_csv(body.csv, body.tz)
    except tl.TimeInputError as exc:
        raise HTTPException(400, str(exc)) from exc
    sha = hashlib.sha256(body.csv.encode("utf-8")).hexdigest()
    with ctx.session() as s:
        for r in rows:
            s.add(TimelineEvent(source="csv", **r))
        s.commit()
    ctx.audit.log("timeline.event.import", "timeline_event", "", {"filename": body.filename, "sha256": sha,
                                                                    "rows": len(rows), "default_tz": body.tz})
    return {"imported": len(rows), "sha256": sha}


# ---------------------------------------------------------------- hide / restore

class Keys(BaseModel):
    keys: list[str]


@router.post("/hide")
def hide(body: Keys, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    keys = sorted({k for k in body.keys if k.split(":")[0] in ("ev", "post")})
    if not keys:
        raise HTTPException(400, "Only media and post items can be removed from the timeline; delete events instead")
    with ctx.session() as s:
        have = set(s.exec(select(TimelineHidden.item_key)).all())
        new = [k for k in keys if k not in have]
        for k in new:
            s.add(TimelineHidden(item_key=k))
        s.commit()
    if new:
        ctx.audit.log("timeline.hide", "timeline", "", {"keys": new})
    return {"hidden": new}


@router.delete("/hide")
def restore(ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    with ctx.session() as s:
        keys = list(s.exec(select(TimelineHidden.item_key)).all())
        s.exec(delete(TimelineHidden))  # type: ignore[call-overload]
        s.commit()
    if keys:
        ctx.audit.log("timeline.restore", "timeline", "", {"keys": keys})
    return {"restored": keys}


# ---------------------------------------------------------------- exports

def _export_name(ext: str) -> str:
    return f"timeline-{datetime.now(UTC).strftime('%Y%m%d-%H%M%S')}.{ext}"


def _write(ctx: CaseContext, name: str, data: bytes, details: dict[str, Any]) -> dict[str, Any]:
    ctx.exports.mkdir(parents=True, exist_ok=True)
    p = ctx.exports / name
    p.write_bytes(data)
    sha = hashlib.sha256(data).hexdigest()
    ctx.audit.log("timeline.export", "export", name, {"sha256": sha, "size": len(data), **details})
    return {"name": name, "sha256": sha, "size": len(data), "url": f"/api/timeline/exports/{name}"}


class ExportIn(BaseModel):
    format: str  # csv | json
    mode: str = "capture"
    account_id: int | None = None
    until: str | None = None
    keys: list[str] | None = None  # export only these (e.g. the visible window)


@router.post("/export")
def export(body: ExportIn, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    if body.format not in ("csv", "json") or body.mode not in ("capture", "post"):
        raise HTTPException(400, "format must be csv or json; mode capture or post")
    items = tl.select_items(tl.build_items(ctx, body.account_id), body.mode, body.until, body.keys)
    details = {"format": body.format, "mode": body.mode, "account_id": body.account_id, "until": body.until,
               "items": len(items)}
    if body.format == "csv":
        data = ("﻿" + tl.to_csv(items)).encode("utf-8")  # BOM so Excel reads Arabic correctly
    else:
        info = ctx.info()
        data = json.dumps({"case": info.name, "generated_at": utcnow_iso(), "times": "UTC (ISO 8601, Z)",
                           "placement": "capture time" if body.mode == "capture" else "post time",
                           "until": body.until, "account_id": body.account_id, "count": len(items),
                           "items": items}, ensure_ascii=False, indent=1).encode("utf-8")
    return _write(ctx, _export_name(body.format), data, details)


class PngIn(BaseModel):
    png_base64: str
    mode: str = "capture"
    view_start: str | None = None
    view_end: str | None = None
    timezone: str = "UTC"


PNG_SIG = b"\x89PNG\r\n\x1a\n"


@router.post("/export/png")
def export_png(body: PngIn, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    raw = body.png_base64.split(",", 1)[-1]
    try:
        data = base64.b64decode(raw, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise HTTPException(400, "Not valid base64") from exc
    if not data.startswith(PNG_SIG) or len(data) > 50_000_000:
        raise HTTPException(400, "Not a PNG image")
    return _write(ctx, _export_name("png"), data, {"format": "png", "mode": body.mode, "view_start": body.view_start,
                                                   "view_end": body.view_end, "timezone": body.timezone})


@router.get("/exports")
def list_exports(ctx: CaseContext = Depends(require_case)) -> list[dict[str, Any]]:
    if not ctx.exports.exists():
        return []
    files = sorted(ctx.exports.glob("timeline-*.*"), key=lambda p: p.name, reverse=True)
    return [{"name": p.name, "size": p.stat().st_size, "url": f"/api/timeline/exports/{p.name}"} for p in files[:50]]


@router.get("/exports/{name}")
def get_export(name: str, download: bool = Query(False), ctx: CaseContext = Depends(require_case)) -> FileResponse:
    if "/" in name or "\\" in name or not name.startswith("timeline-"):
        raise HTTPException(404)
    p = ctx.exports / name
    if not p.exists():
        raise HTTPException(404, "Export not found")
    media = {"csv": "text/csv; charset=utf-8", "json": "application/json", "png": "image/png"}.get(p.suffix[1:],
                                                                                                 "application/octet-stream")
    return FileResponse(p, media_type=media, filename=f"{ctx.info().slug}-{name}",
                        content_disposition_type="attachment" if download else "inline")

