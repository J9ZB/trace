"""3D models from pictures (SPEC §20, §24). A small stand-in program plays the part of the 3D maker, so these tests need
no graphics card; the real maker is tried by hand."""

from __future__ import annotations

import hashlib
import io
import json
import struct
import subprocess
import sys
import threading
import time
import zipfile
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from conftest import wait_job
from PIL import Image, ImageFilter

from app.core.case import current_case
from app.core.config import app_home
from app.core.jobs import JobError, manager
from app.models import Evidence
from app.services import maker_files, model_maker, model_obj, photo_paint
from app.services.importer import ImportItem, import_items
from app.services.reverse_search import ReverseError

FAKE = '''
import os, sys, time
from pathlib import Path
from PIL import Image
image, out, how, pid, model = sys.argv[1:6]
say = lambda *a, **k: print(*a, file=sys.stderr, flush=True, **k)
say("[1/6] preprocess")
img = Image.open(image).convert("RGBA")
if how == "nothing":
    img.putalpha(0)
elif how != "whole":
    img = Image.open(Path(model).with_suffix(".png"))
img.save(out[:-4] + "_cutout.png")
say("[2/6] DINOv3 conditioning")
if how == "crash":
    say("noise")
    say("boom")
    sys.exit(3)
if how == "full":
    say("dit.alloc_graph")
    say("DitRunner: alloc failed")
    sys.exit(1)
say("[3/6] sparse-structure flow + decode")
if how == "slow":
    Path(pid).write_text(str(os.getpid()))
    time.sleep(60)
for n in range(1, 4):
    say(f"\\r      [flow] [####....]  {n}/3 1.0s", end="")
say("\\n[7/7] write")
Path(out).write_bytes(Path(model).read_bytes())
'''


def lump() -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """A round thing with a nose, an arm and a flat side, so that it looks different from everywhere."""
    n = 60
    v, u = np.meshgrid(np.linspace(0, 1, n), np.linspace(0, 1, n), indexing="ij")
    a, b = u * 2 * np.pi, v * np.pi
    way = np.stack([np.sin(b) * np.sin(a), np.cos(b), np.sin(b) * np.cos(a)], -1).reshape(-1, 3)
    size = np.full(len(way), 0.3)
    for tip, far in (((0, 0.2, 1), 0.12), ((1, 0.4, 0), 0.2), ((-0.3, 1, -0.2), 0.1)):
        size += far * np.clip(way @ (np.array(tip) / np.linalg.norm(tip)), 0, 1) ** 12
    i = (np.arange(n - 1)[:, None] * n + np.arange(n - 1)).ravel()
    tri = np.concatenate([np.stack([i, i + n, i + 1], 1), np.stack([i + 1, i + n, i + n + 1], 1)])
    return (way * size[:, None]).astype("<f4"), np.stack([u, v], -1).reshape(-1, 2).astype("<f4"), tri.astype("<u4")


def pattern(side: int, blur: float) -> np.ndarray:
    small = np.random.default_rng(4).integers(0, 255, (12, 12, 3), np.uint8)
    img = Image.fromarray(small).resize((side, side), Image.Resampling.NEAREST)
    return np.asarray(img.filter(ImageFilter.GaussianBlur(blur)))


def as_glb(colour: np.ndarray) -> bytes:
    """The way the 3D maker writes it: two WebP pictures and a shiny surface."""
    pos, uv, tri = lump()
    pics = []
    for c in (colour, np.zeros((8, 8, 3), np.uint8)):
        buf = io.BytesIO()
        Image.fromarray(c).save(buf, "WEBP", quality=95)
        pics.append(buf.getvalue())
    views, body = [], b""
    for part in (pos.tobytes(), uv.tobytes(), tri.tobytes(), *pics):
        views.append({"buffer": 0, "byteOffset": len(body), "byteLength": len(part)})
        body += part + b"\0" * (-len(part) % 4)
    webp = [{"extensions": {"EXT_texture_webp": {"source": i}}} for i in (0, 1)]
    doc = {"asset": {"version": "2.0"}, "scenes": [{"nodes": [0]}], "scene": 0, "nodes": [{"mesh": 0}],
           "extensionsUsed": ["EXT_texture_webp"], "extensionsRequired": ["EXT_texture_webp"], "textures": webp,
           "images": [{"bufferView": 3, "mimeType": "image/webp"}, {"bufferView": 4, "mimeType": "image/webp"}],
           "materials": [{"pbrMetallicRoughness": {"baseColorTexture": {"index": 0}, "metallicFactor": 1,
                                                   "metallicRoughnessTexture": {"index": 1}}}],
           "meshes": [{"primitives": [{"attributes": {"POSITION": 0, "TEXCOORD_0": 1}, "indices": 2, "material": 0}]}],
           "accessors": [{"bufferView": 0, "componentType": 5126, "count": len(pos), "type": "VEC3"},
                         {"bufferView": 1, "componentType": 5126, "count": len(uv), "type": "VEC2"},
                         {"bufferView": 2, "componentType": 5125, "count": tri.size, "type": "SCALAR"}],
           "bufferViews": views, "buffers": [{"byteLength": len(body)}]}
    return photo_paint.pack(doc, struct.pack("<I4s", len(body), b"BIN\0") + body)


def photo_of(colour: np.ndarray, yaw: float, side: int = 420) -> Image.Image:
    pos, uv, tri = lump()
    pose = photo_paint.Pose(yaw, 0.1, 0, 0.35, (side * 0.9, side / 2, side / 2))
    xy, z = pose.on_photo(pos)
    which, bary = photo_paint.draw(xy, z, tri, side, side)
    seen = which >= 0
    at = (uv[tri[which[seen]]] * bary[seen][..., None]).sum(1) * colour.shape[0] - 0.5
    img = np.zeros((side, side, 4), np.uint8)
    img[seen, :3], img[seen, 3] = photo_paint.sample(colour, at[:, 0], at[:, 1]), 255
    return Image.fromarray(img)


@pytest.fixture(scope="module")
def ball(tmp_path_factory: pytest.TempPathFactory) -> Path:
    """The model with soft colours, and next to it the sharp photo of the same thing."""
    p = tmp_path_factory.mktemp("ball") / "ball.glb"
    p.write_bytes(as_glb(pattern(512, 9)))
    photo_of(pattern(1024, 0), 0.6).save(p.with_suffix(".png"))
    return p


@pytest.fixture
def maker(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, ball: Path) -> dict[str, Any]:
    script = tmp_path / "fake.py"
    script.write_text(FAKE, encoding="utf-8")
    how: dict[str, Any] = {"how": "paint", "pid": tmp_path / "pid", "asked": [], "sizes": []}

    def command(image: Path, out: Path, quality: str, colours: bool, seed: int) -> list[str]:
        how["asked"].append((quality, colours))
        how["sizes"].append(Image.open(image).size)
        return [sys.executable, str(script), str(image), str(out), how["how"], str(how["pid"]), str(ball)]

    real = model_maker.status
    monkeypatch.setattr(model_maker, "command", command)
    monkeypatch.setattr(model_maker, "status", lambda: {**real(), "ready": True, "problem": ""})
    return how


def add(client: Any, tmp_path: Path, size: tuple[int, int] = (80, 40), exif: bytes = b"") -> int:
    p = tmp_path / f"cup-{size[0]}-{len(exif)}.jpg"
    Image.new("RGB", size, (200, 30, 40)).save(p, exif=exif)
    job = wait_job(client, client.post("/api/evidence/import-paths", json={"paths": [str(p)]}).json())
    return int(job["result"]["imported"][0]["id"])


def glb_json(data: bytes) -> dict[str, Any]:
    n = struct.unpack_from("<I", data, 12)[0]
    assert struct.unpack_from("<I", data, 8)[0] == len(data) and data[24 + n:28 + n] == b"BIN\0"
    return json.loads(data[20:20 + n])  # type: ignore[no-any-return]


def make(client: Any, eid: int, **more: Any) -> dict[str, Any]:
    r = client.post("/api/models3d/make", json={"evidence_id": eid, **more})
    assert r.status_code == 200, r.text
    return wait_job(client, r.json())


def test_a_model_is_stored_with_its_source_and_label(client: Any, open_case: dict, maker: dict, tmp_path: Path) -> None:
    eid = add(client, tmp_path)
    before = client.get(f"/api/evidence/{eid}/file").content
    job = make(client, eid, crop=[0.0, 0.0, 0.5, 1.0], quality="quick", triangles=10_000)
    assert job["status"] == "done", job
    mid = job["result"]["id"]
    assert maker["asked"] == [("quick", True)]
    info = client.get(f"/api/models3d/{mid}/info").json()
    assert info["made"]["from_id"] == eid and info["source_exists"] and "guessed" in info["made"]["note"]
    doc = glb_json(client.get(f"/api/evidence/{mid}/file").content)
    assert doc["asset"]["extras"]["from_sha256"] == info["made"]["from_sha256"]
    assert "guessed" in doc["asset"]["extras"]["note"]  # the label travels with the file
    assert info["made"]["quality"] == "quick" and info["made"]["triangles"] == 59 * 59 * 2 and info["made"]["seed"] >= 0
    look = doc["materials"][0]["pbrMetallicRoughness"]
    assert look["metallicFactor"] == 0 and "metallicRoughnessTexture" not in look
    assert "extensionsRequired" not in doc and [i["mimeType"] for i in doc["images"]] == ["image/jpeg"]
    assert maker["sizes"] == [(40, 40)]  # only the marked half went in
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
    assert make(client, add(client, tmp_path, exif=exif.tobytes()))["status"] == "done"
    assert maker["sizes"] == [(40, 80)]


def test_the_photo_is_put_back_on_the_side_it_shows(client: Any, open_case: dict, maker: dict, tmp_path: Path,
                                                    ball: Path) -> None:
    r = make(client, add(client, tmp_path))["result"]
    assert r["photo_match"] > 0.9
    data = client.get(f"/api/evidence/{r['id']}/file").content
    turn = glb_json(data)["nodes"][0]["rotation"]
    assert abs(-2 * np.arcsin(turn[1]) - 0.6) < 0.12  # it opens the way it stands in the photo
    sharp = np.asarray(photo_of(pattern(1024, 0), 0.6)).astype(int)
    inner = sharp[..., 3] > 0
    inner[:, :110] = inner[:, 310:] = inner[:110] = inner[310:] = False

    def off(glb: bytes) -> float:
        got = np.asarray(photo_of(photo_paint.Glb(glb).colour, 0.6)).astype(int)
        return float(np.abs(got - sharp)[inner][:, :3].mean())

    assert off(data) < off(ball.read_bytes()) * 0.6


def test_a_photo_of_something_else_is_not_put_on(ball: Path) -> None:
    glb = photo_paint.Glb(ball.read_bytes())
    mask = np.zeros((300, 300), bool)
    mask[140:160, 10:290] = mask[10:290, 140:160] = True
    colour, pose = photo_paint.paint(glb, np.full((300, 300, 3), 200, np.uint8), mask, 512)
    assert pose.overlap < photo_paint.GOOD and np.array_equal(colour, glb.colour)


def test_without_colours_nothing_is_painted(client: Any, open_case: dict, maker: dict, tmp_path: Path) -> None:
    r = make(client, add(client, tmp_path), colours=False)["result"]
    assert r["colours"] is False and r["photo_match"] == 0 and maker["asked"] == [("detailed", False)]


@pytest.mark.parametrize(("how", "words"), [
    ("nothing", "No clear object was found"), ("crash", "boom"), ("full", "ran out of memory")])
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


def test_the_3d_program_ends_when_trace_goes_away() -> None:
    """Also when Trace is ended from the task manager and has no chance to stop it."""
    code = ("import os, subprocess, sys\nfrom app.core import leash\n"
            "p = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])\n"
            "print(leash.hold(p), p.pid, flush=True)\nos._exit(1)")
    done = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=30,
                          cwd=Path(__file__).resolve().parents[1])
    held, pid = done.stdout.split()
    assert held == "True", done.stderr
    end = time.monotonic() + 10
    while (alive := _runs(int(pid))) and time.monotonic() < end:
        time.sleep(0.1)
    assert not alive


def _runs(pid: int) -> bool:
    out = subprocess.run(["tasklist", "/fi", f"PID eq {pid}", "/nh"], capture_output=True, text=True).stdout
    return str(pid) in out


def test_a_model_as_obj(client: Any, open_case: dict, maker: dict, tmp_path: Path) -> None:
    eid = make(client, add(client, tmp_path))["result"]["id"]
    r = client.post(f"/api/models3d/{eid}/obj")
    assert r.status_code == 200, r.text
    got = r.json()
    data = client.get(f"/api/models3d/exports/{got['name']}").content
    assert hashlib.sha256(data).hexdigest() == got["sha256"] and got["triangles"] == 59 * 59 * 2
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        rows = z.read("model.obj").decode().splitlines()
        assert "map_Kd colours.jpg" in z.read("model.mtl").decode()
        assert Image.open(io.BytesIO(z.read("colours.jpg"))).format == "JPEG"
    assert "guess" in rows[0].lower()
    pos, uv, tri = lump()
    v = np.array([r.split()[1:] for r in rows if r.startswith("v ")], float)
    vt = np.array([r.split()[1:] for r in rows if r.startswith("vt ")], float)
    f = [r.split()[1:] for r in rows if r.startswith("f ")]
    assert np.allclose(np.linalg.norm(v, axis=1), np.linalg.norm(pos, axis=1), atol=1e-4)  # turned, not bent
    assert np.allclose(vt[:, 1], 1 - uv[:, 1], atol=1e-5)
    assert f[0] == [f"{i + 1}/{i + 1}" for i in tri[0]]
    trail = client.get(f"/api/evidence/{eid}/detail").json()["audit"]
    assert any(a["action"] == "model3d.export" and a["details"]["sha256"] == got["sha256"] for a in trail)


def test_a_model_without_colours_as_obj(client: Any, open_case: dict, maker: dict, tmp_path: Path) -> None:
    photo = add(client, tmp_path)
    assert client.post(f"/api/models3d/{photo}/obj").status_code == 400
    assert client.get("/api/models3d/exports/other.zip").status_code == 404
    pos, _, tri = lump()
    body = pos.tobytes() + tri.tobytes()
    doc = {"asset": {"version": "2.0"}, "nodes": [{"mesh": 0, "rotation": [0, 1, 0, 0], "translation": [1, 0, 0]}],
           "meshes": [{"primitives": [{"attributes": {"POSITION": 0}, "indices": 1}]}],
           "accessors": [{"bufferView": 0, "componentType": 5126, "count": len(pos), "type": "VEC3"},
                         {"bufferView": 1, "componentType": 5125, "count": tri.size, "type": "SCALAR"}],
           "bufferViews": [{"buffer": 0, "byteLength": pos.nbytes},
                           {"buffer": 0, "byteOffset": pos.nbytes, "byteLength": tri.nbytes}],
           "buffers": [{"byteLength": len(body)}]}
    out = tmp_path / "o.zip"
    model_obj.write(photo_paint.pack(doc, struct.pack("<I4s", len(body), b"BIN\0") + body), "note", out)
    with zipfile.ZipFile(out) as z:
        assert sorted(z.namelist()) == ["model.mtl", "model.obj"]
        rows = z.read("model.obj").decode().splitlines()
    first = np.array(next(r for r in rows if r.startswith("v ")).split()[1:], float)
    assert np.allclose(first, pos[0] * (-1, 1, -1) + (1, 0, 0), atol=1e-5)
    assert next(r for r in rows if r.startswith("f ")) == "f " + " ".join(str(i + 1) for i in tri[0])
    with pytest.raises(model_obj.ObjError):
        model_obj.write(b"glTF" + b"\0" * 30, "note", out)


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
    assert r.status_code == 400 and "not set up" in r.json()["detail"]
    assert client.get("/api/models3d/status").json()["download"] > 6e9


def test_a_busy_graphics_card_is_said_before_the_start() -> None:
    assert "5.2 of the 8 GB" in model_maker._busy((8192, 5343), 5600)
    assert model_maker._busy((8192, 900), 5600) == ""
    assert "has 4 GB" in model_maker._busy((4096, 100), 5600)
    assert model_maker._busy(None, 5600) == ""  # no NVIDIA card or driver: nothing to say here


@pytest.mark.skipif(not (model_maker.home() / "pack/gltfpack.exe").is_file(), reason="the 3D maker is not set up")
def test_fewer_triangles(ball: Path, tmp_path: Path) -> None:
    data = ball.read_bytes()
    assert model_maker.count(data) == 59 * 59 * 2 and model_maker.fewer(tmp_path, data, 10_000) is data
    few = model_maker.fewer(tmp_path, data, 2000)
    assert 1500 < model_maker.count(few) < 2300
    assert len(glb_json(few)["images"]) == 2 and photo_paint.Glb(few).colour.shape == (512, 512, 3)


def test_the_time_is_learned_from_this_pc(client: Any, open_case: dict, maker: dict, tmp_path: Path) -> None:
    first, mine = model_maker.expected("detailed", True)
    assert first == model_maker.QUALITY["detailed"].seconds and not mine
    make(client, add(client, tmp_path))
    now, mine = model_maker.expected("detailed", True)
    assert mine and now < 60
    assert model_maker.expected("quick", True)[1] is False
    (app_home() / "model-times.json").write_text("[broken")
    assert model_maker.expected("detailed", True) == (first, False)


def test_what_the_program_prints_becomes_progress() -> None:
    w = model_maker.Watch()
    lines = ["[1/6] preprocess x.png", "[2/6] DINOv3 conditioning", "[3/6] sparse-structure flow + decode",
             "[flow] 12 steps", "[flow] [###...]  6/12    9.1s  ~9s left", "[flow] 12 steps, 12 forwards, 18.0s",
             "active voxels @res32 = 2808", "[4/7] shape SLAT flow", "[flow] [###...]  6/12    9.1s", "[flow] 12 steps",
             "[flow] [####..]  9/12 30.0s", "[5/7] FlexiDualGrid", "[6/7] texture SLAT flow",
             "[flow] [####..] 12/12 30.0s", "[7/7] write x.glb", "remesh_dc: 5 active voxels", "uv_bake: 1 components"]
    seen = []
    for line in lines:
        w.hear(line)
        seen.append(w.at)
    assert seen == sorted(seen) and seen[0] > 0 and 0.6 <= seen[-1] <= model_maker.PAINT_FROM
    assert w.say == "Finishing the surface"


def test_the_download_goes_on_and_is_checked(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    whole = bytes(range(256)) * 9000
    asked: list[str] = []

    class Site(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            asked.append(self.headers["Range"])
            start = int(self.headers["Range"][6:-1])
            self.send_response(206)
            body = whole[start:] if self.path != "/bad" else b"x" * (len(whole) - start)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            # the first answer breaks off in the middle
            self.wfile.write(body[:1_500_000] if len(asked) == 1 else body)

        def log_message(self, *_a: Any) -> None:
            pass

    server = HTTPServer(("127.0.0.1", 0), Site)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setattr(maker_files.time, "sleep", lambda _s: None)
    base = f"http://127.0.0.1:{server.server_port}"
    f = maker_files.File("w/a.gguf", f"{base}/a", len(whole), hashlib.sha256(whole).hexdigest())
    try:
        maker_files.fetch(f, tmp_path / f.name, lambda _n: None, lambda: False)
        assert (tmp_path / f.name).read_bytes() == whole and len(asked) == 2 and asked[1] == "bytes=1500000-"
        maker_files.fetch(f, tmp_path / f.name, lambda _n: None, lambda: False)
        assert len(asked) == 2, "a complete file is not loaded again"
        with pytest.raises(maker_files.Stopped):
            maker_files.fetch(f, tmp_path / "w/b.gguf", lambda _n: None, lambda: True)
        bad = maker_files.File("w/c.gguf", f"{base}/bad", len(whole), f.sha256)
        with pytest.raises(JobError):
            maker_files.fetch(bad, tmp_path / bad.name, lambda _n: None, lambda: False)
        assert not (tmp_path / bad.name).exists()
    finally:
        server.shutdown()
        server.server_close()


def test_set_up_from_the_window(client: Any, monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    """The program is unpacked without the parts that are not needed, and asking twice starts one download."""
    monkeypatch.setenv("TRACE_MODELS", str(tmp_path / "models"))
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for n in ("x/trellis-cli.exe", "x/ggml.dll", "x/trellis-server.exe", "../../evil.txt"):
            z.writestr(n, "hi")
    files = {"cuda.zip": buf.getvalue(), "w/a.gguf": b"abc"}
    go = threading.Event()

    def fetch(f: Any, dest: Path, moved: Any, stop: Any) -> None:
        go.wait(10)
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(files[f.name])
        moved(f.size)

    todo = [maker_files.File(n, "http://127.0.0.1:9/", len(b), "") for n, b in files.items()]
    monkeypatch.setattr(maker_files, "wanted", lambda: todo)
    monkeypatch.setattr(maker_files, "fetch", fetch)
    first, second = (client.post("/api/models3d/setup").json() for _ in range(2))
    assert first["id"] == second["id"] == client.get("/api/models3d/status").json()["setup_job"]
    go.set()
    assert wait_job(client, first)["status"] == "done"
    home = tmp_path / "models/trellis"
    assert sorted(p.name for p in (home / "bin").iterdir()) == ["ggml.dll", "trellis-cli.exe"]
    assert (home / "w/a.gguf").read_bytes() == b"abc" and not (home / "cuda.zip").exists()
