"""Phase 4 acceptance: viewer, enhancement, forensic image views, frame extraction.

SPEC: "each filter output deterministic vs. golden hashes; ELA on a spliced fixture highlights the splice region."
Golden hashes are of the decoded output pixels (shape + bytes), so PNG compression details do not matter.
Regenerate them after an intentional change with:  $env:TRACE_UPDATE_GOLDEN=1; pytest tests/test_phase4_acceptance.py
"""

from __future__ import annotations

import json
import os
import stat
from pathlib import Path

import cv2
import make_fixtures
import numpy as np
import pytest
from conftest import wait_job
from fastapi.testclient import TestClient

from app.services import enhance

GOLDEN = Path(__file__).parent / "golden" / "phase4_filters.json"

# every op at its defaults, plus parameter variants and a stacked recipe
CASES: dict[str, list[dict]] = {spec["op"]: [{"op": spec["op"]}] for spec in enhance.ops_schema()}
CASES.update({
    "edges_sobel": [{"op": "edges", "method": "sobel", "ksize": 5}],
    "edges_laplacian": [{"op": "edges", "method": "laplacian"}],
    "denoise_nlmeans": [{"op": "denoise", "method": "nlmeans", "strength": 8}],
    "denoise_bilateral": [{"op": "denoise", "method": "bilateral", "strength": 10}],
    "denoise_gaussian": [{"op": "denoise", "method": "gaussian", "strength": 10}],
    "channel_hue": [{"op": "channel", "channel": "hue"}],
    "channel_lab_b": [{"op": "channel", "channel": "lab_b"}],
    "levels_gamma": [{"op": "levels", "black": 20, "white": 230, "gamma": 1.6}],
    "ela_q75": [{"op": "ela", "quality": 75, "scale": 10}],
    "perspective_skew": [{"op": "perspective", "points": [[0.05, 0.1], [0.9, 0.02], [0.97, 0.95], [0.1, 0.85]]}],
    "stack": [{"op": "crop", "x": 0.1, "y": 0.2, "w": 0.6, "h": 0.5}, {"op": "clahe", "clip": 3},
              {"op": "unsharp", "sigma": 1.5, "amount": 1.2}, {"op": "rotate", "angle": "270"}],
})


@pytest.fixture(scope="module")
def p4(tmp_path_factory: pytest.TempPathFactory) -> Path:
    out = tmp_path_factory.mktemp("p4") / "phase4"
    make_fixtures.make_phase4(out)
    return out


def _run_cases(base: np.ndarray) -> dict[str, str]:
    return {name: enhance.pixel_sha256(enhance.apply_recipe(base, enhance.validate_recipe(r)).image)
            for name, r in CASES.items()}


def test_filters_are_deterministic_and_match_golden(p4: Path) -> None:
    base, _info = enhance.load_rgb(p4 / "filters_base.png")
    first = _run_cases(base)
    assert _run_cases(base) == first, "same input + same recipe must give the same pixels"
    record = {"opencv": enhance.tool_versions()["opencv"], "enhance_version": enhance.ENHANCE_VERSION,
              "fixture_pixels": enhance.pixel_sha256(base), "cases": first}
    if os.environ.get("TRACE_UPDATE_GOLDEN") or not GOLDEN.exists():
        GOLDEN.parent.mkdir(parents=True, exist_ok=True)
        GOLDEN.write_text(json.dumps(record, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    golden = json.loads(GOLDEN.read_text(encoding="utf-8"))
    assert golden["fixture_pixels"] == record["fixture_pixels"], "the filter fixture itself changed"
    assert golden["opencv"] == record["opencv"], "golden hashes were made with another OpenCV version"
    assert set(golden["cases"]) == set(first), "the list of filters changed: regenerate the golden file"
    wrong = {k: (golden["cases"][k][:12], v[:12]) for k, v in first.items() if golden["cases"][k] != v}
    assert not wrong, f"filter output differs from golden: {wrong}"
    # every op is covered, and none is a no-op on this image (levels at 0 / 255 / gamma 1 is the identity on purpose)
    assert {s["op"] for s in enhance.ops_schema()} <= set(first)
    assert first["levels"] == enhance.pixel_sha256(base)
    assert enhance.pixel_sha256(base) not in {v for k, v in first.items() if k != "levels"}


def _import(client: TestClient, paths: list[Path]) -> list[dict]:
    r = client.post("/api/evidence/import-paths", json={"paths": [str(p) for p in paths]})
    rep = wait_job(client, r.json())["result"]
    if rep.get("analysis_job"):
        wait_job(client, {"id": rep["analysis_job"]})
    return rep["imported"]


def _decode(png: bytes) -> np.ndarray:
    return enhance.decode_png(png)


def test_ela_highlights_the_splice(client: TestClient, open_case: dict, p4: Path) -> None:
    man = json.loads((p4 / "manifest.json").read_text())
    (item,) = _import(client, [p4 / "spliced.jpg"])
    r = client.get(f"/api/viewer/{item['id']}/render", params={"recipe": json.dumps([{"op": "ela"}])})
    assert r.status_code == 200, r.text
    report = json.loads(r.headers["X-Trace-Report"])
    step = report["steps"][0]
    assert step["indicator"] is True and "JPEG" in step["method"]
    ela = _decode(r.content).max(axis=2).astype(np.float32)
    x, y, w, h = man["spliced"]["box"]
    inside = np.zeros(ela.shape, bool)
    inside[y:y + h, x:x + w] = True
    ratio = ela[inside].mean() / max(ela[~inside].mean(), 1e-6)
    assert ratio > 3, f"splice should stand out in ELA (ratio {ratio:.2f})"
    # the brightest area, smoothed and thresholded, is the pasted rectangle
    smooth = cv2.blur(ela, (15, 15))
    mask = (smooth > np.percentile(smooth, 94)).astype(np.uint8)
    n, labels, stats, _ = cv2.connectedComponentsWithStats(mask)
    big = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
    bx, by, bw, bh = (int(v) for v in stats[big, :4])
    ix = max(0, min(bx + bw, x + w) - max(bx, x))
    iy = max(0, min(by + bh, y + h) - max(by, y))
    iou = ix * iy / (bw * bh + w * h - ix * iy)
    assert iou > 0.5, f"brightest ELA region {bx, by, bw, bh} should match the splice {x, y, w, h} (IoU {iou:.2f})"


def test_clone_detection_links_the_copied_regions(client: TestClient, open_case: dict, p4: Path) -> None:
    man = json.loads((p4 / "manifest.json").read_text())
    img, _ = enhance.load_rgb(p4 / "clone.png")
    res = enhance.apply_recipe(img, enhance.validate_recipe([{"op": "clone"}]))
    st = res.report["steps"][0]
    assert st["indicator"] is True and st["pairs"] >= 20

    def inside(px: float, py: float, b: list[int]) -> bool:
        return b[0] <= px < b[0] + b[2] and b[1] <= py < b[1] + b[3]

    s, c = man["clone"]["source_box"], man["clone"]["copy_box"]
    hits = sum(1 for x0, y0, x1, y1 in st["sample_pairs"]
               if (inside(x0, y0, s) and inside(x1, y1, c)) or (inside(x0, y0, c) and inside(x1, y1, s)))
    assert hits / len(st["sample_pairs"]) > 0.9


def test_video_frames_are_exact_and_grabbed_as_derived(client: TestClient, open_case: dict, p4: Path) -> None:
    (item,) = _import(client, [p4 / "frames.mp4"])
    eid = item["id"]
    info = client.get(f"/api/viewer/{eid}/info").json()
    assert info["video"]["count"] == 90 and abs(info["video"]["fps"] - 30) < 1e-3 and info["video"]["cfr"]
    assert "times" not in info["video"]  # constant frame rate: n / fps
    for n in (0, 1, 37, 89):
        r = client.get(f"/api/viewer/{eid}/render", params={"frame": n})
        assert r.status_code == 200
        assert make_fixtures.read_frame_code(_decode(r.content)) == n
    assert client.get(f"/api/viewer/{eid}/render", params={"frame": 90}).status_code == 400
    # frame strip thumbnail
    th = _decode(client.get(f"/api/viewer/{eid}/frame/45", params={"max_side": 160}).content)
    assert th.shape[1] == 160
    # grab frame 37 -> derived "frame" with no recipe
    r = client.post(f"/api/viewer/{eid}/derived", json={"frame": 37})
    assert r.status_code == 200, r.text
    d = r.json()["derived"]
    assert d["kind"] == "frame" and d["frame_index"] == 37 and abs(d["frame_time"] - 37 / 30) < 1e-3
    f = client.get(f"/api/viewer/derived/{d['id']}/file")
    assert make_fixtures.read_frame_code(_decode(f.content)) == 37
    # a processed version of another frame keeps the frame number in its record
    r = client.post(f"/api/viewer/{eid}/derived", json={"frame": 10, "recipe": [{"op": "invert"}]})
    v = r.json()["derived"]
    assert v["kind"] == "version" and v["frame_index"] == 10
    assert make_fixtures.read_frame_code(255 - _decode(client.get(f"/api/viewer/derived/{v['id']}/file").content)) == 10
    log = client.get("/api/log", params={"action": "derived.create"}).json()
    assert {e["target_id"] for e in log["items"]} >= {str(d["id"]), str(v["id"])}


def test_saved_version_is_hashed_reproducible_and_audited(client: TestClient, open_case: dict, p4: Path) -> None:
    (item,) = _import(client, [p4 / "filters_base.png"])
    eid = item["id"]
    case_root = Path(open_case["path"])
    original = case_root / client.get(f"/api/evidence/{eid}").json()["stored_path"]
    before = original.read_bytes()
    recipe = CASES["stack"]
    r = client.post(f"/api/viewer/{eid}/derived", json={"recipe": recipe, "label": "Crop + CLAHE"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["created"] is True
    d = body["derived"]
    golden = json.loads(GOLDEN.read_text(encoding="utf-8"))["cases"]
    assert d["pixel_sha256"] == golden["stack"], "API path must give the same pixels as the golden run"
    assert d["recipe"][0]["op"] == "crop" and d["recipe"][1]["tile"] == 8  # defaults filled in and recorded
    assert d["tool_versions"]["opencv"] == enhance.tool_versions()["opencv"]
    stored = case_root / d["stored_path"]
    assert stored.parent.name == "versions" and not os.access(stored, os.W_OK)
    import hashlib
    assert hashlib.sha256(stored.read_bytes()).hexdigest() == d["sha256"]
    # same pixels again -> the existing record, not a duplicate
    again = client.post(f"/api/viewer/{eid}/derived", json={"recipe": recipe}).json()
    assert again["created"] is False and again["derived"]["id"] == d["id"]
    assert [x["id"] for x in client.get(f"/api/viewer/{eid}/derived").json()] == [d["id"]]
    # verify: file hash + recipe reproduces the pixels from the original
    v = client.post(f"/api/viewer/derived/{d['id']}/verify").json()
    assert v["ok"] and v["file_ok"] and v["reproduced"] and v["parent_ok"]
    # tamper with the stored version -> verify says so
    os.chmod(stored, stat.S_IWRITE | stat.S_IREAD)
    stored.write_bytes(stored.read_bytes()[:-8] + b"tampered")
    v2 = client.post(f"/api/viewer/derived/{d['id']}/verify").json()
    assert not v2["ok"] and not v2["file_ok"] and v2["reproduced"]
    # export of the current view -> exports/, hashed, audited
    ex = client.post(f"/api/viewer/{eid}/export", json={"recipe": [{"op": "ela"}]}).json()
    exp = client.get(ex["url"])
    assert exp.status_code == 200 and hashlib.sha256(exp.content).hexdigest() == ex["sha256"]
    actions = [e["action"] for e in client.get("/api/log", params={"limit": 200}).json()["items"]]
    assert {"derived.create", "derived.verify", "viewer.export"} <= set(actions)
    # an image with no adjustments is not saved again (the original is already in the case)
    assert client.post(f"/api/viewer/{eid}/derived", json={"recipe": []}).status_code == 400
    # the original was never touched
    assert original.read_bytes() == before
    assert client.post("/api/log/verify").json()["ok"]


def test_bad_recipes_are_refused_with_the_step_named(client: TestClient, open_case: dict, p4: Path) -> None:
    (item,) = _import(client, [p4 / "clone.png"])
    eid = item["id"]
    r = client.get(f"/api/viewer/{eid}/render", params={"recipe": json.dumps([{"op": "ai_upscale"}])})
    assert r.status_code == 400 and "Step 1" in r.json()["detail"]
    r = client.get(f"/api/viewer/{eid}/render",
                   params={"recipe": json.dumps([{"op": "invert"}, {"op": "clahe", "clip": 999}])})
    assert r.status_code == 400 and "Step 2" in r.json()["detail"] and "Clip limit" in r.json()["detail"]
    r = client.get(f"/api/viewer/{eid}/render", params={"recipe": "{not json"})
    assert r.status_code == 400


def test_viewport_interpolation_maps_pixels_exactly(client: TestClient, open_case: dict, p4: Path) -> None:
    (item,) = _import(client, [p4 / "filters_base.png"])
    eid = item["id"]
    src, _ = enhance.load_rgb(p4 / "filters_base.png")
    # nearest at 4x from (100, 50): every source pixel becomes a 4x4 block, aligned with the canvas convention
    r = client.get(f"/api/viewer/{eid}/view",
                   params={"x0": 100, "y0": 50, "scale": 4, "w": 80, "h": 40, "interp": "nearest"})
    out = _decode(r.content)
    expect = np.repeat(np.repeat(src[50:60, 100:120], 4, axis=0), 4, axis=1)
    assert np.array_equal(out, expect)
    # the smooth interpolations differ from nearest but keep the same colours on average (nothing invented)
    for interp in ("bilinear", "bicubic", "lanczos"):
        o = _decode(client.get(f"/api/viewer/{eid}/view", params={
            "x0": 100, "y0": 50, "scale": 4, "w": 80, "h": 40, "interp": interp}).content)
        assert o.shape == expect.shape and not np.array_equal(o, expect)
        assert abs(float(o.mean()) - float(expect.mean())) < 3
    assert client.get(f"/api/viewer/{eid}/view", params={
        "x0": 0, "y0": 0, "scale": 2, "w": 10, "h": 10, "interp": "ai"}).status_code == 422


def test_ops_schema_and_reveal(client: TestClient, open_case: dict, p4: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    schema = client.get("/api/viewer/ops").json()
    ops = {o["op"]: o for o in schema["ops"]}
    assert {"ela", "noise", "jpeg_ghost", "clone", "gradient"} <= {k for k, o in ops.items() if o["indicator"]}
    assert all(o["method"] for o in ops.values() if o["indicator"])
    assert schema["interpolations"] == ["nearest", "bilinear", "bicubic", "lanczos"]
    monkeypatch.setenv("TRACE_NO_REVEAL", "1")
    (item,) = _import(client, [p4 / "clone.png"])
    r = client.post("/api/viewer/reveal", json={"evidence_id": item["id"]}).json()
    assert Path(r["path"]).is_file() and "originals" in r["path"]
