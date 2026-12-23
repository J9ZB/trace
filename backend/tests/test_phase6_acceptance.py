"""Phase 6 acceptance (backend half): the board persists, is audited, refuses bad batches, and exports real files."""

from __future__ import annotations

import base64
import io
import json
from pathlib import Path

import make_fixtures
import pytest
from conftest import wait_job
from fastapi.testclient import TestClient
from PIL import Image


def card(cid: str, typ: str = "note", ref: int | None = None, x: float = 0, y: float = 0, **data: object) -> dict:
    return {"id": cid, "type": typ, "ref_id": ref, "x": x, "y": y, "w": 220, "h": 180, "data": data}


def edge(eid: str, a: str, b: str, **kw: object) -> dict:
    return {"id": eid, "source_card": a, "target_card": b, "label": "same place", "relation": "place",
            "color": "#f59e0b", "style": "dashed", **kw}


def save(client: TestClient, rev: int, upsert: dict | None = None, remove: dict | None = None,
         status: int = 200) -> dict:
    case = client.get("/api/board").json()["case"]
    r = client.post("/api/board/changes", json={"case": case, "revision": rev,
                                                "upsert": upsert or {}, "remove": remove or {}})
    assert r.status_code == status, r.text
    return r.json()


def audit(client: TestClient) -> list[dict]:
    from app.core.case import current_case

    ctx = current_case()
    assert ctx
    return [json.loads(ln) for ln in ctx.audit_jsonl.read_text(encoding="utf-8").splitlines()]


def details(entry: dict) -> dict:
    d = entry.get("details", entry.get("details_json"))
    return json.loads(d) if isinstance(d, str) else d


@pytest.fixture
def items(client: TestClient, open_case: dict, tmp_path: Path) -> dict[str, int]:
    make_fixtures.make_phase6(tmp_path / "p6")
    r = client.post("/api/evidence/import-paths", json={"paths": [str(tmp_path / "p6")]})
    wait_job(client, r.json())
    rows = client.get("/api/evidence").json()["items"]
    return {e["original_name"]: e["id"] for e in rows}


def test_fixture_models_detected(client: TestClient, items: dict[str, int]) -> None:
    kinds = {e["original_name"]: e["kind"] for e in client.get("/api/evidence").json()["items"]}
    assert {k for k, v in kinds.items() if v == "model3d"} == {"house.obj", "house.ply", "house.glb"}


def test_create_move_group_connect_delete_persist(client: TestClient, items: dict[str, int]) -> None:
    img = items["scene_day.png"]
    r = save(client, 0, {"cards": [card("a", "media", img), card("b", x=400, text="**hi**"),
                                   card("c", "text", text="T")],
                         "groups": [{"id": "g", "name": "Clues", "color": "#2dd4bf", "card_ids": ["a", "b"]}],
                         "edges": [edge("e", "a", "b"), edge("e2", "b", "c")]})
    assert r["revision"] == 1 and r["info"]["a"]["name"] == "scene_day.png"
    # reopen the case: everything is read back from disk
    path = client.get("/api/cases/current").json()["path"]
    client.post("/api/cases/close")
    assert client.post("/api/cases/open", json={"path": path}).status_code == 200
    b = client.get("/api/board").json()
    assert {c["id"] for c in b["cards"]} == {"a", "b", "c"} and b["groups"][0]["card_ids"] == ["a", "b"]
    assert {e["id"]: (e["style"], e["color"]) for e in b["edges"]}["e"] == ("dashed", "#f59e0b")

    moved = card("b", x=512.5, y=-40, text="**hi**")
    save(client, 1, {"cards": [moved]})
    last = audit(client)[-1]
    assert last["action"] == "board.update"
    assert details(last)["cards_changed"] == [{"id": "b", "type": "note", "x": {"from": 400, "to": 512.5},
                                               "y": {"from": 0, "to": -40}}]
    # deleting a card takes its threads and its place in the group with it, and the log keeps what it said
    save(client, 2, remove={"cards": ["b"]})
    b = client.get("/api/board").json()
    assert [c["id"] for c in b["cards"]] == ["a", "c"] and b["edges"] == [] and b["groups"][0]["card_ids"] == ["a"]
    d = details(audit(client)[-1])
    assert d["cards_removed"][0]["data"] == {"text": "**hi**"} and len(d["threads_removed"]) == 2
    # undo of the delete = the same card, group and threads come back with the same ids
    save(client, 3, {"cards": [moved], "groups": [{"id": "g", "name": "Clues", "color": "#2dd4bf",
                                                  "card_ids": ["a", "b"]}],
                     "edges": [edge("e", "a", "b"), edge("e2", "b", "c")]})
    b = client.get("/api/board").json()
    assert len(b["cards"]) == 3 and len(b["edges"]) == 2 and b["groups"][0]["card_ids"] == ["a", "b"]
    assert client.post("/api/log/verify").json()["ok"] is True


def test_bad_batches_write_nothing(client: TestClient, items: dict[str, int]) -> None:
    img, obj = items["scene_day.png"], items["house.obj"]
    save(client, 0, {"cards": [card("a"), card("b")]})
    before, n = client.get("/api/board").json(), len(audit(client))
    good = card("z")
    for bad in (
        {"cards": [good, card("m", "media", 9999)]},
        {"cards": [good, card("m", "media")]},
        {"cards": [good, card("m", "media", obj)]},  # a 3D model is not a picture
        {"cards": [good, card("m", "model", img)]},
        {"cards": [good, card("m", "robot")]},
        {"cards": [good, card("m", x=5e9)]},
        {"cards": [good, card("m", "map", lat=95, lon=0)]},
        {"cards": [good, card("m", "map", lat=1, lon=2, snapshot="../../case.db")]},
        {"cards": [good], "edges": [edge("e", "a", "nope")]},
        {"cards": [good], "edges": [edge("e", "a", "a")]},
        {"cards": [good], "edges": [edge("e", "a", "b", style="wavy")]},
        {"cards": [good], "groups": [{"id": "g", "name": "x", "color": "red", "card_ids": ["a"]}]},
        {"cards": [good], "groups": [{"id": i, "name": "x", "color": "#ffffff", "card_ids": ["a"]} for i in "gh"]},
    ):
        save(client, 1, bad, status=400)
    assert client.get("/api/board").json() == before and len(audit(client)) == n
    # a second window with an old revision is refused instead of overwriting
    save(client, 0, {"cards": [card("a", x=99)]}, status=409)
    r = client.post("/api/board/changes", json={"case": "C:/other", "revision": 1, "upsert": {"cards": [good]}})
    assert r.status_code == 409
    # an unchanged save is not a change: no new revision, no log entry
    assert save(client, 1, {"cards": [card("a")]})["revision"] == 1 and len(audit(client)) == n


def test_send_to_board_places_cards_without_overlap(client: TestClient, items: dict[str, int]) -> None:
    case = client.get("/api/board").json()["case"]
    for i in range(9):
        r = client.post("/api/board/send", json={"case": case, "type": "media", "ref_id": items["scene_day.png"]})
        assert r.status_code == 200 and r.json()["revision"] == i + 1
    cs = client.get("/api/board").json()["cards"]
    for i, a in enumerate(cs):
        for b in cs[i + 1:]:
            assert (a["x"] + a["w"] <= b["x"] or b["x"] + b["w"] <= a["x"]
                    or a["y"] + a["h"] <= b["y"] or b["y"] + b["h"] <= a["y"])
    assert client.post("/api/board/send", json={"case": case, "type": "media", "ref_id": 9999}).status_code == 400
    # a window that still shows another case must not add its item number here
    r = client.post("/api/board/send",
                    json={"case": case + "-other", "type": "media", "ref_id": items["scene_day.png"]})
    assert r.status_code == 409 and len(client.get("/api/board").json()["cards"]) == 9


def test_change_and_log_entry_are_saved_together(client: TestClient, items: dict[str, int],
                                                 monkeypatch: pytest.MonkeyPatch) -> None:
    """If the log entry cannot be written, the board change must not be saved either."""
    monkeypatch.setattr("app.core.audit.compute_hash", lambda *a: 1 / 0)
    with pytest.raises(ZeroDivisionError):
        save(client, 0, {"cards": [card("a")]})
    monkeypatch.undo()
    b = client.get("/api/board").json()
    assert b["revision"] == 0 and b["cards"] == []
    assert save(client, 0, {"cards": [card("a")]})["revision"] == 1
    assert client.post("/api/log/verify").json()["ok"] is True


def _png(size: tuple[int, int] = (300, 200)) -> str:
    im = Image.new("RGB", size, "#0b0d10")
    im.paste((45, 212, 191), (50, 50, 150, 150))
    buf = io.BytesIO()
    im.save(buf, "PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()


def test_snapshots_and_exports(client: TestClient, open_case: dict) -> None:
    name = client.post("/api/board/assets", json={"png_base64": _png()}).json()["name"]
    assert client.get(f"/api/board/assets/{name}").content.startswith(b"\x89PNG")
    save(client, 0, {"cards": [card("m", "map", lat=24.7, lon=46.7, zoom=12, snapshot=name)]})
    assert client.get("/api/board/assets/..%2Fcase.db").status_code == 404
    assert client.post("/api/board/assets", json={"png_base64": "aGVsbG8="}).status_code == 400

    r = client.post("/api/board/export", json={"format": "png", "png_base64": _png(), "cards": 1}).json()
    im = Image.open(io.BytesIO(client.get(r["url"]).content))
    assert im.size == (300, 200) and len(im.getcolors() or []) == 2
    r = client.post("/api/board/export", json={"format": "pdf", "png_base64": _png()}).json()
    pdf = client.get(r["url"]).content
    assert pdf.startswith(b"%PDF") and b"/Image" in pdf
    svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><text>قاعة</text></svg>'
    r = client.post("/api/board/export", json={"format": "svg", "svg": svg}).json()
    got = client.get(r["url"])
    assert got.content.decode("utf-8") == svg and "sandbox" in got.headers["content-security-policy"]
    for bad in ("<html/>", svg.replace("<text>", "<script/><text>"), svg.replace("<text>", '<text onclick="x">'),
                svg.replace("<text>", '<image href="http://example.com/a.png"/><text>'), "not xml"):
        assert client.post("/api/board/export", json={"format": "svg", "svg": bad}).status_code == 400
    assert [e["action"] for e in audit(client)][-3:] == ["board.export"] * 3
