"""Phase 11 "Where is it?": clues in texts, things near each other, the sky of a day, wide pictures, file marks."""

from __future__ import annotations

import io
import json
import threading
import zipfile
from collections.abc import Iterator
from datetime import date
from pathlib import Path
from typing import Any

import cv2
import numpy as np
import pytest
from conftest import wait_job
from fastapi.testclient import TestClient
from make_fixtures import _jpeg, _scene, make_phase11, terrain_server, turning_camera
from PIL import Image
from PIL.PngImagePlugin import PngInfo

from app.core.jobs import JobError
from app.services import clues, nearby, origin, sky, stitch


@pytest.fixture
def town(monkeypatch: pytest.MonkeyPatch) -> Iterator[Any]:
    server = terrain_server()
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_address[1]}"
    for name, path in (("OVERPASS", "overpass"), ("WEATHER", "weather"), ("SKY", "sky")):
        monkeypatch.setenv(f"TRACE_{name}_URL", f"{base}/{path}")
    nearby._answers.clear()
    sky._kept.clear()
    yield server
    server.shutdown()
    server.server_close()


@pytest.fixture(scope="module")
def files(tmp_path_factory: pytest.TempPathFactory) -> Path:
    return make_phase11(tmp_path_factory.mktemp("fixtures"))


def bring(client: TestClient, *paths: Path) -> list[int]:
    got = []
    r = client.post("/api/evidence/import-paths", json={"paths": [str(p) for p in paths]})
    assert r.status_code == 200, r.text
    done = wait_job(client, r.json())
    assert done["status"] == "done", done
    items = client.get("/api/evidence?limit=200").json()["items"]
    for p in paths:
        got.append(next(i["id"] for i in items if i["original_name"] == p.name))
    return got


# --- clues -----------------------------------------------------------------------------------------------------------

@pytest.mark.parametrize(("text", "codes"), [
    ("Call us: +974 4412 3456", ["QA"]), ("Tel. 0044 20 7946 0958", ["GB"]), ("+1 604 555 0123", ["CA"]),
    ("٠٠٩٧٤ ٤٤١٢ ٣٤٥٦", ["QA"]),
])
def test_phone_numbers_give_their_country(text: str, codes: list[str]) -> None:
    found = clues._phones(text)
    assert len(found) == 1
    assert found[0][2] == codes or set(codes) <= set(found[0][2])


@pytest.mark.parametrize("text", [
    "Taken on 12.05.2024 at 14:33", "2024-05-12 08:30:00", "25.2854, 51.5310", "Room 1204, floor 3",
    "SR 71 and QR 12", "version 3.14.159", "file IMG_20240512_143300.jpg", "it.is a typo.So what", "main.py run.sh",
    "ALL TOP items, TRY our CUP",
])
def test_dates_numbers_and_file_names_are_not_clues(text: str) -> None:
    assert clues._phones(text) == []
    assert clues._webs(text) == []
    assert clues._prices(text) == []


def test_web_endings_and_prices() -> None:
    assert [w[2] for w in clues._webs("Visit www.shop.qa/en or mail info@firma.de")] == [["QA"], ["DE"]]
    for link in ("https://t.co/aB3x", "https://youtu.be/xyz", "https://redd.it/1a", "https://lnkd.in/x",
                 "https://bit.ly/3x", "www.example.com", "follow @anna.de and @marco.it", "www.start.co"):
        assert clues._webs(link) == [], link
    assert [w[2] for w in clues._webs("www.tienda.com.co and juan@tienda.com.co")][0] == ["CO"]
    for text in ("RON 95", "COP28", "AMD 7 5800X", "SAR 2 team", "CAD 2024"):
        assert clues._prices(text) == [], text
    assert [p[2] for p in clues._prices("SAR 25.00 or RON 1.250,00")] == [["SAR"], ["RON"]]
    assert [p[2] for p in clues._prices("цена 12 лв")] == [["BGN"]]
    assert [p[2] for p in clues._prices("Menu: 25.00 QR")] == [["QAR"]]
    assert [p[2] for p in clues._prices("only € 9,99")] == [["EUR"]]


def test_phone_page_messages(client: TestClient) -> None:
    assert client.get("/api/where/phone", params={"text": "+974"}).json()["codes"] == ["QA"]
    for wrong in ("hello", "0551234567", "+999"):
        r = client.get("/api/where/phone", params={"text": wrong})
        assert r.status_code == 400
        assert len(r.json()["detail"]) > 15


def test_clues_name_the_item_they_come_from(client: TestClient, open_case: dict, files: Path) -> None:
    [ev] = bring(client, files / "turn_1.jpg")
    assert client.get("/api/where/clues").json() == []
    r = client.patch(f"/api/evidence/{ev}", json={"notes": "Sign: +974 4412 3456, www.shop.qa, 25.00 QR"})
    assert r.status_code == 200, r.text
    got = {c["kind"]: c for c in client.get("/api/where/clues").json()}
    assert got["phone"]["fits"] == ["QA"]
    assert got["web"]["fits"] == ["QA"]
    assert got["money"]["fits"] == ["QAR"]
    assert got["phone"]["from"][0]["id"] == ev


# --- near each other -------------------------------------------------------------------------------------------------

BOX = [25.28, 51.52, 25.31, 51.56]


def ask(client: TestClient, within: float) -> dict:
    r = client.post("/api/where/nearby", json={"box": BOX, "things": [
        {"key": "mosque"}, {"key": "football", "within_m": within}]})
    assert r.status_code == 200, r.text
    return r.json()


def test_things_near_each_other(client: TestClient, town: Any) -> None:
    keys = [t["key"] for t in client.get("/api/where/things").json()]
    assert {"mosque", "football"} <= set(keys)
    r = ask(client, 100)
    assert [g["name"] for g in r["groups"]] == ["First Mosque"]
    near = r["groups"][0]["near"][0]
    assert abs(near["distance_m"] - 80) <= 2  # to the edge of the pitch, not its middle
    assert near["osm"].endswith("/way/2")
    assert ask(client, 60)["found"] == 0
    q = town.questions[-1]
    assert "Trace" not in q
    assert "around" in q


def test_too_large_an_area_is_refused_before_asking(client: TestClient, town: Any) -> None:
    r = client.post("/api/where/nearby", json={"box": [0, 0, 20, 20], "things": [{"key": "mosque"}]})
    assert r.status_code == 400
    assert "Zoom in" in r.json()["detail"]
    r = client.post("/api/where/nearby", json={"box": BOX, "things": [{"key": "", "name": " "}]})
    assert r.status_code == 400
    assert town.questions == []


# --- the sky ---------------------------------------------------------------------------------------------------------

def test_weather_by_the_clock_of_the_place(client: TestClient, town: Any) -> None:
    r = client.get("/api/where/weather", params={"lat": 25.28754, "lon": 51.53333, "on": "2024-05-10"}).json()
    assert r["zone"] == "Asia/Qatar"
    wet = [h["hour"] for h in r["hours"] if h["rain"]]
    assert wet == ["15:00", "16:00", "17:00"]  # 12 to 14 UTC, three hours later in Qatar
    assert len(r["hours"]) == 24
    asked = " ".join(town.asked)
    assert "51.5333" not in asked and "25.2875" not in asked  # only the rounded place is sent
    assert "latitude=25.3" in asked


def test_days_with_such_weather(client: TestClient, town: Any) -> None:
    body = {"lat": 25.3, "lon": 51.5, "first": "2024-03-01", "last": "2024-05-31"}
    r = client.post("/api/where/days", json={**body, "sky": "cloudy"}).json()
    assert [d["date"] for d in r["days"]] == ["2024-03-10", "2024-04-10", "2024-05-10"]
    assert r["asked"] == 92
    clear = client.post("/api/where/days", json={**body, "sky": "clear", "wind_from": 0}).json()
    assert len(clear["days"]) == 89
    assert client.post("/api/where/days", json=body).status_code == 400
    assert client.post("/api/where/days", json={**body, "last": "2026-01-01", "sky": "clear"}).status_code == 400
    assert client.post("/api/where/days", json={**body, "sky": "clear", "temp_min": 30, "temp_max": 10}
                       ).status_code == 400


def test_satellite_picture_has_its_edges(client: TestClient, town: Any) -> None:
    where = {"lat": 25.3, "lon": 51.5, "on": "2024-05-10", "name": "terra", "wide": 3}
    r = client.get("/api/where/satellite", params=where)
    assert r.status_code == 200
    s, w, n, e = json.loads(r.headers["X-Box"])
    assert n - s == pytest.approx(3)
    assert e - w == pytest.approx(3 / np.cos(np.radians(25.3)), abs=0.01)  # the same width in kilometres
    before = len(town.asked)
    assert client.get("/api/where/satellite", params=where).content == r.content
    assert len(town.asked) == before  # kept on this PC
    for wrong in ({"on": "1999-01-01"}, {"name": "x"}, {"lat": 89}, {"on": "2099-01-01"}):
        assert client.get("/api/where/satellite", params={**where, **wrong}).status_code == 400, wrong


# --- wide pictures ---------------------------------------------------------------------------------------------------

class Quiet:
    def update(self, *_a: Any) -> None: ...
    def check_cancelled(self) -> None: ...


def found_in(wide: np.ndarray, part: np.ndarray) -> bool:
    return stitch._parts_of(wide, [part]) == [0]


def test_a_turning_camera_becomes_one_picture() -> None:
    pictures = turning_camera([float(v) for v in np.linspace(-30, 30, 12)])
    wide, used = stitch.join(Quiet(), pictures)  # type: ignore[arg-type]
    assert len(used) == 12
    h, w = wide.shape[:2]
    assert w / h > 1.35 * 640 / 400
    assert found_in(wide, pictures[0]) and found_in(wide, pictures[-1])
    assert (wide.max(axis=2) > 0).mean() > 0.97  # no black corners


def test_pictures_that_do_not_belong_together_are_refused() -> None:
    strangers = [np.asarray(_scene(s)) for s in (60, 61, 62)]
    with pytest.raises(JobError):
        stitch.join(Quiet(), strangers)  # type: ignore[arg-type]
    still = turning_camera([0.0])[0]
    with pytest.raises(JobError, match="hardly moves"):
        stitch.join(Quiet(), [still, still.copy(), still.copy()])  # type: ignore[arg-type]


def test_wide_picture_from_photos_and_from_a_video(client: TestClient, open_case: dict, files: Path) -> None:
    a, b, c, film = bring(client, *(files / n for n in ("turn_1.jpg", "turn_2.jpg", "turn_3.jpg", "pan.mp4")))
    for body in ({"ids": [a, b, c]}, {"ids": [film], "t0": 0, "t1": 4}):
        r = client.post("/api/where/wide", json=body)
        assert r.status_code == 200, r.text
        done = wait_job(client, r.json())
        assert done["status"] == "done", done["error"]
        res = done["result"]
        assert res["width"] > 1.3 * 640 / 400 * res["height"]
        detail = client.get(f"/api/evidence/{res['id']}/detail").json()["evidence"]
        assert detail["source"] == "wide_picture"
    for ids in ([a], [film, a], [a, film]):
        assert client.post("/api/where/wide", json={"ids": ids}).status_code == 400
    assert client.post("/api/where/wide", json={"ids": [9999, a]}).status_code == 404
    short = wait_job(client, client.post("/api/where/wide", json={"ids": [film], "t0": 1, "t1": 1.05}).json())
    assert short["status"] == "failed"
    assert "longer part" in short["error"]


# --- file marks ------------------------------------------------------------------------------------------------------

def kinds(path: Path, name: str = "IMG_0001.jpg", exif: dict | None = None, differs: bool | None = None) -> list[str]:
    return [m["kind"] for m in origin.marks(path, name, exif or {}, differs)["marks"]]


def test_clean_files_have_no_marks(tmp_path: Path, files: Path) -> None:
    whole = {"a.jpg": _jpeg(_scene(1), 90), "p.jpg": b""}
    for fmt in ("PNG", "GIF", "WEBP"):
        buf = io.BytesIO()
        _scene(2).save(buf, fmt)
        whole[f"b.{fmt.lower()}"] = buf.getvalue()
    buf = io.BytesIO()
    _scene(3).save(buf, "JPEG", progressive=True)
    whole["p.jpg"] = buf.getvalue()
    camera = {"EXIF:Make": "TraceCam", "EXIF:Model": "Synth 1", "EXIF:Software": "1.0.3"}
    for name, data in whole.items():
        p = tmp_path / name
        p.write_bytes(data)
        assert kinds(p, exif=camera, differs=False) == [], name
        cut = tmp_path / f"cut-{name}"
        cut.write_bytes(data[:len(data) * 2 // 3])
        assert kinds(cut) == ["cut"], name
    assert kinds(files / "pan.mp4", "clip.mp4") == []


@pytest.mark.parametrize("fmt", ["JPEG", "PNG", "GIF", "WEBP", "MP4"])
def test_data_behind_the_end_is_found_exactly(tmp_path: Path, files: Path, fmt: str) -> None:
    if fmt == "MP4":
        plain = (files / "pan.mp4").read_bytes()
    else:
        buf = io.BytesIO()
        _scene(4).save(buf, fmt)
        plain = buf.getvalue()
    packed = io.BytesIO()
    with zipfile.ZipFile(packed, "w") as z:
        z.writestr("a.txt", "hello")
    p = tmp_path / "x"
    p.write_bytes(plain + packed.getvalue())
    tail = origin.marks(p, "x", {}, None)["tail"]
    assert tail["from"] == len(plain)
    assert tail["ext"] == ".zip"
    assert not tail["normal"]
    p.write_bytes(plain + b"Meet me at the lighthouse at nine.")
    assert origin.marks(p, "x", {}, None)["tail"]["words"].startswith("Meet me")
    p.write_bytes(plain + bytes(900))
    assert origin.marks(p, "x", {}, None)["tail"] is None  # only filling


def test_marks_of_programs(tmp_path: Path, files: Path) -> None:
    assert kinds(files / "made_by_ai.png") == ["ai"]
    p = tmp_path / "a.jpg"
    p.write_bytes(_jpeg(_scene(5), 90))
    ai = "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia"
    assert kinds(p, exif={"XMP:DigitalSourceType": ai}) == ["ai"]
    assert kinds(p, exif={"XMP:DigitalSourceType": ai.replace("trainedAlgorithmicMedia", "digitalCapture")}) == []
    assert kinds(p, exif={"EXIF:Software": "Adobe Photoshop 25.0"}) == ["editor"]
    assert kinds(p, exif={"QuickTime:Encoder": "Lavf60.3.100"}) == ["converter"]
    assert kinds(p, exif={"IPTC:SpecialInstructions": "FBMD0a000a"}) == ["app"]
    assert kinds(p, differs=True) == ["preview"]
    got = origin.marks(p, "IMG-20240512-WA0003.jpg", {}, None)["marks"]
    assert [(m["kind"], m["sure"]) for m in got] == [("name", False)]


def test_taking_out_what_is_hidden(client: TestClient, open_case: dict, files: Path, tmp_path: Path) -> None:
    ev, clean = bring(client, files / "with_zip.jpg", files / "turn_1.jpg")
    seen = client.get(f"/api/where/marks/{ev}").json()
    assert seen["tail"]["ext"] == ".zip"
    out = client.post(f"/api/where/marks/{ev}/take-out").json()
    assert out["new"]
    data = client.get(f"/api/evidence/{out['id']}/file").content
    assert zipfile.ZipFile(io.BytesIO(data)).read("note.txt") == b"Hidden behind the picture."
    again = client.post(f"/api/where/marks/{ev}/take-out").json()
    assert (again["id"], again["new"]) == (out["id"], False)
    assert client.post(f"/api/where/marks/{clean}/take-out").status_code == 400
    assert client.get(f"/api/where/marks/{clean}/preview").status_code == 404
    assert client.get("/api/where/marks/9999").status_code == 404
    assert cv2.imdecode(np.frombuffer(client.get(f"/api/evidence/{ev}/file").content, np.uint8), 1) is not None


def test_a_changed_preview_is_shown(client: TestClient, open_case: dict, tmp_path: Path) -> None:
    from make_fixtures import _exif_bytes

    other = io.BytesIO()
    _scene(99, (160, 120)).save(other, "JPEG")
    p = tmp_path / "changed.jpg"
    p.write_bytes(_jpeg(_scene(7), 90, _exif_bytes("2024:05:06 10:00:00", thumbnail=other.getvalue())))
    [ev] = bring(client, p)
    job = client.post("/api/analysis/run", json={"evidence_ids": [ev]})
    if job.status_code == 200:
        wait_job(client, job.json())
    seen = client.get(f"/api/where/marks/{ev}").json()
    assert "preview" in [m["kind"] for m in seen["marks"]]
    small = client.get(f"/api/where/marks/{ev}/preview")
    assert Image.open(io.BytesIO(small.content)).size == (160, 120)


def test_days_ahead_are_refused() -> None:
    with pytest.raises(sky.SkyError):
        sky.day(25.3, 51.5, date(2099, 1, 1))


# --- faults found in the review --------------------------------------------------------------------------------------

def test_every_currency_sign_has_a_country() -> None:
    table = json.loads((Path(__file__).parents[2] / "frontend/src/features/where/countries.json").read_text("utf-8"))
    used = {m for c in table["countries"] for m in c["money"] or ()}
    assert {c for signs in (clues.MONEY, clues.WEAK) for codes in signs.values() for c in codes} <= used


def test_letters_shared_by_languages_are_no_clue() -> None:
    for text in ("đã xã mã võ hãy", "sõber võib õppida"):
        assert "Portuguese letters" not in [w[0] for w in clues._writing(text)]
    assert "Portuguese letters" in [w[0] for w in clues._writing("Informações e atenção")]


def test_a_long_table_of_numbers_is_read_quickly() -> None:
    from time import perf_counter

    start = perf_counter()
    clues._prices("100 " * 10_000)
    assert perf_counter() - start < 3


def test_a_large_park_in_pieces(client: TestClient, town: Any) -> None:
    body = {"box": [25.32, 51.52, 25.36, 51.56], "things": [{"key": "fountain"}, {"key": "park", "within_m": 50}]}
    r = client.post("/api/where/nearby", json=body).json()
    assert [(g["name"], g["near"][0]["name"], g["near"][0]["distance_m"]) for g in r["groups"]] == \
        [("Park Fountain", "Big Park", 0)]  # the other fountain stands in the lake, 200 m from the park
    q = town.questions[-1]
    assert "out geom" in q
    assert "map_to_area" in q


def test_distances_between_lines_and_areas() -> None:
    def way(tags: dict, *points: tuple[float, float]) -> tuple[list[np.ndarray], bool]:
        el = {"type": "way", "tags": tags, "geometry": [{"lat": a, "lon": o} for a, o in points]}
        lines = nearby._lines(el)
        return lines, nearby._is_area(el, lines)

    river, r_area = way({"waterway": "river"}, (0, -0.005), (0, 0.005))
    rail, _ = way({"railway": "rail"}, (-0.005, 0), (0.005, 0))
    assert nearby.distance_m(river, rail) == 0  # they cross far from their corners
    assert not r_area
    square = ((-0.01, -0.01), (-0.01, 0.01), (0.01, 0.01), (0.01, -0.01), (-0.01, -0.01))
    house = [np.array([[0.0, 0.0]])]
    lake, area = way({"natural": "water"}, *square)
    assert area
    assert nearby.distance_m(house, lake, False, area) == 0
    coast, area = way({"natural": "coastline"}, *square)
    assert nearby.distance_m(house, coast, False, area) == pytest.approx(1113, abs=3)


def test_days_without_data_are_not_counted(monkeypatch: pytest.MonkeyPatch) -> None:
    from datetime import UTC, datetime, timedelta

    def hours(lat: float, lon: float, a: date, b: date) -> dict:
        t0 = datetime(2024, 3, 1, tzinfo=UTC)
        return {t0 + timedelta(hours=h): {"temp": 20.0, "rain": 0.0, "wind": 2.0, "wind_from": 0.0, "humidity": 50.0,
                                         "cloud": 90.0 if h < 48 else None} for h in range(240)}

    monkeypatch.setattr(sky, "_hours", hours)
    r = sky.days(0, 0, date(2024, 3, 1), date(2024, 3, 10), 9, 17, "cloudy")
    assert (len(r["days"]), r["looked_at"], r["asked"]) == (2, 2, 10)


def test_missing_rain_is_not_called_dry() -> None:
    hour = {"temp": 20.0, "cloud": None, "wind": None, "wind_from": None, "hour": "10:00"}
    assert sky._summary([{**hour, "rain": 0.0}] * 24)[1] == "No rain"
    assert sky._summary([{**hour, "rain": 0.0}] * 16 + [{**hour, "rain": None}] * 8)[1].startswith("No rain in the 16")
    assert "No data" in sky._summary([{**hour, "rain": None}] * 24)[1]


def test_a_dark_sky_stays_in_the_wide_picture() -> None:
    img = np.zeros((600, 1600, 3), np.uint8)
    img[20:580, 20:1580] = 90
    img[20:300, 20:1580] = 4  # what black is lifted to
    img[100:110, 200:210] = 0
    assert stitch._crop(img, stitch._covered(img)).shape[0] > 540


def test_ordinary_words_are_not_programs(tmp_path: Path) -> None:
    p = tmp_path / "a.jpg"
    p.write_bytes(_jpeg(_scene(5), 90))
    for key, text in {"IPTC:Credit": "Sora Tanaka", "XMP:Description": "Imagen de la plaza",
                      "EXIF:ImageDescription": "Vista dalle montagne", "EXIF:UserComment": "Oil on canvas",
                      "File:Comment": "A reminiscent street"}.items():
        assert kinds(p, exif={key: text}) == [], text
    assert kinds(p, exif={"File:Comment": "Created with GIMP"}) == ["editor"]
    assert kinds(p, exif={"XMP:CreatorTool": "Canva"}) == ["editor"]
    [m] = origin.marks(p, "a.jpg", {"XMP:Description": "I asked ChatGPT about this bridge"}, None)["marks"]
    assert (m["kind"], m["sure"]) == ("ai", False)
    [m] = origin.marks(p, "a.jpg", {"IPTC:Credit": "Made with Google AI"}, None)["marks"]
    assert (m["kind"], m["sure"]) == ("ai", True)


def _box(name: bytes, body: bytes) -> bytes:
    return (len(body) + 8).to_bytes(4, "big") + name + body


def _named(title: str, *inside: bytes) -> bytes:
    return _box(b"jumb", _box(b"jumd", bytes(16) + b"\x03" + title.encode() + b"\0") + b"".join(inside))


def _store(*manifests: tuple[str, dict]) -> bytes:
    return _named("c2pa", *(_named(title, _named("c2pa.assertions", *(
        _named(label, _box(b"json", json.dumps(v).encode())) for label, v in rows.items())))
        for title, rows in manifests))


def _made(kind: str) -> dict:
    return {"actions": [{"action": "c2pa.created",
                         "digitalSourceType": f"http://cv.iptc.org/newscodes/digitalsourcetype/{kind}"}]}


def _png_with(tmp_path: Path, store: bytes) -> Path:
    import zlib

    buf = io.BytesIO()
    _scene(6).save(buf, "PNG")
    plain, p = buf.getvalue(), tmp_path / "c.png"
    chunk = len(store).to_bytes(4, "big") + b"caBX" + store + zlib.crc32(b"caBX" + store).to_bytes(4, "big")
    p.write_bytes(plain[:33] + chunk + plain[33:])
    return p


def test_credentials_tell_the_picture_from_what_was_placed_in_it(tmp_path: Path) -> None:
    def title(*manifests: tuple[str, dict]) -> str:
        return origin.marks(_png_with(tmp_path, _store(*manifests)), "c.png", {}, None)["marks"][0]["title"]

    ai, photo = ("urn:a", {"c2pa.actions": _made("trainedAlgorithmicMedia")}), _made("digitalCapture")
    link = {"c2pa_manifest": {"url": "self#jumbf=/c2pa/urn:a"}}
    assert title(ai) == "Content Credentials say it was made by AI"
    placed = ("urn:b", {"c2pa.actions": photo, "c2pa.ingredient": {"relationship": "componentOf", **link}})
    assert title(ai, placed) == "Content Credentials say something made by AI was used in it"
    edited = ("urn:b", {"c2pa.ingredient": {"relationship": "parentOf", **link}})
    assert title(ai, edited) == "Content Credentials say it was made by AI"  # an AI picture that was edited later
    assert title(("urn:a", {"c2pa.actions": photo})) == "Has Content Credentials"


def test_hostile_files_do_not_break_the_marks(tmp_path: Path) -> None:
    import tracemalloc

    for store in (_store(("urn:a", {"c2pa.actions": {"actions": 5}})),
                  _named("c2pa", _named("urn:a", _box(b"json", b"[" * 100_000)))):
        seen = origin.marks(_png_with(tmp_path, store), "c.png", {}, None)["marks"]
        assert [m["kind"] for m in seen] == ["credentials"]
    said = PngInfo()
    for i in range(60):
        said.add_text(f"t{i}", "a" * 3_000_000, zip=True)
    p = tmp_path / "bomb.png"
    _scene(8, (200, 150)).save(p, pnginfo=said)
    tracemalloc.start()
    origin.marks(p, "bomb.png", {}, None)
    assert tracemalloc.get_traced_memory()[1] < 60_000_000
    tracemalloc.stop()


def test_a_video_is_joined_from_every_second_frame_when_those_fit(monkeypatch: pytest.MonkeyPatch) -> None:
    pictures = [np.zeros((2, 2, 3), np.uint8)] * 13
    sizes: list[int] = []

    def fits(_job: object, some: list[np.ndarray]) -> tuple[np.ndarray, list[int]]:
        sizes.append(len(some))
        return some[0], list(range(len(some)))

    monkeypatch.setattr(stitch, "join", fits)
    _, offered, used = stitch.join_frames(Quiet(), pictures)  # type: ignore[arg-type]
    assert sizes == [7] and offered == used == [0, 2, 4, 6, 8, 10, 12]

    def only_all(_job: object, some: list[np.ndarray]) -> tuple[np.ndarray, list[int]]:
        if len(some) < 13:
            raise stitch.JobError("too far apart")
        return some[0], [0, 1, 2]

    monkeypatch.setattr(stitch, "join", only_all)
    _, offered, used = stitch.join_frames(Quiet(), pictures)  # type: ignore[arg-type]
    assert offered == list(range(13)) and used == [0, 1, 2]
