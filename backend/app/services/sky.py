"""The sky over a place on a day (SPEC §21): a satellite picture and the weather hour by hour.

Both come from NASA, which lets anybody use them. Only the place, rounded to a tenth of a degree (about 11 km), and the
day are sent. The weather is a calculation for a square of about 50 km, not a measurement in the street.
"""

from __future__ import annotations

import io
import json
import math
import os
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any
from urllib.parse import urlencode

import numpy as np
from PIL import Image

from app.core.config import app_home
from app.services import sun

WEATHER = "https://power.larc.nasa.gov/api/temporal/hourly/point"
PICTURES = "https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi"
FIELDS = {"T2M": "temp", "RH2M": "humidity", "WS10M": "wind", "WD10M": "wind_from", "PRECTOTCORR": "rain",
          "CLOUD_AMT": "cloud"}
FIRST_WEATHER = date(2001, 1, 1)
# key: (name, layer, first day, what time it passes)
SATELLITES = {
    "terra": ("Terra", "MODIS_Terra_CorrectedReflectance_TrueColor", date(2000, 2, 24), "about 10:30 local sun time"),
    "aqua": ("Aqua", "MODIS_Aqua_CorrectedReflectance_TrueColor", date(2002, 7, 4), "about 13:30 local sun time"),
    "viirs": ("Suomi NPP", "VIIRS_SNPP_CorrectedReflectance_TrueColor", date(2015, 11, 24),
              "about 13:30 local sun time"),
}
LONGEST_SEARCH = 366


class SkyError(ValueError):
    pass


def near(v: float) -> float:
    return round(v, 1)


def _get(url: str, what: str, most: int) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "Trace desktop app"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:  # noqa: S310 - fixed https address or the test server
            return bytes(r.read(most))
    except urllib.error.HTTPError as exc:
        if exc.code in (400, 404, 422):
            raise SkyError(f"NASA has no {what} for this place and day") from exc
        raise SkyError(f"NASA's server did not answer (code {exc.code}). Try again in a minute.") from exc
    except OSError as exc:
        raise SkyError(f"The {what} could not be loaded. Check the internet connection.") from exc


def _store() -> Path:
    d = app_home() / "tiles" / "sky"
    d.mkdir(parents=True, exist_ok=True)
    return d


# ---------------------------------------------------------------- weather

_lock = threading.Lock()
_kept: dict[str, tuple[float, dict[str, dict[str, float]]]] = {}  # when it was asked, and the answer
KEEP_S = 1800  # NASA adds missing days later, so an answer is not kept for ever


def _hours(lat: float, lon: float, a: date, b: date) -> dict[datetime, dict[str, float | None]]:
    """Every hour in UTC. Hours without data are left out."""
    a = max(a, FIRST_WEATHER)
    q = {"parameters": ",".join(FIELDS), "community": "RE", "longitude": near(lon), "latitude": near(lat),
         "start": f"{a:%Y%m%d}", "end": f"{b:%Y%m%d}", "format": "JSON", "time-standard": "UTC"}
    url = f"{os.environ.get('TRACE_WEATHER_URL') or WEATHER}?{urlencode(q)}"
    with _lock:
        when, got = _kept.get(url, (0.0, {}))
        if not got or time.monotonic() - when > KEEP_S:
            try:
                got = json.loads(_get(url, "weather", 60_000_000))["properties"]["parameter"]
            except (ValueError, KeyError, TypeError) as exc:
                raise SkyError("NASA's weather server gave an answer that Trace cannot read") from exc
            if len(_kept) > 20:
                _kept.clear()
            _kept[url] = (time.monotonic(), got)
    out: dict[datetime, dict[str, float | None]] = {}
    for stamp in got.get("T2M", {}):
        at = datetime.strptime(stamp, "%Y%m%d%H").replace(tzinfo=UTC)
        row = {name: (v if (v := got.get(key, {}).get(stamp)) is not None and v > -900 else None)
               for key, name in FIELDS.items()}
        if any(v is not None for v in row.values()):
            out[at] = row
    return out


def _check(lat: float, lon: float, day: date, first: date) -> None:
    sun.check_place(lat, lon)
    if day > datetime.now(UTC).date() + timedelta(days=1):
        raise SkyError("This day has not happened yet")
    if day < first:
        raise SkyError(f"The data starts on {first.day} {first:%B %Y}")


def day(lat: float, lon: float, on: date) -> dict[str, Any]:
    """The weather of one day, by the clock of the place."""
    _check(lat, lon, on, FIRST_WEATHER)
    at = sun.guess_zone(lat, lon)
    tz = sun.zone(at["zone"])
    last = min(on + timedelta(days=1), datetime.now(UTC).date())
    rows = sorted(_hours(lat, lon, on - timedelta(days=1), last).items())
    hours = [{"hour": f"{local:%H:%M}", **row} for t, row in rows
             if (local := t.astimezone(tz)).date() == on]
    if not hours:
        raise SkyError("NASA has no weather for this day yet. It usually arrives a few days later, sometimes weeks.")
    return {"lat": near(lat), "lon": near(lon), "date": on.isoformat(), "zone": at["zone"], "city": at["city"],
            "hours": hours, "summary": _summary(hours),
            "method": "NASA POWER, calculated hour by hour for a square of about 50 km. An indicator: a shower in one "
                      "street can be missing here, and hills and coasts differ from their surroundings."}


def _span(hours: list[str]) -> str:
    return f"at {hours[0]}" if len(hours) == 1 else f"between {hours[0]} and {hours[-1]}"


def _summary(hours: list[dict[str, Any]]) -> list[str]:
    out = []
    temp = [h["temp"] for h in hours if h["temp"] is not None]
    if temp:
        out.append(f"{min(temp):.0f} to {max(temp):.0f} °C")
    known = [h for h in hours if h["rain"] is not None]
    wet = [h["hour"] for h in known if h["rain"] >= WET]
    total = sum(h["rain"] for h in known)
    cold = temp and max(temp) <= 1
    if wet:
        out.append(f"{'Snow or rain' if cold else 'Rain'} in {len(wet)} of {len(known)} hours, {_span(wet)}, "
                   f"{total:.1f} mm in all")
    elif len(known) >= 23:  # 23 on the day the clocks go forward
        out.append("No rain")
    else:
        out.append(f"No rain in the {len(known)} hours that NASA has so far" if known else "No data about rain yet")
    light = [h["cloud"] for h in hours if h["cloud"] is not None and "06:00" <= h["hour"] <= "18:00"]
    if light:
        mean = sum(light) / len(light)
        out.append("Mostly clear by day" if mean < 30 else "Mostly cloudy by day" if mean > 70 else "Some cloud by day")
    windy = max((h for h in hours if h["wind"] is not None), key=lambda h: h["wind"], default=None)
    if windy:
        out.append(f"Strongest wind {windy['wind'] * 3.6:.0f} km/h at {windy['hour']}"
                   + (f", from the {compass(windy['wind_from'])}" if windy["wind_from"] is not None else ""))
    return out


def compass(deg: float) -> str:
    names = ("north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west")
    return names[round(deg % 360 / 45) % 8]


# ---------------------------------------------------------------- which day looked like this?

WET = 0.1  # mm in an hour
TESTS: dict[str, Callable[[dict[str, Any]], bool | None]] = {
    "clear": lambda h: None if h["cloud"] is None else h["cloud"] <= 35,
    "cloudy": lambda h: None if h["cloud"] is None else h["cloud"] >= 65,
    "rain": lambda h: None if h["rain"] is None else h["rain"] >= WET,
    "dry": lambda h: None if h["rain"] is None else h["rain"] < WET,
}


def days(lat: float, lon: float, a: date, b: date, hour_from: int, hour_to: int, sky: str = "", rain: str = "",
         wind_from: float | None = None, temp_min: float | None = None, temp_max: float | None = None,
         ) -> dict[str, Any]:
    """Which days had such weather in these hours. A day fits when at least half of its hours do."""
    _check(lat, lon, a, FIRST_WEATHER)
    if b < a:
        raise SkyError("The last day is before the first one")
    if (b - a).days >= LONGEST_SEARCH:
        raise SkyError("Search at most one year at a time")
    if hour_to < hour_from:
        raise SkyError("The last hour is before the first one")
    tests = [TESTS[k] for k in (sky, rain) if k]
    if wind_from is not None:
        want = float(wind_from)
        tests.append(lambda h: None if h["wind_from"] is None or h["wind"] is None else
                     h["wind"] >= 1.5 and abs((h["wind_from"] - want + 180) % 360 - 180) <= 35)
    if temp_min is not None or temp_max is not None:
        low, high = temp_min if temp_min is not None else -99.0, temp_max if temp_max is not None else 99.0
        if low > high:
            raise SkyError("The lowest temperature is above the highest one")
        tests.append(lambda h: None if h["temp"] is None else low <= h["temp"] <= high)
    if not tests:
        raise SkyError("Say what the weather was like first")
    at = sun.guess_zone(lat, lon)
    tz = sun.zone(at["zone"])
    today = datetime.now(UTC).date()
    by_day: dict[date, list[dict[str, Any]]] = {}
    for t, row in sorted(_hours(lat, lon, a - timedelta(days=1), min(b + timedelta(days=1), today)).items()):
        local = t.astimezone(tz)
        if a <= local.date() <= b and hour_from <= local.hour <= hour_to:
            by_day.setdefault(local.date(), []).append(row)
    out: list[dict[str, Any]] = []
    judged = 0
    for d, rows in by_day.items():
        shares = []
        for test in tests:
            said = [x for r in rows if (x := test(r)) is not None]
            if not said:
                break
            shares.append(sum(said) / len(said))
        else:
            judged += 1
            if min(shares) >= 0.5:
                mean = {k: _mean([r[k] for r in rows]) for k in ("temp", "cloud", "wind")}
                out.append({"date": d.isoformat(), "fit": round(sum(shares) / len(shares), 2),
                            "rain": round(sum(r["rain"] or 0 for r in rows), 1), **mean, "wind_from": _wind(rows)})
    out.sort(key=lambda x: (-x["fit"], x["date"]))
    return {"zone": at["zone"], "days": out, "looked_at": judged, "asked": (b - a).days + 1}


def _mean(v: list[float | None]) -> float | None:
    good = [x for x in v if x is not None]
    return round(sum(good) / len(good), 1) if good else None


def _wind(rows: list[dict[str, Any]]) -> float | None:
    x = y = 0.0
    for r in rows:
        if r["wind_from"] is not None and r["wind"] is not None:
            x += r["wind"] * math.sin(math.radians(r["wind_from"]))
            y += r["wind"] * math.cos(math.radians(r["wind_from"]))
    return round(math.degrees(math.atan2(x, y)) % 360) if x or y else None


# ---------------------------------------------------------------- satellite picture

SIDE = 900


def picture(lat: float, lon: float, on: date, satellite: str, wide: float) -> tuple[bytes, list[float]]:
    """A JPEG with north up, and its edges as south, west, north, east. ``wide`` is in degrees of latitude."""
    if satellite not in SATELLITES:
        raise SkyError("Trace does not know this satellite")
    name, layer, first, _ = SATELLITES[satellite]
    _check(lat, lon, on, first)
    if abs(lat) > 80:
        raise SkyError("This is too near to the pole for a useful picture")
    h = min(20.0, max(0.5, wide)) / 2
    w = h / math.cos(math.radians(near(lat)))
    south, north = max(-90.0, near(lat) - h), min(90.0, near(lat) + h)
    west, east = near(lon) - w, near(lon) + w
    if west < -180 or east > 180:
        raise SkyError("The picture would cross the date line. Choose a smaller part.")
    box = [round(v, 4) for v in (south, west, north, east)]
    q = {"SERVICE": "WMS", "REQUEST": "GetMap", "VERSION": "1.3.0", "LAYERS": layer, "STYLES": "", "CRS": "EPSG:4326",
         "BBOX": ",".join(str(v) for v in box), "WIDTH": SIDE, "HEIGHT": SIDE, "TIME": on.isoformat(),
         "FORMAT": "image/jpeg"}
    kept = _store() / f"{satellite}-{on:%Y%m%d}-{'_'.join(str(v) for v in box)}.jpg"
    if kept.exists():
        return kept.read_bytes(), box
    data = _get(f"{os.environ.get('TRACE_SKY_URL') or PICTURES}?{urlencode(q)}", "satellite picture", 20_000_000)
    try:
        with Image.open(io.BytesIO(data), formats=["JPEG", "PNG"]) as im:
            seen = float((np.asarray(im.convert("L")) > 6).mean())
    except (OSError, ValueError) as exc:
        raise SkyError("NASA's picture server gave an answer that is not a picture") from exc
    if seen < 0.03:
        raise SkyError(f"{name} has no picture of this place on this day. Try another satellite or the day before.")
    if (datetime.now(UTC).date() - on).days > 2:  # newer pictures can still be completed
        part = kept.with_suffix(".part")
        part.write_bytes(data)
        part.replace(kept)
    return data, box
