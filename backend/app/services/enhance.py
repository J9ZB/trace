"""Image enhancement and forensic views (SPEC §7).

A *recipe* is a list of steps, each ``{"op": <name>, **params}``, applied in order to an 8-bit RGB image.
Everything here is deterministic: the same input pixels and the same recipe always give the same output pixels
(checked against golden hashes in the tests). Nothing is generated: every step is a fixed, documented
transformation of the pixels that are already there.

Each op is described in ``OPS`` (label, group, parameters with defaults and limits). The frontend builds its
controls from that table, and ``validate_recipe`` checks and fills in parameters, so what is recorded with a saved
version is exactly what was run.
"""

from __future__ import annotations

import hashlib
import json
import math
from dataclasses import dataclass, field
from typing import Any

import cv2
import numpy as np
from PIL import Image

ENHANCE_VERSION = 1  # bump when any op's output changes for the same parameters

Array = np.ndarray


class RecipeError(ValueError):
    """A recipe step is unknown or has a bad parameter. The message names the step."""


# ---------------------------------------------------------------- parameter schema

@dataclass(frozen=True)
class P:
    """One parameter: kind is int | float | choice | points | bool."""

    name: str
    label: str
    kind: str
    default: Any
    min: float | None = None
    max: float | None = None
    step: float | None = None
    choices: tuple[str, ...] = ()
    hint: str = ""

    def to_dict(self) -> dict[str, Any]:
        d: dict[str, Any] = {"name": self.name, "label": self.label, "kind": self.kind, "default": self.default}
        for k in ("min", "max", "step", "hint"):
            v = getattr(self, k)
            if v not in (None, ""):
                d[k] = v
        if self.choices:
            d["choices"] = list(self.choices)
        return d


@dataclass(frozen=True)
class OpSpec:
    name: str
    label: str
    group: str  # adjust | geometry | forensic
    description: str
    params: tuple[P, ...] = ()
    indicator: bool = False  # forensic views are indicators, not conclusions
    method: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {"op": self.name, "label": self.label, "group": self.group, "description": self.description,
                "params": [p.to_dict() for p in self.params], "indicator": self.indicator, "method": self.method}


@dataclass
class Result:
    image: Array
    report: dict[str, Any] = field(default_factory=dict)


# ---------------------------------------------------------------- helpers

def to_rgb(img: Array) -> Array:
    if img.ndim == 2:
        return np.ascontiguousarray(np.stack([img] * 3, axis=-1))
    return np.ascontiguousarray(img)


def gray(img: Array) -> Array:
    return cv2.cvtColor(img, cv2.COLOR_RGB2GRAY)


def lut(img: Array, table: Array) -> Array:
    return cv2.LUT(img, np.clip(np.round(table), 0, 255).astype(np.uint8))


def clip_u8(a: Array) -> Array:
    return np.clip(np.round(a), 0, 255).astype(np.uint8)


def odd(n: float) -> int:
    k = max(1, int(round(n)))
    return k if k % 2 else k + 1


def jpeg_roundtrip(img: Array, quality: int) -> Array:
    ok, buf = cv2.imencode(".jpg", cv2.cvtColor(img, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, int(quality)])
    if not ok:
        raise RecipeError("JPEG re-encoding failed")
    return cv2.cvtColor(cv2.imdecode(buf, cv2.IMREAD_COLOR), cv2.COLOR_BGR2RGB)


def normalise(a: Array, lo_pct: float = 0.0, hi_pct: float = 100.0) -> Array:
    """Stretch ``a`` linearly so the given percentiles map to 0 and 255."""
    lo, hi = (float(np.percentile(a, lo_pct)), float(np.percentile(a, hi_pct)))
    if hi - lo < 1e-9:
        return np.zeros(a.shape, np.uint8)
    return clip_u8((a.astype(np.float32) - lo) * (255.0 / (hi - lo)))


def _box(img: Array, p: dict[str, Any]) -> tuple[int, int, int, int]:
    h, w = img.shape[:2]
    x0 = int(round(p["x"] * w))
    y0 = int(round(p["y"] * h))
    x1 = int(round((p["x"] + p["w"]) * w))
    y1 = int(round((p["y"] + p["h"]) * h))
    x0, x1 = max(0, min(x0, w - 1)), max(1, min(x1, w))
    y0, y1 = max(0, min(y0, h - 1)), max(1, min(y1, h))
    if x1 <= x0 or y1 <= y0:
        raise RecipeError("The crop area is empty")
    return x0, y0, x1, y1


# ---------------------------------------------------------------- adjust ops

def op_grayscale(img: Array, p: dict[str, Any]) -> Result:
    return Result(to_rgb(gray(img)))


def op_invert(img: Array, p: dict[str, Any]) -> Result:
    return Result(255 - img)


def op_levels(img: Array, p: dict[str, Any]) -> Result:
    black, white, g = float(p["black"]), float(p["white"]), float(p["gamma"])
    if white <= black:
        raise RecipeError("Levels: white point must be above the black point")
    x = np.clip((np.arange(256, dtype=np.float64) - black) / (white - black), 0, 1)
    return Result(lut(img, 255.0 * x ** (1.0 / g)))


def op_contrast(img: Array, p: dict[str, Any]) -> Result:
    alpha = 1.0 + float(p["contrast"]) / 100.0
    beta = float(p["brightness"]) * 2.55
    x = np.arange(256, dtype=np.float64)
    return Result(lut(img, (x - 128.0) * alpha + 128.0 + beta))


def op_clahe(img: Array, p: dict[str, Any]) -> Result:
    lab = cv2.cvtColor(img, cv2.COLOR_RGB2LAB)
    t = int(p["tile"])
    lab[..., 0] = cv2.createCLAHE(clipLimit=float(p["clip"]), tileGridSize=(t, t)).apply(lab[..., 0])
    return Result(cv2.cvtColor(lab, cv2.COLOR_LAB2RGB))


def op_equalize(img: Array, p: dict[str, Any]) -> Result:
    ycc = cv2.cvtColor(img, cv2.COLOR_RGB2YCrCb)
    ycc[..., 0] = cv2.equalizeHist(ycc[..., 0])
    return Result(cv2.cvtColor(ycc, cv2.COLOR_YCrCb2RGB))


def op_unsharp(img: Array, p: dict[str, Any]) -> Result:
    f = img.astype(np.float32)
    blur = cv2.GaussianBlur(f, (0, 0), float(p["sigma"]))
    detail = f - blur
    if float(p["threshold"]) > 0:
        detail[np.abs(detail) < float(p["threshold"])] = 0
    return Result(clip_u8(f + float(p["amount"]) * detail))


def op_denoise(img: Array, p: dict[str, Any]) -> Result:
    s = float(p["strength"])
    m = p["method"]
    if m == "nlmeans":
        out = cv2.fastNlMeansDenoisingColored(img, None, s, s, 7, 21)
    elif m == "bilateral":
        out = cv2.bilateralFilter(img, 9, s * 5, 9)
    elif m == "median":
        out = cv2.medianBlur(img, odd(s / 2))
    else:  # gaussian
        out = cv2.GaussianBlur(img, (0, 0), max(0.3, s / 5))
    return Result(out)


def op_edges(img: Array, p: dict[str, Any]) -> Result:
    g = gray(img)
    m = p["method"]
    k = odd(p["ksize"])
    if m == "canny":
        out = cv2.Canny(g, float(p["low"]), float(p["high"]), apertureSize=min(k, 7) if k >= 3 else 3, L2gradient=True)
    elif m == "sobel":
        gx = cv2.Sobel(g, cv2.CV_32F, 1, 0, ksize=min(k, 7))
        gy = cv2.Sobel(g, cv2.CV_32F, 0, 1, ksize=min(k, 7))
        out = normalise(cv2.magnitude(gx, gy), 0, 99.5)
    else:  # laplacian
        out = normalise(np.abs(cv2.Laplacian(g, cv2.CV_32F, ksize=min(k, 7))), 0, 99.5)
    return Result(to_rgb(out))


CHANNELS = ("red", "green", "blue", "hue", "saturation", "value", "lightness", "lab_a", "lab_b")


def op_channel(img: Array, p: dict[str, Any]) -> Result:
    c = p["channel"]
    if c in ("red", "green", "blue"):
        out = img[..., ("red", "green", "blue").index(c)]
    elif c in ("hue", "saturation", "value"):
        hsv = cv2.cvtColor(img, cv2.COLOR_RGB2HSV_FULL)
        out = hsv[..., ("hue", "saturation", "value").index(c)]
    else:
        lab = cv2.cvtColor(img, cv2.COLOR_RGB2LAB)
        out = lab[..., ("lightness", "lab_a", "lab_b").index(c)]
    return Result(to_rgb(np.ascontiguousarray(out)))


def op_horizon_band(img: Array, p: dict[str, Any]) -> Result:
    """Boost local contrast inside a horizontal band (e.g. a distant skyline) and dim everything else."""
    h = img.shape[0]
    top, bottom = sorted((float(p["top"]), float(p["bottom"])))
    y0, y1 = int(round(top * h)), int(round(bottom * h))
    if y1 - y0 < 2:
        raise RecipeError("Horizon band: the band is too thin (drag its top and bottom apart)")
    out = (img.astype(np.float32) * (1.0 - float(p["dim"]))).round().astype(np.uint8)
    band = cv2.cvtColor(np.ascontiguousarray(img[y0:y1]), cv2.COLOR_RGB2LAB)
    L = cv2.createCLAHE(clipLimit=float(p["strength"]), tileGridSize=(8, 2)).apply(band[..., 0])
    band[..., 0] = normalise(L, 0.5, 99.5)
    out[y0:y1] = cv2.cvtColor(band, cv2.COLOR_LAB2RGB)
    return Result(out, {"band_rows": [y0, y1]})


# ---------------------------------------------------------------- geometry ops

def op_crop(img: Array, p: dict[str, Any]) -> Result:
    x0, y0, x1, y1 = _box(img, p)
    return Result(np.ascontiguousarray(img[y0:y1, x0:x1]), {"crop_px": [x0, y0, x1 - x0, y1 - y0]})


def op_rotate(img: Array, p: dict[str, Any]) -> Result:
    codes = {"90": cv2.ROTATE_90_CLOCKWISE, "180": cv2.ROTATE_180, "270": cv2.ROTATE_90_COUNTERCLOCKWISE}
    return Result(cv2.rotate(img, codes[str(p["angle"])]))


def op_flip(img: Array, p: dict[str, Any]) -> Result:
    return Result(cv2.flip(img, 1 if p["axis"] == "horizontal" else 0))


def op_perspective(img: Array, p: dict[str, Any]) -> Result:
    """Map four points (top-left, top-right, bottom-right, bottom-left, as fractions of the image) to a rectangle.
    New pixel positions are filled by bilinear interpolation of existing pixels."""
    h, w = img.shape[:2]
    src = np.array([[x * w, y * h] for x, y in p["points"]], dtype=np.float32)
    wt = float(np.hypot(*(src[1] - src[0])))
    wb = float(np.hypot(*(src[2] - src[3])))
    hl = float(np.hypot(*(src[3] - src[0])))
    hr = float(np.hypot(*(src[2] - src[1])))
    ow, oh = int(round(max(wt, wb))), int(round(max(hl, hr)))
    if ow < 2 or oh < 2:
        raise RecipeError("Perspective: the four points are too close together")
    if ow * oh > 64_000_000:
        raise RecipeError("Perspective: the corrected image would be too large")
    dst = np.array([[0, 0], [ow - 1, 0], [ow - 1, oh - 1], [0, oh - 1]], dtype=np.float32)
    m = cv2.getPerspectiveTransform(src, dst)
    out = cv2.warpPerspective(img, m, (ow, oh), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT)
    return Result(out, {"output_size": [ow, oh], "matrix": [[round(v, 8) for v in row] for row in m.tolist()]})


EYE = 0.75  # the clear front of an eye is a ball of about 7.8 mm radius; the coloured part shows the middle 5.9 mm


def op_reflection(img: Array, p: dict[str, Any]) -> Result:
    """What a shiny ball or an eye reflects, as a camera standing at the ball would see it. The ball is taken as a
    perfect mirror seen from far away. The picture is turned the right way round, so mirrored writing reads normally.
    No detail is added."""
    x0, y0, x1, y1 = _box(img, p)
    bw, bh = x1 - x0, y1 - y0
    if min(bw, bh) < 8:
        raise RecipeError("Reflection: the ball is too small, zoom in and draw a larger box")
    reach = EYE if p["shape"] == "eye" else 1.0
    side = int(np.clip(max(bw, bh) * 2, 256, 1600))
    t = math.tan(math.radians(p["fov"] / 2))
    v, u = np.mgrid[0:side, 0:side].astype(np.float32)
    a, b = ((u + 0.5) / side * 2 - 1) * t, ((v + 0.5) / side * 2 - 1) * t
    # looking out of the picture at the camera: right in the new picture is left in the photo. y points down
    d = np.stack([-a, b, np.ones_like(a)], -1)
    d /= np.linalg.norm(d, axis=-1, keepdims=True)
    yaw, pitch = math.radians(p["turn"]), math.radians(p["tilt"])
    cy, sy, cp, sp = math.cos(yaw), math.sin(yaw), math.cos(pitch), math.sin(pitch)
    x, y, z = d[..., 0], d[..., 1] * cp - d[..., 2] * sp, d[..., 1] * sp + d[..., 2] * cp
    x, z = x * cy - z * sy, x * sy + z * cy
    # a mirror's surface points halfway between the ray that arrives and the ray that leaves
    n = np.sqrt(np.maximum(x * x + y * y + (z + 1) ** 2, 1e-9))
    nx, ny = x / n / reach, y / n / reach
    inside = (nx * nx + ny * ny) <= 0.985
    out = cv2.remap(img, (x0 + (nx + 1) / 2 * bw - 0.5).astype(np.float32),
                    (y0 + (ny + 1) / 2 * bh - 0.5).astype(np.float32), cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
    out[~inside] = 0
    seen = round(2 * math.degrees(2 * math.asin(reach * math.sqrt(0.985))))
    return Result(out, {"ball_px": [x0, y0, bw, bh], "output_size": [side, side], "reflects_degrees": min(seen, 360)})


# ---------------------------------------------------------------- forensic views

def op_ela(img: Array, p: dict[str, Any]) -> Result:
    """Error Level Analysis: re-save as JPEG at a known quality and show how much each pixel changed.
    Areas that change a lot more than similar-looking areas were compressed differently (e.g. pasted in)."""
    q = int(p["quality"])
    diff = cv2.absdiff(img, jpeg_roundtrip(img, q)).astype(np.float32)
    out = clip_u8(diff * float(p["scale"]))
    d = diff.max(axis=2)
    return Result(out, {"quality": q, "mean_error": round(float(d.mean()), 4), "max_error": int(d.max()),
                        "p99_error": round(float(np.percentile(d, 99)), 4)})


def op_noise(img: Array, p: dict[str, Any]) -> Result:
    """Noise residual: the image minus a median-filtered copy, amplified. Pasted or retouched areas often carry
    noise that does not match the rest of the picture."""
    k = 2 * int(p["radius"]) + 1
    resid = img.astype(np.float32) - cv2.medianBlur(img, k).astype(np.float32)
    out = clip_u8(np.abs(resid) * float(p["amplify"]))
    return Result(out, {"mean_residual": round(float(np.abs(resid).mean()), 4)})


def op_jpeg_ghost(img: Array, p: dict[str, Any]) -> Result:
    """JPEG ghost: difference after re-saving at one quality, averaged over 8×8 blocks. Areas that were already
    saved at (about) that quality change least and show up dark."""
    q = int(p["quality"])
    sq = (img.astype(np.float32) - jpeg_roundtrip(img, q).astype(np.float32)) ** 2
    d = cv2.blur(sq.mean(axis=2), (8, 8))
    return Result(to_rgb(normalise(d)), {"quality": q, "min": round(float(d.min()), 4), "max": round(float(d.max()), 4),
                                         "mean": round(float(d.mean()), 4)})


def op_clone(img: Array, p: dict[str, Any]) -> Result:
    """Copy-move indicator: ORB keypoints matched against the same image. Pairs of near-identical patches that
    sit far apart are drawn as lines. Repetitive textures (bricks, tiles) also match; read it as a hint."""
    g = gray(img)
    orb = cv2.ORB_create(  # type: ignore[attr-defined]
        nfeatures=int(p["features"]), fastThreshold=10)
    kps, desc = orb.detectAndCompute(g, None)
    pairs: list[tuple[float, float, float, float, int]] = []
    if desc is not None and len(kps) > 2:
        matches = cv2.BFMatcher(cv2.NORM_HAMMING, crossCheck=False).knnMatch(desc, desc, k=3)
        seen: set[tuple[int, int]] = set()
        min_d = float(p["min_distance"])
        for ms in matches:
            for m in ms[1:]:
                if m.distance > int(p["max_hamming"]) or m.queryIdx == m.trainIdx:
                    continue
                a, b = kps[m.queryIdx].pt, kps[m.trainIdx].pt
                if np.hypot(a[0] - b[0], a[1] - b[1]) < min_d:
                    continue
                key = (min(m.queryIdx, m.trainIdx), max(m.queryIdx, m.trainIdx))
                if key in seen:
                    continue
                seen.add(key)
                pairs.append((a[0], a[1], b[0], b[1], int(m.distance)))
    pairs.sort()
    out = (img.astype(np.float32) * 0.45).round().astype(np.uint8)
    for x0, y0, x1, y1, _d in pairs:
        p0, p1 = (int(round(x0)), int(round(y0))), (int(round(x1)), int(round(y1)))
        cv2.line(out, p0, p1, (45, 212, 191), 1, cv2.LINE_8)
        cv2.circle(out, p0, 3, (250, 204, 21), 1, cv2.LINE_8)
        cv2.circle(out, p1, 3, (250, 204, 21), 1, cv2.LINE_8)
    return Result(out, {"keypoints": len(kps), "pairs": len(pairs),
                        "sample_pairs": [[round(v, 1) for v in pr[:4]] for pr in pairs[:200]]})


def op_gradient(img: Array, p: dict[str, Any]) -> Result:
    """Luminance gradient: direction as colour, strength as brightness. Lighting that changes direction
    abruptly, or edges with an odd halo, can point to compositing."""
    g = gray(img).astype(np.float32)
    gx = cv2.Sobel(g, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(g, cv2.CV_32F, 0, 1, ksize=3)
    mag = cv2.magnitude(gx, gy)
    ang = (np.degrees(np.arctan2(gy, gx)) + 180.0) % 360.0
    hsv = np.empty(img.shape, np.uint8)
    hsv[..., 0] = np.round(ang / 2.0).astype(np.uint8) % 180
    hsv[..., 1] = 255
    hsv[..., 2] = normalise(mag, 0, float(p["clip_percentile"]))
    return Result(cv2.cvtColor(hsv, cv2.COLOR_HSV2RGB))


# ---------------------------------------------------------------- registry

OPS: dict[str, tuple[OpSpec, Any]] = {}


def _reg(spec: OpSpec, fn: Any) -> None:
    OPS[spec.name] = (spec, fn)


_reg(OpSpec("levels", "Levels / gamma", "adjust", "Set black and white points and gamma.", (
    P("black", "Black point", "int", 0, 0, 254, 1), P("white", "White point", "int", 255, 1, 255, 1),
    P("gamma", "Gamma", "float", 1.0, 0.1, 5.0, 0.05))), op_levels)
_reg(OpSpec("contrast", "Contrast / brightness", "adjust", "Linear contrast around mid-grey, plus brightness.", (
    P("contrast", "Contrast", "int", 30, -100, 300, 1), P("brightness", "Brightness", "int", 0, -100, 100, 1))),
    op_contrast)
_reg(OpSpec("clahe", "CLAHE (local contrast)", "adjust",
            "Contrast-limited adaptive histogram equalisation on lightness.", (
                P("clip", "Clip limit", "float", 2.0, 0.5, 40.0, 0.5),
                P("tile", "Tiles", "int", 8, 2, 32, 1))), op_clahe)
_reg(OpSpec("equalize", "Histogram equalisation", "adjust", "Global histogram equalisation of luma."), op_equalize)
_reg(OpSpec("unsharp", "Unsharp mask", "adjust", "Sharpen by adding back the difference from a blurred copy.", (
    P("sigma", "Radius (σ)", "float", 2.0, 0.3, 20.0, 0.1), P("amount", "Amount", "float", 1.0, 0.0, 5.0, 0.1),
    P("threshold", "Threshold", "int", 0, 0, 255, 1))), op_unsharp)
_reg(OpSpec("denoise", "Denoise", "adjust", "Reduce noise (non-local means, bilateral, median or Gaussian).", (
    P("method", "Method", "choice", "median", choices=("nlmeans", "bilateral", "median", "gaussian")),
    P("strength", "Strength", "float", 6.0, 1.0, 30.0, 0.5,
      hint="Non-local means is slow on large images"))), op_denoise)
_reg(OpSpec("edges", "Edge detection", "adjust", "Canny, Sobel magnitude or Laplacian on greyscale.", (
    P("method", "Method", "choice", "canny", choices=("canny", "sobel", "laplacian")),
    P("low", "Canny low", "int", 50, 0, 500, 1), P("high", "Canny high", "int", 150, 1, 1000, 1),
    P("ksize", "Kernel", "int", 3, 1, 7, 2))), op_edges)
_reg(OpSpec("channel", "Channel isolation", "adjust", "Show one colour channel as greyscale.", (
    P("channel", "Channel", "choice", "red", choices=CHANNELS),)), op_channel)
_reg(OpSpec("grayscale", "Greyscale", "adjust", "Convert to luma (BT.601)."), op_grayscale)
_reg(OpSpec("invert", "Invert", "adjust", "Negative image."), op_invert)
_reg(OpSpec("horizon_band", "Horizon band boost", "adjust",
            "Boost local contrast inside a horizontal band and dim the rest. Drag the band on the image.", (
                P("top", "Band top", "float", 0.35, 0.0, 1.0, 0.005),
                P("bottom", "Band bottom", "float", 0.55, 0.0, 1.0, 0.005),
                P("strength", "Strength", "float", 4.0, 1.0, 20.0, 0.5),
                P("dim", "Dim outside", "float", 0.6, 0.0, 1.0, 0.05))), op_horizon_band)
_reg(OpSpec("crop", "Crop", "geometry", "Keep a rectangle. Drag it on the image.", (
    P("x", "Left", "float", 0.1, 0.0, 1.0, 0.001), P("y", "Top", "float", 0.1, 0.0, 1.0, 0.001),
    P("w", "Width", "float", 0.8, 0.001, 1.0, 0.001), P("h", "Height", "float", 0.8, 0.001, 1.0, 0.001))), op_crop)
_reg(OpSpec("perspective", "Perspective correction", "geometry",
            "Drag the four corners (top-left, top-right, bottom-right, bottom-left) onto a flat surface "
            "to straighten it.", (
                P("points", "Corners", "points", [[0.1, 0.1], [0.9, 0.1], [0.9, 0.9], [0.1, 0.9]]),)), op_perspective)
_reg(OpSpec("reflection", "Flatten a reflection", "geometry",
            "Shows what a shiny ball or an eye reflects as a normal picture. Drag the box so it fits the edge of the "
            "ball, or of the coloured part of the eye.", (
                P("x", "Left", "float", 0.35, 0.0, 1.0, 0.001), P("y", "Top", "float", 0.35, 0.0, 1.0, 0.001),
                P("w", "Width", "float", 0.3, 0.001, 1.0, 0.001), P("h", "Height", "float", 0.3, 0.001, 1.0, 0.001),
                P("shape", "Shape", "choice", "ball", choices=("ball", "eye")),
                P("fov", "Width of view (°)", "float", 90.0, 20.0, 150.0, 1.0),
                P("turn", "Look right (°)", "float", 0.0, -150.0, 150.0, 1.0),
                P("tilt", "Look up (°)", "float", 0.0, -80.0, 80.0, 1.0))), op_reflection)
_reg(OpSpec("rotate", "Rotate", "geometry", "Rotate by a quarter turn (lossless).", (
    P("angle", "Angle", "choice", "90", choices=("90", "180", "270")),)), op_rotate)
_reg(OpSpec("flip", "Flip", "geometry", "Mirror the image.", (
    P("axis", "Axis", "choice", "horizontal", choices=("horizontal", "vertical")),)), op_flip)
_reg(OpSpec("ela", "Error level analysis", "forensic", op_ela.__doc__ or "", (
    P("quality", "JPEG quality", "int", 90, 50, 100, 1), P("scale", "Amplify", "float", 20.0, 1.0, 100.0, 1.0)),
    indicator=True, method="Re-save as JPEG (OpenCV/libjpeg) at the given quality; |original − re-saved| × amplify"),
    op_ela)
_reg(OpSpec("noise", "Noise residual", "forensic", op_noise.__doc__ or "", (
    P("radius", "Median radius", "int", 1, 1, 5, 1), P("amplify", "Amplify", "float", 10.0, 1.0, 50.0, 1.0)),
    indicator=True, method="|image − median filter (2r+1)| × amplify"), op_noise)
_reg(OpSpec("jpeg_ghost", "JPEG ghost", "forensic", op_jpeg_ghost.__doc__ or "", (
    P("quality", "Test quality", "int", 75, 30, 100, 1),), indicator=True,
    method="Squared difference after re-saving at the test quality, 8×8 block mean, stretched to 0–255"),
    op_jpeg_ghost)
_reg(OpSpec("clone", "Clone detection", "forensic", op_clone.__doc__ or "", (
    P("features", "Keypoints", "int", 5000, 500, 20000, 500),
    P("min_distance", "Min distance (px)", "int", 40, 5, 1000, 1),
    P("max_hamming", "Max descriptor distance", "int", 6, 0, 40, 1)), indicator=True,
    method="ORB keypoints, brute-force Hamming self-match (2nd/3rd neighbour), pairs ≥ min distance apart"),
    op_clone)
_reg(OpSpec("gradient", "Luminance gradient", "forensic", op_gradient.__doc__ or "", (
    P("clip_percentile", "Clip percentile", "float", 99.0, 90.0, 100.0, 0.5),), indicator=True,
    method="Sobel 3×3 on luma; hue = direction, value = magnitude"), op_gradient)


def ops_schema() -> list[dict[str, Any]]:
    return [spec.to_dict() for spec, _fn in OPS.values()]


# ---------------------------------------------------------------- recipes

MAX_STEPS = 24


def _check_param(spec: OpSpec, prm: P, v: Any, i: int) -> Any:
    where = f"Step {i + 1} ({spec.label}), {prm.label}"
    if prm.kind == "choice":
        v = str(v)
        if v not in prm.choices:
            raise RecipeError(f"{where}: must be one of {', '.join(prm.choices)}")
        return v
    if prm.kind == "points":
        try:
            pts = [[float(x), float(y)] for x, y in v]
        except (TypeError, ValueError) as exc:
            raise RecipeError(f"{where}: expected four [x, y] points") from exc
        if len(pts) != 4 or any(not (0 <= c <= 1) for pt in pts for c in pt):
            raise RecipeError(f"{where}: expected four points inside the image")
        return [[round(x, 6), round(y, 6)] for x, y in pts]
    if prm.kind == "bool":
        return bool(v)
    try:
        num = float(v)
    except (TypeError, ValueError) as exc:
        raise RecipeError(f"{where}: not a number") from exc
    if not np.isfinite(num):
        raise RecipeError(f"{where}: not a number")
    if prm.min is not None and num < prm.min or prm.max is not None and num > prm.max:
        raise RecipeError(f"{where}: must be between {prm.min:g} and {prm.max:g}")
    return int(round(num)) if prm.kind == "int" else round(num, 6)


def validate_recipe(recipe: Any) -> list[dict[str, Any]]:
    """Check every step and fill in defaults. Returns the normalised recipe (what is recorded)."""
    if not isinstance(recipe, list):
        raise RecipeError("A recipe is a list of steps")
    if len(recipe) > MAX_STEPS:
        raise RecipeError(f"At most {MAX_STEPS} steps")
    out = []
    for i, step in enumerate(recipe):
        if not isinstance(step, dict) or step.get("op") not in OPS:
            raise RecipeError(f"Step {i + 1}: unknown operation {step.get('op') if isinstance(step, dict) else step!r}")
        spec, _fn = OPS[step["op"]]
        norm: dict[str, Any] = {"op": spec.name}
        for prm in spec.params:
            norm[prm.name] = _check_param(spec, prm, step.get(prm.name, prm.default), i)
        out.append(norm)
    return out


def apply_recipe(img: Array, recipe: list[dict[str, Any]]) -> Result:
    """Run a validated recipe. The report collects each step's measurements (forensic numbers, crop box…)."""
    cur = to_rgb(img)
    reports: list[dict[str, Any]] = []
    for i, step in enumerate(recipe):
        spec, fn = OPS[step["op"]]
        try:
            res = fn(cur, step)
        except RecipeError as exc:
            raise RecipeError(f"Step {i + 1} ({spec.label}): {exc}") from exc
        except cv2.error as exc:
            raise RecipeError(f"Step {i + 1} ({spec.label}) failed in OpenCV: {str(exc).strip()[:200]}") from exc
        cur = to_rgb(res.image)
        if res.report or spec.indicator:
            r = {"step": i + 1, "op": spec.name, "label": spec.label, **res.report}
            if spec.indicator:
                r["indicator"] = True
                r["method"] = spec.method
            reports.append(r)
    return Result(cur, {"steps": reports, "width": int(cur.shape[1]), "height": int(cur.shape[0])})


def recipe_key(recipe: list[dict[str, Any]]) -> str:
    return json.dumps(recipe, sort_keys=True, separators=(",", ":"))


def pixel_sha256(img: Array) -> str:
    """Hash of the decoded pixels plus shape: independent of how the PNG happens to be compressed."""
    a = np.ascontiguousarray(img)
    h = hashlib.sha256(f"{a.shape}|{a.dtype}|".encode())
    h.update(a.tobytes())
    return h.hexdigest()


def tool_versions() -> dict[str, str]:
    import PIL

    return {"opencv": cv2.__version__, "numpy": np.__version__, "pillow": PIL.__version__,
            "enhance_version": str(ENHANCE_VERSION)}


# ---------------------------------------------------------------- loading, encoding, resampling

def load_rgb(path: Any) -> tuple[Array, dict[str, Any]]:
    """Decode an image file to 8-bit RGB pixels exactly as stored (EXIF orientation is reported, not applied)."""
    try:
        import pillow_heif

        pillow_heif.register_heif_opener()
    except ImportError:  # pragma: no cover - optional
        pass
    notes: list[str] = []
    with Image.open(path) as im:
        im.load()
        orientation = None
        try:
            orientation = im.getexif().get(0x0112)
        except Exception:  # noqa: BLE001 - broken EXIF must not stop the viewer
            orientation = None
        mode = im.mode
        if mode in ("I;16", "I;16B", "I;16L", "I"):
            arr = np.asarray(im, dtype=np.float64)
            notes.append("16-bit image scaled to 8 bits for display")
            arr = clip_u8(arr / 257.0) if arr.max() > 255 else clip_u8(arr)
            rgb = to_rgb(arr)
        else:
            if mode in ("RGBA", "LA", "PA") or (mode == "P" and "transparency" in im.info):
                notes.append("Alpha channel dropped (transparent areas show their stored colour)")
            rgb = np.asarray(im.convert("RGB"), dtype=np.uint8)
    info = {"mode": mode, "orientation": orientation, "notes": notes}
    if orientation and orientation != 1:
        notes.append(f"EXIF orientation {orientation} is not applied: pixels are shown as stored (use Rotate)")
    return np.ascontiguousarray(rgb), info


def encode_png(img: Array, level: int = 3) -> bytes:
    ok, buf = cv2.imencode(".png", cv2.cvtColor(img, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_PNG_COMPRESSION, level])
    if not ok:
        raise RecipeError("PNG encoding failed")
    return buf.tobytes()


def decode_png(data: bytes) -> Array:
    arr = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
    return cv2.cvtColor(arr, cv2.COLOR_BGR2RGB)


INTERPOLATIONS = {"nearest": cv2.INTER_NEAREST, "bilinear": cv2.INTER_LINEAR, "bicubic": cv2.INTER_CUBIC,
                  "lanczos": cv2.INTER_LANCZOS4}


def resample_view(img: Array, x0: float, y0: float, scale: float, out_w: int, out_h: int, interp: str,
                  background: tuple[int, int, int] = (11, 13, 16)) -> Array:
    """Render the window of ``img`` whose top-left source coordinate is (x0, y0) at ``scale`` screen pixels per
    image pixel, using the chosen interpolation. Pixel centres follow the canvas convention: output pixel u covers
    source x in [x0 + u/scale, x0 + (u+1)/scale)."""
    inv = 1.0 / scale
    m = np.array([[inv, 0.0, x0 + 0.5 * inv - 0.5], [0.0, inv, y0 + 0.5 * inv - 0.5]], dtype=np.float64)
    return cv2.warpAffine(img, m, (out_w, out_h), flags=INTERPOLATIONS[interp] | cv2.WARP_INVERSE_MAP,
                          borderMode=cv2.BORDER_CONSTANT, borderValue=background)


def thumbnail(img: Array, max_side: int) -> Array:
    h, w = img.shape[:2]
    s = max_side / max(h, w)
    if s >= 1:
        return img
    return cv2.resize(img, (max(1, round(w * s)), max(1, round(h * s))), interpolation=cv2.INTER_AREA)
