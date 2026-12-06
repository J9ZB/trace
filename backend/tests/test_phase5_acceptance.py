"""Phase 5 acceptance: Texts (OCR + search) and Objects.

SPEC: "fixture images with rendered English and Arabic text are found by search; YOLO finds "car"/"cat" in
fixtures." The car and cat photos are public Wikimedia Commons images (no people) downloaded and hash-checked by
make_fixtures.py; the YOLO model comes from scripts/get-models.ps1.
"""

from __future__ import annotations

from pathlib import Path

import make_fixtures
import pytest
from conftest import wait_job
from fastapi.testclient import TestClient

from app.services import objects, ocr, search


def _ocr_ready() -> bool:
    try:
        ocr.resolve(["eng", "ara"])
        return True
    except ocr.OcrUnavailable:
        return False


needs_ocr = pytest.mark.skipif(not _ocr_ready(), reason="Tesseract eng+ara not available (scripts/get-models.ps1)")
needs_yolo = pytest.mark.skipif(not objects.model_path().is_file(), reason="models/yolo11n.onnx missing")


@pytest.fixture(scope="module")
def p5(tmp_path_factory: pytest.TempPathFactory) -> Path:
    out = tmp_path_factory.mktemp("p5") / "phase5"
    make_fixtures.make_phase5(out)
    return out


def _import(client: TestClient, paths: list[Path]) -> dict[str, int]:
    r = client.post("/api/evidence/import-paths", json={"paths": [str(p) for p in paths]})
    rep = wait_job(client, r.json())["result"]
    if rep.get("analysis_job"):
        wait_job(client, {"id": rep["analysis_job"]})
    items = client.get("/api/evidence", params={"limit": 200}).json()["items"]
    return {e["original_name"]: e["id"] for e in items}


def _scan(client: TestClient, kind: str, **body: object) -> dict:
    url = "/api/texts/run" if kind == "ocr" else "/api/objects/run"
    r = client.post(url, json=body)
    assert r.status_code == 200, r.text
    job = wait_job(client, r.json())
    assert job["status"] == "done", job
    return job["result"]


def _hits(client: TestClient, q: str, **params: str) -> list[dict]:
    r = client.get("/api/texts/search", params={"q": q, **params})
    assert r.status_code == 200, r.text
    return r.json()["results"]


@needs_ocr
def test_search_finds_english_and_arabic_text(client: TestClient, open_case: dict, p5: Path) -> None:
    files = ["sign_en.png", "sign_ar.png", "poster_mixed.jpg", "notext.png", "sign_clip.mp4"]
    ids = _import(client, [p5 / f for f in files])
    res = _scan(client, "ocr")
    assert res["scanned"] == len(files) and not res["failed"]

    def found(q: str) -> set[int]:
        return {h["evidence_id"] for h in _hits(client, q)}

    # English, any case, prefix
    assert found("harbour gate") == {ids["sign_en.png"]}
    assert found("HARB") == {ids["sign_en.png"]}
    assert found('"open daily"') == {ids["sign_en.png"]}
    # Arabic: exact words, and the same word written with ه instead of ة (normalisation)
    assert found("مدرسة") == {ids["sign_ar.png"]}
    assert found("مدرسه النور") == {ids["sign_ar.png"]}
    assert found("شارع الملك فهد") == {ids["sign_ar.png"]}
    assert found("الذهب") == {ids["poster_mixed.jpg"]}
    assert found("market سوق") == {ids["poster_mixed.jpg"]}
    assert found("zebra") == set()
    # video: the sign appears from frame 30 (3.0 s); frames are sampled every 2 s → found at frame 40 (4.0 s)
    clip = _hits(client, "exit north")
    assert [h["evidence_id"] for h in clip] == [ids["sign_clip.mp4"]]
    assert clip[0]["frame_index"] == 40 and clip[0]["frame_ms"] == 4000

    # result details: snippet with highlighted hit, OCR boxes with the matching words flagged
    h = _hits(client, "مدرسة")[0]
    assert any(seg["hit"] and "مدرسة" in seg["text"] for seg in h["snippet"])
    hit_boxes = [b for b in h["boxes"] if b["hit"]]
    assert [b["text"] for b in hit_boxes] == ["مدرسة"]
    b = hit_boxes[0]
    assert 0 <= b["x"] < b["x"] + b["w"] <= h["width"] and 0 <= b["y"] < b["y"] + b["h"] <= h["height"]
    assert b["x"] > h["width"] / 2, "Arabic sign text is right-aligned"
    assert h["indicator"] and "Tesseract" in h["method"]

    # nothing for the image without text; the scan is recorded in the audit log
    assert client.get(f"/api/texts/evidence/{ids['notext.png']}").json()["results"] == []
    log = client.get("/api/log", params={"limit": 200}).json()
    entries = log["items"] if isinstance(log, dict) else log
    assert any(e["action"] == "ocr.run" for e in entries)


@needs_ocr
def test_search_covers_posts_notes_and_entities(client: TestClient, open_case: dict, p5: Path) -> None:
    ids = _import(client, [p5 / "sign_en.png", p5 / "poster_mixed.jpg"])
    _scan(client, "ocr")
    r = client.post("/api/posts", json={"platform": "instagram", "text": "Lunch by the corniche #seaview @abu_salem",
                                        "new_account": {"platform": "instagram", "handle": "demo_account"}})
    assert r.status_code == 200, r.text
    post_id = r.json()["id"]
    assert client.patch(f"/api/evidence/{ids['sign_en.png']}", json={"notes": "Seen near the ferry terminal"}
                        ).status_code == 200

    post_hit = _hits(client, "corniche")
    assert [(h["kind"], h.get("post_id")) for h in post_hit] == [("post", post_id)]
    note_hit = _hits(client, "ferry")
    assert [(h["kind"], h.get("evidence_id")) for h in note_hit] == [("note", ids["sign_en.png"])]
    assert {h["kind"] for h in _hits(client, "corniche", kinds="ocr")} == set()

    ents = client.get("/api/texts/entities").json()["entities"]
    values = {k: {i["value"] for i in v["items"]} for k, v in ents.items()}
    assert "+44 20 7946 0958" in values["phone"]
    assert "www.harbourgate.example" in values["url"]
    assert "KSA 4821" in values["plate"] and "note" in ents["plate"]
    assert {"#goldsouq", "#seaview"} <= values["hashtag"]
    assert {"@trace_demo", "@abu_salem"} <= values["handle"]

    tags = client.get("/api/texts/tags").json()
    assert {"value": "seaview", "count": 1} in tags["hashtags"]
    assert {"value": "abu_salem", "count": 1} in tags["mentions"]

    # the second run has nothing to do; forcing reads everything again
    assert _scan(client, "ocr")["scanned"] == 0
    assert _scan(client, "ocr", force=True)["scanned"] == 2
    assert client.post("/api/log/verify").json()["ok"]


def test_normalisation_and_query_parsing() -> None:
    assert search.normalize("مَدْرَسَةُ") == search.normalize("مدرسه")
    assert search.normalize("أحمد إلى") == "احمد الي"
    assert search.normalize("Café ٢٠٢٤") == "cafe 2024"
    match, terms = search.parse_query('harbour "open daily" مدرسة')
    assert match == '"harbour"* AND "open daily" AND "مدرسه"*'
    assert terms == ["harbour", "open daily", "مدرسه"]
    segs = search.snippet("The HARBOUR Gate café", ["harb", "cafe"])
    assert [s["text"] for s in segs if s["hit"]] == ["HARBOUR", "café"]


@needs_yolo
def test_yolo_finds_car_and_cat(client: TestClient, open_case: dict, p5: Path) -> None:
    ids = _import(client, [p5 / "car.jpg", p5 / "cat.jpg", p5 / "sign_en.png"])
    res = _scan(client, "objects")
    assert res["scanned"] == 3 and res["found"] >= 2

    labels = {lb["label"]: lb for lb in client.get("/api/objects/labels", params={"min_conf": 0.5}).json()["labels"]}
    assert "car" in labels and "cat" in labels

    cars = client.get("/api/objects/items", params={"label": "car", "min_conf": 0.5}).json()["items"]
    assert ids["car.jpg"] in {i["evidence_id"] for i in cars}
    cats = client.get("/api/objects/items", params={"label": "cat", "min_conf": 0.5}).json()["items"]
    assert [i["evidence_id"] for i in cats] == [ids["cat.jpg"]]
    best = cats[0]["best"]
    assert best["confidence"] >= 0.5
    assert best["x"] >= 0 and best["x"] + best["w"] <= best["width"] + 0.5
    assert best["w"] * best["h"] > 0.3 * best["width"] * best["height"], "the cat fills most of the photo"

    car = client.get(f"/api/objects/evidence/{ids['car.jpg']}").json()
    main = max((d for d in car["detections"] if d["label"] == "car"), key=lambda d: d["w"] * d["h"])
    assert main["w"] > 0.7 * main["width"], "the red car spans most of the photo width"
    assert "YOLO11n" in car["method"]

    sim = client.get(f"/api/objects/similar/{ids['cat.jpg']}").json()
    assert sim["indicator"] and "pHash" in sim["method"]
    assert {i["evidence_id"] for i in sim["items"]} == {ids["car.jpg"], ids["sign_en.png"]}

    assert _scan(client, "objects")["scanned"] == 0
    log = client.get("/api/log", params={"limit": 200}).json()
    entries = log["items"] if isinstance(log, dict) else log
    assert any(e["action"] == "objects.run" for e in entries)


def test_settings_and_missing_tools(client: TestClient, open_case: dict) -> None:
    r = client.put("/api/texts/settings", json={"languages": ["klingon"]})
    assert r.status_code == 400 and "klingon" in r.text
    st = client.get("/api/texts/status").json()
    assert set(st) >= {"ready", "languages", "available_languages", "coverage"}
    ob = client.get("/api/objects/status").json()
    assert ob["model"]["labels"] == 80 and "coverage" in ob
