"""Investigation board: load the board, apply one batch of changes atomically, describe what cards point at."""

from __future__ import annotations

import base64
import json
import math
import re
import threading
from collections.abc import Iterable
from typing import Any

from sqlmodel import Session, col, select

from app.core.case import CaseContext
from app.models import (
    Account,
    BoardCard,
    BoardEdge,
    BoardGroup,
    BoardState,
    Capture,
    Derived,
    Evidence,
    Metadata,
    Post,
    PostMedia,
)
from app.services import analysis

CARD_TYPES = ("media", "person", "post", "link", "note", "text", "map", "model")
NEEDS_REF = {"media", "post", "model"}
STYLES = ("solid", "dashed")
ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
ASSET_RE = re.compile(r"^[0-9a-f]{64}\.png$")
MAX_DATA = 100_000
MAX_COORD = 1_000_000
_write_lock = threading.RLock()  # revision check and write must not interleave


class BoardError(ValueError):
    """The batch is not valid; nothing was written."""


class RevisionConflict(Exception):
    """The board changed since the client loaded it."""


# ---------------------------------------------------------------- reading

def card_dict(c: BoardCard) -> dict[str, Any]:
    return {"id": c.id, "type": c.type, "ref_id": c.ref_id, "x": c.x, "y": c.y, "w": c.w, "h": c.h,
            "data": json.loads(c.data_json)}


def group_dict(g: BoardGroup) -> dict[str, Any]:
    return {"id": g.id, "name": g.name, "color": g.color, "card_ids": json.loads(g.card_ids_json)}


def edge_dict(e: BoardEdge) -> dict[str, Any]:
    return e.model_dump()


def _revision(s: Session) -> int:
    st = s.get(BoardState, 1)
    return st.revision if st else 0


def load(ctx: CaseContext) -> dict[str, Any]:
    with ctx.session() as s:
        cards = [card_dict(c) for c in s.exec(select(BoardCard).order_by(col(BoardCard.created_at), col(BoardCard.id)))]
        groups = [group_dict(g) for g in s.exec(select(BoardGroup).order_by(col(BoardGroup.id)))]
        edges = [edge_dict(e) for e in s.exec(select(BoardEdge).order_by(col(BoardEdge.id)))]
        return {"case": str(ctx.root), "revision": _revision(s), "cards": cards, "groups": groups, "edges": edges,
                "info": describe(ctx, s, cards)}


def _chunks(ids: Iterable[int]) -> Iterable[list[int]]:
    todo = sorted(set(ids))
    for i in range(0, len(todo), 500):  # SQLite limits the number of bound values
        yield todo[i:i + 500]


def _by_id(s: Session, model: Any, ids: Iterable[int]) -> dict[int, Any]:
    out: dict[int, Any] = {}
    for part in _chunks(ids):
        out.update({r.id: r for r in s.exec(select(model).where(col(model.id).in_(part)))})
    return out


def describe(ctx: CaseContext, s: Session, cards: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """Live facts about the items the cards point at (names, thumbnails). Never stored on the board."""
    refs: dict[str, set[int]] = {}
    for c in cards:
        if c["ref_id"] is not None:
            refs.setdefault(c["type"], set()).add(c["ref_id"])
    posts = _by_id(s, Post, refs.get("post", ()))
    first_media: dict[int, int] = {}
    for part in _chunks(posts):
        rows = s.exec(select(PostMedia).where(col(PostMedia.post_id).in_(part), col(PostMedia.evidence_id).is_not(None))
                      .order_by(col(PostMedia.position), col(PostMedia.id)))
        for m in rows:
            if m.evidence_id is not None:
                first_media.setdefault(m.post_id, m.evidence_id)
    captures = _by_id(s, Capture, refs.get("link", ()))
    shots: dict[int, dict[str, Any]] = {k: json.loads(c.evidence_ids_json) for k, c in captures.items()}
    ev_ids = refs.get("media", set()) | refs.get("model", set()) | set(first_media.values())
    ev_ids |= {v[r] for v in shots.values() for r in ("png", "json") if isinstance(v.get(r), int)}
    evidence = _by_id(s, Evidence, ev_ids)
    meta: dict[int, Metadata] = {}
    for part in _chunks(refs.get("media", ())):
        meta.update({m.evidence_id: m for m in s.exec(select(Metadata).where(col(Metadata.evidence_id).in_(part)))
                     if m.evidence_id is not None})
    accounts = _by_id(s, Account, refs.get("person", set()) | {p.account_id for p in posts.values() if p.account_id})

    def thumb(eid: int | None) -> str | None:
        ev = evidence.get(eid) if eid is not None else None
        return f"/api/evidence/{ev.id}/thumb" if ev and analysis.thumb_path(ctx, ev).exists() else None

    out: dict[str, dict[str, Any]] = {}
    for c in cards:
        ref, data = c["ref_id"], c["data"]
        if ref is None:
            continue
        if c["type"] in ("media", "model") and (ev := evidence.get(ref)):
            img = thumb(ref)
            if data.get("derived_id"):
                img = f"/api/viewer/derived/{int(data['derived_id'])}/thumb?max_side=640"
            elif data.get("frame") is not None and ev.kind == "video":
                img = f"/api/viewer/{ref}/frame/{int(data['frame'])}?max_side=640"
            md = meta.get(ref)
            out[c["id"]] = {"name": ev.original_name, "kind": ev.kind, "source": ev.source, "sha256": ev.sha256,
                            "image": img, "size": ev.size, "capture_time_utc": md.capture_time_utc if md else None}
        elif c["type"] == "post" and (p := posts.get(ref)):
            a = accounts.get(p.account_id) if p.account_id else None
            out[c["id"]] = {"platform": p.platform, "author": (a.display_name or a.handle) if a else "",
                            "handle": a.handle if a else "", "posted_at_utc": p.posted_at_utc,
                            "text": (p.text or p.title)[:600], "image": thumb(first_media.get(p.id or 0))}
        elif c["type"] == "person" and (a := accounts.get(ref)):
            out[c["id"]] = {"platform": a.platform, "handle": a.handle, "name": a.display_name}
        elif c["type"] == "link" and (cap := captures.get(ref)):
            out[c["id"]] = {"url": cap.final_url or cap.url, "title": cap.title, "captured_at": cap.captured_at,
                            "image": thumb(shots[ref].get("png")), "screenshot_id": shots[ref].get("png"),
                            "favicon": _favicon(ctx, evidence.get(shots[ref].get("json", 0)))}
    return out


def _favicon(ctx: CaseContext, ev: Evidence | None) -> str | None:
    """The site icon saved inside the capture record (captures made from Phase 6 on)."""
    if not ev:
        return None
    try:
        icon = json.loads((ctx.root / ev.stored_path).read_text(encoding="utf-8")).get("favicon")
        mime = str(icon["mime"])
        base64.b64decode(icon["base64"], validate=True)
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return None
    return f"data:{mime};base64,{icon['base64']}" if re.fullmatch(r"image/[a-z0-9.+-]+", mime) else None


# ---------------------------------------------------------------- writing

def _num(v: Any, what: str, lo: float, hi: float) -> float:
    if isinstance(v, bool) or not isinstance(v, int | float) or not math.isfinite(v) or not lo <= v <= hi:
        raise BoardError(f"{what} is out of range")
    return round(float(v), 2)


def _id(v: Any) -> str:
    if not isinstance(v, str) or not ID_RE.match(v):
        raise BoardError("Bad id")
    return v


def _color(v: Any) -> str:
    if not isinstance(v, str) or not COLOR_RE.match(v):
        raise BoardError("Colours must look like #2dd4bf")
    return v.lower()


def _text(v: Any, what: str, limit: int = 300) -> str:
    if not isinstance(v, str) or len(v) > limit:
        raise BoardError(f"{what} must be text of at most {limit} characters")
    return v


def _check_ref(s: Session, ctx: CaseContext, typ: str, ref: int | None, data: dict[str, Any]) -> None:
    if ref is None:
        if typ in NEEDS_REF:
            raise BoardError(f"A {typ} card must point at an item in the case")
    elif typ in ("media", "model"):
        ev = s.get(Evidence, ref)
        if not ev:
            raise BoardError(f"Evidence {ref} does not exist")
        if (ev.kind == "model3d") != (typ == "model"):
            raise BoardError(f"{ev.original_name} cannot be shown on a {typ} card")
        if (did := data.get("derived_id")) is not None:
            d = s.get(Derived, did) if isinstance(did, int) else None
            if not d or d.evidence_id != ref:
                raise BoardError("That saved version does not belong to this item")
        frame = data.get("frame")
        if frame is not None and (not isinstance(frame, int) or isinstance(frame, bool) or frame < 0):
            raise BoardError("frame must be a frame number")
    else:
        table: Any = {"person": Account, "post": Post, "link": Capture, "map": Evidence}.get(typ)
        if table is None:
            raise BoardError(f"A {typ} card cannot point at an item")
        if not s.get(table, ref):
            raise BoardError(f"{table.__name__} {ref} does not exist")
    snap = data.get("snapshot")
    if snap is not None and (not isinstance(snap, str) or not ASSET_RE.match(snap)
                             or not (asset_dir(ctx) / snap).is_file()):
        raise BoardError("Unknown snapshot image")
    if typ == "map":
        _num(data.get("lat"), "Latitude", -90, 90)
        _num(data.get("lon"), "Longitude", -180, 180)


def asset_dir(ctx: CaseContext) -> Any:
    return ctx.derived / "board"


def _changes(old: dict[str, Any], new: dict[str, Any]) -> dict[str, Any]:
    """{field: {from, to}}, looking inside `data` so an edit logs only what really changed."""
    out: dict[str, Any] = {}
    for k in new:
        if k == "id" or old.get(k) == new[k]:
            continue
        if k == "data":
            for f in sorted(set(old[k]) | set(new[k])):
                if old[k].get(f) != new[k].get(f):
                    out[f"data.{f}"] = {"from": old[k].get(f), "to": new[k].get(f)}
        else:
            out[k] = {"from": old.get(k), "to": new[k]}
    return out


def apply(ctx: CaseContext, base_revision: int, upsert: dict[str, list[dict[str, Any]]],
          remove: dict[str, list[str]]) -> dict[str, Any]:
    """Apply one autosave batch in a single transaction and write one audit entry describing it."""
    log: dict[str, list[Any]] = {}

    def note(kind: str, entry: Any) -> None:
        log.setdefault(kind, []).append(entry)

    actor = ctx.examiner()
    with _write_lock, ctx.audit.together() as (s, append):
        rev = _revision(s)
        if rev != base_revision:
            raise RevisionConflict(rev)

        gone = {_id(i) for i in remove.get("cards", [])}
        # threads first: a thread cannot outlive either of its cards
        drop_edges = {_id(i) for i in remove.get("edges", [])}
        for e in s.exec(select(BoardEdge)).all():
            if e.id in drop_edges or e.source_card in gone or e.target_card in gone:
                note("threads_removed", edge_dict(e))
                s.delete(e)
        s.flush()
        for gid in {_id(i) for i in remove.get("groups", [])}:
            if g := s.get(BoardGroup, gid):
                note("groups_removed", group_dict(g))
                s.delete(g)
        for cid in sorted(gone):
            if c := s.get(BoardCard, cid):
                note("cards_removed", card_dict(c))
                s.delete(c)
        s.flush()

        touched: list[dict[str, Any]] = []
        for raw in upsert.get("cards", []):
            cid, typ, data = _id(raw.get("id")), raw.get("type"), raw.get("data")
            if typ not in CARD_TYPES or not isinstance(data, dict):
                raise BoardError("Unknown card type")
            if cid in gone:
                raise BoardError("A card cannot be saved and deleted at once")
            blob = json.dumps(data, ensure_ascii=False, sort_keys=True)
            if len(blob) > MAX_DATA:
                raise BoardError("This card holds too much text")
            ref = raw.get("ref_id")
            if ref is not None and (not isinstance(ref, int) or isinstance(ref, bool)):
                raise BoardError("Bad item id")
            _check_ref(s, ctx, typ, ref, data)
            new = {"id": cid, "type": typ, "ref_id": ref, "data": data,
                   "x": _num(raw.get("x"), "Position", -MAX_COORD, MAX_COORD),
                   "y": _num(raw.get("y"), "Position", -MAX_COORD, MAX_COORD),
                   "w": _num(raw.get("w"), "Width", 40, 4000), "h": _num(raw.get("h"), "Height", 24, 4000)}
            c = s.get(BoardCard, cid)
            if c:
                diff = _changes(card_dict(c), new)
                if not diff:
                    continue
                note("cards_changed", {"id": cid, "type": typ, **diff})
            else:
                c = BoardCard(id=cid, type=typ)
                note("cards_added", new)
            c.type, c.ref_id, c.data_json = typ, ref, blob
            c.x, c.y, c.w, c.h = new["x"], new["y"], new["w"], new["h"]
            s.add(c)
            touched.append(new)
        s.flush()

        for raw in upsert.get("groups", []):
            ids = raw.get("card_ids")
            if not isinstance(ids, list) or not ids:
                raise BoardError("A group needs at least one card")
            ids = list(dict.fromkeys(_id(i) for i in ids))
            if any(not s.get(BoardCard, i) for i in ids):
                raise BoardError("A group contains a card that is not on the board")
            newg: dict[str, Any] = {"id": _id(raw.get("id")), "name": _text(raw.get("name"), "Group name"),
                    "color": _color(raw.get("color")), "card_ids": ids}
            g = s.get(BoardGroup, newg["id"])
            if g:
                if diff := _changes(group_dict(g), newg):
                    note("groups_changed", {"id": g.id, **diff})
            else:
                g = BoardGroup(id=newg["id"])
                note("groups_added", newg)
            g.name, g.color, g.card_ids_json = newg["name"], newg["color"], json.dumps(ids)
            s.add(g)
        s.flush()
        # a deleted card also leaves its group; a card is in one group at most
        seen: set[str] = set()
        for g in s.exec(select(BoardGroup)).all():
            had = json.loads(g.card_ids_json)
            ids = [i for i in had if i not in gone]
            if seen & set(ids):
                raise BoardError("A card can be in one group only")
            seen |= set(ids)
            if not ids:
                note("groups_removed", group_dict(g))
                s.delete(g)
            elif ids != had:
                note("groups_changed", {"id": g.id, "card_ids": {"from": had, "to": ids}})
                g.card_ids_json = json.dumps(ids)
                s.add(g)

        for raw in upsert.get("edges", []):
            newe: dict[str, Any] = {"id": _id(raw.get("id")), "source_card": _id(raw.get("source_card")),
                    "target_card": _id(raw.get("target_card")), "label": _text(raw.get("label"), "Thread label"),
                    "relation": _text(raw.get("relation"), "Relation", 40), "color": _color(raw.get("color")),
                    "style": raw.get("style")}
            if newe["style"] not in STYLES:
                raise BoardError("Thread style must be solid or dashed")
            if newe["source_card"] == newe["target_card"]:
                raise BoardError("A thread needs two different cards")
            if any(not s.get(BoardCard, newe[k]) for k in ("source_card", "target_card")):
                raise BoardError("A thread points at a card that is not on the board")
            ed = s.get(BoardEdge, newe["id"])
            if ed:
                if diff := _changes(edge_dict(ed), newe):
                    note("threads_changed", {"id": ed.id, **diff})
                ed.sqlmodel_update(newe)
            else:
                ed = BoardEdge(**newe)
                note("threads_added", newe)
            s.add(ed)

        if log:
            st = s.get(BoardState, 1) or BoardState(id=1)
            st.revision = rev = rev + 1
            s.add(st)
        info = describe(ctx, s, touched)
        if log:
            append("board.update", "board", "", {"revision": rev, **log}, actor)
    return {"revision": rev, "info": info}


def free_spot(s: Session, w: float, h: float) -> tuple[float, float]:
    """Where a card sent from another screen lands: a new row under everything, filled left to right."""
    boxes = [(c.x, c.y, c.w, c.h) for c in s.exec(select(BoardCard))]
    if not boxes:
        return 0.0, 0.0
    left = min(b[0] for b in boxes)
    right = max(max(b[0] + b[2] for b in boxes), left + 1200)
    bottom = max(b[1] + b[3] for b in boxes)
    last = max(boxes, key=lambda b: (b[1] + b[3], b[0] + b[2]))
    x, y = last[0] + last[2] + 40, last[1]
    clash = any(x < b[0] + b[2] + 20 and b[0] < x + w + 20 and y < b[1] + b[3] + 20 and b[1] < y + h + 20
                for b in boxes)
    return (left, bottom + 60) if clash or x + w > right else (x, y)
