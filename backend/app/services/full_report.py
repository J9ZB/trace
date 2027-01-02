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
from app.services.lookup import hub
from app.services.pdf import PdfError
from app.services.viewer import ViewerError

PICTURE = re.compile(r"(board|timeline|landmark|terrain|audio|compare)-[\w-]+\.(png|jpg)")
WHAT = {"board": "Board", "timeline": "Timeline", "landmark": "Map", "terrain": "Skyline", "audio": "Spectrogram",
        "compare": "Comparison"}
MAX_ROWS = 2000  # of the timeline and the log in the document itself; the CSV files always hold everything
MAX_PDF_SIDE = 3000
KINDS = {"image": "picture", "audio": "audio file", "webcapture": "saved web page",
         "model3d": "3D model", "other": "other file"}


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
        o.table((["", ""], [[o.t(k), v] for k, v in rows]))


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
            o.text(o.t("The picture could not be opened: {0}", o.t.known(str(exc))))
    elif (thumb := analysis.thumb_path(ctx, ev)).is_file():
        with Image.open(thumb) as im:
            buf = io.BytesIO()
            im.convert("RGB").save(buf, "JPEG", quality=88)
        o.picture(f"-p{p['id']}.jpg", buf.getvalue(), p["title"])
    _facts(o, [["Item", f"#{ev.id}, {o.t(KINDS.get(ev.kind, ev.kind))}"],
               ["Frame", None if p["frame"] is None else p["frame"] + 1],
               ["SHA-256", ev.sha256], ["Came from", _origin(o, ev.source_ref)],
               ["Added", _ms(ev.imported_at)],
               ["Time in the file", o.t.time(_ms(md.capture_time_utc))
                + f" ({_source(o, md.capture_time_source, md.capture_time_weak)})"
                if md and md.capture_time_utc else ""],
               ["Location in the file", _place(md.gps_lat, md.gps_lon) if md else ""],
               ["Device", " ".join(x for x in (md.make, md.model) if x) if md else ""],
               ["Your note on the item", ev.notes]])


def _post(ctx: CaseContext, o: DocOut, p: dict[str, Any]) -> None:
    with ctx.session() as s:
        post = s.get(Post, p["ref_id"])
    if post is None:
        return
    posted = o.t.time(_ms(post.posted_at_utc))
    if posted and post.posted_time_source:
        posted += f" ({o.t.known(post.posted_time_source)})"
    o.text(post.text)
    _facts(o, [["Account", p["detail"]], ["Platform", post.platform],
               ["Posted", posted],
               ["Address", post.post_url], ["Came from", o.t.known(post.source_ref)]])


def _map_pin(ctx: CaseContext, o: DocOut, p: dict[str, Any]) -> None:
    with ctx.session() as s:
        pin = s.get(MapPin, p["ref_id"])
    if pin is None:
        return
    if pin.evidence_id:
        try:
            o.picture(f"-p{p['id']}.png", lm.photo(ctx, p["ref_id"], 1200), p["title"])
        except lm.LandmarkError as exc:
            o.text(o.t("The picture could not be opened: {0}", o.t.known(str(exc))))
    _facts(o, [["Coordinates", _place(pin.lat, pin.lon)], ["Found by", o.t.way(pin.how)],
               ["Note on the map", pin.note]])


def _audio(ctx: CaseContext, o: DocOut, p: dict[str, Any]) -> None:
    with ctx.session() as s:
        row = s.get(AudioResult, p["ref_id"])
    if row is None:
        return
    r = lab.result_dict(row)
    text, tables = audio_export.say_blocks(o.t, audio_export.result_blocks(r["kind"], r["result"]))
    o.text(text)
    o.text(o.t.known(r["result"].get("confidence") or ""), "Confidence")
    if r["kind"] in ("enf", "enf_compare"):
        o.h.append(audio_export._enf_svg(r["kind"], r["result"], o.t))
    for t in tables:
        o.table(t)
    _facts(o, [["Recording", p["detail"]], ["SHA-256", r["evidence_sha256"]], ["Channel", o.t(r["channel"])],
               ["Edits before measuring", lab.describe_recipe(r["recipe"], o.t.known)],
               ["Measured", _ms(r["created_at"])], ["Method", o.t.known(r["result"].get("method"))],
               ["Keep in mind", " ".join(o.t.known(c) for c in r["result"].get("caveats") or [])]])


def _horizon(ctx: CaseContext, o: DocOut, p: dict[str, Any]) -> None:
    v = terrain_lab.viewpoint_dict(terrain_lab.get_viewpoint(ctx, p["ref_id"]))
    h = v["horizon"]
    if h:
        o.text(o.t.known(v["description"]))
        o.h.append(terrain_export.chart_svg([v]))
        for w in h["warnings"]:
            o.text(o.t.known(w))
    else:
        o.text(o.t("The horizon has not been computed for this place."))
    _facts(o, [["Coordinates", _place(v["lat"], v["lon"])], ["Eyes above the ground", f"{v['observer_m']:g} m"],
               ["Range", f"{v['range_km']:g} km"], ["Computed", _ms(v["computed_at"])],
               *([["Method", o.t.known(tr.METHOD)], ["Elevation data", tr.ATTRIBUTION]] if h else [])])


def _sun(ctx: CaseContext, o: DocOut, p: dict[str, Any]) -> None:
    with ctx.session() as s:
        c = s.get(SunCheck, p["ref_id"])
    if c is None:
        return
    i, r = json.loads(c.inputs_json), json.loads(c.result_json)
    sh = r.get("shadow") or {}
    last = i.get("date_to")
    day = i.get("date", "") + (f" – {last}" if last and last != i.get("date") else "")
    measured = "" if sh.get("height") is None else f"{sh['height']:g}° ({sh['low']:g}° – {sh['high']:g}°)"
    looked = "" if sh.get("sun_direction") is None else f"{sh['sun_direction']:g}° ± {sh['direction_error']:g}°"
    facts: list[list[Any]] = [
        ["Question", o.t.known(p["detail"])],
        ["Place", _place(i.get("lat"), i.get("lon")) if c.kind != "places" else ""],
        ["Date", day], ["Time", f"{i.get('time', '')[:5]}" if c.kind != "times" else ""], ["Timezone", i.get("tz")],
        ["Photo", (i.get("photo") or {}).get("name")], ["Photo SHA-256", (i.get("photo") or {}).get("sha256")],
        ["Height of the sun from the shadow", measured], ["Direction to the sun", looked]]
    if c.kind == "day":
        facts += [["Direction to the sun", f"{r['azimuth']:.1f}°"], ["Height of the sun", f"{r['elevation']:.1f}°"],
                  ["Shadow points to", "" if r["shadow_direction"] is None else f"{r['shadow_direction']:.1f}°"],
                  ["Shadow length", "" if r["shadow_ratio"] is None
                   else o.t("{0} × the height", f"{r['shadow_ratio']:.2f}")],
                  ["Sunrise", ", ".join(x[11:16] for x in r["rise"])],
                  ["Sunset", ", ".join(x[11:16] for x in r["set"])]]
    elif c.kind == "places":
        facts += [["Places that fit", o.t("None") if r["empty"] else o.t(
            "A band about {0} km wide, around {1}", f"{r['width_km']:,}",
            _place(r["overhead"]["lat"], r["overhead"]["lon"]))]]
        if r.get("here"):
            facts.append(["The place you gave", o.t("fits") if r["here"]["fits"] else
                          o.t("does not fit, {0}° outside the range", f"{r['here']['off_deg']:g}")])
    elif r["kind"] == "day":
        found = [o.t("{0} to {1}, best {2}", t["from"][11:16], t["to"][11:16], t["best"][11:16]) for t in r["times"]]
        facts.append(["Times that fit", "; ".join(found) or o.t("None on this day")])
    else:
        fit = [d["date"] for d in r["days"] if d["spans"]]
        facts.append(["Days that fit", o.t("{0} of {1}", len(fit), len(r["days"]))])
        if fit:
            facts.append(["First and last day that fits", f"{fit[0]}, {fit[-1]}"])
    _facts(o, [*facts, ["Calculated", _ms(c.created_at)], ["Method", o.t.known(r.get("method"))]])
    for w in r.get("warnings") or []:
        o.text(o.t.known(w))


def _lookup(ctx: CaseContext, o: DocOut, p: dict[str, Any]) -> None:
    row = hub.get(ctx, p["ref_id"])
    _facts(o, [["What it is", o.t(p["detail"])], ["Asked", _ms(row["created_at"])]])
    for name, lines in hub.told(row, o.t):
        o.text("\n".join(lines), name)


BLOCKS = {"evidence": _evidence, "post": _post, "place": _map_pin, "audio": _audio, "horizon": _horizon, "sun": _sun,
          "lookup": _lookup}


# ---------------------------------------------------------------- the whole

def _exported(o: DocOut, ctx: CaseContext, x: dict[str, Any]) -> None:
    path = ctx.exports / x["name"]
    try:
        raw = path.read_bytes()
        small = _for_pdf(raw)
    except (OSError, ValueError, Image.DecompressionBombError) as exc:
        raise JobError(f"The picture {x['name']} could not be opened") from exc
    what = o.t(x["what"])
    o.head(3, what)
    o.link_picture(x["name"], raw, what, wide=True, shown=small)
    o.text(o.t("{0}, made {1}", x["name"], utc(x["made_at"])))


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


def _title(o: DocOut, p: dict[str, Any]) -> str:
    """Names made by Trace are in the language of the report; names of the user stay as they are."""
    return str(o.t.known(p["title"])) if p["kind"] in ("audio", "horizon") or p["frame"] is not None else p["title"]


def _origin(o: DocOut, ref: str) -> str:
    return o.t("file from this PC") if ref in ("path", "upload") else str(o.t.known(ref))


def _source(o: DocOut, name: str | None, weak: bool) -> str:
    said = str(o.t.known(name or ""))
    return f"{said}, {o.t('weak')}".lstrip(", ") if weak and "weak" not in (name or "") else said


def _items(ctx: CaseContext, o: DocOut) -> int:
    with ctx.session() as s:
        rows = s.exec(select(Evidence).order_by(col(Evidence.id))).all()
        md = {m.evidence_id: m for m in s.exec(select(Metadata)).all()}
    o.head(2, o.t("All files"))
    if not rows:
        o.text(o.t("There are no files in this project."))
        return 0
    kinds = Counter(KINDS.get(e.kind, e.kind) for e in rows)
    o.text(o.t.count(len(rows), "item") + ": " + o.t(", ").join(o.t.count(n, k) for k, n in kinds.most_common()) + ". "
           + o.t("The SHA-256 was taken when the file was added. The original is only ever read."))
    o.table((["#", "Name", "Kind", "Bytes", "Added (UTC)", "Time in the file (UTC)", "SHA-256"], [
        [e.id, e.original_name, o.t(KINDS.get(e.kind, e.kind)), e.size, _ms(e.imported_at)[:-4],
         _ms(m.capture_time_utc)[:-4] + (f" ({o.t('weak')})" if m.capture_time_weak else "")
         if (m := md.get(e.id or 0)) and m.capture_time_utc else "", e.sha256] for e in rows]), whole=(0, 2, 3, 4, 5))
    return len(rows)


def _timeline(ctx: CaseContext, o: DocOut) -> None:
    items = [i for i in timeline.select_items(timeline.build_items(ctx)) if i["placed_utc"]]
    o.head(2, o.t("Timeline"))
    if not items:
        o.text(o.t("Nothing in this project has a time."))
        return
    name = o.file("-timeline.csv", timeline.to_csv(items).encode("utf-8-sig"))
    if len(items) > MAX_ROWS:
        o.text(o.t("The first {0} of {1} moments. All of them are in {2}.", MAX_ROWS, len(items), name))
    o.table((["Time (UTC)", "What", "Where the time comes from"], [
        [_ms(i["placed_utc"])[:-4], i["title"] or i["text"],
         _source(o, i["time_source"], i["weak"])]
        for i in items[:MAX_ROWS]]))


def _log(ctx: CaseContext, o: DocOut) -> None:
    check = ctx.audit.verify()
    with ctx.session() as s:
        rows = s.exec(select(AuditLog).order_by(col(AuditLog.id))).all()
    o.head(2, o.t("Log"))
    _facts(o, [["Check of the log", o.t("Complete and unchanged, {0} entries", check["count"]) if check["ok"]
                else o.t("Broken at entry {0}: {1}", check["first_break_id"],
                         o.t.known(check["breaks"][0]["message"]))],
               ["Checked", _ms(check["verified_at"])], ["Last entry hash", check["last_hash"]]])
    o.text(o.t("Every entry carries the hash of the one before it, so a changed or missing entry shows. "
               "Making this report adds new entries after the last one listed here."))
    name = o.file("-log.csv", _csv(["id", "ts_utc", "actor", "action", "target_type", "target_id", "details",
                                    "prev_hash", "entry_hash"],
                                   [[r.id, r.ts_utc, r.actor, r.action, r.target_type, r.target_id, r.details_json,
                                     r.prev_hash, r.entry_hash] for r in rows]))
    last = rows[-MAX_ROWS:]
    o.text((o.t("The last {0} of {1} entries.", MAX_ROWS, len(rows)) + " " if len(rows) > MAX_ROWS else "")
           + o.t("All entries with their details are in {0}.", name))
    o.table((["#", "Time (UTC)", "By", "Action", "On"], [
        [r.id, _ms(r.ts_utc)[:-4], r.actor, r.action, f"{r.target_type} {r.target_id}".strip()] for r in last]))


def _pinned(ctx: CaseContext, o: DocOut, job: JobContext) -> int:
    data = pins.overview(ctx)
    groups = [(x["name"], x["text"], [p for p in data["pins"] if p["section_id"] == x["id"]]) for x in data["sections"]]
    loose = [p for p in data["pins"] if p["section_id"] is None]
    if loose:
        groups.append((o.t("Other pinned items" if groups else "Pinned items"), "", loose))
    done, total = 0, max(1, len(data["pins"]))
    for name, text, mine in groups:
        o.head(2, name)
        o.text(text)
        for p in mine:
            job.check_cancelled()
            job.update(0.1 + 0.5 * done / total, f"Adding {p['title']}")
            done += 1
            with o.together():
                o.head(3, _title(o, p))
                o.text(p["note"], "Your note")
                if p["gone"]:
                    o.text(o.t("This item is no longer in the project."))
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
               ["Written", o.t("{0} with {1}", utc(utcnow_iso()), f"{config.APP_NAME} {config.APP_VERSION}")],
               ["Project started", _ms(info.created_at)], ["Project timezone", info.timezone_default]])
    o.text(o.t("Times in this report are in UTC unless another timezone is named."))
    if want["scope"].strip() or info.description:
        o.head(2, o.t("What this is about"))
        o.text(want["scope"].strip() or info.description)
    n = _pinned(ctx, o, job) if want["pinned"] else 0
    if board or want["pictures"]:
        o.head(2, o.t("Pictures"))
        if board:
            o.head(3, o.t("Board"))
            o.picture("-board.png", board, o.t("Board"), wide=True, shown=_for_pdf(board))
        for name in want["pictures"]:
            job.check_cancelled()
            _exported(o, ctx, have[name])
    job.update(0.65, "Adding the lists", force=True)
    if want["items"]:
        _items(ctx, o)
    job.check_cancelled()
    if want["timeline"]:
        _timeline(ctx, o)
    o.head(2, o.t("How it was done"))
    o.text(o.t("Files are copied into the project and hashed when they are added. Later work uses copies, and the "
               "originals are never written to. Results that are estimates are indicators to weigh, not proof. Their "
               "method and confidence stand next to them."))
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


