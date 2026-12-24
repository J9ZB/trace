"""Skyline of a photo against computed horizons (SPEC §11).

A trace is a list of ``COLS`` heights, one per column of the picture: 0 is the top, 1 the bottom, ``None`` where the
skyline is hidden or was not drawn. The camera is a plain pinhole camera with a known horizontal field of view. For
every viewpoint the search turns, tilts and rolls that camera until the drawn skyline fits the horizon best.
"""

from __future__ import annotations

import math
from collections.abc import Callable
from typing import Any

import cv2
import numpy as np
from scipy.optimize import least_squares

COLS = 400
MIN_COLS = 20
MAX_PITCH, MAX_ROLL = 40.0, 12.0
FOV_MIN, FOV_MAX = 3.0, 130.0
METHOD = ("Pinhole camera with the given field of view. Heading (inside the search range), tilt (±40°) and roll (±12°) "
          "are fitted by least squares; the RMS is the average vertical distance between the drawn skyline and the "
          "computed horizon. The score compares it with a straight line: 100 fits perfectly, 0 is no better than a "
          "straight line.")
CAVEATS = ["This is a similarity score, not proof that the photo was taken there.",
           "It can only rank the viewpoints in this list. The real place may be missing from it.",
           "Cropping, a wrong field of view, wide-angle distortion, trees and buildings all change the result."]


class HorizonError(RuntimeError):
    pass


# ---------------------------------------------------------------- camera

def check_trace(trace: list[float | None]) -> np.ndarray:
    if len(trace) != COLS:
        raise HorizonError(f"A skyline has {COLS} columns")
    y = np.array([np.nan if v is None else float(v) for v in trace])
    known = ~np.isnan(y)
    if known.any() and not ((y[known] >= 0) & (y[known] <= 1)).all():
        raise HorizonError("The skyline lies outside the picture")
    return y


def rays(x: np.ndarray, y: np.ndarray, aspect: float, fov: float, pitch: float, roll: float
         ) -> tuple[np.ndarray, np.ndarray]:
    """Picture points (0..1) to azimuth relative to the camera heading, and elevation; all in degrees.
    ``aspect`` is width / height. A positive pitch looks up."""
    f = 0.5 / math.tan(math.radians(fov) / 2)
    right, up = x - 0.5, (0.5 - y) / aspect
    r, p = math.radians(roll), math.radians(pitch)
    right, up = right * math.cos(r) - up * math.sin(r), right * math.sin(r) + up * math.cos(r)
    ahead, up = f * math.cos(p) - up * math.sin(p), f * math.sin(p) + up * math.cos(p)
    return np.degrees(np.arctan2(right, ahead)), np.degrees(np.arctan2(up, np.hypot(right, ahead)))


def project(az: np.ndarray, el: np.ndarray, aspect: float, fov: float, pitch: float, roll: float
            ) -> tuple[np.ndarray, np.ndarray]:
    """The other way: directions relative to the heading to picture points; NaN behind the camera."""
    f = 0.5 / math.tan(math.radians(fov) / 2)
    a, e, p, r = np.radians(az), np.radians(el), math.radians(pitch), math.radians(roll)
    right, ahead, up = np.cos(e) * np.sin(a), np.cos(e) * np.cos(a), np.sin(e)
    depth, up = ahead * math.cos(p) + up * math.sin(p), -ahead * math.sin(p) + up * math.cos(p)
    depth = np.where(depth > 0.05, depth, np.nan)
    right, up = right / depth * f, up / depth * f
    right, up = right * math.cos(r) + up * math.sin(r), -right * math.sin(r) + up * math.cos(r)
    return right + 0.5, 0.5 - up * aspect


def fov_from_35mm(f35: float, aspect: float) -> float:
    """Horizontal field of view from a 35 mm equivalent focal length (equal picture diagonals)."""
    half_diag = 21.6333 / f35
    return math.degrees(2 * math.atan(half_diag * aspect / math.hypot(aspect, 1)))


def lookup(profile: np.ndarray, az: np.ndarray) -> np.ndarray:
    """Horizon angle at any azimuth (periodic, linear between the steps)."""
    p = np.mod(az, 360) * profile.size / 360
    i = np.floor(p).astype(np.int32)
    t = p - i
    i %= profile.size
    return profile[i] * (1 - t) + profile[(i + 1) % profile.size] * t


# ---------------------------------------------------------------- fit

def _turn(a: float, b: float) -> float:
    """Signed difference between two headings, -180..180."""
    return (a - b + 180) % 360 - 180


def fit(y: np.ndarray, aspect: float, fov: float, profile: np.ndarray, heading: float = 0, tolerance: float = 180,
        check: Callable[[], None] | None = None) -> list[dict[str, float]]:
    """Best camera directions for one horizon, best first, at least 5° apart."""
    known = np.flatnonzero(~np.isnan(y))
    known = known[:: max(1, known.size // 200)]
    x, v = (known + 0.5) / COLS, y[known]
    full = tolerance >= 180
    turns = np.arange(-180, 180, 0.5) if full else np.linspace(-tolerance, tolerance, max(3, int(tolerance * 4) + 1))
    heads = heading + turns
    starts = []
    for p0 in range(-35, 40, 5):
        if check:
            check()
        az, el = rays(x, v, aspect, fov, p0, 0)
        # small extra tilt and roll move the skyline almost linearly: solve those two directly for every heading
        a1, e1 = rays(x, v, aspect, fov, p0 + 0.5, 0)
        a2, e2 = rays(x, v, aspect, fov, p0, 0.5)
        q, tri = np.linalg.qr(np.stack([(e1 - el) / 0.5, (e2 - el) / 0.5], 1))
        d = el - lookup(profile, heads[:, None] + az)
        c = d @ q
        rms = np.sqrt(np.maximum((d**2).sum(1) - (c**2).sum(1), 0) / x.size)
        extra = -np.linalg.solve(tri, c.T)
        ok = (np.abs(extra[0]) <= 6) & (np.abs(extra[1]) <= MAX_ROLL + 2)
        starts += [(float(rms[i]), float(turns[i]), p0 + float(extra[0, i]), float(extra[1, i]))
                   for i in np.flatnonzero(ok)]
    starts.sort()
    chosen: list[tuple[float, float, float, float]] = []
    for s in starts:
        if all(abs(_turn(s[1], c[1])) >= 3 for c in chosen):
            chosen.append(s)
            if len(chosen) == 8:
                break

    def miss(q: np.ndarray) -> np.ndarray:
        az, el = rays(x, v, aspect, fov, q[1], q[2])
        return el - lookup(profile, heading + q[0] + az)

    room = np.inf if full else tolerance + 1e-6
    lo, hi = np.array([-room, -MAX_PITCH, -MAX_ROLL]), np.array([room, MAX_PITCH, MAX_ROLL])
    out: list[dict[str, float]] = []
    for s in chosen:
        if check:
            check()
        r = least_squares(miss, np.clip(np.array(s[1:]), lo + 1e-3, hi - 1e-3), bounds=(lo, hi), x_scale=[1, 1, 1],
                          diff_step=1e-4, max_nfev=60)
        out.append({"heading": float((heading + r.x[0]) % 360), "pitch": float(r.x[1]), "roll": float(r.x[2]),
                    "rms": float(np.sqrt(np.mean(r.fun**2)))})
    out.sort(key=lambda r: r["rms"])
    apart: list[dict[str, float]] = []
    for o in out:
        if all(abs(_turn(o["heading"], a["heading"])) >= 5 for a in apart):
            apart.append(o)
    return apart


def relief(y: np.ndarray, aspect: float, fov: float) -> tuple[float, float]:
    """How far the skyline is from a straight line (RMS, degrees), and how many degrees of view it covers."""
    known = np.flatnonzero(~np.isnan(y))
    x, v = (known + 0.5) / COLS, y[known]
    # a level, flat horizon stays a straight line in a pinhole picture, whatever the tilt and roll
    line = np.polyval(np.polyfit(x, v, 1), x)
    _, el = rays(x, v, aspect, fov, 0, 0)
    _, flat = rays(x, line, aspect, fov, 0, 0)
    a, _ = rays(np.array([0.0, 1.0]), np.array([0.5, 0.5]), aspect, fov, 0, 0)
    return float(np.sqrt(np.mean((el - flat) ** 2))), float((a[1] - a[0]) * known.size / COLS)


def confidence(base: float, span: float, best: dict[str, Any], rival: float | None, places: int
               ) -> tuple[str, list[str]]:
    """Cautious rules, not a measured error rate. ``rival`` is the RMS of the next different answer."""
    why = []
    if base < 0.3:
        return "none", ["The skyline is almost a straight line, so it fits nearly everywhere."]
    ratio = math.inf if rival is None else rival / max(best["rms"], 0.02)
    if span < 15:
        why.append(f"The drawn skyline covers only {span:.0f}° of view.")
    if best["score"] < 60:
        why.append("Even the best viewpoint does not fit well.")
    if ratio < 1.4:
        why.append("Another place or direction fits almost as well.")
    if places < 2:
        why.append("Only one place was compared, so this does not show that it fits better than other places.")
    if why:
        return "low", why
    if best["score"] >= 80 and ratio >= 2 and span >= 25:
        return "high", ["The best answer fits well and every other answer is at least twice as far off."]
    return "medium", ["The best answer is clearly ahead, but not by enough to exclude the others."]


def compare(trace: list[float | None], aspect: float, fov: float, points: list[dict[str, Any]], heading: float | None,
            tolerance: float, progress: Callable[[float, str], None] | None = None,
            check: Callable[[], None] | None = None) -> dict[str, Any]:
    """Rank viewpoints. ``points``: id, label, name, angle_deg."""
    y = check_trace(trace)
    count = int((~np.isnan(y)).sum())
    if count < MIN_COLS:
        raise HorizonError("Draw a longer piece of the skyline first")
    if not points:
        raise HorizonError("Add a viewpoint first")
    if not FOV_MIN <= fov <= FOV_MAX:
        raise HorizonError(f"The field of view must be between {FOV_MIN:g}° and {FOV_MAX:g}°")
    if heading is None:
        heading, tolerance = 0.0, 180.0
    base, span = relief(y, aspect, fov)
    known = np.flatnonzero(~np.isnan(y))
    rows = []
    for n, p in enumerate(points):
        if progress:
            progress(n / len(points), f"Comparing with {p['label']}")
        profile = np.asarray(p["angle_deg"], dtype=float)
        found = fit(y, aspect, fov, profile, heading, tolerance, check)
        if not found:
            raise HorizonError("No camera direction fits inside the search range")
        b = found[0]
        az, el = rays((known + 0.5) / COLS, y[known], aspect, fov, b["pitch"], b["roll"])
        around = np.arange(-fov, fov + 0.01, 0.25)
        around = around[np.abs(around) <= 80]
        px, py = project(around, lookup(profile, b["heading"] + around), aspect, fov, b["pitch"], b["roll"])
        inside = np.isfinite(px) & (px >= -0.02) & (px <= 1.02)
        rows.append({
            "id": p["id"], "label": p["label"], "name": p["name"],
            **{k: round(v, 3) for k, v in b.items()},
            "score": round(100 * max(0.0, 1 - b["rms"] / base)) if base > 0.01 else 0,
            "others": [{k: round(v, 3) for k, v in o.items()} for o in found[1:4]],
            "photo_line": [[round(float((b["heading"] + a) % 360), 3), round(float(e), 3)]
                           for a, e in zip(az, el, strict=True)],
            "picture_line": [[round(float(a), 4), round(float(c), 4)] for a, c in
                             zip(px[inside], py[inside], strict=True)]})
    rows.sort(key=lambda r: r["rms"])
    best = rows[0]
    rivals = [r["rms"] for r in rows[1:]] + [o["rms"] for o in best["others"]]
    conf, why = confidence(base, span, best, min(rivals) if rivals else None, len(rows))
    return {"ranking": rows, "confidence": conf, "why": why, "relief_deg": round(base, 3), "span_deg": round(span, 1),
            "columns": count, "fov": fov, "heading": None if tolerance >= 180 else heading,
            "tolerance": min(tolerance, 180.0), "method": METHOD, "caveats": CAVEATS}


# ---------------------------------------------------------------- finding the skyline in the picture

def find_skyline(rgb: np.ndarray) -> list[float | None]:
    """A first guess for the examiner to correct: the strongest smooth edge that has calm sky above it."""
    h0, w0 = rgb.shape[:2]
    h = max(60, min(400, round(COLS * h0 / w0)))
    img = cv2.GaussianBlur(cv2.resize(rgb, (COLS, h), interpolation=cv2.INTER_AREA), (0, 0), 1.2).astype(np.float32)
    lab = cv2.cvtColor(img / 255, cv2.COLOR_RGB2LAB)
    # colour difference between a few pixels above and below each point
    g = 3
    pad = cv2.copyMakeBorder(lab, g, g, 0, 0, cv2.BORDER_REPLICATE)
    edge = np.sqrt(((pad[2 * g:] - pad[:-2 * g]) ** 2).sum(2))[:h]
    # texture passed on the way down from the top: sky has little, land has much
    busy = np.cumsum(np.maximum(edge - 4, 0), axis=0)
    above = np.vstack([np.zeros((1, COLS), np.float32), busy[:-1]])[np.maximum(np.arange(h) - 2 * g, 0)]
    gain = np.minimum(edge, 40) - 0.12 * above
    gain[:2] -= 40
    # best path from left to right that moves at most 6 rows per column
    reach, bend = 6, 0.9
    total = gain[:, 0].copy()
    back = np.zeros((h, COLS), dtype=np.int16)
    for c in range(1, COLS):
        tries = np.full((2 * reach + 1, h), -np.inf, dtype=np.float32)
        for k in range(-reach, reach + 1):
            a, b = max(0, -k), min(h, h - k)
            tries[k + reach, a:b] = total[a + k:b + k] - bend * abs(k)
        pick = tries.argmax(0)
        back[:, c] = pick - reach
        total = tries[pick, np.arange(h)] + gain[:, c]
    path = np.empty(COLS, dtype=int)
    path[-1] = int(total.argmax())
    for c in range(COLS - 1, 0, -1):
        path[c - 1] = path[c] + back[path[c], c]
    strong = edge[path, np.arange(COLS)] >= 5
    # the path is as coarse as the small picture: look again near it with every row of the photo
    tall = min(h0, 2000)
    fine = cv2.resize(rgb, (COLS, tall), interpolation=cv2.INTER_AREA).astype(np.float32)
    lab = cv2.cvtColor(cv2.GaussianBlur(fine, (1, 7), 0, sigmaY=1.0) / 255, cv2.COLOR_RGB2LAB)
    pad = cv2.copyMakeBorder(lab, 2, 2, 0, 0, cv2.BORDER_REPLICATE)
    edge = np.sqrt(((pad[4:] - pad[:-4]) ** 2).sum(2))
    reach = max(2, math.ceil(4 * tall / h))
    out: list[float | None] = []
    for c in range(COLS):
        mid = (path[c] + 0.5) / h * tall
        a, b = max(0, int(mid) - reach), min(tall, int(mid) + reach + 1)
        part = edge[a:b, c]
        part = np.where(part >= 0.6 * part.max(), part, 0)
        ok = strong[c] and path[c] > 1 and part.max() > 0
        out.append(round(float((a + (part * (np.arange(part.size) + 0.5)).sum() / part.sum()) / tall), 5)
                   if ok else None)
    return out
