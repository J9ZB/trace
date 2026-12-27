"""Landmark maps as KML, GeoJSON and PNG. All go to ``<case>/exports`` with hash and log entry."""

from __future__ import annotations

import base64
import binascii
import hashlib
import io
import json
import re
import xml.etree.ElementTree as ET
from datetime import UTC, datetime
from typing import Any

from PIL import Image

from app.core import config
from app.core.case import CaseContext
from app.services import landmark as lm

KML = "http://www.opengis.net/kml/2.2"
Point = lm.Point


def format_m(m: float) -> str:
    return f"{m:,.2f} m" if m >= 1000 else f"{m:.1f} m"


def format_m2(a: float) -> str:
    return f"{a:,.0f} m² ({a / 1e6:,.3f} km²)" if a >= 100_000 else f"{a:,.1f} m²"


def _save(ctx: CaseContext, p: dict[str, Any], ext: str, data: bytes, details: dict[str, Any]) -> dict[str, Any]:
    slug = re.sub(r"[^A-Za-z0-9]+", "-", p["name"]).strip("-")[:40] or "map"
    name = f"landmark-{datetime.now(UTC).strftime('%Y%m%d-%H%M%S-%f')[:-3]}-{slug}.{ext}"
    ctx.exports.mkdir(parents=True, exist_ok=True)
    (ctx.exports / name).write_bytes(data)
    sha = hashlib.sha256(data).hexdigest()
    ctx.audit.log("landmark.export", "export", name, {
        "map": p["id"], "map_name": p["name"], "kind": ext, "sha256": sha, "size": len(data), **details})
    return {"name": name, "sha256": sha, "size": len(data), "url": f"/api/landmark/exports/{name}"}


def _counts(p: dict[str, Any]) -> dict[str, int]:
    return {"pins": len(p["pins"]), "shapes": len(p["shapes"])}


def _content(p: dict[str, Any]) -> None:
    if not p["pins"] and not p["shapes"]:
        raise lm.LandmarkError("This map is still empty")


# ---------------------------------------------------------------- GeoJSON (RFC 7946)

def _cut(points: list[Point], at: float, keep_west: bool, closed: bool) -> list[list[Point]]:
    """The parts of a line (or one closed ring) on one side of the meridian ``at``."""
    parts: list[list[Point]] = [[]]
    pairs = list(zip(points, points[1:] + points[:1] if closed else points[1:], strict=False))

    def inside(p: Point) -> bool:
        return p[0] <= at if keep_west else p[0] >= at

    def cross(a: Point, b: Point) -> Point:
        return [at, round(a[1] + (b[1] - a[1]) * (at - a[0]) / (b[0] - a[0]), 8)]

    if points and inside(points[0]) and not closed:
        parts[-1].append(points[0])
    for a, b in pairs:
        if inside(a) != inside(b):
            parts[-1].append(cross(a, b))
            if inside(a) and not closed:
                parts.append([])
        if inside(b):
            parts[-1].append(b)
    return [q for q in parts if len(q) > 1]


def _split(points: list[Point], closed: bool) -> list[list[Point]]:
    """Cut at the date line, as RFC 7946 §3.1.9 asks for."""
    p = lm.unwrap(points)
    lons = [q[0] for q in p]
    at = 180.0 if max(lons) > 180 else -180.0 if min(lons) < -180 else None
    if at is None:
        return [p]
    out = _cut(p, at, True, closed) + _cut(p, at, False, closed)
    fixed = []
    for part in out:
        middle = (min(q[0] for q in part) + max(q[0] for q in part)) / 2
        turn = -360 if middle > 180 else 360 if middle < -180 else 0
        fixed.append([[round(q[0] + turn, 8), q[1]] for q in part])
    return fixed


def _ring(points: list[Point]) -> list[Point]:
    """Closed and counter-clockwise, as RFC 7946 §3.1.6 asks for."""
    turn = sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(points, points[1:] + points[:1], strict=True))
    ring = points if turn > 0 else points[::-1]
    return ring + ring[:1]


def geojson(p: dict[str, Any]) -> dict[str, Any]:
    features: list[dict[str, Any]] = []
    for x in p["pins"]:
        features.append({"type": "Feature", "id": f"pin-{x['id']}",
                         "geometry": {"type": "Point", "coordinates": [x["lon"], x["lat"]]},
                         "properties": {"kind": "pin", "name": x["label"], "note": x["note"],
                                        "marker-color": x["colour"],
                                        "icon": x["icon"], "found_by": x["how"], "evidence_id": x["evidence_id"],
                                        "evidence_name": x["evidence_name"], "created_at": x["created_at"]}})
    for x in p["shapes"]:
        m = x["measure"]
        parts = _split(x["points"], x["kind"] == "area")
        geometry: dict[str, Any]
        if x["kind"] == "area":
            rings = [[_ring(q)] for q in parts]
            geometry = {"type": "Polygon", "coordinates": rings[0]} if len(rings) == 1 else {
                "type": "MultiPolygon", "coordinates": rings}
        else:
            geometry = {"type": "LineString", "coordinates": parts[0]} if len(parts) == 1 else {
                "type": "MultiLineString", "coordinates": parts}
        features.append({"type": "Feature", "id": f"shape-{x['id']}", "geometry": geometry, "properties": {
            "kind": x["kind"], "name": x["label"], "stroke": x["colour"], "total_m": m["total_m"],
            "segments_m": [q["m"] for q in m["segments"]], "area_m2": m.get("area_m2"), "method": m["method"],
            "duration_s": x["duration_s"], "speed_km_h": m["speed"]["km_h"] if "speed" in m else None,
            "pins": [x["pin_a"], x["pin_b"]] if x["kind"] == "link" else None, "created_at": x["created_at"]}})
    return {"type": "FeatureCollection", "features": features}


def export_geojson(ctx: CaseContext, pid: int) -> dict[str, Any]:
    p = lm.get_project(ctx, pid)
    _content(p)
    data = json.dumps(geojson(p), ensure_ascii=False, indent=1).encode()
    return _save(ctx, p, "geojson", data, _counts(p))


# ---------------------------------------------------------------- KML 2.2

_BAD = re.compile("[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\U00010000-\U0010ffff]")


def _add(parent: ET.Element, tag: str, text: str | None = None, **attrs: str) -> ET.Element:
    e = ET.SubElement(parent, f"{{{KML}}}{tag}", attrs)
    if text is not None:
        e.text = _BAD.sub("", text)  # XML has no way to write control characters
    return e


def _colour(hex_: str, alpha: str = "ff") -> str:
    return alpha + hex_[5:7] + hex_[3:5] + hex_[1:3]  # KML writes alpha, blue, green, red


def _coords(points: list[Point]) -> str:
    return " ".join(f"{(lon + 180) % 360 - 180 if abs(lon) > 180 else lon:.8f},{lat:.8f}" for lon, lat in points)


def points_kml(name: str, points: list[dict[str, Any]]) -> bytes:
    """One placemark for every file that says where it was taken."""
    ET.register_namespace("", KML)
    root = ET.Element(f"{{{KML}}}kml")
    doc = _add(root, "Document")
    _add(doc, "name", name)
    for p in points:
        mark = _add(doc, "Placemark")
        _add(mark, "name", p["original_name"])
        _add(mark, "description", f"{p['source']}" + (f", {p['capture_time_utc']}" if p["capture_time_utc"] else ""))
        _add(_add(mark, "Point"), "coordinates", _coords([[p["lon"], p["lat"]]]))
    ET.indent(root)
    return b'<?xml version="1.0" encoding="UTF-8"?>\n' + ET.tostring(root, encoding="utf-8")


def kml(p: dict[str, Any]) -> bytes:
    ET.register_namespace("", KML)
    root = ET.Element(f"{{{KML}}}kml")
    doc = _add(root, "Document")
    _add(doc, "name", p["name"])
    _add(doc, "description", f"Made with {config.APP_NAME} {config.APP_VERSION}. Distances: {lm.METHOD}.")
    for c in sorted({x["colour"] for x in p["pins"]}):
        icon = _add(_add(doc, "Style", id=f"pin-{c[1:]}"), "IconStyle")
        _add(icon, "color", _colour(c))
        _add(_add(icon, "Icon"), "href", "http://maps.google.com/mapfiles/kml/paddle/wht-blank.png")
    for c in sorted({x["colour"] for x in p["shapes"]}):
        style = _add(doc, "Style", id=f"line-{c[1:]}")
        line = _add(style, "LineStyle")
        _add(line, "color", _colour(c))
        _add(line, "width", "3")
        _add(_add(style, "PolyStyle"), "color", _colour(c, "40"))

    def placemark(folder: ET.Element, name: str, text: list[str], style: str, data: dict[str, Any]) -> ET.Element:
        mark = _add(folder, "Placemark")
        _add(mark, "name", name)
        _add(mark, "description", "\n".join(t for t in text if t))
        _add(mark, "styleUrl", style)
        more = _add(mark, "ExtendedData")
        for k, v in data.items():
            if v not in (None, ""):
                _add(_add(more, "Data", name=k), "value", str(v))
        return mark

    if p["pins"]:
        folder = _add(doc, "Folder")
        _add(folder, "name", "Pins")
        for x in p["pins"]:
            mark = placemark(folder, x["label"] or f"Pin {x['id']}",
                             [x["note"], f"Picture: {x['evidence_name']}" if x["evidence_name"] else ""],
                             f"#pin-{x['colour'][1:]}", {
                                 "found_by": x["how"], "evidence_id": x["evidence_id"], "created_at": x["created_at"]})
            _add(_add(mark, "Point"), "coordinates", _coords([[x["lon"], x["lat"]]]))
    if p["shapes"]:
        folder = _add(doc, "Folder")
        _add(folder, "name", "Lines and areas")
        for x in p["shapes"]:
            m = x["measure"]
            size = format_m2(m["area_m2"]) if x["kind"] == "area" else format_m(m["total_m"])
            mark = placemark(folder, x["label"] or f"{x['kind'].capitalize()}: {size}", [
                f"Area {size}, outline {format_m(m['total_m'])}" if x["kind"] == "area" else f"Length {size}",
                f"Average speed {m['speed']['km_h']:g} km/h" if "speed" in m else "",
                m.get("warning", "")], f"#line-{x['colour'][1:]}", {
                    "kind": x["kind"], "total_m": m["total_m"], "area_m2": m.get("area_m2"), "method": m["method"],
                    "created_at": x["created_at"]})
            if x["kind"] == "area":
                shape = _add(mark, "Polygon")
                _add(shape, "tessellate", "1")
                ring = _add(_add(shape, "outerBoundaryIs"), "LinearRing")
                _add(ring, "coordinates", _coords(_ring(lm.unwrap(x["points"]))))
            else:
                shape = _add(mark, "LineString")
                _add(shape, "tessellate", "1")
                _add(shape, "coordinates", _coords(x["points"]))
    ET.indent(root)
    return b'<?xml version="1.0" encoding="UTF-8"?>\n' + ET.tostring(root, encoding="utf-8")


def export_kml(ctx: CaseContext, pid: int) -> dict[str, Any]:
    p = lm.get_project(ctx, pid)
    _content(p)
    return _save(ctx, p, "kml", kml(p), _counts(p))


# ---------------------------------------------------------------- picture of the view

def export_png(ctx: CaseContext, pid: int, png_base64: str, view: dict[str, Any]) -> dict[str, Any]:
    """The browser draws the picture; here it is checked, stored, hashed and logged with what it shows."""
    p = lm.get_project(ctx, pid)
    try:
        data = base64.b64decode(png_base64.split(",", 1)[-1], validate=True)
        with Image.open(io.BytesIO(data)) as im:
            if im.format != "PNG":
                raise ValueError("not a PNG")
            size = im.size
            im.load()
    except (binascii.Error, ValueError, OSError, SyntaxError, Image.DecompressionBombError) as exc:
        raise lm.LandmarkError("The map picture is damaged") from exc
    return _save(ctx, p, "png", data, {"view": view, "pixels": list(size), **_counts(p)})
