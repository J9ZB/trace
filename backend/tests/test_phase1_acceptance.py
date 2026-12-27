"""Phase 1 acceptance tests (SPEC.md section 15): metadata, duplicates, durations, report.csv."""

from __future__ import annotations

import csv
import io
import shutil
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

import make_fixtures
import pytest
from conftest import wait_job
from fastapi.testclient import TestClient

# Pinned: report.csv columns must never be reordered or renamed (append-only).
EXPECTED_COLUMNS = [
    "evidence_id", "original_name", "kind", "mime", "size", "sha256", "md5", "imported_at", "source",
    "capture_time_utc", "capture_time_source", "capture_time_weak", "tz_offset",
    "gps_lat", "gps_lon", "gps_alt", "gps_source", "make", "model", "software",
    "width", "height", "duration", "fps", "codec", "bitrate", "audio_codec", "audio_channels", "sample_rate",
    "rotation", "encoder", "keyframes",
    "has_exif", "metadata_stripped", "jpeg_quality", "thumb_mismatch", "thumb_distance",
    "duplicate_groups", "analysed_at", "analysis_errors",
]


@pytest.fixture(scope="session")
def phase1_dir(tmp_path_factory: pytest.TempPathFactory) -> Path:
    d = tmp_path_factory.mktemp("fx") / "phase1"
    man = make_fixtures.make_phase1(d)
    if not man["ffmpeg"]:
        pytest.skip("ffmpeg is required for the Phase 1 video fixtures")
    return d


@pytest.fixture
def analysed(client: TestClient, open_case: dict, phase1_dir: Path, tmp_path: Path) -> dict[str, Any]:
    # copy so the session fixture's mtimes are irrelevant and our originals stay untouched
    src = tmp_path / "in"
    shutil.copytree(phase1_dir, src)
    (src / "manifest.json").unlink()
    r = client.post("/api/evidence/import-paths", json={"paths": [str(src)]})
    job = wait_job(client, r.json())
    assert job["status"] == "done", job
    assert job["result"]["counts"]["imported"] == 20
    a = wait_job(client, {"id": job["result"]["analysis_job"]})
    assert a["status"] == "done", a
    assert a["result"]["tool_problems"] == [], a["result"]
    assert a["result"]["errors"] == {}, a["result"]["errors"]
    items = client.get("/api/evidence", params={"limit": 1000}).json()["items"]
    import json

    manifest = json.loads((phase1_dir / "manifest.json").read_text())["files"]
    return {"by_name": {i["original_name"]: i for i in items}, "manifest": manifest, "job": a}


def _detail(client: TestClient, eid: int) -> dict[str, Any]:
    return client.get(f"/api/evidence/{eid}/detail").json()


def test_gps_read_back_within_1e6(client, analysed):
    by, man = analysed["by_name"], analysed["manifest"]
    for name in ("gps_riyadh.jpg", "gps_manama.jpg", "gps_lima.jpg"):
        lat, lon, alt = man[name]["gps"]
        it = by[name]
        assert abs(it["gps_lat"] - lat) < 1e-6, (name, it["gps_lat"], lat)
        assert abs(it["gps_lon"] - lon) < 1e-6, (name, it["gps_lon"], lon)
        md = _detail(client, it["id"])["metadata"]
        assert md["gps_source"] == "EXIF GPS" and abs(md["gps_alt"] - alt) < 0.01
    # video location atom (ISO 6709, 4 decimals in the fixture)
    v = by["video_a.mp4"]
    assert abs(v["gps_lat"] - 26.2235) < 1e-4 and abs(v["gps_lon"] - 50.5876) < 1e-4
    for name in ("stripped_q75.jpg", "distinct_70.jpg", "video_b.mp4", "hum_50hz.wav"):
        assert by[name]["gps_lat"] is None
    gps = client.get("/api/analysis/gps").json()
    assert {p["original_name"] for p in gps} == {"gps_riyadh.jpg", "gps_manama.jpg", "gps_lima.jpg", "video_a.mp4"}
    # the same places as files for Excel and Google Earth
    table = client.get("/api/analysis/locations.csv").content.decode("utf-8-sig").splitlines()
    assert len(table) == 5 and table[0].startswith("evidence_id,original_name,kind,lat,lon")
    marks = ET.fromstring(client.get("/api/analysis/locations.kml").content).iter("{http://www.opengis.net/kml/2.2}Placemark")
    ns = "{http://www.opengis.net/kml/2.2}"
    found = {m.findtext(f"{ns}name"): m.findtext(f"{ns}Point/{ns}coordinates") for m in marks}
    lon, lat = map(float, (found["gps_lima.jpg"] or "").split(","))
    assert abs(lat - man["gps_lima.jpg"]["gps"][0]) < 1e-6 and abs(lon - man["gps_lima.jpg"]["gps"][1]) < 1e-6
    assert set(found) == {p["original_name"] for p in gps}
    assert client.get("/api/analysis/locations.txt").status_code == 404


def test_capture_time_resolution_order(client, analysed):
    by, man = analysed["by_name"], analysed["manifest"]
    for name in ("gps_riyadh.jpg", "gps_lima.jpg"):
        md = _detail(client, by[name]["id"])["metadata"]
        assert md["capture_time_utc"] == man[name]["capture_utc"]
        assert md["capture_time_source"] == "EXIF DateTimeOriginal + OffsetTimeOriginal"
    # no offset in EXIF → case timezone (Asia/Riyadh, UTC+3) assumed and said so
    md = _detail(client, by["exif_no_offset.jpg"]["id"])["metadata"]
    assert md["capture_time_utc"] == "2024-05-05T17:00:00Z"
    assert "project timezone Asia/Riyadh assumed" in md["capture_time_source"]
    # video: ffprobe creation_time
    md = _detail(client, by["video_a.mp4"]["id"])["metadata"]
    assert md["capture_time_utc"] == "2024-05-02T08:30:00Z" and md["capture_time_source"].startswith("ffprobe")
    # nothing in the file → source mtime, flagged weak
    md = _detail(client, by["stripped_q75.jpg"]["id"])["metadata"]
    assert md["capture_time_weak"] is True and md["capture_time_source"].startswith("Source file modified")
    assert md["capture_time_utc"] == by["stripped_q75.jpg"]["source_mtime"]


def test_durations_and_video_stats(client, analysed):
    by, man = analysed["by_name"], analysed["manifest"]
    vids = {r["original_name"]: r for r in client.get("/api/analysis/videos").json()}
    for name in ("video_a.mp4", "video_a_small.mp4", "video_b.mp4"):
        exp = man[name]
        r = vids[name]
        assert abs(r["duration"] - exp["duration"]) <= 0.05, (name, r["duration"])
        assert abs(r["fps"] - exp["fps"]) < 0.01
        assert (r["width"], r["height"]) == (exp["width"], exp["height"])
        assert r["codec"] == "h264" and r["audio_codec"] == "aac"
        assert r["keyframes"] and r["keyframes"] >= exp["duration"]  # GOP = 1 s in the fixture
    wav = _detail(client, by["hum_50hz.wav"]["id"])["metadata"]
    assert abs(wav["duration"] - 10.0) <= 0.05 and wav["sample_rate"] == 44100
    s = client.get("/api/analysis/summary").json()
    assert abs(s["video_duration"] - 14.0) <= 0.15
    assert s["images"] == {"total": 16, "analysed": 16} and s["videos"] == {"total": 3, "analysed": 3}
    assert s["audio"] == 1 and s["gps_tagged"] == 4 and s["coverage"]["pending"] == 0
    # weak file-modified times (fixtures written today) do not stretch the capture range
    assert s["date_range"][0].startswith("2024-04-20T23:45") and s["date_range"][1].startswith("2024-05-06")


def test_near_duplicates_clustered_distinct_not(client, analysed):
    by = analysed["by_name"]
    ids = {n: i["id"] for n, i in by.items()}
    res = client.get("/api/analysis/duplicates").json()
    assert res["threshold"] == 8
    sets = {c["method"]: [] for c in res["clusters"]}
    for c in res["clusters"]:
        sets[c["method"]].append({m["evidence_id"] for m in c["members"]})

    scene50 = {ids["near_dup_original.jpg"], ids["near_dup_resized_q60.jpg"], ids["near_dup_crop_q70.jpg"]}
    pixels60 = {ids["same_pixels_1.png"], ids["same_pixels_2.png"]}
    assert scene50 in sets["phash"]
    assert pixels60 in sets["pixels"]
    # a pixel-identical pair is reported once, not again as a perceptual cluster
    assert not any(pixels60 <= m for m in sets.get("phash", []))
    assert {ids["video_a.mp4"], ids["video_a_small.mp4"]} in sets["video_keyframes"]
    clustered = set().union(*[s for v in sets.values() for s in v])
    for name in ("distinct_70.jpg", "distinct_71.jpg", "distinct_72.jpg", "gps_riyadh.jpg", "video_b.mp4",
                 "stripped_q75.jpg", "thumb_match.jpg"):
        assert ids[name] not in clustered, name
    # the reference member is the largest image, distances are reported
    c50 = next(c for c in res["clusters"] if {m["evidence_id"] for m in c["members"]} == scene50)
    assert c50["reference_id"] == ids["near_dup_original.jpg"]
    assert all(m["distance"] <= 8 for m in c50["members"])
    # threshold slider: 0 bits leaves only identical hashes
    strict = client.get("/api/analysis/duplicates", params={"threshold": 0}).json()
    assert not any({m["evidence_id"] for m in c["members"]} == scene50 for c in strict["clusters"])


def test_image_indicators(client, analysed):
    by, man = analysed["by_name"], analysed["manifest"]
    rows = {r["original_name"]: r for r in client.get("/api/analysis/images").json()}
    for name, exp in man.items():
        if exp.get("quality"):
            assert abs(rows[name]["jpeg_quality"] - exp["quality"]) <= 2, (name, rows[name]["jpeg_quality"])
    assert rows["stripped_q75.jpg"]["metadata_stripped"] is True and rows["stripped_q75.jpg"]["has_exif"] is False
    assert rows["gps_riyadh.jpg"]["metadata_stripped"] is False
    assert rows["same_pixels_1.png"]["metadata_stripped"] is False  # PNGs without EXIF are normal
    assert rows["thumb_mismatch.jpg"]["thumb_mismatch"] is True
    assert rows["thumb_match.jpg"]["thumb_mismatch"] is False
    assert rows["gps_riyadh.jpg"]["make"] == "TraceCam" and rows["gps_riyadh.jpg"]["model"] == "Synth 1"
    d = _detail(client, by["gps_riyadh.jpg"]["id"])
    assert d["metadata"]["exiftool"]["ExifIFD:DateTimeOriginal"] == "2024:05:01 13:00:00"
    assert d["has_thumb"] and client.get(f"/api/evidence/{by['gps_riyadh.jpg']['id']}/thumb").status_code == 200
    assert d["audit"][0]["action"] == "evidence.import"
    assert len(_detail(client, by["video_a.mp4"]["id"])["hashes"]) >= 4  # sampled keyframe hashes


def test_report_csv_columns_stable_and_summary(client, analysed, open_case):
    r = client.get("/api/analysis/files/report.csv")
    assert r.status_code == 200
    text = r.content.decode("utf-8-sig")
    reader = csv.DictReader(io.StringIO(text))
    assert reader.fieldnames == EXPECTED_COLUMNS
    rows = list(reader)
    assert len(rows) == 20
    riyadh = next(x for x in rows if x["original_name"] == "gps_riyadh.jpg")
    assert float(riyadh["gps_lat"]) == pytest.approx(24.7136, abs=1e-6)
    assert "phash#" in next(x for x in rows if x["original_name"] == "near_dup_original.jpg")["duplicate_groups"]
    md = client.get("/api/analysis/files/summary.md").text
    assert "# Analysis summary — Test Case" in md and "Items with GPS: 4" in md
    assert "Indicators are heuristics" in md
    assert (Path(open_case["path"]) / "exports" / "report.csv").exists()
    actions = [i["action"] for i in client.get("/api/log", params={"limit": 50}).json()["items"]]
    assert "analysis.run" in actions and "report.generate" in actions
    images_csv = client.get("/api/analysis/images.csv")
    assert images_csv.status_code == 200 and "jpeg_quality" in images_csv.text.splitlines()[0]


def test_library_filters_and_sort(client, analysed):
    r = client.get("/api/evidence", params={"has_gps": True}).json()
    assert r["total"] == 4
    r = client.get("/api/evidence", params={"kind": "video", "sort": "captured"}).json()
    names = [i["original_name"] for i in r["items"]]
    assert names[:2] == ["video_a.mp4", "video_b.mp4"]  # 2024-05-02, 2024-05-04; small copy has no time → last
    r = client.get("/api/evidence", params={"q": "TraceCam"}).json()
    assert r["total"] >= 5
    assert client.get("/api/evidence", params={"analysed": False}).json()["total"] == 0


def test_missing_exiftool_is_reported_not_faked(client, open_case, phase1_dir, monkeypatch):
    from app.services import prereqs

    real = prereqs.find_tool
    monkeypatch.setattr(prereqs, "find_tool", lambda n: None if n == "exiftool" else real(n))
    r = client.post("/api/evidence/import-paths", json={"paths": [str(phase1_dir / "gps_riyadh.jpg")]})
    job = wait_job(client, r.json())
    a = wait_job(client, {"id": job["result"]["analysis_job"]})
    assert a["status"] == "done"
    assert any("exiftool not found" in p and "winget install" in p for p in a["result"]["tool_problems"])
    item = client.get("/api/evidence").json()["items"][0]
    assert item["gps_lat"] is None  # no fabricated values
    assert item["width"] == 640  # Pillow still measured the image


def test_a_file_exiftool_cannot_read_does_not_cost_the_photos_their_metadata(client, open_case, phase1_dir, tmp_path):
    model = tmp_path / "in" / "صورة house.obj"  # ExifTool ends with an error code for it
    model.parent.mkdir()
    model.write_text("v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n", encoding="utf-8")
    unknown = tmp_path / "in" / "house.glb"
    unknown.write_bytes(b"glTF\x02\x00\x00\x00\x0c\x00\x00\x00")
    photo = tmp_path / "in" / "صورة.jpg"
    shutil.copy2(phase1_dir / "gps_riyadh.jpg", photo)
    r = client.post("/api/evidence/import-paths", json={"paths": [str(model), str(unknown), str(photo)]})
    a = wait_job(client, {"id": wait_job(client, r.json())["result"]["analysis_job"]})
    assert a["result"]["tool_problems"] == []
    got = next(i for i in client.get("/api/evidence").json()["items"] if i["original_name"] == photo.name)
    assert got["gps_lat"] is not None


def test_a_missing_file_does_not_shift_metadata_to_its_neighbour(phase1_dir, tmp_path):
    from app.services import tools

    photo = phase1_dir / "gps_riyadh.jpg"
    found = tools.exiftool_batch([tmp_path / "gone.jpg", photo])
    assert list(found) == [str(photo)]
    assert Path(found[str(photo)]["SourceFile"]).name == photo.name
