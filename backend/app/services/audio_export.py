"""Files made from the Audio Lab: pictures, tables, sound and reports. All go to ``<case>/exports`` with hash and "
  "log."""

from __future__ import annotations

import base64
import csv
import hashlib
import html
import io
import math
import re
import subprocess
from datetime import UTC, datetime
from functools import lru_cache
from typing import Any

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

from app.core.arabic import Words, isolate
from app.core.case import CaseContext
from app.core.words import count
from app.models import Evidence
from app.services import audio_dsp as dsp
from app.services import audio_lab as lab
from app.services.audio_dsp import AudioError
from app.services.imagetext import label
from app.services.pdf import html_to_pdf
from app.services.prereqs import CREATE_NO_WINDOW
from app.services.tools import tool

COLORMAPS = {"magma": cv2.COLORMAP_MAGMA, "inferno": cv2.COLORMAP_INFERNO, "viridis": cv2.COLORMAP_VIRIDIS,
             "gray": None}


@lru_cache(8)
def lut(name: str) -> np.ndarray:
    """[256, 3] RGB."""
    if name not in COLORMAPS:
        raise AudioError(f"Unknown colour map: {name}")
    ramp = np.arange(256, dtype=np.uint8)
    code = COLORMAPS[name]
    if code is None:
        return np.stack([ramp] * 3, 1)
    return np.asarray(cv2.applyColorMap(ramp[:, None], code)[:, 0, ::-1])


def save(ctx: CaseContext, ev: Evidence, name: str, data: bytes, kind: str, details: dict[str, Any]) -> dict[str, Any]:
    ctx.exports.mkdir(parents=True, exist_ok=True)
    (ctx.exports / name).write_bytes(data)
    return _log(ctx, ev, name, hashlib.sha256(data).hexdigest(), len(data), kind, details)


def _log(ctx: CaseContext, ev: Evidence, name: str, sha: str, size: int, kind: str,
         details: dict[str, Any]) -> dict[str, Any]:
    ctx.audit.log("audio.export", "export", name, {
        "kind": kind, "evidence_id": ev.id, "evidence_sha256": ev.sha256, "sha256": sha, "size": size, **details})
    return {"name": name, "sha256": sha, "size": size, "url": f"/api/audio/exports/{name}"}


def file_name(ev: Evidence, what: str, ext: str) -> str:
    stamp = datetime.now(UTC).strftime("%Y%m%d-%H%M%S-%f")[:-3]
    return f"audio-{stamp}-e{ev.id}-{what}.{ext}"


# ---------------------------------------------------------------- picture

def nice_ticks(a: float, b: float, count: int) -> list[float]:
    raw = (b - a) / max(1, count)
    if raw <= 0:
        return []
    mag = 10.0 ** math.floor(math.log10(raw))
    step = next(m * mag for m in (1, 2, 5, 10) if m * mag >= raw * 0.999)
    return [i * step for i in range(math.ceil(a / step - 1e-9), math.floor(b / step + 1e-9) + 1)]


def freq_ticks(f0: float, f1: float, scale: str) -> list[float]:
    if scale == "linear":
        return nice_ticks(f0, f1, 9)
    return [f for f in (20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000) if f0 <= f <= f1]


def fmt_time(t: float) -> str:
    m, s = divmod(t, 60)
    return f"{int(m)}:{s:06.3f}".rstrip("0").rstrip(".") if m else f"{t:.3f}".rstrip("0").rstrip(".") + " s"


def _hz(f: float) -> str:
    return f"{f / 1000:g} kHz" if f >= 1000 else f"{f:g} Hz"


def spectrogram_png(snd: lab.Sound, ev: Evidence, notes: list[dict[str, Any]], p: dict[str, Any]) -> bytes:
    w, h, left, top, right, bottom = 1400, 720, 84, 58, 100, 104
    m, meta = dsp.spectrogram(snd.channel(p["channel"]), win=p["win"], window_name=p["window"], overlap=p["overlap"],
                              t0=p["t0"], t1=p["t1"], cols=w, rows=h, f0=p["f0"], f1=p["f1"], scale=p["scale"])
    if p["clean"]:
        m = dsp.clean_spectrum(m, p["clean"])
    if p["sharpen"]:
        m = dsp.sharpen_harmonics(m)
    lo, hi = p["db_min"], p["db_max"]
    table = lut(p["colormap"])
    idx = np.nan_to_num(np.clip((m - lo) / (hi - lo), 0, 1) * 255, nan=0).astype(np.uint8)
    rgb = np.where(np.isnan(m)[..., None], np.uint8(24), table[idx])[::-1].astype(np.uint8)
    img = Image.new("RGB", (left + w + right, top + h + bottom), "#ffffff")
    img.paste(Image.fromarray(np.ascontiguousarray(rgb)), (left, top))
    d = ImageDraw.Draw(img)
    f, small = ImageFont.load_default(15), ImageFont.load_default(13)
    name = label(ev.original_name[:110], 19)
    sv0, sv1 = float(dsp.to_scale(p["f0"], p["scale"])), float(dsp.to_scale(p["f1"], p["scale"]))

    def px(t: float) -> float:
        return left + (t - p["t0"]) / (p["t1"] - p["t0"]) * w

    def py(v: float) -> float:
        return top + h - (float(dsp.to_scale(max(v, 1e-3), p["scale"])) - sv0) / (sv1 - sv0) * h

    d.text((left, 14), name[0], "#111111", name[1])
    for t in nice_ticks(p["t0"], p["t1"], 10):
        d.line([(px(t), top + h), (px(t), top + h + 6)], "#333333")
        d.text((px(t), top + h + 9), fmt_time(t), "#333333", f, anchor="ma")
    for v in freq_ticks(p["f0"], p["f1"], p["scale"]):
        d.line([(left - 6, py(v)), (left, py(v))], "#333333")
        d.text((left - 10, py(v)), _hz(v), "#333333", f, anchor="rm")
    # drawings, clipped to the plot
    layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    ld = ImageDraw.Draw(layer)
    for a in notes:
        pts = [(px(t) - left, py(v) - top) for t, v in a["points"]]
        if a["t_end"] < p["t0"] or a["t_start"] > p["t1"]:
            continue
        if a["shape"] == "rect":
            (x0, y0), (x1, y1) = pts
            ld.rectangle([min(x0, x1), min(y0, y1), max(x0, x1), max(y0, y1)], outline=a["color"], width=2)
        elif a["shape"] == "note":
            x0, y0 = pts[0]
            ld.ellipse([x0 - 5, y0 - 5, x0 + 5, y0 + 5], fill=a["color"])
        else:
            ld.line(pts, a["color"], 2)
        text = a["label"]
        if a["shape"] == "measure":
            (ta, fa), (tb, fb) = a["points"]
            text = f"{text} {abs(tb - ta):.3f} s, {abs(fb - fa):.1f} Hz".strip()
        if text:
            x0, y0 = min(q[0] for q in pts) + 8, max(4.0, min(q[1] for q in pts) - 20)
            text, tf = label(text, 15)
            box = ld.textbbox((x0, y0), text, tf)
            ld.rectangle([box[0] - 4, box[1] - 3, box[2] + 4, box[3] + 3], fill=(0, 0, 0, 200))
            ld.text((x0, y0), text, a["color"], tf)
    img.paste(layer, (left, top), layer)
    # colour bar
    bar = np.repeat(table[np.linspace(255, 0, h).astype(int)][:, None], 18, axis=1)
    img.paste(Image.fromarray(np.ascontiguousarray(bar)), (left + w + 16, top))
    for v in nice_ticks(lo, hi, 8):
        y = top + h - (v - lo) / (hi - lo) * h
        d.text((left + w + 40, y), f"{v:g} dB", "#333333", small, anchor="lm")
    extra = [x for x, on in (("noise reduced for display", p["clean"]),
                             ("harmonics sharpened for display", p["sharpen"]))
             if on]
    foot = [f"Channel {p['channel']} · {p['window']} window, {p['win']} samples, overlap {meta['overlap_used']:.0%} · "
            f"{p['scale']} frequency scale · level in dBFS" + "".join(f" · {x}" for x in extra),
            f"Edits: {lab.describe_recipe(snd.meta['recipe'])}"[:190],
            f"Evidence {ev.id} · SHA-256 {ev.sha256} · made {datetime.now(UTC):%Y-%m-%d %H:%M:%S} UTC by Trace"]
    for i, line in enumerate(foot):
        d.text((left, top + h + 36 + 20 * i), line, "#444444", small)
    buf = io.BytesIO()
    img.save(buf, "PNG")
    return buf.getvalue()


# ---------------------------------------------------------------- tables

def _csv(rows: list[list[Any]]) -> bytes:
    buf = io.StringIO(newline="")
    csv.writer(buf).writerows(rows)
    return buf.getvalue().encode("utf-8")


def spectrum_csv(freqs: np.ndarray, levels: np.ndarray) -> bytes:
    return _csv([["frequency_hz", "level_dbfs"],
                 *[[f"{f:.4f}", f"{v:.3f}"] for f, v in zip(freqs, levels, strict=True)]])


def result_csv(ev: Evidence, row: dict[str, Any]) -> bytes:
    """A stored result as a table, under comment lines that say what it is and how far to trust it."""
    kind, res = row["kind"], row["result"]
    text, blocks = result_blocks(kind, res)
    s = row["settings"]
    about = [f"Trace: {row['title']}", f"File {ev.id}: {ev.original_name}", f"SHA-256: {row['evidence_sha256']}",
             f"Channel: {row['channel']}", f"Edits: {lab.describe_recipe(row['recipe'])}",
             "Settings: " + ", ".join(f"{k} = {v}" for k, v in s.items()), f"Result: {text}" if text else "",
             f"Confidence: {res['confidence']}" if res.get("confidence") else "", f"Method: {res['method']}",
             *[f"Note: {c}" for c in res.get("caveats", [])]]
    return _csv([["# " + " ".join(x.split())] for x in about if x]) + _table(kind, res, blocks)


def _table(kind: str, res: dict[str, Any], blocks: list[Table]) -> bytes:
    if kind == "enf":
        tr = res["trace"]
        return _csv([["time_s", "frequency_hz"], *[[t, "" if f is None else f] for t, f in zip(tr["t"], tr["f"],
                                                                                                strict=True)]])
    if kind == "enf_compare":
        return _csv([["second", "recording_hz", "reference_hz"], *[
            [i, "" if a is None else a, b]
            for i, (a, b) in enumerate(zip(res["trace"], res["reference"], strict=True))]])
    rows: list[list[Any]] = []
    for head, body in blocks:
        rows += [head, *body]
    return _csv(rows)


# ---------------------------------------------------------------- sound

def export_wav(ctx: CaseContext, ev: Evidence, snd: lab.Sound, t0: float | None, t1: float | None) -> dict[str, Any]:
    a = max(0, round((t0 or 0) * snd.sr))
    b = min(snd.n, round(t1 * snd.sr) if t1 is not None else snd.n)
    if b <= a:
        raise AudioError("The selected part lies outside the sound")
    ctx.exports.mkdir(parents=True, exist_ok=True)
    name = file_name(ev, "sound", "wav")
    dest = ctx.exports / name
    over = 0
    proc = subprocess.Popen([tool("ffmpeg"), "-v", "error", "-y", "-f", "f32le", "-ar", str(snd.sr), "-ac",
                             str(snd.channels), "-i", "pipe:0", "-c:a", "pcm_s24le", "-rf64", "auto", "-fflags",
                             "+bitexact", str(dest)], stdin=subprocess.PIPE, stderr=subprocess.PIPE,
                            creationflags=CREATE_NO_WINDOW)
    assert proc.stdin and proc.stderr
    try:
        for s in range(a, b, lab.BLOCK):
            x = snd.frames(s, min(b, s + lab.BLOCK))
            over += int((np.abs(x) > 1).sum())
            proc.stdin.write(x.astype("<f4").tobytes())
        proc.stdin.close()
    except OSError:
        pass  # ffmpeg stopped; its message is read below
    err = proc.stderr.read().decode("utf-8", "replace").strip()
    if proc.wait() != 0:
        dest.unlink(missing_ok=True)
        raise AudioError(f"ffmpeg could not write the sound: {err.splitlines()[-1][:300] if err else 'unknown error'}")
    with dest.open("rb") as fh:
        sha = hashlib.file_digest(fh, "sha256").hexdigest()
    out = _log(ctx, ev, name, sha, dest.stat().st_size, "wav", {
        "edits": snd.meta["recipe"], "t0": a / snd.sr, "t1": b / snd.sr, "samples_over_full_scale": over})
    return {**out, "samples_over_full_scale": over}


# ---------------------------------------------------------------- report

Table = tuple[list[str], list[list[Any]]]


def _v(v: Any, unit: str = "") -> str:
    if v is None:
        return "not measurable"
    if isinstance(v, bool):
        return "yes" if v else "no"
    return f"{v:.6g} {unit}".strip() if isinstance(v, float) else f"{v} {unit}".strip()


def result_blocks(kind: str, r: dict[str, Any]) -> tuple[str, list[Table]]:
    """One sentence and tables for a stored result."""
    kv = ["Measurement", "Value"]
    if kind == "statistics":
        return "", [(kv, [["Length", _v(r["duration"], "s")], ["Sample rate", _v(r.get("sample_rate"), "Hz")],
                          ["RMS level", _v(r["rms_db"], "dBFS")], ["Peak", _v(r["peak_db"], "dBFS")],
                          ["Crest factor", _v(r["crest_db"], "dB")], ["Loudness", _v(r["lufs"], "LUFS")],
                          ["Noise floor", _v(r["noise_floor_db"], "dBFS")], ["DC offset", _v(r["dc_offset"])],
                          ["Clipped samples", _v(r["clipped_samples"])]])]
    if kind == "harmonics":
        if not r["found"]:
            return "No harmonic series was found.", []
        return (f"Fundamental {r['f0']:.3f} Hz with {len(r['partials'])} partials.",
                [(["Partial", "Frequency (Hz)", "Level (dBFS)", "Off by (Hz)"],
                  [[q["n"], f"{q['freq']:.2f}", f"{q['db']:.1f}", f"{q['off_hz']:+.2f}"] for q in r["partials"]])])
    if kind == "enf":
        s = (f"Mains hum near {r['mains']} Hz, mean {r['mean_hz']:.4f} Hz, valid in {r['share']:.0%} of the time."
             if r["found"] and r["mean_hz"] is not None else "No steady mains hum was found.")
        return s, [(["Harmonic", "Frequency (Hz)", "Valid share", "Median SNR (dB)"],
                    [[q["harmonic"], q["freq"], f"{q['share']:.0%}", q["snr_db"]] for q in r["harmonics"]])]
    if kind == "enf_compare":
        when = f", {r['match_utc']} by the reference clock" if r.get("match_utc") else ""
        side = "before" if r["offset_s"] < 0 else "after"
        return (f"The difference is smallest when the recording starts {abs(r['offset_s']):.0f} s {side} the start of "
                f"the reference{when}.",
                [(kv, [["RMS difference", _v(r["rmse_hz"], "Hz")], ["Correlation", _v(r["correlation"])],
                       ["Next best place", _v(r["second_rmse_hz"], "Hz")], ["Points compared", _v(r["points"])]])])
    if kind == "environment":
        s = (f"Estimated echo time (RT60) {r['rt60_s']} s, middle half of the values {r['rt60_low']} to "
             f"{r['rt60_high']} s, "
             f"from {r['decays']} stops." if r["rt60_s"] is not None
             else f"Too few clean stops for an echo estimate ({r['decays']} found, 3 needed).")
        return s, [(["Band (Hz)", "Share of energy", "Mean (dBFS)", "Quietest 10 % (dBFS)"],
                    [[b["hz"], f"{b['share']:.1%}", b["mean_db"], b["floor_db"]] for b in r["bands"]])]
    if kind == "resampling":
        if not r["found"]:
            return f"No steep cut-off below half the sample rate ({r['nyquist_hz']:g} Hz) was found.", []
        s = f"The spectrum ends near {r['cutoff_hz']:.0f} Hz, {r['drop_db']:.0f} dB down."
        if r["likely_rate"]:
            s += f" Consistent with sound that once had a sample rate of {r['likely_rate']} Hz."
        return s, []
    if kind == "edits":
        if not r["found"]:
            return "No candidate edit points were found. " + r["phase_note"], []

        def sign(q: dict[str, Any]) -> str:
            return (f"noise floor {q['change_db']:+.1f} dB" if q["kind"] == "noise"
                    else f"mains phase jump {q['jump_deg']:+.0f}°")
        return (f"{count(len(r['candidates']), 'possible cut')}. {r['phase_note']}",
                [(["Time (s)", "Signs", "Confidence"],
                  [[f"{c['t']:.2f}", ", ".join(sign(q) for q in c["signs"]), c["confidence"]]
                   for c in r["candidates"]])])
    if kind == "ai":
        return "Experimental measurements without an overall verdict.", [
            (["Measurement", "Value", "Flagged", "Rule", "Innocent causes"],
             [[i["name"], _v(i["value"], i["unit"]), "no limit" if i["flag"] is None else _v(i["flag"]), i["rule"],
               i["innocent"]] for i in r["items"]])]
    raise AudioError("Unknown result")


def say_blocks(t: Words, found: tuple[str, list[Table]]) -> tuple[str, list[Table]]:
    """The sentence and tables of ``result_blocks`` in the language of the document."""
    text, tables = found
    return t.known(text), [([t.known(c) for c in head], [[t.known(c) for c in row] for row in body])
                           for head, body in tables]


def _enf_svg(kind: str, r: dict[str, Any], t: Words) -> str:
    series = [("#0f766e", r["trace"]["f"] if kind == "enf" else r["trace"])]
    if kind == "enf_compare":
        series.append(("#c2410c", r["reference"]))
    vals = [v for _, s in series for v in s if v is not None]
    if len(vals) < 2:
        return ""
    lo, hi = min(vals), max(vals)
    pad = max((hi - lo) * 0.08, 0.002)
    lo, hi = lo - pad, hi + pad
    n = len(series[0][1])
    out = ['<svg direction="ltr" viewBox="0 0 720 200" width="100%" font-size="10" fill="none">']
    for v in nice_ticks(lo, hi, 4):
        y = 185 - (v - lo) / (hi - lo) * 175
        out.append(f'<path d="M60 {y:.1f}H715" stroke="#ddd"/><text x="55" y="{y + 3:.1f}" text-anchor="end" '
                   f'fill="#444">{v:.4g} Hz</text>')
    for color, s in series:
        path, pen = [], False
        for i, v in enumerate(s):
            if v is not None:
                x, y = 60 + 655 * i / max(1, n - 1), 185 - (v - lo) / (hi - lo) * 175
                path.append(f"{'L' if pen else 'M'}{x:.1f} {y:.1f}")
            pen = v is not None
        out.append(f'<path d="{"".join(path)}" stroke="{color}" stroke-width="1.3"/>')
    legend = t("Recording (green) and reference (orange), one point per second" if kind == "enf_compare" else
               "Recording, one point per second")
    out.append(f'<text x="60" y="198" fill="#444">{legend}</text></svg>')
    return "".join(out)


def _md(s: Any) -> str:
    """Text that stays text in Markdown: no headings, lists or HTML out of what somebody typed."""
    out = str(s)
    for c in "\\`*_[]<>|#":
        out = out.replace(c, "\\" + c)
    out = re.sub(r"&(?=#?\w+;)", r"\\&", out)
    out = re.sub(r"(?m)^(\s*)(?=[-+](\s|$)|-{2,}\s*$|=+\s*$|~{3,})", r"\1\\", out)
    out = re.sub(r"(?m)^(\s*\d+)(?=[.)](\s|$))", r"\1\\", out)
    return out.replace("\n", " ")


CSS = """body{font:11pt/1.45 "Segoe UI",Arial,sans-serif;color:#1b1b1b}h1{font-size:20pt;margin:0 0 4pt}
h2{font-size:14pt;margin:18pt 0 4pt;border-bottom:1px solid #bbb;padding-bottom:2pt;break-after:avoid}
table{border-collapse:collapse;width:100%;margin:6pt 0;font-size:9.5pt}th,td{border:1px solid #ccc;padding:3pt 5pt;
text-align:left;vertical-align:top;overflow-wrap:anywhere}th{background:#f1f1f1}tr{break-inside:avoid}
.s{color:#555;font-size:9pt}img{width:100%}ul{margin:4pt 0 0;padding-inline-start:16pt}li{font-size:9.5pt}"""
RTL_CSS = "body{line-height:1.6}h1,h2,h3,p,li,th,td{text-align:right}p>span{unicode-bidi:isolate}"


def document(title: str, css: str, body: str, t: Words) -> str:
    return (f"<!doctype html><html lang='{t.language}' dir='{'rtl' if t.rtl else 'ltr'}'><meta charset='utf-8'>"
            f"<title>{html.escape(title)}</title><style>{css}{RTL_CSS if t.rtl else ''}</style>{body}</html>")


def right_to_left(md: str, t: Words) -> str:
    """Markdown has no direction of its own; readers that know HTML follow this."""
    return f'<div dir="rtl">\n\n{md}\n</div>\n' if t.rtl else md


def report(ctx: CaseContext, ev: Evidence, result_ids: list[int], picture: bytes | None) -> list[dict[str, Any]]:
    """Markdown and PDF with the same content. The picture is the current spectrogram view."""
    rows = [lab.result_dict(lab.get_result(ctx, ev.id or 0, i)) for i in result_ids]
    if not rows and not picture:
        raise AudioError("There is nothing to report yet: run an analysis first")
    case = ctx.info()
    t = Words()
    facts: list[list[Any]] = [[t("File"), ev.original_name], [t("File number"), ev.id], ["SHA-256", ev.sha256],
                              [t("Size"), t("{0} bytes", f"{ev.size:,}")],
                              [t("Project"), case.name], [t("Made by"), t.known(ctx.examiner())],
                              [t("Report made"), f"{datetime.now(UTC):%Y-%m-%d %H:%M:%S} UTC"],
                              [t("Software"), ", ".join(f"{k} {v}" for k, v in dsp.tool_versions().items())]]
    summary: Table = (["", ""], facts)
    intro = t("Results marked with a confidence are indicators for you to weigh. They are not proof. "
              "The original file was read only and has not been changed.")
    name = t("Audio report")
    md = [f"# {name}", "", intro, "", *_md_table(summary)]
    h = [f"<h1>{name}</h1><p>{html.escape(intro)}</p>", _html_table(summary, t=t)]
    files = []
    if picture:
        pic = save(ctx, ev, file_name(ev, "spectrogram", "png"), picture, "png", {"for": "report"})
        files.append(pic)
        what, sha = t("Spectrogram"), t("Picture SHA-256: {0}", pic["sha256"])
        md += ["", f"## {what}", "", f"![{what}]({pic['name']})", "", sha]
        h.append(f"<h2>{what}</h2><img src='data:image/png;base64,{base64.b64encode(picture).decode()}'>"
                 f"<p class='s'>{sha}</p>")
    for r in rows:
        res, kind = r["result"], r["kind"]
        text, tables = say_blocks(t, result_blocks(kind, res))
        conf = res.get("confidence")
        st = r["settings"]
        title = t.known(r["title"])
        used = (t("Channel {0}. Edits: {1}.", t(r["channel"]), lab.describe_recipe(r["recipe"], t.known)) + " "
                + isolate(". ".join(f"{k}: {v}" for k, v in st.items()) + ".") + " "
                + t("Measured {0}.", r["created_at"]))
        md += ["", f"## {title}", ""]
        h.append(f"<h2>{html.escape(title)}</h2>")
        if text:
            md += [_md(text), ""]
            h.append(f"<p>{html.escape(text)}</p>")
        if conf:
            conf = t("Confidence: {0}", t.known(conf))
            md += [f"**{_md(conf)}**", ""]
            h.append(f"<p><b>{html.escape(conf)}</b></p>")
        if kind in ("enf", "enf_compare"):
            h.append(_enf_svg(kind, res, t))
        for table in tables:
            md += [*_md_table(table), ""]
            h.append(_html_table(table, t=t))
        method = t("Method: {0}", t.known(res["method"]))
        md += [_md(method), "", _md(used)]
        h.append(f"<p class='s'>{html.escape(method)}<br>{html.escape(used)}</p>")
        if res.get("caveats"):
            caveats = [t.known(c) for c in res["caveats"]]
            md += ["", *[f"- {_md(c)}" for c in caveats]]
            h.append("<ul>" + "".join(f"<li>{html.escape(c)}</li>" for c in caveats) + "</ul>")
    pdf = html_to_pdf(document(name, CSS, "".join(h), t))
    base = file_name(ev, "report", "")
    info = {"results": result_ids}
    return [save(ctx, ev, base + "pdf", pdf, "report", info),
            save(ctx, ev, base + "md", right_to_left("\n".join(md) + "\n", t).encode("utf-8"), "report", info), *files]


def _md_table(t: Table) -> list[str]:
    return ["| " + " | ".join(_md(c) for c in t[0]) + " |", "|" + " --- |" * len(t[0]),
            *["| " + " | ".join(_md(c) for c in r) + " |" for r in t[1]]]


def _html_table(table: Table, whole: tuple[int, ...] = (), t: Words | None = None) -> str:
    def cell(tag: str, c: Any, cls: str = "") -> str:
        return f"<{tag}{cls}{t.side(c) if t else ''}>{html.escape(str(c))}</{tag}>"

    head = "<tr>" + "".join(cell("th", c) for c in table[0]) + "</tr>" if any(table[0]) else ""
    body = "".join("<tr>" + "".join(cell("td", c, " class=w" if n in whole else "") for n, c in enumerate(r)) + "</tr>"
                   for r in table[1])
    return f"<table>{head}{body}</table>"
