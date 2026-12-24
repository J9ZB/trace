"""Faults found in the review of phase 7. Each test fails on the code as it was before the review."""

from __future__ import annotations

import subprocess
import threading
import wave
from pathlib import Path

import numpy as np
import pytest
from PIL import Image, ImageChops, ImageDraw
from scipy.io import wavfile
from test_phase7_acceptance import add, analyse, prepare, table

from app.services import audio_analysis as an
from app.services import audio_dsp as dsp
from app.services import audio_lab as lab
from app.services import imagetext
from app.services.tools import ToolMissing, tool

SR = 8000


def sine(f: float, seconds: float, sr: int = SR, a: float = 0.5) -> np.ndarray:
    return (a * np.sin(2 * np.pi * f * np.arange(round(seconds * sr)) / sr)).astype(np.float32)


def wav16(path: Path, x: np.ndarray, sr: int = SR) -> Path:
    x = x if x.ndim == 2 else x[:, None]
    with wave.open(str(path), "wb") as w:
        w.setparams((x.shape[1], 2, sr, 0, "NONE", ""))
        w.writeframes(np.rint(np.clip(x, -1, 32767 / 32768) * 32768).astype("<i2").tobytes())
    return path


def ffmpeg(*args: str) -> None:
    try:
        exe = tool("ffmpeg")
    except ToolMissing:
        pytest.skip("ffmpeg is not installed")
    subprocess.run([exe, "-v", "error", "-y", *args], check=True)


def test_enf_match_gives_the_start_of_the_recording():
    rng = np.random.default_rng(1)
    ref = 50 + np.cumsum(rng.normal(0, 0.002, 3000))
    for start in (300, 0):
        t = np.arange(8.0 + 60, 8 + 60 + 700)  # a selection from 1:00, first window centre 8 s into it
        res = an.enf_compare(t.tolist(), ref[start + 68:start + 768].tolist(), np.arange(3000.0), ref)
        assert res["offset_s"] == start


def test_average_spectrum_stays_inside_the_selection():
    x = np.concatenate([sine(1000, 1), sine(3000, 1), sine(2000, 0.3)])
    r = dsp.array_reader(x, SR)
    p = dsp.db(dsp.average_spectrum(r, 0.9, 1.0, 4096))
    assert abs(p[round(1000 * 4096 / SR)] + 6.02) < 0.2  # the level is right in a part shorter than the window
    assert p[round(3000 * 4096 / SR)] < -60  # nothing from after the end
    whole = dsp.db(dsp.average_spectrum(r, 0, 2.3, 8192))
    assert whole[round(2000 * 8192 / SR)] > -40  # the last 0.3 s count


def test_statistics_see_clipping_in_one_channel(client, open_case, tmp_path):
    left, right = np.clip(sine(200, 2, a=2), -1, 1), np.zeros(2 * SR, np.float32)
    (eid,) = add(client, wav16(tmp_path / "one_side.wav", np.stack([left, right], 1)))
    st = analyse(client, eid, "statistics")["result"]
    assert st["clipped_samples"] > 1000 and abs(st["peak_db"]) < 0.01


def test_clipping_in_telephone_codecs(client, open_case, tmp_path):
    src = wav16(tmp_path / "loud.wav", np.clip(sine(200, 2, a=2), -1, 1))
    for codec in ("pcm_mulaw", "pcm_alaw", "pcm_u8"):
        ffmpeg("-i", str(src), "-c:a", codec, str(tmp_path / f"{codec}.wav"))
    ids = add(client, *[tmp_path / f"{c}.wav" for c in ("pcm_mulaw", "pcm_alaw", "pcm_u8")])
    assert all(analyse(client, i, "statistics")["result"]["clipped_samples"] > 1000 for i in ids)


def test_one_hum_line_is_not_taken_for_its_multiples():
    rng = np.random.default_rng(2)
    n = 90 * SR
    for noise in (1e-6, 3e-4):
        x = sine(50.013, 90, a=0.5) + rng.normal(0, noise, n).astype(np.float32)
        res = an.enf(dsp.array_reader(x, SR), 0, 90, 50)
        share = {h["harmonic"]: h["share"] for h in res["harmonics"]}
        assert share[1] > 0.95 and all(share[h] < 0.1 for h in (2, 3, 4)), share
        assert res["confidence"] != "high" and abs(res["mean_hz"] - 50.013) < 1e-3


def test_cancelled_edit_leaves_nothing_behind(client, open_case, tmp_path, monkeypatch):
    from app.core import case

    (eid,) = add(client, wav16(tmp_path / "a.wav", sine(440, 3)))
    prepare(client, eid)
    root = lab.cache_root(case.current_case())
    (root / ".left-by-a-crash").mkdir()
    before = {d.name for d in root.iterdir()} - {".left-by-a-crash"}

    def boom(*_a, **_k):
        raise lab.AudioError("stopped")

    with monkeypatch.context() as m:
        m.setattr(lab, "_filter_file", boom)
        job = client.post(f"/api/audio/{eid}/prepare", json={"recipe": [{"op": "lowpass", "freq": 500}]}).json()["job"]
        from conftest import wait_job

        assert wait_job(client, job)["status"] == "failed"
    assert {d.name for d in root.iterdir()} - {".left-by-a-crash"} == before
    prepare(client, eid, [{"op": "gain", "db": -3}])
    assert not [d for d in root.iterdir() if d.name.startswith(".")]


def test_two_jobs_build_a_sound_once(client, open_case, tmp_path, monkeypatch):
    from app.core import case
    from app.models import Evidence

    (eid,) = add(client, wav16(tmp_path / "a.wav", sine(440, 3)))
    ctx = case.current_case()
    with ctx.session() as s:
        ev = s.get(Evidence, eid)
    built, real = [], lab._build

    def count(*a, **k):
        built.append(1)
        return real(*a, **k)

    monkeypatch.setattr(lab, "_build", count)

    class Job:
        def __init__(self) -> None:
            self.job = self

        cancel_event = threading.Event()

        def check_cancelled(self): ...
        def update(self, *a, **k): ...

    out: list = []
    threads = [threading.Thread(target=lambda: out.append(lab.ensure(ctx, ev, [], Job()).n)) for _ in range(6)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert out == [3 * SR] * 6 and len(built) == 1


def test_damaged_float_samples_become_silence(client, open_case, tmp_path):
    x = sine(440, 3)
    x[[100, 5000]] = np.nan, np.inf
    wavfile.write(tmp_path / "nan.wav", SR, x)
    (eid,) = add(client, tmp_path / "nan.wav")
    assert "2 damaged samples" in prepare(client, eid)["warning"]
    st = analyse(client, eid, "statistics", recipe=[{"op": "highpass", "freq": 50}])["result"]
    assert abs(st["rms_db"] + 9.03) < 0.3


def test_result_tables_are_never_empty(client, open_case, tmp_path):
    (eid,) = add(client, wav16(tmp_path / "noise.wav", np.random.default_rng(3).normal(0, 0.1, 5 * SR)))
    r = analyse(client, eid, "harmonics")
    assert not r["result"]["found"]
    x = client.post(f"/api/audio/{eid}/export/result/{r['id']}").json()
    text = client.get(x["url"]).text
    assert "# Result: No harmonic series was found." in text and "# Method: " in text and "SHA-256" in text


def test_own_enf_table_works_as_a_reference():
    rows = "\n".join(f"{i},{50 + i / 10000}" for i in range(30))
    t, f, _ = an.parse_enf_csv(f'"# Settings: t0 = 0, t1 = 9, x"\r\n# Note; a; b\ntime_s,frequency_hz\n{rows}\n')
    assert t.size == 30 and f[0] == 50
    assert table("# x\na,b\n1,2\n") == [{"a": "1", "b": "2"}]


def test_notch_near_the_limit_is_refused(client, open_case, tmp_path):
    (eid,) = add(client, wav16(tmp_path / "a.wav", sine(440, 3)))
    r = client.post(f"/api/audio/{eid}/prepare", json={"recipe": [{"op": "notch", "freq": 3980}]})
    assert r.status_code == 400 and "too close" in r.json()["detail"]


def test_surround_centre_is_heard_and_video_offset_is_shown(client, open_case, tmp_path):
    x = np.zeros((2 * SR, 6), np.float32)
    x[:, 2] = sine(440, 2)
    ffmpeg("-i", str(wav16(tmp_path / "raw.wav", x)), "-af", "channelmap=channel_layout=5.1", "-c:a", "pcm_s16le",
           str(tmp_path / "surround.wav"))
    ffmpeg("-f", "lavfi", "-i", "testsrc=s=64x64:r=10:d=4", "-itsoffset", "1.5", "-i", str(tmp_path / "raw.wav"),
           "-map", "0:v", "-map", "1:a", "-ac", "1", "-c:v", "mpeg4", "-c:a", "aac", str(tmp_path / "late.mkv"))
    sur, late = add(client, tmp_path / "surround.wav", tmp_path / "late.mkv")
    assert prepare(client, sur)["layout"] == "5.1"
    pcm = np.frombuffer(client.get(f"/api/audio/{sur}/play").content[44:], "<i2").reshape(-1, 2)
    assert np.abs(pcm).max(0).min() > 3000
    assert abs(prepare(client, late)["start_offset"] - 1.5) < 0.05


def test_arabic_is_joined_and_right_to_left():
    v = imagetext.visual("سلام")
    assert v == "\ufee1\ufefc\ufeb3"  # meem, lam-alef, seen: joined, drawn from the left
    assert imagetext.visual("tone 12") == "tone 12"
    assert imagetext.visual("صوت 2024.wav").startswith("wav.2024 ")
    assert imagetext.visual("(صوت)") == "(" + imagetext.visual("صوت") + ")"

    def ink(text: str, font) -> Image.Image:
        im = Image.new("L", (80, 40))
        ImageDraw.Draw(im).text((5, 5), text, 255, font)
        return im

    text, font = imagetext.label("صوت", 19)
    box = ink("\U000e0fff", font)  # what the font draws for a letter it does not have
    assert all(ImageChops.difference(ink(c, font), box).getbbox() for c in text)
