"""Trace opens ready to use: a personal workspace that is always there, separate projects only when wanted."""

from __future__ import annotations

import shutil
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.core import config


@contextmanager
def started(monkeypatch: pytest.MonkeyPatch) -> Iterator[TestClient]:
    from app.main import app

    monkeypatch.delenv("TRACE_NO_WORKSPACE", raising=False)
    with TestClient(app) as c:
        yield c


def test_first_start_is_ready(monkeypatch: pytest.MonkeyPatch, fixtures_basic: list[Path]) -> None:
    with started(monkeypatch) as c:
        cur = c.get("/api/cases/current").json()
        assert cur["is_workspace"] and cur["name"] == "My workspace" and cur["evidence_count"] == 0
        assert c.get("/api/evidence").status_code == 200
        r = c.post("/api/evidence/import-paths", json={"paths": [str(fixtures_basic[0])]})
        assert r.status_code == 200
        from app.core.jobs import manager

        manager.wait(r.json()["id"], timeout=60)
    with started(monkeypatch) as c:  # the same one again, with what was put in
        again = c.get("/api/cases/current").json()
        assert again["path"] == cur["path"] and again["evidence_count"] == 1
        assert c.post("/api/log/verify").json()["ok"]


def test_continues_with_the_last_one(monkeypatch: pytest.MonkeyPatch) -> None:
    with started(monkeypatch) as c:
        ws = c.get("/api/cases/current").json()["path"]
        other = c.post("/api/cases", json={"name": "Boat"}).json()
        assert not other["is_workspace"]
        assert [x["is_workspace"] for x in c.get("/api/cases").json()["recent"]] == [False, True]
    with started(monkeypatch) as c:
        assert c.get("/api/cases/current").json()["name"] == "Boat"
        back = c.post("/api/cases/workspace").json()
        assert back["path"] == ws and back["is_workspace"]
        c.post("/api/cases/open", json={"path": other["path"]})
    shutil.rmtree(other["path"])
    with started(monkeypatch) as c:  # a deleted folder is no reason to stop
        assert c.get("/api/cases/current").json()["path"] == ws


def test_old_users_get_a_workspace_too(monkeypatch: pytest.MonkeyPatch, client: TestClient) -> None:
    client.post("/api/cases", json={"name": "From before"})
    assert config.load_settings().workspace == ""
    with started(monkeypatch) as c:
        assert c.get("/api/cases/current").json()["is_workspace"]


def test_a_broken_workspace_is_never_replaced(monkeypatch: pytest.MonkeyPatch) -> None:
    with started(monkeypatch) as c:
        ws = Path(c.get("/api/cases/current").json()["path"])
    (ws / "case.db").write_bytes(b"not a database" * 100)
    for extra in ws.glob("case.db-*"):
        extra.unlink()
    with started(monkeypatch) as c:
        assert c.get("/api/cases/current").json() is None
        r = c.post("/api/cases/workspace")
        assert r.status_code == 400 and "could not be opened" in r.json()["detail"]
        assert config.load_settings().workspace == str(ws)
        assert c.post("/api/cases", json={"name": "Meanwhile"}).status_code == 200


def test_an_address_of_another_project_is_refused(client: TestClient, fixtures_basic: list[Path]) -> None:
    from conftest import wait_job

    from app.api.deps import case_tag

    assert case_tag("C:\\cases\\a", "2026-01-01") == "9htb1c"  # the same value is checked in caseSwitch.test.ts
    tags = []
    for name in ("One", "Two"):
        c = client.post("/api/cases", json={"name": name, "timezone_default": "UTC"}).json()
        tags.append(case_tag(c["path"], c["created_at"]))
        wait_job(client, client.post("/api/evidence/import-paths", json={"paths": [str(fixtures_basic[0])]}).json())
    assert client.get(f"/api/evidence/1?case={tags[1]}").status_code == 200
    assert client.get(f"/api/evidence/1?case={tags[0]}").status_code == 410


@pytest.fixture
def ready(client: TestClient) -> TestClient:
    assert client.post("/api/cases/workspace").status_code == 200
    return client


def test_changes_are_still_there_when_read_again(ready: TestClient) -> None:
    from sqlmodel import select

    from app.core.case import current_case
    from app.models import Highlight
    from app.services import browser

    m = ready.post("/api/landmark/maps", json={"name": "A"}).json()["id"]
    assert ready.patch(f"/api/landmark/maps/{m}", json={"name": "B"}).status_code == 200
    assert ready.get(f"/api/landmark/maps/{m}").json()["name"] == "B"
    line = {"kind": "distance", "points": [[51.5, 25.2], [51.6, 25.3]]}
    x = ready.post(f"/api/landmark/maps/{m}/shapes", json=line).json()["id"]
    assert ready.patch(f"/api/landmark/shapes/{x}", json={"label": "Quay"}).status_code == 200
    assert ready.get(f"/api/landmark/maps/{m}").json()["shapes"][0]["label"] == "Quay"
    assert ready.delete(f"/api/landmark/shapes/{x}").status_code == 200
    assert ready.get(f"/api/landmark/maps/{m}").json()["shapes"] == []

    ctx = current_case()
    assert ctx
    h = browser.add_highlight(ctx, "https://example.org/", "Page", {"text": "some words"})["id"]
    browser.edit_highlight(ctx, h, "a note")
    assert browser.highlights(ctx)[0]["note"] == "a note"
    browser.delete_highlight(ctx, h)
    assert browser.highlights(ctx) == []

    # a change after its log entry would be lost, so it is an error and not a silent loss
    with pytest.raises(RuntimeError, match="change first"), ctx.audit.together() as (s, append):
        append("test.wrong_order")
        s.add(Highlight(url="u", text="t"))
    with ctx.session() as s:
        assert s.exec(select(Highlight)).all() == []
    assert ctx.audit.verify()["ok"]


def test_a_deleted_pin_number_is_not_used_again(ready: TestClient) -> None:
    m = ready.post("/api/landmark/maps", json={"name": "A"}).json()["id"]
    pin = {"lat": 25.2, "lon": 51.5}
    a = ready.post(f"/api/landmark/maps/{m}/pins", json=pin).json()["id"]
    ready.delete(f"/api/landmark/pins/{a}")
    assert ready.post(f"/api/landmark/maps/{m}/pins", json=pin).json()["id"] > a


def test_a_window_of_another_project_cannot_change_this_one(ready: TestClient) -> None:
    from app.api.deps import case_tag

    here = ready.get("/api/cases/current").json()
    tag = case_tag(here["path"], here["created_at"])
    say = lambda t: ready.post("/api/landmark/maps", json={"name": "A"}, headers={"X-Trace-Project": t})  # noqa: E731
    assert say("other").status_code == 410
    assert ready.get("/api/landmark/maps").json() == []
    assert say(tag).status_code < 300


def test_only_this_pc_may_ask(ready: TestClient) -> None:
    from starlette.websockets import WebSocketDisconnect

    for bad in ({"Origin": "https://evil.example"}, {"Origin": "null"}, {"Host": "evil.example"}):
        assert ready.post("/api/cases/close", headers=bad).status_code == 403
        with pytest.raises(WebSocketDisconnect), ready.websocket_connect("/api/ws", headers=bad):
            pass
    assert ready.get("/api/cases/current").json()
    page = {"Host": "localhost:5173", "Origin": "http://localhost:5173", "Sec-Fetch-Site": "same-origin"}
    assert ready.get("/api/jobs", headers=page).status_code == 200
    assert ready.get("/api/jobs", headers={**page, "Origin": "http://localhost:3000"}).status_code == 403
    for site in ("cross-site", "same-site"):  # a link on another website, a picture tag, another local program
        assert ready.get("/api/jobs", headers={"Sec-Fetch-Site": site}).status_code == 403


def test_a_job_cancelled_while_waiting_tidies_up() -> None:
    import threading

    from app.core.jobs import JobManager

    m, gate, told = JobManager(max_workers=1), threading.Event(), threading.Event()
    m.submit("first", lambda _j: gate.wait(10))
    waiting = m.submit("second", lambda _j: None, never_ran=told.set)
    m.cancel(waiting.id)
    gate.set()
    assert m.wait(waiting.id, 10).status == "cancelled" and told.is_set()
