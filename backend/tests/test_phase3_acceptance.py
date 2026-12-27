"""Phase 3 acceptance tests (SPEC.md section 15), backend half:

* capture-after-post is flagged (and a normal capture → post gap is not);
* exports (CSV / JSON / PNG) are valid, hashed, audited;
* 2,000 synthetic items load quickly (the 60 fps pan and the timezone label shift are tested in the frontend).
"""

from __future__ import annotations

import base64
import csv
import io
import json
import time
from pathlib import Path
from typing import Any

import make_fixtures
import pytest
from conftest import wait_job
from fastapi.testclient import TestClient


@pytest.fixture(scope="session")
def p3(tmp_path_factory: pytest.TempPathFactory) -> Path:
    d = tmp_path_factory.mktemp("fx3") / "phase3"
    make_fixtures.make_phase3(d)
    return d


def _import(client: TestClient, *paths: Path) -> list[int]:
    job = wait_job(client, client.post("/api/evidence/import-paths", json={"paths": [str(p) for p in paths]}).json())
    assert job["status"] == "done", job
    a = wait_job(client, {"id": job["result"]["analysis_job"]})
    assert a["status"] == "done", a
    return [i["id"] for i in job["result"]["imported"]]


def _manual_post(client: TestClient, text: str, posted_local: str, tz: str, evidence_ids: list[int]) -> dict:
    r = client.post("/api/posts", json={"platform": "x", "new_account": {"handle": "timeline.subject"},
                                        "text": text, "posted_local": posted_local, "posted_tz": tz,
                                        "evidence_ids": evidence_ids})
    assert r.status_code == 200, r.text
    return r.json()


def _items(client: TestClient, **params: Any) -> dict[str, Any]:
    r = client.get("/api/timeline", params=params)
    assert r.status_code == 200, r.text
    return r.json()


def _csv_import(client: TestClient, path: Path, tz: str = "UTC") -> Any:
    return client.post("/api/timeline/events/import",
                       json={"csv": path.read_text(encoding="utf-8"), "filename": path.name, "tz": tz})


def test_capture_after_post_flagged(client, open_case, p3):
    late, early = _import(client, p3 / "late_capture.jpg", p3 / "early_capture.jpg")
    # posted 2024-05-10 11:00 Asia/Riyadh = 08:00Z; both photos are attached
    post = _manual_post(client, "Two photos #timeline", "2024-05-10T11:00", "Asia/Riyadh", [late, early])
    data = _items(client)
    by = {i["key"]: i for i in data["items"]}
    li, ei, pi = by[f"ev:{late}"], by[f"ev:{early}"], by[f"post:{post['id']}"]

    assert li["time_utc"] == "2024-05-10T09:00:00Z" and li["post_time_utc"] == "2024-05-10T08:00:00Z"
    assert li["flag"] == "capture_after_post" and li["gap_seconds"] == -3600
    assert "1 h" in li["flag_note"] and "after it was posted" in li["flag_note"]
    assert li["post_key"] == f"post:{post['id']}" and not li["weak"]

    assert ei["flag"] is None and ei["gap_seconds"] == 25 * 3600  # captured 1 d 1 h before posting
    assert pi["lane"] == "post" and pi["hashtags"] == ["timeline"] and pi["has_text"]
    assert data["counts"]["flagged"] == 1 and data["counts"]["capture"] == 2 and data["counts"]["post"] == 1


def test_events_csv_mixed_timezones_and_atomic_failure(client, open_case, p3):
    r = _csv_import(client, p3 / "events_small.csv", tz="Asia/Riyadh")
    assert r.status_code == 200, r.text
    assert r.json()["imported"] == 4
    ev = {i["title"]: i for i in _items(client)["items"] if i["lane"] == "external"}
    assert ev["Protest reported"]["time_utc"] == "2024-05-02T09:00:00Z"  # Z kept
    road = ev["Road closed — إغلاق الطريق"]  # naive + row timezone Asia/Qatar (UTC+3)
    assert road["time_utc"] == "2024-05-03T11:30:00Z" and road["time_end_utc"] == "2024-05-03T13:00:00Z"
    assert ev["Statement issued"]["time_utc"] == "2024-05-04T05:15:00Z"  # own offset beats the row timezone
    assert ev["Video first seen elsewhere"]["time_utc"] == "2024-05-05T17:00:00Z"  # default tz Asia/Riyadh
    assert road["color"] and road["kind"] == "external"

    before = len(_items(client)["items"])
    bad = _csv_import(client, p3 / "events_bad.csv")
    assert bad.status_code == 400 and "Row 3" in bad.json()["detail"]
    assert len(_items(client)["items"]) == before  # nothing from the broken file

    log = client.get("/api/log", params={"action": "timeline.event.import"}).json()["items"]
    assert len(log) == 1 and log[0]["details"]["rows"] == 4 and len(log[0]["details"]["sha256"]) == 64


def test_event_crud_and_hide_restore_are_audited(client, open_case, p3):
    r = client.post("/api/timeline/events", json={"title": "Call received", "time_local": "2024-05-06T22:15",
                                                  "end_local": "2024-05-06T22:40", "tz": "Asia/Riyadh"})
    assert r.status_code == 200, r.text
    e = r.json()
    assert e["time_utc"] == "2024-05-06T19:15:00Z" and e["time_end_utc"] == "2024-05-06T19:40:00Z"
    assert e["time_input"] == "2024-05-06T22:15 Asia/Riyadh"
    assert client.post("/api/timeline/events", json={"title": "x", "time_local": "2024-05-06T22:15",
                                                     "end_local": "2024-05-06T21:00", "tz": "UTC"}).status_code == 400
    bad = client.post("/api/timeline/events", json={"title": "x", "time_local": "soon", "tz": "UTC"})
    assert bad.status_code == 400

    r = client.patch(f"/api/timeline/events/{e['id']}", json={"title": "Call received (renamed)"})
    assert r.json()["title"] == "Call received (renamed)"

    (eid,) = _import(client, p3 / "early_capture.jpg")
    assert client.post("/api/timeline/hide", json={"keys": [f"ev:{eid}", f"event:{e['id']}"]}).json()["hidden"] == \
        [f"ev:{eid}"]  # events are deleted, not hidden
    data = _items(client)
    assert f"ev:{eid}" not in {i["key"] for i in data["items"]} and data["counts"]["hidden"] == 1
    assert client.delete("/api/timeline/hide").json()["restored"] == [f"ev:{eid}"]
    assert f"ev:{eid}" in {i["key"] for i in _items(client)["items"]}

    assert client.delete(f"/api/timeline/events/{e['id']}").status_code == 200
    assert client.delete(f"/api/timeline/events/{e['id']}").status_code == 404
    actions = [x["action"] for x in client.get("/api/log", params={"action": "timeline", "limit": 100}).json()["items"]]
    for a in ("timeline.event.create", "timeline.event.update", "timeline.event.delete", "timeline.hide",
              "timeline.restore"):
        assert a in actions, actions
    assert client.post("/api/log/verify").json()["ok"]


def test_exports_valid(client, open_case, p3):
    late, early = _import(client, p3 / "late_capture.jpg", p3 / "early_capture.jpg")
    post = _manual_post(client, "Export me — تصدير", "2024-05-10T11:00", "Asia/Riyadh", [late, early])
    assert _csv_import(client, p3 / "events_small.csv").status_code == 200

    r = client.post("/api/timeline/export", json={"format": "csv", "mode": "capture"})
    assert r.status_code == 200, r.text
    meta = r.json()
    raw = client.get(meta["url"]).content
    assert meta["sha256"] == __import__("hashlib").sha256(raw).hexdigest() and meta["size"] == len(raw)
    text = raw.decode("utf-8-sig")
    rows = list(csv.DictReader(io.StringIO(text)))
    assert list(rows[0].keys()) == make_fixtures_columns()
    assert len(rows) == 7  # 2 media + 1 post + 4 events
    placed = [r["placed_utc"] for r in rows]
    assert placed == sorted(placed)
    flagged = [r for r in rows if r["flag"]]
    assert len(flagged) == 1 and flagged[0]["key"] == f"ev:{late}" and flagged[0]["gap_seconds"] == "-3600.0"
    assert any("تصدير" in r["text"] for r in rows)

    # post mode + until filter: media move to the post time; everything after 2024-05-05 is cut
    r = client.post("/api/timeline/export", json={"format": "json", "mode": "post", "until": "2024-05-10T08:00:00Z"})
    doc = json.loads(client.get(r.json()["url"]).content)
    assert doc["placement"] == "post time" and doc["count"] == len(doc["items"]) == 7
    media = [i for i in doc["items"] if i["lane"] == "capture"]
    assert {i["placed_utc"] for i in media} == {"2024-05-10T08:00:00Z"}
    r = client.post("/api/timeline/export", json={"format": "json", "mode": "capture",
                                                  "until": "2024-05-05T00:00:00Z"})
    doc = json.loads(client.get(r.json()["url"]).content)
    assert all(i["placed_utc"] <= "2024-05-05T00:00:00Z" for i in doc["items"]) and doc["count"] == 3
    assert {i["key"] for i in doc["items"]}.isdisjoint({f"post:{post['id']}"})

    # PNG: accepted only if it is a PNG
    from PIL import Image

    buf = io.BytesIO()
    Image.new("RGB", (40, 20), (200, 30, 30)).save(buf, "PNG")
    r = client.post("/api/timeline/export/png", json={"png_base64": "data:image/png;base64," +
                                                      base64.b64encode(buf.getvalue()).decode(), "timezone": "UTC"})
    assert r.status_code == 200, r.text
    png = client.get(r.json()["url"]).content
    assert Image.open(io.BytesIO(png)).size == (40, 20)
    bad = client.post("/api/timeline/export/png", json={"png_base64": base64.b64encode(b"GIF89a....").decode()})
    assert bad.status_code == 400

    names = [e["name"] for e in client.get("/api/timeline/exports").json()]
    assert len(names) >= 3 and all(n.startswith("timeline-") for n in names)
    log = client.get("/api/log", params={"action": "timeline.export", "limit": 50}).json()["items"]
    assert {x["details"]["format"] for x in log} == {"csv", "json", "png"}
    assert client.get("/api/timeline/exports/..%5Ccase.db").status_code == 404


def make_fixtures_columns() -> list[str]:
    from app.services.timeline import CSV_COLUMNS

    return CSV_COLUMNS


def test_2000_items_load_fast(client, open_case, p3):
    r = _csv_import(client, p3 / "events_2000.csv")
    assert r.status_code == 200 and r.json()["imported"] == 2000
    t = time.perf_counter()
    data = _items(client)
    elapsed = time.perf_counter() - t
    assert len(data["items"]) == 2000 and data["counts"]["external"] == 2000
    assert elapsed < 2.0, elapsed
    times = [i["time_utc"] for i in data["items"]]
    assert times == sorted(times)
    assert data["range"]["start"] >= "2024-05-01" and data["range"]["end"] <= "2024-06-01"


def test_a_name_that_looks_like_a_formula_is_only_text_in_excel() -> None:
    from app.services import report, timeline

    rows = [{"name": '=HYPERLINK("http://x")', "lat": -3.5}, {"name": "photo.jpg", "lat": None}]
    table = report.to_csv(rows, ["name", "lat"])
    assert table.splitlines()[1:] == ['"\'=HYPERLINK(""http://x"")",-3.5', "photo.jpg,"]
    assert "'@name" in timeline.to_csv([{"title": "@name", "weak": False}])
