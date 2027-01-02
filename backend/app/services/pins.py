"""The pinned list (SPEC §3): things from every screen, kept at hand in named sections."""

from __future__ import annotations

import json
from collections import defaultdict
from typing import Any

from sqlmodel import Session, col, func, select

from app.core.case import CaseContext
from app.models import (
    Account,
    AudioResult,
    Evidence,
    Lookup,
    MapPin,
    Metadata,
    Pinned,
    PinSection,
    Post,
    PostMedia,
    SunCheck,
    Viewpoint,
)
from app.services import analysis, audio_lab
from app.services.lookup import hub

TABLES: dict[str, Any] = {"evidence": Evidence, "post": Post, "place": MapPin, "audio": AudioResult,
                          "horizon": Viewpoint, "sun": SunCheck, "lookup": Lookup}
SUN = {"day": "Sun on a day", "times": "Time or date from a shadow", "places": "Places that fit a shadow"}
CHUNK = 500


class PinError(ValueError):
    pass


def _by_id(s: Session, table: Any, ids: set[int]) -> dict[int, Any]:
    out: dict[int, Any] = {}
    todo = sorted(ids)
    for i in range(0, len(todo), CHUNK):
        out.update({r.id: r for r in s.exec(select(table).where(col(table.id).in_(todo[i:i + CHUNK]))).all()})
    return out


def _short(text: str, n: int = 90) -> str:
    text = " ".join(text.split())
    return text if len(text) <= n else text[:n - 1].rstrip() + "…"


def _evidence(ctx: CaseContext, ev: Evidence, md: Metadata | None, frame: int | None) -> dict[str, Any]:
    thumb = None
    if frame is not None:
        thumb = f"/api/viewer/{ev.id}/frame/{frame}?max_side=240"
    elif analysis.thumb_path(ctx, ev).exists():
        thumb = f"/api/evidence/{ev.id}/thumb"
    return {"title": ev.original_name + (f", frame {frame + 1}" if frame is not None else ""), "type": ev.kind,
            "detail": "", "thumb": thumb, "evidence_id": ev.id,
            "time_utc": md.capture_time_utc if md else None, "lat": md.gps_lat if md else None,
            "lon": md.gps_lon if md else None}


def _post(p: Post, account: Account | None, media: int | None) -> dict[str, Any]:
    who = f"@{account.handle}" if account else p.platform
    return {"title": _short(p.title or p.text) or f"Post by {who}", "type": "post", "detail": who,
            "thumb": f"/api/evidence/{media}/thumb" if media else None, "time_utc": p.posted_at_utc,
            "lat": None, "lon": None}


def _place(p: MapPin) -> dict[str, Any]:
    return {"title": p.label or "Pin", "type": "place", "detail": f"{p.lat:.6f}, {p.lon:.6f}", "map_id": p.project_id,
            "thumb": f"/api/landmark/pins/{p.id}/photo?size=240" if p.evidence_id else None,
            "time_utc": None, "lat": p.lat, "lon": p.lon}


def _audio(r: AudioResult, ev: Evidence | None) -> dict[str, Any]:
    return {"title": audio_lab.KINDS.get(r.kind, r.kind), "type": "audio", "detail": ev.original_name if ev else "",
            "thumb": None, "time_utc": None, "lat": None, "lon": None, "evidence_id": r.evidence_id}


def _horizon(v: Viewpoint) -> dict[str, Any]:
    return {"title": f"Horizon {v.label}" + (f": {v.name}" if v.name else ""), "type": "horizon",
            "detail": f"{v.lat:.6f}, {v.lon:.6f}", "thumb": None, "time_utc": None, "lat": v.lat, "lon": v.lon}


def _sun(c: SunCheck) -> dict[str, Any]:
    i = json.loads(c.inputs_json)
    here = c.kind != "places" and i.get("lat") is not None and i.get("lon") is not None
    return {"title": c.name, "type": "sun", "detail": SUN.get(c.kind, c.kind), "thumb": None, "time_utc": None,
            "lat": i["lat"] if here else None, "lon": i["lon"] if here else None}


def _lookup(r: Lookup) -> dict[str, Any]:
    return {"title": r.target, "type": "lookup", "detail": hub.KIND_NAMES.get(r.kind, r.kind), "thumb": None,
            "time_utc": None, "lat": None, "lon": None}


def describe(ctx: CaseContext, s: Session, pins: list[Pinned]) -> list[dict[str, Any]]:
    """Every pin with what its item says now. An item that was deleted keeps its old name."""
    ids: dict[str, set[int]] = defaultdict(set)
    for p in pins:
        ids[p.kind].add(p.ref_id)
    found = {k: _by_id(s, t, ids[k]) for k, t in TABLES.items()}
    sound = _by_id(s, Evidence, {r.evidence_id for r in found["audio"].values()})
    accounts = _by_id(s, Account, {p.account_id for p in found["post"].values() if p.account_id})
    md: dict[int, Metadata] = {}
    media: dict[int, int] = {}
    ev_ids, post_ids = sorted(ids["evidence"]), sorted(ids["post"])
    for i in range(0, len(ev_ids), CHUNK):
        rows = s.exec(select(Metadata).where(col(Metadata.evidence_id).in_(ev_ids[i:i + CHUNK]))).all()
        md.update({m.evidence_id: m for m in rows})
    for i in range(0, len(post_ids), CHUNK):
        for m in s.exec(select(PostMedia).where(col(PostMedia.post_id).in_(post_ids[i:i + CHUNK]))
                        .order_by(col(PostMedia.position))).all():
            if m.evidence_id:
                media.setdefault(m.post_id, m.evidence_id)
    out = []
    for p in pins:
        r = found[p.kind].get(p.ref_id)
        if r is None:
            d = {"title": p.title, "type": p.kind, "detail": "", "thumb": None, "time_utc": None, "lat": None,
                 "lon": None}
        elif p.kind == "evidence":
            d = _evidence(ctx, r, md.get(p.ref_id), p.frame)
        elif p.kind == "post":
            d = _post(r, accounts.get(r.account_id), media.get(p.ref_id))
        elif p.kind == "audio":
            d = _audio(r, sound.get(r.evidence_id))
        else:
            plain: dict[str, Any] = {"place": _place, "horizon": _horizon, "sun": _sun,
                                     "lookup": _lookup}
            d = plain[p.kind](r)
        out.append({**p.model_dump(exclude={"title"}), **d, "gone": r is None})
    return out


def _ordered(s: Session) -> tuple[list[PinSection], list[Pinned]]:
    return (list(s.exec(select(PinSection).order_by(col(PinSection.position), col(PinSection.id))).all()),
            list(s.exec(select(Pinned).order_by(col(Pinned.position), col(Pinned.id))).all()))


def overview(ctx: CaseContext) -> dict[str, Any]:
    with ctx.session() as s:
        sections, pins = _ordered(s)
        return {"sections": [x.model_dump() for x in sections], "pins": describe(ctx, s, pins)}


def _get(s: Session, table: Any, row_id: int, what: str) -> Any:
    r = s.get(table, row_id)
    if r is None:
        raise PinError(f"This {what} no longer exists")
    return r


def _next(s: Session, table: Any) -> int:
    top = s.exec(select(func.max(table.position))).one()
    return 0 if top is None else int(top) + 1


def add(ctx: CaseContext, kind: str, ref_id: int, frame: int | None, section_id: int | None) -> dict[str, Any]:
    """Pinning the same thing twice gives back the pin that is there."""
    if kind not in TABLES:
        raise PinError("This cannot be pinned")
    with ctx.audit.together() as (s, append):
        item = _get(s, TABLES[kind], ref_id, "item")
        if frame is not None and (kind != "evidence" or item.kind != "video"):
            raise PinError("Only a video has frames")
        old = s.exec(select(Pinned).where(Pinned.kind == kind, Pinned.ref_id == ref_id,
                                          Pinned.frame == frame)).first()
        if old:
            return describe(ctx, s, [old])[0]
        if section_id is not None:
            _get(s, PinSection, section_id, "section")
        p = Pinned(kind=kind, ref_id=ref_id, frame=frame, section_id=section_id, position=_next(s, Pinned))
        p.title = describe(ctx, s, [p])[0]["title"]
        s.add(p)
        s.flush()
        append("pin.add", "pinned", str(p.id), {"kind": kind, "ref_id": ref_id, "frame": frame, "title": p.title,
                                                "section_id": section_id})
        s.refresh(p)
        return describe(ctx, s, [p])[0]


def edit(ctx: CaseContext, pid: int, note: str) -> dict[str, Any]:
    with ctx.audit.together() as (s, append):
        p = _get(s, Pinned, pid, "pin")
        note = note.strip()
        if note != p.note:
            before, p.note = p.note, note
            s.add(p)
            s.flush()
            append("pin.edit", "pinned", str(pid), {"note": [before, note]})
            s.refresh(p)
        return describe(ctx, s, [p])[0]


def remove(ctx: CaseContext, pid: int) -> None:
    with ctx.audit.together() as (s, append):
        p = _get(s, Pinned, pid, "pin")
        was = p.model_dump(exclude={"id", "position"})
        s.delete(p)
        s.flush()
        append("pin.remove", "pinned", str(pid), was)


def _name(name: str) -> str:
    name = " ".join(name.split())
    if not name:
        raise PinError("Give the section a name")
    return name


def add_section(ctx: CaseContext, name: str) -> dict[str, Any]:
    with ctx.audit.together() as (s, append):
        x = PinSection(name=_name(name), position=_next(s, PinSection))
        s.add(x)
        s.flush()
        append("pin.section_add", "pin_section", str(x.id), {"name": x.name})
        s.refresh(x)
        return x.model_dump()


def edit_section(ctx: CaseContext, sid: int, name: str | None, text: str | None) -> dict[str, Any]:
    with ctx.audit.together() as (s, append):
        x = _get(s, PinSection, sid, "section")
        diff = {}
        for k, v in {"name": None if name is None else _name(name), "text": None if text is None else text.strip()
                     }.items():
            if v is not None and v != getattr(x, k):
                diff[k] = [getattr(x, k), v]
                setattr(x, k, v)
        if diff:
            s.add(x)
            s.flush()
            append("pin.section_edit", "pin_section", str(sid), diff)
            s.refresh(x)
        return x.model_dump()


def delete_section(ctx: CaseContext, sid: int) -> None:
    """The pins in it stay, without a section."""
    with ctx.audit.together() as (s, append):
        x = _get(s, PinSection, sid, "section")
        pins = s.exec(select(Pinned).where(Pinned.section_id == sid)).all()
        for p in pins:
            p.section_id = None
            s.add(p)
        s.flush()
        s.delete(x)
        s.flush()
        append("pin.section_delete", "pin_section", str(sid),
               {"name": x.name, "text": x.text, "pins": [p.id for p in pins]})


def arrange(ctx: CaseContext, layout: list[dict[str, Any]]) -> dict[str, Any]:
    """Stores the order as it is on screen: every section once, every pin once."""
    want_s = [x["section_id"] for x in layout if x["section_id"] is not None]
    want_p = [i for x in layout for i in x["pins"]]
    with ctx.audit.together() as (s, append):
        sections, pins = _ordered(s)
        if sorted(want_s) != sorted(x.id or 0 for x in sections) or sorted(want_p) != sorted(p.id or 0 for p in pins):
            raise PinError("The pinned list changed in another window. Look at it again first.")
        place = {i: (x["section_id"], n) for n, (x, i) in enumerate((x, i) for x in layout for i in x["pins"])}
        changed = False  # what stays where it is must not be written: every write needs its log entry
        for sec in sections:
            if sec.position != (n := want_s.index(sec.id or 0)):
                sec.position, changed = n, True
                s.add(sec)
        for p in pins:
            if (new := place[p.id or 0]) != (p.section_id, p.position):
                (p.section_id, p.position), changed = new, True
                s.add(p)
        if changed:
            s.flush()
            append("pin.arrange", "pinned", "", {"layout": layout})
    return overview(ctx)
