"""Timeline items (SPEC §6), built from what the case already holds.

Three lanes:
* ``capture`` — media (image / video / audio) placed at the capture time resolved by the metadata analysis;
* ``post``    — posts with a posted time (platform exports and manual entries);
* ``external``— events the examiner added (or imported from CSV).

A media item linked to a post carries that post's time too, so the UI can switch between "by capture time" and
"by post time" and draw the connector. A capture time *after* the post time is impossible and flagged.
"""

from __future__ import annotations

import csv
import io
import json
from datetime import UTC, datetime
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlmodel import col, select

from app.core.case import CaseContext
from app.models import Account, Evidence, Metadata, Post, PostMedia, TimelineEvent, TimelineHidden
from app.services.report import safe_cell

MEDIA_KINDS = ("image", "video", "audio")
EVENT_COLORS = {"external": "#a855f7", "note": "#64748b"}


class TimeInputError(ValueError):
    pass


def parse_iso(s: str) -> datetime:
    return datetime.fromisoformat(s.replace("Z", "+00:00"))


def iso_z(dt: datetime) -> str:
    return dt.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def to_utc(value: str, tz: str) -> str:
    """'2024-05-01T13:45' in ``tz`` → UTC 'Z' string. A value with its own offset keeps it."""
    value = value.strip()
    if not value:
        raise TimeInputError("Time is required")
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00").replace(" ", "T", 1))
    except ValueError as exc:
        raise TimeInputError(f"Time {value!r} must look like 2024-05-01T13:45 or 2024-05-01T13:45:00+03:00") from exc
    if dt.tzinfo is None:
        try:
            dt = dt.replace(tzinfo=ZoneInfo(tz))
        except (ZoneInfoNotFoundError, ValueError) as exc:
            raise TimeInputError(f"Unknown timezone {tz!r}") from exc
    return iso_z(dt)


def gap_label(seconds: float) -> str:
    s = int(abs(seconds))
    d, rem = divmod(s, 86400)
    h, rem = divmod(rem, 3600)
    m = rem // 60
    parts = [f"{d} d"] if d else []
    if h:
        parts.append(f"{h} h")
    if not d and (m or not h):
        parts.append(f"{m} min")
    return " ".join(parts)


def build_items(ctx: CaseContext, account_id: int | None = None, include_hidden: bool = False) -> dict[str, Any]:
    with ctx.session() as s:
        hidden = set(s.exec(select(TimelineHidden.item_key)).all())
        accounts = {a.id: a for a in s.exec(select(Account)).all()}

        pstmt = select(Post)
        if account_id is not None:
            pstmt = pstmt.where(Post.account_id == account_id)
        posts = {p.id: p for p in s.exec(pstmt).all()}

        estmt = (select(Evidence, Metadata).outerjoin(Metadata, col(Metadata.evidence_id) == col(Evidence.id))
                 .where(col(Evidence.kind).in_(MEDIA_KINDS)).where(Evidence.source != "url_capture"))
        if account_id is not None:
            estmt = estmt.where(Evidence.account_id == account_id)
        media = s.exec(estmt).all()

        links: dict[int, list[int]] = {}
        for pm in s.exec(select(PostMedia).where(col(PostMedia.evidence_id).is_not(None))).all():
            assert pm.evidence_id is not None
            links.setdefault(pm.evidence_id, []).append(pm.post_id)
        events = s.exec(select(TimelineEvent)).all()

    from app.services import analysis  # local import: analysis imports heavy tooling

    items: list[dict[str, Any]] = []
    no_time = 0
    for ev, md in media:
        key = f"ev:{ev.id}"
        if key in hidden and not include_hidden:
            continue
        linked = [posts[pid] for pid in links.get(ev.id or 0, []) if pid in posts]
        timed = sorted((p for p in linked if p.posted_at_utc), key=lambda p: p.posted_at_utc or "")
        capture = md.capture_time_utc if md else None
        post_time = timed[0].posted_at_utc if timed else None
        if not capture and not post_time:
            no_time += 1
            continue
        gap = (parse_iso(post_time) - parse_iso(capture)).total_seconds() if capture and post_time else None
        flag, flag_note = None, ""
        if gap is not None and gap < 0:
            flag = "capture_after_post"
            flag_note = (f"Taken {gap_label(gap)} after it was posted, which cannot be right. "
                         "Check where the times come from.")
        items.append({
            "key": key, "lane": "capture", "kind": ev.kind, "evidence_id": ev.id,
            "title": ev.original_name, "text": "", "sha256": ev.sha256,
            "time_utc": capture, "time_end_utc": None,
            "time_source": (md.capture_time_source if md else None) or "",
            "weak": bool(md and md.capture_time_weak),
            "post_time_utc": post_time, "post_key": f"post:{timed[0].id}" if timed else None,
            "post_ids": [p.id for p in linked], "gap_seconds": gap, "flag": flag, "flag_note": flag_note,
            "has_thumb": analysis.thumb_path(ctx, ev).exists(),
            "duration": md.duration if md else None,
            "account": _acc(accounts.get(ev.account_id)),
            "hidden": key in hidden,
        })
    for p in posts.values():
        key = f"post:{p.id}"
        if not p.posted_at_utc or (key in hidden and not include_hidden):
            continue
        items.append({
            "key": key, "lane": "post", "kind": p.kind, "post_id": p.id, "platform": p.platform,
            "title": p.title, "text": p.text, "time_utc": p.posted_at_utc, "time_end_utc": None,
            "time_source": p.posted_time_source, "weak": False,
            "hashtags": json.loads(p.hashtags_json), "has_text": bool(p.text.strip()),
            "post_url": p.post_url, "account": _acc(accounts.get(p.account_id)), "hidden": key in hidden,
        })
    for e in events:
        items.append({
            "key": f"event:{e.id}", "lane": "external", "kind": e.kind, "event_id": e.id,
            "title": e.title, "text": e.description, "time_utc": e.time_utc, "time_end_utc": e.time_end_utc,
            "time_source": f"Entered by hand ({e.time_input})" if e.time_input else "Entered by hand",
            "weak": False, "color": e.color or EVENT_COLORS.get(e.kind, EVENT_COLORS["external"]),
            "evidence_id": e.evidence_id, "post_id": e.post_id, "source": e.source, "hidden": False,
        })

    items.sort(key=lambda i: i["time_utc"] or i.get("post_time_utc") or "")
    times = [t for i in items for t in (i["time_utc"], i.get("post_time_utc"), i.get("time_end_utc")) if t]
    return {
        "items": items,
        "range": {"start": min(times), "end": max(times)} if times else None,
        "counts": {
            "capture": sum(1 for i in items if i["lane"] == "capture"),
            "post": sum(1 for i in items if i["lane"] == "post"),
            "external": sum(1 for i in items if i["lane"] == "external"),
            "flagged": sum(1 for i in items if i.get("flag")),
            "weak": sum(1 for i in items if i["weak"]),
            "no_time": no_time,
            "hidden": len(hidden),
        },
    }


def _acc(a: Account | None) -> dict[str, Any] | None:
    return {"id": a.id, "handle": a.handle, "platform": a.platform} if a else None


def placed_time(item: dict[str, Any], mode: str) -> str | None:
    if item["lane"] == "capture" and mode == "post":
        return item.get("post_time_utc") or item["time_utc"]
    return item["time_utc"] or item.get("post_time_utc")


def select_items(data: dict[str, Any], mode: str = "capture", until: str | None = None,
                 keys: list[str] | None = None) -> list[dict[str, Any]]:
    out = []
    wanted = set(keys) if keys else None
    for i in data["items"]:
        t = placed_time(i, mode)
        if wanted is not None and i["key"] not in wanted:
            continue
        if until and t and parse_iso(t) > parse_iso(until):
            continue
        out.append(i | {"placed_utc": t})
    out.sort(key=lambda i: i["placed_utc"] or "")
    return out


CSV_COLUMNS = ["key", "lane", "kind", "placed_utc", "time_utc", "time_end_utc", "time_source", "weak",
               "post_time_utc", "gap_seconds", "flag", "title", "text", "evidence_id", "sha256", "post_id",
               "event_id", "account"]


def to_csv(items: list[dict[str, Any]]) -> str:
    buf = io.StringIO()
    w = csv.DictWriter(buf, fieldnames=CSV_COLUMNS, extrasaction="ignore", lineterminator="\n")
    w.writeheader()
    for i in items:
        row = {k: i.get(k) for k in CSV_COLUMNS}
        row["weak"] = "yes" if i["weak"] else "no"
        row["account"] = f"{i['account']['platform']}:@{i['account']['handle']}" if i.get("account") else ""
        w.writerow({k: "" if v is None else safe_cell(v) for k, v in row.items()})
    return buf.getvalue()


def parse_events_csv(text: str, default_tz: str) -> list[dict[str, Any]]:
    """Columns: time (required), end_time, title (required), description, timezone, kind, color.

    A time with its own offset ("+03:00" / "Z") keeps it; otherwise the row's timezone, else ``default_tz``.
    Raises TimeInputError naming the first bad row; nothing is imported in that case.
    """
    reader = csv.DictReader(io.StringIO(text.lstrip("﻿")))
    fields = {f.strip().lower() for f in reader.fieldnames or []}
    missing = {"time", "title"} - fields
    if missing:
        raise TimeInputError("The CSV needs a header row with columns: time, title "
                             f"(missing: {', '.join(sorted(missing))})")
    out = []
    for n, raw in enumerate(reader, start=2):
        row = {(k or "").strip().lower(): (v or "").strip() for k, v in raw.items()}
        if not any(row.values()):
            continue
        tz = row.get("timezone") or default_tz
        kind = row.get("kind") or "external"
        if kind not in ("external", "note"):
            raise TimeInputError(f"Row {n}: kind must be external or note")
        if not row.get("title"):
            raise TimeInputError(f"Row {n}: title is empty")
        try:
            start = to_utc(row["time"], tz)
            end = to_utc(row["end_time"], tz) if row.get("end_time") else None
        except TimeInputError as exc:
            raise TimeInputError(f"Row {n}: {exc}") from exc
        if end and end < start:
            raise TimeInputError(f"Row {n}: end_time is before time")
        out.append({"kind": kind, "time_utc": start, "time_end_utc": end, "title": row["title"],
                    "description": row.get("description", ""), "color": row.get("color", ""),
                    "time_input": f"{row['time']}{'' if _has_offset(row['time']) else ' ' + tz}"})
    if not out:
        raise TimeInputError("The CSV has no rows")
    return out


def _has_offset(v: str) -> bool:
    try:
        return datetime.fromisoformat(v.replace("Z", "+00:00").replace(" ", "T", 1)).tzinfo is not None
    except ValueError:
        return False
