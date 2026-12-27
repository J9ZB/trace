"""Thin wrappers around ExifTool, ffprobe and ffmpeg. Missing tools raise ToolMissing with the
install command, so the UI can say exactly what to install."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path
from typing import Any

import numpy as np

from app.services import prereqs
from app.services.prereqs import CREATE_NO_WINDOW


class ToolMissing(Exception):
    def __init__(self, name: str) -> None:
        self.name = name
        winget = prereqs.TOOLS[name]["winget"]
        super().__init__(f"{name} not found — install it with: winget install -e --id {winget} "
                         "(or set its path in Settings)")


def tool(name: str) -> str:
    path = prereqs.find_tool(name)
    if not path:
        raise ToolMissing(name)
    return path


def _run(args: list[str], timeout: float = 300) -> subprocess.CompletedProcess[bytes]:
    return subprocess.run(args, capture_output=True, timeout=timeout, creationflags=CREATE_NO_WINDOW)


# --- ExifTool ---------------------------------------------------------------------------------

EXIFTOOL_ARGS = ["-G1", "-n", "-a", "-u", "-api", "largefilesupport=1", "-charset", "filename=utf8"]


def exiftool_batch(paths: list[Path]) -> dict[str, dict[str, Any]]:
    """Run ExifTool once over many files. Returns {absolute path: tag dict}."""
    import exiftool  # pyexiftool

    if not paths:
        return {}
    # One file it cannot read (a 3D model) gives an error code for the whole batch, with good answers for the rest
    with exiftool.ExifToolHelper(executable=tool("exiftool"), common_args=EXIFTOOL_ARGS, check_execute=False) as et:
        results = et.get_metadata([str(p) for p in paths])
    if len(results) == len(paths):
        return {str(p): r for p, r in zip(paths, results, strict=True)}
    # a file that is gone has no answer at all, so the order says nothing any more
    by_name = {str(r.get("SourceFile")): r for r in results}
    return {str(p): by_name[p.as_posix()] for p in paths if p.as_posix() in by_name}


# --- ffprobe / ffmpeg ---------------------------------------------------------------------------


# Playlists (HLS, DASH, concat) are left out: they make FFmpeg open other files, or the PC of a stranger
MEDIA_ONLY = ["-format_whitelist", "aac,ac3,aiff,amr,amrnb,amrwb,ape,asf,au,avi,caf,dv,eac3,flac,flv,gif,h264,hevc,m4v,"
              "matroska,mov,mp3,mpeg,mpegts,mpegvideo,mxf,nut,ogg,rm,tta,w64,wav,wv"]


def ffprobe(path: Path) -> dict[str, Any]:
    proc = _run([tool("ffprobe"), "-v", "error", *MEDIA_ONLY, "-print_format", "json", "-show_format", "-show_streams",
                 str(path)], timeout=120)
    if proc.returncode != 0:
        raise RuntimeError(f"ffprobe failed: {proc.stderr.decode(errors='replace').strip()[:300]}")
    data: dict[str, Any] = json.loads(proc.stdout.decode("utf-8", errors="replace") or "{}")
    return data


def count_keyframes(path: Path) -> int | None:
    proc = _run([tool("ffprobe"), "-v", "error", *MEDIA_ONLY, "-skip_frame", "nokey", "-select_streams", "v:0",
                 "-count_frames", "-show_entries", "stream=nb_read_frames", "-of", "json", str(path)], timeout=600)
    if proc.returncode != 0:
        return None
    try:
        return int(json.loads(proc.stdout)["streams"][0]["nb_read_frames"])
    except (KeyError, IndexError, ValueError, TypeError):
        return None


def sample_gray_frames(path: Path, duration: float, max_frames: int = 60, size: int = 32
                       ) -> tuple[np.ndarray, float]:
    """Decode up to max_frames evenly spaced frames as size×size grayscale. Returns (frames, interval_s)."""
    interval = max(1.0, duration / max_frames) if duration > 0 else 1.0
    proc = _run([tool("ffmpeg"), "-v", "error", *MEDIA_ONLY, "-i", str(path), "-an", "-vf",
                 f"fps=1/{interval:.6f},scale={size}:{size}:flags=area,format=gray",
                 "-frames:v", str(max_frames), "-f", "rawvideo", "-"], timeout=900)
    if proc.returncode != 0:
        raise RuntimeError(f"ffmpeg frame sampling failed: {proc.stderr.decode(errors='replace').strip()[:300]}")
    buf = np.frombuffer(proc.stdout, dtype=np.uint8)
    n = buf.size // (size * size)
    return buf[: n * size * size].reshape(n, size, size), interval


def video_thumbnail(path: Path, out: Path, at_seconds: float, max_side: int = 320) -> bool:
    out.parent.mkdir(parents=True, exist_ok=True)
    vf = f"scale='if(gt(iw,ih),{max_side},-2)':'if(gt(iw,ih),-2,{max_side})'"
    proc = _run([tool("ffmpeg"), "-v", "error", "-y", "-ss", f"{at_seconds:.3f}", *MEDIA_ONLY, "-i", str(path),
                 "-frames:v", "1", "-vf", vf, "-q:v", "4", str(out)], timeout=120)
    return proc.returncode == 0 and out.exists()
