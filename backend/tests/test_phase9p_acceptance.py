"""Phase 9P: sun and shadows, speed of a way, exercises (SPEC §15, §18)."""

from __future__ import annotations

import base64
import hashlib
import io
import time
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any

import cv2
import make_fixtures
import numpy as np
import pytest
from conftest import wait_job
from PIL import Image
from pyproj import Geod

from app.services import practice, sun
from app.services.audio_export import _md

S = make_fixtures.SHADOW


# ---------------------------------------------------------------- where the sun is

PUBLISHED = [  # lat, lon, UTC, azimuth, elevation without air: NASA JPL Horizons
    (51.4769, 0.0, "2024-06-20T12:00:00", 179.167935, 61.957818),
    (-33.8688, 151.2093, "2023-12-22T01:00:00", 51.693200, 74.346739),
    (30.0444, 31.2357, "2025-03-20T06:30:00", 110.627049, 31.271540),
    (-54.8019, -68.3030, "2026-08-05T15:45:00", 13.597734, 17.428253),
    (66.5039, 25.7294, "2022-05-10T19:00:00", 314.591523, 1.582950),
    (39.742476, -105.1786, "2003-10-17T19:30:30", 194.340241, 39.872),  # NREL's own example for its SPA method
]


def inside(band: dict, lon: float, lat: float) -> bool:
    """Is the place in the shaded part of the map? The outline may lie on the next copy of the world."""
    rings = [np.array(p[0], dtype=np.float32) for p in band["coordinates"]]
    return any(cv2.pointPolygonTest(r, (lon + k, lat), True) > -0.02 for r in rings for k in (-360, 0, 360))


def stamp(text: str) -> float:
    return datetime.fromisoformat(text).replace(tzinfo=UTC).timestamp()


@pytest.mark.parametrize(("lat", "lon", "utc", "az", "el"), PUBLISHED)
def test_sun_position_matches_published_values(lat: float, lon: float, utc: str, az: float, el: float) -> None:
    a, e = sun.position(stamp(utc), lat, lon, airless=True)
    assert abs(float(a) - az) < 0.02 and abs(float(e) - el) < 0.02  # the plan asks for 0.1


def test_day_in_summer_time_and_polar_day(client: Any, open_case: dict) -> None:
    d = client.post("/api/sun/check", json={"kind": "day", "lat": 48.8566, "lon": 2.3522, "date": "2024-05-01",
                                            "time": "12:00", "tz": "Europe/Paris"}).json()
    assert d["utc"].startswith("2024-05-01T10:00") and len(d["rise"]) == 1
    north = client.post("/api/sun/check", json={"kind": "day", "lat": 69.65, "lon": 18.96, "date": "2024-06-20",
                                                "time": "00:30", "tz": "Europe/Oslo"}).json()
    assert north["rise"] == [] and north["set"] == [] and north["elevation"] > 0
    bad = client.post("/api/sun/check", json={"kind": "day", "lat": 95, "lon": 0, "date": "2024-05-01"})
    assert bad.status_code == 400
    assert client.post("/api/sun/check", json={"kind": "times", "lat": 1, "lon": 1, "date": "2024-05-01"}
                       ).status_code == 422


def test_zone_is_guessed_from_the_nearest_city(client: Any) -> None:
    z = client.post("/api/sun/zone", json={"lat": 25.28, "lon": 51.53}).json()
    assert z["zone"] == "Asia/Qatar" and z["km"] < 50


# ---------------------------------------------------------------- the drawn scene

@pytest.fixture
def scene(client: Any, open_case: dict, tmp_path: Path) -> dict:
    points = make_fixtures.make_phase9p(tmp_path)
    r = client.post("/api/evidence/import-paths", json={"paths": [str(tmp_path / "phase9p" / "shadow.jpg")]})
    assert r.status_code == 200, r.text
    wait_job(client, {"id": wait_job(client, r.json())["result"]["analysis_job"]})
    items = client.get("/api/evidence").json()
    return {**points, "id": (items["items"] if isinstance(items, dict) else items)[0]["id"]}


def minutes(local: str) -> float:
    """How far a found time is from the true one."""
    return (datetime.fromisoformat(local).timestamp() - stamp(S["utc"].rstrip("Z"))) / 60


def marked(client: Any, scene: dict, **more: Any) -> dict:
    info = client.get(f"/api/sun/photo/{scene['id']}").json()
    body = {"evidence_id": scene["id"], "fov": info["hints"]["fov"], "fov_error_pct": 2, "base": scene["base"],
            "top": scene["top"], "tip": scene["tip"], "horizon": scene["horizon"], "click_px": 2, **more}
    r = client.post("/api/sun/measure", json=body)
    assert r.status_code == 200, r.text
    return {"body": body, **r.json()}


def test_scene_gives_back_its_time_and_its_place(client: Any, scene: dict) -> None:
    m = marked(client, scene, heading=S["heading"], heading_error=3)
    assert abs(m["sun_height"] - S["elevation"]) < 0.1 and m["low"] < S["elevation"] < m["high"]
    assert abs(m["shadow_direction"] - scene["shadow_direction"]) < 0.2
    shadow = {"sun_height": m["sun_height"], "low": m["low"], "high": m["high"],
              "shadow_direction": m["shadow_direction"], "direction_error": m["direction_error"]}
    known = {"lat": S["lat"], "lon": S["lon"], "tz": S["tz"], "date": S["date"]}
    t = client.post("/api/sun/check", json={"kind": "times", **known, "shadow": shadow}).json()
    assert len(t["times"]) == 1  # the direction rules out the afternoon
    found = t["times"][0]
    assert abs(minutes(found["best"])) <= 2 and minutes(found["from"]) <= 0 <= minutes(found["to"])

    for s in (shadow, {k: shadow[k] for k in ("sun_height", "low", "high")}):
        p = client.post("/api/sun/check", json={"kind": "places", **known, "time": S["clock"], "shadow": s}).json()
        assert not p["empty"] and p["here"]["fits"]
        assert inside(p["band"], S["lon"], S["lat"]) and not inside(p["band"], S["lon"], S["lat"] + 25)

    saved = client.post("/api/sun/saved", json={"kind": "times", "name": "Post", **known, "shadow": shadow,
                                                "photo": m["body"]})
    assert saved.status_code == 200, saved.text
    rows = client.get("/api/sun/saved").json()
    ev = client.get(f"/api/evidence/{scene['id']}").json()
    assert rows[0]["name"] == "Post" and rows[0]["inputs"]["photo"]["sha256"] == ev.get("evidence", ev)["sha256"]
    assert client.delete(f"/api/sun/saved/{rows[0]['id']}").json() == {"ok": True}
    assert client.get("/api/sun/saved").json() == [] and client.post("/api/log/verify").json()["ok"]


def test_typed_lengths_give_the_same_and_bad_marks_are_refused(client: Any, scene: dict) -> None:
    known = {"lat": S["lat"], "lon": S["lon"], "tz": S["tz"], "date": S["date"]}
    t = client.post("/api/sun/check", json={"kind": "times", **known, "shadow": {
        "object": S["height"], "shadow": scene["shadow_m"], "error_pct": 3}}).json()
    assert any(abs(minutes(x["best"])) <= 2 for x in t["times"]) and len(t["times"]) == 2
    bad = client.post("/api/sun/measure", json={"evidence_id": scene["id"], "fov": 60, "base": [0.4, 0.1],
                                                "tip": [0.5, 0.05], "horizon": scene["horizon"]})
    assert bad.status_code == 400 and "horizon" in bad.json()["detail"]


def test_dates_are_found_over_a_year() -> None:
    shadow = sun.shadow_from({"sun_height": S["elevation"], "low": S["elevation"] - 0.3, "high": S["elevation"] + 0.3,
                              "shadow_direction": 290.63, "direction_error": 0.5})
    r = sun.times(S["lat"], S["lon"], shadow, date(2025, 1, 1), date(2025, 12, 31), S["tz"])
    hit = [d["date"] for d in r["days"] if d["spans"]]
    assert "2025-03-20" in hit and "2025-06-20" not in hit and r["possible"] == len(hit) < 40


@pytest.mark.parametrize("utc", ["2024-06-20T00:10:00", "2024-12-21T12:00:00", "2025-03-20T23:55:00"])
def test_band_holds_every_place_it_should(utc: str) -> None:
    """Around the poles and over the date line too: places where the sun stands like that lie inside the outline."""
    t = stamp(utc)
    for lat in (-88.0, -60.0, -15.0, 20.0, 55.0, 80.0, 88.5):
        for lon in (-179.5, -90.0, 10.0, 179.8):
            az, el = (float(x) for x in sun.position(t, lat, lon))
            if not 3 < el < 85:
                continue
            for direction in ({}, {"shadow_direction": (az + 180) % 360, "direction_error": 3}):
                p = sun.places(sun.shadow_from({"sun_height": el, "low": el - 1, "high": el + 1, **direction}), t)
                assert inside(p["band"], lon, lat), (utc, lat, lon, direction)


@pytest.mark.parametrize("day", ["2025-06-21T14:07:00", "2025-12-21T03:30:00"])
@pytest.mark.parametrize("facts", [
    {"sun_height": 30, "height_error": 20}, {"sun_height": 60, "height_error": 3},
    {"shadow_direction": 0, "direction_error": 5}, {"shadow_direction": 120, "direction_error": 90},
    {"sun_height": 30, "height_error": 20, "shadow_direction": 300, "direction_error": 20}])
def test_band_holds_only_places_that_fit(day: str, facts: dict) -> None:
    """Also when a pole lies inside the band: every place drawn fits and every place left out does not."""
    t = stamp(day)
    s = sun.shadow_from(facts)
    band = sun.places(s, t)["band"]

    def fits(lat: float, lon: float) -> bool:
        az, el = sun.position(t, lat, lon)
        return bool(np.all(s.off(np.atleast_1d(az), np.atleast_1d(el)) <= 0))

    for lat in range(-85, 86, 17):
        for lon in range(-175, 180, 25):
            near = [(lat, lon), *((min(89.9, max(-89.9, lat + a)), lon + b / np.cos(np.radians(lat)))
                                  for a, b in ((0.7, 0), (-0.7, 0), (0, 0.7), (0, -0.7)))]
            truth = {fits(*p) for p in near}
            if len(truth) == 1:  # beside the edge the outline may differ by its step
                assert inside(band, float(lon), float(lat)) == truth.pop(), (lat, lon)


@pytest.mark.parametrize("lat", [0, 30, 52])
def test_a_narrow_time_is_not_stepped_over(lat: float) -> None:
    """A height that fits only for seconds lies between two steps of the search; one day and the year must agree."""
    s = sun.shadow_from({"object": np.tan(np.radians(20)), "shadow": 1, "error_pct": 0.1})
    year = sun.times(lat, 10, s, date(2025, 1, 1), date(2025, 12, 31), "UTC")
    assert year["possible"] > 250
    for d in year["days"][::30]:
        day = date.fromisoformat(d["date"])
        assert len(sun.times(lat, 10, s, day, day, "UTC")["times"]) == len(d["spans"]), d["date"]


@pytest.mark.parametrize(("typed", "written"), [
    ("- a", r"\- a"), ("---", r"\---"), ("1. a", r"1\. a"), ("# a", r"\# a"), ("===", r"\==="),
    ("&lt;b&gt;", r"\&lt;b\&gt;"),
    ("-5.2", "-5.2"), ("1.5 m", "1.5 m"), ("Tom & Jerry", "Tom & Jerry"), ("+20 1", "+20 1")])
def test_typed_text_stays_text_in_a_write_up(typed: str, written: str) -> None:
    assert _md(typed) == written


# ---------------------------------------------------------------- distance and speed

def test_route_speed_matches_pyproj(client: Any, open_case: dict) -> None:
    pid = client.post("/api/landmark/maps", json={"name": "M"}).json()["id"]
    pts = [[2.2945, 48.8584], [2.3376, 48.8606], [2.3499, 48.8530]]
    x = client.post(f"/api/landmark/maps/{pid}/shapes", json={
        "kind": "distance", "points": pts, "label": "Drive"}).json()
    geod = Geod(ellps="WGS84")
    metres = sum(geod.inv(*a, *b)[2] for a, b in zip(pts, pts[1:], strict=False))
    x = client.patch(f"/api/landmark/shapes/{x['id']}", json={"duration_s": 480}).json()
    v = x["measure"]["speed"]
    assert abs(x["measure"]["total_m"] / metres - 1) < 0.001
    assert abs(v["km_h"] / (metres / 480 * 3.6) - 1) < 0.001 and abs(v["knots"] * 1.852 / v["km_h"] - 1) < 0.001
    kept = client.patch(f"/api/landmark/shapes/{x['id']}", json={"label": "Way"}).json()
    assert kept["duration_s"] == 480 and kept["label"] == "Way"
    assert client.patch(f"/api/landmark/shapes/{x['id']}", json={"duration_s": 0}).status_code == 400
    gone = client.patch(f"/api/landmark/shapes/{x['id']}", json={"duration_s": None}).json()
    assert "speed" not in gone["measure"]


# ---------------------------------------------------------------- exercises

def test_errors_are_computed() -> None:
    def err(kind: str, a: dict, b: dict, verdict: str | None = None) -> dict:
        return practice.compare(kind, practice.clean_answer(kind, a), practice.clean_answer(kind, b), verdict)

    a, b = {"lat": 48.8584, "lon": 2.2945}, {"lat": 48.8606, "lon": 2.3376}
    want = Geod(ellps="WGS84").inv(2.2945, 48.8584, 2.3376, 48.8606)[2]
    assert abs(err("coordinates", a, b)["error"] - want) < 0.1
    assert err("datetime", {"time": "23:50"}, {"time": "00:10"})["error"] == 20
    assert err("datetime", {"date": "2024-02-28", "time": "23:00"}, {"date": "2024-02-29", "time": "01:30"}) == {
        "error": 150, "unit": "min", "text": "2 h 30 min off"}
    d = err("datetime", {"date": "2024-02-28", "time": "23:00"}, {"date": "2024-03-01"})
    assert d["error"] == 2880 and d["text"] == "2 days off (compared the date only)"
    assert err("datetime", {"date": "2024-02-28"}, {"date": "2024-02-29"})["text"] == "1 day off"
    assert abs(err("distance", {"value": 1, "unit": "mi"}, {"value": 1609.344, "unit": "m"})["error"]) < 1e-9
    slow = err("speed", {"value": 90, "unit": "km/h"}, {"value": 100, "unit": "km/h"})
    assert slow["text"].startswith("10.0 % too low")
    assert err("name", {"text": "HMS Ark"}, {"text": "HMS Ark Royal"}, "partly")["text"] == "partly right"
    with pytest.raises(practice.PracticeError):
        err("datetime", {"date": "2024-02-28"}, {"time": "10:00"})
    for kind, v in (("coordinates", {"lat": 100, "lon": 0}), ("distance", {"value": -1, "unit": "m"}),
                    ("speed", {"value": 1, "unit": "m"}), ("datetime", {}), ("name", {"text": " "})):
        with pytest.raises(practice.PracticeError):
            practice.clean_answer(kind, v)


def png() -> str:
    buf = io.BytesIO()
    Image.new("RGB", (80, 60), (90, 20, 20)).save(buf, "PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()


def test_an_exercise_from_new_to_write_up(client: Any, scene: dict) -> None:
    def ok(r: Any) -> Any:
        assert r.status_code == 200, r.text
        return r.json()

    e = ok(client.post("/api/practice", json={
        "url": "gralhix.com/list-of-osint-exercises/osint-exercise-007/"}))
    assert e["title"] == "OSINT exercise 007" and e["author"] == "Sofia Santos" and e["url"].startswith("https://")
    eid = e["id"]
    ok(client.post(f"/api/practice/{eid}/media", json={"evidence_ids": [scene["id"], scene["id"]]}))
    e = ok(client.post(f"/api/practice/{eid}/tasks", json={"question": "Where was it taken?", "kind": "coordinates"}))
    assert len(e["media"]) == 1
    tid = e["tasks"][0]["id"]
    task = f"/api/practice/tasks/{tid}"
    assert client.post(f"{task}/lock").status_code == 400  # nothing to lock yet
    e = ok(client.post(f"{task}/clues", json={"saw": "Long shadow", "means": "Morning", "confidence": "high",
                                              "evidence_id": scene["id"], "crop": [0.2, 0.3, 0.4, 0.5]}))
    clue = e["tasks"][0]["clues"][0]
    assert clue["crop"] == [0.2, 0.3, 0.4, 0.5] and clue["evidence_name"] == "shadow.jpg" and not clue["late"]
    assert ok(client.patch(f"/api/practice/clues/{clue['id']}", json={"checked": "Sun page"})
              )["tasks"][0]["clues"][0]["crop"] == [0.2, 0.3, 0.4, 0.5]
    e = ok(client.post(f"{task}/ideas", json={"text": "Cairo", "points": [{"side": "for", "text": "Sun height"}]}))
    idea = e["tasks"][0]["ideas"][0]["id"]
    assert client.patch(f"/api/practice/ideas/{idea}", json={"status": "rejected"}).status_code == 400
    ok(client.patch(f"/api/practice/ideas/{idea}", json={"status": "rejected", "reason": "Wrong hemisphere"}))
    ok(client.patch(f"/api/practice/ideas/{idea}", json={"status": "likely"}))  # the reason is hidden
    ok(client.post(f"{task}/hints", json={"text": "Look at the sand"}))
    assert ok(client.post(f"/api/practice/{eid}/time", json={"seconds": 45}))["spent_s"] == 45
    assert client.post(f"/api/practice/{eid}/time", json={"seconds": 4500}).status_code == 422
    ok(client.put(f"{task}/answer", json={"value": {"lat": 30.05, "lon": 31.24}, "sure": "medium"}))
    solution = {"value": {"lat": S["lat"], "lon": S["lon"]}, "lesson": "Measure first"}
    assert client.put(f"{task}/solution", json=solution).status_code == 400  # not before the answer is locked
    e = ok(client.post(f"{task}/lock"))
    assert e["tasks"][0]["locked_at"] and e["tasks"][0]["locked_spent_s"] == 45
    for method, path, body in (("put", f"{task}/answer", {"value": {"lat": 1, "lon": 1}}),
                               ("post", f"{task}/lock", None),
                               ("post", f"{task}/hints", {"text": "x"}), ("patch", task, {"question": "Other?"})):
        assert client.request(method, path, json=body).status_code == 400, path
    time.sleep(0.01)
    late = ok(client.patch(f"/api/practice/clues/{clue['id']}", json={"source": "Map"}))["tasks"][0]["clues"][0]
    assert late["late"]
    r = ok(client.put(f"{task}/solution", json=solution))["tasks"][0]["result"]
    assert abs(r["error"] - Geod(ellps="WGS84").inv(31.24, 30.05, S["lon"], S["lat"])[2]) < 0.1

    # a corrected solution without a lesson keeps the lesson, and the log holds it
    e = ok(client.put(f"{task}/solution", json={"value": {"lat": S["lat"] + 0.001, "lon": S["lon"]}}))
    assert e["tasks"][0]["lesson"] == "Measure first"
    ok(client.put(f"{task}/solution", json=solution))
    log = [x for x in client.get("/api/log").json()["items"] if x["action"] == "practice.check"]
    assert len(log) == 3 and all(x["details"]["lesson"] == "Measure first" for x in log)

    over = ok(client.get("/api/practice"))
    assert over["exercises"][0]["checked"] == 1 and over["checked"][0]["hints"] == 1

    files = ok(client.post(f"/api/practice/{eid}/writeup", json={"maps": {str(tid): png()}}))
    for f in files:
        got = client.get(f["url"])
        assert got.status_code == 200 and hashlib.sha256(got.content).hexdigest() == f["sha256"]
    names = [f["name"] for f in files]
    assert names[0].endswith(".pdf") and names[1].endswith(".md") and any("-map.png" in n for n in names)
    text = client.get(files[1]["url"]).text
    for part in ("Long shadow", "Cairo", "Look at the sand", "Measure first", "after the answer was locked"):
        assert part in text
    assert "Wrong hemisphere" not in text
    assert all(n in text for n in names[2:])  # every picture is used
    assert client.get("/api/practice/exports/..%2Fcase.db").status_code == 404

    assert ok(client.delete(f"/api/practice/{eid}")) == {"ok": True}
    assert client.get(f"/api/practice/{eid}").status_code == 404
    assert ok(client.post("/api/log/verify"))["ok"]
    assert ok(client.get("/api/practice"))["exercises"] == []
