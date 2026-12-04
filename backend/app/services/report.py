"""report.csv (one row per evidence item, stable columns) and summary.md, regenerated on each
analysis run into the case's exports/ folder."""

from __future__ import annotations

import csv
import io
from collections import Counter
from typing import Any

from sqlmodel import col, select

from app.core import config
from app.core.case import CaseContext
from app.core.hashing import hash_file
from app.models import Evidence, Metadata, utcnow_iso
from app.services import dupes, prereqs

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


def to_csv(data: list[dict[str, Any]], columns: list[str]) -> str:
    buf = io.StringIO()
    w = csv.DictWriter(buf, fieldnames=columns, extrasaction="ignore", lineterminator="\r\n")
    w.writeheader()
    for r in data:
        w.writerow({k: ("" if r.get(k) is None else r.get(k)) for k in columns})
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

    L = [f"# Analysis summary — {case.name}", "",
         f"- Generated: {utcnow_iso()} (UTC)",
         f"- Examiner: {case.examiner_name or '—'}",
         f"- Case timezone: {case.timezone_default}",
         f"- Evidence items: {len(data)} ({', '.join(f'{n} {k}' for k, n in kinds.most_common()) or 'none'})",
         f"- Analysed: {len(analysed)} of {len(data)}",
         f"- Tools: ExifTool {tool_versions['exiftool']}, ffprobe {tool_versions['ffprobe']}",
         f"- report.csv SHA-256: `{csv_sha}`", "",
         "## Capture times", ""]
    strong = sorted(r["capture_time_utc"] for r in analysed
                    if r.get("capture_time_utc") and not r.get("capture_time_weak"))
    if times:
        L += [f"- Range from metadata times: {strong[0]} → {strong[-1]} (UTC)" if strong
              else "- Range from metadata times: none (only weak file-modified times)",
              f"- Items with a capture time: {len(times)}"]
        L += [f"- Weak (file modified time only): {len(weak)}"]
        L += ["", "| Time source | Items |", "|---|---|"] + [f"| {k} | {n} |" for k, n in sources.most_common()]
    else:
        L.append("No capture times found.")
    L += ["", "## Location", "", f"- GPS-tagged items: {len(gps)}"]
    if gps:
        L += ["", "| # | File | Latitude | Longitude | Source |", "|---|---|---|---|---|"]
        L += [f"| {r['evidence_id']} | {r['original_name']} | {r['gps_lat']:.6f} | {r['gps_lon']:.6f} | "
              f"{r.get('gps_source') or ''} |" for r in gps[:200]]
    L += ["", "## Video", "", f"- Videos: {kinds.get('video', 0)}, total duration {_fmt_duration(vid_dur)}"]
    L += ["", "## Duplicates", "",
          f"Perceptual-hash threshold: {dup['threshold']} bits (Hamming). Video: ≥ 60 % of sampled frames matching.",
          ""]
    if dup["clusters"]:
        names = {r["evidence_id"]: r["original_name"] for r in data}
        for i, c in enumerate(dup["clusters"], 1):
            mem = ", ".join(f"#{m['evidence_id']} {names.get(m['evidence_id'], '')} (d={m['distance']})"
                            for m in c["members"])
            L.append(f"{i}. **{c['method']}** — {mem}")
    else:
        L.append("No duplicate clusters.")
    L += ["", "## Indicators", "",
          "_Indicators are heuristics, not conclusions._", "",
          f"- JPEG/HEIC/WebP with no EXIF/XMP/IPTC at all (consistent with platform re-encoding or deliberate "
          f"removal): {len(stripped)}",
          f"- EXIF thumbnail differs from the main image (method: pHash distance > 12 bits or aspect "
          f"ratio change): {len(mism)}"]
    for r in mism:
        L.append(f"  - #{r['evidence_id']} {r['original_name']} (distance {r.get('thumb_distance')})")
    return "\n".join(L) + "\n"
