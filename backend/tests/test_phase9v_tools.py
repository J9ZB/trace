"""Phase 9V: flattening a reflection, lining two pictures up, naming a phone from its screenshot size."""

from __future__ import annotations

import io
from pathlib import Path

import cv2
import numpy as np
import pytest
from conftest import wait_job
from make_fixtures import mirror_ball, poster_wall, room_seen_from_a_ball
from PIL import Image

from app.services import compare, enhance, screens


@pytest.mark.parametrize(("shape", "reach"), [("ball", 1.0), ("eye", enhance.EYE)])
def test_a_reflection_is_flattened_the_right_way_round(shape: str, reach: float) -> None:
    photo = np.full((900, 1200, 3), 128, np.uint8)
    photo[150:750, 300:900] = mirror_ball(600, reach)
    step = {"op": "reflection", "x": 300 / 1200, "y": 150 / 900, "w": 600 / 1200, "h": 600 / 900, "shape": shape}

    def look(**kw: float) -> np.ndarray:
        r = enhance.apply_recipe(photo, enhance.validate_recipe([{**step, **kw}]))
        return r.image

    front = look(fov=90)
    side = front.shape[0]
    assert front.shape == (1200, 1200, 3)
    # the same view straight from the made-up room
    a, b = np.meshgrid((np.arange(side) + 0.5) / side * 2 - 1, (np.arange(side) + 0.5) / side * 2 - 1)
    d = np.stack([-a, b, np.ones_like(a)], -1)
    truth = room_seen_from_a_ball(d / np.linalg.norm(d, axis=-1, keepdims=True))
    error = np.abs(front.astype(np.float32) - truth).mean()
    assert error < 4
    mirrored = np.abs(front[:, ::-1].astype(np.float32) - truth).mean()
    assert mirrored > 5 * error  # so the check above really tells left from right

    lamp = look(fov=60, turn=90)[side // 2, side // 2].astype(int) if shape == "ball" else look(fov=60, turn=90)
    if shape == "ball":
        assert lamp[0] > 200 and lamp[1] < 80
    else:  # the front of an eye reflects a little more than what is before it: 90 degrees is near its edge
        red = (lamp[..., 0].astype(int) - lamp[..., 1]) > 120
        assert red.any()
    assert look(fov=60, turn=-90)[side // 2, side // 2].astype(int).max() < 80


def test_a_tiny_ball_is_refused() -> None:
    with pytest.raises(enhance.RecipeError, match="too small"):
        enhance.apply_recipe(np.zeros((100, 100, 3), np.uint8), enhance.validate_recipe(
            [{"op": "reflection", "x": 0.5, "y": 0.5, "w": 0.03, "h": 0.03}]))


def test_two_pictures_of_one_wall_line_up() -> None:
    a = poster_wall()
    h, w = a.shape[:2]
    # the same wall from somewhere else: B's corners land here on A
    corners = np.array([[150, 90], [1010, 40], [1100, 760], [90, 650]], np.float32)
    bw, bh = 900, 700
    to_b = cv2.getPerspectiveTransform(corners, np.array([[0, 0], [bw, 0], [bw, bh], [0, bh]], np.float32))
    b = np.clip(cv2.warpPerspective(a, to_b, (bw, bh)).astype(np.float32) * 0.8 + 12, 0, 255).astype(np.uint8)
    r = compare.line_up(a, b)
    assert r["found"] and r["confidence"] == "high"
    got = cv2.perspectiveTransform(np.array([[[0, 0], [1, 0], [1, 1], [0, 1]]], np.float64), np.array(r["matrix"]))[0]
    assert np.abs(got * (w, h) - corners).max() < 2  # pixels
    over = compare.draw(a, b, "difference", 0.5, r["matrix"])[200:600, 250:950]
    plain = compare.draw(a, b, "difference", 0.5, None)[200:600, 250:950]
    assert over.mean() < 0.7 * plain.mean()


def test_different_pictures_do_not_line_up() -> None:
    other = np.random.default_rng(9).integers(0, 255, (700, 900, 3), np.uint8)
    r = compare.line_up(poster_wall(), cv2.GaussianBlur(other, (9, 9), 0))
    assert not r["found"] and r["matrix"] is None


def test_what_is_drawn_is_what_was_chosen() -> None:
    a, b = np.full((100, 200, 3), 10, np.uint8), np.full((100, 200, 3), 110, np.uint8)
    across, down = compare.draw(a, b, "across", 0.25, None), compare.draw(a, b, "down", 0.25, None)
    assert across[50, 40, 0] == 10 and across[50, 60, 0] == 110
    assert down[20, 100, 0] == 10 and down[30, 100, 0] == 110
    assert compare.draw(a, b, "difference", 0, None)[5, 5, 0] == 100
    assert compare.draw(a, b, "blend", 0.25, None)[5, 5, 0] == 35
    assert compare.draw(a, b[:50], "side", 0, None).shape == (100, 200 + 4 + 200, 3)


def test_changes_are_marked_where_they_are() -> None:
    a = poster_wall(1200, 800)
    b = a.copy()
    b[300:380, 500:620] = (250, 250, 250) - b[300:380, 500:620] // 2
    img, share = compare.changes(a, b, 0.5, None)
    grey = np.ptp(img.astype(int), axis=2) < 3
    assert img.shape == a.shape
    assert (~grey[305:375, 505:615]).mean() > 0.8
    grey[290:390, 490:630] = True
    assert grey.all()
    assert 0.5 * 9600 / 960_000 < share < 1.3 * 9600 / 960_000
    assert (compare.draw(a, b, "changes", 0.5, None) == img).all()


def test_a_shift_and_other_light_are_not_changes() -> None:
    a = poster_wall(1200, 800)
    b = np.clip(np.roll(a, 1, 1).astype(int) + 12, 0, 255).astype(np.uint8)
    b = np.clip(b + np.random.default_rng(1).normal(0, 3, b.shape), 0, 255).astype(np.uint8)
    assert compare.changes(a, b, 0.5, None)[1] < 0.002
    assert compare.changes(a, a, 1, None)[1] == 0


def test_the_saved_picture_lies_where_the_screen_shows_it() -> None:
    a = np.zeros((400, 3200, 3), np.uint8)
    b = np.full((40, 80, 3), 255, np.uint8)  # enlarged ten times, in the middle: from 1200 to 2000
    row = compare.draw(a, b, "difference", 0, None)[200, :, 0]
    assert not row[:1195].any() and (row[1205:1995] > 250).all() and not row[2005:].any()
    assert abs(float(row.astype(float).sum()) / 255 - 800) < 1
    assert abs(float((row * np.arange(3200.0)).sum() / row.sum()) - 1599.5) < 0.1
    # lined up, the right half of "side by side" is B as it lies on A
    m = [[0.5, 0, 0.25], [0, 1, 0], [0, 0, 1]]
    side = compare.draw(a, b, "side", 0, m)[:, -3200:]
    assert (side == compare.draw(a, b, "difference", 0, m)).all()
    assert side[200, 1600, 0] == 255 and not side[200, 700].any()


def test_a_much_larger_picture_is_made_smaller_cleanly() -> None:
    fine = np.zeros((2000, 2000, 3), np.uint8)
    fine[:, ::2] = 255
    assert compare.draw(np.zeros((250, 250, 3), np.uint8), fine, "difference", 0, None)[5:-5, 5:-5].std() < 1


def _add(client, tmp_path: Path, name: str, img: np.ndarray, **save) -> int:  # noqa: ANN001, ANN003
    p = tmp_path / name
    Image.fromarray(img).save(p, **save)
    r = client.post("/api/evidence/import-paths", json={"paths": [str(p)]})
    job = wait_job(client, r.json())
    wait_job(client, {"id": job["result"]["analysis_job"]})
    return int(job["result"]["imported"][0]["id"])


def test_compare_over_the_api_keeps_a_record(client, open_case, tmp_path: Path) -> None:  # noqa: ANN001
    wall = poster_wall(600, 400)
    a = _add(client, tmp_path, "a.png", wall)
    b = _add(client, tmp_path, "b.png", np.ascontiguousarray(wall[30:380, 40:560]))
    r = client.post("/api/compare/line-up", json={"a": a, "b": b}).json()
    assert r["found"]
    want = {"a": a, "b": b, "mode": "across", "amount": 0.5, "matrix": r["matrix"]}
    e = client.post("/api/compare/export", json=want)
    assert e.status_code == 200
    shot = client.get(f"/api/compare/exports/{e.json()['name']}")
    assert Image.open(io.BytesIO(shot.content)).size == (600, 400)
    assert Image.open(io.BytesIO(client.get(f"/api/compare/picture/{b}").content)).size == (520, 350)
    log = client.get(f"/api/evidence/{a}/detail").json()["audit"]
    assert log[-1]["action"] == "compare.export" and log[-1]["details"]["b"]["id"] == b
    assert client.post("/api/compare/line-up", json={"a": a, "b": 9999}).status_code == 422
    bad = {"a": a, "b": b, "mode": "across", "matrix": [[1]]}
    assert client.post("/api/compare/export", json=bad).status_code == 422
    assert client.get("/api/compare/exports/..%2Fcase.db").status_code == 404


def test_the_table_of_screens_is_sound() -> None:
    t = screens.table()
    assert len(t) > 90 and all(300 > w > 200 or w >= 300 for w, _ in t)
    names = [(k, d.maker, d.name, d.zoomed) for k, ds in t.items() for d in ds]
    assert len(names) == len(set(names))
    assert all(n.strip(" ,;*~") == n and n.count("(") == n.count(")") for _, _, n, _ in names)


def test_a_screenshot_names_the_phone(client, open_case, tmp_path: Path) -> None:  # noqa: ANN001
    m = screens.match(1179, 2556)
    assert m and m["confidence"] == "high" and m["groups"][0]["names"] == ["14 Pro", "15", "15 Pro", "16"]
    assert screens.match(2556, 1179)["why"] == ["Held sideways."]  # type: ignore[index]
    assert screens.match(1080, 1920)["confidence"] == "low"  # type: ignore[index]
    assert screens.match(1080, 2340)["confidence"] == "low"  # type: ignore[index]
    assert screens.match(1179, 2556, {"make": "Apple", "model": "iPhone 15"}) is None  # a photo, not a screenshot
    assert screens.match(1000, 2000) is None
    pc = {"name": "Screenshot 2026-12-24 101500.png"}
    assert screens.match(1920, 1080, pc) is None
    assert screens.match(1080, 1920, pc)["confidence"] == "low"  # type: ignore[index]
    assert screens.match(1080, 2340, pc)["confidence"] == "low"  # type: ignore[index]
    assert screens.match(1080, 2340, {"comment": "Screenshot"})["confidence"] == "medium"  # type: ignore[index]
    i = _add(client, tmp_path, "chat.png", np.zeros((2868, 1320, 3), np.uint8))
    assert client.get(f"/api/evidence/{i}/detail").json()["screen"]["groups"][0]["maker"] == "iPhone"
