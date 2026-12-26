"""Phase 10: the pinned list, the report, the settings, the packaged program's paths (SPEC §3, §14, §15)."""

from __future__ import annotations

import base64
import hashlib
import io
import json
import threading
from pathlib import Path
from typing import Any

import make_fixtures
import pytest
from conftest import wait_job
from PIL import Image

from app.core import config, paths
from app.core.case import current_case
from app.services import chromium, doc_out, full_report


def bring(client: Any, *files: Path) -> dict[str, int]:
    job = wait_job(client, client.post("/api/evidence/import-paths", json={"paths": [str(f) for f in files]}).json())
    wait_job(client, {"id": job["result"]["analysis_job"]})
    rows = client.get("/api/evidence").json()
    return {r["original_name"]: r["id"] for r in (rows["items"] if isinstance(rows, dict) else rows)}


@pytest.fixture
def stuff(client: Any, open_case: dict, tmp_path: Path) -> dict[str, int]:
    make_fixtures.make_phase1(tmp_path / "f")
    files = [p for p in sorted((tmp_path / "f").rglob("*")) if p.suffix in (".jpg", ".wav", ".mp4")]
    return bring(client, *files)


def pin(client: Any, **body: Any) -> dict:
    r = client.post("/api/pins", json=body)
    assert r.status_code == 200, r.text
    return r.json()


def png(w: int = 60, h: int = 40) -> str:
    buf = io.BytesIO()
    Image.new("RGB", (w, h), "#8f1020").save(buf, "PNG")
    return base64.b64encode(buf.getvalue()).decode()


def log_actions() -> list[str]:
    ctx = current_case()
    assert ctx
    return [json.loads(x)["action"] for x in ctx.audit_jsonl.read_text(encoding="utf-8").splitlines()]


# ---------------------------------------------------------------- the pinned list

def test_pin_sections_order_and_log(client: Any, stuff: dict[str, int]) -> None:
    ids = [i for n, i in stuff.items() if n.endswith(".jpg")][:3]
    pins = [pin(client, kind="evidence", ref_id=i) for i in ids]
    assert pin(client, kind="evidence", ref_id=ids[0])["id"] == pins[0]["id"]  # the same thing once
    a = client.post("/api/pins/sections", json={"name": "  The   square "}).json()
    b = client.post("/api/pins/sections", json={"name": "Second"}).json()
    assert a["name"] == "The square"
    layout = [{"section_id": b["id"], "pins": [pins[2]["id"], pins[0]["id"]]},
              {"section_id": a["id"], "pins": []}, {"section_id": None, "pins": [pins[1]["id"]]}]
    got = client.put("/api/pins/order", json={"layout": layout}).json()
    assert [s["name"] for s in got["sections"]] == ["Second", "The square"]
    assert [p["id"] for p in got["pins"] if p["section_id"] == b["id"]] == [pins[2]["id"], pins[0]["id"]]
    n = len(log_actions())
    client.put("/api/pins/order", json={"layout": layout})
    assert len(log_actions()) == n  # nothing moved, nothing logged
    short = [{"section_id": None, "pins": [pins[0]["id"]]}]
    assert client.put("/api/pins/order", json={"layout": short}).status_code == 400
    client.patch(f"/api/pins/{pins[0]['id']}", json={"note": "the tower"})
    client.delete(f"/api/pins/sections/{b['id']}")
    left = client.get("/api/pins").json()
    assert all(p["section_id"] is None for p in left["pins"]) and len(left["pins"]) == 3
    assert next(p for p in left["pins"] if p["id"] == pins[0]["id"])["note"] == "the tower"
    client.delete(f"/api/pins/{pins[1]['id']}")
    assert client.delete(f"/api/pins/{pins[1]['id']}").status_code == 404
    acts = log_actions()
    for x in ("pin.add", "pin.edit", "pin.arrange", "pin.remove", "pin.section_add", "pin.section_delete"):
        assert x in acts
    assert client.post("/api/log/verify").json()["ok"]


def test_pin_refuses_what_is_not_there(client: Any, stuff: dict[str, int]) -> None:
    jpg = next(i for n, i in stuff.items() if n.endswith(".jpg"))
    assert client.post("/api/pins", json={"kind": "evidence", "ref_id": 9999}).status_code == 404
    assert client.post("/api/pins", json={"kind": "evidence", "ref_id": jpg, "frame": 2}).status_code == 400
    assert client.post("/api/pins", json={"kind": "castle", "ref_id": 1}).status_code == 422
    assert client.post("/api/pins", json={"kind": "evidence", "ref_id": jpg, "section_id": 77}).status_code == 404
    assert client.post("/api/pins/sections", json={"name": "  "}).status_code == 400


def everything(client: Any, stuff: dict[str, int]) -> dict[str, dict]:
    """One pin of every kind."""
    jpg = next(i for n, i in stuff.items() if n.endswith(".jpg"))
    mp4 = next(i for n, i in stuff.items() if n.endswith(".mp4"))
    wav = next(i for n, i in stuff.items() if n.endswith(".wav"))
    job = wait_job(client, client.post(f"/api/audio/{wav}/analyse", json={"kind": "statistics"}).json())
    assert job["status"] == "done", job
    sound = client.get(f"/api/audio/{wav}/results").json()[0]["id"]
    m = client.post("/api/landmark/maps", json={"name": "Map"}).json()["id"]
    place = client.post(f"/api/landmark/maps/{m}/pins", json={"lat": 25.28, "lon": 51.53, "label": "Corner | A",
                                                              "evidence_id": jpg}).json()
    view = client.post("/api/terrain/viewpoints", json={"lat": 45.0, "lon": 7.0, "name": "Hill"}).json()
    base = {"lat": 30.0444, "lon": 31.2357, "date": "2025-03-20", "tz": "Africa/Cairo"}
    sun = [client.post("/api/sun/saved", json={"name": f"Sun {k}", "kind": k, **base, **more}).json() for k, more in (
        ("day", {"time": "10:00"}), ("times", {"shadow": {"object": 2, "shadow": 3, "error_pct": 3}}),
        ("times", {"date_to": "2025-04-20", "shadow": {"object": 2, "shadow": 3, "error_pct": 3}}),
        ("places", {"time": "10:00", "shadow": {"object": 2, "shadow": 3, "error_pct": 3}}))]
    post = client.post("/api/posts", json={"platform": "x", "text": "Hello *there*",
                                           "new_account": {"handle": "someone"},
                                           "posted_local": "2025-03-20T10:00", "posted_tz": "UTC"})
    out = {"picture": pin(client, kind="evidence", ref_id=jpg), "video": pin(client, kind="evidence", ref_id=mp4),
           "frame": pin(client, kind="evidence", ref_id=mp4, frame=3), "audio": pin(client, kind="audio", ref_id=sound),
           "place": pin(client, kind="place", ref_id=place["id"]),
           "horizon": pin(client, kind="horizon", ref_id=view["id"]),
           **{f"sun{n}": pin(client, kind="sun", ref_id=x["id"]) for n, x in enumerate(sun)}}
    if post.status_code == 200:
        out["post"] = pin(client, kind="post", ref_id=post.json()["id"])
    return out


def test_every_kind_can_be_pinned_and_shown(client: Any, stuff: dict[str, int]) -> None:
    pins = everything(client, stuff)
    assert "post" in pins
    for name, p in pins.items():
        assert p["title"] and not p["gone"], name
        if p["thumb"]:
            r = client.get(p["thumb"])
            assert r.status_code == 200 and r.headers["content-type"].startswith("image/"), (name, p["thumb"])
    assert pins["frame"]["thumb"] and pins["frame"]["title"].endswith("frame 4")
    client.delete(f"/api/landmark/pins/{pins['place']['ref_id']}")
    gone = next(p for p in client.get("/api/pins").json()["pins"] if p["id"] == pins["place"]["id"])
    assert gone["gone"] and gone["title"] == "Corner | A"


# ---------------------------------------------------------------- the report

def make(client: Any, **body: Any) -> dict:
    r = client.post("/api/report", json=body)
    assert r.status_code == 200, r.text
    return wait_job(client, r.json())


def test_report_has_everything_and_its_files_match_the_log(client: Any, stuff: dict[str, int]) -> None:
    pins = everything(client, stuff)
    sec = client.post("/api/pins/sections", json={"name": "Where it is"}).json()
    client.patch(f"/api/pins/sections/{sec['id']}", json={"text": "I think this is the *old* harbour."})
    client.put("/api/pins/order", json={"layout": [
        {"section_id": sec["id"], "pins": [pins["place"]["id"], pins["picture"]["id"]]},
        {"section_id": None, "pins": [p["id"] for k, p in pins.items() if k not in ("place", "picture")]}]})
    client.patch(f"/api/pins/{pins['picture']['id']}", json={"note": "Look at the clock"})
    board = client.post("/api/board/export", json={"format": "png", "scope": "board", "cards": 1, "png_base64": png()})
    assert board.status_code == 200, board.text
    listed = client.get("/api/report/pictures").json()
    assert [x["name"] for x in listed] == [board.json()["name"]] and listed[0]["what"] == "Board"
    job = make(client, title="Harbour", scope="Which harbour is it?", pictures=[listed[0]["name"]],
               board_png=png(4000, 500))
    assert job["status"] == "done", job
    files = {f["name"].rsplit(".", 1)[-1]: f for f in job["result"]["files"][:2]}
    text = client.get(files["md"]["url"]).text
    for want in ("# Harbour", "Which harbour is it?", "## Where it is", "Look at the clock", "## Other pinned items",
                 "## Everything in the project", "## Timeline", "## Log", "Complete and unchanged", "Hello",
                 "Days that fit", "Times that fit", "Places that fit", "Tester"):
        assert want in text, want
    for sha in (r["sha256"] for r in client.get("/api/evidence").json()["items"]):
        assert sha in text
    pdf = client.get(files["pdf"]["url"]).content
    assert pdf.startswith(b"%PDF")
    ctx = current_case()
    assert ctx
    logged = {}
    for line in ctx.audit_jsonl.read_text(encoding="utf-8").splitlines():
        e = json.loads(line)
        if e["action"] == "report.export":
            logged[e["target_id"]] = json.loads(e["details_json"])["sha256"]
    for f in job["result"]["files"]:
        data = (ctx.exports / f["name"]).read_bytes()
        assert hashlib.sha256(data).hexdigest() == f["sha256"] == logged[f["name"]]
        assert client.get(f["url"]).content == data
    for name in __import__("re").findall(r"!\[[^\]]*\]\(([^)]+)\)", text):  # every picture link points at a real file
        assert (ctx.exports / name).is_file(), name
    assert client.post("/api/log/verify").json()["ok"]


def test_report_of_an_empty_project_and_bad_requests(client: Any, open_case: dict) -> None:
    job = make(client)
    assert job["status"] == "done", job
    text = client.get(job["result"]["files"][1]["url"]).text
    assert "There are no files in this project." in text and "Pinned items" not in text
    assert client.post("/api/report", json={"board_png": "bm90IGEgcG5n"}).status_code == 400
    assert make(client, pictures=["board-x.png"])["status"] == "failed"
    assert client.get("/api/report/exports/..%5Ccase.db").status_code == 404
    assert client.get("/api/report/exports/nothing.pdf").status_code == 404


def test_cancelled_report_leaves_no_files(client: Any, open_case: dict, monkeypatch: pytest.MonkeyPatch) -> None:
    reached, go = threading.Event(), threading.Event()

    def slow(html: str) -> bytes:
        reached.set()
        go.wait(20)
        return b"%PDF"

    monkeypatch.setattr(doc_out, "html_to_pdf", slow)
    job = client.post("/api/report", json={}).json()
    assert reached.wait(20)
    client.post(f"/api/jobs/{job['id']}/cancel")
    go.set()
    assert wait_job(client, job)["status"] == "cancelled"
    ctx = current_case()
    assert ctx and not list(ctx.exports.glob("report-*"))


def test_big_pictures_get_a_smaller_copy_for_the_pdf() -> None:
    raw = base64.b64decode(png(6000, 300))
    small = full_report._for_pdf(raw)
    assert small and Image.open(io.BytesIO(small)).size[0] == full_report.MAX_PDF_SIDE
    assert full_report._for_pdf(base64.b64decode(png())) is None


# ---------------------------------------------------------------- settings

def test_settings_are_checked_kept_and_logged(client: Any, open_case: dict, tmp_path: Path) -> None:
    put = lambda **v: client.put("/api/system/settings", json=v)  # noqa: E731
    r = put(phash_threshold=5, mains_hz=60, examiner_name="Rax", project_timezone="Asia/Qatar",
            cases_root=str(tmp_path / "new place"))
    assert r.status_code == 200, r.text
    v = r.json()["values"]
    assert (v["phash_threshold"], v["mains_hz"], v["examiner_name"]) == (5, 60, "Rax")
    assert (tmp_path / "new place").is_dir() and "recent_cases" not in v and "workspace" not in v
    assert config.load_settings().recent_cases  # what was not sent stays
    assert "settings.change" in log_actions()
    for bad in ({"phash_threshold": 99}, {"mains_hz": 55}, {"project_timezone": "Mars/Base"}, {"cases_root": "here"},
                {"ocr_languages": ["xxx"]}, {"yolo_model": "nope"}, {"yolo_confidence": 0},
                {"tool_paths": {"ffmpeg": str(tmp_path / "no.exe")}}):
        assert client.put("/api/system/settings", json=bad).status_code == 400, bad
    assert put(theme="light").status_code == 422
    assert config.load_settings().phash_threshold == 5


def test_one_bad_value_in_the_file_does_not_lose_the_rest() -> None:
    config.change_settings(workspace="C:/w", examiner_name="Rax")
    f = config.app_home() / "settings.json"
    d = json.loads(f.read_text(encoding="utf-8"))
    f.write_text(json.dumps(d | {"phash_threshold": 4000, "mains_hz": "x", "theme": "dark"}), encoding="utf-8")
    s = config.load_settings()
    assert (s.workspace, s.examiner_name, s.phash_threshold, s.mains_hz) == ("C:/w", "Rax", 8, 0)


# ---------------------------------------------------------------- the packaged program

def test_packaged_program_finds_its_parts(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    exe = tmp_path / "dist" / "Trace" / "Trace.exe"
    inside = exe.parent / "_internal"
    (inside / "frontend" / "dist").mkdir(parents=True)
    (tmp_path / "models").mkdir()
    exe.touch()
    monkeypatch.setattr(paths, "PACKAGED", True)
    monkeypatch.setattr(paths, "BUNDLE", inside)
    monkeypatch.setattr(paths.sys, "executable", str(exe))
    assert paths.find("frontend/dist") == inside / "frontend" / "dist"
    assert paths.find("models") == tmp_path / "models"


def test_edge_is_used_when_chromium_is_missing(monkeypatch: pytest.MonkeyPatch) -> None:
    from playwright.sync_api import Error

    class Fake:
        def __init__(self, edge: str = "") -> None:
            self.edge, self.chromium, self.asked = edge, self, []

        def launch(self, **o: Any) -> str:
            self.asked.append(o.get("channel"))
            if o.get("channel") == "msedge" and not self.edge:
                return "edge"
            raise Error(self.edge if o.get("channel") else "Executable doesn't exist at C:/x")

    pw = Fake()
    assert chromium.launch(pw) == "edge" and pw.asked == [None, "msedge"]
    with pytest.raises(Error, match="needs a browser"):
        chromium.launch(Fake("Chromium distribution 'msedge' is not found at C:/y"))


def test_the_menu_counts_what_is_on_the_timeline(client: Any, stuff: dict[str, int]) -> None:
    before = client.get("/api/timeline/count").json()["count"]
    assert before == len(client.get("/api/timeline").json()["items"]) > 0
    r = client.post("/api/timeline/events", json={"title": "Seen", "time_local": "2026-05-01T10:00", "tz": "UTC"})
    assert r.status_code == 200, r.text
    assert client.get("/api/timeline/count").json()["count"] == before + 1


def test_the_ticks_of_the_report_do_what_they_say(client: Any, stuff: dict[str, int]) -> None:
    everything(client, stuff)
    for pinned, items in ((True, False), (False, True)):
        job = make(client, pinned=pinned, items=items, timeline=False, log=False)
        text = client.get(job["result"]["files"][1]["url"]).text
        assert ("## Pinned items" in text) is pinned and ("## Everything in the project" in text) is items


def test_a_new_item_never_takes_the_number_of_a_deleted_one(client: Any, stuff: dict[str, int]) -> None:
    wav = next(i for n, i in stuff.items() if n.endswith(".wav"))

    def sound() -> int:
        job = client.post(f"/api/audio/{wav}/analyse", json={"kind": "statistics"}).json()
        assert wait_job(client, job)["status"] == "done"
        return int(client.get(f"/api/audio/{wav}/results").json()[0]["id"])

    def view() -> int:
        return int(client.post("/api/terrain/viewpoints", json={"lat": 45.0, "lon": 7.0}).json()["id"])

    for new, kind, where in ((view, "horizon", "/api/terrain/viewpoints/{}"),
                             (sound, "audio", f"/api/audio/{wav}/results/{{}}")):
        first = new()
        p = pin(client, kind=kind, ref_id=first)
        assert client.delete(where.format(first)).status_code == 200
        assert new() > first
        assert next(x for x in client.get("/api/pins").json()["pins"] if x["id"] == p["id"])["gone"], kind


def test_an_older_project_keeps_its_viewpoints(tmp_path: Path) -> None:
    import sqlite3

    from alembic import command
    from alembic.config import Config

    from app.core.case import MIGRATIONS_DIR, _engine_for, migrate

    engine = _engine_for(tmp_path / "old.db")
    cfg = Config()
    cfg.set_main_option("script_location", str(MIGRATIONS_DIR))
    with engine.begin() as conn:
        cfg.attributes["connection"] = conn
        command.upgrade(cfg, "0012")
        conn.exec_driver_sql("INSERT INTO viewpoint (id, label, lat, lon) VALUES (2, 'B', 1, 2)")
        conn.exec_driver_sql("INSERT INTO pinned (kind, ref_id) VALUES ('horizon', 5)")  # number 5 is gone already
    migrate(engine)
    engine.dispose()
    db = sqlite3.connect(tmp_path / "old.db")
    assert db.execute("SELECT id, label, lat, range_km FROM viewpoint").fetchall() == [(2, "B", 1.0, 25.0)]
    db.execute("INSERT INTO viewpoint (label, lat, lon) VALUES ('C', 1, 2)")
    assert db.execute("SELECT max(id) FROM viewpoint").fetchone() == (6,)
    found = {r[1] for r in db.execute("PRAGMA index_list(audioresult)")}
    assert {"ix_audioresult_evidence_id", "ix_audioresult_kind"} <= found
    db.close()
