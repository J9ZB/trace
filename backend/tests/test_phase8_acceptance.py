"""Phase 8 acceptance (SPEC §15): flat land, a cone at a known place, tile cache, the right one of three places."""

from __future__ import annotations

import csv
import hashlib
import io
import json
import math
import os
import threading
import time
from pathlib import Path

import numpy as np
import pytest
from conftest import wait_job
from make_fixtures import TERRAIN, make_phase8, terrain_server, terrain_tile
from PIL import Image

from app.services import horizon as hz
from app.services import terrain as tr


@pytest.fixture(scope="session")
def server():
    s = terrain_server()
    threading.Thread(target=s.serve_forever, daemon=True).start()
    yield s
    s.shutdown()


@pytest.fixture(autouse=True)
def world(server, monkeypatch):
    monkeypatch.setenv("TRACE_TERRAIN_URL", f"http://127.0.0.1:{server.server_port}/{{z}}/{{x}}/{{y}}.png")
    tr._mem.clear()
    server.asked.clear()


@pytest.fixture(scope="session")
def photo(tmp_path_factory):
    out = tmp_path_factory.mktemp("phase8")
    return out / "skyline.jpg", make_phase8(out)


def add_photo(client, path: Path) -> int:
    job = client.post("/api/evidence/import-paths", json={"paths": [str(path)]}).json()
    done = wait_job(client, job)
    wait_job(client, {"id": done["result"]["analysis_job"]})
    return next(p["id"] for p in client.get("/api/terrain/photos").json() if p["name"] == path.name)


def add_places(client) -> dict[str, int]:
    out = {}
    for name, (lat, lon) in TERRAIN["hills"].items():
        r = client.post("/api/terrain/viewpoints", json={"lat": lat, "lon": lon, "name": f"Place {name}"})
        assert r.status_code == 200, r.text
        out[name] = r.json()["id"]
    return out


def actions(client) -> list[str]:
    from app.core.case import current_case
    from app.models import AuditLog

    with current_case().session() as s:
        return [r.action for r in s.query(AuditLog).all()]


# ---------------------------------------------------------------- acceptance

def test_flat_land_has_a_flat_horizon():
    lat, lon, height = TERRAIN["flat"]
    r = tr.compute_horizon(lat, lon, 1.6, 25_000)
    a = np.array(r["angle_deg"])
    assert a.size == 1440 and np.abs(a).max() < 0.1
    assert r["ground_m"] == height and r["stats"]["terrain"] == "flat"


def test_cone_mountain_at_the_right_place():
    c = TERRAIN["cone"]
    r = tr.compute_horizon(c["lat"], c["lon"], 1.6, 25_000)
    d = c["distance"]
    want = math.degrees(math.atan((c["height"] - 1.6 - d * d * 0.87 / (2 * 6_371_000)) / d))
    assert r["stats"]["max_deg"] == pytest.approx(want, abs=0.2)
    assert r["stats"]["max_azimuth"] == pytest.approx(c["azimuth"], abs=0.26)  # rays are 0.25° apart
    assert r["stats"]["max_distance_m"] == pytest.approx(d, abs=60)
    a = np.array(r["angle_deg"])
    # the centre of the mountain, measured from both flanks
    where = np.flatnonzero(a > want / 2) * 0.25
    assert where.mean() == pytest.approx(c["azimuth"], abs=0.2)
    assert np.abs(a[: 4 * 30]).max() < 0.1  # nothing to the north
    assert "toward NE (60°) at 8.0 km" in tr.describe("A", r["stats"])


def test_tiles_are_fetched_once_and_kept(server):
    lat, lon = TERRAIN["hills"]["A"]
    first = tr.compute_horizon(lat, lon)
    assert len(server.asked) == len(set(server.asked)) == first["tiles"] > 10
    server.asked.clear()
    tr._mem.clear()  # as after a restart
    again = tr.compute_horizon(lat, lon)
    assert server.asked == [] and again == first
    assert tr.cache_info()["tiles"] == first["tiles"]
    os.environ["TRACE_TERRAIN_URL"] = "http://127.0.0.1:9/{z}/{x}/{y}.png"  # another server: another cache
    with pytest.raises(tr.TerrainError, match="internet"):
        tr.tile_bytes(3, 1, 1)


@pytest.mark.skipif(bool(os.environ.get("TRACE_OFFLINE")), reason="needs the internet")
def test_real_tile_is_fetched_and_cached(monkeypatch):
    monkeypatch.delenv("TRACE_TERRAIN_URL")
    h, sha = tr.tile(12, 2133, 1456)
    f = tr.cache_dir() / "12" / "2133" / "1456.png"
    assert hashlib.sha256(f.read_bytes()).hexdigest() == sha
    assert 500 < h.min() < h.max() < 4900  # the Alps
    monkeypatch.setattr(tr, "_download", lambda _url: pytest.fail("the cached tile was not used"))
    tr._mem.clear()
    assert (tr.tile(12, 2133, 1456)[0] == h).all()


def test_compare_finds_the_right_place(client, open_case, photo):
    path, truth = photo
    eid = add_photo(client, path)
    ids = add_places(client)
    sky = client.get(f"/api/terrain/skyline/{eid}").json()
    assert sky["fov_source"] == "exif" and sky["fov_deg"] == pytest.approx(truth["fov"], abs=0.1)
    found = client.post(f"/api/terrain/skyline/{eid}/detect").json()["trace"]
    off = [abs(a - b) for a, b in zip(found, truth["line"], strict=True) if a is not None]
    assert len(off) > 380 and max(off) < 0.012

    r = client.put(f"/api/terrain/skyline/{eid}", json={
        "trace": found, "trace_source": "auto", "fov_deg": sky["fov_deg"], "fov_source": "exif"})
    assert r.status_code == 200, r.text
    job = wait_job(client, client.post(f"/api/terrain/skyline/{eid}/compare").json())
    assert job["status"] == "done", job
    sky = client.get(f"/api/terrain/skyline/{eid}").json()
    res, cam = sky["result"], TERRAIN["photo"]
    best = res["ranking"][0]
    assert best["id"] == ids["B"] and not sky["stale"]
    assert best["heading"] == pytest.approx(cam["heading"], abs=0.5)
    assert best["pitch"] == pytest.approx(cam["pitch"], abs=0.5) and best["roll"] == pytest.approx(cam["roll"], abs=0.5)
    assert best["rms"] < 0.25 and best["score"] >= 80
    assert res["ranking"][1]["rms"] > 2 * best["rms"]
    assert res["confidence"] == "high" and "not proof" in res["caveats"][0]

    files = client.post("/api/terrain/export/report", json={"ids": [], "evidence_id": eid})
    assert files.status_code == 200, files.text
    for f in files.json():
        data = client.get(f["url"]).content
        assert hashlib.sha256(data).hexdigest() == f["sha256"]
        if f["name"].endswith("pdf"):
            assert data[:5] == b"%PDF-"
        elif f["name"].endswith("md"):
            assert "| B Place B |" in data.decode() and "not proof" in data.decode()
        else:
            assert Image.open(io.BytesIO(data)).size == (1400, 933)

    # a moved place makes the comparison out of date, and a report of it is refused
    client.patch(f"/api/terrain/viewpoints/{ids['A']}", json={"name": "Other name"})
    assert not client.get(f"/api/terrain/skyline/{eid}").json()["stale"]
    client.patch(f"/api/terrain/viewpoints/{ids['A']}", json={"lat": 45.03})
    assert client.get(f"/api/terrain/skyline/{eid}").json()["stale"]
    assert client.post("/api/terrain/export/report", json={"ids": [], "evidence_id": eid}).status_code == 400
    assert {"terrain.viewpoint_add", "terrain.horizon", "terrain.skyline", "terrain.compare", "terrain.export",
            "terrain.viewpoint_edit"} <= set(actions(client))
    assert client.post("/api/log/verify").json()["ok"]


# ---------------------------------------------------------------- the rest

def test_speed_with_cached_tiles():
    lat, lon = TERRAIN["hills"]["B"]
    tr.compute_horizon(lat, lon)
    t = time.perf_counter()
    tr.compute_horizon(lat, lon)
    assert time.perf_counter() - t < 5


def test_horizon_equals_exact_rays(photo):
    r = tr.compute_horizon(*TERRAIN["hills"]["B"])
    diff = np.array(r["angle_deg"]) - np.array(photo[1]["angles"])
    assert np.sqrt((diff**2).mean()) < 0.05 and np.abs(diff).max() < 0.3


def test_viewpoint_life(client, open_case):
    post = lambda **kw: client.post("/api/terrain/viewpoints", json={"lat": 20.0, "lon": 20.0, **kw})  # noqa: E731
    a, b = post().json(), post(name=" Roof ").json()
    assert (a["label"], b["label"], b["name"]) == ("A", "B", "Roof")
    assert client.delete(f"/api/terrain/viewpoints/{b['id']}").status_code == 200
    assert post().json()["label"] == "C"  # a letter is never used twice
    for bad in ({"lat": 89}, {"lon": 181}, {"range_km": 0}, {"range_km": 500}, {"observer_m": -1},
                {"source_evidence_id": 99}):
        assert post(**bad).status_code in (400, 404), bad
    job = wait_job(client, client.post("/api/terrain/horizon", json={"ids": [a["id"]]}).json())
    assert job["status"] == "done", job
    v = client.get("/api/terrain/viewpoints").json()[0]
    assert v["description"].startswith("A: mountainous horizon 10.") and len(v["horizon"]["angle_deg"]) == 1440
    out = client.post("/api/terrain/export/csv", json={"ids": [a["id"]]}).json()
    rows = list(csv.DictReader(io.StringIO(client.get(out["url"]).text)))
    assert len(rows) == 1440 and float(rows[240]["azimuth_deg"]) == 60
    # new inputs drop the old horizon; a new name does not
    assert client.patch(f"/api/terrain/viewpoints/{a['id']}", json={"name": "x"}).json()["horizon"]
    assert client.patch(f"/api/terrain/viewpoints/{a['id']}", json={"observer_m": 30}).json()["horizon"] is None
    assert client.post("/api/terrain/horizon", json={"ids": [999]}).status_code == 404
    assert client.get("/api/terrain/exports/..%5Ccase.json").status_code == 404


def test_below_sea_level(monkeypatch):
    monkeypatch.setattr(tr, "_download", lambda _u: tr.encode_terrarium(np.full((256, 256), -430.0)))
    sea = tr.compute_horizon(31.5, 35.5, range_m=3000)
    land = tr.compute_horizon(31.5, 35.5, range_m=3000, sea_flat=False)
    assert sea["ground_m"] == 0 and "turn off" in sea["warnings"][0]
    assert land["ground_m"] == -430 and "turn on" in land["warnings"][0]


def test_across_the_date_line():
    r = tr.compute_horizon(0.0, 179.99, range_m=12_000)
    assert np.abs(r["angle_deg"]).max() < 0.1


def test_height_grid(client, open_case):
    c = TERRAIN["cone"]
    vid = client.post("/api/terrain/viewpoints", json={"lat": c["lat"], "lon": c["lon"]}).json()["id"]
    r = client.get(f"/api/terrain/viewpoints/{vid}/grid?radius_m=10000&n=129")
    meta, h = json.loads(r.headers["X-Trace-Meta"]), np.frombuffer(r.content, "<f4").reshape(129, 129)
    row, column = np.unravel_index(h.argmax(), h.shape)
    # 8 km toward 60°: 6.93 km east and 4 km north, in cells of 156 m
    assert abs(column - 64 - 6928 / 156.25) <= 1.5 and abs(64 - row - 4000 / 156.25) <= 1.5
    assert meta["max"] == pytest.approx(1500, abs=60)


def test_cache_limit_and_damage():
    for x in range(4):
        tr.tile_bytes(5, x, 3)
        os.utime(tr._tile_path(5, x, 3), (x + 1, x + 1))
    size = tr._tile_path(5, 3, 3).stat().st_size
    tr.prune_cache(size)
    assert tr.cache_info()["tiles"] == 1 and tr._tile_path(5, 3, 3).exists()  # the newest one stays
    # every kind of damage is noticed and the tile is downloaded again, also for the map
    f = tr._tile_path(5, 3, 3)
    good = f.read_bytes()
    flipped = bytearray(good)
    flipped[len(good) // 2] ^= 0xFF
    for bad in (b"broken", b"", good[:-20], bytes(flipped)):
        f.write_bytes(bad)
        tr._mem.clear()
        assert tr.tile_bytes(5, 3, 3) == good and f.read_bytes() == good
        assert tr.tile(5, 3, 3)[0].shape == (256, 256)


def test_camera_model_both_ways():
    rng = np.random.default_rng(3)
    x, y = rng.uniform(0, 1, 50), rng.uniform(0, 1, 50)
    az, el = hz.rays(x, y, 1.5, 65, 12, -4)
    px, py = hz.project(az, el, 1.5, 65, 12, -4)
    assert np.allclose(px, x) and np.allclose(py, y)
    az, _ = hz.rays(np.array([0.0, 1.0]), np.array([0.5, 0.5]), 1.5, 65, 0, 0)
    assert az[1] - az[0] == pytest.approx(65)
    assert hz.rays(np.array([0.5]), np.array([0.5]), 1.5, 65, 12, 0)[1][0] == pytest.approx(12)
    assert hz.fov_from_35mm(28, 1.5) == pytest.approx(65.5, abs=0.1)  # known value for a 28 mm lens


def test_flat_skyline_gives_no_confidence():
    y = [0.5] * hz.COLS
    pts = [{"id": 1, "label": "A", "name": "", "angle_deg": [0.0] * 1440}]
    r = hz.compare(y, 1.5, 60, pts, None, 180)
    assert r["confidence"] == "none" and r["ranking"][0]["score"] == 0


def test_heading_range_is_respected(photo):
    pts = [{"id": 1, "label": "B", "name": "", "angle_deg": photo[1]["angles"]}]
    r = hz.compare(photo[1]["line"], 1.5, photo[1]["fov"], pts, 330, 40)
    assert abs((r["ranking"][0]["heading"] - 330 + 180) % 360 - 180) <= 40.01
    r = hz.compare(photo[1]["line"], 1.5, photo[1]["fov"], pts, 140, 30)
    assert r["ranking"][0]["heading"] == pytest.approx(150, abs=0.2)


def test_skyline_refusals(client, open_case, photo):
    eid = add_photo(client, photo[0])
    put = lambda **kw: client.put(f"/api/terrain/skyline/{eid}", json={  # noqa: E731
        "trace": [0.5] * 400, "fov_deg": 60, **kw}).status_code
    assert put(trace=[0.5] * 10) == 400 and put(trace=[2.0] * 400) == 400 and put(fov_deg=170) == 400
    assert client.post(f"/api/terrain/skyline/{eid}/compare").status_code == 400  # nothing drawn
    assert put(trace=[0.5] * 10 + [None] * 390) == 200
    client.post("/api/terrain/viewpoints", json={"lat": 45, "lon": 7})
    assert "longer" in client.post(f"/api/terrain/skyline/{eid}/compare").json()["detail"]


def test_tile_endpoint(client):
    r = client.get("/api/terrain/tiles/6/33/22.png")
    assert r.status_code == 200 and r.content == terrain_tile(6, 33, 22)
    assert client.get("/api/terrain/tiles/2/0/9.png").status_code == 404


# ---------------------------------------------------------------- found in review

def test_horizon_cut_off_by_the_range_is_said(monkeypatch):
    monkeypatch.setattr(tr, "_download", lambda _u: tr.encode_terrarium(np.zeros((256, 256))))
    high = tr.compute_horizon(20.0, 20.0, observer_m=1000)  # the sea horizon is about 120 km away
    assert any("100 % of the directions" in w and "longer range" in w for w in high["warnings"])
    assert not tr.compute_horizon(20.0, 20.0)["warnings"]  # eye height 1.6 m: 5 km


@pytest.mark.parametrize(("lat", "lon", "km"), [(1.838, 119.25, 80), (1.371, -132.967, 200)])
def test_every_needed_tile_is_planned_near_the_equator(monkeypatch, lat, lon, km):
    flat = tr.encode_terrarium(np.zeros((256, 256)))
    monkeypatch.setattr(tr, "_download", lambda _u: flat)
    assert len(tr.compute_horizon(lat, lon, range_m=km * 1000)["angle_deg"]) == 1440


def test_one_place_is_never_high_confidence(photo):
    pts = [{"id": 1, "label": "B", "name": "", "angle_deg": photo[1]["angles"]}]
    for heading, tolerance in ((None, 180), (150, 2)):
        r = hz.compare(photo[1]["line"], 1.5, photo[1]["fov"], pts, heading, tolerance)
        assert r["confidence"] == "low" and any("Only one place" in w for w in r["why"])


def test_photo_stored_sideways_is_used_upright(client, open_case, photo, tmp_path):
    turned = tmp_path / "phone.jpg"
    with Image.open(photo[0]) as im:
        exif = Image.Exif()
        exif[0x0112] = 6  # "turn right to view"
        im.transpose(Image.Transpose.ROTATE_90).save(turned, quality=95, exif=exif)
        size = im.size
    eid = add_photo(client, turned)
    sky = client.get(f"/api/terrain/skyline/{eid}").json()
    assert (sky["width"], sky["height"]) == size and "orientation 6" in sky["turned"]
    shown = Image.open(io.BytesIO(client.get(f"/api/terrain/picture/{eid}").content))
    assert shown.width > shown.height
    found = client.post(f"/api/terrain/skyline/{eid}/detect").json()["trace"]
    off = [abs(a - b) for a, b in zip(found, photo[1]["line"], strict=True) if a is not None]
    assert len(off) > 380 and max(off) < 0.012


def test_all_exif_orientations(client, open_case, tmp_path):
    from PIL import ImageOps
    base = np.zeros((40, 60, 3), np.uint8)
    base[:20, :30], base[:20, 30:], base[20:, :30] = (250, 0, 0), (0, 250, 0), (0, 0, 250)
    for n in range(1, 9):
        exif = Image.Exif()
        exif[0x0112] = n
        f = tmp_path / f"o{n}.png"
        Image.fromarray(base).save(f, exif=exif)
        eid = add_photo(client, f)
        with Image.open(f) as im:
            want = np.asarray(ImageOps.exif_transpose(im).convert("RGB"))
        got = np.asarray(Image.open(io.BytesIO(client.get(f"/api/terrain/picture/{eid}").content)).convert("RGB"))
        assert got.shape == want.shape and (got == want).all(), n


def test_log_names_the_exact_skyline(client, open_case, photo):
    eid = add_photo(client, photo[0])
    for y in (0.4, 0.5):
        client.put(f"/api/terrain/skyline/{eid}", json={"trace": [y] * 400, "fov_deg": 60})
    rows = [r for r in client.get("/api/log?limit=500").json()["items"] if r["action"] == "terrain.skyline"]
    assert len({r["details"]["trace_sha256"] for r in rows}) == 2


def test_report_with_a_colon_in_the_name(client, open_case):
    vid = client.post("/api/terrain/viewpoints", json={"lat": 20, "lon": 20, "name": "Hill: north"}).json()["id"]
    assert wait_job(client, client.post("/api/terrain/horizon", json={"ids": [vid]}).json())["status"] == "done"
    files = client.post("/api/terrain/export/report", json={"ids": [vid]}).json()
    text = client.get(next(f["url"] for f in files if f["name"].endswith("md"))).text
    assert "| mountainous horizon 10." in text
