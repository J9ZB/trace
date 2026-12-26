"""Chronolocation (SPEC §18): where the sun stands, and what a shadow says about the time or the place.

Sun position after J. Meeus, Astronomical Algorithms, 2nd ed., chapters 12, 22 and 25 (low accuracy series, about
0.01°), with parallax, and the refraction of a standard atmosphere for everything that is compared with a photo.
Directions are clockwise from true north. Times are UTC seconds inside, local clock times only at the edges.
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from functools import lru_cache
from importlib import resources
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import numpy as np

METHOD = ("Sun position after Meeus, Astronomical Algorithms (about 0.01°), refraction of a standard atmosphere "
          "included, "
          "directions from true north")
CAVEATS = [
    "The object must stand upright and the shadow must fall on flat, level ground. A slope changes the result.",
    "The end of a long shadow is blurred, because the sun is half a degree wide.",
    "A shadow of the same length happens twice a day. Its direction tells morning from afternoon.",
    "This is an indicator to weigh with other clues, not proof of a time or place.",
]
YEARS = (1900, 2100)
MAX_DAYS = 366
Arr = np.ndarray


class SunError(Exception):
    """Shown to the user."""


# ---------------------------------------------------------------- where the sun stands

def _equator(t: Arr) -> tuple[Arr, Arr, Arr]:
    """Declination, Greenwich hour angle (both degrees) and distance (AU) for UTC seconds."""
    days = (np.asarray(t, dtype=float) + 69.0) / 86400 + 2440587.5 - 2451545.0  # clocks run 69 s behind the planets
    c = days / 36525
    mean = np.radians((280.46646 + c * (36000.76983 + 0.0003032 * c)) % 360)
    m = np.radians((357.52911 + c * (35999.05029 - 0.0001537 * c)) % 360)
    e = 0.016708634 - c * (0.000042037 + 0.0000001267 * c)
    centre = ((1.914602 - c * (0.004817 + 0.000014 * c)) * np.sin(m)
              + (0.019993 - 0.000101 * c) * np.sin(2 * m) + 0.000289 * np.sin(3 * m))
    r = 1.000001018 * (1 - e * e) / (1 + e * np.cos(m + np.radians(centre)))
    node = np.radians(125.04 - 1934.136 * c)
    lon = mean + np.radians(centre - 0.00569 - 0.00478 * np.sin(node))
    tilt0 = 23.4392911 - c * (0.0130042 + c * (1.64e-7 - 5.04e-7 * c))
    tilt = np.radians(tilt0 + 0.00256 * np.cos(node))
    ra = np.degrees(np.arctan2(np.cos(tilt) * np.sin(lon), np.cos(lon)))
    dec = np.degrees(np.arcsin(np.sin(tilt) * np.sin(lon)))
    ut = np.asarray(t, dtype=float) / 86400 + 2440587.5 - 2451545.0
    sidereal = 280.46061837 + 360.98564736629 * ut + 0.000387933 * (ut / 36525) ** 2
    sidereal = sidereal - 0.00478 * np.sin(node) * np.cos(tilt)
    return dec, (sidereal - ra) % 360, r


def refraction(airless: Arr | float) -> Arr:
    """How much higher the sun looks than it is, in degrees (Saemundsson, 1010 hPa and 10 °C)."""
    h = np.maximum(np.asarray(airless, dtype=float), -1.0)
    lift = 1.02 / np.tan(np.radians(h + 10.3 / (h + 5.11))) / 60
    # below the horizon the formula has no meaning: it fades out, so the height has no jump
    fade = np.clip((np.asarray(airless, dtype=float) + 3) / 2, 0, 1)
    return np.where(h > 89.9, 0.0, np.maximum(lift, 0) * fade)


def position(t: Arr | float, lat: float, lon: float, airless: bool = False) -> tuple[Arr, Arr]:
    """Azimuth and height of the middle of the sun, in degrees."""
    dec, gha, r = _equator(np.asarray(t, dtype=float))
    ha, d, p = np.radians(gha + lon), np.radians(dec), math.radians(lat)
    up = math.sin(p) * np.sin(d) + math.cos(p) * np.cos(d) * np.cos(ha)
    east = -np.cos(d) * np.sin(ha)
    north = math.cos(p) * np.sin(d) - math.sin(p) * np.cos(d) * np.cos(ha)
    el = np.degrees(np.arctan2(up, np.hypot(east, north)))
    el = el - 0.002443 / r * np.cos(np.radians(el))
    if not airless:
        el = el + refraction(el)
    return np.degrees(np.arctan2(east, north)) % 360, el


def overhead(t: float) -> tuple[float, float]:
    """Latitude and longitude of the place where the sun is straight above."""
    dec, gha, _ = _equator(np.array(t))
    return float(dec), float((180 - gha) % 360 - 180)


def turn(a: Arr | float, b: Arr | float) -> Arr:
    """Difference of two directions, -180 to 180."""
    return (np.asarray(a) - b + 180) % 360 - 180


# ---------------------------------------------------------------- clocks

def zone(name: str) -> ZoneInfo:
    try:
        return ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError, OSError) as exc:
        raise SunError(f"Unknown timezone: {name}") from exc


def check_place(lat: float, lon: float) -> None:
    if not (math.isfinite(lat) and math.isfinite(lon) and -90 <= lat <= 90 and -180 <= lon <= 180):
        raise SunError("Latitude must be between -90 and 90, longitude between -180 and 180")


def _year(d: date) -> None:
    if not YEARS[0] <= d.year < YEARS[1]:
        raise SunError(f"Dates from {YEARS[0]} to {YEARS[1] - 1} can be used")


def to_utc(day: date, clock: time, tz: str) -> tuple[float, str]:
    """UTC seconds of a clock time, and a note when the clocks were changed at that moment."""
    _year(day)
    z = zone(tz)
    first = datetime.combine(day, clock.replace(tzinfo=None), z)
    second = first.replace(fold=1)
    note = ""
    if first.utcoffset() != second.utcoffset():
        there = first.astimezone(UTC).astimezone(z).replace(tzinfo=None) == first.replace(tzinfo=None)
        note = ("The clocks were set back that night, so this time came twice. The first one is used." if there
                else "The clocks were set forward that night, so this time did not exist there.")
    return first.timestamp(), note


def _local(t: float, z: ZoneInfo) -> str:
    return datetime.fromtimestamp(round(t), UTC).astimezone(z).isoformat(timespec="seconds")


@lru_cache(maxsize=1)
def _cities() -> list[tuple[str, float, float]]:
    out = []
    text = resources.files("tzdata").joinpath("zoneinfo/zone.tab").read_text(encoding="utf-8")
    for line in text.splitlines():
        if line.startswith("#") or line.count("\t") < 2:
            continue
        _, where, name = line.split("\t")[:3]
        cut = max(where.rfind("+"), where.rfind("-"))

        def deg(s: str, head: int) -> float:
            v, rest = float(s[1:1 + head]), s[1 + head:]
            v += float(rest[:2]) / 60 + (float(rest[2:4]) / 3600 if len(rest) > 2 else 0)
            return -v if s[0] == "-" else v

        out.append((name, deg(where[:cut], 2), deg(where[cut:], 3)))
    return out


def guess_zone(lat: float, lon: float) -> dict[str, Any]:
    """The timezone of the nearest city in the timezone list. Close to a border this can be the wrong country."""
    check_place(lat, lon)
    a = math.radians(lat)

    def far(c: tuple[str, float, float]) -> float:
        b, dl = math.radians(c[1]), math.radians(c[2] - lon)
        return math.acos(max(-1.0, min(1.0, math.sin(a) * math.sin(b) + math.cos(a) * math.cos(b) * math.cos(dl))))

    best = min(_cities(), key=far)
    return {"zone": best[0], "city": best[0].split("/")[-1].replace("_", " "), "km": round(far(best) * 6371)}


# ---------------------------------------------------------------- one day

def _cross(t: Arr, v: Arr, level: float) -> list[tuple[float, bool]]:
    """Moments where a sampled curve passes a level, and whether it was rising."""
    s = v - level
    at = np.nonzero((s[:-1] < 0) != (s[1:] < 0))[0]
    return [(float(t[i] - s[i] * (t[i + 1] - t[i]) / (s[i + 1] - s[i])), bool(s[i] < 0)) for i in at]


def _day(day: date, tz: str) -> tuple[ZoneInfo, float, float]:
    _year(day)
    z = zone(tz)
    start = datetime.combine(day, time(), z).timestamp()
    return z, start, datetime.combine(day + timedelta(days=1), time(), z).timestamp()


def day(lat: float, lon: float, on: date, clock: time, tz: str) -> dict[str, Any]:
    """Everything about one day at one place: the sun now, its path, rise, set and highest point."""
    check_place(lat, lon)
    now, note = to_utc(on, clock, tz)
    z, start, end = _day(on, tz)
    az, el = position(now, lat, lon)
    grid = np.arange(start, end + 1, 60.0)
    gaz, gel = position(grid, lat, lon)
    # rise and set: the upper edge of the sun touches a flat horizon (0.8333° below, refraction included)
    _, bare = position(grid, lat, lon, airless=True)
    marks = _cross(grid, bare, -0.8333)
    top = int(np.argmax(gel))
    lat0, lon0 = overhead(now)
    warn = [note] if note else []
    if not marks:
        warn.append("The sun does not set on this day." if bare.max() > 0 else "The sun does not rise on this day.")
    height = float(el)
    return {
        "utc": datetime.fromtimestamp(now, UTC).isoformat(timespec="seconds"), "local": _local(now, z),
        "azimuth": round(float(az), 3), "elevation": round(height, 3),
        "shadow_direction": round((float(az) + 180) % 360, 3) if height > 0 else None,
        "shadow_ratio": round(1 / math.tan(math.radians(height)), 4) if 0.05 < height < 89.99 else None,
        "rise": [_local(t, z) for t, up in marks if up], "set": [_local(t, z) for t, up in marks if not up],
        "highest": {"local": _local(float(grid[top]), z), "elevation": round(float(gel[top]), 2),
                    "azimuth": round(float(gaz[top]), 2)},
        "path": [{"local": _local(float(grid[i]), z), "azimuth": round(float(gaz[i]), 2),
                  "elevation": round(float(gel[i]), 2)} for i in range(0, len(grid), 10)],
        "overhead": {"lat": round(lat0, 4), "lon": round(lon0, 4)}, "warnings": warn, "method": METHOD,
    }


# ---------------------------------------------------------------- what a shadow allows

@dataclass(frozen=True)
class Shadow:
    """What was measured: the height of the sun and/or its direction, each with a range."""

    low: float | None = None
    high: float | None = None
    height: float | None = None
    direction: float | None = None  # of the sun, not of the shadow
    spread: float = 0.0

    def off(self, az: Arr, el: Arr) -> Arr:
        """How far a sun position is outside the measurement, in degrees; zero or less is inside."""
        out = -np.asarray(el, dtype=float)
        if self.low is not None and self.high is not None:
            out = np.maximum(out, np.maximum(self.low - el, el - self.high))
        if self.direction is not None:
            out = np.maximum(out, (np.abs(turn(az, self.direction)) - self.spread) * np.cos(np.radians(el)))
        return out

    def miss(self, az: Arr, el: Arr) -> Arr:
        """Distance to the best value, each part counted in its own range. Used to pick the best moment."""
        out = np.zeros(np.shape(el))
        if self.height is not None and self.low is not None and self.high is not None:
            out = out + ((el - self.height) / max((self.high - self.low) / 2, 1e-6)) ** 2
        if self.direction is not None:
            out = out + (turn(az, self.direction) / max(self.spread, 1e-6)) ** 2
        return out


def shadow_from(values: dict[str, Any]) -> Shadow:
    """Checks what the user typed or measured. ``error_pct`` is for each length, ``*_error`` are degrees."""
    low = high = height = direction = None
    spread = 0.0
    if values.get("object") is not None and values.get("shadow") is not None:
        o, s, pct = float(values["object"]), float(values["shadow"]), float(values.get("error_pct") or 0) / 100
        if not (0 < o < 1e6 and 0 < s < 1e6):
            raise SunError("The height and the shadow must be longer than zero")
        if not 0.001 <= pct <= 0.5:
            raise SunError("The error of the lengths must be between 0.1 % and 50 %")
        height = math.degrees(math.atan2(o, s))
        low = math.degrees(math.atan2(o * (1 - pct), s * (1 + pct)))
        high = math.degrees(math.atan2(o * (1 + pct), s * (1 - pct)))
    elif values.get("sun_height") is not None:
        height = float(values["sun_height"])
        low = float(values["low"]) if values.get("low") is not None else height - float(values.get("height_error") or 1)
        high = (float(values["high"]) if values.get("high") is not None
                else height + float(values.get("height_error") or 1))
        if not 0 < height < 90 or not low <= height <= high:
            raise SunError("The height of the sun must be between 0° and 90°")
        low, high = min(low, height - 0.01), max(high, height + 0.01)
    if values.get("shadow_direction") is not None:
        direction = (float(values["shadow_direction"]) + 180) % 360
        spread = float(values.get("direction_error") or 5)
        if not 0.1 <= spread <= 90:
            raise SunError("The error of the direction must be between 0.1° and 90°")
    if height is None and direction is None:
        raise SunError("Give the length of the object and its shadow, or the direction of the shadow")
    return Shadow(None if low is None else max(0.0, low), None if high is None else min(90.0, high),
                  height, direction, spread)


def describe(s: Shadow) -> dict[str, Any]:
    return {"height": None if s.height is None else round(s.height, 2),
            "low": None if s.low is None else round(s.low, 2), "high": None if s.high is None else round(s.high, 2),
            "sun_direction": None if s.direction is None else round(s.direction, 1),
            "direction_error": s.spread if s.direction is not None else None}


def _spans(x: Arr, off: Arr) -> list[tuple[float, float]]:
    """Stretches of ``x`` where ``off`` is zero or less, with the ends between two samples."""
    ins = off <= 0
    out: list[tuple[float, float]] = []
    edges = np.nonzero(ins[:-1] != ins[1:])[0]
    cuts = [float(x[i] + (x[i + 1] - x[i]) * off[i] / (off[i] - off[i + 1])) for i in edges]
    if ins[0]:
        cuts.insert(0, float(x[0]))
    if ins[-1]:
        cuts.append(float(x[-1]))
    for a, b in zip(cuts[::2], cuts[1::2], strict=True):
        out.append((a, b))
    return out


def _closer(x: Arr, off: Arr, reach: float) -> Arr:
    """Extra samples around the moments that come within ``reach`` degrees of fitting without doing so."""
    low = np.nonzero((off[1:-1] > 0) & (off[1:-1] < reach) & (off[1:-1] <= off[:-2]) & (off[1:-1] <= off[2:]))[0] + 1
    return np.concatenate([np.linspace(x[i - 1], x[i + 1], 401) for i in low]) if len(low) else np.empty(0)


def times(lat: float, lon: float, s: Shadow, first: date, last: date, tz: str) -> dict[str, Any]:
    """When the sun stood like that at a known place: exact for one day, a calendar for many."""
    check_place(lat, lon)
    if last < first:
        raise SunError("The last day is before the first day")
    n = (last - first).days + 1
    if n > MAX_DAYS:
        raise SunError("Look at one year at a time")
    if n == 1:
        z, start, end = _day(first, tz)
        t = np.arange(start, end + 1, 10.0)
        # a very small range could fall between two samples: look closer where the sun comes near it
        t = np.union1d(t, _closer(t, s.off(*position(t, lat, lon)), 0.05))
        az, el = position(t, lat, lon)
        found = []
        for a, b in _spans(t, s.off(az, el)):
            fine = np.arange(a, b + 0.5, 1.0) if b - a < 43200 else np.linspace(a, b, 43200)
            best = float(fine[int(np.argmin(s.miss(*position(fine, lat, lon))))])
            baz, bel = position(best, lat, lon)
            found.append({"from": _local(a, z), "to": _local(b, z), "best": _local(best, z),
                          "minutes": round((b - a) / 60, 1), "azimuth": round(float(baz), 1),
                          "elevation": round(float(bel), 1), "morning": bool(turn(baz, 180) < 0)})
        near = None
        if not found:
            i = int(np.argmin(s.off(az, el)))
            near = {"local": _local(float(t[i]), z), "azimuth": round(float(az[i]), 1),
                    "elevation": round(float(el[i]), 1), "highest": round(float(el.max()), 1)}
        return {"kind": "day", "times": found, "nearest": near, "shadow": describe(s), "method": METHOD,
                "caveats": CAVEATS}
    _year(first)
    _year(last)
    z = zone(tz)
    dates = [first + timedelta(days=i) for i in range(n)]
    # the offset at noon holds for the whole day; on the two days a year when clocks change, only the night is off
    base = np.array([datetime.combine(d, time(12), z).timestamp() - 43200 for d in dates])
    minute = np.arange(0, 1441, 2.0)
    az, el = position(base[:, None] + minute[None, :] * 60, lat, lon)
    off = s.off(az, el)
    more = [_closer(minute, row, 0.6) for row in off]  # as for one day
    owner = np.repeat(np.arange(n), [len(m) for m in more])
    extra = np.concatenate(more)
    off_extra = s.off(*position(base[owner] + extra * 60, lat, lon)) if len(extra) else extra
    days = []
    for i, d in enumerate(dates):
        mine = owner == i
        at, first_of = np.unique(np.concatenate([minute, extra[mine]]), return_index=True)
        fit = np.concatenate([off[i], off_extra[mine]])[first_of]
        light = _spans(minute, -(el[i] + 0.2667))  # the upper edge of the sun, seen through the air
        days.append({"date": d.isoformat(), "spans": [[round(a, 1), round(b, 1)] for a, b in _spans(at, fit)],
                     "light": [[round(a, 1), round(b, 1)] for a, b in light]})
    return {"kind": "days", "days": days, "possible": sum(1 for d in days if d["spans"]), "shadow": describe(s),
            "method": METHOD, "caveats": CAVEATS}


# ---------------------------------------------------------------- where on Earth

def _air(apparent: float) -> float:
    """The height without air for a height as seen."""
    h = apparent
    for _ in range(8):
        h = apparent - float(refraction(h))
    return h


def _away(lat0: float, lon0: float, bearing: Arr, dist: Arr) -> tuple[Arr, Arr]:
    p, b, d = math.radians(lat0), np.radians(bearing), np.radians(dist)
    sin2 = np.clip(math.sin(p) * np.cos(d) + math.cos(p) * np.sin(d) * np.cos(b), -1, 1)
    lat = np.arcsin(sin2)
    dl = np.arctan2(np.sin(b) * np.sin(d) * math.cos(p), np.cos(d) - math.sin(p) * sin2)
    return np.degrees(lat), lon0 + np.degrees(dl)


def _steps(a: float, b: float, by_pole: bool) -> Arr:
    """Bearings from ``a`` to ``b`` in small steps, finer beside north and south on circles that pass a pole."""
    even = np.linspace(a, b, max(3, int((b - a) / 1.5) + 2))
    if not by_pole:
        return even
    fine = np.geomspace(0.005, 4, 24)
    close = np.concatenate([p + q * fine for p in (0, 180) for q in (-1, 1)])
    return np.union1d(even, close[(close > a) & (close < b)])


def _ring(lats: Arr, lons: Arr) -> list[list[float]]:
    """A closed outline whose longitudes run on over the date line. Around a pole it follows the edge of the map."""
    lon = np.degrees(np.unwrap(np.radians(np.append(lons, lons[0]))))
    pts = [[round(float(x), 5), round(float(y), 5)] for x, y in zip(lon, np.append(lats, lats[0]), strict=True)]
    if abs(lon[-1] - lon[0]) > 180:  # the pole is inside
        pole = 90.0 if lats.mean() > 0 else -90.0
        pts += [[pts[-1][0], pole], [pts[0][0], pole], pts[0]]
    shift = 360 * round(float(lon.mean()) / 360)
    return [[x - shift, y] for x, y in pts]


def places(s: Shadow, t: float) -> dict[str, Any]:
    """The part of the Earth where the sun stood like that at a known moment, as a shaded band.

    Every place with the same sun height lies on a circle around the place where the sun is overhead. The band between
    two circles is walked in bearing and distance; with a direction only the fitting stretches of it remain.
    """
    lat0, lon0 = overhead(t)
    near = 90 - _air(s.high if s.high is not None else 90.0)
    far = 90 - _air(s.low if s.low is not None else 0.0)
    near, far = max(near, 0.01), min(max(far, near + 0.02), 90.7)
    polygons: list[list[list[list[float]]]] = []

    # The poles lie exactly north (0°) and south (180°) of the place under the sun. No edge of a piece may run
    # through one, because the longitude jumps there: pieces are cut beside them, and circles pass them at 0.02°.
    poles = (90 - lat0, 90 + lat0)
    for pole in poles:
        near = pole + 0.02 if abs(near - pole) < 0.02 else near
        far = pole + 0.02 if abs(far - pole) < 0.02 else far

    def cell(d0: float, d1: float, a: tuple[float, float], b: tuple[float, float]) -> None:
        """One piece between two distances: stretch ``a`` of bearings at ``d0``, stretch ``b`` at ``d1``."""
        up = np.linspace(0, 1, max(2, int((d1 - d0) / 1.0) + 2))[1:-1]
        b0, b1 = (_steps(*x, min(abs(d - p) for p in poles) < 4) for x, d in ((a, d0), (b, d1)))
        b1 = b1[::-1]
        brg = np.concatenate([b0, a[1] + (b[1] - a[1]) * up, b1, (a[0] + (b[0] - a[0]) * up)[::-1]])
        dist = np.concatenate([np.full(len(b0), d0), d0 + (d1 - d0) * up, np.full(len(b1), d1),
                               (d0 + (d1 - d0) * up)[::-1]])
        polygons.append([_ring(*_away(lat0, lon0, brg, dist))])

    if s.direction is None:
        for a in range(-5, 355, 10):
            cell(near, far, (a, a + 10), (a, a + 10))
    else:
        dist = np.linspace(near, far, max(2, min(181, int((far - near) / 0.5) + 2)))
        for pole in poles:  # beside a pole the compass turns quickly, so the steps get finer there
            dist = dist[np.abs(dist - pole) > 0.02]
            close = pole + np.concatenate([-np.geomspace(3, 0.02, 24), np.geomspace(0.02, 3, 24)])
            dist = np.union1d(dist, close[(close > near) & (close < far)])
        fine = np.geomspace(0.001, 3, 120)
        brg = np.union1d(np.arange(-90, 270.01, 0.1), np.concatenate([-fine, fine, 180 - fine, 180 + fine]))
        edges: list[list[tuple[float, float]]] = []
        for d in dist:
            la, lo = _away(lat0, lon0, brg, np.full(len(brg), d))
            edges.append(_spans(brg, np.abs(turn(_bearing(la, lo, lat0, lon0), s.direction)) - s.spread))
        for i in range(len(dist) - 1):
            for one in edges[i]:
                for two in edges[i + 1]:
                    if min(one[1], two[1]) <= max(one[0], two[0]) - 2:
                        continue
                    d0, d1 = float(dist[i]), float(dist[i + 1])
                    over = next((q for p, q in zip(poles, (0, 180), strict=True) if d0 < p < d1), None)
                    if over is None:
                        cell(d0, d1, one, two)
                        continue
                    # the pole itself is between the two circles: one piece on each side of it
                    for b0, b1 in ((-90.0, over - 0.02), (over + 0.02, 270.0)):
                        cut = [(max(x[0], b0), min(x[1], b1)) for x in (one, two)]
                        if all(x[0] < x[1] for x in cut):
                            cell(d0, d1, *cut)
    return {"band": {"type": "MultiPolygon", "coordinates": polygons}, "width_km": round((far - near) * 111.2),
            "radius_km": round((near + far) / 2 * 111.2), "overhead": {"lat": round(lat0, 4), "lon": round(lon0, 4)},
            "utc": datetime.fromtimestamp(t, UTC).isoformat(timespec="seconds"), "shadow": describe(s),
            "empty": not polygons, "method": METHOD, "caveats": CAVEATS}


def _bearing(la: Arr, lo: Arr, lat0: float, lon0: float) -> Arr:
    p, q, dl = np.radians(la), math.radians(lat0), np.radians(lon0 - lo)
    return np.degrees(np.arctan2(np.sin(dl) * math.cos(q),
                                 np.cos(p) * math.sin(q) - np.sin(p) * math.cos(q) * np.cos(dl))) % 360


def fits(s: Shadow, t: float, lat: float, lon: float) -> dict[str, Any]:
    """Does one place fit the measurement at that moment?"""
    check_place(lat, lon)
    az, el = position(t, lat, lon)
    return {"fits": bool(s.off(az, el) <= 0), "azimuth": round(float(az), 1), "elevation": round(float(el), 1),
            "off_deg": round(max(0.0, float(s.off(az, el))), 1)}


# ---------------------------------------------------------------- measured on a photo

XY = Sequence[float]


def _solve(base: Arr, top: Arr | None, tip: Arr, horizon: Arr | None,
           focal: float) -> tuple[float, float, float] | None:
    """Height of the sun, direction of the shadow from the view direction, and how far the object leans (degrees)."""

    def ray(p: Arr) -> Arr:
        return np.array([p[0], p[1], focal])

    up = np.array([0.0, -1.0, 0.0])
    if horizon is not None:
        n = np.cross(ray(horizon[0]), ray(horizon[1]))
        size = float(np.linalg.norm(n))
        if size == 0:
            return None
        up = n / size * (-1 if n[1] > 0 else 1)
    b, t = ray(base), ray(tip)
    if b @ up > -1e-3 * focal or t @ up > -1e-3 * focal:
        return None  # on or over the horizon: not on the ground
    foot, end = b / -(b @ up), t / -(t @ up)
    along = end - foot
    length = float(np.linalg.norm(along))
    if length == 0:
        return None
    forward = np.array([0.0, 0.0, 1.0])
    forward = forward - (forward @ up) * up
    right = np.cross(forward, up)
    direction = math.degrees(math.atan2(float(along @ right), float(along @ forward)))
    if top is None:
        return math.nan, direction, 0.0
    r = ray(top)
    r = r / np.linalg.norm(r)
    (h, dist), *_ = np.linalg.lstsq(np.stack([up, -r], axis=1), -foot, rcond=None)
    if h <= 0 or dist <= 0:
        return None
    lean = math.degrees(math.atan2(float(np.linalg.norm(foot + h * up - dist * r)), float(h)))
    return math.degrees(math.atan2(float(h), length)), direction, lean


def measure(width: int, height: int, fov: float, fov_error_pct: float, base: XY, top: XY | None, tip: XY,
            horizon: Sequence[XY] | None, click_px: float, heading: float | None,
            heading_error: float) -> dict[str, Any]:
    """Sun height and shadow direction from points marked on a photo. Points are 0..1 of width and height.

    A pinhole camera over flat ground: the foot and the end of the shadow are put on the ground, the top straight above
    the foot. The range comes from moving every point, the horizon and the view angle within their error 600 times.
    """
    if not 3 <= fov <= 150:
        raise SunError("The view angle must be between 3° and 150°")
    size = np.array([width, height], dtype=float)

    def px(p: XY) -> Arr:
        q = np.asarray(p, dtype=float)
        if q.shape != (2,) or not np.isfinite(q).all() or (np.abs(q) > 5).any():
            raise SunError("Mark the points on the picture")
        return (q - 0.5) * size

    b, e = px(base), px(tip)
    o = px(top) if top is not None else None
    line = np.stack([px(p) for p in horizon]) if horizon is not None else None
    if line is not None and np.linalg.norm(line[1] - line[0]) < 0.05 * width:
        raise SunError("Draw the horizon line longer")

    def focal(f: float) -> float:
        return width / 2 / math.tan(math.radians(f) / 2)

    middle = _solve(b, o, e, line, focal(fov))
    if middle is None:
        raise SunError("These points do not fit: the foot and the end of the shadow must lie on the ground, below the "
                       "horizon, and the top above the foot")
    rng = np.random.default_rng(7)
    got = []
    # without a marked horizon the camera may have been tilted a few degrees up, down or sideways
    guess = np.array([[-width / 2, 0.0], [width / 2, 0.0]]) if line is None else line
    loose = focal(fov) * math.tan(math.radians(3)) if line is None else max(click_px, 0.5)
    for _ in range(600):
        def jig(p: Arr, by: float = max(click_px, 0.5)) -> Arr:
            return p + rng.uniform(-by, by, p.shape)

        moved = guess + np.array([[0, rng.uniform(-loose, loose)], [0, rng.uniform(-loose, loose)]])
        if line is None:
            moved = guess + np.array([0, rng.uniform(-loose, loose)]) + np.array([[0, 1], [0, -1]]) * (
                width / 2 * math.tan(math.radians(rng.uniform(-1.5, 1.5))))
        f = min(150.0, fov * (1 + rng.uniform(-fov_error_pct, fov_error_pct) / 100))
        one = _solve(jig(b), jig(o) if o is not None else None, jig(e), moved, focal(f))
        if one:
            got.append(one)
    if len(got) < 300:
        raise SunError("The points lie too close to the horizon to measure. Use an object that is nearer.")
    a = np.array(got)
    turned = turn(a[:, 1], middle[1])
    spread = max(0.1, float(np.percentile(np.abs(turned), 95)))
    out: dict[str, Any] = {
        "relative_direction": round(float(turn(middle[1], 0.0)), 2), "direction_error": round(spread, 2),
        "method": "Pinhole camera over flat ground; range: 95 % of 600 repeats with every point, the horizon and the "
                  "view angle moved within their error", "warnings": []}
    if o is not None:
        low, high = np.percentile(a[:, 0], [2.5, 97.5])
        out |= {"sun_height": round(middle[0], 2), "low": round(min(float(low), middle[0]), 2),
                "high": round(max(float(high), middle[0]), 2)}
        if middle[2] > 4:
            out["warnings"].append(f"The top is not straight above the foot ({middle[2]:.0f}° off). Check the points, "
                                   "or draw the horizon if the photo is tilted.")
    if heading is not None:
        out["shadow_direction"] = round((heading + middle[1]) % 360, 2)
        out["direction_error"] = round(math.hypot(spread, heading_error), 2)
    if line is None:
        out["warnings"].append("No horizon was drawn, so the camera is taken as level, give or take 3°.")
    return out
