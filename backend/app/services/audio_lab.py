"""Audio Lab storage (SPEC §10): decoded sound, edited versions, waveform overview, drawings and results.

The original file is only ever read. Its first audio stream is decoded once by ffmpeg, at its own sample rate, into
``<case>/.cache/audio/<sha256>/``. An edited version is another cache entry whose key is the original hash plus the list
of edits. The cache can be deleted at any time; ``meta.json`` is written last, so a half-written entry is never used.
"""

from __future__ import annotations

import contextlib
import hashlib
import json
import math
import shutil
import subprocess
import threading
import uuid
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import numpy as np
from scipy import signal
from sqlmodel import col, select

from app.core.case import CaseContext
from app.core.hashing import canonical_json
from app.core.jobs import JobContext, JobError, SubJob, manager
from app.models import AudioAnnotation, AudioResult, Evidence, Job, Metadata
from app.services import audio_analysis as an
from app.services import audio_dsp as dsp
from app.services.audio_dsp import AudioError, Reader
from app.services.prereqs import CREATE_NO_WINDOW
from app.services.tools import MEDIA_ONLY, ToolMissing, ffprobe, tool
from app.services.viewer import ViewerError, original_path

CACHE_VERSION = 2
PEAK_BLOCK = 256
BLOCK = 1 << 20
CACHE_LIMIT_BYTES = 8 * 1024 ** 3
CHANNELS = ("mono", "left", "right", "mid", "side")
MAX_STEPS = 20
NOTCH_LIMIT = 0.99  # of half the sample rate
DAMAGED = 1e6  # a float sample above this (or not a number) is damage, not sound
# highest level of codecs that cannot reach full scale
TOP_LEVEL = {"pcm_mulaw": 32124 / 32768, "pcm_alaw": 32256 / 32768, "pcm_u8": 127 / 128}
# channel order of ffmpeg's layouts: share in the left and right ear, and weight for loudness (ITU-R BS.775, BS.1770)
_L, _R, _C, _LFE = (1.0, 0.0, 1.0), (0.0, 1.0, 1.0), (0.7071, 0.7071, 1.0), (0.0, 0.0, 0.0)
_LS, _RS = (0.7071, 0.0, 1.41), (0.0, 0.7071, 1.41)
LAYOUTS = {"2.1": (_L, _R, _LFE), "3.0": (_L, _R, _C), "3.1": (_L, _R, _C, _LFE), "quad": (_L, _R, _LS, _RS),
           "quad(side)": (_L, _R, _LS, _RS), "5.0": (_L, _R, _C, _LS, _RS), "5.0(side)": (_L, _R, _C, _LS, _RS),
           "5.1": (_L, _R, _C, _LFE, _LS, _RS), "5.1(side)": (_L, _R, _C, _LFE, _LS, _RS),
           "7.1": (_L, _R, _C, _LFE, _LS, _RS, _LS, _RS)}
SHAPES = ("line", "free", "rect", "note", "measure")

# edits: name → (label, {parameter: (label, unit, default, min, max)})
OPS: dict[str, tuple[str, dict[str, tuple[str, str, float, float, float]]]] = {
    "highpass": ("High-pass", {"freq": ("Cut below", "Hz", 100, 1, 96000)}),
    "lowpass": ("Low-pass", {"freq": ("Cut above", "Hz", 4000, 1, 96000)}),
    "bandpass": ("Band-pass", {"low": ("From", "Hz", 300, 1, 96000), "high": ("To", "Hz", 3400, 1, 96000)}),
    "notch": ("Notch", {"freq": ("Remove", "Hz", 50, 1, 96000), "harmonics": ("Multiples", "", 4, 1, 40),
                        "q": ("Sharpness (Q)", "", 30, 1, 200)}),
    "gain": ("Gain", {"db": ("Change", "dB", 6, -60, 60)}),
    "normalise": ("Normalise", {"db": ("Peak level", "dBFS", -1, -60, 0)}),
    "fade_in": ("Fade in", {"seconds": ("Length", "s", 1, 0.001, 3600)}),
    "fade_out": ("Fade out", {"seconds": ("Length", "s", 1, 0.001, 3600)}),
}


def ops_schema() -> list[dict[str, Any]]:
    return [{"op": k, "label": lab, "params": [{"name": n, "label": v[0], "unit": v[1], "default": v[2], "min": v[3],
                                                "max": v[4]} for n, v in ps.items()]} for k, (lab, ps) in OPS.items()]


def validate_recipe(raw: Any, sr: int) -> list[dict[str, Any]]:
    if not isinstance(raw, list) or len(raw) > MAX_STEPS:
        raise AudioError(f"The edits must be a list of at most {MAX_STEPS} steps")
    out = []
    for i, st in enumerate(raw, 1):
        op = st.get("op") if isinstance(st, dict) else None
        if op not in OPS:
            raise AudioError(f"Edit {i}: unknown kind “{op}”")
        label, ps = OPS[op]
        step: dict[str, Any] = {"op": op}
        for name, (plabel, unit, default, lo, hi) in ps.items():
            v = st.get(name, default)
            if isinstance(v, bool) or not isinstance(v, int | float) or not math.isfinite(v) or not lo <= v <= hi:
                raise AudioError(f"Edit {i} ({label}): {plabel} must be between {lo:g} and {hi:g} {unit}".rstrip())
            step[name] = round(v) if name == "harmonics" else float(v)
        for name in ("freq", "low", "high"):
            if name in step and step[name] >= sr / 2:
                raise AudioError(f"Edit {i} ({label}): {step[name]:g} Hz is above half the sample rate ({sr / 2:g} Hz)")
        if op == "notch" and step["freq"] >= NOTCH_LIMIT * sr / 2:
            raise AudioError(f"Edit {i} (Notch): {step['freq']:g} Hz is too close to half the sample rate "
                             f"({sr / 2:g} Hz)")
        if op == "bandpass" and step["low"] >= step["high"]:
            raise AudioError(f"Edit {i} (Band-pass): “From” must be lower than “To”")
        out.append(step)
    return out


def describe_recipe(recipe: list[dict[str, Any]], say: Callable[[str], str] = str) -> str:
    def one(st: dict[str, Any]) -> str:
        label, ps = OPS[st["op"]]
        return say(label) + " " + ", ".join(f"{st[n]:g} {u}".strip() for n, (_, u, *_r) in ps.items())
    return " → ".join(one(st) for st in recipe) or say("none (original sound)")


def _audio_streams(ctx: CaseContext, ev: Evidence) -> list[dict[str, Any]]:
    try:
        streams = ffprobe(original_path(ctx, ev)).get("streams", [])
    except RuntimeError as exc:
        raise AudioError(f"The sound could not be read: {exc}") from exc
    found = [s for s in streams if s.get("codec_type") == "audio"]
    if not found:
        raise AudioError("This file has no sound")
    return found


# ---------------------------------------------------------------- cache entries

def cache_root(ctx: CaseContext) -> Path:
    return ctx.root / ".cache" / "audio"


def version_key(ev: Evidence, recipe: list[dict[str, Any]]) -> str:
    if not recipe:
        return ev.sha256
    return hashlib.sha256(f"{CACHE_VERSION}|{ev.sha256}|{canonical_json(recipe)}".encode()).hexdigest()


class Sound:
    """A decoded sound on disk. Files are opened per read, so no handle stays open when a case is closed."""

    def __init__(self, folder: Path, meta: dict[str, Any]) -> None:
        self.folder, self.meta = folder, meta
        self.sr: int = meta["sample_rate"]
        self.channels: int = meta["channels"]
        self.n: int = meta["samples"]
        self.dtype = np.dtype(meta["dtype"])

    @property
    def duration(self) -> float:
        return self.n / self.sr

    def frames(self, a: int, b: int) -> np.ndarray:
        """float32 [b - a, channels], zeros outside the file."""
        out = np.zeros((max(0, b - a), self.channels), np.float32)
        lo, hi = max(a, 0), min(b, self.n)
        if hi > lo:
            raw = np.fromfile(self.folder / "pcm.bin", self.dtype, (hi - lo) * self.channels,
                              offset=lo * self.channels * self.dtype.itemsize).reshape(-1, self.channels)
            out[lo - a:hi - a] = raw / np.float32(32768) if self.dtype.kind == "i" else raw
        return out

    def channel(self, name: str) -> Reader:
        if name not in CHANNELS:
            raise AudioError(f"Unknown channel: {name}")
        if self.channels == 1 and name in ("right", "side"):
            raise AudioError("This sound has one channel only")
        return Reader(lambda a, b: mix(self.frames(a, b), name), self.n, self.sr)

    def loudness_channels(self, name: str) -> list[Reader]:
        if name != "mono" or self.channels == 1:
            return [self.channel(name)]
        known = _layout(self.meta)
        gains = [math.sqrt(w[2]) for w in known] if known else [1.0] * self.channels
        return [self._source(i, g) for i, g in enumerate(gains) if g]

    def sources(self, name: str) -> list[Reader]:
        """The stored channels behind a choice: all of them for the mono mix, which would hide clipping in one."""
        return [self._source(i) for i in range(self.channels)] if name == "mono" else [self.channel(name)]

    def _source(self, i: int, gain: float = 1.0) -> Reader:
        return Reader(lambda a, b: self.frames(a, b)[:, i] * np.float32(gain), self.n, self.sr)

    @property
    def top_level(self) -> float:
        return 32766 / 32768 if self.meta["recipe"] else TOP_LEVEL.get(str(self.meta.get("codec")), 32766 / 32768)

    def peaks(self, name: str) -> np.ndarray:
        """[blocks, 3]: minimum, maximum, mean square of every PEAK_BLOCK samples."""
        with np.load(self.folder / "peaks.npz") as z:
            return np.asarray(z[name if name in z.files else "mono"])


def _layout(meta: dict[str, Any]) -> tuple[tuple[float, float, float], ...] | None:
    known = LAYOUTS.get(str(meta.get("layout")))
    return known if known and len(known) == meta["channels"] else None


def stereo_weights(meta: dict[str, Any]) -> np.ndarray:
    """[channels, 2]: how a surround sound is mixed for two ears, without clipping. An unknown layout is heard as an
    even mix of all its channels."""
    known = _layout(meta)
    w = np.array([k[:2] for k in known] if known else [(1.0, 1.0)] * meta["channels"], np.float32)
    return np.asarray(w / w.sum(axis=0).max())


def mix(x: np.ndarray, name: str) -> np.ndarray:
    if x.shape[1] == 1 or name == "left":
        return x[:, 0]
    if name == "right":
        return x[:, 1]
    if name == "mid":
        return (x[:, 0] + x[:, 1]) / 2
    if name == "side":
        return (x[:, 0] - x[:, 1]) / 2
    return np.asarray(x.mean(axis=1))


def find(ctx: CaseContext, key: str) -> Sound | None:
    d = cache_root(ctx) / key
    try:
        meta = json.loads((d / "meta.json").read_text("utf-8"))
        ok = meta["version"] == CACHE_VERSION and (
            (d / "pcm.bin").stat().st_size == meta["samples"] * meta["channels"] * np.dtype(meta["dtype"]).itemsize)
    except (OSError, ValueError, KeyError):
        return None
    if not ok:
        return None
    with contextlib.suppress(OSError):
        (d / "meta.json").touch()  # least recently used entries are removed first
    return Sound(d, meta)


def _write_peaks(folder: Path, meta: dict[str, Any], job: JobContext) -> None:
    snd = Sound(folder, meta)
    names = ["mono"] if snd.channels == 1 else ["mono", "left", "right", "mid", "side"]
    acc: dict[str, list[np.ndarray]] = {n: [] for n in names}
    for a in range(0, snd.n, BLOCK):
        job.check_cancelled()
        job.update(a / snd.n)
        x = snd.frames(a, min(snd.n, a + BLOCK))
        pad = -x.shape[0] % PEAK_BLOCK
        if pad:
            x = np.concatenate([x, np.repeat(x[-1:], pad, axis=0)])
        for n in names:
            y = mix(x, n).reshape(-1, PEAK_BLOCK)
            acc[n].append(np.stack([y.min(1), y.max(1), np.mean(y * y, axis=1)], 1).astype(np.float32))
    np.savez(folder / "peaks.npz", **{n: np.concatenate(v) for n, v in acc.items()})  # type: ignore[arg-type]


_building: set[str] = set()  # work folders in use; anything else that starts with a dot is a leftover


def _publish(tmp: Path, dest: Path, meta: dict[str, Any]) -> None:
    (tmp / "meta.json").write_text(json.dumps(meta), encoding="utf-8")
    if dest.exists():
        shutil.rmtree(dest, ignore_errors=True)
    tmp.rename(dest)


def _prune(root: Path, keep: set[str]) -> None:
    items = []
    for d in root.iterdir():
        if not d.is_dir():
            continue
        if d.name.startswith("."):
            if str(d) not in _building:  # left by a crash
                shutil.rmtree(d, ignore_errors=True)
            continue
        if not (d / "meta.json").exists() and d.name not in keep:
            shutil.rmtree(d, ignore_errors=True)
            continue
        with contextlib.suppress(OSError):
            items.append(((d / "meta.json").stat().st_mtime, sum(f.stat().st_size for f in d.iterdir()), d))
    total = sum(i[1] for i in items)
    for _, size, d in sorted(items, key=lambda i: i[0]):
        if total <= CACHE_LIMIT_BYTES:
            return
        if d.name not in keep:
            shutil.rmtree(d, ignore_errors=True)
            total -= size


def _build(ctx: CaseContext, key: str, job: JobContext, fill: Callable[[Path], dict[str, Any]]) -> Sound:
    root = cache_root(ctx)
    root.mkdir(parents=True, exist_ok=True)
    tmp = root / f".{key[:16]}-{uuid.uuid4().hex[:8]}"
    _building.add(str(tmp))
    tmp.mkdir()
    try:
        meta = {"version": CACHE_VERSION, **fill(tmp)}
        _write_peaks(tmp, meta, SubJob(job, 0.85, 1.0))
        _publish(tmp, root / key, meta)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
        _building.discard(str(tmp))
    snd = find(ctx, key)
    if snd is None:
        raise JobError("The decoded sound could not be stored in the project folder")
    return snd


def _start_offset(path: Path) -> float | None:
    """Seconds from the first picture of a video to the start of its sound."""
    def start(s: dict[str, Any]) -> float:
        return float(s.get("start_time") or 0)

    streams = ffprobe(path).get("streams", [])
    video = next((s for s in streams if s.get("codec_type") == "video"
                  and not s.get("disposition", {}).get("attached_pic")), None)
    audio = next(s for s in streams if s.get("codec_type") == "audio")
    return round(start(audio) - start(video), 6) if video else None


def _repair(path: Path, job: JobContext) -> int:
    """Set samples that are not numbers (or absurdly large) to silence: one would spoil every filter."""
    if path.stat().st_size < 4:
        return 0
    bad = 0
    with path.open("r+b") as fh:
        while True:
            job.check_cancelled()
            at = fh.tell()
            x = np.frombuffer(fh.read(BLOCK * 4), "<f4")
            if not x.size:
                return bad
            wrong = ~(np.abs(x) <= DAMAGED)
            if wrong.any():
                bad += int(wrong.sum())
                fh.seek(at)
                fh.write(np.where(wrong, np.float32(0), x).astype("<f4").tobytes())
                fh.seek(at + x.nbytes)


def _decode(ctx: CaseContext, ev: Evidence, job: JobContext) -> Sound:
    path = original_path(ctx, ev)
    streams = _audio_streams(ctx, ev)
    st = streams[0]
    sr, ch = int(st.get("sample_rate") or 0), int(st.get("channels") or 0)
    if sr < 1000 or ch < 1:
        raise JobError("The sound stream has no valid sample rate or channel count")
    # 16-bit sources stay 16-bit. Everything else (24-bit, MP3, AAC, ...) becomes 32-bit float, so nothing is rounded.
    small = str(st.get("codec_name")) in ("pcm_s16le", "pcm_s16be", "pcm_u8", "pcm_mulaw", "pcm_alaw") or (
        str(st.get("codec_name")) in ("flac", "alac") and str(st.get("sample_fmt", "")).startswith("s16"))
    dtype, fmt = ("<i2", "s16le") if small else ("<f4", "f32le")
    expect = float(st.get("duration") or 0) * sr * ch * np.dtype(dtype).itemsize
    free = shutil.disk_usage(ctx.root).free
    if expect * 1.1 > free:
        raise JobError(f"Not enough disk space: decoding needs about {expect / 1e9:.1f} GB")

    def fill(tmp: Path) -> dict[str, Any]:
        args = [tool("ffmpeg"), "-v", "error", "-nostdin", *MEDIA_ONLY, "-i", str(path), "-map", "0:a:0", "-vn",
                "-sn", "-dn",
                "-f", fmt, str(tmp / "pcm.bin")]
        with (tmp / "err.txt").open("wb") as err:
            proc = subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=err, creationflags=CREATE_NO_WINDOW)
            try:
                while True:
                    try:
                        code = proc.wait(0.1)
                        break
                    except subprocess.TimeoutExpired:
                        job.check_cancelled()
                        with contextlib.suppress(OSError):
                            size = (tmp / "pcm.bin").stat().st_size
                            job.update(0.8 * min(1.0, size / expect) if expect else None, "Decoding the sound…")
            finally:
                if proc.poll() is None:
                    proc.kill()
                    proc.wait()
        msg = (tmp / "err.txt").read_text("utf-8", errors="replace").strip()
        (tmp / "err.txt").unlink()
        size = (tmp / "pcm.bin").stat().st_size if (tmp / "pcm.bin").exists() else 0
        n = size // (ch * np.dtype(dtype).itemsize)
        if n == 0:
            why = msg.splitlines()[-1][:300] if msg else f"exit code {code}"
            raise JobError(f"ffmpeg could not decode the sound: {why}")
        if code and ("No space left" in msg or shutil.disk_usage(ctx.root).free < 1 << 20):
            raise JobError("The disk is full, so the sound could not be decoded completely")
        notes = []
        if code:
            notes.append(f"ffmpeg stopped early (exit code {code}): the sound may be cut off.")
        if dtype == "<f4":
            bad = _repair(tmp / "pcm.bin", job)
            if bad:
                notes.append(f"{bad:,} damaged samples (not valid numbers) are treated as silence.")
        if msg:
            notes.append(msg.splitlines()[0][:300])
        return {"evidence_sha256": ev.sha256, "sample_rate": sr, "channels": ch, "samples": n,
                "dtype": dtype, "recipe": [], "layout": st.get("channel_layout"), "start_offset": _start_offset(path),
                "codec": st.get("codec_name"), "sample_fmt": st.get("sample_fmt"), "streams": len(streams),
                "bits": int(st.get("bits_per_raw_sample") or st.get("bits_per_sample") or 0) or None,
                "bit_rate": int(st.get("bit_rate") or 0) or None,
                "warning": " ".join(notes) or None}

    return _build(ctx, ev.sha256, job, fill)


# ---------------------------------------------------------------- edits

def _filter_file(mm: np.ndarray, sos: np.ndarray, job: JobContext, a: float, b: float) -> None:
    """Zero-phase filter in place: once forwards, once backwards, so nothing moves in time."""
    n, ch = mm.shape
    starts = range(0, n, BLOCK)
    for back in (False, True):
        z = np.zeros((sos.shape[0], 2, ch))
        for i, s in enumerate(reversed(starts) if back else starts):
            job.check_cancelled()
            job.update(a + (b - a) * (i / len(starts) + back) / 2)
            part = mm[s:s + BLOCK]
            y, z = signal.sosfilt(sos, (part[::-1] if back else part).astype(np.float64), axis=0, zi=z)
            mm[s:s + BLOCK] = y[::-1] if back else y


def _sos(st: dict[str, Any], sr: int) -> np.ndarray | None:
    # 2nd order run twice (forwards and backwards) is 4th order in total
    if st["op"] in ("highpass", "lowpass"):
        return np.asarray(signal.butter(4, st["freq"], st["op"], fs=sr, output="sos"))
    if st["op"] == "bandpass":
        return np.asarray(signal.butter(4, [st["low"], st["high"]], "bandpass", fs=sr, output="sos"))
    if st["op"] == "notch":
        parts = [signal.tf2sos(*signal.iirnotch(st["freq"] * h, st["q"], fs=sr))
                 for h in range(1, st["harmonics"] + 1) if st["freq"] * h < NOTCH_LIMIT * sr / 2]
        return np.concatenate(parts)
    return None


def _edit(ctx: CaseContext, src: Sound, key: str, recipe: list[dict[str, Any]], job: JobContext) -> Sound:
    if src.n * src.channels * 4 * 1.1 > shutil.disk_usage(ctx.root).free:
        raise JobError("Not enough disk space for the edited version")

    def fill(tmp: Path) -> dict[str, Any]:
        mm = np.memmap(tmp / "pcm.bin", np.float32, "w+", shape=(src.n, src.channels))
        try:
            for s in range(0, src.n, BLOCK):
                job.check_cancelled()
                mm[s:s + BLOCK] = src.frames(s, min(src.n, s + BLOCK))
            for i, st in enumerate(recipe):
                a, b = 0.1 + 0.75 * i / len(recipe), 0.1 + 0.75 * (i + 1) / len(recipe)
                job.update(a, f"Applying {OPS[st['op']][0].lower()}…", force=True)
                sos = _sos(st, src.sr)
                if sos is not None:
                    _filter_file(mm, sos, job, a, b)
                elif st["op"] in ("gain", "normalise"):
                    g = 10 ** (st["db"] / 20)
                    if st["op"] == "normalise":
                        peak = max(float(np.abs(mm[s:s + BLOCK]).max()) for s in range(0, src.n, BLOCK))
                        g = g / peak if peak > 0 else 1.0
                    for s in range(0, src.n, BLOCK):
                        job.check_cancelled()
                        mm[s:s + BLOCK] *= np.float32(g)
                else:
                    n = min(src.n, max(1, round(st["seconds"] * src.sr)))
                    first = 0 if st["op"] == "fade_in" else src.n - n
                    for s in range(0, n, BLOCK):
                        e = min(n, s + BLOCK)
                        ramp = (np.arange(s, e, dtype=np.float32) / n)[:, None]
                        mm[first + s:first + e] *= ramp if st["op"] == "fade_in" else 1 - ramp
            mm.flush()
        finally:
            mm._mmap.close()  # type: ignore[attr-defined]  # Windows cannot delete a mapped file
        return {**{k: v for k, v in src.meta.items() if k != "version"}, "dtype": "<f4", "recipe": recipe}

    return _build(ctx, key, job, fill)


# ---------------------------------------------------------------- getting a sound

def sample_rate(ctx: CaseContext, ev: Evidence) -> int:
    base = find(ctx, ev.sha256)
    if base:
        return base.sr
    return int(_audio_streams(ctx, ev)[0].get("sample_rate") or 0)


def ensure(ctx: CaseContext, ev: Evidence, recipe: list[dict[str, Any]], job: JobContext) -> Sound:
    """The decoded (and edited) sound, made now if it is not in the cache."""
    key = version_key(ev, recipe)
    snd = find(ctx, key)
    if snd is None:
        with _one_at_a_time(ctx, key, job):
            snd = find(ctx, key)  # another job may have made it while this one waited
            if snd is None:
                if recipe:
                    base = ensure(ctx, ev, [], SubJob(job, 0, 0.6))
                    snd = _edit(ctx, base, key, recipe, SubJob(job, 0.6, 1.0))
                else:
                    snd = _decode(ctx, ev, job)
        _prune(cache_root(ctx), {key, ev.sha256})
    return snd


_locks: dict[tuple[str, str], threading.Lock] = {}


@contextlib.contextmanager
def _one_at_a_time(ctx: CaseContext, key: str, job: JobContext) -> Iterator[None]:
    """Two jobs that need the same sound (say, two analyses) must not build it twice over each other."""
    with _lock:
        lock = _locks.setdefault((str(ctx.root), key), threading.Lock())
    while not lock.acquire(timeout=0.2):
        job.check_cancelled()
    try:
        yield
    finally:
        lock.release()


_pending: dict[tuple[str, str], str] = {}
_lock = threading.Lock()


def user_errors(fn: Callable[[JobContext], Any]) -> Callable[[JobContext], Any]:
    """Known problems become a plain message instead of a traceback."""
    def run(job: JobContext) -> Any:
        try:
            return fn(job)
        except (AudioError, ToolMissing, ViewerError) as exc:
            raise JobError(str(exc)) from exc
    return run


def prepare(ctx: CaseContext, ev: Evidence, recipe: list[dict[str, Any]]) -> tuple[str, Job | None]:
    """Key of the sound, and the job that is making it (None when it is ready). Asking twice gives the same job."""
    key = version_key(ev, recipe)
    if find(ctx, key):
        return key, None
    with _lock:
        old = manager.get(_pending.get((str(ctx.root), key), ""))
        if old and old.status in ("queued", "running"):
            return key, old

        def run(job: JobContext) -> dict[str, Any]:
            ensure(ctx, ev, recipe, job)
            return {"key": key}

        job = manager.submit("audio.prepare", user_errors(run), ctx.root, f"Preparing {ev.original_name}")
        _pending[(str(ctx.root), key)] = job.id
        return key, job


def waveform(snd: Sound, channel: str, t0: float, t1: float, cols: int) -> np.ndarray:
    """[cols, 3]: minimum, maximum, RMS. NaN outside the sound."""
    if not t1 > t0:
        raise AudioError("The time range is empty")
    e = np.linspace(t0 * snd.sr, t1 * snd.sr, cols + 1)
    out = np.full((cols, 3), np.nan, np.float32)
    r = snd.channel(channel)
    if (t1 - t0) * snd.sr / cols >= 2 * PEAK_BLOCK:
        p = snd.peaks(channel)
        lo, hi = np.floor(e[:-1] / PEAK_BLOCK).astype(int), np.ceil(e[1:] / PEAK_BLOCK).astype(int)
        base, limit = 0, p.shape[0]
    else:
        base = max(0, int(e[0]) - 1)
        x = r.read(base, min(snd.n, int(e[-1]) + 2))
        p = np.stack([x, x, x * x], 1)
        lo, hi = np.floor(e[:-1]).astype(int), np.maximum(np.ceil(e[1:]).astype(int), np.floor(e[:-1]).astype(int) + 1)
        limit = base + p.shape[0]
    lo, hi = np.maximum(lo, base), np.minimum(hi, limit)
    for i in range(cols):
        if hi[i] > lo[i]:
            q = p[lo[i] - base:hi[i] - base]
            out[i] = q[:, 0].min(), q[:, 1].max(), math.sqrt(max(float(q[:, 2].mean()), 0))
    return out


# ---------------------------------------------------------------- items

def has_sound(ev: Evidence, md: Metadata | None) -> bool:
    return ev.kind == "audio" or (ev.kind == "video" and bool(md and md.audio_channels))


def list_items(ctx: CaseContext) -> list[dict[str, Any]]:
    with ctx.session() as s:
        rows = s.exec(select(Evidence, Metadata).join(Metadata, col(Metadata.evidence_id) == Evidence.id, isouter=True)
                      .where(col(Evidence.kind).in_(("audio", "video"))).order_by(col(Evidence.id))).all()
        return [{"id": ev.id, "name": ev.original_name, "kind": ev.kind, "sha256": ev.sha256, "size": ev.size,
                 "duration": md.duration if md else None, "sample_rate": md.sample_rate if md else None,
                 "channels": md.audio_channels if md else None, "codec": md.audio_codec if md else None}
                for ev, md in rows if has_sound(ev, md)]


# ---------------------------------------------------------------- drawings

def annotation_dict(a: AudioAnnotation) -> dict[str, Any]:
    d = a.model_dump()
    d["points"] = json.loads(d.pop("points_json"))
    return d


def list_annotations(ctx: CaseContext, evidence_id: int) -> list[dict[str, Any]]:
    with ctx.session() as s:
        return [annotation_dict(a) for a in s.exec(select(AudioAnnotation).where(
            AudioAnnotation.evidence_id == evidence_id).order_by(col(AudioAnnotation.id))).all()]


def _clean_annotation(data: dict[str, Any]) -> dict[str, Any]:
    shape = data.get("shape")
    if shape not in SHAPES:
        raise AudioError("Unknown drawing")
    pts = data.get("points")
    if not isinstance(pts, list) or not 1 <= len(pts) <= 5000:
        raise AudioError("A drawing needs between 1 and 5000 points")
    try:
        arr: np.ndarray[Any, Any] = np.array(pts, dtype=np.float64)
    except (TypeError, ValueError) as exc:
        raise AudioError("The points of the drawing are not numbers") from exc
    if arr.ndim != 2 or arr.shape[1] != 2 or not np.isfinite(arr).all() or arr.min() < 0:
        raise AudioError("The points of the drawing are not valid")
    if shape in ("line", "rect", "measure") and len(pts) != 2:
        raise AudioError("This drawing needs exactly two points")
    label, color = str(data.get("label") or "").strip()[:200], str(data.get("color") or "#f59e0b")
    if shape == "note" and not label:
        raise AudioError("A note needs a text")
    if len(color) != 7 or color[0] != "#" or any(c not in "0123456789abcdefABCDEF" for c in color[1:]):
        raise AudioError("The colour must look like #f59e0b")
    lo, hi = arr.min(0), arr.max(0)
    return {"shape": shape, "t_start": float(lo[0]), "t_end": float(hi[0]), "f_low": float(lo[1]),
            "f_high": float(hi[1]),
            "points_json": json.dumps([[round(float(t), 6), round(float(f), 3)] for t, f in arr]), "label": label,
            "color": color.lower()}


def add_annotation(ctx: CaseContext, evidence_id: int, data: dict[str, Any]) -> dict[str, Any]:
    a = AudioAnnotation(evidence_id=evidence_id, **_clean_annotation(data))
    with ctx.session() as s:
        s.add(a)
        s.commit()
        s.refresh(a)
    d = annotation_dict(a)
    ctx.audit.log("audio.annotate", "evidence", str(evidence_id),
                  {k: d[k] for k in ("id", "shape", "label", "t_start", "t_end", "f_low", "f_high")})
    return d


def edit_annotation(ctx: CaseContext, evidence_id: int, aid: int, label: str | None, color: str | None
                    ) -> dict[str, Any]:
    with ctx.session() as s:
        a = s.get(AudioAnnotation, aid)
        if not a or a.evidence_id != evidence_id:
            raise AudioError("This drawing no longer exists")
        before = {"label": a.label, "color": a.color}
        d = annotation_dict(a)
        new = _clean_annotation({**d, "label": a.label if label is None else label, "color": color or a.color})
        a.label, a.color = new["label"], new["color"]
        s.add(a)
        s.commit()
        s.refresh(a)
    after = {"label": a.label, "color": a.color}
    if after != before:
        ctx.audit.log("audio.annotation_edit", "evidence", str(evidence_id),
                      {"id": aid, "before": before, "after": after})
    return annotation_dict(a)


def delete_annotations(ctx: CaseContext, evidence_id: int, ids: list[int]) -> int:
    with ctx.session() as s:
        rows = s.exec(select(AudioAnnotation).where(AudioAnnotation.evidence_id == evidence_id,
                                                    col(AudioAnnotation.id).in_(ids))).all()
        gone = [annotation_dict(a) for a in rows]
        for a in rows:
            s.delete(a)
        s.commit()
    if gone:
        ctx.audit.log("audio.annotation_delete", "evidence", str(evidence_id), {
            "deleted": [{k: d[k] for k in ("id", "shape", "label", "t_start", "t_end", "f_low", "f_high")}
                        for d in gone]})
    return len(gone)


# ---------------------------------------------------------------- analyses

KINDS = {"statistics": "Statistics", "harmonics": "Harmonics", "enf": "Mains hum (ENF)",
         "environment": "Recording environment",
         "resampling": "Resampling check", "edits": "Edit points", "ai": "AI signs (experimental)",
         "enf_compare": "ENF reference match"}


def result_dict(r: AudioResult, full: bool = True) -> dict[str, Any]:
    d = r.model_dump()
    for k in ("recipe", "settings", "result", "tool_versions"):
        d[k] = json.loads(d.pop(f"{k}_json"))
    d["title"] = KINDS.get(r.kind, r.kind)
    if not full:
        d["result"] = {k: v for k, v in d["result"].items() if k not in ("trace", "reference")}
    return d


def list_results(ctx: CaseContext, evidence_id: int) -> list[dict[str, Any]]:
    with ctx.session() as s:
        return [result_dict(r) for r in s.exec(select(AudioResult).where(
            AudioResult.evidence_id == evidence_id).order_by(col(AudioResult.id).desc())).all()]


def get_result(ctx: CaseContext, evidence_id: int, rid: int) -> AudioResult:
    with ctx.session() as s:
        r = s.get(AudioResult, rid)
    if not r or r.evidence_id != evidence_id:
        raise AudioError("This result no longer exists")
    return r


def store_result(ctx: CaseContext, ev: Evidence, kind: str, channel: str, recipe: list[dict[str, Any]],
                 settings: dict[str, Any], result: dict[str, Any]) -> dict[str, Any]:
    row = AudioResult(evidence_id=ev.id or 0, kind=kind, channel=channel, recipe_json=json.dumps(recipe),
                      settings_json=json.dumps(settings), result_json=json.dumps(result), evidence_sha256=ev.sha256,
                      tool_versions_json=json.dumps(dsp.tool_versions()))
    with ctx.session() as s:
        s.add(row)
        s.commit()
        s.refresh(row)
    d = result_dict(row)
    short = {k: v for k, v in result.items() if isinstance(v, str | int | float | bool) and k != "method"}
    ctx.audit.log("audio.analyse", "evidence", str(ev.id), {
        "result_id": row.id, "kind": kind, "channel": channel, "edits": recipe, "settings": settings, "outcome": short,
        "tools": dsp.tool_versions()})
    return d


def delete_result(ctx: CaseContext, evidence_id: int, rid: int) -> None:
    r = get_result(ctx, evidence_id, rid)
    with ctx.session() as s:
        s.delete(s.merge(r))
        s.commit()
    ctx.audit.log("audio.result_delete", "evidence", str(evidence_id), {"result_id": rid, "kind": r.kind,
                                                                        "made_at": r.created_at})


def analyse(ctx: CaseContext, ev: Evidence, kind: str, channel: str, recipe: list[dict[str, Any]],
            t0: float | None, t1: float | None, mains: int | None) -> Job:
    if kind not in KINDS or kind == "enf_compare":
        raise AudioError("Unknown analysis")
    if mains not in (None, 50, 60):
        raise AudioError("The mains frequency must be 50 or 60 Hz")

    def run(job: JobContext) -> dict[str, Any]:
        snd = ensure(ctx, ev, recipe, SubJob(job, 0, 0.5))
        r = snd.channel(channel)
        a, b = max(0.0, t0 or 0.0), min(snd.duration, t1 if t1 is not None else snd.duration)
        if not b > a:
            raise AudioError("The selected part lies outside the sound")
        job.update(0.5, f"{KINDS[kind]}…", force=True)

        def check(f: float) -> None:
            job.check_cancelled()
            job.update(0.5 + 0.5 * f)

        if kind == "statistics":
            res = an.statistics(snd.sources(channel), snd.loudness_channels(channel), a, b, snd.top_level, check)
            res.update(sample_rate=snd.sr, nyquist_hz=snd.sr / 2)
        elif kind == "harmonics":
            res = an.harmonics(r, a, b, check)
        elif kind == "enf":
            res = an.enf(r, a, b, mains, check)
        elif kind == "environment":
            res = an.environment(r, a, b, check)
        elif kind == "resampling":
            res = an.resampling(r, a, b, check)
        elif kind == "edits":
            res = an.edits(r, a, b, mains, check)
        else:
            res = an.ai_signs(r, a, b, check)
        settings: dict[str, Any] = {"t0": round(a, 4), "t1": round(b, 4)}
        if kind in ("enf", "edits"):
            settings["mains"] = mains or "auto"
        return {"result_id": store_result(ctx, ev, kind, channel, recipe, settings, res)["id"]}

    return manager.submit("audio.analyse", user_errors(run), ctx.root, f"{KINDS[kind]}: {ev.original_name}")
