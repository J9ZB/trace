"""Landmark (SPEC §12): saved maps with pins, measured lines, areas and links between pins.

Distances and areas are geodesic on the WGS84 ellipsoid (pyproj), never measured on the flat map picture. Points are
stored as [longitude, latitude], the order GeoJSON and KML use.
"""

from __future__ import annotations

import json
import math
import re
from typing import Any

import numpy as np
from pyproj import Geod
from sqlmodel import Session, col, func, select

from app.core.case import CaseContext
from app.models import Evidence, MapPin, MapProject, MapShape, Metadata, utcnow_iso
from app.services import enhance, terrain_lab
from app.services.viewer import ViewerError

GEOD = Geod(ellps="WGS84")
ICONS = ("pin", "camera", "eye", "flag", "home", "building", "car", "tree", "star", "alert")
SHAPES = {"distance": 2, "area": 3, "link": 2}  # fewest points
MAX_POINTS = 500
MAX_PINS = 2000
COLOR = re.compile(r"^#[0-9a-fA-F]{6}$")
METHOD = "Geodesic on the WGS84 ellipsoid (pyproj)"


class LandmarkError(Exception):
    """Shown to the user."""


Point = list[float]


# ---------------------------------------------------------------- measuring

def _side(a: Point, b: Point, c: Point) -> float:
    return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])


def unwrap(points: list[Point]) -> list[Point]:
    """Longitudes without a jump at the date line, so neighbours are never more than 180° apart."""
    out: list[Point] = []
    for lon, lat in points:
        if out:
            lon += 360 * round((out[-1][0] - lon) / 360)
        out.append([lon, lat])
    return out


def crosses_itself(points: list[Point]) -> bool:
    p = unwrap(points)
    n = len(p)
    for i in range(n):
        for j in range(i + 1, n):
            if j == i + 1 or (i == 0 and j == n - 1):
                continue  # neighbours share a corner
            a, b, c, d = p[i], p[(i + 1) % n], p[j], p[(j + 1) % n]
            if _side(a, b, c) * _side(a, b, d) < 0 and _side(c, d, a) * _side(c, d, b) < 0:
                return True
    return False


def measure(points: list[Point], kind: str = "distance") -> dict[str, Any]:
    """Length of every segment and in total; for an area also its size and outline."""
    ring = points + points[:1] if kind == "area" and len(points) > 2 else points
    segments = []
    for (lon1, lat1), (lon2, lat2) in zip(ring, ring[1:], strict=False):
        az, _, d = GEOD.inv(lon1, lat1, lon2, lat2)
        segments.append({"m": round(float(d), 3), "bearing_deg": round(float(az) % 360, 2) if d else None})
    total = round(sum(float(s["m"] or 0) for s in segments), 3)
    out: dict[str, Any] = {"segments": segments, "total_m": total, "method": METHOD}
    if kind == "area" and len(points) > 2:
        area, _ = GEOD.polygon_area_perimeter([p[0] for p in points], [p[1] for p in points])
        out["area_m2"] = round(abs(float(area)), 2)
        if crosses_itself(points):
            out["warning"] = "The outline crosses itself, so the area is not meaningful."
    return out


def speed(metres: float, seconds: float) -> dict[str, float]:
    """The average over the whole line. The real way is never shorter than the drawn one, so this is a lower limit."""
    if not (math.isfinite(seconds) and 0 < seconds <= 366 * 86400):
        raise LandmarkError("The time must be longer than zero and at most one year")
    v = metres / seconds
    return {"seconds": round(seconds, 3), "m_s": round(v, 4), "km_h": round(v * 3.6, 3),
            "mph": round(v * 3600 / 1609.344, 3), "knots": round(v * 3600 / 1852, 3)}


def check_points(points: Any, kind: str) -> list[Point]:
    if kind not in SHAPES:
        raise LandmarkError("Unknown kind of measurement")
    if not SHAPES[kind] <= len(points) <= MAX_POINTS:
        raise LandmarkError(f"This needs between {SHAPES[kind]} and {MAX_POINTS} points")
    return [check_point(p[0], p[1]) for p in points]


def check_point(lon: float, lat: float) -> Point:
    if not (math.isfinite(lat) and math.isfinite(lon) and -90 <= lat <= 90 and -180 <= lon <= 180):
        raise LandmarkError("Latitude must be between -90 and 90, longitude between -180 and 180")
    return [round(float(lon), 8), round(float(lat), 8)]


# ---------------------------------------------------------------- reading

def _project(s: Session, pid: int) -> MapProject:
    p = s.get(MapProject, pid)
    if not p:
        raise LandmarkError("This map no longer exists")
    return p


def _pin(s: Session, pid: int) -> MapPin:
    p = s.get(MapPin, pid)
    if not p:
        raise LandmarkError("This pin no longer exists")
    return p


def pin_dict(p: MapPin, name: str | None = None) -> dict[str, Any]:
    d = p.model_dump(exclude={"crop_json"})
    d["crop"] = json.loads(p.crop_json) if p.crop_json else None
    d["evidence_name"] = name
    return d


def shape_points(s: Session, x: MapShape) -> list[Point]:
    if x.kind == "link":  # a link follows its pins
        a, b = s.get(MapPin, x.pin_a), s.get(MapPin, x.pin_b)
        return [[p.lon, p.lat] for p in (a, b) if p]
    return [list(p) for p in json.loads(x.points_json)]


def shape_dict(s: Session, x: MapShape) -> dict[str, Any]:
    points = shape_points(s, x)
    m = measure(points, x.kind)
    if x.duration_s and x.kind != "area":
        m["speed"] = speed(m["total_m"], x.duration_s)
    return {**x.model_dump(exclude={"points_json"}), "points": points, "measure": m}


def list_projects(ctx: CaseContext) -> list[dict[str, Any]]:
    with ctx.session() as s:
        pins = dict(s.exec(select(MapPin.project_id, func.count()).group_by(col(MapPin.project_id))).all())
        shapes = dict(s.exec(select(MapShape.project_id, func.count()).group_by(col(MapShape.project_id))).all())
        return [{**p.model_dump(), "pins": pins.get(p.id or 0, 0), "shapes": shapes.get(p.id or 0, 0)}
                for p in s.exec(select(MapProject).order_by(col(MapProject.id))).all()]


def get_project(ctx: CaseContext, pid: int) -> dict[str, Any]:
    with ctx.session() as s:
        p = _project(s, pid)
        pins = s.exec(select(MapPin).where(MapPin.project_id == pid).order_by(col(MapPin.id))).all()
        used = {x.evidence_id for x in pins if x.evidence_id}
        names = dict(s.exec(select(Evidence.id, Evidence.original_name).where(col(Evidence.id).in_(used))).all())
        shapes = s.exec(select(MapShape).where(MapShape.project_id == pid).order_by(col(MapShape.id))).all()
        return {**p.model_dump(), "pins": [pin_dict(x, names.get(x.evidence_id or 0)) for x in pins],
                "shapes": [shape_dict(s, x) for x in shapes]}


# ---------------------------------------------------------------- maps

def _name(name: str) -> str:
    name = " ".join(name.split())
    if not name:
        raise LandmarkError("Give the map a name")
    return name


def add_project(ctx: CaseContext, name: str) -> dict[str, Any]:
    p = MapProject(name=_name(name))
    with ctx.audit.together() as (s, append):
        s.add(p)
        s.flush()
        append("landmark.map_create", "map", str(p.id), {"name": p.name})
        s.refresh(p)
        return p.model_dump()


def rename_project(ctx: CaseContext, pid: int, name: str) -> dict[str, Any]:
    name = _name(name)
    with ctx.audit.together() as (s, append):
        p = _project(s, pid)
        if p.name != name:
            before, p.name = p.name, name
            s.add(p)
            append("landmark.map_rename", "map", str(pid), {"from": before, "to": name})
            s.refresh(p)
        return p.model_dump()


def delete_project(ctx: CaseContext, pid: int) -> None:
    whole = get_project(ctx, pid)
    with ctx.audit.together() as (s, append):
        p = _project(s, pid)
        for table in (MapShape, MapPin):
            for row in s.exec(select(table).where(table.project_id == pid)).all():
                s.delete(row)
            s.flush()
        s.delete(p)
        # the whole content goes into the log, so a deleted map can still be reconstructed
        append("landmark.map_delete", "map", str(pid), {
            "name": p.name, "pins": whole["pins"],
            "shapes": [{k: v for k, v in x.items() if k != "measure"} for x in whole["shapes"]]})


# ---------------------------------------------------------------- pins

PIN_FIELDS = ("lat", "lon", "label", "note", "colour", "icon", "evidence_id", "frame", "crop", "how")


def check_crop(crop: Any) -> list[float]:
    x, y, w, h = (float(v) for v in crop)
    if not all(math.isfinite(v) for v in (x, y, w, h)) or min(x, y) < 0 or min(w, h) < 0.005 \
            or x + w > 1.0001 or y + h > 1.0001:
        raise LandmarkError("The cut-out must lie inside the picture")
    return [round(v, 5) for v in (x, y, w, h)]


def cutout(ctx: CaseContext, ev: Evidence, frame: int | None,
           crop: list[float] | None) -> tuple[np.ndarray, str | None]:
    """The picture upright, or a part of it. The original is only read."""
    img, note = terrain_lab.upright(ctx, ev, frame)
    if crop:
        x, y, w, h = crop
        hh, ww = img.shape[:2]
        x0, y0 = min(int(x * ww), ww - 1), min(int(y * hh), hh - 1)
        img = np.ascontiguousarray(img[y0:max(y0 + 1, round((y + h) * hh)), x0:max(x0 + 1, round((x + w) * ww))])
    return img, note


def _apply_pin(ctx: CaseContext, s: Session, p: MapPin, values: dict[str, Any]) -> dict[str, Any]:
    """Checks and sets the given fields; returns {field: [before, after]}."""
    before = pin_dict(p)
    values = {k: v for k, v in values.items() if k in PIN_FIELDS}
    if "lat" in values or "lon" in values:
        p.lon, p.lat = check_point(values.get("lon", p.lon), values.get("lat", p.lat))
    for k in ("label", "note", "how"):
        if k in values:
            setattr(p, k, (values[k] or "").strip())
    if "colour" in values:
        if not COLOR.match(values["colour"]):
            raise LandmarkError("Colours must look like #2dd4bf")
        p.colour = values["colour"].lower()
    if "icon" in values:
        if values["icon"] not in ICONS:
            raise LandmarkError("Unknown pin picture")
        p.icon = values["icon"]
    if "evidence_id" in values:
        ev = s.get(Evidence, values["evidence_id"]) if values["evidence_id"] is not None else None
        if values["evidence_id"] is not None and not ev:
            raise LandmarkError("The chosen item no longer exists")
        if ev and ev.kind not in ("image", "video"):
            raise LandmarkError("Only pictures and video frames can be shown on a pin")
        p.evidence_id = ev.id if ev else None
        p.frame = (values.get("frame") or 0) if ev and ev.kind == "video" else None
        p.crop_json = None
    if values.get("crop") is not None:
        if p.evidence_id is None:
            raise LandmarkError("Choose a picture first")
        p.crop_json = json.dumps(check_crop(values["crop"]))
    elif "crop" in values:
        p.crop_json = None
    after = pin_dict(p)
    return {k: [before[k], after[k]] for k in PIN_FIELDS if before[k] != after[k]}


def add_pin(ctx: CaseContext, pid: int, values: dict[str, Any]) -> dict[str, Any]:
    with ctx.audit.together() as (s, append):
        _project(s, pid)
        if s.exec(select(func.count()).select_from(MapPin).where(MapPin.project_id == pid)).one() >= MAX_PINS:
            raise LandmarkError(f"A map can hold {MAX_PINS} pins. Start another map.")
        p = MapPin(project_id=pid, lat=0, lon=0)
        _apply_pin(ctx, s, p, values)
        s.add(p)
        s.flush()
        append("landmark.pin_add", "map_pin", str(p.id), {"map": pid, **{k: pin_dict(p)[k] for k in PIN_FIELDS}})
        s.refresh(p)
        ev = s.get(Evidence, p.evidence_id) if p.evidence_id else None
        return pin_dict(p, ev.original_name if ev else None)


def edit_pin(ctx: CaseContext, pin_id: int, values: dict[str, Any]) -> dict[str, Any]:
    with ctx.audit.together() as (s, append):
        p = _pin(s, pin_id)
        if ("lat" in values or "lon" in values) and "how" not in values:
            values = {**values, "how": "moved by hand"} if (
                values.get("lat", p.lat), values.get("lon", p.lon)) != (p.lat, p.lon) else values
        changed = _apply_pin(ctx, s, p, values)
        if changed:
            p.updated_at = utcnow_iso()
            s.add(p)
            append("landmark.pin_edit", "map_pin", str(pin_id), {"map": p.project_id, "changed": changed})
            s.flush()
            s.refresh(p)
        ev = s.get(Evidence, p.evidence_id) if p.evidence_id else None
        return pin_dict(p, ev.original_name if ev else None)


def pin_located_items(ctx: CaseContext, pid: int) -> dict[str, int]:
    """One pin for every picture and video that carries its own position and is not on this map yet."""
    with ctx.audit.together() as (s, append):
        _project(s, pid)
        have = {i for i in s.exec(select(MapPin.evidence_id).where(MapPin.project_id == pid)).all() if i}
        count = s.exec(select(func.count()).select_from(MapPin).where(MapPin.project_id == pid)).one()
        rows = s.exec(select(Evidence, Metadata).join(Metadata, col(Metadata.evidence_id) == col(Evidence.id)).where(
            col(Metadata.gps_lat).is_not(None), col(Metadata.gps_lon).is_not(None),
            col(Evidence.kind).in_(("image", "video"))).order_by(col(Evidence.id))).all()
        new = [(ev, m) for ev, m in rows if ev.id not in have]
        if count + len(new) > MAX_PINS:
            raise LandmarkError(f"A map can hold {MAX_PINS} pins. Start another map.")
        added = []
        for ev, m in new:
            p = MapPin(project_id=pid, lat=0, lon=0)
            _apply_pin(ctx, s, p, {"lat": m.gps_lat, "lon": m.gps_lon, "label": ev.original_name[:200],
                                   "evidence_id": ev.id, "icon": "camera", "how": "position in the file (GPS)"})
            s.add(p)
            s.flush()
            added.append({"pin": p.id, "evidence_id": ev.id, "lat": p.lat, "lon": p.lon})
        if added:
            append("landmark.pins_from_items", "map", str(pid), {"added": added})
        return {"added": len(added), "already": len(rows) - len(new)}


def delete_pin(ctx: CaseContext, pin_id: int) -> None:
    with ctx.audit.together() as (s, append):
        p = _pin(s, pin_id)
        links = s.exec(select(MapShape).where((MapShape.pin_a == pin_id) | (MapShape.pin_b == pin_id))).all()
        gone = [x.id for x in links]
        for x in links:
            s.delete(x)
        s.flush()
        s.delete(p)
        append("landmark.pin_delete", "map_pin", str(pin_id), {
            "map": p.project_id, **{k: pin_dict(p)[k] for k in PIN_FIELDS}, "links_deleted": gone})


def photo(ctx: CaseContext, pin_id: int, size: int) -> bytes:
    """The pin's picture upright and cut out, made from the original every time."""
    with ctx.session() as s:
        p = _pin(s, pin_id)
        ev = s.get(Evidence, p.evidence_id) if p.evidence_id else None
    if not ev:
        raise LandmarkError("This pin has no picture")
    try:
        img, _ = cutout(ctx, ev, p.frame, json.loads(p.crop_json) if p.crop_json else None)
    except ViewerError as exc:
        raise LandmarkError(str(exc)) from exc
    return enhance.encode_png(enhance.thumbnail(img, size), 1)


# ---------------------------------------------------------------- lines, areas, links

def add_shape(ctx: CaseContext, pid: int, values: dict[str, Any]) -> dict[str, Any]:
    kind = values["kind"]
    colour = values.get("colour") or "#ffa047"
    if not COLOR.match(colour):
        raise LandmarkError("Colours must look like #2dd4bf")
    x = MapShape(project_id=pid, kind=kind, label=(values.get("label") or "").strip(), colour=colour.lower())
    with ctx.audit.together() as (s, append):
        _project(s, pid)
        if kind == "link":
            a, b = values.get("pin_a"), values.get("pin_b")
            if a is None or b is None or a == b:
                raise LandmarkError("A link needs two different pins")
            for i in (a, b):
                if _pin(s, i).project_id != pid:
                    raise LandmarkError("Both pins must be on this map")
            if s.exec(select(MapShape).where(MapShape.kind == "link", ((MapShape.pin_a == a) & (MapShape.pin_b == b))
                                             | ((MapShape.pin_a == b) & (MapShape.pin_b == a)))).first():
                raise LandmarkError("These two pins are already linked")
            x.pin_a, x.pin_b = a, b
        else:
            x.points_json = json.dumps(check_points(values.get("points") or [], kind))
        s.add(x)
        s.flush()
        s.refresh(x)
        d = shape_dict(s, x)
        append("landmark.shape_add", "map_shape", str(x.id), {
            "map": pid, "kind": kind, "label": x.label, "points": d["points"], "pins": [x.pin_a, x.pin_b],
            "total_m": d["measure"]["total_m"], "area_m2": d["measure"].get("area_m2"), "method": METHOD})
        return d


def edit_shape(ctx: CaseContext, shape_id: int, values: dict[str, Any]) -> dict[str, Any]:
    with ctx.audit.together() as (s, append):
        x = s.get(MapShape, shape_id)
        if not x:
            raise LandmarkError("This measurement no longer exists")
        if "colour" in values and not COLOR.match(values["colour"]):
            raise LandmarkError("Colours must look like #2dd4bf")
        changed: dict[str, list[Any]] = {}
        for k in ("label", "colour"):
            if k in values and getattr(x, k) != values[k].strip():
                changed[k] = [getattr(x, k), values[k].strip()]
                setattr(x, k, values[k].strip())
        if "duration_s" in values and values["duration_s"] != x.duration_s:
            if values["duration_s"] is not None:
                if x.kind == "area":
                    raise LandmarkError("An area has no speed")
                speed(1, values["duration_s"])
            changed["duration_s"] = [x.duration_s, values["duration_s"]]
            x.duration_s = values["duration_s"]
        if changed:
            s.add(x)
            append("landmark.shape_edit", "map_shape", str(shape_id), {"map": x.project_id, "changed": changed})
            s.refresh(x)
        return shape_dict(s, x)


def delete_shape(ctx: CaseContext, shape_id: int) -> None:
    with ctx.audit.together() as (s, append):
        x = s.get(MapShape, shape_id)
        if not x:
            raise LandmarkError("This measurement no longer exists")
        was = {"map": x.project_id, "kind": x.kind, "label": x.label, "points": shape_points(s, x)}
        s.delete(x)
        append("landmark.shape_delete", "map_shape", str(shape_id), was)
