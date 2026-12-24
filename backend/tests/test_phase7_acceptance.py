"""Phase 7 acceptance (SPEC §15): tones ±1 bin, ENF drift recovered at 50 and 60 Hz, upsampling flagged, exports."""

from __future__ import annotations

import csv
import hashlib
import io
import json
import wave
from pathlib import Path

import numpy as np
import pytest
from conftest import wait_job
from make_fixtures import make_phase7
from PIL import Image


@pytest.fixture(scope="session")
def sounds(tmp_path_factory):
    out = tmp_path_factory.mktemp("phase7")
    return out, make_phase7(out)


def add(client, *paths: Path) -> list[int]:
    job = client.post("/api/evidence/import-paths", json={"paths": [str(p) for p in paths]}).json()
    done = wait_job(client, job)
    wait_job(client, {"id": done["result"]["analysis_job"]})  # the analysis finds out which videos have sound
    rows = {i["name"]: i["id"] for i in client.get("/api/audio/items").json()}
    return [rows[p.name] for p in paths]


def prepare(client, eid: int, recipe=()) -> dict:
    r = client.post(f"/api/audio/{eid}/prepare", json={"recipe": list(recipe)})
    assert r.status_code == 200, r.text
    if not r.json()["ready"]:
        assert wait_job(client, r.json()["job"])["status"] == "done"
        r = client.post(f"/api/audio/{eid}/prepare", json={"recipe": list(recipe)})
    assert r.json()["ready"]
    return r.json()["sound"]


def analyse(client, eid: int, kind: str, **kw) -> dict:
    r = client.post(f"/api/audio/{eid}/analyse", json={"kind": kind, **kw})
    assert r.status_code == 200, r.text
    job = wait_job(client, r.json())
    assert job["status"] == "done", job
    rid = job["result"]["result_id"]
    return next(x for x in client.get(f"/api/audio/{eid}/results").json() if x["id"] == rid)


def table(text: str) -> list[dict[str, str]]:
    """A result table without the comment lines above it."""
    return list(csv.DictReader(x for x in text.splitlines() if not x.lstrip('"').startswith("#")))


def matrix(r) -> np.ndarray:
    assert r.status_code == 200, r.text
    meta = json.loads(r.headers["x-trace-meta"])
    return np.frombuffer(r.content, "<f4").reshape(meta["rows"], meta["cols"])


def test_known_tones_within_one_bin(client, open_case, sounds):
    out, man = sounds
    src = hashlib.sha256((out / "tones.wav").read_bytes()).hexdigest()
    (eid,) = add(client, out / "tones.wav")
    url = f"/api/audio/{eid}"
    q = {"t0": 0, "t1": 10, "f1": 24000, "cols": 200, "rows": 2048}
    assert client.get(f"{url}/spectrogram", params=q).status_code == 409
    snd = prepare(client, eid)
    assert (snd["sample_rate"], snd["samples"], snd["dtype"]) == (48000, 480000, "<i2")
    for win in (2048, 8192):
        s = client.get(f"{url}/spectrum", params={"t0": 0, "t1": 10, "win": win}).json()
        for f, level in man["tones"]:
            near = min(s["peaks"], key=lambda p: abs(p["freq"] - f))
            assert abs(near["freq"] - f) <= s["bin_hz"]
            assert abs(near["db"] - level) < 1.5
    m = matrix(client.get(f"{url}/spectrogram", params={**q, "win": 4096}))
    row_hz = 24000 / 2048
    for f, _ in man["tones"]:
        lo = int((f - 300) / row_hz)
        at = (lo + int(np.argmax(m[lo:lo + round(600 / row_hz), 100])) + 0.5) * row_hz
        assert abs(at - f) <= 2 * 48000 / 4096
    r = client.get(f"{url}/waveform", params={"t0": -1, "t1": 11, "cols": 1200})
    w = np.frombuffer(r.content, "<f4").reshape(1200, 3)
    assert np.isnan(w[:99]).all() and np.isnan(w[-99:]).all() and 0.3 < np.nanmax(w[:, 1]) < 0.4
    assert hashlib.sha256((out / "tones.wav").read_bytes()).hexdigest() == src
    assert client.get("/api/evidence").status_code == 200


@pytest.mark.parametrize("mains", [50, 60])
def test_enf_drift_and_reference(client, open_case, sounds, mains):
    out, man = sounds
    truth = man["enf"][str(mains)]
    (eid,) = add(client, out / f"enf{mains}.wav")
    r = analyse(client, eid, "enf")
    res = r["result"]
    assert (res["mains"], res["confidence"]) == (mains, "high")
    got = np.array([np.nan if v is None else v for v in res["trace"]["f"]])
    want = np.interp(res["trace"]["t"], np.arange(241), truth["freq"])
    assert np.isfinite(got).mean() > 0.95
    assert np.nanmax(np.abs(got - want)) < 0.005
    assert np.corrcoef(got[np.isfinite(got)], want[np.isfinite(got)])[0, 1] > 0.98
    text = (out / f"enf{mains}_reference.csv").read_text()
    c = client.post(f"/api/audio/{eid}/enf-compare", json={"result_id": r["id"], "csv": text, "name": "ref.csv"}).json()
    assert abs(c["result"]["offset_s"] - truth["offset"]) <= 1
    assert c["result"]["match_utc"] == "2026-01-15 12:20:00 UTC"
    assert c["result"]["confidence"] == "medium"  # four minutes are too short for "high"
    bad = client.post(f"/api/audio/{eid}/enf-compare", json={"result_id": r["id"], "csv": "a,b\n1,2\n"})
    assert bad.status_code == 400
    x = client.post(f"/api/audio/{eid}/export/result/{r['id']}").json()
    text = client.get(x["url"]).text
    assert f"# Confidence: {res['confidence']}" in text and "# Method: " in text
    rows = table(text)
    assert len(rows) == len(res["trace"]["t"]) and abs(float(rows[50]["frequency_hz"]) - want[50]) < 0.005


def test_resampling_edits_and_room(client, open_case, sounds):
    out, man = sounds
    names = ("upsampled_8k_to_44k1", "fullband_44k1", "spliced", "unspliced", "room", "harmonic")
    up, full, cut, clean, room, harm = add(client, *[out / f"{n}.wav" for n in names])
    res = analyse(client, up, "resampling")["result"]
    assert res["found"] and res["likely_rate"] == 8000 and res["confidence"] == "medium"
    assert not analyse(client, full, "resampling")["result"]["found"]
    c = analyse(client, cut, "edits")["result"]["candidates"]
    assert [q["signs"][0]["kind"] for q in c] == ["noise", "phase"]
    assert abs(c[0]["t"] - man["splices"]["noise"]) < 0.3 and abs(c[1]["t"] - man["splices"]["phase"]) < 0.5
    assert not analyse(client, clean, "edits")["result"]["found"]
    e = analyse(client, room, "environment")["result"]
    assert abs(e["rt60_s"] - man["rt60"]) < 0.06
    h = analyse(client, harm, "harmonics")["result"]
    assert h["found"] and abs(h["f0"] - man["f0"]) < 0.1 and len(h["partials"]) == 8
    ai = analyse(client, full, "ai")["result"]
    assert ai["experimental"] and ai["confidence"] == "none"
    assert all(i["innocent"] and i["rule"] for i in ai["items"])


def test_edits_never_touch_the_original_and_exports_are_logged(client, open_case, sounds):
    out, _ = sounds
    (eid,) = add(client, out / "stereo.wav")
    url = f"/api/audio/{eid}"
    prepare(client, eid)
    recipe = [{"op": "highpass", "freq": 1000}, {"op": "normalise", "db": -6}]
    prepare(client, eid, recipe)
    rj = json.dumps(recipe)
    # 500 Hz is only on the left, 1500 Hz only on the right
    left = client.get(f"{url}/spectrum", params={"t0": 1, "t1": 5, "channel": "left"}).json()["peaks"][0]
    assert abs(left["freq"] - 500) < 11 and abs(left["db"] + 12.04) < 0.5
    ed = client.get(f"{url}/spectrum", params={"t0": 1, "t1": 5, "channel": "left", "recipe": rj}).json()
    assert max(ed["db"]) < left["db"] - 12
    st = analyse(client, eid, "statistics", channel="right", recipe=recipe)["result"]
    assert abs(st["peak_db"] + 6) < 0.1
    assert client.post(f"{url}/prepare", json={"recipe": [{"op": "lowpass", "freq": 30000}]}).status_code == 400
    assert client.post(f"{url}/prepare", json={"recipe": [{"op": "boom"}]}).status_code == 400

    # playback: a jump gives exactly the same bytes as the whole file
    whole = client.get(f"{url}/play")
    with wave.open(io.BytesIO(whole.content)) as w:
        assert (w.getnchannels(), w.getframerate(), w.getnframes()) == (2, 44100, 6 * 44100)
    part = client.get(f"{url}/play", headers={"Range": "bytes=300001-700002"})
    assert part.status_code == 206 and part.content == whole.content[300001:700003]
    assert client.get(f"{url}/play", headers={"Range": "bytes=99999999-"}).status_code == 416

    a = client.post(f"{url}/annotations", json={"shape": "rect", "points": [[1, 400], [2, 600]],
                                                  "label": "tone"}).json()
    assert (a["f_low"], a["f_high"]) == (400, 600)
    assert client.post(f"{url}/annotations", json={"shape": "note", "points": [[1, 1]]}).status_code == 400
    assert client.patch(f"{url}/annotations/{a['id']}", json={"label": "500 Hz tone"}).json()["label"] == "500 Hz tone"

    view = {"t0": 0, "t1": 6, "f1": 22050, "recipe": recipe, "scale": "mel", "colormap": "viridis"}
    png = client.post(f"{url}/export/png", json=view).json()
    data = client.get(png["url"]).content
    assert hashlib.sha256(data).hexdigest() == png["sha256"]
    assert Image.open(io.BytesIO(data)).size == (1584, 882)
    sp = client.post(f"{url}/export/spectrum", json={"t0": 0, "t1": 6, "channel": "right"}).json()
    rows = list(csv.DictReader(io.StringIO(client.get(sp["url"]).text)))
    assert abs(float(max(rows, key=lambda r: float(r["level_dbfs"]))["frequency_hz"]) - 1500) < 11
    wav = client.post(f"{url}/export/wav", json={"recipe": recipe, "t0": 1, "t1": 2}).json()
    with wave.open(io.BytesIO(client.get(wav["url"]).content)) as w:
        assert (w.getsampwidth(), w.getnframes()) == (3, 44100)
    ids = [r["id"] for r in client.get(f"{url}/results").json()]
    files = client.post(f"{url}/report", json={"results": ids, "view": view}).json()["files"]
    pdf, md = client.get(files[0]["url"]), client.get(files[1]["url"])
    assert pdf.content.startswith(b"%PDF") and "## Statistics" in md.text and "High-pass 1000 Hz" in md.text

    assert client.post(f"{url}/annotations/delete", json={"ids": [a["id"]]}).json() == {"deleted": 1}
    from app.core import case

    ctx = case.current_case()
    originals = [p for p in ctx.originals.rglob("*") if p.is_file()]
    assert [hashlib.sha256(p.read_bytes()).hexdigest() for p in originals] == [
        hashlib.sha256((out / "stereo.wav").read_bytes()).hexdigest()]
    assert ctx.audit.verify()["ok"]


def test_video_sound(client, open_case, sounds):
    out, _ = sounds
    if not (out / "clip_with_sound.mp4").exists():
        pytest.skip("ffmpeg is not installed")
    (eid,) = add(client, out / "clip_with_sound.mp4")
    assert prepare(client, eid)["dtype"] == "<f4"
    pk = client.get(f"/api/audio/{eid}/spectrum", params={"t0": 1, "t1": 7}).json()["peaks"][0]
    assert abs(pk["freq"] - 880) < 12
