"""Phase 9: Landmark map, capture browser, reverse image search (SPEC §12, §13, §15)."""

from __future__ import annotations

import base64
import functools
import hashlib
import io
import json
import re
import threading
import time
import xml.etree.ElementTree as ET
from collections.abc import Iterator
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import make_fixtures
import pytest
from conftest import wait_job
from PIL import Image
from pyproj import Geod

from app.services import landmark, landmark_export, places

# ---------------------------------------------------------------- place search

G = "https://www.google.com/maps"
URLS = [  # address, latitude, longitude, kind of the first result
    (f"{G}/@25.2854473,51.5310398,15z", 25.2854473, 51.5310398, "centre"),
    (f"{G}/@25.2854473,51.5310398,1200m/data=!3m1!1e3", 25.2854473, 51.5310398, "centre"),
    (f"{G}/@48.8583701,2.2944813,3a,75y,210.5h,90t/data=!3m6!1e1", 48.8583701, 2.2944813, "camera"),
    (f"{G}/place/Eiffel+Tower/@48.8583701,2.2919064,17z/data=!3m1!4b1!4m6!3m5!1s0x47e6!8m2!3d48.8583701!4d2.2944813",
     48.8583701, 2.2944813, "point"),
    (f"{G}/place/25%C2%B017'07.6%22N+51%C2%B031'51.7%22E/", 25.285444, 51.531028, "point"),
    (f"{G}/place/-33.8567844,151.2152967", -33.8567844, 151.2152967, "point"),
    (f"{G}?q=25.2854,51.5310", 25.2854, 51.5310, "point"),
    (f"{G}?q=loc:25.2854,51.5310(Corniche)", 25.2854, 51.5310, "point"),
    ("https://maps.google.com/?q=-22.951916,-43.2104872&z=17", -22.951916, -43.2104872, "point"),
    ("https://maps.google.com/maps?ll=40.689247,-74.044502&z=16", 40.689247, -74.044502, "centre"),
    (f"{G}/search/?api=1&query=47.5951518%2C-122.3316393", 47.5951518, -122.3316393, "point"),
    (f"{G}/search/25.2854,+51.5310", 25.2854, 51.5310, "point"),
    (f"{G}/dir/?api=1&origin=25.1,51.1&destination=25.2854,51.5310", 25.2854, 51.5310, "point"),
    (f"{G}/dir/25.1,51.1/25.2854,51.5310/@25.2,51.3,11z", 25.2854, 51.5310, "point"),
    (f"{G}/@?api=1&map_action=pano&viewpoint=48.857832,2.295226&heading=-45", 48.857832, 2.295226, "camera"),
    ("https://maps.google.com/maps?layer=c&cbll=48.857832,2.295226", 48.857832, 2.295226, "camera"),
    (f"{G}/embed?pb=!1m18!1m12!1m3!1d2624.99!2d2.2922926!3d48.8583736!2m3!1f0", 48.8583736, 2.2922926, "centre"),
    ("https://www.google.co.uk/maps/@51.5007292,-0.1246254,17z", 51.5007292, -0.1246254, "centre"),
    ("https://consent.google.com/m?continue=https://www.google.com/maps/@51.5007292,-0.1246254,17z&gl=GB",
     51.5007292, -0.1246254, "centre"),
    ("google.com/maps/@51.5007292,-0.1246254,17z", 51.5007292, -0.1246254, "centre"),
    ("https://www.openstreetmap.org/?mlat=25.2854&mlon=51.5310#map=15/25.3/51.5", 25.2854, 51.5310, "point"),
    ("https://maps.apple.com/?ll=25.2854,51.5310&z=15", 25.2854, 51.5310, "centre"),
]


@pytest.mark.parametrize(("url", "lat", "lon", "kind"), URLS)
def test_map_addresses(url: str, lat: float, lon: float, kind: str) -> None:
    p = places.find(url)[0]
    assert (p.lat, p.lon) == (pytest.approx(lat, abs=2e-6), pytest.approx(lon, abs=2e-6))
    assert p.kind == kind and p.how


def test_marked_place_wins_over_map_middle_and_street_view_keeps_heading() -> None:
    found = places.find(URLS[3][0])
    assert [p.kind for p in found] == ["point", "centre"] and found[0].name == "Eiffel Tower"
    assert places.find(URLS[2][0])[0].heading == 210.5
    assert places.find(URLS[14][0])[0].heading == 315


@pytest.mark.parametrize(("text", "lat", "lon"), [
    ("25.2854, 51.5310", 25.2854, 51.5310),
    ("25.2854 51.5310", 25.2854, 51.5310),
    ("(−33.8568, 151.2153)", -33.8568, 151.2153),
    ("25.2854° N, 51.5310° E", 25.2854, 51.5310),
    ("N 25.2854 W 51.5310", 25.2854, -51.5310),
    ("51.5310E 25.2854N", 25.2854, 51.5310),
    ("25°17'07.4\"N 51°31'51.6\"E", 25.285389, 51.531),
    ("25° 17′ 07.4″ S, 51° 31′ 51.6″ W", -25.285389, -51.531),
    ("25 17.1233 N, 51 31.86 E", 25.285388, 51.531),
    ("٢٥.٢٨٥٤، ٥١.٥٣١٠", 25.2854, 51.5310),
    ("geo:25.2854,51.5310?z=15", 25.2854, 51.5310),
])
def test_written_coordinates(text: str, lat: float, lon: float) -> None:
    p = places.find(text)[0]
    assert (p.lat, p.lon) == (pytest.approx(lat, abs=2e-6), pytest.approx(lon, abs=2e-6))


@pytest.mark.parametrize("text", ["", "hello", "95.2, 51.5", "25.28", "25°70'00\"N 51°31'51\"E", "1, 2, 3",
                                  "https://example.com/@25.1,51.2,15z", f"{G}/place/Eiffel+Tower/"])
def test_nothing_is_guessed(text: str) -> None:
    with pytest.raises(places.PlaceError):
        places.find(text)


def test_plus_codes() -> None:
    # examples from the open-location-code specification
    p = places.find("8FVC9G8F+6X")[0]
    assert (p.lat, p.lon) == (pytest.approx(47.365562, abs=1e-5), pytest.approx(8.524937, abs=1e-5))
    q = places.find("9G8F+6X Zurich", (47.4, 8.6))[0]
    assert (q.lat, q.lon) == (pytest.approx(p.lat), pytest.approx(p.lon)) and q.name == "Zurich"
    with pytest.raises(places.PlaceError, match="short plus code"):
        places.find("9G8F+6X")


def test_the_chosen_place_wins_over_nearby_results() -> None:
    found = places.find("https://www.google.com/maps/place/Hotel+B/@25.2,51.5,14z/data=!4m9!1m2!2m1!1shotels!3m5"
                        "!8m2!3d25.1111!4d51.1111!16s!8m2!3d25.2222!4d51.2222")
    assert [(p.lat, p.lon) for p in found[:2]] == [(25.2222, 51.2222), (25.1111, 51.1111)]
    assert found[0].name == "Hotel B" and not found[1].name


def test_names_are_looked_up_once(client, monkeypatch: pytest.MonkeyPatch) -> None:
    server = make_fixtures.terrain_server()
    threading.Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setenv("TRACE_GEOCODER_URL", f"http://127.0.0.1:{server.server_port}/search")
    ask = lambda text: client.post("/api/landmark/search", json={"text": text, "near": [51.5312345, 25.2]})  # noqa: E731
    found = ask("sample  market").json()
    assert [(p["lat"], p["lon"], p["kind"]) for p in found] == [(25.2875, 51.5333, "name"), (25.2975, 51.5333, "name")]
    assert found[0]["name"] == "Sample Market" and "OpenStreetMap" in found[0]["how"] and found[0]["size_m"] > 100
    assert ask("sample market").json() == found and len(server.asked) == 1  # the answer is kept
    assert "51.531" not in server.asked[0]  # only a rough area is told
    r = ask("nowhere at all")
    assert r.status_code == 400 and "knows no place" in r.json()["detail"]
    assert ask("25.2854, 51.5310").json()[0]["kind"] == "point" and len(server.asked) == 2  # a position asks nobody
    server.shutdown()
    server.server_close()
    r = ask("sample market again")
    assert r.status_code == 400 and "could not be asked" in r.json()["detail"]


def test_short_links_only_ask_google(monkeypatch: pytest.MonkeyPatch) -> None:
    asked: list[str] = []
    answers = {"https://maps.app.goo.gl/abc": URLS[3][0], "https://maps.app.goo.gl/evil": "https://evil.example/maps",
               "https://maps.app.goo.gl/loop": "https://maps.app.goo.gl/loop"}

    def fake(url: str) -> str | None:
        asked.append(url)
        return answers.get(url)

    monkeypatch.setattr(places, "_location", fake)
    p = places.find("http://maps.app.goo.gl/abc")[0]
    assert p.lat == 48.8583701 and "short link" in p.how
    for bad in ("evil", "loop", "none"):
        with pytest.raises(places.PlaceError):
            places.find(f"https://maps.app.goo.gl/{bad}")
    assert all(u.startswith("https://maps.app.goo.gl/") for u in asked) and len(asked) <= 8


# ---------------------------------------------------------------- measuring

LINES = [
    [(51.5310, 25.2854), (51.5311, 25.2855)],
    [(51.5310, 25.2854), (51.45, 25.32), (51.6, 25.4)],
    [(-0.1246, 51.5007), (2.2945, 48.8584)],
    [(151.2153, -33.8568), (-122.4783, 37.8199)],
    [(179.9, -17.0), (-179.9, -17.2)],
    [(10.0, 89.9), (-170.0, 89.9)],
]


@pytest.mark.parametrize("line", LINES)
def test_distance_matches_geodesic(client, line: list[tuple[float, float]]) -> None:
    geod = Geod(ellps="WGS84")
    want = geod.line_length([p[0] for p in line], [p[1] for p in line])
    got = client.post("/api/landmark/measure", json={"points": line}).json()
    assert got["total_m"] == pytest.approx(want, rel=1e-3)
    assert sum(s["m"] for s in got["segments"]) == pytest.approx(got["total_m"], abs=0.01)


def test_area_and_crossing_outline(client) -> None:
    square = [[51.0, 25.0], [51.01, 25.0], [51.01, 25.01], [51.0, 25.01]]
    m = client.post("/api/landmark/measure", json={"points": square, "kind": "area"}).json()
    want = abs(Geod(ellps="WGS84").polygon_area_perimeter([p[0] for p in square], [p[1] for p in square])[0])
    assert m["area_m2"] == pytest.approx(want, rel=1e-3) and len(m["segments"]) == 4 and "warning" not in m
    bow = [square[0], square[2], square[1], square[3]]
    assert "crosses" in client.post("/api/landmark/measure", json={"points": bow, "kind": "area"}).json()["warning"]
    assert client.post("/api/landmark/measure", json={"points": [[200, 95]]}).status_code == 400


# ---------------------------------------------------------------- maps, pins, exports

def _import(client, files: list[Path]) -> list[dict[str, Any]]:
    job = wait_job(client, client.post("/api/evidence/import-paths", json={"paths": [str(f) for f in files]}).json())
    assert job["status"] == "done", job
    wait_job(client, {"id": job["result"]["analysis_job"]})  # reads the positions
    return client.get("/api/evidence").json()["items"]


@pytest.fixture(scope="module")
def pictures(tmp_path_factory: pytest.TempPathFactory) -> list[Path]:
    d = tmp_path_factory.mktemp("fx")
    make_fixtures.make_phase1(d / "phase1")
    return [d / "phase1" / "gps_riyadh.jpg", *make_fixtures.make_basic(d / "basic")]


def _actions(client) -> list[str]:
    return [x["action"] for x in client.get("/api/log?limit=500").json()["items"]]


@pytest.fixture
def full_map(client, open_case, pictures) -> dict[str, Any]:
    items = _import(client, pictures)
    pid = client.post("/api/landmark/maps", json={"name": "Harbour <1>"}).json()["id"]
    image = next(x for x in items if x["kind"] == "image")
    a = client.post(f"/api/landmark/maps/{pid}/pins", json={
        "lat": 25.2854, "lon": 51.531, "label": "Tower & <gate>", "note": "seen\x01 here", "how": "decimal coordinates",
        "evidence_id": image["id"], "crop": [0.25, 0.25, 0.5, 0.5]}).json()
    b = client.post(f"/api/landmark/maps/{pid}/pins", json={"lat": -17, "lon": 179.9, "colour": "#ff7585"}).json()
    for body in ({"kind": "distance", "points": [[51.5, 25.2], [51.6, 25.3]], "label": "wall"},
                 {"kind": "distance", "points": [[179.9, -17], [-179.9, -17.2]]},
                 {"kind": "area", "points": [[179.9, -17], [179.9, -18], [-179.9, -18], [-179.9, -17]]},
                 {"kind": "area", "points": [[51.0, 25.0], [51.0, 25.01], [51.01, 25.01]]},
                 {"kind": "link", "pin_a": a["id"], "pin_b": b["id"]}):
        r = client.post(f"/api/landmark/maps/{pid}/shapes", json=body)
        assert r.status_code == 200, r.text
    return {"id": pid, "a": a, "b": b, "image": image}


def test_pins_photo_links_and_log(client, full_map) -> None:
    pid, a, b = full_map["id"], full_map["a"], full_map["b"]
    whole = client.get(f"/api/landmark/maps/{pid}").json()
    assert whole["pins"][0]["evidence_name"] == full_map["image"]["original_name"]
    link = whole["shapes"][-1]
    assert link["points"] == [[a["lon"], a["lat"]], [b["lon"], b["lat"]]]

    pic = client.get(f"/api/landmark/pins/{a['id']}/photo?size=200")
    assert max(Image.open(io.BytesIO(pic.content)).size) <= 200
    assert client.get(f"/api/landmark/pins/{b['id']}/photo").status_code == 400

    # the link follows its pin, and the log keeps both positions
    moved = client.patch(f"/api/landmark/pins/{a['id']}", json={"lat": 26.0}).json()
    assert moved["how"] == "moved by hand"
    assert client.get(f"/api/landmark/maps/{pid}").json()["shapes"][-1]["points"][0] == [a["lon"], 26.0]
    r = client.post(f"/api/landmark/maps/{pid}/shapes", json={"kind": "link", "pin_a": b["id"], "pin_b": a["id"]})
    assert r.status_code == 400 and "already linked" in r.text
    assert client.post(f"/api/landmark/maps/{pid}/pins", json={"lat": 91, "lon": 0}).status_code == 400
    assert client.patch(f"/api/landmark/pins/{b['id']}", json={"crop": [0, 0, 1, 1]}).status_code == 400
    assert client.patch(f"/api/landmark/pins/{b['id']}", json={"lat": None}).status_code == 422

    assert client.delete(f"/api/landmark/pins/{b['id']}").status_code == 200
    assert "link" not in [x["kind"] for x in client.get(f"/api/landmark/maps/{pid}").json()["shapes"]]
    assert client.delete(f"/api/landmark/maps/{pid}").status_code == 200
    assert client.get(f"/api/landmark/maps/{pid}").status_code == 404
    assert client.get("/api/landmark/maps").json() == []
    done = _actions(client)
    for action in ("map_create", "pin_add", "pin_edit", "pin_delete", "shape_add", "map_delete"):
        assert f"landmark.{action}" in done
    assert client.post("/api/log/verify").json()["ok"]


def test_pins_from_items_with_gps(client, open_case, pictures) -> None:
    _import(client, pictures)
    pid = client.post("/api/landmark/maps", json={"name": "M"}).json()["id"]
    first = client.post(f"/api/landmark/maps/{pid}/pins/from-items").json()
    assert first["added"] >= 1
    assert client.post(f"/api/landmark/maps/{pid}/pins/from-items").json() == {"added": 0, "already": first["added"]}
    assert len(client.get(f"/api/landmark/maps/{pid}").json()["pins"]) == first["added"]


def _position(p: Any) -> None:
    assert isinstance(p, list) and len(p) == 2 and -180 <= p[0] <= 180 and -90 <= p[1] <= 90, p


def _ring(ring: list[Any]) -> None:
    assert len(ring) >= 4 and ring[0] == ring[-1]
    for p in ring:
        _position(p)
    turn = sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(ring, ring[1:], strict=False))
    assert turn > 0, "outer rings must be counter-clockwise"


def check_geojson(g: dict[str, Any]) -> None:
    """RFC 7946, for the kinds of geometry Trace writes."""
    assert set(g) == {"type", "features"} and g["type"] == "FeatureCollection"
    ids = [f["id"] for f in g["features"]]
    assert len(ids) == len(set(ids))
    for f in g["features"]:
        assert f["type"] == "Feature" and isinstance(f["properties"], dict)
        kind, c = f["geometry"]["type"], f["geometry"]["coordinates"]
        if kind == "Point":
            _position(c)
        elif kind in ("LineString", "MultiLineString"):
            for line in [c] if kind == "LineString" else c:
                assert len(line) >= 2
                for p in line:
                    _position(p)
                assert all(abs(a[0] - b[0]) <= 180 for a, b in zip(line, line[1:], strict=False))
        else:
            assert kind in ("Polygon", "MultiPolygon")
            for polygon in [c] if kind == "Polygon" else c:
                for ring in polygon:
                    _ring(ring)


def test_geojson_export_validates(client, full_map) -> None:
    r = client.post(f"/api/landmark/maps/{full_map['id']}/export/geojson").json()
    data = client.get(r["url"]).content
    assert hashlib.sha256(data).hexdigest() == r["sha256"]
    g = json.loads(data)
    check_geojson(g)
    kinds = [f["geometry"]["type"] for f in g["features"]]
    assert kinds == ["Point", "Point", "LineString", "MultiLineString", "MultiPolygon", "Polygon", "LineString"]
    assert client.get("/api/landmark/exports/..%5Ccase.db").status_code == 404


K = "{http://www.opengis.net/kml/2.2}"
# the order the KML 2.2 schema asks for (xsd:sequence), for the elements Trace writes
ORDER = {
    "Document": ["name", "description", "Style", "Folder"], "Folder": ["name", "Placemark"],
    "Placemark": ["name", "description", "styleUrl", "ExtendedData", "Point", "LineString", "Polygon"],
    "Style": ["IconStyle", "LineStyle", "PolyStyle"], "IconStyle": ["color", "Icon"], "Icon": ["href"],
    "LineStyle": ["color", "width"], "PolyStyle": ["color"], "ExtendedData": ["Data"], "Data": ["value"],
    "Point": ["coordinates"], "LineString": ["tessellate", "coordinates"],
    "Polygon": ["tessellate", "outerBoundaryIs"], "outerBoundaryIs": ["LinearRing"], "LinearRing": ["coordinates"],
}


def check_kml(data: bytes) -> ET.Element:
    root = ET.fromstring(data)
    assert root.tag == f"{K}kml" and [c.tag for c in root] == [f"{K}Document"]
    styles = {s.get("id") for s in root.iter(f"{K}Style")}

    def walk(e: ET.Element) -> None:
        name = e.tag.removeprefix(K)
        if name in ORDER:
            order = [ORDER[name].index(c.tag.removeprefix(K)) for c in e]
            assert order == sorted(order), name
        else:
            assert len(e) == 0
        for c in e:
            walk(c)

    walk(root[0])
    for c in root.iter(f"{K}color"):
        assert re.fullmatch("[0-9a-f]{8}", c.text or "")
    for m in root.iter(f"{K}Placemark"):
        assert (m.findtext(f"{K}styleUrl") or "")[1:] in styles
    for parent, least in (("Point", 1), ("LineString", 2), ("LinearRing", 4)):
        for e in root.iter(f"{K}{parent}"):
            points = [[float(v) for v in t.split(",")] for t in (e.findtext(f"{K}coordinates") or "").split()]
            assert len(points) >= least
            for p in points:
                _position(p)
            if parent == "LinearRing":
                assert points[0] == points[-1]
    return root


def test_kml_export_validates(client, full_map) -> None:
    r = client.post(f"/api/landmark/maps/{full_map['id']}/export/kml").json()
    data = client.get(r["url"]).content
    assert hashlib.sha256(data).hexdigest() == r["sha256"]
    root = check_kml(data)
    names = [e.findtext(f"{K}name") for e in root.iter(f"{K}Placemark")]
    assert names[0] == "Tower & <gate>" and "wall" in names and len(names) == 7


def test_picture_export_and_empty_map(client, full_map) -> None:
    buf = io.BytesIO()
    Image.new("RGB", (40, 30), "white").save(buf, "PNG")
    body = {"png_base64": base64.b64encode(buf.getvalue()).decode(), "view": {"zoom": 12}}
    r = client.post(f"/api/landmark/maps/{full_map['id']}/picture", json=body).json()
    assert client.get(r["url"]).content == buf.getvalue()
    assert client.post(f"/api/landmark/maps/{full_map['id']}/picture", json={"png_base64": "abcd"}).status_code == 400
    empty = client.post("/api/landmark/maps", json={"name": "Empty"}).json()["id"]
    assert client.post(f"/api/landmark/maps/{empty}/export/kml").status_code == 400


def test_formats() -> None:
    assert landmark_export.format_m(12.2) == "12.2 m"
    assert landmark_export.format_m(19290.99) == "19,290.99 m"
    assert landmark.measure([[0.0, 0.0], [0.0, 0.0]])["segments"][0]["bearing_deg"] is None


# ---------------------------------------------------------------- capture browser

PAGE = """<!doctype html><title>Harbour news</title><body style="height:1500px">
<h1 id=a>The ship left at noon</h1><p id=b>Two cranes stand on the quay.</p>
<a id=pop href="/second.html" target=_blank>second</a>
<script>const own = 'trace-' + 'bar';
window.sawBar = () => [!!window['trace' + 'Bar'], !!window['trace' + 'Say'], document.querySelectorAll(own).length]
</script>"""


@pytest.fixture
def site(tmp_path: Path) -> Iterator[str]:
    d = tmp_path / "site"
    d.mkdir()
    (d / "index.html").write_text(PAGE, encoding="utf-8")
    (d / "second.html").write_text("<!doctype html><title>Second</title><p id=a>Second page text</p>", encoding="utf-8")

    class Handler(SimpleHTTPRequestHandler):
        def log_message(self, *_a: Any) -> None: ...

        def do_GET(self) -> None:  # noqa: N802
            if self.path == "/go":
                self.send_response(302)
                self.send_header("Location", "/index.html")
                self.end_headers()
                return
            super().do_GET()

    srv = ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Handler, directory=str(d)))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{srv.server_address[1]}"
    srv.shutdown()


@pytest.fixture
def quiet(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("TRACE_BROWSER_HEADLESS", "1")


def _until(check: Any, seconds: float = 20) -> Any:
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if value := check():
            return value
        time.sleep(0.05)
    raise AssertionError("waited too long")


def _open(client, url: str, tab: int | None = None) -> dict[str, Any]:
    r = client.post("/api/browser/open", json={"urls": [url], "tab": tab})
    assert r.status_code == 200, r.text
    tid = r.json()["active"]

    def ready() -> Any:
        t = next(t for t in client.get("/api/browser").json()["tabs"] if t["id"] == tid)
        return t if not t["loading"] and (t["error"] or t["title"]) else None

    return _until(ready)


def _page(tid: int) -> tuple[Any, Any]:
    from app.services import browser

    w = browser._window
    assert w
    return w, w.tab(tid)


def _mark(tid: int, selector: str = "#a") -> None:
    w, tab = _page(tid)
    w.call(tab.page.evaluate("(q) => getSelection().selectAllChildren(document.querySelector(q))", selector))


def test_browse_highlight_and_record(client, open_case, site, quiet) -> None:
    t = _open(client, f"{site}/go")
    assert t["url"] == f"{site}/index.html" and t["title"] == "Harbour news" and t["http_status"] == 200
    w, tab = _page(t["id"])
    _until(lambda: w.call(w.bar(tab, "note('x')")) is None and w.call(tab.page.evaluate("sawBar()"))[2] == 1)
    assert w.call(tab.page.evaluate("sawBar()")) == [False, False, 1]  # the page cannot reach Trace

    assert client.post(f"/api/browser/tabs/{t['id']}/highlight").status_code == 400  # nothing marked
    _mark(t["id"])
    assert client.post(f"/api/browser/tabs/{t['id']}/highlight").json() == {"on_page": 1}
    h = client.get("/api/browser/highlights").json()[0]
    assert h["text"] == "The ship left at noon" and h["url"] == f"{site}/index.html" and h["title"] == "Harbour news"
    assert h["sha256"] == hashlib.sha256(h["text"].encode()).hexdigest() and h["capture_id"] is None
    assert client.patch(f"/api/browser/highlights/{h['id']}", json={"note": "check"}).json()["note"] == "check"
    assert client.post(f"/api/browser/tabs/{t['id']}/act", json={
        "do": "zoom", "zoom": 1.5}).json()["tabs"][0]["zoom"] == 1.5

    job = wait_job(client, client.post(f"/api/browser/tabs/{t['id']}/record", json={}).json())
    assert job["status"] == "done", job
    cap = job["result"]["capture"]
    assert cap["final_url"] == f"{site}/index.html" and cap["http_status"] == 200
    assert cap["redirects"][0]["url"] == f"{site}/go"
    assert [x["text"] for x in cap["highlights"]] == ["The ship left at noon"]
    assert set(cap["evidence_ids"]) == {"png", "html", "mhtml", "json"}
    root = Path(client.get("/api/cases/current").json()["path"])
    for role, eid in cap["evidence_ids"].items():
        ev = client.get(f"/api/evidence/{eid}").json()
        data = (root / ev["stored_path"]).read_bytes()
        assert hashlib.sha256(data).hexdigest() == cap["sha256"][role] == ev["sha256"]
        assert b"trace-bar" not in data and b"zoom: 1.5" not in data, role  # nothing of ours in the evidence
    # the bar is back afterwards, the highlight belongs to the record and is not counted twice
    assert w.call(tab.page.evaluate("sawBar()"))[2] == 1
    assert client.get("/api/browser/highlights").json()[0]["capture_id"] == cap["id"]
    done = _actions(client)
    for action in ("browser.start", "browser.visit", "browser.highlight", "capture.create"):
        assert action in done


def test_buttons_inside_the_page(client, open_case, site, quiet) -> None:
    t = _open(client, f"{site}/index.html")
    w, tab = _page(t["id"])
    _mark(t["id"], "#b")
    box = _until(lambda: w.call(tab.page.evaluate(
        "(() => { const r = document.querySelector('trace-bar')?.getBoundingClientRect(); "
        "return r && r.width ? [r.x, r.y, r.width, r.height] : null })()")))
    y = box[1] + box[3] / 2
    # a click made by the page itself does nothing
    w.call(tab.page.evaluate("document.querySelector('trace-bar').click()"))
    w.call(tab.page.mouse.click(box[0] + 40, y))
    _until(lambda: len(client.get("/api/browser/highlights").json()) == 1)
    assert client.get("/api/browser/highlights").json()[0]["text"] == "Two cranes stand on the quay."
    box = w.call(tab.page.evaluate("(() => { const r = document.querySelector('trace-bar').getBoundingClientRect(); "
                                   "return [r.x, r.y, r.width, r.height] })()"))
    w.call(tab.page.mouse.click(box[0] + 150, y))
    _until(lambda: client.get("/api/collect/captures").json())


def test_popup_history_errors_and_close(client, open_case, site, quiet) -> None:
    t = _open(client, f"{site}/index.html")
    w, tab = _page(t["id"])
    w.call(tab.page.click("#pop"))
    second = _until(lambda: next((x for x in client.get("/api/browser").json()["tabs"]
                                  if x["title"] == "Second"), None))
    _mark(second["id"])
    assert client.post(f"/api/browser/tabs/{second['id']}/highlight").status_code == 200

    _open(client, f"{site}/second.html", t["id"])
    client.post(f"/api/browser/tabs/{t['id']}/act", json={"do": "back"})
    _until(lambda: next(x for x in client.get("/api/browser").json()["tabs"] if x["id"] == t["id"])["title"]
           == "Harbour news")
    bad = _open(client, "http://127.0.0.1:59999/")
    assert bad["error"] and not bad["error"].startswith("net::")
    assert client.post(f"/api/browser/tabs/{bad['id']}/record", json={}).status_code == 400
    assert client.post("/api/browser/open", json={"urls": ["file:///C:/Windows/win.ini"]}).status_code == 400

    for x in client.get("/api/browser").json()["tabs"]:
        client.post(f"/api/browser/tabs/{x['id']}/act", json={"do": "close"})
    _until(lambda: not client.get("/api/browser").json()["open"])
    assert client.post(f"/api/browser/tabs/{t['id']}/act", json={"do": "reload"}).status_code == 400
    assert _open(client, f"{site}/second.html")["title"] == "Second"  # it can be started again


def test_window_ends_with_the_case(client, open_case, site, quiet) -> None:
    _open(client, f"{site}/index.html")
    from app.services import browser

    first = browser._window
    r = client.post("/api/cases", json={"name": "Other", "examiner_name": "Tester", "timezone_default": "UTC"})
    assert r.status_code == 200
    assert first and first.closed and not first.thread.is_alive() and browser._window is None
    assert not client.get("/api/browser").json()["open"]
    assert "browser.visit" not in _actions(client)


# ---------------------------------------------------------------- reverse image search

def test_reverse_search_picture_is_clean(client, open_case, pictures) -> None:
    items = _import(client, pictures)
    located = next(x for x in items if x["original_name"] == "gps_riyadh.jpg")
    engines = client.get("/api/browser/reverse/engines").json()
    assert {e["id"] for e in engines} == {"google", "bing", "yandex", "tineye"}
    assert all(e["url"].startswith("https://") for e in engines)
    r = client.post("/api/browser/reverse/prepare", json={
        "evidence_id": located["id"], "crop": [0, 0, 0.5, 0.5], "engines": ["yandex"]}).json()
    data = client.get(r["url"]).content
    assert hashlib.sha256(data).hexdigest() == r["sha256"]
    with Image.open(io.BytesIO(data)) as im:
        assert im.format == "PNG" and not im.getexif() and not im.info.get("exif") and max(im.size) <= 1600
    log = client.get("/api/log?limit=500").json()["items"]
    entry = next(x for x in log if x["action"] == "reverse.prepare")
    assert "Yandex Images" in json.dumps(entry)
    assert client.post("/api/browser/reverse/prepare",
                       json={"evidence_id": located["id"], "engines": ["x"]}).status_code == 400
    assert client.post("/api/browser/reverse/prepare", json={"evidence_id": 9999}).status_code == 404
