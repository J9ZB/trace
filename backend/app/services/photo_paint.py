"""Puts the original photo back on a 3D model that was made from it (SPEC §24).

A 3D maker looks at a small copy of the photo, so writing, eyes and fine patterns come out soft. The photo itself has
them. This finds out from where the photo was taken (by turning the model until it looks like the photo), lines the two
up, and paints the photo onto the part of the surface that it shows. The rest keeps the maker's colours. Without a good
match nothing is painted.
"""

from __future__ import annotations

import io
import json
import struct
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

import cv2
import numpy as np
from numpy.typing import NDArray
from PIL import Image
from scipy import ndimage, optimize

Arr = NDArray[Any]
SMALL = 96  # side of the pictures that are compared while turning the model
LEAN = 4.0
GOOD = 0.80  # the outlines must overlap by this part, or the photo is not used
SIZES = {5120: "b", 5121: "B", 5122: "h", 5123: "H", 5125: "I", 5126: "f"}
PARTS = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}


class Glb:
    """The parts of a one-piece GLB file that are needed here."""

    def __init__(self, data: bytes) -> None:
        size = struct.unpack_from("<I", data, 12)[0]
        self.doc: dict[str, Any] = json.loads(data[20:20 + size])
        self.bin = data[28 + size:]
        prim = self.doc["meshes"][0]["primitives"][0]
        at = prim["attributes"]
        self.pos = self._read(at["POSITION"]).astype(np.float32)
        self.uv = self._read(at["TEXCOORD_0"]).astype(np.float32)
        self.tri = self._read(prim["indices"]).reshape(-1, 3).astype(np.int64)
        info = self.doc["materials"][prim.get("material", 0)]["pbrMetallicRoughness"]["baseColorTexture"]
        texture = self.doc["textures"][info["index"]]
        webp = texture.get("extensions", {}).get("EXT_texture_webp", {})
        self.image_at: int = webp.get("source", texture.get("source"))
        with Image.open(io.BytesIO(self.image(self.image_at))) as im:
            self.colour = np.asarray(im.convert("RGB"))

    def _read(self, i: int) -> Arr:
        a = self.doc["accessors"][i]
        v = self.doc["bufferViews"][a["bufferView"]]
        parts = PARTS[a["type"]]
        out = np.frombuffer(self.bin, SIZES[a["componentType"]], a["count"] * parts,
                            v.get("byteOffset", 0) + a.get("byteOffset", 0))
        return out.reshape(-1, parts) if parts > 1 else out

    def image(self, i: int) -> bytes:
        v = self.doc["bufferViews"][self.doc["images"][i]["bufferView"]]
        at = v.get("byteOffset", 0)
        return self.bin[at:at + v["byteLength"]]

    def with_colour(self, jpeg: bytes) -> bytes:
        """The same shape with one colour picture, as a file that every 3D program can read."""
        doc = json.loads(json.dumps(self.doc))
        kept = sorted({a["bufferView"] for a in doc["accessors"]})
        views, body = [], b""
        for n in kept:
            v = doc["bufferViews"][n]
            at = v.get("byteOffset", 0)
            part = self.bin[at:at + v["byteLength"]]
            views.append({**v, "byteOffset": len(body)})
            body += part + b"\0" * (-len(part) % 4)
        for a in doc["accessors"]:
            a["bufferView"] = kept.index(a["bufferView"])
        views.append({"buffer": 0, "byteOffset": len(body), "byteLength": len(jpeg)})
        body += jpeg + b"\0" * (-len(jpeg) % 4)
        doc.update(bufferViews=views, buffers=[{"byteLength": len(body)}], samplers=[{}],
                   images=[{"bufferView": len(kept), "mimeType": "image/jpeg"}], textures=[{"sampler": 0, "source": 0}])
        for m in doc["materials"]:
            m["pbrMetallicRoughness"] = {"baseColorTexture": {"index": 0}}
        for key in ("extensionsUsed", "extensionsRequired"):
            doc.pop(key, None)
        return pack(doc, struct.pack("<I4s", len(body), b"BIN\0") + body)


def pack(doc: dict[str, Any], rest: bytes) -> bytes:
    text = json.dumps(doc, separators=(",", ":"), ensure_ascii=False).encode()
    text += b" " * (-len(text) % 4)
    out = struct.pack("<I4s", len(text), b"JSON") + text + rest
    return struct.pack("<4sII", b"glTF", 2, 12 + len(out)) + out


def sample(img: Arr, x: Arr, y: Arr) -> Arr:
    """Colours at places between the pixels."""
    n = x.size
    side = 4096
    rows = -(-n // side)
    mx, my = np.zeros(rows * side, np.float32), np.zeros(rows * side, np.float32)
    mx[:n], my[:n] = x.ravel(), y.ravel()
    out = cv2.remap(img, mx.reshape(rows, side), my.reshape(rows, side), cv2.INTER_LINEAR,
                    borderMode=cv2.BORDER_REPLICATE)
    return out.reshape(rows * side, *img.shape[2:])[:n]


def draw(xy: Arr, z: Arr | None, tri: Arr, w: int, h: int) -> tuple[Arr, Arr]:
    """Which triangle is seen in each pixel (-1: none) and where in it. The nearest one (smallest z) wins."""
    near = np.full(w * h, np.inf, np.float32)
    which = np.full(w * h, -1, np.int64)
    at = np.zeros((w * h, 3), np.float32)
    p = xy[tri]
    lo = np.clip(np.ceil(p.min(1) - 0.5), 0, [w, h]).astype(np.int64)
    hi = np.clip(np.floor(p.max(1) - 0.5) + 1, 0, [w, h]).astype(np.int64)
    span = np.maximum(hi - lo, 0)
    area = span[:, 0] * span[:, 1]
    order = np.nonzero(area)[0]
    cuts = np.searchsorted(np.cumsum(area[order]), np.arange(1, area.sum() // 4_000_000 + 1) * 4_000_000)
    for ids in np.split(order, np.unique(cuts)):
        if not len(ids):
            continue
        n = area[ids]
        t = np.repeat(ids, n)
        k = np.arange(len(t)) - np.repeat(np.cumsum(n) - n, n)
        px, py = lo[t, 0] + k % span[t, 0], lo[t, 1] + k // span[t, 0]
        a, b, c = p[t, 0], p[t, 1], p[t, 2]
        d = (b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (b[:, 1] - a[:, 1]) * (c[:, 0] - a[:, 0])
        x, y = px + 0.5 - a[:, 0], py + 0.5 - a[:, 1]
        with np.errstate(divide="ignore", invalid="ignore"):
            v = (x * (c[:, 1] - a[:, 1]) - y * (c[:, 0] - a[:, 0])) / d
            u = (y * (b[:, 0] - a[:, 0]) - x * (b[:, 1] - a[:, 1])) / d
            ok = (v >= -1e-4) & (u >= -1e-4) & (u + v <= 1.0001)
        t, v, u, i = t[ok], v[ok], u[ok], (py * w + px)[ok]
        bary = np.stack([1 - u - v, v, u], 1).astype(np.float32)
        depth = np.zeros(len(t), np.float32) if z is None else (z[tri[t]] * bary).sum(1).astype(np.float32)
        s = np.lexsort((depth, i))
        first = s[np.r_[True, i[s][1:] != i[s][:-1]]] if len(s) else s
        first = first[depth[first] < near[i[first]]]
        j = i[first]
        near[j], which[j], at[j] = depth[first], t[first], bary[first]
    return which.reshape(h, w), at.reshape(h, w, 3)


@dataclass
class Pose:
    yaw: float
    pitch: float
    roll: float
    lens: float  # 1 / distance of the camera; 0 means from very far away
    fit: tuple[float, float, float] = (1, 0, 0)  # size and shift into the photo
    overlap: float = 0.0
    cost: float = 9.0

    def turn(self) -> Arr:
        (cy, sy), (cp, sp), (cr, sr) = ((np.cos(a), np.sin(a)) for a in (self.yaw, self.pitch, self.roll))
        about_y = np.array([[cy, 0, -sy], [0, 1, 0], [sy, 0, cy]])
        about_x = np.array([[1, 0, 0], [0, cp, -sp], [0, sp, cp]])
        about_z = np.array([[cr, -sr, 0], [sr, cr, 0], [0, 0, 1]])
        return np.asarray((about_z @ about_x @ about_y).astype(np.float32))

    def flat(self, pos: Arr) -> tuple[Arr, Arr]:
        """x to the right, y down, and the depth away from the camera."""
        q = pos @ self.turn().T
        k = 1 / np.maximum(1 - q[:, 2] * self.lens, 0.2)
        return np.stack([q[:, 0] * k, -q[:, 1] * k], 1), -q[:, 2] / np.maximum(1 - q[:, 2] * self.lens, 0.2)

    def on_photo(self, pos: Arr) -> tuple[Arr, Arr]:
        xy, z = self.flat(pos)
        s, dx, dy = self.fit
        return xy * s + np.array([dx, dy], np.float32), z


def _box(mask: Arr) -> tuple[int, int, int, int]:
    ys, xs = np.nonzero(mask)
    return int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1


def find_pose(pos: Arr, colours: Arr, photo: Arr, mask: Arr) -> Pose:
    """Turn the model until its outline and colours look like the photo. ``fit`` is for the full photo."""
    x0, y0, x1, y1 = _box(mask)
    size = (SMALL - 8) / max(x1 - x0, y1 - y0)
    grid = np.array([[size, 0, SMALL / 2 - (x0 + x1) / 2 * size], [0, size, SMALL / 2 - (y0 + y1) / 2 * size]])
    small_mask = cv2.warpAffine(mask.astype(np.float32), grid, (SMALL, SMALL), flags=cv2.INTER_AREA) > 0.5
    k = max(1, int(1 / size))
    small = cv2.warpAffine(cv2.blur(photo, (k, k)), grid, (SMALL, SMALL)).astype(np.float32)
    bx = _box(small_mask)
    middle, wide = np.array([(bx[0] + bx[2]) / 2, (bx[1] + bx[3]) / 2]), max(bx[2] - bx[0], bx[3] - bx[1])

    def plain(img: Arr, m: Arr) -> Arr:
        """Without the overall brightness: the light in the photo is not the light on the model."""
        v = img[m]
        return (img - v.mean(0)) / (v.std() + 8)

    target = plain(small, small_mask)

    def look(p: Pose, pts: Arr, col: Arr) -> Pose:
        xy, z = p.flat(pts)
        lo, hi = xy.min(0), xy.max(0)
        s = wide / float((hi - lo).max())
        shift = middle - (lo + hi) / 2 * s
        i = np.clip((xy * s + shift).astype(np.int64), 0, SMALL - 1)
        far = np.argsort(-z, kind="stable")
        flat = i[far, 1] * SMALL + i[far, 0]
        img, seen = np.zeros((SMALL * SMALL, 3), np.float32), np.zeros(SMALL * SMALL, bool)
        img[flat], seen[flat] = col[far], True  # the nearest is written last
        got = ndimage.binary_closing(seen.reshape(SMALL, SMALL), np.ones((3, 3)))
        both = got & small_mask
        p.overlap = float(both.sum() / max(1, (got | small_mask).sum()))
        own = both & seen.reshape(SMALL, SMALL)
        if own.sum() > 50:
            off = np.abs(plain(img.reshape(SMALL, SMALL, 3), own) - target)[own].mean()
            p.cost = float(off * 0.5 + (1 - p.overlap) * 2)
        p.fit = (s / size, float((shift[0] - grid[0, 2]) / size), float((shift[1] - grid[1, 2]) / size))
        return p

    rng = np.random.default_rng(1)
    some = rng.permutation(len(pos))[:25_000]
    tries = [look(Pose(np.radians(a), np.radians(b), 0, 0.35), pos[some], colours[some])
             for a in range(0, 360, 12) for b in (-15, 0, 15, 30, 50)]
    best = sorted(tries, key=lambda p: p.cost)[:4]
    more = rng.permutation(len(pos))[:60_000]

    def cost(v: Arr) -> float:
        if not 0 <= v[3] <= 0.8:
            return 9.0
        # the maker sets things upright and photos are mostly level, so a lean has to bring a clear gain
        return look(Pose(*v), pos[more], colours[more]).cost + LEAN * float(v[2]) ** 2

    done = []
    for p in best:
        v0 = np.array([p.yaw, p.pitch, 0, 0.35])
        start = np.vstack([v0, v0 + np.diag([0.12, 0.12, 0.06, 0.2])])
        r = optimize.minimize(cost, v0, method="Nelder-Mead",
                              options={"maxfev": 110, "initial_simplex": start, "xatol": 2e-3})
        yaw, pitch, roll, lens = (float(x) for x in r.x)
        done.append(look(Pose(yaw, pitch, roll, lens), pos[more], colours[more]))
    return min(done, key=lambda p: p.cost + LEAN * p.roll**2)


def paint(glb: Glb, photo: Arr, mask: Arr, side: int,
          step: Callable[[float], None] = lambda _: None) -> tuple[Arr, Pose]:
    """The new colour picture of the model (``side`` pixels wide), and from where the photo was taken."""
    h0, w0 = glb.colour.shape[:2]
    base = cv2.resize(glb.colour, (side, side), interpolation=cv2.INTER_CUBIC) if side != w0 else glb.colour.copy()
    at_corner = sample(glb.colour, glb.uv[:, 0] * w0 - 0.5, glb.uv[:, 1] * h0 - 0.5).astype(np.float32)
    pose = find_pose(glb.pos, at_corner, photo, mask)
    step(0.45)
    if pose.overlap < GOOD:
        return base, pose

    # draw the model as the camera saw it, as large as the object is in the photo
    x0, y0, x1, y1 = _box(mask)
    pad = max(8, (max(x1 - x0, y1 - y0)) // 24)
    left, top = x0 - pad, y0 - pad
    w, h = x1 - x0 + 2 * pad, y1 - y0 + 2 * pad
    xy, z = pose.on_photo(glb.pos)
    xy = xy - np.array([left, top], np.float32)
    which, bary = draw(xy, z, glb.tri, w, h)
    seen = which >= 0
    t = glb.tri[which[seen]]
    uv = (glb.uv[t] * bary[seen][..., None]).sum(1)
    drawn = np.zeros((h, w, 3), np.uint8)
    drawn[seen] = sample(base, uv[:, 0] * side - 0.5, uv[:, 1] * side - 0.5)
    depth = np.full((h, w), np.inf, np.float32)
    depth[seen] = (z[t] * bary[seen]).sum(1)
    move = np.array([[1, 0, -left], [0, 1, -top]], np.float32)
    real = cv2.warpAffine(photo, move, (w, h), borderMode=cv2.BORDER_REPLICATE)
    real_mask = cv2.warpAffine(mask.astype(np.uint8), move, (w, h)) > 0
    step(0.6)

    # line up what is left: eyes and edges are never at exactly the same place
    both = seen & real_mask
    a, b = _alike(drawn, seen, both), _alike(real, real_mask, both)
    flow, sure = _flow(a, b)
    soft = max(3.0, max(w, h) / 90)
    inside = _shift(cv2.distanceTransform(real_mask.astype(np.uint8), cv2.DIST_L2, 5), flow)
    trust = sure * np.clip((inside - 1.5) / soft, 0, 1)
    lined, both = _shift(real, flow), seen & (inside > 0.5)
    # where the two can not be lined up exactly, the photo still gives the light, only without its details
    rough = max(w, h) / 45
    real_low, drawn_low = _smooth(lined, inside > 0.5, rough), _smooth(drawn, seen, rough)
    step(0.75)

    # every point of the surface: is it in view, and what does the photo show there
    tex, corner = draw(glb.uv * side, None, glb.tri, side, side)
    used = tex >= 0
    tt = glb.tri[tex[used]]
    bb = corner[used][..., None]
    where = (xy[tt] * bb).sum(1)
    away = (z[tt] * bb[..., 0]).sum(1)
    e1, e2 = glb.pos[tt[:, 1]] - glb.pos[tt[:, 0]], glb.pos[tt[:, 2]] - glb.pos[tt[:, 0]]
    normal = np.cross(e1, e2) @ pose.turn().T
    facing = normal[:, 2] / (np.linalg.norm(normal, axis=1) + 1e-12)
    px, py = where[:, 0] - 0.5, where[:, 1] - 0.5
    ix, iy = np.clip(np.rint(px), 0, w - 1).astype(int), np.clip(np.rint(py), 0, h - 1).astype(int)
    front = ndimage.maximum_filter(np.where(seen, depth, -np.inf), 3)[iy, ix]
    edge = cv2.distanceTransform(seen.astype(np.uint8), cv2.DIST_L2, 5)
    view = (np.clip((facing - 0.2) / 0.35, 0, 1) * (away < front + 0.012) * np.clip((edge[iy, ix] - 1.5) / soft, 0, 1)
            * sample(both.astype(np.float32), px, py))[:, None].astype(np.float32)
    fx, fy = sample(flow[..., 0], px, py) + px, sample(flow[..., 1], px, py) + py
    detail, exact = sample(real, fx, fy).astype(np.float32), sample(trust, px, py)[:, None]
    out = base.astype(np.float32)
    own = out[used]
    low, own_low = sample(real_low, px, py), sample(drawn_low, px, py)
    m = _colours(own_low, low, view[:, 0])
    own, own_low = np.clip(own @ m[:3] + m[3], 0, 255), np.clip(own_low @ m[:3] + m[3], 0, 255)
    light = np.clip((low.mean(1) + 8) / (own_low.mean(1) + 8), 0.5, 1.6)[:, None]
    shown = np.clip(own * light, 0, 255) * (1 - exact) + detail * exact
    out[used] = own * (1 - view) + shown * view
    step(0.9)
    # colour a little past the edge of each patch, or the seams show
    d, near = ndimage.distance_transform_edt(~used, return_indices=True)
    rim = (d > 0) & (d < 8)
    out[rim] = out[near[0][rim], near[1][rim]]
    return np.clip(out, 0, 255).astype(np.uint8), pose


def _smooth(img: Arr, own: Arr, k: float) -> Arr:
    m = own.astype(np.float32)
    top = cv2.GaussianBlur(img.astype(np.float32) * m[..., None], (0, 0), k)
    return np.asarray(top / (cv2.GaussianBlur(m, (0, 0), k)[..., None] + 1e-4), np.float32)


def _colours(own: Arr, wanted: Arr, weight: Arr) -> Arr:
    """The change of colour that makes the visible side look like the photo, for the sides that the photo does not show.
    Held close to "no change", so a colour that is only at the back is not thrown far off."""
    pick = np.nonzero(weight > 0.5)[0]
    pick = pick[:: max(1, len(pick) // 50_000)]
    a = np.c_[own[pick] / 255, np.ones(len(pick))].astype(np.float64)
    b = wanted[pick] / 255 - own[pick] / 255
    hold = np.diag([0.05, 0.05, 0.05, 0.05]) * max(1, len(pick))
    m = np.linalg.solve(a.T @ a + hold, a.T @ b) + np.eye(4, 3)
    m[3] *= 255
    return np.asarray(m, np.float32)


def _alike(img: Arr, own: Arr, both: Arr) -> Arr:
    """Grey, with evened-out light, and black outside the object, so that the outline counts too."""
    grey = cv2.cvtColor(img, cv2.COLOR_RGB2GRAY).astype(np.float32)
    m = own.astype(np.float32)
    k = max(img.shape[:2]) / 14
    mean = cv2.GaussianBlur(grey * m, (0, 0), k) / (cv2.GaussianBlur(m, (0, 0), k) + 1e-3)
    diff = (grey - mean) * m
    spread = float(diff[both].std()) + 1
    return np.where(own, np.clip(diff / spread * 40 + 150, 40, 255), 0).astype(np.uint8)


def _shift(img: Arr, flow: Arr) -> Arr:
    h, w = flow.shape[:2]
    gy, gx = np.mgrid[0:h, 0:w].astype(np.float32)
    return np.asarray(cv2.remap(img, gx + flow[..., 0], gy + flow[..., 1], cv2.INTER_LINEAR,
                                borderMode=cv2.BORDER_REPLICATE))


def _flow(a: Arr, b: Arr) -> tuple[Arr, Arr]:
    """How far each point of a has moved in b, and how much a and b look alike after that. First the large moves, then
    the small ones that are left. Plain areas show no movement, so they follow what is around them."""
    dis = cv2.DISOpticalFlow_create(cv2.DISOPTICAL_FLOW_PRESET_MEDIUM)  # type: ignore[attr-defined]
    size = max(a.shape)
    total = np.zeros((*a.shape, 2), np.float32)
    lines = cv2.GaussianBlur(a.astype(np.float32), (0, 0), size / 400)
    strong = np.hypot(cv2.Sobel(lines, cv2.CV_32F, 1, 0), cv2.Sobel(lines, cv2.CV_32F, 0, 1))
    strong = strong / (strong + 30) + 0.002
    for reach, blur in ((0.10, 1 / 10), (0.05, 1 / 14), (0.02, 1 / 20)):
        moved = _shift(b, total)
        there, back = dis.calc(a, moved, None), dis.calc(moved, a, None)
        miss = np.linalg.norm(there + _shift(back, there), axis=2) / size  # there and back must end at the start
        far = np.linalg.norm(there, axis=2) / size
        w = strong * np.exp(-(miss / 0.006) ** 2) * (far < reach) + 1e-6
        top = cv2.GaussianBlur(there * w[..., None], (0, 0), size * blur)
        step = top / cv2.GaussianBlur(w, (0, 0), size * blur)[..., None]
        total = step + _shift(total, step)
    k = size / 150
    off = np.abs(cv2.GaussianBlur(a.astype(np.float32), (0, 0), k)
                 - cv2.GaussianBlur(_shift(b, total).astype(np.float32), (0, 0), k))
    return total, cv2.GaussianBlur(np.clip((48 - off) / 24, 0, 1), (0, 0), k * 1.5)
