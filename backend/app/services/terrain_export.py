"""Files made from Terrain & horizon: horizon table and report. All go to ``<case>/exports`` with hash and log."""

from __future__ import annotations

import base64
import hashlib
import html
import io
from datetime import UTC, datetime
from typing import Any

import cv2
import numpy as np
from PIL import Image

from app.core import config
from app.core.case import CaseContext
from app.models import Evidence
from app.services import terrain as tr
from app.services import terrain_lab as lab
from app.services.audio_export import CSS, Table, _csv, _html_table, _md, _md_table
from app.services.pdf import html_to_pdf

COLORS = ("#1f5fbf", "#c2410c", "#15803d", "#7e22ce", "#a16207", "#be123c")


def _save(ctx: CaseContext, name: str, data: bytes, kind: str, details: dict[str, Any]) -> dict[str, Any]:
    ctx.exports.mkdir(parents=True, exist_ok=True)
    (ctx.exports / name).write_bytes(data)
    sha = hashlib.sha256(data).hexdigest()
    ctx.audit.log("terrain.export", "export", name, {"kind": kind, "sha256": sha, "size": len(data), **details})
    return {"name": name, "sha256": sha, "size": len(data), "url": f"/api/terrain/exports/{name}"}


def _name(what: str, ext: str) -> str:
    return f"terrain-{datetime.now(UTC).strftime('%Y%m%d-%H%M%S-%f')[:-3]}-{what}.{ext}"


def _ready(ctx: CaseContext, ids: list[int]) -> list[dict[str, Any]]:
    rows = [lab.viewpoint_dict(lab.get_viewpoint(ctx, i)) for i in ids]
    rows = [r for r in rows if r["horizon"]]
    if not rows:
        raise tr.TerrainError("Compute a horizon first")
    return rows


def horizon_csv(ctx: CaseContext, ids: list[int]) -> dict[str, Any]:
    rows = _ready(ctx, ids)
    table: list[list[Any]] = [["viewpoint", "name", "azimuth_deg", "horizon_angle_deg", "distance_m",
                               "terrain_height_m"]]
    for v in rows:
        h = v["horizon"]
        table += [[v["label"], v["name"], f"{i * h['step_deg']:.2f}", a, d, m] for i, (a, d, m) in
                  enumerate(zip(h["angle_deg"], h["distance_m"], h["height_m"], strict=True))]
    return _save(ctx, _name("horizon", "csv"), _csv(table), "csv", {
        "viewpoints": [v["label"] for v in rows], "tiles_sha256": {v["label"]: v["horizon"]["tiles_sha256"]
                                                                   for v in rows}})


def chart_svg(rows: list[dict[str, Any]], photo: list[list[float]] | None = None) -> str:
    """Horizon angle against direction, north to north."""
    vals = [a for v in rows for a in v["horizon"]["angle_deg"]] + [p[1] for p in photo or []]
    lo, hi = min(0.0, *vals), max(2.0, *vals) * 1.08
    out = ['<svg viewBox="0 0 720 230" width="100%" font-family="Segoe UI,Arial" font-size="10">']

    def xy(az: float, el: float) -> str:
        return f"{45 + 665 * az / 360:.1f} {200 - 185 * (el - lo) / (hi - lo):.1f}"

    step = next(s for s in (0.5, 1, 2, 5, 10, 20, 45) if (hi - lo) / s <= 7)
    k = int(np.ceil(lo / step))
    while k * step <= hi:
        y = xy(0, k * step).split()[1]
        out.append(f'<path d="M45 {y}H710" stroke="#ddd"/><text x="40" y="{float(y) + 3:.1f}" text-anchor="end" '
                   f'fill="#444">{k * step:g}°</text>')
        k += 1
    for i, c in enumerate((*tr.COMPASS, "N")):
        x = 45 + 665 * i / 8
        out.append(f'<path d="M{x:.1f} 15V200" stroke="#eee"/><text x="{x:.1f}" y="214" text-anchor="middle" '
                   f'fill="#444">{c}</text>')
    for n, v in enumerate(rows):
        a = v["horizon"]["angle_deg"]
        pts = "L".join(xy(i * 360 / len(a), e) for i, e in enumerate([*a, a[0]]))
        color = COLORS[n % len(COLORS)]
        out.append(f'<path d="M{pts}" fill="none" stroke="{color}" stroke-width="1.2"/>'
                   f'<text x="{50 + 60 * n}" y="10" fill="{color}" font-weight="600">{html.escape(v["label"])}</text>')
    if photo:
        out += [f'<circle cx="{p[0]}" cy="{p[1]}" r="1" fill="#111"/>'
                for p in (xy(az, el).split() for az, el in photo)]
        out.append('<text x="710" y="10" text-anchor="end" fill="#111">● skyline in the photo</text>')
    return "".join(out) + "</svg>"


def overlay_jpeg(img: np.ndarray, trace: list[float | None], line: list[list[float]]) -> bytes:
    """The photo with the drawn skyline (orange) and the best computed horizon (blue)."""
    s = min(1.0, 1400 / max(img.shape[:2]))
    pic = cv2.resize(img, None, fx=s, fy=s, interpolation=cv2.INTER_AREA) if s < 1 else img.copy()
    h, w = pic.shape[:2]
    t = max(2, round(w / 500))
    pts = np.array([[x * w, y * h] for x, y in line if -1 < y < 2]).round().astype(np.int32)
    if len(pts) > 1:
        cv2.polylines(pic, [pts], False, (60, 120, 255), t, cv2.LINE_AA)
    prev = None
    for i, y in enumerate(trace):
        p = None if y is None else (round((i + 0.5) / len(trace) * w), round(y * h))
        if p and prev:
            cv2.line(pic, prev, p, (255, 140, 0), t, cv2.LINE_AA)
        prev = p
    out = io.BytesIO()
    Image.fromarray(pic).save(out, "JPEG", quality=88)
    return out.getvalue()


def report(ctx: CaseContext, ids: list[int], ev: Evidence | None, frame: int | None) -> list[dict[str, Any]]:
    """Markdown and PDF with the same content; with a picture it also has the skyline comparison."""
    sky = lab.get_skyline(ctx, ev, frame) if ev else None
    if sky and not sky["result"]:
        raise tr.TerrainError("Compare the skyline first")
    if sky and sky["stale"]:
        raise tr.TerrainError("The viewpoints changed after this comparison. Compare again first.")
    rows = _ready(ctx, [p["id"] for p in sky["result"]["viewpoints"]] if sky else ids)
    case = ctx.info()
    facts: list[list[Any]] = [["Case", case.name], ["Examiner", ctx.examiner()],
                              ["Report made", f"{datetime.now(UTC):%Y-%m-%d %H:%M:%S} UTC"],
                              ["Software", f"{config.APP_NAME} {config.APP_VERSION}"],
                              ["Elevation data", tr.ATTRIBUTION]]
    intro = "The horizon is computed from elevation data. Matches are indicators to weigh, not proof of a place."
    places: Table = (["", "Latitude", "Longitude", "Eye height above sea", "Range", "Horizon"], [
        [lab.title(lab.get_viewpoint(ctx, v["id"])), f"{v['lat']:.6f}", f"{v['lon']:.6f}",
         f"{v['horizon']['eye_m']:g} m", f"{v['range_km']:g} km", tr.summary(v["horizon"]["stats"])] for v in rows])
    md = ["# Terrain and horizon report", "", intro, "", *_md_table((["", ""], facts)), "", "## Viewpoints", "",
          *_md_table(places), ""]
    h = [f"<h1>Terrain and horizon report</h1><p>{intro}</p>", _html_table((["", ""], facts)),
         "<h2>Viewpoints</h2>", _html_table(places), chart_svg(rows)]
    files = []
    for v in rows:
        md += [f"- {_md(v['label'] + ': ' + w)}" for w in v["horizon"]["warnings"]]
        h += [f"<p>{html.escape(v['label'] + ': ' + w)}</p>" for w in v["horizon"]["warnings"]]
    if sky and ev:
        r = sky["result"]
        best = r["ranking"][0]
        img, turned = lab.upright(ctx, ev, sky["frame"])
        pic = overlay_jpeg(img, sky["trace"], best["picture_line"])
        saved = _save(ctx, _name(f"e{ev.id}-skyline", "jpg"), pic, "picture", {
            "evidence_id": ev.id, "evidence_sha256": ev.sha256})
        files.append(saved)
        seen: list[list[Any]] = [
            ["Picture", ev.original_name + (f", frame {sky['frame']}" if sky["frame"] is not None else "")],
            ["Evidence number", ev.id], ["SHA-256", ev.sha256],
            ["Horizontal field of view", f"{sky['fov_deg']:g}° ("
             + {"exif": "from the file", "manual": "entered by the examiner"}.get(sky["fov_source"], "a guess") + ")"],
            ["Search", "all directions" if r["heading"] is None else f"{r['heading']:g}° ± {r['tolerance']:g}°"],
            ["Skyline", f"{r['span_deg']:g}° of view, {r['relief_deg']:.2f}° away from a straight line; drawn: "
                        f"{sky['trace_source'] or 'hand'}"], ["Compared", r["created_at"]]]
        if turned:
            seen.insert(3, ["Picture direction", turned])
        rank: Table = (["Place", "Score", "RMS", "Heading", "Tilt", "Roll"], [
            [f"{x['label']} {x['name']}".strip(), f"{x['score']} / 100", f"{x['rms']:.2f}°", f"{x['heading']:.1f}°",
             f"{x['pitch']:.1f}°", f"{x['roll']:.1f}°"] for x in r["ranking"]])
        top = [v for v in rows if v["id"] == best["id"]]
        md += ["", "## Skyline comparison", "", *_md_table((["", ""], seen)), "",
               f"![Skyline]({saved['name']})", "", f"Picture SHA-256: {saved['sha256']}", "", *_md_table(rank), "",
               f"**Confidence: {r['confidence']}.** {_md(' '.join(r['why']))}", "", f"Method: {_md(r['method'])}", "",
               *[f"- {_md(c)}" for c in r["caveats"]]]
        h += ["<h2>Skyline comparison</h2>", _html_table((["", ""], seen)),
              f"<img src='data:image/jpeg;base64,{base64.b64encode(pic).decode()}'>",
              "<p class='s'>Orange: skyline drawn on the photo. Blue: horizon computed for the best viewpoint."
              f"<br>Picture SHA-256: {saved['sha256']}</p>", _html_table(rank),
              f"<p><b>Confidence: {r['confidence']}.</b> {html.escape(' '.join(r['why']))}</p>",
              chart_svg(top, best["photo_line"]) if top else "",
              f"<p class='s'>Method: {html.escape(r['method'])}</p>",
              "<ul>" + "".join(f"<li>{html.escape(c)}</li>" for c in r["caveats"]) + "</ul>"]
    md += ["", "## Method", "", _md(tr.METHOD), "", *[f"- {_md(c)}" for c in tr.CAVEATS], "",
           *[f"- Elevation tiles for {v['label']}: {v['horizon']['tiles']} tiles, digest "
             f"{v['horizon']['tiles_sha256']}" for v in rows]]
    h += ["<h2>Method</h2>", f"<p class='s'>{html.escape(tr.METHOD)}</p>", "<ul>",
          *[f"<li>{html.escape(c)}</li>" for c in tr.CAVEATS],
          *[f"<li>Elevation tiles for {html.escape(v['label'])}: {v['horizon']['tiles']} tiles, digest "
            f"{v['horizon']['tiles_sha256']}</li>" for v in rows], "</ul>"]
    page = f"<!doctype html><meta charset='utf-8'><title>Terrain report</title><style>{CSS}</style>{''.join(h)}"
    base = _name("report", "")
    info = {"viewpoints": [v["label"] for v in rows], "evidence_id": ev.id if ev else None}
    return [_save(ctx, base + "pdf", html_to_pdf(page), "report", info),
            _save(ctx, base + "md", ("\n".join(md) + "\n").encode("utf-8"), "report", info), *files]


