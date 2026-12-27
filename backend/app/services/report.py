"""report.csv (one row per evidence item, stable columns) and summary.md, regenerated on each
analysis run into the case's exports/ folder."""

from __future__ import annotations

import csv
import io
from collections import Counter
from typing import Any

from sqlmodel import col, select

from app.core import config
from app.core.arabic import Words
from app.core.case import CaseContext
from app.core.hashing import hash_file
from app.models import Evidence, Metadata, utcnow_iso
from app.services import dupes, prereqs
from app.services.audio_export import right_to_left

# Never reorder or rename — append new columns at the end only (tests pin this list).
REPORT_COLUMNS = [
    "evidence_id", "original_name", "kind", "mime", "size", "sha256", "md5", "imported_at", "source",
    "capture_time_utc", "capture_time_source", "capture_time_weak", "tz_offset",
    "gps_lat", "gps_lon", "gps_alt", "gps_source", "make", "model", "software",
    "width", "height", "duration", "fps", "codec", "bitrate", "audio_codec", "audio_channels", "sample_rate",
    "rotation", "encoder", "keyframes",
    "has_exif", "metadata_stripped", "jpeg_quality", "thumb_mismatch", "thumb_distance",
    "duplicate_groups", "analysed_at", "analysis_errors",
]


def rows(ctx: CaseContext) -> list[dict[str, Any]]:
    groups = dupes.group_index(ctx)
    out = []
    with ctx.session() as s:
        stmt = (select(Evidence, Metadata)
                .outerjoin(Metadata, col(Metadata.evidence_id) == col(Evidence.id)).order_by(col(Evidence.id)))
        for ev, m in s.exec(stmt):
            r: dict[str, Any] = {"evidence_id": ev.id, **{k: getattr(ev, k) for k in
                                                          ("original_name", "kind", "mime", "size", "sha256", "md5",
                                                           "imported_at", "source")}}
            for k in REPORT_COLUMNS:
                if k not in r and m is not None and hasattr(m, k):
                    r[k] = getattr(m, k)
            r["duplicate_groups"] = ";".join(groups.get(ev.id or 0, []))
            r["analysis_errors"] = (m.errors_json if m and m.errors_json != "[]" else "")
            out.append(r)
    return out


def safe_cell(v: Any) -> Any:
    """Excel runs a text that begins like a formula, and names of files and posts come from strangers."""
    return f"'{v}" if isinstance(v, str) and v[:1] in ("=", "+", "-", "@", "\t", "\r") else v


def to_csv(data: list[dict[str, Any]], columns: list[str]) -> str:
    buf = io.StringIO()
    w = csv.DictWriter(buf, fieldnames=columns, extrasaction="ignore", lineterminator="\r\n")
    w.writeheader()
    for r in data:
        w.writerow({k: ("" if r.get(k) is None else safe_cell(r.get(k))) for k in columns})
    return "﻿" + buf.getvalue()  # BOM so Excel opens UTF-8 correctly


def _fmt_duration(sec: float) -> str:
    s = int(round(sec))
    return f"{s // 3600:02d}:{s % 3600 // 60:02d}:{s % 60:02d}"


def write_reports(ctx: CaseContext) -> list[dict[str, Any]]:
    data = rows(ctx)
    csv_path = ctx.exports / "report.csv"
    csv_path.write_text(to_csv(data, REPORT_COLUMNS), encoding="utf-8", newline="")
    csv_sha = hash_file(csv_path)[0]

    md_path = ctx.exports / "summary.md"
    md_path.write_text(summary_markdown(ctx, data, csv_sha), encoding="utf-8")
    md_sha = hash_file(md_path)[0]
    return [{"name": "report.csv", "sha256": csv_sha}, {"name": "summary.md", "sha256": md_sha}]


def summary_markdown(ctx: CaseContext, data: list[dict[str, Any]], csv_sha: str) -> str:
    case = ctx.info()
    kinds = Counter(r["kind"] for r in data)
    analysed = [r for r in data if r.get("analysed_at")]
    times = sorted(r["capture_time_utc"] for r in analysed if r.get("capture_time_utc"))
    gps = [r for r in analysed if r.get("gps_lat") is not None]
    weak = [r for r in analysed if r.get("capture_time_weak")]
    stripped = [r for r in analysed if r.get("metadata_stripped")]
    mism = [r for r in analysed if r.get("thumb_mismatch")]
    vid_dur = sum(float(r["duration"] or 0) for r in analysed if r["kind"] == "video")
    dup = dupes.compute(ctx, config.load_settings().phash_threshold)
    sources = Counter(r.get("capture_time_source") for r in analysed if r.get("capture_time_source"))
    tool_versions = {t["name"]: t.get("version") or "missing" for t in
                     (prereqs.test_tool(n) for n in ("exiftool", "ffprobe"))}

    t = Words()

    def fact(name: str, value: Any) -> str:
        return f"- {t(name)}: {value}"

    n = len(data)
    kinds_said = ", ".join(f"{k} {t(name)}" for name, k in kinds.most_common()) or t("none")
    L = [f"# {t('Analysis summary')} — {case.name}", "",
         fact("Generated", f"{utcnow_iso()} (UTC)"),
         fact("Made by", t.known(ctx.examiner())),
         fact("Timezone", case.timezone_default),
         fact("Items", f"{n} ({kinds_said})"),
         fact("Analysed", t("{0} of {1}", len(analysed), n)),
         fact("Tools", f"ExifTool {tool_versions['exiftool']}, ffprobe {tool_versions['ffprobe']}"),
         f"- report.csv SHA-256: `{csv_sha}`", "",
         f"## {t('Capture times')}", ""]
    strong = sorted(r["capture_time_utc"] for r in analysed
                    if r.get("capture_time_utc") and not r.get("capture_time_weak"))
    if times:
        L += [fact("Range from metadata times", f"{strong[0]} – {strong[-1]} (UTC)" if strong
                   else t("none (only weak file-modified times)")),
              fact("Items with a capture time", len(times)), fact("Weak (file modified time only)", len(weak))]
        L += ["", f"| {t('Time source')} | {t('Items')} |", "|---|---|"]
        L += [f"| {t.known(k)} | {c} |" for k, c in sources.most_common()]
    else:
        L.append(t("No capture times found."))
    L += ["", f"## {t('Location')}", "", fact("Items with GPS", len(gps))]
    if gps:
        L += ["", "| # | " + " | ".join(t(x) for x in ("File", "Latitude", "Longitude", "Source")) + " |",
              "|---|---|---|---|---|"]
        L += [f"| {r['evidence_id']} | {r['original_name']} | {r['gps_lat']:.6f} | {r['gps_lon']:.6f} | "
              f"{t.known(r.get('gps_source') or '')} |" for r in gps[:200]]
    L += ["", f"## {t('Video')}", "", "- " + t(
        "Videos: {0}, total duration {1}", kinds.get("video", 0), _fmt_duration(vid_dur))]
    L += ["", f"## {t('Duplicates')}", "",
          t("Perceptual-hash threshold: {0} bits (Hamming). Video: ≥ 60 % of sampled frames matching.",
            dup["threshold"]), ""]
    if dup["clusters"]:
        names = {r["evidence_id"]: r["original_name"] for r in data}
        for i, c in enumerate(dup["clusters"], 1):
            mem = ", ".join(f"#{m['evidence_id']} {names.get(m['evidence_id'], '')} (d={m['distance']})"
                            for m in c["members"])
            L.append(f"{i}. **{t.known(c['method'])}** — {mem}")
    else:
        L.append(t("No duplicates found."))
    L += ["", f"## {t('Indicators')}", "", f"_{t('Indicators are heuristics, not conclusions.')}_", "",
          fact("JPEG/HEIC/WebP with no EXIF/XMP/IPTC at all (consistent with platform re-encoding or "
               "deliberate removal)",
               len(stripped)),
          fact("EXIF thumbnail differs from the main image (method: pHash distance > 12 bits or aspect ratio change)",
               len(mism))]
    for r in mism:
        L.append(f"  - #{r['evidence_id']} {r['original_name']} ({t('distance {0}', r.get('thumb_distance'))})")
    return right_to_left("\n".join(L) + "\n", t)
