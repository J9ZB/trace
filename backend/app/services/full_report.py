"""The report of a project: what is in it, what the user pinned and wrote, and how it was done (SPEC §3, §14).

It only arranges: every sentence about what something means is the user's own. Results that are estimates keep their
confidence and their method.
"""

from __future__ import annotations

import csv
import io
import json
import re
from collections import Counter
from datetime import UTC, datetime
from typing import Any

from PIL import Image
from sqlmodel import col, select

from app.core import config
from app.core.case import CaseContext
from app.core.jobs import JobContext, JobError
from app.models import AudioResult, AuditLog, Evidence, MapPin, Metadata, Post, SunCheck, utcnow_iso
from app.services import analysis, audio_dsp, audio_export, pins, prereqs, terrain_export, terrain_lab, timeline
from app.services import audio_lab as lab
from app.services import landmark as lm
from app.services import terrain as tr
from app.services.doc_out import DocOut, jpeg, utc
from app.services.pdf import PdfError
from app.services.viewer import ViewerError

PICTURE = re.compile(r"(board|timeline|landmark|terrain|audio|compare)-[\w-]+\.(png|jpg)")
WHAT = {"board": "Board", "timeline": "Timeline", "landmark": "Map", "terrain": "Skyline", "audio": "Spectrogram",
        "compare": "Comparison"}
MAX_ROWS = 2000  # of the timeline and the log in the document itself; the CSV files always hold everything
MAX_PDF_SIDE = 3000
KINDS = {"image": "picture", "webcapture": "saved web page", "model3d": "3D model", "other": "other file"}


def pictures(ctx: CaseContext) -> list[dict[str, Any]]:
    """Pictures already exported from the other screens, newest first."""
    out = []
    if ctx.exports.is_dir():
        for p in ctx.exports.iterdir():
            m = PICTURE.fullmatch(p.name)
            if m and p.is_file():
                st = p.stat()
                out.append({"name": p.name, "what": WHAT[m[1]], "kind": m[1], "size": st.st_size,
                            "made_at": datetime.fromtimestamp(st.st_mtime, UTC).isoformat(timespec="seconds")})
    return sorted(out, key=lambda x: (x["made_at"], x["name"]), reverse=True)


def _ms(iso: str | None) -> str:
    return utc(iso) if iso else ""


def _place(lat: float | None, lon: float | None) -> str:
    return "" if lat is None or lon is None else f"{lat:.6f}, {lon:.6f}"


def _facts(o: DocOut, rows: list[list[Any]]) -> None:
    rows = [r for r in rows if r[1] not in (None, "")]
    if rows:
        o.table((["", ""], rows))


def _csv(head: list[str], rows: list[list[Any]]) -> bytes:
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator="\n")
    w.writerow(head)
    w.writerows(rows)
    return buf.getvalue().encode("utf-8-sig")


# ---------------------------------------------------------------- one pinned thing

def _evidence(ctx: CaseContext, o: DocOut, p: dict[str, Any]) -> None:
    with ctx.session() as s:
        ev = s.get(Evidence, p["ref_id"])
        md = s.exec(select(Metadata).where(Metadata.evidence_id == p["ref_id"])).first()
    if ev is None:
        return
    if ev.kind == "image" or p["frame"] is not None:
        try:
            o.picture(f"-p{p['id']}.jpg", jpeg(lm.cutout(ctx, ev, p["frame"], None)[0]), p["title"])
        except ViewerError as exc:
            o.text(f"The picture could not be opened: {exc}")
    elif (thumb := analysis.thumb_path(ctx, ev)).is_file():
        with Image.open(thumb) as im:
            buf = io.BytesIO()
            im.convert("RGB").save(buf, "JPEG", quality=88)
        o.picture(f"-p{p['id']}.jpg", buf.getvalue(), p["title"])
    _facts(o, [["Item", f"#{ev.id}, {KINDS.get(ev.kind, ev.kind)}"],
               ["Frame", None if p["frame"] is None else p["frame"] + 1],
               ["SHA-256", ev.sha256], ["Came from", ev.source_ref],
               ["Added", _ms(ev.imported_at)],
               ["Time in the file", _ms(md.capture_time_utc)
                + f" ({_source(md.capture_time_source, md.capture_time_weak)})" if md and md.capture_time_utc else ""],
               ["Location in the file", _place(md.gps_lat, md.gps_lon) if md else ""],
               ["Device", " ".join(x for x in (md.make, md.model) if x) if md else ""],
               ["Your note on the item", ev.notes]])


def _post(ctx: CaseContext, o: DocOut, p: dict[str, Any]) -> None:
    with ctx.session() as s:
        post = s.get(Post, p["ref_id"])
    if post is None:
        return
    o.text(post.text)
    _facts(o, [["Account", p["detail"]], ["Platform", post.platform],
               ["Posted", _ms(post.posted_at_utc) + (f" ({post.posted_time_source})" if post.posted_time_source else "")
                if post.posted_at_utc else ""],
               ["Address", post.post_url], ["Came from", post.source_ref]])


def _map_pin(ctx: CaseContext, o: DocOut, p: dict[str, Any]) -> None:
    with ctx.session() as s:
        pin = s.get(MapPin, p["ref_id"])
    if pin is None:
        return
    if pin.evidence_id:
        try:
            o.picture(f"-p{p['id']}.png", lm.photo(ctx, p["ref_id"], 1200), p["title"])
        except lm.LandmarkError as exc:
            o.text(f"The picture could not be opened: {exc}")
    _facts(o, [["Coordinates", _place(pin.lat, pin.lon)], ["Found by", pin.how], ["Note on the map", pin.note]])


def _audio(ctx: CaseContext, o: DocOut, p: dict[str, Any]) -> None:
    with ctx.session() as s:
        row = s.get(AudioResult, p["ref_id"])
    if row is None:
        return
    r = lab.result_dict(row)
    text, tables = audio_export.result_blocks(r["kind"], r["result"])
    o.text(text)
    o.text(r["result"].get("confidence") or "", "Confidence")
    if r["kind"] in ("enf", "enf_compare"):
        o.h.append(audio_export._enf_svg(r["kind"], r["result"]))
    for t in tables:
        o.table(t)
    _facts(o, [["Recording", p["detail"]], ["SHA-256", r["evidence_sha256"]], ["Channel", r["channel"]],
               ["Edits before measuring", lab.describe_recipe(r["recipe"])], ["Measured", _ms(r["created_at"])],
               ["Method", r["result"].get("method")], ["Keep in mind", " ".join(r["result"].get("caveats") or [])]])


def _horizon(ctx: CaseContext, o: DocOut, p: dict[str, Any]) -> None:
    v = terrain_lab.viewpoint_dict(terrain_lab.get_viewpoint(ctx, p["ref_id"]))
    h = v["horizon"]
    if h:
        o.text(v["description"])
        o.h.append(terrain_export.chart_svg([v]))
        for w in h["warnings"]:
            o.text(w)
    else:
        o.text("The horizon has not been computed for this place.")
    _facts(o, [["Coordinates", _place(v["lat"], v["lon"])], ["Eyes above the ground", f"{v['observer_m']:g} m"],
               ["Range", f"{v['range_km']:g} km"], ["Computed", _ms(v["computed_at"])],
               *([["Method", tr.METHOD], ["Elevation data", tr.ATTRIBUTION]] if h else [])])


def _sun(ctx: CaseContext, o: DocOut, p: dict[str, Any]) -> None:
    with ctx.session() as s:
        c = s.get(SunCheck, p["ref_id"])
    if c is None:
        return
    i, r = json.loads(c.inputs_json), json.loads(c.result_json)
    sh = r.get("shadow") or {}
    last = i.get("date_to")
    day = i.get("date", "") + (f" to {last}" if last and last != i.get("date") else "")
    measured = "" if sh.get("height") is None else f"{sh['height']:g}° ({sh['low']:g}° to {sh['high']:g}°)"
    looked = "" if sh.get("sun_direction") is None else f"{sh['sun_direction']:g}° ± {sh['direction_error']:g}°"
    facts: list[list[Any]] = [
        ["Question", p["detail"]], ["Place", _place(i.get("lat"), i.get("lon")) if c.kind != "places" else ""],
        ["Date", day], ["Time", f"{i.get('time', '')[:5]}" if c.kind != "times" else ""], ["Timezone", i.get("tz")],
        ["Photo", (i.get("photo") or {}).get("name")], ["Photo SHA-256", (i.get("photo") or {}).get("sha256")],
        ["Height of the sun from the shadow", measured], ["Direction to the sun", looked]]
    if c.kind == "day":
        facts += [["Direction to the sun", f"{r['azimuth']:.1f}°"], ["Height of the sun", f"{r['elevation']:.1f}°"],
                  ["Shadow points to", "" if r["shadow_direction"] is None else f"{r['shadow_direction']:.1f}°"],
                  ["Shadow length", "" if r["shadow_ratio"] is None else f"{r['shadow_ratio']:.2f} × the height"],
                  ["Sunrise", ", ".join(x[11:16] for x in r["rise"])],
                  ["Sunset", ", ".join(x[11:16] for x in r["set"])]]
    elif c.kind == "places":
        facts += [["Places that fit", "None" if r["empty"] else f"A band about {r['width_km']:,} km wide, around "
                   f"{_place(r['overhead']['lat'], r['overhead']['lon'])}"]]
        if r.get("here"):
            facts.append(["The place you gave", "fits" if r["here"]["fits"] else
                          f"does not fit, {r['here']['off_deg']:g}° outside the range"])
    elif r["kind"] == "day":
        found = [f"{t['from'][11:16]} to {t['to'][11:16]}, best {t['best'][11:16]}" for t in r["times"]]
        facts.append(["Times that fit", "; ".join(found) or "None on this day"])
    else:
        fit = [d["date"] for d in r["days"] if d["spans"]]
        facts.append(["Days that fit", f"{len(fit)} of {len(r['days'])}"])
        if fit:
            facts.append(["First and last day that fits", f"{fit[0]}, {fit[-1]}"])
    _facts(o, [*facts, ["Calculated", _ms(c.created_at)], ["Method", r.get("method")]])
    for w in r.get("warnings") or []:
        o.text(w)


BLOCKS = {"evidence": _evidence, "post": _post, "place": _map_pin, "audio": _audio, "horizon": _horizon, "sun": _sun}


# ---------------------------------------------------------------- the whole

def _exported(o: DocOut, ctx: CaseContext, x: dict[str, Any]) -> None:
    path = ctx.exports / x["name"]
    try:
        raw = path.read_bytes()
        small = _for_pdf(raw)
    except (OSError, ValueError, Image.DecompressionBombError) as exc:
        raise JobError(f"The picture {x['name']} could not be opened") from exc
    o.head(3, x["what"])
    o.link_picture(x["name"], raw, x["what"], wide=True, shown=small)
    o.text(f"{x['name']}, made {utc(x['made_at'])}")


def _for_pdf(raw: bytes) -> bytes | None:
    """A smaller copy for the PDF when the picture is far bigger than paper can show."""
    with Image.open(io.BytesIO(raw)) as im:
        im.load()
        if max(im.size) <= MAX_PDF_SIDE and len(raw) < 6_000_000:
            return None
        im.thumbnail((MAX_PDF_SIDE, MAX_PDF_SIDE))
        buf = io.BytesIO()
        im.convert("RGB").save(buf, "JPEG", quality=88)
        return buf.getvalue()


def _source(name: str | None, weak: bool) -> str:
    name = name or ""
    return f"{name}, weak".lstrip(", ") if weak and "weak" not in name else name


def _items(ctx: CaseContext, o: DocOut) -> int:
    with ctx.session() as s:
        rows = s.exec(select(Evidence).order_by(col(Evidence.id))).all()
        md = {m.evidence_id: m for m in s.exec(select(Metadata)).all()}
    o.head(2, "Everything in the project")
    if not rows:
        o.text("There are no files in this project.")
        return 0
    kinds = Counter(KINDS.get(e.kind, e.kind) for e in rows)
    o.text(f"{len(rows)} {'item' if len(rows) == 1 else 'items'}: "
           + ", ".join(f"{n} {k}" for k, n in kinds.most_common())
           + ". The SHA-256 was taken when the file was added. The original is only ever read.")
    o.table((["#", "Name", "Kind", "Bytes", "Added (UTC)", "Time in the file (UTC)", "SHA-256"], [
        [e.id, e.original_name, KINDS.get(e.kind, e.kind), e.size, _ms(e.imported_at)[:-4],
         _ms(m.capture_time_utc)[:-4] + (" (weak)" if m.capture_time_weak else "")
         if (m := md.get(e.id or 0)) and m.capture_time_utc else "", e.sha256] for e in rows]), whole=(0, 2, 3, 4, 5))
    return len(rows)


def _timeline(ctx: CaseContext, o: DocOut) -> None:
    items = [i for i in timeline.select_items(timeline.build_items(ctx)) if i["placed_utc"]]
    o.head(2, "Timeline")
    if not items:
        o.text("Nothing in this project has a time.")
        return
    name = o.file("-timeline.csv", timeline.to_csv(items).encode("utf-8-sig"))
    if len(items) > MAX_ROWS:
        o.text(f"The first {MAX_ROWS} of {len(items)} moments. All of them are in {name}.")
    o.table((["Time (UTC)", "What", "Where the time comes from"], [
        [_ms(i["placed_utc"])[:-4], i["title"] or i["text"],
         _source(i["time_source"], i["weak"])]
        for i in items[:MAX_ROWS]]))


def _log(ctx: CaseContext, o: DocOut) -> None:
    check = ctx.audit.verify()
    with ctx.session() as s:
        rows = s.exec(select(AuditLog).order_by(col(AuditLog.id))).all()
    o.head(2, "Log")
    _facts(o, [["Check of the log", f"Complete and unchanged, {check['count']} entries" if check["ok"] else
                f"Broken at entry {check['first_break_id']}: {check['breaks'][0]['message']}"],
               ["Checked", _ms(check["verified_at"])], ["Last entry hash", check["last_hash"]]])
    o.text("Every entry carries the hash of the one before it, so a changed or missing entry shows. "
           "Making this report adds new entries after the last one listed here.")
    name = o.file("-log.csv", _csv(["id", "ts_utc", "actor", "action", "target_type", "target_id", "details",
                                    "prev_hash", "entry_hash"],
                                   [[r.id, r.ts_utc, r.actor, r.action, r.target_type, r.target_id, r.details_json,
                                     r.prev_hash, r.entry_hash] for r in rows]))
    last = rows[-MAX_ROWS:]
    o.text((f"The last {MAX_ROWS} of {len(rows)} entries. " if len(rows) > MAX_ROWS else "")
           + f"All entries with their details are in {name}.")
    o.table((["#", "Time (UTC)", "By", "Action", "On"], [
        [r.id, _ms(r.ts_utc)[:-4], r.actor, r.action, f"{r.target_type} {r.target_id}".strip()] for r in last]))


def _pinned(ctx: CaseContext, o: DocOut, job: JobContext) -> int:
    data = pins.overview(ctx)
    groups = [(x["name"], x["text"], [p for p in data["pins"] if p["section_id"] == x["id"]]) for x in data["sections"]]
    loose = [p for p in data["pins"] if p["section_id"] is None]
    if loose:
        groups.append(("Other pinned items" if groups else "Pinned items", "", loose))
    done, total = 0, max(1, len(data["pins"]))
    for name, text, mine in groups:
        o.head(2, name)
        o.text(text)
        for p in mine:
            job.check_cancelled()
            job.update(0.1 + 0.5 * done / total, f"Adding {p['title']}")
            done += 1
            with o.together():
                o.head(3, p["title"])
                o.text(p["note"], "Your note")
                if p["gone"]:
                    o.text("This item is no longer in the project.")
                else:
                    BLOCKS[p["kind"]](ctx, o, p)
    return len(data["pins"])


def write(ctx: CaseContext, job: JobContext, want: dict[str, Any], board: bytes | None) -> dict[str, Any]:
    have = {x["name"]: x for x in pictures(ctx)}
    if missing := [n for n in want["pictures"] if n not in have]:
        raise JobError(f"This picture is no longer in the exports folder: {missing[0]}")
    info = ctx.info()
    title = want["title"].strip() or info.name
    slug = re.sub(r"[^A-Za-z0-9]+", "-", title).strip("-")[:40] or "report"
    base = f"report-{datetime.now(UTC).strftime('%Y%m%d-%H%M%S-%f')[:-3]}-{slug}"
    parts = [k for k in ("pinned", "items", "timeline", "log") if want[k]]
    o = DocOut(ctx, base, "report.export", "/api/report/exports/",
               {"title": title, "parts": parts, "pictures": want["pictures"], "board": board is not None})
    job.update(0.05, "Collecting what you pinned", force=True)
    o.head(1, title)
    who = ctx.examiner()
    _facts(o, [["Project", info.name], ["Made by", "" if who == "you" else who],
               ["Written", f"{utc(utcnow_iso())} with {config.APP_NAME} {config.APP_VERSION}"],
               ["Project started", _ms(info.created_at)], ["Project timezone", info.timezone_default]])
    o.text("Times in this report are in UTC unless another timezone is named.")
    if want["scope"].strip() or info.description:
        o.head(2, "What this is about")
        o.text(want["scope"].strip() or info.description)
    n = _pinned(ctx, o, job) if want["pinned"] else 0
    if board or want["pictures"]:
        o.head(2, "Pictures")
        if board:
            o.head(3, "Board")
            o.picture("-board.png", board, "Board", wide=True, shown=_for_pdf(board))
        for name in want["pictures"]:
            job.check_cancelled()
            _exported(o, ctx, have[name])
    job.update(0.65, "Adding the lists", force=True)
    if want["items"]:
        _items(ctx, o)
    job.check_cancelled()
    if want["timeline"]:
        _timeline(ctx, o)
    o.head(2, "How it was done")
    o.text("Files are copied into the project and hashed when they are added. Later work uses copies, and the "
           "originals are never written to. Results that are estimates are indicators to weigh, not proof. Their "
           "method and confidence stand next to them.")
    _facts(o, [[config.APP_NAME, config.APP_VERSION],
               ["ExifTool", prereqs.test_tool("exiftool")["version"]],
               ["FFmpeg", prereqs.test_tool("ffmpeg")["version"]],
               *[[k, v] for k, v in audio_dsp.tool_versions().items() if k != "trace_dsp"]])
    job.check_cancelled()
    if want["log"]:
        job.update(0.75, "Checking the log", force=True)
        _log(ctx, o)
    job.update(0.8, "Making the PDF", force=True)
    try:
        files = o.finish(title, job.check_cancelled)
    except PdfError as exc:
        raise JobError(str(exc)) from exc
    return {"files": files, "pins": n}


