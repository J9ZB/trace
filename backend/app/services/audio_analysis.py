"""Measurements for the Audio Lab (SPEC §10). Works on ``Reader`` objects from ``audio_dsp``; no files, no database.

Everything here that goes beyond plain measurement (ENF, resampling, edit points, room, AI signs) is an *indicator*:
each result carries ``method``, ``confidence`` and ``caveats`` and never states a conclusion.
"""

from __future__ import annotations

import csv
import io
import math
from datetime import UTC, datetime
from typing import Any

import numpy as np
from scipy import fft as sfft
from scipy import ndimage, signal

from app.services.audio_dsp import (
    AudioError,
    CheckFn,
    Reader,
    average_spectrum,
    db,
    decimator,
    find_peaks,
    fir_decimate,
    loudness,
    window,
)

STANDARD_RATES = (8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000)
WHERE_NOTE = ("60 Hz: most of the Americas, Saudi Arabia, South Korea, Taiwan, the Philippines and western Japan. "
              "Nearly everywhere else 50 Hz.")


def _part(check: CheckFn | None, a: float, b: float) -> CheckFn | None:
    """Map a step's 0..1 progress onto [a, b] of the whole run."""
    return (lambda f: check(a + (b - a) * f)) if check else None


def _round(v: float | None, n: int = 3) -> float | None:
    return None if v is None or not math.isfinite(v) else round(float(v), n)


def _span(r: Reader, t0: float, t1: float) -> tuple[int, int]:
    a, b = max(0, round(t0 * r.sr)), min(r.n, round(t1 * r.sr))
    if b - a < 16:
        raise AudioError("The selected part is too short")
    return a, b


def _pow_db(p: float) -> float:
    return 10 * math.log10(max(p, 1e-16))


# ---------------------------------------------------------------- statistics

def statistics(channels: list[Reader], loud: list[Reader], t0: float, t1: float, full_scale: float = 32766 / 32768,
               check: CheckFn | None = None) -> dict[str, Any]:
    """Level figures over ``channels`` together, so clipping in one of them cannot hide in a mix. ``loud`` holds the
    channels that count for loudness. ``full_scale`` is the highest level the codec can store."""
    a, b = _span(channels[0], t0, t1)
    sr = channels[0].sr
    fr = max(1, round(0.05 * sr))
    n = b - a
    sq = peak = 0.0
    clipped = 0
    dc, levels = [], []
    for ci, r in enumerate(channels):
        total = 0.0
        lv = []
        for s, x in r.blocks(a, b, fr * 400):
            if check:
                check(0.6 * (ci + (s - a) / n) / len(channels))
            y = x.astype(np.float64)
            total += float(y.sum())
            sq += float(np.dot(y, y))
            peak = max(peak, float(np.abs(y).max()))
            m = np.abs(r.read(s - 2, s + x.size + 2)) >= full_scale - 1e-6
            run3 = m[:-2] & m[1:-1] & m[2:]  # a sample counts when it belongs to a run of three or more
            clipped += int((run3[2:] | run3[1:-1] | run3[:-2]).sum())
            k = y.size // fr
            if k:
                lv.append(np.mean(y[:k * fr].reshape(k, fr) ** 2, axis=1))
        dc.append(total / n)
        if lv:
            levels.append(np.concatenate(lv))
    power = sq / n / len(channels)
    rms = math.sqrt(power)
    floor = float(np.percentile(np.mean(levels, axis=0), 10)) if levels else power
    lufs = loudness(loud, a, b, _part(check, 0.6, 1.0))
    several = (f" The {len(channels)} channels are measured separately: RMS and noise floor are their mean power, peak "
               "and DC the largest, clipped samples the sum.") if len(channels) > 1 else ""
    return {
        "duration": n / sr, "samples": n,
        "rms_db": _round(_pow_db(power), 2), "peak_db": _round(2 * _pow_db(peak), 2),
        "crest_db": _round(20 * math.log10(peak / rms), 2) if rms > 0 else None,
        "dc_offset": _round(max(dc, key=abs), 6), "clipped_samples": clipped,
        "noise_floor_db": _round(_pow_db(floor), 2), "lufs": _round(lufs, 2),
        "method": "RMS, peak and DC over every sample. Clipping: runs of three or more samples at the highest level "
                  "the codec can store. Noise floor: 10th percentile of 50 ms RMS levels. Loudness: ITU-R BS.1770-4, "
                  "gated." + several,
    }


# ---------------------------------------------------------------- harmonics

def harmonics(r: Reader, t0: float, t1: float, check: CheckFn | None = None) -> dict[str, Any]:
    """Find the strongest harmonic series in the average spectrum."""
    a, b = _span(r, t0, t1)
    win = 256
    while win < 32768 and win * 2 <= (b - a) and r.sr / win > 1.5:
        win *= 2
    p = average_spectrum(r, t0, t1, win, "blackmanharris", check)
    bin_hz = r.sr / win
    y = np.asarray(db(p))
    k = max(5, int(200 / bin_hz)) | 1
    prom = y - ndimage.median_filter(y, size=min(k, y.size // 2 * 2 - 1), mode="nearest")
    near = ndimage.maximum_filter1d(prom, 3)
    peaks = find_peaks(p, bin_hz, limit=40, min_prominence=10, f_min=max(20.0, 3 * bin_hz))
    out: dict[str, Any] = {
        "found": False, "bin_hz": bin_hz, "peaks": peaks[:12],
        "method": f"Average spectrum (Blackman-Harris, {win} samples). Every peak and its half, third and quarter is "
                  f"tried "
                  "as a fundamental and scored by how far its multiples stand above their surroundings."}
    cands = sorted({round(pk["freq"] / d, 3) for pk in peaks for d in (1, 2, 3, 4) if pk["freq"] / d >= 20})
    scores = []
    for f0 in cands:
        ks = np.arange(1, 21)
        ks = ks[ks * f0 < r.sr / 2 - 2 * bin_hz]
        v = np.clip(near[np.rint(ks * f0 / bin_hz).astype(int)], 0, 40)
        v = np.where(v >= 8, v, 0)
        scores.append((float(np.sum(v * 0.85 ** (ks - 1))), int((v > 0).sum()), float(v[0]) if v.size else 0.0, f0))
    good = [s for s in scores if s[2] >= 10 and s[1] >= 3]
    if not good:
        return out
    best = max(s[0] for s in good)
    _, _, _, f0 = min((s for s in good if s[0] >= 0.9 * best), key=lambda s: s[3])
    # refine the fundamental from all its partials
    parts, num, den = [], 0.0, 0.0
    for h in range(1, 21):
        i = round(h * f0 / bin_hz)
        if i + 2 >= y.size:
            break
        j = max(i - 1, 1) + int(np.argmax(y[max(i - 1, 1):i + 2]))
        if prom[j] < 8:
            continue
        d2 = y[j - 1] - 2 * y[j] + y[j + 1]
        f = (j + (0.5 * (y[j - 1] - y[j + 1]) / d2 if d2 else 0.0)) * bin_hz
        parts.append({"n": h, "freq": float(f), "db": float(y[j]), "above_surroundings_db": float(prom[j])})
        num += h * f
        den += h * h
    f0 = num / den
    for q in parts:
        q["off_hz"] = q["freq"] - q["n"] * f0
    out.update(found=True, f0=f0, partials=parts)
    return out


# ---------------------------------------------------------------- ENF

ENF_WINDOW_S = 16.0
ENF_MIN_SNR_DB = 14.0


def _demodulate(x: np.ndarray, fs: float, fc: float, out_fs: float) -> tuple[np.ndarray, float]:
    """Shift ``fc`` to 0 Hz, low-pass, decimate. Output sample k is input sample k*q (no delay)."""
    y = x * np.exp(-2j * np.pi * fc / fs * np.arange(x.size))
    q = max(1, int(fs // out_fs))
    half, taps = decimator(q)
    z = signal.upfirdn(taps, y, 1, q)[half // q:][: -(-x.size // q)]
    return z, fs / q


def _enf_harmonic(z: np.ndarray, fs: float, h: int, centres: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Frequency offset (Hz at the fundamental) and SNR (dB) of one harmonic in each analysis window."""
    size = int(ENF_WINDOW_S * fs)
    nfft = 8192
    w = signal.get_window("hann", size)
    f = np.fft.fftshift(np.fft.fftfreq(nfft, 1 / fs))
    band = np.abs(f) <= min(1.0 * h, 0.35 * fs)
    fb = f[band]
    off, snr = np.zeros(centres.size), np.zeros(centres.size)
    for i, c in enumerate(centres):
        a = int(np.clip(round(c * fs) - size // 2, 0, max(0, z.size - size)))
        seg = z[a:a + size]
        p = np.abs(np.fft.fftshift(sfft.fft(seg * w[:seg.size], nfft)))[band] ** 2 + 1e-30
        j = int(np.argmax(p))
        rest = p[np.abs(fb - fb[j]) > 0.25]
        snr[i] = 10 * np.log10(p[j] / (np.median(rest) + 1e-30))
        d = 0.0
        if 0 < j < p.size - 1:
            la, lb, lc = np.log(p[j - 1:j + 2])
            den = la - 2 * lb + lc
            d = 0.5 * (la - lc) / den if den else 0.0
        else:
            snr[i] = 0.0  # strongest at the edge of the search band: not a mains line
        off[i] = (fb[j] + d * (fb[1] - fb[0])) / h
    return off, snr


def _enf_one(x: np.ndarray, fs: float, t0: float, mains: int, check: CheckFn | None) -> dict[str, Any]:
    dur = x.size / fs
    centres = np.arange(ENF_WINDOW_S / 2, dur - ENF_WINDOW_S / 2 + 1e-6, 1.0)
    offs, snrs, used = [], [], []
    for h in (1, 2, 3, 4):
        if check:
            check((h - 1) / 4)
        if h * mains * 1.05 > 0.4 * fs:
            break
        z, zfs = _demodulate(x, fs, h * mains, 25.0)
        o, s = _enf_harmonic(z, zfs, h, centres)
        offs.append(o)
        snrs.append(s)
        used.append(h)
    off, snr = np.array(offs), np.array(snrs)
    good = snr >= ENF_MIN_SNR_DB
    weight = np.where(good, np.array(used)[:, None] ** 2 * 10 ** (snr / 10), 0.0)
    anchor = off[np.argmax(weight, axis=0), np.arange(centres.size)]
    weight = np.where(np.abs(off - anchor) <= 0.03, weight, 0.0)
    tot = weight.sum(axis=0)
    valid = tot > 0
    freq = np.where(valid, mains + (weight * off).sum(axis=0) / np.where(valid, tot, 1), np.nan)
    agree = (weight > 0).sum(axis=0)
    # isolated jumps are not the grid: it cannot move 0.05 Hz in a second
    med = ndimage.median_filter(np.where(valid, freq, mains), size=5, mode="nearest")
    valid &= np.abs(freq - med) <= 0.05
    freq[~valid] = np.nan
    share = float(valid.mean())
    best = np.where(valid, snr.max(axis=0), np.nan)
    msnr = float(np.nanmedian(best)) if valid.any() else 0.0
    per_h = [{"harmonic": h, "freq": h * mains, "share": round(float(good[i].mean()), 3),
              "snr_db": round(float(np.median(snr[i])), 1)} for i, h in enumerate(used)]
    return {"mains": mains, "share": round(share, 3), "snr_db": round(msnr, 1), "harmonics": per_h,
            "agree": float(np.mean(agree[valid])) if valid.any() else 0.0,
            "t": [round(float(v + t0), 3) for v in centres],
            "f": [None if not np.isfinite(v) else round(float(v), 5) for v in freq]}


def enf(r: Reader, t0: float, t1: float, mains: int | None = None, check: CheckFn | None = None) -> dict[str, Any]:
    """Track the electric network frequency. ``mains``: 50, 60, or None to test both."""
    a, b = _span(r, t0, t1)
    if (b - a) / r.sr < ENF_WINDOW_S + 4:
        raise AudioError(f"ENF analysis needs at least {ENF_WINDOW_S + 4:.0f} seconds of sound")
    x, fs = fir_decimate(r, 1000.0, a / r.sr, b / r.sr, _part(check, 0, 0.4))
    tests = [mains] if mains else [50, 60]
    runs = [_enf_one(x, fs, a / r.sr, m, _part(check, 0.4 + 0.6 * i / len(tests), 0.4 + 0.6 * (i + 1) / len(tests)))
            for i, m in enumerate(tests)]
    best = max(runs, key=lambda q: q["share"] * max(q["snr_db"], 0))
    f = np.array([np.nan if v is None else v for v in best["f"]])
    ok = f[np.isfinite(f)]
    dur = (b - a) / r.sr
    if best["share"] < 0.2:
        conf = "none"
    elif best["share"] >= 0.9 and best["snr_db"] >= 25 and best["agree"] >= 1.5 and dur >= 60:
        conf = "high"
    elif best["share"] >= 0.6 and best["snr_db"] >= 18:
        conf = "medium"
    else:
        conf = "low"
    out = {
        "found": conf != "none", "confidence": conf, "mains": best["mains"], "trace": {"t": best["t"], "f": best["f"]},
        "share": best["share"], "snr_db": best["snr_db"], "harmonics": best["harmonics"],
        "tested": [{k: q[k] for k in ("mains", "share", "snr_db")} for q in runs],
        "mean_hz": None, "min_hz": None, "max_hz": None, "std_hz": None,
        "method": f"Each mains harmonic is shifted to 0 Hz and tracked in {ENF_WINDOW_S:.0f} s windows, one per "
                  f"second. A value "
                  f"counts only when it stands {ENF_MIN_SNR_DB:.0f} dB above its surroundings; harmonics that agree "
                  f"within "
                  "0.03 Hz are combined.",
        "caveats": ["Indicator only. Hum in a recording shows the mains frequency near the recorder (or of an earlier "
                    "recording that was played back), not a place.",
                    "Battery devices far from wiring often record no hum. That says nothing about authenticity.",
                    "A recorder's clock error shifts every value by the same small share.", WHERE_NOTE],
    }
    if ok.size:
        out.update(mean_hz=_round(ok.mean(), 5), min_hz=_round(ok.min(), 5), max_hz=_round(ok.max(), 5),
                   std_hz=_round(ok.std(), 5))
    return out


def parse_enf_csv(text: str) -> tuple[np.ndarray, np.ndarray, str | None]:
    """Reference trace: a time column (seconds, or ISO date-times) and a frequency column. Returns seconds from the
    first row, hertz, and the UTC time of the first row when the file has date-times."""
    lines = text.lstrip("\ufeff").splitlines(keepends=True)
    skip = 0  # comment lines at the top, such as those in this program's own tables
    while skip < len(lines) and lines[skip].lstrip('"').startswith("#"):
        skip += 1
    text = "".join(lines[skip:])
    sample = text[:4096]
    delim = max(",;\t", key=sample.count)
    times: list[float] = []
    freqs: list[float] = []
    absolute = None
    for n, row in enumerate(csv.reader(io.StringIO(text), delimiter=delim), skip + 1):
        if len(row) < 2 or not row[0].strip():
            continue
        c0, c1 = row[0].strip(), row[1].strip()
        if delim == ";":
            c1 = c1.replace(",", ".")
        try:
            f = float(c1)
        except ValueError as exc:
            if not times:
                continue  # heading
            raise AudioError(f"Row {n}: “{c1}” is not a frequency") from exc
        try:
            t = float(c0.replace(",", ".") if delim == ";" else c0)
            is_abs = False
        except ValueError:
            try:
                d = datetime.fromisoformat(c0)
            except ValueError as exc:
                raise AudioError(f"Row {n}: “{c0}” is not a time (use seconds or ISO date-times)") from exc
            t = (d if d.tzinfo else d.replace(tzinfo=UTC)).timestamp()
            is_abs = True
        if absolute is None:
            absolute = is_abs
        elif absolute != is_abs:
            raise AudioError(f"Row {n}: the file mixes seconds and date-times")
        if not 40 <= f <= 70:
            raise AudioError(f"Row {n}: {f} Hz is not a mains frequency")
        times.append(t)
        freqs.append(f)
    if len(times) < 10:
        raise AudioError("The reference needs at least 10 rows with a time and a frequency")
    ta, fa = np.array(times), np.array(freqs)
    if np.any(np.diff(ta) <= 0):
        raise AudioError("The times in the reference must increase from row to row")
    start = datetime.fromtimestamp(ta[0], UTC).strftime("%Y-%m-%dT%H:%M:%SZ") if absolute else None
    return ta - ta[0], fa, start


def enf_compare(trace_t: list[float], trace_f: list[float | None], ref_t: np.ndarray, ref_f: np.ndarray
                ) -> dict[str, Any]:
    """Slide the trace along the reference (1 s steps) and report where they differ least. ``offset_s`` is where the
    recording itself starts; the first point of a trace lies later (half a window, plus the start of a selection)."""
    tr = np.array([np.nan if v is None else v for v in trace_f], dtype=np.float64)
    if np.isfinite(tr).sum() < 20:
        raise AudioError("The trace has fewer than 20 valid points")
    if ref_t[-1] - ref_t[0] > 40 * 86400:
        raise AudioError("The reference covers more than 40 days. Cut it to the period in question.")
    grid = np.arange(0.0, ref_t[-1] + 0.5, 1.0)
    ref = np.interp(grid, ref_t, ref_f)
    idx = np.searchsorted(ref_t, grid).clip(1, ref_t.size - 1)
    rw = (ref_t[idx] - ref_t[idx - 1] <= 10).astype(float)  # do not trust long gaps
    m = tr.size
    if grid.size < m:
        raise AudioError("The reference is shorter than the recording")
    base = float(np.nanmean(tr))
    tw = np.isfinite(tr).astype(float)
    x = np.where(tw > 0, tr - base, 0.0)
    y = (ref - base) * rw

    def cc(u: np.ndarray, v: np.ndarray) -> np.ndarray:
        return np.asarray(signal.correlate(u, v, mode="valid", method="fft"))

    n = np.rint(cc(rw, tw))
    ok = n >= max(20, 0.8 * tw.sum())
    if not ok.any():
        raise AudioError("The reference has too many gaps to compare")
    nn = np.where(ok, n, 1)
    sx, sxx, sy, syy, sxy = cc(rw, x), cc(rw, x * x), cc(y, tw), cc(y * y, tw), cc(y, x)
    rmse = np.where(ok, np.sqrt(np.maximum(sxx - 2 * sxy + syy, 0) / nn), np.inf)
    vx, vy = sxx - sx ** 2 / nn, syy - sy ** 2 / nn
    corr = np.where(ok & (vx > 1e-12) & (vy > 1e-12), (sxy - sx * sy / nn) / np.sqrt(np.maximum(vx * vy, 1e-30)), 0.0)
    best = int(np.argmin(rmse))
    away = np.abs(np.arange(rmse.size) - best) > 30
    second = float(rmse[away].min()) if away.any() and np.isfinite(rmse[away].min()) else None
    std = float(np.nanstd(tr))
    c, e = float(corr[best]), float(rmse[best])
    margin = second / max(e, 1e-6) if second is not None else None
    if c >= 0.95 and margin and margin >= 3 and m >= 600 and std >= 0.003:
        conf = "high"
    elif c >= 0.85 and margin and margin >= 1.5 and m >= 180:
        conf = "medium"
    else:
        conf = "low"
    return {
        "offset_s": round(best - trace_t[0], 3), "rmse_hz": round(e, 5), "correlation": round(c, 4),
        "points": int(n[best]),
        "second_rmse_hz": _round(second, 5), "margin": _round(margin, 2), "confidence": conf,
        "trace": [None if not np.isfinite(v) else round(float(v), 5) for v in tr],
        "reference": [round(float(v), 5) for v in ref[best:best + m]],
        "method": "Root-mean-square difference at every one-second offset. Margin: how much worse the next best "
                  "place is.",
        "caveats": ["A low difference is an indicator that both show the same grid at the same time, not proof.",
                    "Short or flat traces fit many places. Ten minutes or more is recommended."],
    }


# ---------------------------------------------------------------- band levels over time

def _bands(sr: int, per_octave: int, f_lo: float = 63.0) -> list[tuple[float, float, float]]:
    out: list[tuple[float, float, float]] = []
    i = 0
    while True:
        c = f_lo * 2 ** (i / per_octave)
        lo, hi = c * 2 ** (-0.5 / per_octave), c * 2 ** (0.5 / per_octave)
        if hi > 0.98 * sr / 2 or c > 16500:
            return out
        out.append((lo, c, hi))
        i += 1


def band_frames(r: Reader, a: int, b: int, bands: list[tuple[float, float, float]], win: int, hop: int,
                check: CheckFn | None = None) -> np.ndarray:
    """Power per band [frames, bands]; frame k is centred on a + win/2 + k*hop."""
    w = window("hann", win)
    norm = 2.0 / (float(np.sum(w.astype(np.float64) ** 2)) * win)
    edges = [(int(np.ceil(lo * win / r.sr)), max(int(np.ceil(lo * win / r.sr)) + 1, int(np.ceil(hi * win / r.sr))))
             for lo, _, hi in bands]
    n = max(0, (b - a - win) // hop + 1)
    out = np.zeros((n, len(bands)))
    per = max(1, (1 << 21) // win)
    for i in range(0, n, per):
        if check:
            check(i / n)
        k = min(per, n - i)
        x = r.read(a + i * hop, a + (i + k - 1) * hop + win)
        fr = np.lib.stride_tricks.sliding_window_view(x, win)[::hop] * w
        sp = np.asarray(sfft.rfft(fr, axis=1, workers=-1))
        p = (sp.real ** 2 + sp.imag ** 2) * norm
        for j, (lo, hi) in enumerate(edges):
            out[i:i + k, j] = p[:, lo:hi].sum(axis=1)
    return out


# ---------------------------------------------------------------- recording environment

def environment(r: Reader, t0: float, t1: float, check: CheckFn | None = None) -> dict[str, Any]:
    a, b = _span(r, t0, t1)
    if (b - a) / r.sr < 2:
        raise AudioError("The environment estimate needs at least 2 seconds of sound")
    bands = _bands(r.sr, 1)
    win = 2 ** round(math.log2(0.046 * r.sr))
    lv = band_frames(r, a, b, bands, win, win // 2, _part(check, 0, 0.6))
    tot = lv.sum(axis=1)
    quiet = lv[tot <= np.percentile(tot, 10)]
    share = lv.sum(axis=0) / max(lv.sum(), 1e-30)
    prof = [{"hz": round(c), "share": round(float(share[i]), 4), "mean_db": _round(_pow_db(float(lv[:, i].mean())), 1),
             "floor_db": _round(_pow_db(float(quiet[:, i].mean())), 1)} for i, (_, c, _h) in enumerate(bands)]
    decays = _decays(r, a, b, _part(check, 0.6, 1.0))
    out: dict[str, Any] = {
        "bands": prof, "rt60_s": None, "rt60_low": None, "rt60_high": None, "decays": len(decays), "confidence": "none",
        "method": "Room echo: after each sudden stop the level is fitted with a straight line between 5 and 25 dB "
                  "below its start "
                  "and extended to 60 dB; the median over all stops is shown. Noise profile: the quietest 10 % of "
                  "the sound in "
                  "octave bands.",
        "caveats": ["Estimated from the recording itself, not measured with a test signal. Sounds that fade on their "
                    "own make the "
                    "value too long; noise and level control change it.",
                    "Similar echo in two recordings does not mean the same room."],
    }
    if len(decays) >= 3:
        d = np.array(decays)
        lo, med, hi = np.percentile(d, [25, 50, 75])
        spread = (hi - lo) / med
        out.update(rt60_s=_round(med, 2), rt60_low=_round(lo, 2), rt60_high=_round(hi, 2),
                   confidence="medium" if len(d) >= 8 and spread < 0.35 else "low")
    return out


def _decays(r: Reader, a: int, b: int, check: CheckFn | None) -> list[float]:
    hop = max(1, round(0.005 * r.sr))
    env = []
    for s, x in r.blocks(a, b - (b - a) % hop, hop * 4000):
        if check:
            check((s - a) / (b - a))
        env.append(np.mean(x.astype(np.float64).reshape(-1, hop) ** 2, axis=1))
    if not env:
        return []
    e = ndimage.uniform_filter1d(np.concatenate(env), 5, mode="nearest")
    y = np.asarray(db(e))
    floor = float(np.percentile(y, 5))
    dt = hop / r.sr
    out = []
    i, n = 0, y.size
    while i < n - 8:
        # a stop: 10 dB lower half a second later than at a local maximum, falling all the way
        if y[i] < floor + 35 or y[i] < y[max(0, i - 4):i + 5].max():
            i += 1
            continue
        run_min = np.minimum.accumulate(y[i:min(n, i + int(8 / dt))])
        rise = np.flatnonzero(y[i:i + run_min.size] > run_min + 4)
        end = i + (int(rise[0]) if rise.size else run_min.size)
        seg = y[i:end]
        s5 = np.flatnonzero(seg <= y[i] - 5)
        s25 = np.flatnonzero(seg <= y[i] - 25)
        if s5.size and s25.size and s25[0] - s5[0] >= 6:
            p, q = int(s5[0]), int(s25[0])
            tt = np.arange(q - p + 1) * dt
            k, c = np.polyfit(tt, seg[p:q + 1], 1)
            ss = float(np.sum((seg[p:q + 1] - (k * tt + c)) ** 2))
            r2 = 1 - ss / max(float(np.sum((seg[p:q + 1] - seg[p:q + 1].mean()) ** 2)), 1e-9)
            if k < 0 and r2 > 0.95:
                rt = -60 / k
                if 0.05 <= rt <= 12:
                    out.append(rt)
            i += q
        else:
            i += 1
    return out


# ---------------------------------------------------------------- resampling

def resampling(r: Reader, t0: float, t1: float, check: CheckFn | None = None) -> dict[str, Any]:
    """Look for a steep, permanent drop in the average spectrum well below half the sample rate."""
    a, b = _span(r, t0, t1)
    win = 4096 if b - a >= 4096 else 256
    p = average_spectrum(r, t0, t1, win, "blackmanharris", check)
    bin_hz = r.sr / win
    y = ndimage.uniform_filter1d(np.maximum(np.asarray(db(p)), -140.0), max(1, round(100 / bin_hz)), mode="nearest")
    nyq = r.sr / 2
    out: dict[str, Any] = {
        "found": False, "sample_rate": r.sr, "nyquist_hz": nyq, "cutoff_hz": None, "drop_db": None, "likely_rate": None,
        "confidence": "none", "step_hz": round(bin_hz, 2),
        "method": "Average spectrum of the whole selection. Flagged when the level falls by 15 dB or more within ±7 "
                  "% of one "
                  "frequency below 0.9 × half the sample rate, and stays 20 dB lower above it.",
        "caveats": ["A cut-off also comes from MP3 / AAC (often 15–20 kHz), telephone and Bluetooth links (3.4–8 "
                    "kHz), microphones "
                    "and filters. It says the high range is missing, not why."],
    }
    if y.max() <= -120:
        return out

    def level(f0: float, f1: float) -> float:
        i, j = int(f0 / bin_hz), max(int(f0 / bin_hz) + 1, int(f1 / bin_hz))
        return float(np.median(y[i:j]))

    best = None
    f = 1500.0
    while f < 0.9 * nyq:
        below, above = level(0.6 * f, 0.93 * f), level(1.07 * f, nyq)
        steep = level(0.90 * f, 0.94 * f) - level(1.06 * f, 1.10 * f)
        if below > -110 and steep >= 15 and below - above >= 20 and (best is None or steep > best[0]):
            best = (steep, f, below - above)
        f += max(bin_hz, f * 0.005)
    if best is None:
        return out
    _, fc, drop = best
    # edge: last frequency still within 10 dB of the level just below
    i0, i1 = int(0.85 * fc / bin_hz), int(1.08 * fc / bin_hz)
    ref = level(0.85 * fc, 0.92 * fc)
    fall = np.flatnonzero(y[i0:i1] < ref - 10)
    edge = (i0 + int(fall[0])) * bin_hz if fall.size else fc
    # converters let a little through above the old limit, so the edge may sit up to 10 % higher
    near = [s for s in STANDARD_RATES if s < r.sr and 0.80 <= edge / (s / 2) <= 1.10]
    rate = min(near, key=lambda s: abs(math.log(edge / (s / 2))), default=None)
    out.update(found=True, cutoff_hz=round(edge, 1), drop_db=round(drop, 1), likely_rate=rate,
               confidence="medium" if rate and drop >= 35 else "low")
    if edge >= 14500:
        out["caveats"].insert(0, "At this height a lossy codec (MP3, AAC) is as likely as resampling.")
    return out


# ---------------------------------------------------------------- edit points

def edits(r: Reader, t0: float, t1: float, mains: int | None = None, check: CheckFn | None = None) -> dict[str, Any]:
    """Candidate splice points: sudden changes of background noise, and jumps in the phase of the mains hum."""
    a, b = _span(r, t0, t1)
    dur = (b - a) / r.sr
    if dur < 5:
        raise AudioError("The search for edit points needs at least 5 seconds of sound")
    cands = _floor_steps(r, a, b, _part(check, 0, 0.5))
    phase_note = "The recording is too short to follow mains hum."
    if dur >= ENF_WINDOW_S + 4:
        e = enf(r, t0, t1, mains, _part(check, 0.5, 0.8))
        if e["confidence"] in ("medium", "high"):
            cands += _phase_jumps(r, a, b, e, _part(check, 0.8, 1.0))
            phase_note = f"Mains hum at {e['mains']} Hz was used as well."
        else:
            phase_note = "No steady mains hum was found, so only the background noise was used."
    cands.sort(key=lambda c: c["t"])
    merged: list[dict[str, Any]] = []
    for c in cands:
        if merged and c["t"] - merged[-1]["t"] <= 0.7:
            m = merged[-1]
            if c["signs"][0]["kind"] == "phase":
                m["t"] = c["t"]  # the phase jump is located more sharply
            m["signs"] += c["signs"]
        else:
            merged.append(c)
    for m in merged:
        kinds = {s["kind"] for s in m["signs"]}
        m["t"] = round(m["t"], 3)
        m["confidence"] = "medium" if len(kinds) == 2 else "low"
    return {
        "found": bool(merged), "candidates": merged, "phase_note": phase_note,
        "confidence": max((m["confidence"] for m in merged), key=["low", "medium"].index, default="none"),
        "method": "Background noise: the quietest level in third-octave bands during 1.5 s before and after each "
                  "moment; flagged from "
                  "6 dB in a third of the bands. Mains phase: straight lines fitted to 3 s before and after; flagged "
                  "from 25°.",
        "caveats": ["Candidates to listen to, not proof of editing. Doors, fans, level control, pauses in recording "
                    "and turning the "
                    "microphone cause the same signs.",
                    "A careful edit in a quiet room can leave no sign at all."],
    }


def _floor_steps(r: Reader, a: int, b: int, check: CheckFn | None) -> list[dict[str, Any]]:
    bands = _bands(r.sr, 3, 125.0)
    win = 2 ** round(math.log2(0.046 * r.sr))
    hop = win // 2
    lv = np.asarray(db(band_frames(r, a, b, bands, win, hop, check)))
    dt = hop / r.sr
    k = max(8, round(1.5 / dt))
    n = lv.shape[0]
    if n < 2 * k + 4:
        return []
    # 20th percentile of the k frames that end before / start after each moment
    fl = np.asarray(ndimage.percentile_filter(lv, 20, size=(k, 1), mode="nearest"))
    half = k // 2
    c = np.arange(k, n - k)
    left, right = fl[c - half - 2], fl[c + half + 2]
    diff = right - left
    live = np.maximum(left, right) > -110
    hit = ((np.abs(diff) >= 6) & live).sum(axis=1) / np.maximum(live.sum(axis=1), 1)
    score = np.median(np.abs(diff), axis=1) * (hit >= 1 / 3)
    out: list[dict[str, Any]] = []
    s = score.copy()
    while s.size and s.max() > 0 and len(out) < 50:
        top = float(s.max())
        i = round(float(np.mean(np.flatnonzero(s >= 0.9 * top)[:1])))
        j = i
        while j + 1 < s.size and s[j + 1] >= 0.9 * top:
            j += 1
        i = (i + j) // 2
        t = (a + win / 2 + (int(c[i]) + 0.5) * hop) / r.sr
        mid = float(np.median(diff[i][np.abs(diff[i]) >= 6]))
        out.append({"t": _sharpen(r, t, hop), "signs": [{"kind": "noise", "change_db": round(mid, 1),
                                                         "bands_share": round(float(hit[i]), 2)}]})
        s[max(0, i - k):i + k] = 0
    return out


def _sharpen(r: Reader, t: float, hop: int) -> float:
    """Move the moment to the largest step in 10 ms level within ±0.4 s."""
    q = max(1, round(0.01 * r.sr))
    m = 60
    x = r.read(round(t * r.sr) - m * q, round(t * r.sr) + m * q).astype(np.float64)
    y = np.asarray(db(np.mean(np.diff(x, prepend=x[:1]).reshape(-1, q) ** 2, axis=1)))
    best, at = 0.0, 0
    for i in range(20, 2 * m - 20):
        d = abs(float(np.percentile(y[i:i + 20], 30) - np.percentile(y[i - 20:i], 30)))
        if d > best:
            best, at = d, i
    return t + (at - m) * q / r.sr if best >= 4 else t


def _phase_jumps(r: Reader, a: int, b: int, e: dict[str, Any], check: CheckFn | None) -> list[dict[str, Any]]:
    h = max((q for q in e["harmonics"] if q["share"] >= 0.6), key=lambda q: q["snr_db"], default=None)
    if h is None:
        return []
    x, fs = fir_decimate(r, 1000.0, a / r.sr, b / r.sr, check)
    fc = h["harmonic"] * e["mean_hz"]
    z, zfs = _demodulate(x, fs, fc, 25.0)
    z = signal.convolve(z, signal.firwin(int(0.6 * zfs) | 1, 2.0, fs=zfs), mode="same")
    ph = np.unwrap(np.angle(z))
    k, gap = int(3 * zfs), int(0.4 * zfs)
    if z.size < 2 * (k + gap) + 4:
        return []
    u = (np.arange(k) - (k - 1) / 2) / zfs
    suu = float(np.sum(u * u))
    win = np.lib.stride_tricks.sliding_window_view(ph, k)
    mean = win.mean(axis=1)
    slope = (win @ u) / suu
    resid = np.sqrt(np.maximum(np.mean((win - mean[:, None]) ** 2, axis=1) - slope ** 2 * suu / k, 0))
    c = np.arange(k + gap, z.size - k - gap)
    li, ri = c - gap - k, c + gap
    reach = (gap + (k + 1) / 2) / zfs
    jump = (mean[ri] - slope[ri] * reach) - (mean[li] + slope[li] * reach)
    jump = np.degrees((jump + np.pi) % (2 * np.pi) - np.pi)
    bad = np.degrees(np.maximum(resid[li], resid[ri]))
    # at the cut both sides are clean lines; next to it one side contains the jump and fits badly
    limit = max(25.0, 6 * float(np.median(np.abs(jump))))
    s = np.where((np.abs(jump) >= limit) & (bad <= 12), np.abs(jump) / (1 + bad), 0.0)
    out: list[dict[str, Any]] = []
    while s.size and s.max() > 0 and len(out) < 50:
        i = int(np.argmax(s))
        out.append({"t": (a / r.sr) + float(c[i]) / zfs,
                    "signs": [{"kind": "phase", "jump_deg": round(float(jump[i]), 1), "harmonic_hz": h["freq"]}]})
        s[max(0, i - k):i + k] = 0
    return out


# ---------------------------------------------------------------- experimental AI signs

def ai_signs(r: Reader, t0: float, t1: float, check: CheckFn | None = None) -> dict[str, Any]:
    """Three measured properties that synthetic speech *can* show. Deliberately no overall score."""
    a, b = _span(r, t0, t1)
    if (b - a) / r.sr < 5:
        raise AudioError("These measurements need at least 5 seconds of sound")
    items: list[dict[str, Any]] = []
    rs = resampling(r, t0, t1, _part(check, 0, 0.4))
    rate = rs["likely_rate"]
    items.append({
        "name": "Spectral cut-off", "value": rs["cutoff_hz"], "unit": "Hz",
        "flag": bool(rs["found"] and rate in (16000, 22050, 24000, 32000)),
        "rule": "Flagged when the spectrum ends at half of 16, 22.05, 24 or 32 kHz, rates that many speech "
                "generators use.",
        "innocent": "Phone and video apps, Bluetooth headsets and lossy codecs cut at the same places."})
    fr = max(1, round(0.02 * r.sr))
    lv = []
    for s, x in r.blocks(a, b - (b - a) % fr, fr * 1000):
        if check:
            check(0.4 + 0.2 * (s - a) / (b - a))
        lv.append(np.mean(x.astype(np.float64).reshape(-1, fr) ** 2, axis=1))
    y = np.asarray(db(np.concatenate(lv)))
    silent = float(np.mean(y < -90))
    items.append({
        "name": "Digital silence", "value": round(100 * silent, 1), "unit": "% of the time",
        "flag": silent > 0.02, "rule": "Flagged when more than 2 % of the 20 ms frames are below −90 dBFS.",
        "innocent": "Noise gates, video-call apps, muted parts and edited pauses are silent in the same way."})
    k = 100
    floors = [float(np.percentile(y[i:i + k], 10)) for i in range(0, y.size - k + 1, k)]
    if len(floors) >= 5:
        sd = float(np.std(floors))
        items.append({
            "name": "Noise-floor steadiness", "value": round(sd, 2), "unit": "dB (spread)",
            "flag": sd < 0.4 and silent < 0.5, "rule": "Flagged when the background level varies by less than 0.4 dB "
                                                       "between 2 s pieces.",
            "innocent": "A fan, tape hiss or a quiet studio is just as steady."})
    reg = _phase_regularity(r, a, b, _part(check, 0.6, 1.0))
    if reg is not None:
        items.append({
            "name": "Phase regularity", "value": round(reg, 3), "unit": "0 (random) to 1 (regular)", "flag": None,
            "rule": "Value only. There is no tested limit for it, so it is never flagged.",
            "innocent": "Steady tones, music and hum score high."})
    return {
        "experimental": True, "confidence": "none", "items": items,
        "method": "Separate measurements with fixed limits. They have not been validated on known synthetic and real "
                  "recordings.",
        "caveats": ["Experimental. These figures cannot tell whether a recording is AI-generated, and there is no "
                    "overall score on "
                    "purpose.", "No flag does not mean that a recording is genuine."],
    }


def _phase_regularity(r: Reader, a: int, b: int, check: CheckFn | None) -> float | None:
    """How well each strong bin's phase follows from the two frames before it (mean resultant length)."""
    win = 2 ** round(math.log2(0.032 * r.sr))
    hop = win // 4
    w = window("hann", win)
    n = min((b - a - win) // hop + 1, 20000)
    if n < 20:
        return None
    acc, cnt = 0j, 0
    per = 2000
    for i in range(0, n - 2, per):
        if check:
            check(i / n)
        k = min(per + 2, n - i)
        x = r.read(a + i * hop, a + (i + k - 1) * hop + win)
        sp = np.asarray(sfft.rfft(np.lib.stride_tricks.sliding_window_view(x, win)[::hop] * w, axis=1, workers=-1))
        mag = np.abs(sp)
        top = mag[1:-1] >= np.maximum(np.percentile(mag[1:-1], 90, axis=1, keepdims=True), 1e-5)
        d = np.angle(sp[2:] * np.conj(sp[1:-1]) ** 2 * sp[:-2])
        acc += complex(np.sum(np.exp(1j * d[top])))
        cnt += int(top.sum())
    return abs(acc) / cnt if cnt >= 100 else None
