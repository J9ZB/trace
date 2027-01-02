"""One position in every common form: degrees, UTM, the military grid (MGRS) and a plus code. Nothing is asked online.

The formulas are Krüger's series for the transverse Mercator projection on WGS 84; to the fourth term they are exact to
far below a millimetre inside a zone.
"""

from __future__ import annotations

import math
import re
from typing import Any

from app.services import places

A = 6378137.0
F = 1 / 298.257223563
N = F / (2 - F)
R = A / (1 + N) * (1 + N**2 / 4 + N**4 / 64)
ALPHA = (N / 2 - 2 * N**2 / 3 + 5 * N**3 / 16, 13 * N**2 / 48 - 3 * N**3 / 5, 61 * N**3 / 240)
BETA = (N / 2 - 2 * N**2 / 3 + 37 * N**3 / 96, N**2 / 48 + N**3 / 15, 17 * N**3 / 480)
DELTA = (2 * N - 2 * N**2 / 3 - 2 * N**3, 7 * N**2 / 3 - 8 * N**3 / 5, 56 * N**3 / 15)
K0 = 0.9996
BANDS = "CDEFGHJKLMNPQRSTUVWX"
ROWS = "ABCDEFGHJKLMNPQRSTUV"
COLUMNS = ("ABCDEFGH", "JKLMNPQR", "STUVWXYZ")


class GridError(ValueError):
    pass


def zone_of(lat: float, lon: float) -> int:
    if 56 <= lat < 64 and 3 <= lon < 12:
        return 32
    if 72 <= lat <= 84 and 0 <= lon < 42:
        return 31 if lon < 9 else 33 if lon < 21 else 35 if lon < 33 else 37
    return int((lon + 180) % 360 // 6) + 1


def to_utm(lat: float, lon: float, zone: int | None = None) -> tuple[int, float, float]:
    """Zone, east, north. North counts from the equator, or from 10,000 km south of it."""
    zone = zone or zone_of(lat, lon)
    p = math.radians(lat)
    d = math.radians((lon - (zone * 6 - 183) + 180) % 360 - 180)
    c = 2 * math.sqrt(N) / (1 + N)
    t = math.sinh(math.atanh(math.sin(p)) - c * math.atanh(c * math.sin(p)))
    xi, eta = math.atan2(t, math.cos(d)), math.asinh(math.sin(d) / math.hypot(t, math.cos(d)))
    e = eta + sum(a * math.cos(2 * j * xi) * math.sinh(2 * j * eta) for j, a in enumerate(ALPHA, 1))
    n = xi + sum(a * math.sin(2 * j * xi) * math.cosh(2 * j * eta) for j, a in enumerate(ALPHA, 1))
    return zone, 500000 + K0 * R * e, (0 if lat >= 0 else 1e7) + K0 * R * n


def from_utm(zone: int, east: float, north: float, south: bool) -> tuple[float, float]:
    xi = (north - (1e7 if south else 0)) / (K0 * R)
    eta = (east - 500000) / (K0 * R)
    x = xi - sum(b * math.sin(2 * j * xi) * math.cosh(2 * j * eta) for j, b in enumerate(BETA, 1))
    y = eta - sum(b * math.cos(2 * j * xi) * math.sinh(2 * j * eta) for j, b in enumerate(BETA, 1))
    chi = math.asin(math.sin(x) / math.cosh(y))
    lat = chi + sum(d * math.sin(2 * j * chi) for j, d in enumerate(DELTA, 1))
    lon = zone * 6 - 183 + math.degrees(math.atan2(math.sinh(y), math.cos(x)))
    return math.degrees(lat), (lon + 180) % 360 - 180


def band_of(lat: float) -> str:
    return BANDS[min(int((lat + 80) // 8), 19)]


def mgrs(lat: float, lon: float, digits: int = 5) -> str:
    """Empty near the poles, where the military grid uses other letters."""
    if not -80 <= lat < 84:
        return ""
    zone, e, n = to_utm(lat, lon)
    col = COLUMNS[(zone - 1) % 3][int(e // 100000) - 1]
    row = ROWS[(int(n // 100000) + (5 if zone % 2 == 0 else 0)) % 20]
    cut = 10 ** (5 - digits)
    return f"{zone}{band_of(lat)} {col}{row} {int(e % 100000) // cut:0{digits}d} {int(n % 100000) // cut:0{digits}d}"


def from_text(text: str) -> tuple[float, float]:
    """MGRS such as "39R VK 58600 01400", or UTM such as "39R 458600 2901400". The middle of the square it names."""
    t = text.upper().strip()
    m = re.fullmatch(r"(\d{1,2})\s*([C-HJ-NP-X])\s*([A-HJ-NP-Z])\s*([A-HJ-NP-V])\s*(\d{1,5}\s+\d{1,5}|\d{2,10})", t)
    if m:
        zone, band = int(m[1]), m[2]
        a, b = m[5].split() if re.search(r"\s", m[5]) else (m[5][:len(m[5]) // 2], m[5][len(m[5]) // 2:])
        if not 1 <= zone <= 60 or len(a) != len(b):
            raise GridError("This grid position is not complete")
        col = COLUMNS[(zone - 1) % 3].find(m[3])
        if col < 0:
            raise GridError("These letters do not exist in this zone")
        size = 10 ** (5 - len(a))
        east = (col + 1) * 100000 + int(a) * size + size / 2
        row = (ROWS.index(m[4]) - (5 if zone % 2 == 0 else 0)) % 20
        north = row * 100000 + int(b) * size + size / 2
        low = BANDS.index(band) * 8 - 80
        south = low < 0
        # the letters of the rows repeat every 2,000 km: take the one that lies in the band
        for k in range(5):
            lat, lon = from_utm(zone, east, north + k * 2e6, south)
            if low - 1 <= lat <= low + (12 if band == "X" else 8) + 1:
                return lat, lon
        raise GridError("These letters do not exist in this zone")
    m = re.fullmatch(r"(\d{1,2})\s*([C-HJ-NP-X])\s+(\d{6}(?:\.\d+)?)[\sE,]+(\d{1,8}(?:\.\d+)?)\s*N?", t)
    if m and 1 <= int(m[1]) <= 60:
        lat, lon = from_utm(int(m[1]), float(m[3]), float(m[4]), m[2] < "N")
        if abs(lat) <= 84.5:
            return lat, lon
    raise GridError("This is not a grid position")


def _dms(v: float, signs: str, seconds: bool) -> str:
    """Rounded first, so 59.99″ becomes the next minute and never 60″."""
    side = signs[0] if v >= 0 else signs[1]
    if seconds:
        total = round(abs(v) * 36000)
        return f"{total // 36000}°{total // 600 % 60:02d}'{total % 600 / 10:04.1f}\"{side}"
    total = round(abs(v) * 600000)
    return f"{total // 600000}°{total % 600000 / 10000:07.4f}'{side}"


def forms(lat: float, lon: float) -> list[dict[str, Any]]:
    """Every form of one position, with its name."""
    out = [("Decimal degrees", f"{lat:.6f}, {lon:.6f}"),
           ("Degrees, minutes, seconds", f"{_dms(lat, 'NS', True)} {_dms(lon, 'EW', True)}"),
           ("Degrees and minutes", f"{_dms(lat, 'NS', False)} {_dms(lon, 'EW', False)}")]
    if -80 <= lat < 84:
        zone, e, n = to_utm(lat, lon)
        out += [("UTM", f"{zone}{band_of(lat)} {e:.0f} {n:.0f}"), ("MGRS", mgrs(lat, lon))]
    # 8,000 steps of 0.000125 degrees in every degree, counted whole so that no rounding slips in
    y, x = min(int((lat + 90) * 8000 + 1e-6), 180 * 8000 - 1), int((lon + 180) % 360 * 8000 + 1e-6) % (360 * 8000)
    code = ""
    for _ in range(5):
        code = places.ALPHABET[y % 20] + places.ALPHABET[x % 20] + code
        y, x = y // 20, x // 20
    code = f"{code[:8]}+{code[8:]}"
    out.append(("Plus code", code))
    return [{"key": k, "label": k, "text": v} for k, v in out]
