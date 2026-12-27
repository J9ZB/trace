"""Audio Lab API (SPEC §10): decoded sound, spectrogram and waveform data, playback, drawings, analyses and exports.

``recipe`` (a JSON list of edits) selects the version of the sound. A version that is not in the cache gives 409 with
``X-Trace-Prepare: 1``: ask ``/prepare`` for it, wait for the job, then ask again.
"""

from __future__ import annotations

import hashlib
import json
import re
import struct
from collections.abc import Iterator
from datetime import datetime, timedelta
from typing import Any

import numpy as np
from fastapi import APIRouter, Depends, Header, HTTPException, Query
from fastapi.responses import FileResponse, Response, StreamingResponse
from pydantic import BaseModel, Field

from app.api.deps import require_case
from app.core.case import CaseContext
from app.core.jobs import job_to_dict
from app.models import Evidence, Metadata
from app.services import audio_analysis as an
from app.services import audio_dsp as dsp
from app.services import audio_export as ex
from app.services import audio_lab as lab
from app.services.audio_dsp import AudioError
from app.services.pdf import PdfError
from app.services.tools import ToolMissing
from app.services.viewer import ViewerError

router = APIRouter(prefix="/api/audio", tags=["audio"])

KNOWN = (AudioError, ToolMissing, ViewerError, PdfError)
Channel = Query("mono", pattern="^(mono|left|right|mid|side)$")


def _ev(ctx: CaseContext, evidence_id: int) -> Evidence:
    with ctx.session() as s:
        ev, md = s.get(Evidence, evidence_id), s.get(Metadata, evidence_id)
    if not ev:
        raise HTTPException(404, "File not found")
    if not lab.has_sound(ev, md):
        raise HTTPException(400, "This item has no sound")
    return ev


def _bad(exc: Exception) -> HTTPException:
    return HTTPException(400, str(exc))


def _recipe(ctx: CaseContext, ev: Evidence, raw: Any) -> list[dict[str, Any]]:
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except ValueError as exc:
            raise HTTPException(400, "The edits are not valid JSON") from exc
    if not raw:
        return []
    try:
        return lab.validate_recipe(raw, lab.sample_rate(ctx, ev))
    except KNOWN as exc:
        raise _bad(exc) from exc


def _sound(ctx: CaseContext, ev: Evidence, raw: Any) -> lab.Sound:
    snd = lab.find(ctx, lab.version_key(ev, _recipe(ctx, ev, raw)))
    if snd is None:
        raise HTTPException(409, "This sound has to be prepared first", headers={"X-Trace-Prepare": "1"})
    return snd


def _binary(m: np.ndarray, meta: dict[str, Any]) -> Response:
    return Response(m.astype("<f4").tobytes(), media_type="application/octet-stream", headers={
        "X-Trace-Meta": json.dumps(meta), "Cache-Control": "private, max-age=600"})


@router.get("/schema")
def schema() -> dict[str, Any]:
    return {"edits": lab.ops_schema(), "windows": list(dsp.WINDOWS), "window_sizes": list(dsp.WINDOW_SIZES),
            "scales": list(dsp.SCALES), "channels": list(lab.CHANNELS), "analyses": lab.KINDS,
            "colormaps": {n: ex.lut(n).tolist() for n in ex.COLORMAPS}, "tool_versions": dsp.tool_versions()}


@router.get("/items")
def items(ctx: CaseContext = Depends(require_case)) -> list[dict[str, Any]]:
    return lab.list_items(ctx)


@router.get("/exports/{name}")
def export_file(name: str, ctx: CaseContext = Depends(require_case)) -> FileResponse:
    if not re.fullmatch(r"audio-[\w-]+\.(png|csv|wav|pdf|md)", name) or not (ctx.exports / name).is_file():
        raise HTTPException(404, "Export not found")
    return FileResponse(ctx.exports / name, filename=name)


class RecipeIn(BaseModel):
    recipe: list[dict[str, Any]] = []


@router.post("/{evidence_id}/prepare")
def prepare(evidence_id: int, body: RecipeIn, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    ev = _ev(ctx, evidence_id)
    recipe = _recipe(ctx, ev, body.recipe)
    try:
        key, job = lab.prepare(ctx, ev, recipe)
    except KNOWN as exc:
        raise _bad(exc) from exc
    snd = lab.find(ctx, key)
    return {"ready": snd is not None, "job": job_to_dict(job) if job else None, "recipe": recipe,
            "sound": {**snd.meta, "duration": snd.duration, "key": key} if snd else None}


@router.get("/{evidence_id}/spectrogram")
def spectrogram(evidence_id: int, t0: float, t1: float, f0: float = 0, f1: float = Query(..., gt=0),
                cols: int = Query(800, ge=8, le=4096), rows: int = Query(400, ge=8, le=2048), win: int = 4096,
                window: str = "hann", overlap: float = Query(0.75, ge=0, le=0.99), scale: str = "linear",
                channel: str = Channel, clean: float = Query(0, ge=0, le=3), sharpen: bool = False,
                recipe: str | None = None, ctx: CaseContext = Depends(require_case)) -> Response:
    """float32 dBFS, rows from low to high frequency; NaN where there is no sound."""
    snd = _sound(ctx, _ev(ctx, evidence_id), recipe)
    try:
        m, meta = dsp.spectrogram(snd.channel(channel), win=win, window_name=window, overlap=overlap, t0=t0, t1=t1,
                                  cols=cols, rows=rows, f0=f0, f1=f1, scale=scale)
    except AudioError as exc:
        raise _bad(exc) from exc
    if clean:
        m = dsp.clean_spectrum(m, clean)
    if sharpen:
        m = dsp.sharpen_harmonics(m)
    return _binary(m, {**meta, "cols": cols, "rows": rows})


@router.get("/{evidence_id}/waveform")
def waveform(evidence_id: int, t0: float, t1: float, cols: int = Query(800, ge=8, le=4096), channel: str = Channel,
             recipe: str | None = None, ctx: CaseContext = Depends(require_case)) -> Response:
    """float32 [cols, 3]: minimum, maximum, RMS."""
    snd = _sound(ctx, _ev(ctx, evidence_id), recipe)
    try:
        return _binary(lab.waveform(snd, channel, t0, t1, cols), {"cols": cols, "rows": 3})
    except AudioError as exc:
        raise _bad(exc) from exc


def _spectrum(snd: lab.Sound, channel: str, t0: float, t1: float | None, win: int, window: str
              ) -> tuple[np.ndarray, float]:
    r = snd.channel(channel)
    p = (dsp.spectrum_at(r, t0, win, window) if t1 is None else dsp.average_spectrum(r, t0, t1, win, window))
    return p, snd.sr / win


@router.get("/{evidence_id}/spectrum")
def spectrum(evidence_id: int, t0: float, t1: float | None = None, win: int = 4096, window: str = "hann",
             channel: str = Channel, recipe: str | None = None, ctx: CaseContext = Depends(require_case)
             ) -> dict[str, Any]:
    """Spectrum at a moment, or the average from t0 to t1, with its strongest peaks."""
    snd = _sound(ctx, _ev(ctx, evidence_id), recipe)
    try:
        p, bin_hz = _spectrum(snd, channel, t0, t1, win, window)
    except AudioError as exc:
        raise _bad(exc) from exc
    return {"bin_hz": bin_hz, "db": np.round(np.asarray(dsp.db(p)), 2).tolist(), "peaks": dsp.find_peaks(p, bin_hz)}


@router.get("/{evidence_id}/play")
def play(evidence_id: int, channel: str = "source", recipe: str | None = None,
         range_: str | None = Header(None, alias="Range"),
         ctx: CaseContext = Depends(require_case)) -> Response:
    """16-bit WAV for the player, made while it is sent. Range requests let the player jump."""
    snd = _sound(ctx, _ev(ctx, evidence_id), recipe)
    if channel != "source" and channel not in lab.CHANNELS:
        raise HTTPException(400, "Unknown channel")
    try:
        if channel != "source":
            snd.channel(channel)
    except AudioError as exc:
        raise _bad(exc) from exc
    ch = min(snd.channels, 2) if channel == "source" else 1
    down = lab.stereo_weights(snd.meta) if channel == "source" and snd.channels > 2 else None
    fb = ch * 2
    size = snd.n * fb
    if size > 0xFFFFFFFF - 44:
        raise HTTPException(400, "This sound is too long to play (4 GB limit of WAV)")
    head = struct.pack("<4sI4s4sIHHIIHH4sI", b"RIFF", size + 36, b"WAVE", b"fmt ", 16, 1, ch, snd.sr, snd.sr * fb, fb,
                       16,                        b"data", size)
    total = size + 44
    a, b = 0, total - 1
    m = re.fullmatch(r"bytes=(\d*)-(\d*)", range_ or "")
    if m and (m[1] or m[2]):
        a = int(m[1]) if m[1] else max(0, total - int(m[2]))
        b = min(total - 1, int(m[2])) if m[1] and m[2] else total - 1
        if a > b:
            return Response(status_code=416, headers={"Content-Range": f"bytes */{total}"})

    def body() -> Iterator[bytes]:
        pos = a
        if pos < 44:
            yield head[pos:b + 1]
            pos = 44
        while pos <= b:
            s = (pos - 44) // fb
            e = min(snd.n, s + 65536)
            x = snd.frames(s, e)
            y = x @ down if down is not None else x if channel == "source" else lab.mix(x, channel)
            raw = np.rint(np.clip(y, -1, 32767 / 32768) * 32768).astype("<i2").tobytes()
            skip = pos - 44 - s * fb
            part = raw[skip:skip + b + 1 - pos]
            yield part
            pos += len(part)

    headers = {"Accept-Ranges": "bytes", "Content-Length": str(b - a + 1), "Cache-Control": "no-store"}
    if m:
        headers["Content-Range"] = f"bytes {a}-{b}/{total}"
    return StreamingResponse(body(), 206 if m else 200, headers, "audio/wav")


# ---------------------------------------------------------------- drawings

class AnnotationIn(BaseModel):
    shape: str
    points: list[tuple[float, float]] = Field(max_length=5000)
    label: str = Field("", max_length=200)
    color: str = "#f59e0b"


class AnnotationEdit(BaseModel):
    label: str | None = Field(None, max_length=200)
    color: str | None = None


class IdsIn(BaseModel):
    ids: list[int]


@router.get("/{evidence_id}/annotations")
def annotation_list(evidence_id: int, ctx: CaseContext = Depends(require_case)) -> list[dict[str, Any]]:
    _ev(ctx, evidence_id)
    return lab.list_annotations(ctx, evidence_id)


@router.post("/{evidence_id}/annotations")
def annotation_add(evidence_id: int, body: AnnotationIn, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    _ev(ctx, evidence_id)
    try:
        return lab.add_annotation(ctx, evidence_id, body.model_dump())
    except AudioError as exc:
        raise _bad(exc) from exc


@router.patch("/{evidence_id}/annotations/{aid}")
def annotation_edit(evidence_id: int, aid: int, body: AnnotationEdit, ctx: CaseContext = Depends(require_case)
                    ) -> dict[str, Any]:
    _ev(ctx, evidence_id)
    try:
        return lab.edit_annotation(ctx, evidence_id, aid, body.label, body.color)
    except AudioError as exc:
        raise _bad(exc) from exc


@router.post("/{evidence_id}/annotations/delete")
def annotation_delete(evidence_id: int, body: IdsIn, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    _ev(ctx, evidence_id)
    return {"deleted": lab.delete_annotations(ctx, evidence_id, body.ids)}


# ---------------------------------------------------------------- analyses

class AnalyseIn(BaseModel):
    kind: str
    channel: str = "mono"
    recipe: list[dict[str, Any]] = []
    t0: float | None = Field(None, ge=0)
    t1: float | None = Field(None, gt=0)
    mains: int | None = None


class CompareIn(BaseModel):
    result_id: int
    name: str = Field("", max_length=200)
    csv: str = Field(max_length=100_000_000)


@router.get("/{evidence_id}/results")
def result_list(evidence_id: int, ctx: CaseContext = Depends(require_case)) -> list[dict[str, Any]]:
    _ev(ctx, evidence_id)
    return lab.list_results(ctx, evidence_id)


@router.post("/{evidence_id}/analyse")
def analyse(evidence_id: int, body: AnalyseIn, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    ev = _ev(ctx, evidence_id)
    if body.channel not in lab.CHANNELS:
        raise HTTPException(400, "Unknown channel")
    try:
        recipe = _recipe(ctx, ev, body.recipe)
        return job_to_dict(lab.analyse(ctx, ev, body.kind, body.channel, recipe, body.t0, body.t1, body.mains))
    except KNOWN as exc:
        raise _bad(exc) from exc


@router.post("/{evidence_id}/enf-compare")
def enf_compare(evidence_id: int, body: CompareIn, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    ev = _ev(ctx, evidence_id)
    try:
        src = lab.get_result(ctx, evidence_id, body.result_id)
        if src.kind != "enf":
            raise AudioError("Choose a mains hum result to compare")
        trace = json.loads(src.result_json)["trace"]
        ref_t, ref_f, start = an.parse_enf_csv(body.csv)
        res = an.enf_compare(trace["t"], trace["f"], ref_t, ref_f)
    except AudioError as exc:
        raise _bad(exc) from exc
    res["reference_start_utc"] = start
    if start:
        t = datetime.fromisoformat(start) + timedelta(seconds=res["offset_s"])
        res["match_utc"] = t.strftime("%Y-%m-%d %H:%M:%S UTC")
    return lab.store_result(ctx, ev, "enf_compare", src.channel, json.loads(src.recipe_json), {
        "enf_result": src.id, "reference": body.name or "reference.csv",
        "reference_sha256": hashlib.sha256(body.csv.encode("utf-8")).hexdigest()}, res)


@router.delete("/{evidence_id}/results/{rid}")
def result_delete(evidence_id: int, rid: int, ctx: CaseContext = Depends(require_case)) -> dict[str, bool]:
    _ev(ctx, evidence_id)
    try:
        lab.delete_result(ctx, evidence_id, rid)
    except AudioError as exc:
        raise HTTPException(404, str(exc)) from exc
    return {"ok": True}


# ---------------------------------------------------------------- exports

class ViewIn(BaseModel):
    recipe: list[dict[str, Any]] = []
    channel: str = "mono"
    t0: float
    t1: float
    f0: float = 0
    f1: float
    win: int = 4096
    window: str = "hann"
    overlap: float = Field(0.75, ge=0, le=0.99)
    scale: str = "linear"
    colormap: str = "magma"
    db_min: float = Field(-110, ge=-200, le=20)
    db_max: float = Field(-20, ge=-200, le=20)
    clean: float = Field(0, ge=0, le=3)
    sharpen: bool = False
    annotations: bool = True


class SpectrumIn(BaseModel):
    recipe: list[dict[str, Any]] = []
    channel: str = "mono"
    t0: float
    t1: float | None = None
    win: int = 4096
    window: str = "hann"


class WavIn(BaseModel):
    recipe: list[dict[str, Any]] = []
    t0: float | None = None
    t1: float | None = None


class ReportIn(BaseModel):
    results: list[int] = []
    view: ViewIn | None = None


def _picture(ctx: CaseContext, ev: Evidence, body: ViewIn) -> bytes:
    if body.db_max - body.db_min < 1:
        raise AudioError("The level range must span at least 1 dB")
    snd = _sound(ctx, ev, body.recipe)
    notes = lab.list_annotations(ctx, ev.id or 0) if body.annotations else []
    return ex.spectrogram_png(snd, ev, notes, body.model_dump())


@router.post("/{evidence_id}/export/png")
def export_png(evidence_id: int, body: ViewIn, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    ev = _ev(ctx, evidence_id)
    try:
        return ex.save(ctx, ev, ex.file_name(ev, "spectrogram", "png"), _picture(ctx, ev, body), "png",
                       {"view": body.model_dump()})
    except AudioError as exc:
        raise _bad(exc) from exc


@router.post("/{evidence_id}/export/spectrum")
def export_spectrum(evidence_id: int, body: SpectrumIn, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    ev = _ev(ctx, evidence_id)
    snd = _sound(ctx, ev, body.recipe)
    try:
        p, bin_hz = _spectrum(snd, body.channel, body.t0, body.t1, body.win, body.window)
    except AudioError as exc:
        raise _bad(exc) from exc
    data = ex.spectrum_csv(np.arange(p.size) * bin_hz, np.asarray(dsp.db(p)))
    return ex.save(ctx, ev, ex.file_name(ev, "spectrum", "csv"), data, "spectrum", {"settings": body.model_dump()})


@router.post("/{evidence_id}/export/result/{rid}")
def export_result(evidence_id: int, rid: int, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    ev = _ev(ctx, evidence_id)
    try:
        r = lab.get_result(ctx, evidence_id, rid)
        data = ex.result_csv(ev, lab.result_dict(r))
    except AudioError as exc:
        raise _bad(exc) from exc
    return ex.save(ctx, ev, ex.file_name(ev, r.kind.replace("_", "-"), "csv"), data, "result", {"result_id": rid})


@router.post("/{evidence_id}/export/wav")
def export_wav(evidence_id: int, body: WavIn, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    ev = _ev(ctx, evidence_id)
    snd = _sound(ctx, ev, body.recipe)
    try:
        return ex.export_wav(ctx, ev, snd, body.t0, body.t1)
    except KNOWN as exc:
        raise _bad(exc) from exc


@router.post("/{evidence_id}/report")
def report(evidence_id: int, body: ReportIn, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    ev = _ev(ctx, evidence_id)
    try:
        return {"files": ex.report(ctx, ev, body.results, _picture(ctx, ev, body.view) if body.view else None)}
    except KNOWN as exc:
        raise _bad(exc) from exc
