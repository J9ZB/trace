"""Exact video frame access (SPEC §7, video viewer).

Frame numbers are defined by the video's own presentation timestamps (PTS), read from the container's packet index
with ffprobe (no decoding needed). Frame *n* is the n-th timestamp in presentation order, so the numbering is right
for variable-frame-rate video too. Extracting frame *n* asks ffmpeg for the first frame at or after that timestamp
(accurate seek), which is the same frame the viewer shows when paused.
"""

from __future__ import annotations

import json
import threading
from pathlib import Path
from typing import Any

import numpy as np

from app.services.tools import MEDIA_ONLY, _run, tool

INDEX_VERSION = 1
_locks: dict[str, threading.Lock] = {}
_guard = threading.Lock()


class FrameError(RuntimeError):
    pass


def _lock(key: str) -> threading.Lock:
    with _guard:
        return _locks.setdefault(key, threading.Lock())


def build_index(path: Path) -> dict[str, Any]:
    """Timestamps of every video frame (seconds from the stream start), plus stream facts."""
    probe = _run([tool("ffprobe"), "-v", "error", *MEDIA_ONLY, "-select_streams", "v:0", "-show_entries",
                  "stream=width,height,r_frame_rate,avg_frame_rate,start_time,duration,codec_name,nb_frames:"
                  "stream_side_data=rotation", "-of", "json", str(path)], timeout=120)
    if probe.returncode != 0:
        raise FrameError(f"ffprobe failed: {probe.stderr.decode(errors='replace').strip()[:300]}")
    streams = json.loads(probe.stdout or b"{}").get("streams") or []
    if not streams:
        raise FrameError("No video stream in this file")
    st = streams[0]
    proc = _run([tool("ffprobe"), "-v", "error", *MEDIA_ONLY, "-select_streams", "v:0", "-show_entries",
                 "packet=pts_time", "-of", "csv=p=0", str(path)], timeout=900)
    if proc.returncode != 0:
        raise FrameError(f"ffprobe could not read the packet index: {proc.stderr.decode(errors='replace')[:300]}")
    pts = sorted(float(x) for x in proc.stdout.decode().split() if x.strip() and x.strip() != "N/A")
    if not pts:
        raise FrameError("The video has no frames with timestamps")
    try:
        start = float(st.get("start_time") or pts[0])
    except ValueError:
        start = pts[0]
    times = [round(t - start, 6) for t in pts]
    deltas = np.diff(np.array(times)) if len(times) > 1 else np.array([0.0])
    med = float(np.median(deltas)) if len(times) > 1 else 0.0
    cfr = bool(len(times) > 1 and float(np.max(np.abs(deltas - med))) < 1e-3)

    def rate(s: str | None) -> float | None:
        try:
            a, b = (s or "0/0").split("/")
            return float(a) / float(b) if float(b) else None
        except ValueError:
            return None

    if cfr:
        fps = (len(times) - 1) / (times[-1] - times[0])  # whole span: no rounding error from one delta
    else:
        fps = (1.0 / med) if med > 0 else (rate(st.get("avg_frame_rate")) or rate(st.get("r_frame_rate")) or 0.0)
    duration = times[-1] + (med if med > 0 else 0.0)
    rotation = None
    for sd in st.get("side_data_list") or []:
        if "rotation" in sd:
            rotation = sd["rotation"]
    return {"version": INDEX_VERSION, "count": len(times), "fps": round(fps, 4), "cfr": cfr, "start_time": start,
            "duration": round(duration, 6), "width": st.get("width"), "height": st.get("height"),
            "codec": st.get("codec_name"), "rotation": rotation, "times": times}


def index_for(path: Path, cache_dir: Path) -> dict[str, Any]:
    """Cached frame index (``cache_dir/index.json``)."""
    f = cache_dir / "index.json"
    with _lock(str(f)):
        if f.exists():
            try:
                data: dict[str, Any] = json.loads(f.read_text(encoding="utf-8"))
                if data.get("version") == INDEX_VERSION:
                    return data
            except (OSError, ValueError):
                pass
        data = build_index(path)
        cache_dir.mkdir(parents=True, exist_ok=True)
        f.write_text(json.dumps(data), encoding="utf-8")
        return data


def public_index(idx: dict[str, Any]) -> dict[str, Any]:
    """What the viewer needs. Constant-rate video sends no timestamp list (frame n is at n / fps)."""
    out = {k: v for k, v in idx.items() if k != "times"}
    if not idx["cfr"]:
        out["times"] = idx["times"]
    out["first_time"] = idx["times"][0]
    return out


def frame_time(idx: dict[str, Any], n: int) -> float:
    if not 0 <= n < idx["count"]:
        raise FrameError(f"Frame {n} is out of range (the video has {idx['count']} frames, numbered from 0)")
    return float(idx["times"][n])


def extract_frame(path: Path, idx: dict[str, Any], n: int) -> np.ndarray:
    """Decode frame ``n`` as 8-bit RGB (rotation metadata is not applied: pixels as stored)."""
    t = frame_time(idx, n)
    times = idx["times"]
    # seek a hair before the frame's timestamp so float rounding can never skip it
    prev_gap = t - times[n - 1] if n > 0 else 1.0
    ss = max(0.0, t - min(0.001, prev_gap / 4))
    w, h = int(idx["width"]), int(idx["height"])
    proc = _run([tool("ffmpeg"), "-v", "error", "-noautorotate", "-ss", f"{ss:.6f}", *MEDIA_ONLY, "-i", str(path),
                 "-an", "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], timeout=300)
    if proc.returncode != 0 or len(proc.stdout) < w * h * 3:
        raise FrameError(f"ffmpeg could not decode frame {n}: {proc.stderr.decode(errors='replace').strip()[:300]}")
    return np.frombuffer(proc.stdout[: w * h * 3], np.uint8).reshape(h, w, 3).copy()
