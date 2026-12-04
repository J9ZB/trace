"""Phase 0 acceptance tests (SPEC.md section 15)."""

from __future__ import annotations

import hashlib
import json
import os
import sqlite3
import stat
import zipfile
from pathlib import Path

from conftest import wait_job
from fastapi.testclient import TestClient


def _hashes(p: Path) -> tuple[str, str]:
    data = p.read_bytes()
    return hashlib.sha256(data).hexdigest(), hashlib.md5(data).hexdigest()


def _import_paths(client: TestClient, paths: list[Path]) -> dict:
    r = client.post("/api/evidence/import-paths", json={"paths": [str(p) for p in paths]})
    assert r.status_code == 200, r.text
    job = wait_job(client, r.json())
    assert job["status"] == "done", job
    return job["result"]


def test_import_20_fixtures_hashes_match_hashlib(client, open_case, fixtures_basic):
    assert len(fixtures_basic) == 20
    before = {p: p.read_bytes() for p in fixtures_basic}
    res = _import_paths(client, fixtures_basic)
    assert res["counts"] == {"total": 20, "imported": 20, "duplicates": 0, "skipped": 0}

    items = client.get("/api/evidence", params={"limit": 100}).json()
    assert items["total"] == 20
    case_root = Path(open_case["path"])
    by_name = {e["original_name"]: e for e in items["items"]}
    for p in fixtures_basic:
        ev = by_name[p.name]
        sha, md5 = _hashes(p)
        assert ev["sha256"] == sha and ev["md5"] == md5 and ev["size"] == p.stat().st_size
        stored = case_root / ev["stored_path"]
        assert stored.name.startswith(sha)
        assert _hashes(stored) == (sha, md5)
        assert not os.access(stored, os.W_OK) or not (stored.stat().st_mode & stat.S_IWRITE)
    # originals untouched
    assert all(p.read_bytes() == before[p] for p in fixtures_basic)
    # magic bytes win over extension
    assert by_name["renamed_really_png.jpg"]["mime"] == "image/png"
    assert by_name["tone_50hz.wav"]["kind"] == "audio"
    assert by_name["statement.pdf"]["kind"] == "document"
    assert by_name["cube.obj"]["kind"] == "model3d"
    # every import audited
    log = client.get("/api/log", params={"action": "evidence.import", "limit": 100}).json()
    assert sum(1 for i in log["items"] if i["action"] == "evidence.import") == 20


def test_reimport_detected_as_duplicate(client, open_case, fixtures_basic):
    _import_paths(client, fixtures_basic)
    res = _import_paths(client, [fixtures_basic[0].parent])  # folder import, recursive
    assert res["counts"]["imported"] == 0
    assert res["counts"]["duplicates"] == 20
    assert client.get("/api/evidence").json()["total"] == 20


def test_upload_batch_import(client, open_case, fixtures_basic):
    batch = client.post("/api/evidence/uploads").json()["batch_id"]
    for p in fixtures_basic[:3]:
        with open(p, "rb") as f:
            r = client.post(f"/api/evidence/uploads/{batch}/files", files={"file": (p.name, f)},
                            data={"relative_path": f"folder/{p.name}"})
        assert r.status_code == 200
    job = wait_job(client, client.post(f"/api/evidence/uploads/{batch}/commit").json())
    assert job["result"]["counts"]["imported"] == 3
    ev = client.get("/api/evidence").json()["items"][0]
    assert ev["original_path"].startswith("folder/")
    r = client.get(f"/api/evidence/{ev['id']}/file")
    assert hashlib.sha256(r.content).hexdigest() == ev["sha256"]
    assert not (Path(open_case["path"]) / ".staging" / batch).exists()


def test_tampered_log_row_reported_exactly(client, open_case, fixtures_basic):
    _import_paths(client, fixtures_basic[:5])
    ok = client.post("/api/log/verify").json()
    assert ok["ok"] and ok["count"] >= 7

    db = Path(open_case["path"]) / "case.db"
    con = sqlite3.connect(db)
    target = con.execute("SELECT id FROM auditlog WHERE action='evidence.import' ORDER BY id LIMIT 1 OFFSET 2"
                         ).fetchone()[0]
    n = con.execute("UPDATE auditlog SET details_json = replace(details_json, '\"kind\":\"', '\"kind\":\"x')"
                    " WHERE id=?", (target,)).rowcount
    assert n == 1
    con.commit()
    con.close()

    res = client.post("/api/log/verify").json()
    assert res["ok"] is False
    assert res["first_break_id"] == target
    assert [b["id"] for b in res["breaks"]] == [target]
    assert res["breaks"][0]["reason"] == "content_modified"
    assert "details_json" in res["breaks"][0]["changed_fields"]


def test_deleted_log_row_reported(client, open_case, fixtures_basic):
    _import_paths(client, fixtures_basic[:3])
    db = Path(open_case["path"]) / "case.db"
    con = sqlite3.connect(db)
    con.execute("DELETE FROM auditlog WHERE id=3")
    con.commit()
    con.close()
    res = client.post("/api/log/verify").json()
    assert not res["ok"]
    assert res["first_break_id"] == 4
    assert {b["reason"] for b in res["breaks"]} == {"id_gap", "prev_hash_mismatch"}


def test_export_then_reimport_verifies_all_hashes(client, open_case, fixtures_basic):
    _import_paths(client, fixtures_basic)
    job = wait_job(client, client.post("/api/cases/current/export").json())
    assert job["status"] == "done", job
    archive = Path(job["result"]["path"])
    assert archive.exists() and job["result"]["audit_chain_ok"]
    with zipfile.ZipFile(archive) as zf:
        manifest = json.loads(zf.read("manifest.json"))
    assert len(manifest["evidence"]) == 20

    job = wait_job(client, client.post("/api/cases/import-path", json={"path": str(archive)}).json())
    assert job["status"] == "done", job
    res = job["result"]
    assert res["evidence_verified"] == 20
    assert res["files_verified"] == len(manifest["files"])
    assert res["audit_chain_ok"] is True
    new_root = Path(res["path"])
    assert new_root != Path(open_case["path"])
    # the imported case opens and its evidence still matches
    opened = client.post("/api/cases/open", json={"path": str(new_root)}).json()
    assert opened["evidence_count"] == 20
    assert client.post("/api/log/verify").json()["ok"]
    actions = [i["action"] for i in client.get("/api/log").json()["items"]]
    assert "case.import" in actions


def test_tampered_archive_rejected(client, open_case, fixtures_basic, tmp_path):
    _import_paths(client, fixtures_basic[:4])
    job = wait_job(client, client.post("/api/cases/current/export").json())
    archive = Path(job["result"]["path"])
    bad = tmp_path / "bad.tracecase"
    with zipfile.ZipFile(archive) as src, zipfile.ZipFile(bad, "w") as dst:
        victim = next(n for n in src.namelist() if n.startswith("evidence/originals/"))
        for n in src.namelist():
            data = src.read(n)
            if n == victim:
                data = data[:-1] + bytes([data[-1] ^ 0xFF])
            dst.writestr(n, data)
    before = set((tmp_path / "cases").iterdir())
    job = wait_job(client, client.post("/api/cases/import-path", json={"path": str(bad)}).json())
    assert job["status"] == "failed"
    assert victim in job["error"]
    assert set((tmp_path / "cases").iterdir()) == before  # nothing left behind


def test_case_lifecycle_and_audit(client, open_case):
    assert open_case["name"] == "Test Case" and open_case["timezone_default"] == "Asia/Riyadh"
    r = client.patch("/api/cases/current", json={"description": "Coursework case"})
    assert r.json()["description"] == "Coursework case"
    assert client.patch("/api/cases/current", json={"timezone_default": "Mars/Base"}).status_code == 400
    lst = client.get("/api/cases").json()
    assert lst["current"] == open_case["path"]
    assert lst["recent"][0]["name"] == "Test Case"
    client.post("/api/cases/close")
    assert client.get("/api/cases/current").json() is None
    assert client.get("/api/evidence").status_code == 409
    reopened = client.post("/api/cases/open", json={"path": open_case["path"]}).json()
    actions = [i["action"] for i in client.get("/api/log").json()["items"]]
    assert actions[:4] == ["case.open", "case.close", "case.update", "case.open"]
    assert reopened["log_count"] == len(actions)
    assert client.post("/api/cases/open", json={"path": "C:/definitely/not/here"}).status_code == 400
