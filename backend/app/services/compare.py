"""Two different pictures of one place or thing, laid over each other (SPEC §20). The originals are only read."""

from __future__ import annotations

import hashlib
import json
import math
from datetime import UTC, datetime
from typing import Any

import cv2
import numpy as np

from app.core.case import CaseContext
from app.models import Evidence
from app.services import enhance
from app.services import landmark as lm
from app.services.viewer import ViewerError

METHOD = "SIFT points matched with a ratio test, one flat plane fitted with RANSAC"
WORK_SIDE = 1600  # matching works on a smaller copy
SHOW_SIDE = 4096
FEWEST = 12
CHANGE_SIDE = 1600  # changes are looked for on a smaller copy, which also hides the grain of the camera


class CompareError(Exception):
    """Shown to the user."""


def picture(ctx: CaseContext, evidence_id: int, frame: int | None) -> tuple[Evidence, np.ndarray]:
    """The picture upright, in full unless it is enormous."""
    with ctx.session() as s:
        ev = s.get(Evidence, evidence_id)
    if not ev:
        raise CompareError("This item no longer exists")
    if ev.kind not in ("image", "video"):
        raise CompareError("Only pictures and video frames can be compared")
    try:
        img, _ = lm.cutout(ctx, ev, (frame or 0) if ev.kind == "video" else None, None)
    except (ViewerError, lm.LandmarkError) as exc:
        raise CompareError(str(exc)) from exc
    return ev, enhance.thumbnail(img, SHOW_SIDE) if max(img.shape[:2]) > SHOW_SIDE else img


def _good_shape(m: np.ndarray) -> bool:
    """B's outline on A must stay a plain four-sided shape of a sensible size, not folded or turned inside out."""
    q = cv2.perspectiveTransform(np.array([[[0, 0], [1, 0], [1, 1], [0, 1]]], np.float64), m)[0]
    e = np.roll(q, -1, 0) - q
    f = np.roll(e, -1, 0)
    turns = e[:, 0] * f[:, 1] - e[:, 1] * f[:, 0]
    return bool((turns > 0).all()) and 1e-3 < cv2.contourArea(q.astype(np.float32)) < 1e3


def line_up(a: np.ndarray, b: np.ndarray) -> dict[str, Any]:
    """The matrix that lays B on A, both measured from 0 to 1 across and down. ``found`` is False when they share
    too little."""
    no = {"found": False, "method": METHOD, "matches": 0, "agree": 0, "confidence": None, "matrix": None}
    sift = cv2.SIFT_create(nfeatures=6000)  # type: ignore[attr-defined]
    points, marks = [], []
    for img in (a, b):
        small = enhance.gray(enhance.thumbnail(img, WORK_SIDE))
        kp, des = sift.detectAndCompute(small, None)
        if des is None or len(kp) < FEWEST:
            return no
        h, w = small.shape[:2]
        points.append((np.array([k.pt for k in kp], np.float64) + 0.5) / (w, h))
        marks.append(des)
    pairs = cv2.BFMatcher(cv2.NORM_L2).knnMatch(marks[1], marks[0], k=2)
    good = [p[0] for p in pairs if len(p) == 2 and p[0].distance < 0.75 * p[1].distance]
    # several marks of B on one mark of A is a sign of a repeated pattern: keep the closest
    best: dict[int, cv2.DMatch] = {}
    for g in good:
        if g.trainIdx not in best or g.distance < best[g.trainIdx].distance:
            best[g.trainIdx] = g
    good = list(best.values())
    if len(good) < FEWEST:
        return {**no, "matches": len(good)}
    src = np.array([points[1][g.queryIdx] for g in good]).reshape(-1, 1, 2)
    dst = np.array([points[0][g.trainIdx] for g in good]).reshape(-1, 1, 2)
    cv2.setRNGSeed(1)
    m, mask = cv2.findHomography(src, dst, cv2.RANSAC, 0.004, maxIters=5000, confidence=0.999)
    agree = int(mask.sum()) if mask is not None else 0
    if m is None or agree < FEWEST or agree < 0.2 * len(good) or not _good_shape(m):
        return {**no, "matches": len(good), "agree": agree}
    share = agree / len(good)
    level = "high" if agree >= 60 and share >= 0.5 else "medium" if agree >= 25 and share >= 0.3 else "low"
    return {"found": True, "method": METHOD, "matches": len(good), "agree": agree, "confidence": level,
            "matrix": (m / m[2, 2]).tolist()}


def _fit(b: np.ndarray, w: int, h: int, matrix: list[list[float]] | None) -> np.ndarray:
    """B on a canvas the size of A: with the matrix, or as large as fits. The screen does the same in CSS."""
    bh, bw = b.shape[:2]
    if matrix:
        m = np.array(matrix, np.float64)
    else:
        k = min(w / bw, h / bh)
        kw, kh = k * bw / w, k * bh / h
        m = np.array([[kw, 0, (1 - kw) / 2], [0, kh, (1 - kh) / 2], [0, 0, 1.0]])
    # warping reads only a few pixels around each point, so a much larger B is made smaller first
    q = cv2.perspectiveTransform(np.array([[[0, 0], [1, 0], [1, 1], [0, 1]]], np.float64), m)[0] * (w, h)
    e = np.hypot(*(np.roll(q, -1, 0) - q).T)
    tw, th = min(bw, max(1, math.ceil(max(e[0], e[2])))), min(bh, max(1, math.ceil(max(e[1], e[3]))))
    if tw < bw or th < bh:
        b = cv2.resize(b, (tw, th), interpolation=cv2.INTER_AREA)
        bw, bh = tw, th
    # the matrix measures from the edge of the picture, OpenCV from the middle of the first pixel
    m = _shift(-0.5) @ np.diag([w, h, 1.0]) @ m @ np.diag([1 / bw, 1 / bh, 1.0]) @ _shift(0.5)
    return cv2.warpPerspective(b, m, (w, h), flags=cv2.INTER_CUBIC)


def _shift(by: float) -> np.ndarray:
    return np.array([[1, 0, by], [0, 1, by], [0, 0, 1.0]])


def changes(a: np.ndarray, b: np.ndarray, amount: float,
            matrix: list[list[float]] | None) -> tuple[np.ndarray, float]:
    """A in grey with what is different in B on it, from yellow (a little) to red (a lot), and the part of the shared
    area that is different. ``amount`` (0 to 1) says how small a difference counts. A pixel counts only when it does not
    fit any of its neighbours in the other picture, so edges that are off by a pixel stay quiet."""
    h, w = a.shape[:2]
    k = min(1.0, CHANGE_SIDE / max(h, w))
    sw, sh = max(1, round(w * k)), max(1, round(h * k))
    small = cv2.resize(a, (sw, sh), interpolation=cv2.INTER_AREA) if k < 1 else a
    over = _fit(b, sw, sh, matrix)
    there = _fit(np.full((*b.shape[:2], 1), 255, np.uint8), sw, sh, matrix) > 250
    x, y = (cv2.GaussianBlur(p, (3, 3), 0).astype(np.int16) for p in (small, over))
    if there.any():  # one picture a bit lighter all over is not a change
        y += np.round(np.median(x[there], 0) - np.median(y[there], 0)).astype(np.int16)
    near = np.ones((3, 3), np.uint8)
    off = np.zeros((sh, sw), np.int16)
    for p, q in ((x, y), (y, x)):
        off = np.maximum(off, np.maximum(p - cv2.dilate(q, near), cv2.erode(q, near) - p).max(2))
    off[~there] = 0
    least = 6 + 60 * (1 - amount)
    hit = cv2.morphologyEx((off > least).astype(np.uint8), cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))
    spots: Any  # the type labels of OpenCV and NumPy disagree here
    n, spots, stats, _ = cv2.connectedComponentsWithStats(hit, connectivity=8)
    big = stats[:, cv2.CC_STAT_AREA] >= 6  # single dots are noise
    big[0] = False
    mask = big[spots] if n > 1 else np.zeros_like(there)
    far: np.ndarray = cv2.dilate(off, np.ones((5, 5), np.uint8)).astype(np.float32)
    strong = np.clip((far - least) / 90, 0, 1).astype(np.float32)
    share = int(np.count_nonzero(mask)) / max(1, int(np.count_nonzero(there)))
    cover = cv2.resize(mask.astype(np.float32), (w, h), interpolation=cv2.INTER_LINEAR)[..., None]
    red = cv2.resize(strong, (w, h), interpolation=cv2.INTER_LINEAR)[..., None]
    grey = np.repeat(a.mean(2, keepdims=True, dtype=np.float32), 3, 2) * 0.6
    paint = np.array([255, 205, 0], np.float32) * (1 - red) + np.array([255, 40, 20], np.float32) * red
    return np.clip(grey * (1 - 0.8 * cover) + paint * 0.8 * cover, 0, 255).astype(np.uint8), share


def draw(a: np.ndarray, b: np.ndarray, mode: str, amount: float, matrix: list[list[float]] | None) -> np.ndarray:
    h, w = a.shape[:2]
    over = _fit(b, w, h, matrix)
    if mode == "side":
        return np.hstack([a, np.full((h, max(4, w // 150), 3), 255, np.uint8), over])
    if mode == "changes":
        return changes(a, b, amount, matrix)[0]
    if mode == "difference":
        return cv2.absdiff(a, over)
    if mode == "blend":
        there = _fit(np.full((*b.shape[:2], 1), 255, np.uint8), w, h, matrix) > 127  # where B ends, A stays as it is
        return np.where(there[..., None], cv2.addWeighted(a, 1 - amount, over, amount, 0), a)
    out = a.copy()
    line = max(2, min(w, h) // 300)
    if mode == "across":
        x = round(amount * w)
        out[:, x:] = over[:, x:]
        out[:, max(0, x - line // 2):x + line - line // 2] = 255
    else:
        y = round(amount * h)
        out[y:] = over[y:]
        out[max(0, y - line // 2):y + line - line // 2] = 255
    return out


def export(ctx: CaseContext, a: tuple[int, int | None], b: tuple[int, int | None], mode: str, amount: float,
           matrix: list[list[float]] | None) -> dict[str, Any]:
    (ea, pa), (eb, pb) = picture(ctx, *a), picture(ctx, *b)
    data = enhance.encode_png(draw(pa, pb, mode, amount, matrix), 6)
    sha = hashlib.sha256(data).hexdigest()
    name = f"compare-{datetime.now(UTC).strftime('%Y%m%d-%H%M%S-%f')[:-3]}-item{ea.id}-item{eb.id}.png"
    ctx.exports.mkdir(parents=True, exist_ok=True)
    (ctx.exports / name).write_bytes(data)
    ctx.audit.log("compare.export", "evidence", a[0], {
        "file": name, "sha256": sha, "a": {"id": ea.id, "frame": a[1]}, "b": {"id": eb.id, "frame": b[1]}, "mode": mode,
        "amount": round(amount, 4), "lined_up": json.dumps(matrix) if matrix else None})
    return {"name": name, "path": str(ctx.exports / name), "sha256": sha, "size": len(data)}
