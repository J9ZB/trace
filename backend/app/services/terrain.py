"""Terrain (SPEC §11): elevation tiles, the horizon seen from a point, and a height grid for the 3D view.

Elevation comes from the public Terrarium tiles. Every tile is kept in the app's own cache (not in the case), so a place
that was looked at once also works without internet. ``TRACE_TERRAIN_URL`` points the module at another tile server;
such tiles get their own cache folder and never mix with the real ones.
"""

from __future__ import annotations

import contextlib
import hashlib
import http.client
import io
import math
import os
import threading
import time
import urllib.error
import urllib.request
import zlib
from collections import OrderedDict
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image
from pyproj import Geod

from app.core.config import app_home, load_settings

DEFAULT_URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
ATTRIBUTION = ("Terrain: Mapzen / AWS Terrain Tiles (SRTM, NED, GMTED, ETOPO1) © OpenStreetMap contributors")
GEOD = Geod(ellps="WGS84")
EARTH_R = 6_371_000.0
REFRACTION = 0.13
STEP_DEG = 0.25
AZIMUTHS = np.arange(0, 360, STEP_DEG)
TILE = 256
MAX_ZOOM = 15
MAX_LAT = 84.0
MAX_RANGE_KM = 200.0
#: ground distance (m) up to which a level of detail is used, and its wanted metres per pixel
BANDS = ((4_000.0, 8.5), (10_000.0, 17.0), (30_000.0, 34.0), (80_000.0, 68.0), (200_000.0, 136.0))
METHOD = ("Highest elevation angle along 1,440 rays (every 0.25°), sampled on elevation tiles that get coarser with "
          "distance (about 9 m per pixel up to 4 km, 34 m at 10 to 30 km), with earth curvature and refraction "
          "k = 0.13")
CAVEATS = ["The elevation model has no reliable trees or buildings: near objects can hide the real skyline.",
           "The source data is about 30 m sharp in most countries, so narrow peaks come out lower than they are.",
           "Land beyond the range is not included."]


class TerrainError(RuntimeError):
    pass


Progress = Callable[[float, str], None]


# ---------------------------------------------------------------- tiles

def source_url() -> str:
    return os.environ.get("TRACE_TERRAIN_URL") or DEFAULT_URL


def cache_dir() -> Path:
    url = source_url()
    name = "terrarium" if url == DEFAULT_URL else "terrarium-" + hashlib.sha256(url.encode()).hexdigest()[:10]
    return app_home() / "tiles" / name


def _tile_path(z: int, x: int, y: int) -> Path:
    return cache_dir() / str(z) / str(x) / f"{y}.png"


def _download(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "Trace desktop app"})
    last: Exception | None = None
    for attempt in range(3):
        if attempt:
            time.sleep(0.4 * attempt)
        try:
            with urllib.request.urlopen(req, timeout=15) as r:  # noqa: S310 - fixed https address or the test server
                return bytes(r.read())
        except urllib.error.HTTPError as exc:
            if exc.code in (403, 404):
                raise TerrainError("There is no elevation data for this place") from exc
            last = exc
        except (OSError, http.client.HTTPException) as exc:  # no connection, or cut off half way
            last = exc
    raise TerrainError("The elevation data could not be downloaded. Check the internet connection and try again."
                       ) from last


def _check_png(png: bytes) -> None:
    """Compare the checksum of every part of the file: a damaged tile must not become wrong heights."""
    if png[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError("not a PNG file")
    at = 8
    while at + 12 <= len(png):
        size = int.from_bytes(png[at:at + 4], "big")
        end = at + 12 + size
        if end > len(png) or zlib.crc32(png[at + 4:end - 4]) != int.from_bytes(png[end - 4:end], "big"):
            break
        if png[at + 4:at + 8] == b"IEND":
            return
        at = end
    raise ValueError("damaged PNG file")


def _decode(png: bytes) -> np.ndarray:
    """Terrarium colours to metres. Any damage gives ValueError."""
    _check_png(png)
    try:
        with Image.open(io.BytesIO(png)) as im:
            a = np.asarray(im.convert("RGB"), dtype=np.float32)
    except Exception as exc:  # Pillow raises many types here, even SyntaxError
        raise ValueError(f"not a readable picture: {exc}") from exc
    if a.shape != (TILE, TILE, 3):
        raise ValueError(f"unexpected tile size {a.shape}")
    return a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768


def encode_terrarium(h: np.ndarray) -> bytes:
    """Metres to a Terrarium PNG (used by the test tile server)."""
    v = np.clip(np.round((np.asarray(h, dtype=np.float64) + 32768) * 256), 0, 256**3 - 1).astype(np.uint32)
    out = io.BytesIO()
    Image.fromarray(np.stack([v >> 16, (v >> 8) & 255, v & 255], -1).astype(np.uint8)).save(out, "PNG")
    return out.getvalue()


_mem: OrderedDict[tuple[str, int, int, int], tuple[np.ndarray, str]] = OrderedDict()
_mem_lock = threading.Lock()
_MEM_TILES = 256


def tile_bytes(z: int, x: int, y: int) -> bytes:
    """The PNG as served, from the disk cache when it is there and not damaged."""
    n = 1 << z
    if not (0 <= z <= MAX_ZOOM and 0 <= y < n):
        raise TerrainError("There is no elevation data for this place")
    x %= n
    p = _tile_path(z, x, y)
    with contextlib.suppress(OSError):
        data = p.read_bytes()
        try:
            _check_png(data)
        except ValueError:
            p.unlink()  # download it again
        else:
            with contextlib.suppress(OSError):
                os.utime(p)  # newest use, so the clean-up removes the tiles that are not used any more
            return data
    data = _download(source_url().format(z=z, x=x, y=y))
    try:
        _decode(data)
    except ValueError as exc:
        raise TerrainError("The elevation server sent something that is not an elevation tile") from exc
    with contextlib.suppress(OSError):  # a full disk must not stop the calculation
        p.parent.mkdir(parents=True, exist_ok=True)
        tmp = p.with_name(f".{p.name}.{threading.get_ident()}.tmp")
        tmp.write_bytes(data)
        os.replace(tmp, p)
    return data


def tile(z: int, x: int, y: int) -> tuple[np.ndarray, str]:
    """Metres [256, 256] and the SHA-256 of the tile they came from."""
    key = (str(cache_dir()), z, x % (1 << z), y)
    with _mem_lock:
        if key in _mem:
            _mem.move_to_end(key)
            return _mem[key]
    data = tile_bytes(z, x, y)
    try:
        hit = _decode(data), hashlib.sha256(data).hexdigest()
    except ValueError as exc:  # not an elevation tile: drop it, the next try downloads it again
        with contextlib.suppress(OSError):
            _tile_path(z, x % (1 << z), y).unlink()
        raise TerrainError("A stored elevation tile was damaged and has been removed. Try again.") from exc
    with _mem_lock:
        _mem[key] = hit
        while len(_mem) > _MEM_TILES:
            _mem.popitem(last=False)
    return hit


def cache_info() -> dict[str, Any]:
    files = [f.stat().st_size for f in cache_dir().rglob("*.png")] if cache_dir().is_dir() else []
    return {"tiles": len(files), "bytes": sum(files), "limit_mb": load_settings().tile_cache_mb}


def prune_cache(limit_bytes: int | None = None) -> int:
    """Remove the tiles that were not used for the longest time until the cache fits its limit."""
    limit = load_settings().tile_cache_mb * 1_000_000 if limit_bytes is None else limit_bytes
    files = []
    for f in cache_dir().rglob("*.png"):
        with contextlib.suppress(OSError):
            st = f.stat()
            files.append((st.st_mtime, st.st_size, f))
    total, gone = sum(s for _, s, _ in files), 0
    for _, size, f in sorted(files, key=lambda t: t[0]):
        if total <= limit:
            break
        with contextlib.suppress(OSError):
            f.unlink()
            total -= size
            gone += 1
    return gone


# ---------------------------------------------------------------- mercator

def metres_per_pixel(lat: float, z: int) -> float:
    return 2 * math.pi * 6378137.0 / TILE * math.cos(math.radians(lat)) / (1 << z)


def zoom_for(lat: float, want: float) -> int:
    return max(0, min(MAX_ZOOM, round(math.log2(metres_per_pixel(lat, 0) / want))))


def to_unit(lon: Any, lat: Any) -> tuple[np.ndarray, np.ndarray]:
    """Longitude and latitude to web-mercator 0..1 (x is not wrapped)."""
    s = np.sin(np.radians(np.clip(lat, -85.0511, 85.0511)))
    return np.asarray(lon) / 360 + 0.5, 0.5 - np.log((1 + s) / (1 - s)) / (4 * math.pi)


def check_point(lat: float, lon: float) -> None:
    if not (math.isfinite(lat) and math.isfinite(lon) and abs(lat) <= MAX_LAT and abs(lon) <= 180):
        raise TerrainError(f"Latitude must be between -{MAX_LAT:g} and {MAX_LAT:g}, longitude between -180 and 180")


class Mosaic:
    """The tiles of one zoom level around a point, sampled with bilinear interpolation."""

    def __init__(self, z: int, x0: int, y0: int, nx: int, ny: int) -> None:
        self.z, self.x0, self.y0 = z, x0, y0
        self.h = np.full((ny * TILE, nx * TILE), np.nan, dtype=np.float32)

    def put(self, x: int, y: int, a: np.ndarray) -> None:
        r, c = (y - self.y0) * TILE, (x - self.x0) * TILE
        self.h[r:r + TILE, c:c + TILE] = a

    def sample(self, ux: np.ndarray, uy: np.ndarray) -> np.ndarray:
        n = TILE * (1 << self.z)
        # a height belongs to the middle of its pixel
        px = np.clip(ux * n - self.x0 * TILE - 0.5, 0, self.h.shape[1] - 1.001)
        py = np.clip(uy * n - self.y0 * TILE - 0.5, 0, self.h.shape[0] - 1.001)
        i, j = py.astype(np.int32), px.astype(np.int32)
        fy, fx = (py - i).astype(np.float32), (px - j).astype(np.float32)
        h = self.h
        return ((h[i, j] * (1 - fx) + h[i, j + 1] * fx) * (1 - fy)
                + (h[i + 1, j] * (1 - fx) + h[i + 1, j + 1] * fx) * fy)


def _wanted(lat: float, lon: float, z: int, near: float, far: float) -> list[tuple[int, int]]:
    """Tiles that touch the ring between two distances. x may lie outside 0..2^z (across the date line)."""
    n = 1 << z
    ux, uy = to_unit(lon, lat)
    cx, cy = float(ux) * n, float(uy) * n
    # the scale changes with latitude: use the smallest metres per tile inside the circle
    edge = min(85.0, abs(lat) + far / 110_000)
    m = metres_per_pixel(edge, z) * TILE
    # 1 % more on both sides: these are distances on a sphere, the rays run on the ellipsoid
    widest = metres_per_pixel(max(0.0, abs(lat) - far / 110_000), z) * TILE
    r, r0 = far / m * 1.01 + 0.02, max(0.0, near / widest * 0.99 - 0.02)
    out = []
    for y in range(max(0, math.floor(cy - r)), min(n - 1, math.floor(cy + r)) + 1):
        for x in range(math.floor(cx - r), math.floor(cx + r) + 1):
            dx, dy = max(x - cx, 0.0, cx - x - 1), max(y - cy, 0.0, cy - y - 1)
            fx, fy = max(abs(x - cx), abs(x + 1 - cx)), max(abs(y - cy), abs(y + 1 - cy))
            if math.hypot(dx, dy) <= r and math.hypot(fx, fy) >= r0:
                out.append((x, y))
    return out


def load_mosaics(plan: list[tuple[int, list[tuple[int, int]]]], progress: Progress | None = None,
                 check: Callable[[], None] | None = None) -> tuple[list[Mosaic], str]:
    """Load every tile (in parallel) and return the mosaics with one digest that names exactly these tiles."""
    mosaics = []
    for z, tiles in plan:
        xs, ys = [t[0] for t in tiles], [t[1] for t in tiles]
        mosaics.append(Mosaic(z, min(xs), min(ys), max(xs) - min(xs) + 1, max(ys) - min(ys) + 1))
    jobs = [(i, z, x, y) for i, (z, tiles) in enumerate(plan) for x, y in tiles]
    names = []
    pool = ThreadPoolExecutor(16, thread_name_prefix="trace-tile")
    try:
        waiting = {pool.submit(tile, z, x, y): (i, z, x, y) for i, z, x, y in jobs}
        for done, f in enumerate(as_completed(waiting), 1):
            if check:
                check()
            i, z, x, y = waiting[f]
            a, sha = f.result()
            mosaics[i].put(x, y, a)
            names.append(f"{z}/{x % (1 << z)}/{y} {sha}")
            if progress:
                progress(done / len(jobs), f"Elevation tiles {done} / {len(jobs)}")
    finally:
        pool.shutdown(wait=False, cancel_futures=True)
    return mosaics, hashlib.sha256("\n".join(sorted(names)).encode()).hexdigest()


# ---------------------------------------------------------------- horizon

COMPASS = ("N", "NE", "E", "SE", "S", "SW", "W", "NW")


def compass(az: float) -> str:
    return COMPASS[round(az / 45) % 8]


def classify(max_deg: float, mean_deg: float) -> str:
    """Flat, hilly or mountainous, by the highest and the average angle of the horizon."""
    if max_deg >= 10 or mean_deg >= 5:
        return "mountainous"
    return "hilly" if max_deg >= 2 or mean_deg >= 1 else "flat"


def _distance(m: float) -> str:
    return f"{m / 1000:.1f} km" if m < 9_950 else f"{m / 1000:.0f} km"


def summary(stats: dict[str, Any]) -> str:
    return (f"{stats['terrain']} horizon {stats['max_deg']:.1f}° toward {stats['max_compass']} "
            f"({stats['max_azimuth']:.0f}°) at {_distance(stats['max_distance_m'])}")


def describe(name: str, stats: dict[str, Any]) -> str:
    return f"{name}: {summary(stats)}"


def compute_horizon(lat: float, lon: float, observer_m: float = 1.6, range_m: float = 25_000, sea_flat: bool = True,
                    progress: Progress | None = None, check: Callable[[], None] | None = None) -> dict[str, Any]:
    check_point(lat, lon)
    if not 100 <= range_m <= MAX_RANGE_KM * 1000:
        raise TerrainError(f"The range must be between 0.1 and {MAX_RANGE_KM:g} km")
    rings, near = [], 0.0
    for far, want in BANDS:
        rings.append((near, min(far, range_m), zoom_for(lat, want)))
        near = far
        if far >= range_m:
            break
    plan = [(z, _wanted(lat, lon, z, a, b)) for a, b, z in rings]
    mosaics, digest = load_mosaics(plan, progress and (lambda f, m: progress(0.9 * f, m)), check)

    ux0, uy0 = to_unit(lon, lat)
    ground_raw = float(mosaics[0].sample(np.array([float(ux0)]), np.array([float(uy0)]))[0])
    ground = max(0.0, ground_raw) if sea_flat else ground_raw
    eye = ground + observer_m

    best = np.full(AZIMUTHS.size, -np.inf)
    where = np.zeros(AZIMUTHS.size)
    height = np.zeros(AZIMUTHS.size)
    for (a, b, z), mosaic in zip(rings, mosaics, strict=True):
        px = metres_per_pixel(lat, z)
        step = max(px / 2, 4.0)
        dist = np.arange(max(a, px), b + step / 2, step)
        if not dist.size:
            continue
        # exact geodesic positions every ~500 m, straight lines in between (the error is a few millimetres)
        nodes = np.linspace(dist[0], dist[-1], max(2, math.ceil((dist[-1] - dist[0]) / 500) + 1))
        drop = dist**2 / (2 * EARTH_R) * (1 - REFRACTION)
        at = np.clip((dist - nodes[0]) / (nodes[1] - nodes[0]), 0, nodes.size - 1.000001)
        k = at.astype(int)
        frac = at - k
        for i in range(0, AZIMUTHS.size, 120):
            if check:
                check()
            az = np.repeat(AZIMUTHS[i:i + 120], nodes.size)
            lo, la, _ = GEOD.fwd(np.full(az.size, lon), np.full(az.size, lat), az,
                                 np.tile(nodes, az.size // nodes.size))
            lo = lon + (np.asarray(lo) - lon + 180) % 360 - 180  # no jump at the date line
            ux, uy = (v.reshape(-1, nodes.size) for v in to_unit(lo, np.asarray(la)))
            h = mosaic.sample(ux[:, k] * (1 - frac) + ux[:, k + 1] * frac,
                              uy[:, k] * (1 - frac) + uy[:, k + 1] * frac).astype(np.float64)
            if sea_flat:
                h = np.maximum(h, 0)
            slope = (h - eye - drop) / dist
            if np.isnan(slope).any():
                raise TerrainError("Some elevation data is missing for this area")
            j = slope.argmax(1)
            rows = np.arange(j.size)
            better = slope[rows, j] > best[i:i + 120]
            best[i:i + 120][better] = slope[rows, j][better]
            where[i:i + 120][better] = dist[j][better]
            height[i:i + 120][better] = h[rows, j][better]
    if progress:
        progress(1.0, "Horizon ready")
    angle = np.degrees(np.arctan(best))
    top = int(angle.argmax())
    stats = {"max_deg": round(float(angle[top]), 3), "max_azimuth": float(AZIMUTHS[top]),
             "max_compass": compass(float(AZIMUTHS[top])), "max_distance_m": round(float(where[top]), 1),
             "max_height_m": round(float(height[top]), 1), "mean_deg": round(float(angle.mean()), 3),
             "min_deg": round(float(angle.min()), 3),
             "terrain": classify(float(angle.max()), float(angle.mean()))}
    warnings = []
    if ground_raw < -1:
        warnings.append(f"The data gives {ground_raw:.0f} m here, below sea level. " + (
            "It is treated as water at 0 m. If this is dry land (such as the Dead Sea shore), turn off "
            "“Treat below sea level as water”." if sea_flat else
            "It is used as it is. If this is open water, turn on “Treat below sea level as water”."))
    edge = float((where >= range_m - 2 * step).mean())  # the highest point is the last one looked at
    if edge:
        share = "less than 1 %" if edge < 0.01 else f"{edge * 100:.0f} %"
        warnings.append(f"In {share} of the directions the highest point lies at the end of the {range_m / 1000:g} km "
                        "range. The real horizon there may be farther away and higher. " + (
                            "Use a longer range." if range_m < MAX_RANGE_KM * 1000 else
                            "This is the longest range Trace can calculate."))
    return {"step_deg": STEP_DEG, "angle_deg": [round(float(v), 3) for v in angle],
            "distance_m": [round(float(v), 1) for v in where], "height_m": [round(float(v), 1) for v in height],
            "ground_m": round(ground, 1), "eye_m": round(eye, 1), "stats": stats, "warnings": warnings,
            "tiles": sum(len(t) for _, t in plan), "zooms": [z for z, _ in plan], "tiles_sha256": digest,
            "source": source_url(), "attribution": ATTRIBUTION, "method": METHOD, "caveats": CAVEATS}


# ---------------------------------------------------------------- height grid for the 3D view

def height_grid(lat: float, lon: float, radius_m: float, n: int = 257, sea_flat: bool = True
                ) -> tuple[np.ndarray, dict[str, Any]]:
    """[n, n] metres over a mercator square around the point, first row in the north."""
    check_point(lat, lon)
    half = radius_m / (2 * math.pi * 6378137.0 * math.cos(math.radians(lat)))  # in 0..1 map units
    ux0, uy0 = (float(v) for v in to_unit(lon, lat))
    z = zoom_for(lat, max(8.5, 2 * radius_m / (n - 1)))
    count = 1 << z
    y0, y1 = (max(0, min(count - 1, math.floor((uy0 + s * half) * count + s * 0.01))) for s in (-1, 1))
    x0, x1 = (math.floor((ux0 + s * half) * count + s * 0.01) for s in (-1, 1))
    (mosaic,), _ = load_mosaics([(z, [(x, y) for y in range(y0, y1 + 1) for x in range(x0, x1 + 1)])])
    line = np.linspace(-half, half, n)
    gx, gy = np.meshgrid(ux0 + line, uy0 + line)
    h = mosaic.sample(gx, gy)
    if sea_flat:
        h = np.maximum(h, 0)
    return h.astype("<f4"), {"n": n, "radius_m": radius_m, "x": ux0, "y": uy0, "half": half, "zoom": z,
                             "min": round(float(h.min()), 1), "max": round(float(h.max()), 1)}
