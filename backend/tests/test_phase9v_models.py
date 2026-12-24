"""3D models from pictures (SPEC §20). A small stand-in program plays the part of the 3D maker, so these tests need
no graphics card; the real maker is tried by hand (docs/LEARNING.md)."""

from __future__ import annotations

import io
import json
import struct
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any

import pytest
from conftest import wait_job
from PIL import Image

from app.core.case import current_case
from app.core.jobs import manager
from app.models import Evidence
from app.services import model_maker
from app.services.importer import ImportItem, import_items
from app.services.reverse_search import ReverseError

FAKE = '''
import json, struct, sys, time, os
from pathlib import Path
from PIL import Image
out, how = Path(sys.argv[1]), sys.argv[2]
say = lambda **k: print(json.dumps(k), flush=True)
say(progress=0.1, message="Finding the object")
print("a library talks")
img = Image.open(out / "in.png"); img.load()
if how == "stop":
    sys.exit("noise\\nREASON: No clear object was found in this picture.")
if how == "crash":
    raise ValueError("boom")
if how == "slow":
    (Path(sys.argv[3])).write_text(str(os.getpid()))
    time.sleep(60)
doc = {"asset": {"version": "2.0", "generator": "x"}, "materials": [{"pbrMetallicRoughness": {}}], "size": img.size}
j = json.dumps(doc).encode(); j += b" " * (-len(j) % 4)
body = struct.pack("<I4s", len(j), b"JSON") + j + struct.pack("<I4s", 4, b"BIN\\0") + b"abcd"
name = "shape.glb" if how == "shape" else "textured.glb"
(out / name).write_bytes(struct.pack("<4sII", b"glTF", 2, 12 + len(body)) + body)
say(result={"textured": how != "shape", "note": "no colours" if how == "shape" else "", "seconds": 1.5})
'''


@pytest.fixture
def maker(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    script = tmp_path / "fake.py"
    script.write_text(FAKE, encoding="utf-8")
    how: dict[str, Any] = {"how": "paint", "pid": tmp_path / "pid", "asked": []}

    def command(image: Path, out: Path, detail: str, colours: bool) -> list[str]:
        how["asked"].append((detail, colours))
        return [sys.executable, str(script), str(out), how["how"], str(how["pid"])]

    monkeypatch.setattr(model_maker, "command", command)
    monkeypatch.setattr(model_maker, "status", lambda: {"ready": True, "problem": ""})
    return how


def add(client: Any, tmp_path: Path, size: tuple[int, int] = (80, 40), exif: bytes = b"") -> int:
    p = tmp_path / f"cup-{size[0]}-{len(exif)}.jpg"
    Image.new("RGB", size, (200, 30, 40)).save(p, exif=exif)
    job = wait_job(client, client.post("/api/evidence/import-paths", json={"paths": [str(p)]}).json())
    return int(job["result"]["imported"][0]["id"])


def glb_json(data: bytes) -> dict[str, Any]:
    n = struct.unpack_from("<I", data, 12)[0]
    assert struct.unpack_from("<I", data, 8)[0] == len(data)
    assert data[20 + n + 4:20 + n + 8] == b"BIN\0" and data.endswith(b"abcd")
    return json.loads(data[20:20 + n])  # type: ignore[no-any-return]


def make(client: Any, eid: int, **more: Any) -> dict[str, Any]:
    r = client.post("/api/models3d/make", json={"evidence_id": eid, **more})
    assert r.status_code == 200, r.text
    return wait_job(client, r.json())


def test_a_model_is_stored_with_its_source_and_label(client: Any, open_case: dict, maker: dict, tmp_path: Path) -> None:
    eid = add(client, tmp_path)
    before = client.get(f"/api/evidence/{eid}/file").content
    job = make(client, eid, crop=[0.0, 0.0, 0.5, 1.0], detail="fine")
    assert job["status"] == "done", job
    mid = job["result"]["id"]
    assert maker["asked"] == [("fine", True)]
    info = client.get(f"/api/models3d/{mid}/info").json()
    assert info["made"]["from_id"] == eid and info["source_exists"] and "guessed" in info["made"]["note"]
    doc = glb_json(client.get(f"/api/evidence/{mid}/file").content)
    assert doc["asset"]["extras"]["from_sha256"] == info["made"]["from_sha256"]
    assert "guessed" in doc["asset"]["extras"]["note"]  # the label travels with the file
    assert doc["materials"][0]["pbrMetallicRoughness"]["metallicFactor"] == 0
    assert doc["size"] == [40, 40]  # only the marked half went in
    ev = client.get(f"/api/evidence/{mid}").json()
    assert ev["kind"] == "model3d" and ev["source"] == "made_3d"
    assert client.get(f"/api/evidence/{eid}/file").content == before
    trail = client.get(f"/api/evidence/{mid}/detail").json()["audit"]
    assert any(a["action"] == "evidence.import" and a["details"]["source"] == "made_3d" for a in trail)
    assert client.post("/api/log/verify").json()["ok"]
    assert not list((Path(open_case["path"]) / ".staging").glob("model-*"))


def test_a_phone_photo_goes_in_upright(client: Any, open_case: dict, maker: dict, tmp_path: Path) -> None:
    exif = Image.Exif()
    exif[0x0112] = 6
    mid = make(client, add(client, tmp_path, exif=exif.tobytes()))["result"]["id"]
    assert glb_json(client.get(f"/api/evidence/{mid}/file").content)["size"] == [40, 80]


def test_only_the_shape_is_kept_when_painting_fails(client: Any, open_case: dict, maker: dict, tmp_path: Path) -> None:
    maker["how"] = "shape"
    r = make(client, add(client, tmp_path))["result"]
    assert r["note"] == "no colours" and r["colours"] is False


@pytest.mark.parametrize(("how", "words"), [("stop", "No clear object was found in this picture."), ("crash", "boom")])
def test_failures_say_why_and_leave_nothing(client: Any, open_case: dict, maker: dict, tmp_path: Path, how: str,
                                            words: str) -> None:
    maker["how"] = how
    job = make(client, add(client, tmp_path))
    assert job["status"] == "failed" and words in job["error"] and "noise" not in job["error"]
    assert client.get("/api/evidence?kind=model3d").json()["total"] == 0
    assert not list((Path(open_case["path"]) / ".staging").glob("model-*"))


def test_cancel_stops_the_program_and_lets_the_next_one_in(client: Any, open_case: dict, maker: dict,
                                                           tmp_path: Path) -> None:
    eid = add(client, tmp_path)
    maker["how"] = "slow"
    first = client.post("/api/models3d/make", json={"evidence_id": eid}).json()
    end = time.monotonic() + 20
    while not maker["pid"].exists() and time.monotonic() < end:
        time.sleep(0.05)
    assert maker["pid"].exists()
    maker["how"] = "paint"
    second = client.post("/api/models3d/make", json={"evidence_id": eid}).json()
    time.sleep(0.5)
    waiting = manager.get(second["id"])
    assert waiting and waiting.status == "queued"
    others = [client.post("/api/models3d/make", json={"evidence_id": eid}).json() for _ in range(4)]
    assert add(client, tmp_path, (50, 50))  # everything else goes on while models wait
    for o in others:
        client.post(f"/api/jobs/{o['id']}/cancel")
        assert manager.get(o["id"]).status == "cancelled"  # type: ignore[union-attr]  # at once, it had not begun
    t0 = time.monotonic()
    client.post(f"/api/jobs/{first['id']}/cancel")
    assert wait_job(client, first)["status"] == "cancelled" and time.monotonic() - t0 < 5
    assert wait_job(client, second)["status"] == "done"


def test_closing_trace_stops_what_runs_and_what_waits(client: Any, open_case: dict, maker: dict,
                                                      tmp_path: Path) -> None:
    eid = add(client, tmp_path)
    maker["how"] = "slow"
    jobs = [client.post("/api/models3d/make", json={"evidence_id": eid}).json() for _ in range(2)]
    end = time.monotonic() + 20
    while not maker["pid"].exists() and time.monotonic() < end:
        time.sleep(0.05)
    t0 = time.monotonic()
    manager.stop_all()
    assert time.monotonic() - t0 < 5
    assert [manager.get(j["id"]).status for j in jobs] == ["cancelled"] * 2  # type: ignore[union-attr]


def test_a_cut_out_picture_keeps_its_transparency(client: Any, open_case: dict, tmp_path: Path) -> None:
    def sent(name: str, img: Image.Image, crop: list[float] | None = None) -> Image.Image:
        img.save(tmp_path / name)
        r = client.post("/api/evidence/import-paths", json={"paths": [str(tmp_path / name)]})
        eid = wait_job(client, r.json())["result"]["imported"][0]["id"]
        ctx = current_case()
        assert ctx
        with ctx.session() as s:
            ev = s.get(Evidence, eid)
        assert ev
        return Image.open(io.BytesIO(model_maker.picture(ctx, ev, None, crop)))

    img = Image.new("RGBA", (100, 60), (0, 0, 0, 0))
    img.paste((9, 9, 9, 255), (50, 0, 100, 60))
    got = sent("cut.png", img)
    assert got.mode == "RGBA" and got.getpixel((10, 10))[3] == 0 and got.getpixel((80, 10)) == (9, 9, 9, 255)
    assert sent("part.png", img.transpose(Image.Transpose.ROTATE_90), [0, 0, 1, 0.5]).mode == "RGB"
    with pytest.raises(ReverseError):
        sent("none.png", img.resize((90, 60)), [0, 0, 0.3, 1])
    corner = Image.new("RGBA", (100, 60), (200, 0, 0, 255))
    corner.putpixel((0, 0), (0, 0, 0, 0))
    got = sent("corner.png", corner)
    assert got.mode == "RGB" and got.getpixel((0, 0)) == (255, 255, 255)


def test_a_very_long_name_is_no_problem(client: Any, open_case: dict, maker: dict) -> None:
    img = io.BytesIO()
    Image.new("RGB", (30, 20), "red").save(img, "PNG")
    ctx = current_case()
    assert ctx
    src = ctx.staging / "x.png"
    src.write_bytes(img.getvalue())
    eid = import_items(ctx, [ImportItem(src, "n" * 250 + ".png", "")], source="upload").ids[0]
    done = make(client, eid)
    assert done["status"] == "done" and done["result"]["name"] == "n" * 200 + " 3D model.glb"


def test_the_real_worker_ends_when_trace_goes_away() -> None:
    """No model is loaded: only the part that watches Trace runs."""
    import subprocess

    code = (f"import sys, threading, time; sys.path.insert(0, {str(model_maker.WORKER.parent)!r}); import make_3d; "
            "threading.Thread(target=make_3d.end_with_trace, daemon=True).start(); print('up', flush=True); "
            "time.sleep(60)")
    p = subprocess.Popen([sys.executable, "-c", code], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    assert p.stdout and p.stdin and p.stdout.readline().strip() == b"up"
    p.stdin.close()
    assert p.wait(timeout=10) == 1
    p.stdout.close()


def test_library_picture_of_a_model(client: Any, open_case: dict, maker: dict, tmp_path: Path) -> None:
    eid = add(client, tmp_path)
    mid = make(client, eid)["result"]["id"]
    buf = io.BytesIO()
    Image.new("RGBA", (900, 600), (10, 20, 30, 255)).save(buf, "PNG")
    url = f"/api/models3d/{mid}/thumb"
    assert client.put(url, content=b"not a picture").status_code == 400
    assert client.put(f"/api/models3d/{eid}/thumb", content=buf.getvalue()).status_code == 400
    assert client.put(url, content=buf.getvalue()).status_code == 200
    img = Image.open(io.BytesIO(client.get(f"/api/evidence/{mid}/thumb").content))
    assert img.size == (480, 320)


def test_not_set_up_is_said_plainly(client: Any, open_case: dict, monkeypatch: pytest.MonkeyPatch,
                                    tmp_path: Path) -> None:
    monkeypatch.setenv("TRACE_MODELS", str(tmp_path / "none"))
    assert client.get("/api/models3d/status").json()["ready"] is False
    r = client.post("/api/models3d/make", json={"evidence_id": add(client, tmp_path)})
    assert r.status_code == 400 and "get-3d.ps1" in r.json()["detail"]


def test_the_3d_program_ends_with_trace_and_does_not_freeze_before() -> None:
    """Watching the pipe to Trace must not block it: numpy and others look at the same pipe while they load."""
    code = ("import os, threading, time\nfrom app.workers.make_3d import end_with_trace\n"
            "threading.Thread(target=end_with_trace, daemon=True).start()\ntime.sleep(0.5)\nos.fstat(0)\n"
            "print('alive', flush=True)\ntime.sleep(60)\n")
    p = subprocess.Popen([sys.executable, "-c", code], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
                         cwd=Path(__file__).resolve().parents[1])
    assert p.stdin and p.stdout
    try:
        heard: list[str] = []
        t = threading.Thread(target=lambda: heard.append(p.stdout.readline()), daemon=True)  # type: ignore[union-attr]
        t.start()
        t.join(15)
        assert heard == ["alive\n"]
        p.stdin.close()
        assert p.wait(10) == 1
    finally:
        p.kill()


def test_a_busy_graphics_card_is_said_before_the_start(monkeypatch: pytest.MonkeyPatch) -> None:
    def card(out: str) -> str:
        done = subprocess.CompletedProcess([], 0, stdout=out)
        monkeypatch.setattr(model_maker.subprocess, "run", lambda *a, **k: done)
        return model_maker.card_is_busy()

    assert "5.2 of the 8 GB" in card("8192, 5343\n")
    assert card("8192, 900\n") == ""
    assert card("") == ""  # no NVIDIA card or driver: nothing to say here


def test_the_maker_says_which_memory_ran_out() -> None:
    from app.workers.make_3d import out_of_memory

    class OutOfMemoryError(RuntimeError):  # the name that the graphics library uses
        pass

    small = OSError("The paging file is too small for this operation to complete. (os error 1455)")
    assert out_of_memory(OutOfMemoryError("CUDA out of memory")) == "The graphics card ran out of memory"
    for exc in (small, MemoryError(), RuntimeError("DefaultCPUAllocator: not enough memory: you tried to allocate")):
        assert out_of_memory(exc) == "The PC ran out of memory"
    assert out_of_memory(OSError("no such file")) == ""
