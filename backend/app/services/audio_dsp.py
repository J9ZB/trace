"""Signal processing for the Audio Lab (SPEC §10). Pure NumPy / SciPy: no files, no database.

A sound is reached through a ``Reader``: ``read(start, stop)`` returns float32 samples and pads with zeros outside
the file, so a two-hour recording is processed in pieces. Levels are dBFS: a full-scale sine is 0 dB.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator
from dataclasses import dataclass
from functools import lru_cache
from typing import Any

import numpy as np
import scipy
from scipy import fft as sfft
from scipy import ndimage, signal

DSP_VERSION = 1
WINDOW_SIZES = (256, 512, 1024, 2048, 4096, 8192, 16384, 32768, 65536)
WINDOWS = {"hann": "Hann", "hamming": "Hamming", "blackman": "Blackman", "blackmanharris": "Blackman-Harris",
           "kaiser": "Kaiser (β = 8.6)", "boxcar": "Rectangular"}
SCALES = ("linear", "log", "mel", "bark")
LOG_MIN_HZ = 20.0
FLOOR_DB = -160.0
WORK_LIMIT = 1.2e9  # windowed samples per picture; above it the overlap is lowered (never below "no gaps")

ReadFn = Callable[[int, int], np.ndarray]
CheckFn = Callable[[float], None]


class AudioError(Exception):
    """A problem to show to the user."""


@dataclass
class Reader:
    read: ReadFn
    n: int
    sr: int

    @property
    def duration(self) -> float:
        return self.n / self.sr

    def blocks(self, start: int, stop: int, size: int) -> Iterator[tuple[int, np.ndarray]]:
        for a in range(start, stop, size):
            yield a, self.read(a, min(stop, a + size))


def array_reader(x: np.ndarray, sr: int) -> Reader:
    data = np.asarray(x, dtype=np.float32)

    def read(a: int, b: int) -> np.ndarray:
        out = np.zeros(max(0, b - a), np.float32)
        lo, hi = max(a, 0), min(b, data.size)
        if hi > lo:
            out[lo - a:hi - a] = data[lo:hi]
        return out

    return Reader(read, int(data.size), sr)


def tool_versions() -> dict[str, str]:
    return {"trace_dsp": str(DSP_VERSION), "numpy": np.__version__, "scipy": scipy.__version__}


def window(name: str, size: int) -> np.ndarray:
    if name not in WINDOWS:
        raise AudioError(f"Unknown window type: {name}")
    spec: Any = ("kaiser", 8.6) if name == "kaiser" else name
    return signal.get_window(spec, size, fftbins=True).astype(np.float32)


def db(power: np.ndarray | float) -> Any:
    return 10.0 * np.log10(np.maximum(power, 10 ** (FLOOR_DB / 10)))


# ---------------------------------------------------------------- frequency scales

def to_scale(f: np.ndarray | float, scale: str) -> Any:
    f = np.asarray(f, dtype=np.float64)
    if scale == "linear":
        return f
    if scale == "log":
        return np.log10(np.maximum(f, LOG_MIN_HZ))
    if scale == "mel":
        return 2595.0 * np.log10(1.0 + f / 700.0)
    if scale == "bark":  # Traunmüller 1990
        return 26.81 * f / (1960.0 + f) - 0.53
    raise AudioError(f"Unknown frequency scale: {scale}")


def from_scale(v: np.ndarray | float, scale: str) -> Any:
    v = np.asarray(v, dtype=np.float64)
    if scale == "linear":
        return v
    if scale == "log":
        return 10.0 ** v
    if scale == "mel":
        return 700.0 * (10.0 ** (v / 2595.0) - 1.0)
    if scale == "bark":
        return 1960.0 * (v + 0.53) / (26.28 - v)
    raise AudioError(f"Unknown frequency scale: {scale}")


def row_edges(f0: float, f1: float, rows: int, scale: str) -> np.ndarray:
    if scale == "log":
        f0 = max(f0, LOG_MIN_HZ)
    if not f1 > f0:
        raise AudioError("The frequency range is empty")
    return np.asarray(from_scale(np.linspace(float(to_scale(f0, scale)), float(to_scale(f1, scale)), rows + 1), scale))


# ---------------------------------------------------------------- spectrogram

def spectrogram(r: Reader, *, win: int, window_name: str, overlap: float, t0: float, t1: float, cols: int, rows: int,
                f0: float, f1: float, scale: str = "linear", reduce: str = "mean",
                check: CheckFn | None = None) -> tuple[np.ndarray, dict[str, Any]]:
    """dBFS matrix [rows (low → high frequency), cols]. Every sample in view is analysed.

    Several analysis frames in one column: their mean (or peak) power. Fewer frames than columns: the nearest frame
    is repeated. Several FFT bins in one row: the strongest, so a thin line never disappears. Nothing is smoothed.
    Outside the file, or above half the sample rate: NaN.
    """
    if win not in WINDOW_SIZES:
        raise AudioError("The window size must be a power of two from 256 to 65536")
    if not 0 <= overlap <= 0.95:
        raise AudioError("The overlap must be between 0 and 95 %")
    if not t1 > t0:
        raise AudioError("The time range is empty")
    w = window(window_name, win)
    norm = (2.0 / float(w.sum())) ** 2
    sr = r.sr
    hop = max(1, round(win * (1 - overlap)))
    span = (min(t1, r.duration) - max(t0, 0.0)) * sr
    if span > 0 and span / hop * win > WORK_LIMIT:
        hop = min(win, max(hop, int(np.ceil(span * win / WORK_LIMIT))))
    out = np.full((cols, rows), np.nan, np.float32)
    meta: dict[str, Any] = {"hop": hop, "overlap_used": round(1 - hop / win, 4), "bin_hz": sr / win, "frames": 0,
                            "frame_ms": 1000 * win / sr}
    col_t = t0 + (np.arange(cols) + 0.5) * (t1 - t0) / cols
    inside = (col_t >= 0) & (col_t <= r.duration)
    edges = row_edges(f0, f1, rows, scale)
    centres = np.asarray(from_scale((to_scale(edges[:-1], scale) + to_scale(edges[1:], scale)) / 2, scale))
    row_ok = centres <= sr / 2
    if not inside.any() or not row_ok.any():
        return out.T, meta
    # rows → FFT bins
    bin_hz = sr / win
    last = win // 2
    lo = np.ceil(edges[:-1] / bin_hz).astype(np.int64)
    hi = np.ceil(edges[1:] / bin_hz).astype(np.int64)  # exclusive
    nearest = np.clip(np.rint(centres / bin_hz).astype(np.int64), 0, last)
    empty = hi <= lo
    lo = np.where(empty, nearest, np.clip(lo, 0, last))
    hi = np.where(empty, nearest + 1, np.clip(hi, 1, last + 1))
    hi = np.maximum(hi, lo + 1)
    pairs = np.stack([lo, hi], 1).ravel()
    # frames sit on a fixed grid (centre = k * hop), so panning never changes the values
    k_last = max(0, (r.n - 1) // hop)
    k0 = int(np.clip(np.floor(t0 * sr / hop), 0, k_last))
    k1 = int(np.clip(np.ceil(t1 * sr / hop), 0, k_last))
    ks = np.arange(k0, k1 + 1)
    meta["frames"] = int(ks.size)
    col_of = np.floor((ks * hop / sr - t0) / (t1 - t0) * cols).astype(np.int64)
    acc = np.zeros((cols, rows), np.float64)
    cnt = np.zeros(cols, np.int64)
    near_k = np.clip(np.rint(col_t * sr / hop).astype(np.int64), k0, k1)
    per = max(1, min(4096, (1 << 22) // win))
    for i in range(0, ks.size, per):
        if check:
            check(i / ks.size)
        kk = ks[i:i + per]
        a = int(kk[0]) * hop - win // 2
        x = r.read(a, a + (kk.size - 1) * hop + win)
        fr = np.lib.stride_tricks.sliding_window_view(x, win)[::hop] * w
        sp = np.asarray(sfft.rfft(fr, axis=1, workers=-1))
        p = np.zeros((kk.size, last + 2), np.float32)
        p[:, :-1] = (sp.real ** 2 + sp.imag ** 2) * norm
        p[:, 0] /= 4.0  # DC has no mirrored half
        rp = np.maximum.reduceat(p, pairs, axis=1)[:, ::2]
        cc = col_of[i:i + per]
        ok = (cc >= 0) & (cc < cols)
        if ok.any():
            c_ok, starts = np.unique(cc[ok], return_index=True)
            v = rp[ok]
            if reduce == "peak":
                acc[c_ok] = np.maximum(acc[c_ok], np.maximum.reduceat(v, starts, axis=0))
            else:
                acc[c_ok] += np.add.reduceat(v, starts, axis=0, dtype=np.float64)
            cnt[c_ok] += np.diff(np.append(starts, v.shape[0])).astype(np.int64)
        # columns without a frame of their own show the nearest frame
        first, end = np.searchsorted(near_k, [kk[0], kk[-1] + 1])
        if end > first:
            sel = np.arange(first, end)
            alone = sel[~np.isin(sel, col_of)] if ks.size < 8 * cols else sel[:0]
            if alone.size:
                acc[alone] = rp[near_k[alone] - kk[0]]
                cnt[alone] = 1
    has = cnt > 0
    if reduce == "peak":
        cnt = np.where(has, 1, 0)
    out[has] = db(acc[has] / cnt[has, None])
    out[~inside] = np.nan
    out[:, ~row_ok] = np.nan
    return out.T, meta


def clean_spectrum(m: np.ndarray, strength: float = 1.0) -> np.ndarray:
    """Display aid: subtract each row's noise floor (10th percentile over the visible time) from its power."""
    ok = ~np.all(np.isnan(m), axis=1)
    out = m.copy()
    if ok.any():
        p = 10 ** (m[ok] / 10)
        floor = np.nanpercentile(p, 10, axis=1, keepdims=True) * 2.0 * strength
        out[ok] = np.where(np.isnan(m[ok]), np.nan, db(np.maximum(p - floor, 0)))
    return out.astype(np.float32)


def sharpen_harmonics(m: np.ndarray) -> np.ndarray:
    """Display aid: weaken what is not a steady horizontal line (median-filter harmonic / percussive mask)."""
    p = 10 ** (np.nan_to_num(m, nan=FLOOR_DB) / 10)
    h = ndimage.median_filter(p, size=(1, 17), mode="nearest")
    v = ndimage.median_filter(p, size=(17, 1), mode="nearest")
    mask = h ** 2 / (h ** 2 + v ** 2 + 1e-40)
    out = m + 10 * np.log10(np.maximum(mask, 1e-4))
    return np.asarray(out, dtype=np.float32)


# ---------------------------------------------------------------- spectrum

def spectrum_at(r: Reader, t: float, win: int, window_name: str) -> np.ndarray:
    """Power spectrum of one window centred on ``t``."""
    w = window(window_name, win)
    a = round(t * r.sr) - win // 2
    sp = np.asarray(sfft.rfft(r.read(a, a + win) * w))
    p = np.abs(sp) ** 2 * (2.0 / float(w.sum())) ** 2
    p[0] /= 4
    return np.asarray(p, dtype=np.float64)


def average_spectrum(r: Reader, t0: float, t1: float, win: int, window_name: str = "hann",
                     check: CheckFn | None = None, max_frames: int = 200_000) -> np.ndarray:
    """Mean power spectrum (Welch, 50 % overlap) of exactly t0..t1: no sound from outside counts, and the end is
    always covered. A part shorter than the window gets a shorter window, padded with zeros to the same bins."""
    a, b = max(0, round(t0 * r.sr)), min(r.n, round(t1 * r.sr))
    if b - a < 16:
        raise AudioError("The selected part is too short")
    size = min(win, b - a)
    w = window(window_name, size)
    hop = max(win // 2, (b - a) // max_frames)
    starts = np.arange(a, b - size + 1, hop)
    per = max(1, (1 << 22) // win)
    acc = np.zeros(win // 2 + 1)
    for i in range(0, starts.size, per):
        if check:
            check(i / starts.size)
        s = starts[i:i + per]
        x = r.read(int(s[0]), int(s[-1]) + size)
        fr = np.lib.stride_tricks.sliding_window_view(x, size)[::hop][:s.size] * w
        sp = np.asarray(sfft.rfft(fr, win, axis=1, workers=-1))
        acc += np.sum(sp.real ** 2 + sp.imag ** 2, axis=0, dtype=np.float64)
    count = starts.size
    if int(starts[-1]) + size < b:  # one more window that ends exactly at the end
        sp = np.asarray(sfft.rfft(r.read(b - size, b) * w, win))
        acc += np.abs(sp).astype(np.float64) ** 2
        count += 1
    acc *= (2.0 / float(w.sum())) ** 2 / count
    acc[0] /= 4
    return acc


def find_peaks(p: np.ndarray, bin_hz: float, limit: int = 12, min_prominence: float = 10.0,
               f_min: float = 0.0, f_max: float = 1e12) -> list[dict[str, float]]:
    """Strongest spectral peaks; the frequency is refined between bins with a parabola through three dB values."""
    y = np.asarray(db(p))
    idx, props = signal.find_peaks(y, prominence=min_prominence)
    keep = [(i, pr) for i, pr in zip(idx, props["prominences"], strict=True) if f_min <= i * bin_hz <= f_max]
    keep.sort(key=lambda x: -y[x[0]])
    out = []
    for i, pr in keep[:limit]:
        a, b, c = y[i - 1], y[i], y[i + 1]
        den = a - 2 * b + c
        d = 0.5 * (a - c) / den if den else 0.0
        out.append({"freq": float((i + d) * bin_hz), "db": float(b - 0.25 * (a - c) * d), "prominence": float(pr)})
    return out


# ---------------------------------------------------------------- filters

@lru_cache(16)
def decimator(q: int) -> tuple[int, np.ndarray]:
    """Half length and taps of a low-pass for keeping every q-th sample. Flat to 60 % of the new half rate and 140 dB
    down from there on, so a strong hum line cannot fold back and look like another one."""
    half = 23 * q
    return half, signal.firwin(2 * half + 1, 0.8 / q, window=("kaiser", 14.47))


def fir_decimate(r: Reader, target_sr: float, t0: float = 0.0, t1: float | None = None,
                 check: CheckFn | None = None) -> tuple[np.ndarray, float]:
    """Low-pass and keep every q-th sample, in pieces. Output sample k is input sample t0*sr + k*q (no delay)."""
    q = max(1, int(r.sr // target_sr))
    a, b = max(0, round(t0 * r.sr)), min(r.n, round((r.duration if t1 is None else t1) * r.sr))
    if q == 1:
        return r.read(a, b).astype(np.float64), float(r.sr)
    half, taps = decimator(q)
    out = []
    size = q * max(1, (1 << 21) // q)
    for s in range(a, b, size):
        if check:
            check((s - a) / max(1, b - a))
        e = min(b, s + size)
        x = r.read(s - half, e + half)
        out.append(signal.upfirdn(taps, x, 1, q)[2 * half // q:][: -(-(e - s) // q)])
    return np.concatenate(out) if out else np.zeros(0), r.sr / q


def k_weighting(sr: int) -> list[tuple[np.ndarray, np.ndarray]]:
    """ITU-R BS.1770 K-weighting (high shelf + high pass) for any sample rate."""
    k = np.tan(np.pi * 1681.974450955533 / sr)
    q, vh = 0.7071752369554196, 10 ** (3.999843853973347 / 20)
    vb = vh ** 0.4996667741545416
    a0 = 1 + k / q + k * k
    shelf = (np.array([(vh + vb * k / q + k * k) / a0, 2 * (k * k - vh) / a0, (vh - vb * k / q + k * k) / a0]),
             np.array([1, 2 * (k * k - 1) / a0, (1 - k / q + k * k) / a0]))
    k = np.tan(np.pi * 38.13547087602444 / sr)
    q = 0.5003270373238773
    a0 = 1 + k / q + k * k
    return [shelf, (np.array([1.0, -2.0, 1.0]), np.array([1, 2 * (k * k - 1) / a0, (1 - k / q + k * k) / a0]))]


def loudness(channels: list[Reader], a: int, b: int, check: CheckFn | None = None) -> float | None:
    """Integrated loudness in LUFS (BS.1770-4 gating) of one or two channels. None if shorter than 0.4 s."""
    sr = channels[0].sr
    step = round(0.1 * sr)
    n_steps = (b - a) // step
    if n_steps < 4:
        return None
    total = np.zeros(n_steps)
    for ci, ch in enumerate(channels):
        stages = [(bb, aa, np.zeros(2)) for bb, aa in k_weighting(sr)]
        pos = 0
        for s, x in ch.blocks(a, a + n_steps * step, step * 200):
            if check:
                check((ci + (s - a) / (b - a)) / len(channels))
            y = x.astype(np.float64)
            for i, (bb, aa, z) in enumerate(stages):
                y, z2 = signal.lfilter(bb, aa, y, zi=z)
                stages[i] = (bb, aa, z2)
            e = np.sum(y.reshape(-1, step) ** 2, axis=1)
            total[pos:pos + e.size] += e
            pos += e.size
    z = (total[:-3] + total[1:-2] + total[2:-1] + total[3:]) / (4 * step)
    lk = -0.691 + 10 * np.log10(np.maximum(z, 1e-20))
    g = lk > -70
    if not g.any():
        return None
    rel = -0.691 + 10 * np.log10(z[g].mean()) - 10
    g &= lk > rel
    return float(-0.691 + 10 * np.log10(z[g].mean())) if g.any() else None
