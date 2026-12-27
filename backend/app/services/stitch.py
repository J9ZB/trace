"""One wide picture out of a panning video or several photos (SPEC §21).

The pictures are only turned, bent and blended: nothing is invented. Parts that no picture shows are cut away.
"""

from __future__ import annotations

import contextlib
import json
import tempfile
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from PIL import Image

from app.core.case import CaseContext
from app.core.jobs import JobContext, JobError
from app.models import Evidence
from app.services import frames, viewer
from app.services.importer import ImportItem, import_items, remove_tree

SOURCE = "wide_picture"
MOST_FRAMES = 24
MOST_PICTURES = 20
SIDE = 1600  # the long side of every picture that goes in
MOST_PIXELS = 80_000_000
NOTE = "Joined by a computer from several pictures. Straight lines can be bent, and things that moved can be cut off " \
       "or appear twice."


def frame_numbers(idx: dict[str, Any], t0: float, t1: float) -> list[int]:
    """Up to MOST_FRAMES frames, evenly spread between two moments."""
    times = np.array(idx["times"], float)
    a = int(np.searchsorted(times, t0 - 1e-6))
    b = int(np.searchsorted(times, t1 + 1e-6)) - 1
    if b - a < 2:
        raise JobError("Choose a longer part of the video: there are fewer than 3 frames in it")
    n = min(MOST_FRAMES, b - a + 1, max(6, int((times[b] - times[a]) * 6)))
    return sorted({int(round(v)) for v in np.linspace(a, b, n)})


def _small(img: np.ndarray) -> np.ndarray:
    f = SIDE / max(img.shape[:2])
    if f < 1:
        img = cv2.resize(img, None, fx=f, fy=f, interpolation=cv2.INTER_AREA)
    return img


def _turned(img: np.ndarray, rotation: Any) -> np.ndarray:
    k = round(float(rotation or 0) / 90) % 4  # ffprobe says it anti-clockwise, as np.rot90 turns
    return np.ascontiguousarray(np.rot90(img, k)) if k else img


def _parts_of(wide: np.ndarray, pictures: list[np.ndarray]) -> list[int]:
    """Which pictures are found again in the wide one. The joining tool drops misfits silently."""
    orb = cv2.ORB_create(6000)  # type: ignore[attr-defined]
    kw, dw = orb.detectAndCompute(cv2.cvtColor(wide, cv2.COLOR_RGB2GRAY), None)
    out = []
    for i, p in enumerate(pictures):
        kp, dp = orb.detectAndCompute(cv2.cvtColor(p, cv2.COLOR_RGB2GRAY), None)
        if dw is None or dp is None:
            continue
        near = [m[0] for m in cv2.BFMatcher(cv2.NORM_HAMMING).knnMatch(dp, dw, k=2)
                if len(m) == 2 and m[0].distance < 0.8 * m[1].distance]
        if len(near) < 12:
            continue
        cv2.setRNGSeed(1)
        h, ok = cv2.findHomography(np.array([kp[m.queryIdx].pt for m in near], np.float32),
                                   np.array([kw[m.trainIdx].pt for m in near], np.float32), cv2.RANSAC, 8.0)
        if h is not None and int(ok.sum()) >= max(12, 0.25 * len(near)):
            out.append(i)
    return out


def _movement(a: np.ndarray, b: np.ndarray) -> float:
    """How far the picture moved from one frame to the next, as a share of its width. 1 when it cannot be told."""
    orb = cv2.ORB_create(800)  # type: ignore[attr-defined]
    ka, da = orb.detectAndCompute(cv2.cvtColor(a, cv2.COLOR_RGB2GRAY), None)
    kb, db = orb.detectAndCompute(cv2.cvtColor(b, cv2.COLOR_RGB2GRAY), None)
    if da is None or db is None or len(ka) < 12 or len(kb) < 12:
        return 1.0
    pairs = cv2.BFMatcher(cv2.NORM_HAMMING, crossCheck=True).match(da, db)
    if len(pairs) < 12:
        return 1.0
    src = np.array([ka[m.queryIdx].pt for m in pairs], np.float32)
    dst = np.array([kb[m.trainIdx].pt for m in pairs], np.float32)
    cv2.setRNGSeed(1)
    h, ok = cv2.findHomography(src, dst, cv2.RANSAC, 4.0)
    if h is None or int(ok.sum()) < 12:
        return 1.0
    corners = np.array([[[0, 0], [a.shape[1], 0], [a.shape[1], a.shape[0]], [0, a.shape[0]]]], np.float32)
    return float(np.linalg.norm(cv2.perspectiveTransform(corners, h) - corners, axis=2).mean() / a.shape[1])


def _crop(img: np.ndarray, seen: np.ndarray) -> np.ndarray:
    """The largest straight rectangle without empty corners."""
    f = min(1.0, 500 / max(seen.shape))
    small = cv2.resize(seen.astype(np.uint8), None, fx=f, fy=f, interpolation=cv2.INTER_AREA) > 0
    small[1:-1, 1:-1] &= small[:-2, 1:-1] & small[2:, 1:-1] & small[1:-1, :-2] & small[1:-1, 2:]
    best, box = 0, (0, 0, 0, 0)
    high = np.zeros(small.shape[1], int)
    for y, row in enumerate(small):
        high = np.where(row, high + 1, 0)
        stack: list[int] = []
        for x in range(len(high) + 1):
            h = high[x] if x < len(high) else 0
            while stack and high[stack[-1]] >= h:
                top = int(high[stack.pop()])
                left = stack[-1] + 1 if stack else 0
                if top * (x - left) > best:
                    best, box = top * (x - left), (left, y - top + 1, x, y + 1)
            stack.append(x)
    x0, y0, x1, y1 = (round(v / f) for v in box)
    if (x1 - x0) * (y1 - y0) < 0.35 * seen.sum():
        return img  # a very bent picture would lose most of itself
    return img[y0:y1, x0:x1]


_WHY = {1: "The pictures do not overlap enough, or show too little detail to line them up. Choose a part where the "
           "camera turns slowly.",
        2: "The pictures could not be lined up. The camera probably walked instead of turning on the spot.",
        3: "The pictures could not be lined up. The camera probably walked instead of turning on the spot."}


def join(j: JobContext, pictures: list[np.ndarray]) -> tuple[np.ndarray, list[int]]:
    """The wide picture (RGB) and which of the pictures are in it."""
    # Black is the sign for "no picture here" in the result, so a night sky is lifted a little above it.
    pictures = [np.maximum(_small(p), 4) for p in pictures]
    if _movement(pictures[0], pictures[-1]) < 0.06 and all(
            _movement(pictures[0], p) < 0.06 for p in pictures[1:-1]):
        raise JobError("The camera hardly moves here, so a joined picture would not be wider than one frame")
    j.update(0.45, "Joining the pictures")
    why, best = 1, None
    for mode in (cv2.Stitcher_PANORAMA, cv2.Stitcher_SCANS):
        j.check_cancelled()
        cv2.setRNGSeed(1)  # the same pictures give the same result every time
        st = cv2.Stitcher_create(mode)  # type: ignore[attr-defined]
        st.setPanoConfidenceThresh(0.8 if mode == cv2.Stitcher_PANORAMA else 0.6)
        try:
            state, out = st.stitch([cv2.cvtColor(p, cv2.COLOR_RGB2BGR) for p in pictures])
        except cv2.error:  # out of memory, or a warp that runs off to infinity
            state, out = 3, None
        if state != 0 or out is None:
            why = state if best is None else why
            continue
        if out.shape[0] * out.shape[1] > MOST_PIXELS:
            why = 3
            continue
        used = _parts_of(cv2.cvtColor(out, cv2.COLOR_BGR2RGB), pictures)
        if best is None or len(used) > len(best[1]):
            best = (out, used)
        if len(used) >= 0.7 * len(pictures):
            break
    if best is None:
        raise JobError(_WHY.get(why, _WHY[3]))
    out, used = best
    if len(used) < 2 or len(used) < 0.35 * len(pictures):
        raise JobError(f"Only {len(used)} of {len(pictures)} pictures fit together, too few for a true wide picture")
    rgb = cv2.cvtColor(out, cv2.COLOR_BGR2RGB)
    return _crop(rgb, _covered(rgb)), used


def join_frames(j: JobContext, pictures: list[np.ndarray]) -> tuple[np.ndarray, list[int], list[int]]:
    """The wide picture, which frames were offered, and which are in it. Twice the frames take about five times as
    long, so every second frame is tried first, and all of them only when those do not fit together."""
    every = list(range(len(pictures)))
    half = sorted({*every[::2], every[-1]})
    if len(half) >= 6:
        try:
            wide, used = join(j, [pictures[i] for i in half])
            if len(used) == len(half):
                return wide, half, half
        except JobError:
            pass
    wide, used = join(j, pictures)
    return wide, every, used


def _covered(rgb: np.ndarray) -> np.ndarray:
    """Where the result has a picture: all but the black that touches the edge."""
    _, areas = cv2.connectedComponents((~(rgb > 0).any(axis=2)).astype(np.uint8), connectivity=4)
    edge = np.unique(np.concatenate([areas[0], areas[-1], areas[:, 0], areas[:, -1]]))
    return ~np.isin(areas, edge[edge > 0])


def _load(ctx: CaseContext, ev: Evidence) -> np.ndarray:
    img = viewer.load_source(ctx, ev, None)[0]
    if img.ndim == 2:
        img = np.dstack([img] * 3)
    if img.dtype == np.uint16:
        img = (img >> 8).astype(np.uint8)
    return img[:, :, :3]


def make(ctx: CaseContext, j: JobContext, items: list[Evidence], t0: float | None, t1: float | None) -> dict[str, Any]:
    first = items[0]
    facts: dict[str, Any] = {"note": NOTE, "from": [{"id": e.id, "name": e.original_name, "sha256": e.sha256}
                                                    for e in items]}
    pictures: list[np.ndarray] = []
    numbers: list[int] = []
    if first.kind == "video":
        path = viewer.original_path(ctx, first)
        idx = viewer.video_index(ctx, first)
        numbers = frame_numbers(idx, t0 or 0.0, t1 if t1 is not None else float(idx["duration"]))
        for k, n in enumerate(numbers):
            j.check_cancelled()
            j.update(0.4 * k / len(numbers), f"Reading frame {k + 1} of {len(numbers)}")
            pictures.append(_small(_turned(frames.extract_frame(path, idx, n), idx.get("rotation"))))
        facts |= {"t0": idx["times"][numbers[0]], "t1": idx["times"][numbers[-1]]}
    else:
        for k, e in enumerate(items):
            j.check_cancelled()
            j.update(0.4 * k / len(items), f"Reading picture {k + 1} of {len(items)}")
            pictures.append(_small(_load(ctx, e)))
    if numbers:
        wide, offered, used = join_frames(j, pictures)
    else:
        wide, used = join(j, pictures)
        offered = list(range(len(pictures)))
    j.check_cancelled()
    facts |= {"offered": len(offered), "used": len(used)}
    if numbers:
        facts["frames"] = [numbers[i] for i in used]
    else:
        facts["used_ids"] = [items[i].id for i in used]
    j.update(0.9, "Saving")
    work = Path(tempfile.mkdtemp(prefix="wide-", dir=ctx.staging))
    try:
        name = f"{(Path(first.original_name).stem or f'item {first.id}')[:200]} wide.png"
        file = work / "wide.png"
        Image.fromarray(wide).save(file)
        report = import_items(ctx, [ImportItem(file, name, "")], source=SOURCE, source_ref=json.dumps(facts))
        if 0 not in report.ids:
            raise JobError("The wide picture could not be stored")
        return {"id": report.ids[0], "name": name, "width": wide.shape[1], "height": wide.shape[0], "used": len(used),
                "offered": len(pictures), "note": NOTE}
    finally:
        with contextlib.suppress(OSError):
            remove_tree(work)


def origin_of(ev: Evidence) -> dict[str, Any] | None:
    if ev.source != SOURCE:
        return None
    with contextlib.suppress(ValueError, TypeError):
        facts = json.loads(ev.source_ref or "")
        return facts if isinstance(facts, dict) else None
    return None
