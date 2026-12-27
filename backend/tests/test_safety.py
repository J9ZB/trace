"""Files, projects and pages made by somebody who wants to do harm."""

from __future__ import annotations

import json
import shutil
import sqlite3
import subprocess
import zipfile
from collections.abc import Callable
from pathlib import Path

import pytest
from conftest import wait_job
from fastapi.testclient import TestClient

from app.core import safety
from app.core.case import CaseContext, CaseError
from app.core.hashing import hash_file
from app.services import case_archive
from app.services.platforms.common import ExportError, safe_extract

HTML = b"<!doctype html><html><body><script>fetch('/api/system/settings')</script></body></html>"
SVG = b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'


def _add(client: TestClient, tmp_path: Path, name: str, data: bytes) -> int:
    f = tmp_path / name
    f.write_bytes(data)
    r = wait_job(client, client.post("/api/evidence/import-paths", json={"paths": [str(f)]}).json())
    return int(r["result"]["imported"][0]["id"])


@pytest.mark.parametrize(("name", "data"), [("page.html", HTML), ("drawing.svg", SVG)])
def test_nothing_in_a_saved_page_runs(client: TestClient, open_case: dict, tmp_path: Path, name: str,
                                      data: bytes) -> None:
    r = client.get(f"/api/evidence/{_add(client, tmp_path, name, data)}/file")
    assert r.content == data
    assert r.headers["content-security-policy"].startswith("sandbox; default-src 'none'")
    assert r.headers["x-content-type-options"] == "nosniff"


def test_which_answers_may_be_shown_as_they_are() -> None:
    for plain in ("image/png", "video/mp4", "audio/x-wav", "application/pdf", "text/plain; charset=utf-8"):
        assert safety.policy_for("/api/x", plain) is None
    for other in ("text/html", "image/svg+xml", "application/xml", "text/htmlx", "", "image/pngx/html",
                  "image/png;,text/html", "audio/x;x,text/html", "text/plain; charset=utf-8,text/html",
                  "image/foo+xml"):
        assert safety.policy_for("/api/x", other) == safety.FILE_POLICY
    assert "script-src 'self'" in (safety.policy_for("/", "text/html") or "")


@pytest.mark.parametrize("path", ["../x", "evidence/../../x", "C:/x", "C:x", "/x", "\\x", "//server/share/x",
                                  "\\\\server\\share\\x", "evidence\\..\\..\\x", "a:stream", "",
                                  "evidence/.. /x", "evidence/.../x"])
def test_paths_that_leave_the_folder(path: str) -> None:
    assert not safety.is_inside(path)
    assert not case_archive._safe_member(path)


def _export(client: TestClient, tmp_path: Path, change: Callable[[sqlite3.Connection], None]) -> Path:
    """An exported project with a changed database and a manifest that agrees with it."""
    done = wait_job(client, client.post("/api/cases/current/export").json())["result"]
    db, bad = tmp_path / "case.db", tmp_path / "bad.tracecase"
    with zipfile.ZipFile(done["path"]) as zin:
        db.write_bytes(zin.read("case.db"))
        con = sqlite3.connect(db)
        change(con)
        con.commit()
        con.close()
        manifest = json.loads(zin.read("manifest.json"))
        next(f for f in manifest["files"] if f["path"] == "case.db")["sha256"] = hash_file(db)[0]
        with zipfile.ZipFile(bad, "w") as zout:
            for n in zin.namelist():
                if n not in ("case.db", "manifest.json"):
                    zout.writestr(n, zin.read(n))
            zout.write(db, "case.db")
            zout.writestr("manifest.json", json.dumps(manifest))
    return bad


@pytest.mark.parametrize("sql", [
    "UPDATE evidence SET stored_path = '//127.0.0.1/share/x.jpg'",
    "UPDATE evidence SET stored_path = '../../secret.txt'",
    "UPDATE evidence SET stored_path = 'case.db'",
    "UPDATE evidence SET sha256 = '../../../victim'",
    "UPDATE case_info SET slug = '../../x'",
    "ALTER TABLE evidence RENAME TO Evidence2; ALTER TABLE Evidence2 RENAME TO Evidence; "
    "UPDATE Evidence SET stored_path = '../x'",
    "CREATE TRIGGER t AFTER INSERT ON evidence BEGIN UPDATE evidence SET stored_path = '../x'; END",
])
def test_a_project_that_reaches_outside_is_refused(client: TestClient, open_case: dict, fixtures_basic: list[Path],
                                                   tmp_path: Path, sql: str) -> None:
    wait_job(client, client.post("/api/evidence/import-paths", json={"paths": [str(fixtures_basic[0])]}).json())
    bad = _export(client, tmp_path, lambda con: con.executescript(sql) and None)
    into = tmp_path / "into"
    with pytest.raises(CaseError, match="so it was not opened"):
        case_archive.import_case_archive(bad, into)
    assert not list(into.iterdir())
    # the same project as a folder
    folder = tmp_path / "folder"
    folder.mkdir()
    shutil.copy(tmp_path / "case.db", folder / "case.db")
    with pytest.raises(CaseError, match="so it was not opened"):
        CaseContext(folder)


def test_a_project_with_other_files_is_refused(client: TestClient, open_case: dict, tmp_path: Path) -> None:
    bad = _export(client, tmp_path, lambda con: None)
    with zipfile.ZipFile(bad, "a") as z:
        z.writestr(".cache/audio/peaks.npz", b"x")
    with pytest.raises(CaseError, match="unsafe paths"):
        case_archive.import_case_archive(bad, tmp_path / "into")


def test_a_zip_that_would_fill_the_disk(client: TestClient, open_case: dict, tmp_path: Path,
                                        monkeypatch: pytest.MonkeyPatch) -> None:
    good = _export(client, tmp_path, lambda con: None)
    monkeypatch.setattr(safety, "KEEP_FREE", 1 << 60)
    with pytest.raises(CaseError, match="free space"):
        case_archive.import_case_archive(good, tmp_path / "into")
    with pytest.raises(ExportError, match="free space"):
        safe_extract(good, tmp_path)


def test_a_zip_with_a_network_path(tmp_path: Path) -> None:
    for name in ("//127.0.0.1/share/x", "../x", "C:/x"):
        with zipfile.ZipFile(tmp_path / "a.zip", "w") as z:
            z.writestr(name, b"x")
        (tmp_path / "out").mkdir(exist_ok=True)
        with pytest.raises(ExportError, match="Unsafe path"):
            safe_extract(tmp_path / "a.zip", tmp_path / "out")


def test_scripts_are_sent_as_scripts() -> None:
    """The map draws with a .mjs worker, and browsers refuse one that is sent as plain text."""
    import mimetypes

    import app.main  # noqa: F401

    for name in ("a.js", "a.mjs"):
        assert mimetypes.guess_type(name)[0] == "text/javascript"


def test_a_playlist_cannot_make_ffmpeg_open_other_files(tmp_path: Path) -> None:
    from app.services import tools

    seg = tmp_path / "seg.ts"
    subprocess.run([tools.tool("ffmpeg"), "-v", "error", "-f", "lavfi", "-i", "testsrc=d=1:s=64x64", str(seg)],
                   check=True)
    assert tools.ffprobe(seg)["streams"]
    lists = {"a.m3u8": "#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\nseg.ts\n#EXT-X-ENDLIST\n",
             "a.ffconcat": "ffconcat version 1.0\nfile seg.ts\n"}
    for name, text in lists.items():
        (tmp_path / name).write_text(text)
        plain = subprocess.run([tools.tool("ffprobe"), "-v", "error", "-show_streams", str(tmp_path / name)],
                               capture_output=True)
        assert b"codec_name" in plain.stdout, "without the list of allowed kinds FFmpeg does follow it"
        with pytest.raises(RuntimeError):
            tools.ffprobe(tmp_path / name)
