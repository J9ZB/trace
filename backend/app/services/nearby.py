"""Things that stand near each other (SPEC §21): "a mosque within 200 m of a football pitch and a water tower".

OpenStreetMap is asked through an Overpass server, one question for one press of the button. The server finds what is
close; the distances shown are measured here again, between the nearest edges of the two outlines.
"""

from __future__ import annotations

import json
import math
import os
import re
import threading
import time
import urllib.error
import urllib.request
from typing import Any
from urllib.parse import urlencode

import numpy as np

SERVER = "https://overpass-api.de/api/interpreter"
MOST_AREA_KM2 = 60_000.0
MOST_ANSWERS = 3000
MOST_GROUPS = 200


class NearbyError(ValueError):
    pass


# key: (name, how OpenStreetMap writes it). Several ways are joined with "or".
THINGS: dict[str, tuple[str, tuple[str, ...]]] = {
    "mosque": ("Mosque", ('["amenity"="place_of_worship"]["religion"="muslim"]', '["building"="mosque"]')),
    "church": ("Church", ('["amenity"="place_of_worship"]["religion"="christian"]', '["building"="church"]')),
    "temple": ("Temple or shrine",
        ('["amenity"="place_of_worship"]["religion"~"^(hindu|buddhist|shinto|sikh|jain|taoist)$"]',)),
    "synagogue": ("Synagogue", ('["amenity"="place_of_worship"]["religion"="jewish"]',)),
    "cemetery": ("Cemetery", ('["landuse"="cemetery"]', '["amenity"="grave_yard"]')),
    "school": ("School", ('["amenity"="school"]',)),
    "university": ("University or college", ('["amenity"~"^(university|college)$"]',)),
    "hospital": ("Hospital", ('["amenity"="hospital"]',)),
    "police": ("Police station", ('["amenity"="police"]',)),
    "fire_station": ("Fire station", ('["amenity"="fire_station"]',)),
    "football": ("Football pitch", ('["leisure"="pitch"]["sport"~"soccer|football"]',)),
    "pitch": ("Other sports pitch", ('["leisure"="pitch"]["sport"!~"soccer|football"]',)),
    "stadium": ("Stadium", ('["leisure"="stadium"]', '["building"="stadium"]')),
    "playground": ("Playground", ('["leisure"="playground"]',)),
    "pool": ("Swimming pool", ('["leisure"="swimming_pool"]',)),
    "park": ("Park", ('["leisure"="park"]',)),
    "fuel": ("Petrol station", ('["amenity"="fuel"]',)),
    "parking": ("Car park", ('["amenity"="parking"]',)),
    "roundabout": ("Roundabout", ('["junction"="roundabout"]',)),
    "bridge": ("Road or rail bridge",
        ('["man_made"="bridge"]', '["bridge"="yes"]["highway"]', '["bridge"="yes"]["railway"]')),
    "footbridge": ("Footbridge", ('["bridge"]["highway"~"^(footway|path|steps|pedestrian|cycleway)$"]',)),
    "tunnel": ("Tunnel", ('["tunnel"="yes"]["highway"]', '["tunnel"="yes"]["railway"]')),
    "station": ("Railway station", ('["railway"~"^(station|halt)$"]',)),
    "railway": ("Railway line", ('["railway"~"^(rail|light_rail|narrow_gauge)$"]',)),
    "tram": ("Tram line", ('["railway"="tram"]',)),
    "level_crossing": ("Level crossing", ('["railway"="level_crossing"]',)),
    "airport": ("Airport or airfield", ('["aeroway"="aerodrome"]',)),
    "helipad": ("Helipad", ('["aeroway"="helipad"]',)),
    "cable_car": ("Cable car or ski lift", ('["aerialway"~"^(cable_car|gondola|chair_lift|mixed_lift)$"]',)),
    "water_tower": ("Water tower", ('["man_made"="water_tower"]',)),
    "tank": ("Storage tank", ('["man_made"="storage_tank"]',)),
    "chimney": ("Factory chimney", ('["man_made"="chimney"]',)),
    "mast": ("Radio mast or tower",
        ('["man_made"~"^(mast|communications_tower)$"]', '["man_made"="tower"]["tower:type"="communication"]')),
    "tower": ("Look-out or bell tower",
        ('["man_made"="tower"]["tower:type"~"^(observation|bell_tower|minaret|watchtower|defensive)$"]',)),
    "pylon": ("Power pylon", ('["power"="tower"]',)),
    "substation": ("Power substation", ('["power"="substation"]',)),
    "wind_turbine": ("Wind turbine", ('["power"="generator"]["generator:source"="wind"]',)),
    "solar": ("Solar farm", ('["power"="plant"]["plant:source"="solar"]',)),
    "lighthouse": ("Lighthouse", ('["man_made"="lighthouse"]',)),
    "pier": ("Pier", ('["man_made"="pier"]',)),
    "marina": ("Marina or harbour", ('["leisure"="marina"]', '["harbour"="yes"]')),
    "beach": ("Beach", ('["natural"="beach"]',)),
    "coast": ("Coastline", ('["natural"="coastline"]',)),
    "river": ("River", ('["waterway"="river"]',)),
    "lake": ("Lake or pond", ('["natural"="water"]',)),
    "dam": ("Dam", ('["waterway"="dam"]',)),
    "waterfall": ("Waterfall", ('["waterway"="waterfall"]',)),
    "peak": ("Mountain peak", ('["natural"="peak"]',)),
    "castle": ("Castle or fort", ('["historic"~"^(castle|fort)$"]',)),
    "ruins": ("Ruins or old site", ('["historic"~"^(ruins|archaeological_site)$"]',)),
    "monument": ("Monument or memorial", ('["historic"~"^(monument|memorial)$"]',)),
    "fountain": ("Fountain", ('["amenity"="fountain"]',)),
    "flagpole": ("Flagpole", ('["man_made"="flagpole"]',)),
    "windmill": ("Windmill", ('["man_made"="windmill"]',)),
    "silo": ("Silo", ('["man_made"="silo"]',)),
    "quarry": ("Quarry", ('["landuse"="quarry"]',)),
    "hotel": ("Hotel", ('["tourism"="hotel"]',)),
    "supermarket": ("Supermarket", ('["shop"="supermarket"]',)),
    "mall": ("Shopping centre", ('["shop"="mall"]',)),
    "bank": ("Bank", ('["amenity"="bank"]',)),
    "theme_park": ("Theme park", ('["tourism"="theme_park"]',)),
    "zoo": ("Zoo", ('["tourism"="zoo"]',)),
}


def catalogue() -> list[dict[str, str]]:
    return sorted(({"key": k, "name": v[0]} for k, v in THINGS.items()), key=lambda t: t["name"])


# ---------------------------------------------------------------- the question

def _word(text: str) -> str:
    """A name typed by the user, safe inside a regular expression inside a quoted string."""
    out = "".join("\\" + c if c in r"\.^$*+?()[]{}|" else c for c in " ".join(text.split())[:60])
    return out.replace("\\", "\\\\").replace('"', '\\"')


def _filters(thing: dict[str, Any]) -> list[str]:
    key, name = thing.get("key") or "", " ".join(str(thing.get("name") or "").split())
    if key and key not in THINGS:
        raise NearbyError("Trace does not know this kind of thing")
    if not key and len(name) < 3:
        raise NearbyError("Choose a kind of thing, or type at least 3 letters of a name")
    # without a kind, "name" alone is quick for the server because every name is in its index
    called = ""
    if name:
        called = f'[~"^name(:en|:ar)?$"~"{_word(name)}",i]' if key else f'["name"~"{_word(name)}",i]'
    return [f + called for f in (THINGS[key][1] if key else ("",))]


def _label(thing: dict[str, Any]) -> str:
    name = " ".join(str(thing.get("name") or "").split())
    kind = THINGS[thing["key"]][0] if thing.get("key") else ""
    return f"{kind} called “{name}”" if kind and name else kind or f"“{name}”"


def area_km2(box: tuple[float, float, float, float]) -> float:
    s, w, n, e = box
    return (n - s) * 111.32 * (e - w) * 111.32 * max(0.0, math.cos(math.radians((s + n) / 2)))


def question(box: tuple[float, float, float, float], things: list[dict[str, Any]]) -> str:
    s, w, n, e = box
    if not (-90 <= s < n <= 90 and -180 <= w < e <= 180):
        raise NearbyError("Move the map so that the part to search does not cross the edge of the world")
    if not 1 <= len(things) <= 4:
        raise NearbyError("Ask for one to four things")
    size = area_km2(box)
    if size > MOST_AREA_KM2:
        raise NearbyError(f"The map shows {size:,.0f} km². Zoom in until it is below {MOST_AREA_KM2:,.0f} km².")
    far = max((float(t["within_m"]) for t in things[1:]), default=0.0)
    dy = far / 111_320
    dx = dy / max(0.02, math.cos(math.radians(max(abs(s), abs(n)))))
    first = f"{s:.6f},{w:.6f},{n:.6f},{e:.6f}"
    wide = f"{max(-90, s - dy):.6f},{max(-180, w - dx):.6f},{min(90, n + dy):.6f},{min(180, e + dx):.6f}"
    keys = [str(t.get("key") or "") for t in things]
    out = ["[out:json][timeout:50];"]
    for i, t in enumerate(things):
        out.append("(" + "".join(f"nwr{f}({wide if i else first});" for f in _filters(t)) + f")->.t{i};")
    for i, t in enumerate(things[1:], 1):  # keep what has all its neighbours
        out.append(_keep("t0", f"t{i}", float(t["within_m"]), keys[0] in BROAD, keys[i] in BROAD))
    for i, t in enumerate(things[1:], 1):
        out.append(_keep(f"t{i}", "t0", float(t["within_m"]), keys[i] in BROAD, keys[0] in BROAD))
    out.append("(" + "".join(f".t{i};" for i in range(len(things))) + f");out geom {MOST_ANSWERS};")
    return "".join(out)


# Things that can be so large that something inside them is far from their edge. "" is a thing with only a name.
BROAD = frozenset(("", "park", "lake", "airport", "university", "school", "hospital", "cemetery", "stadium", "beach",
                   "marina", "quarry", "solar", "zoo", "theme_park", "mall", "castle", "ruins", "parking"))


def _keep(a: str, b: str, far: float, a_broad: bool, b_broad: bool) -> str:
    """Keeps of set a what lies near something in set b. "around" only measures to the outline of an area, so what
    lies deep inside one (a fountain in a park) is asked for separately."""
    first, ways = "", [f"nwr.{a}(around.{b}:{far:.0f});"]
    if b_broad:
        first += f".{b} map_to_area->.in;"
        ways.append(f"nwr.{a}(area.in);")
    if a_broad:
        first += f".{a} map_to_area->.of;nwr.{b}(area.of)->.m;(node.m;node(w.m);)->.m;.m is_in->.has;"
        ways.append(f"wr.{a}(pivot.has);")
    return f"{first}({''.join(ways)})->.{a};"


_asking = threading.Lock()
_answers: dict[str, dict[str, Any]] = {}


def _ask(q: str) -> dict[str, Any]:
    with _asking:
        if q in _answers:
            return _answers[q]
        url = os.environ.get("TRACE_OVERPASS_URL") or SERVER
        req = urllib.request.Request(url, urlencode({"data": q}).encode(), {"User-Agent": "Trace desktop app"})
        for again in (True, False):
            try:
                with urllib.request.urlopen(req, timeout=75) as r:  # noqa: S310 - fixed https address or the test server
                    answer = json.loads(r.read(60_000_000))
                break
            except urllib.error.HTTPError as exc:
                if exc.code in (429, 502, 503, 504) and again:
                    time.sleep(4)
                    continue
                if exc.code == 400:
                    raise NearbyError("OpenStreetMap did not understand the question. Try simpler words.") from exc
                raise NearbyError("OpenStreetMap's search server is busy. Wait a minute and press again, or zoom in."
                                  ) from exc
            except (OSError, ValueError) as exc:
                raise NearbyError("OpenStreetMap could not be asked. Check the internet connection.") from exc
        note = str(answer.get("remark") or "") if isinstance(answer, dict) else ""
        if not isinstance(answer, dict) or "error" in note.lower():
            raise NearbyError("The question was too big for OpenStreetMap's search server. Zoom in, or ask for "
                              "something rarer first.")
        if len(_answers) > 30:
            _answers.clear()
        _answers[q] = answer
        return answer


# ---------------------------------------------------------------- the answer

Line = np.ndarray  # points as (lon, lat)


def _lines(el: dict[str, Any]) -> list[Line]:
    def line(points: list[Any]) -> Line | None:
        good = [(p["lon"], p["lat"]) for p in points if p]
        return np.array(good, float) if good else None

    if el["type"] == "node":
        return [np.array([[el["lon"], el["lat"]]], float)]
    if el.get("geometry"):
        found = [line(el["geometry"])]
    else:
        found = [line(m.get("geometry") or []) for m in el.get("members") or [] if m.get("type") == "way"]
    return [x for x in found if x is not None]


def _is_area(el: dict[str, Any], lines: list[Line]) -> bool:
    """Whether the lines are the outline of an area. A ring road or the coast of an island is only a line."""
    tags = el.get("tags") or {}
    if el["type"] == "node" or tags.get("natural") == "coastline":
        return False
    if el["type"] == "relation":
        if tags.get("type") not in ("multipolygon", "boundary"):
            return False
    elif tags.get("area") != "yes" and any(k in tags for k in ("highway", "railway", "waterway", "barrier",
                                                               "aerialway")):
        return False
    ends: dict[tuple[float, float], int] = {}
    for x in lines:
        if len(x) < 2:
            return False
        for p in (x[0], x[-1]):
            at = (round(float(p[0]), 7), round(float(p[1]), 7))
            ends[at] = ends.get(at, 0) + 1
    return all(n % 2 == 0 for n in ends.values())  # the pieces close to rings


def _to_lines(points: np.ndarray, line: np.ndarray) -> float:
    """Shortest way from any of the points to a line, both in metres."""
    if len(line) == 1:
        return float(np.hypot(*(points - line[0]).T).min())
    a, d = line[:-1], np.diff(line, axis=0)
    long2 = np.maximum((d * d).sum(1), 1e-12)
    best = math.inf
    for k in range(0, len(points), 500):
        p = points[k:k + 500, None, :]
        t = np.clip(((p - a) * d).sum(2) / long2, 0, 1)
        best = min(best, float(np.hypot(*np.moveaxis(p - a - t[..., None] * d, 2, 0)).min()))
    return best


def _cross(one: np.ndarray, two: np.ndarray) -> bool:
    """Whether two lines cross. Their corners can be far from the crossing."""
    if len(one) < 2 or len(two) < 2:
        return False

    def side(o: np.ndarray, along: np.ndarray, p: np.ndarray) -> np.ndarray:
        return along[..., 0] * (p - o)[..., 1] - along[..., 1] * (p - o)[..., 0]

    c, d = two[:-1], two[1:]
    for k in range(0, len(one) - 1, 500):
        a, b = one[:-1][k:k + 500, None, :], one[1:][k:k + 500, None, :]
        if ((side(a, b - a, c) * side(a, b - a, d) < 0) & (side(c, d - c, a) * side(c, d - c, b) < 0)).any():
            return True
    return False


def _inside(p: np.ndarray, outline: list[np.ndarray]) -> bool:
    """Counts how often a ray from the point meets the outline. Holes and rings in several pieces need no extra care."""
    hits = 0
    for line in outline:
        (x0, y0), (x1, y1) = line[:-1].T, line[1:].T
        cross = (y0 > p[1]) != (y1 > p[1])
        with np.errstate(divide="ignore", invalid="ignore"):
            at = x0 + (p[1] - y0) * (x1 - x0) / (y1 - y0)
        hits += int(np.count_nonzero(cross & (p[0] < at)))
    return hits % 2 == 1


def distance_m(a: list[Line], b: list[Line], a_area: bool = False, b_area: bool = False) -> float:
    """Between the nearest edges; 0 when they cross or one lies in the other."""
    lat = math.radians(float(a[0][0][1]))
    scale = np.array([111_320 * math.cos(lat), 111_320])
    aa, bb = [x * scale for x in a], [x * scale for x in b]
    if (b_area and _inside(aa[0][0], bb)) or (a_area and _inside(bb[0][0], aa)):
        return 0.0
    best = math.inf
    for x in aa:
        for y in bb:
            if _cross(x, y):
                return 0.0
            best = min(best, _to_lines(x, y), _to_lines(y, x))
    return best


def _middle(lines: list[Line]) -> tuple[float, float]:
    p = np.vstack(lines)
    if len(lines) == 1 and len(p) > 2 and not np.allclose(p[0], p[-1]):
        return float(p[len(p) // 2][1]), float(p[len(p) // 2][0])  # a point that is on the road or river
    lo, hi = p.min(0), p.max(0)
    return float((lo[1] + hi[1]) / 2), float((lo[0] + hi[0]) / 2)


def _is(tags: dict[str, str], thing: dict[str, Any]) -> bool:
    """The same test as the server's, to know which question an answer belongs to."""
    name = " ".join(str(thing.get("name") or "").split()).casefold()
    if name:
        keys = ("name", "name:en", "name:ar") if thing.get("key") else ("name",)
        if not any(name in tags.get(k, "").casefold() for k in keys):
            return False
    if not thing.get("key"):
        return True
    for f in THINGS[thing["key"]][1]:
        ok = True
        for k, how, v in re.findall(r'\["([^"]+)"(?:(=|~|!~)"([^"]*)")?\]', f):
            has = tags.get(k)
            if how == "=":
                ok &= has == v
            elif how == "~":
                ok &= has is not None and re.search(v, has) is not None
            elif how == "!~":
                ok &= has is None or re.search(v, has) is None
            else:
                ok &= has is not None
        if ok:
            return True
    return False


def search(box: tuple[float, float, float, float], things: list[dict[str, Any]]) -> dict[str, Any]:
    answer = _ask(question(box, things))
    labels = [_label(t) for t in things]
    sets: list[list[dict[str, Any]]] = [[] for _ in things]
    elements = [e for e in answer.get("elements") or []
                if isinstance(e, dict) and e.get("type") in ("node", "way", "relation")]
    for el in elements:
        tags = el.get("tags") or {}
        lines = _lines(el)
        if not lines:
            continue
        lat, lon = _middle(lines)
        one = {"lat": round(lat, 6), "lon": round(lon, 6), "name": tags.get("name:en") or tags.get("name") or "",
               "osm": f"https://www.openstreetmap.org/{el['type']}/{el['id']}", "lines": lines,
               "area": _is_area(el, lines),
               "low": np.vstack(lines).min(0), "high": np.vstack(lines).max(0)}
        for i, t in enumerate(things):
            if _is(tags, t):
                sets[i].append(one)
    s, w, n, e = box
    groups = []
    for a in sets[0]:
        if a["high"][0] < w or a["low"][0] > e or a["high"][1] < s or a["low"][1] > n:
            continue
        near = []
        for i, t in enumerate(things[1:], 1):
            far = float(t["within_m"])
            pad = np.array([far / max(1.0, 111_320 * math.cos(math.radians(a["lat"]))), far / 111_320]) * 1.02
            best: tuple[float, dict[str, Any]] | None = None
            for b in sets[i]:
                if b["osm"] == a["osm"] or (b["low"] > a["high"] + pad).any() or (b["high"] < a["low"] - pad).any():
                    continue
                d = distance_m(a["lines"], b["lines"], a["area"], b["area"])
                if d <= far and (best is None or d < best[0]):
                    best = (d, b)
            if best is None:
                break
            near.append({"thing": labels[i], "distance_m": round(best[0]), **_short(best[1])})
        else:
            groups.append({"thing": labels[0], **_short(a), "near": near})
    groups.sort(key=lambda g: sum(x["distance_m"] for x in g["near"]))
    return {"groups": groups[:MOST_GROUPS], "found": len(groups), "asked": labels, "area_km2": round(area_km2(box), 1),
            "cut": len(elements) >= MOST_ANSWERS,
            "data_from": str((answer.get("osm3s") or {}).get("timestamp_osm_base") or "")}


def _short(x: dict[str, Any]) -> dict[str, Any]:
    return {k: x[k] for k in ("lat", "lon", "name", "osm")}
