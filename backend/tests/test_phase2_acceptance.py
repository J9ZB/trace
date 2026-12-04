"""Phase 2 acceptance tests (SPEC.md section 15):

* synthetic Facebook / Instagram / TikTok exports (real JSON structure, including Meta's mojibake) parse into
  the correct posts, times and media links;
* a Playwright capture of a local test page produces PNG / HTML / MHTML with hashes.
"""

from __future__ import annotations

import functools
import hashlib
import json
import threading
from collections.abc import Iterator
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import make_fixtures
import pytest
from conftest import wait_job
from fastapi.testclient import TestClient


@pytest.fixture(scope="session")
def p2(tmp_path_factory: pytest.TempPathFactory) -> dict[str, Any]:
    d = tmp_path_factory.mktemp("fx") / "phase2"
    man = make_fixtures.make_phase2(d)
    if not man["ffmpeg"]:
        pytest.skip("ffmpeg is required for the Phase 2 video fixtures")
    return {"dir": d, "manifest": man}


def run_import(client: TestClient, platform: str, path: Path, account_id: int | None = None,
               expect: str = "done") -> dict[str, Any]:
    r = client.post("/api/collect/platform-export", json={"platform": platform, "path": str(path),
                                                         "account_id": account_id})
    assert r.status_code == 200, r.text
    job = wait_job(client, r.json())
    assert job["status"] == expect, job
    if expect == "done" and job["result"].get("analysis_job"):
        a = wait_job(client, {"id": job["result"]["analysis_job"]})
        assert a["status"] == "done", a
    return job


def posts_of(client: TestClient, account_id: int) -> list[dict[str, Any]]:
    return client.get("/api/posts", params={"account_id": account_id, "limit": 1000}).json()["items"]


def names(post: dict[str, Any]) -> list[str]:
    return [m["uri"].rsplit("/", 1)[-1] for m in post["media"] if not m["missing"]]


def by_name(client: TestClient) -> dict[str, dict[str, Any]]:
    items = client.get("/api/evidence", params={"limit": 1000}).json()["items"]
    out: dict[str, dict[str, Any]] = {}
    for i in items:
        out.setdefault(i["original_name"], i)
    return out


def audit(client: TestClient, action: str) -> list[dict[str, Any]]:
    return client.get("/api/log", params={"action": action, "limit": 1000}).json()["items"]


# --- Facebook ---------------------------------------------------------------------------------


def test_facebook_export_posts_times_and_media(client, open_case, p2):
    zip_path = p2["dir"] / "facebook_export.zip"
    truth = p2["manifest"]["facebook"]
    job = run_import(client, "facebook", zip_path)
    res = job["result"]
    c = res["counts"]
    assert c["posts_found"] == c["posts_new"] == len(truth["posts"]) == 10
    assert c["media_files"] == truth["media_files"] == 7
    assert c["media_missing"] == 1 and res["missing"][0]["uri"].endswith("fb_photo_missing.jpg")
    assert c["source_files"] == 5  # posts, album, videos, uncategorised photos, profile — not comments.json
    assert res["source"]["sha256"] == hashlib.sha256(zip_path.read_bytes()).hexdigest()
    assert "2023+" in res["layout"]

    acc = res["account"]
    assert acc["handle"] == truth["account"]["handle"] and acc["created"]
    accounts = {a["handle"]: a for a in client.get("/api/accounts").json()}
    assert accounts["trace.fixture.remi"]["display_name"] == "Trace Fixture Rémi"  # mojibake repaired
    assert accounts["trace.fixture.remi"]["profile_url"] == truth["account"]["profile_url"]

    posts = posts_of(client, acc["id"])
    assert len(posts) == 10
    got = {(p["kind"], p["posted_at_utc"]): p for p in posts}
    for want in truth["posts"]:
        p = got[(want["kind"], want["posted"])]
        assert p["text"] == want["text"], (want, p["text"])
        assert names(p) == want["media"], (want, names(p))
        assert p["platform"] == "facebook" and p["source"] == "fb_export"
        assert "UTC" in p["posted_time_source"]
        for key in ("hashtags", "mentions", "links"):
            if key in want:
                assert p[key] == want[key], (key, p[key])
        if "title" in want:
            assert p["title"] == want["title"]
        if "place" in want:
            assert p["place"]["name"] == want["place"]["name"]
            assert abs(p["place"]["lat"] - want["place"]["lat"]) < 1e-9
        if "missing" in want:
            assert [m["uri"].rsplit("/", 1)[-1] for m in p["media"] if m["missing"]] == want["missing"]
    # Arabic + emoji + em dash survive the double-encoding repair byte-for-byte
    first = got[("post", truth["posts"][0]["posted"])]
    assert first["text"] == "Café au lait ☕ — مرحبا بالعالم 🌍 #morning @friend.one"
    assert json.loads(client.get(f"/api/posts/{got[('post', truth['posts'][1]['posted'])]['id']}").text)["raw"][
        "tags"] == ["Friend One"]

    # media metadata from the export, linked to the right evidence; capture time + GPS fall back to it
    ev = by_name(client)
    for fname, t in truth["media_truth"].items():
        d = client.get(f"/api/evidence/{ev[fname]['id']}/detail").json()
        assert d["evidence"]["source"] == "fb_export" and d["account"]["handle"] == "trace.fixture.remi"
        em = d["posts"][0]["export_media"]
        assert em["taken_at_utc"] == t["taken"] and em["upload_ip"] == t["ip"]
        if t.get("posts"):
            assert len(d["posts"]) == t["posts"]  # photo 1 is in a post and in the album
        md = d["metadata"]
        if t["taken"]:
            assert md["capture_time_utc"] == t["taken"]
            assert md["capture_time_source"] == "Facebook export media_metadata taken_timestamp (UTC)"
            assert md["capture_time_weak"] is False
        if t.get("lat") is not None:
            assert abs(md["gps_lat"] - t["lat"]) < 1e-9 and abs(md["gps_lon"] - t["lon"]) < 1e-9
            assert md["gps_source"] == "Facebook export media_metadata exif_data"
            assert em["camera"] == t["camera"]
    # the JSON we read is preserved as evidence too
    docs = client.get("/api/evidence", params={"source": "fb_export", "kind": "document"}).json()["items"]
    assert {d["original_name"] for d in docs} == {
        "your_posts__check_ins__photos_and_videos_1.json", "0.json", "your_videos.json",
        "your_uncategorized_photos.json", "profile_information.json"}

    assert len(audit(client, "post.create")) == 10
    imp = audit(client, "platform.import")
    assert len(imp) == 1 and imp[0]["details"]["source"]["sha256"] == res["source"]["sha256"]
    assert client.post("/api/log/verify").json()["ok"]


def test_facebook_reimport_adds_nothing(client, open_case, p2):
    first = run_import(client, "facebook", p2["dir"] / "facebook_export.zip")["result"]
    again = run_import(client, "facebook", p2["dir"] / "facebook_export")["result"]  # same export, as a folder
    c = again["counts"]
    assert c["posts_new"] == 0 and c["posts_existing"] == 10
    assert c["media_imported"] == 0 and c["media_duplicates"] == 7
    assert again["account"]["id"] == first["account"]["id"] and not again["account"]["created"]
    assert client.get("/api/posts").json()["total"] == 10


def test_facebook_older_layout(client, open_case, p2):
    truth = p2["manifest"]["facebook_old"]
    res = run_import(client, "facebook", p2["dir"] / "facebook_old")["result"]
    assert res["account"]["handle"] == truth["account"]["handle"] and "older" in res["layout"]
    posts = sorted(posts_of(client, res["account"]["id"]), key=lambda p: p["posted_at_utc"])
    assert [(p["posted_at_utc"], p["text"], names(p)) for p in posts] == [
        (w["posted"], w["text"], w["media"]) for w in truth["posts"]]


def test_assign_export_to_existing_account(client, open_case, p2):
    acc = client.post("/api/accounts", json={"platform": "facebook", "handle": "@subject.one"}).json()
    assert acc["handle"] == "subject.one"
    res = run_import(client, "facebook", p2["dir"] / "facebook_old", account_id=acc["id"])["result"]
    assert res["account"]["id"] == acc["id"]
    assert any("old.layout.user" in w for w in res["warnings"])
    assert len(posts_of(client, acc["id"])) == 2


# --- Instagram / TikTok -----------------------------------------------------------------------


def test_instagram_export(client, open_case, p2):
    truth = p2["manifest"]["instagram"]
    res = run_import(client, "instagram", p2["dir"] / "instagram_export.zip")["result"]
    assert res["account"]["handle"] == "trace_fixture_ig"
    acc = next(a for a in client.get("/api/accounts").json() if a["handle"] == "trace_fixture_ig")
    assert acc["display_name"] == "Trace Fixtüre" and acc["platform"] == "instagram"
    posts = {(p["kind"], p["posted_at_utc"]): p for p in posts_of(client, acc["id"])}
    assert len(posts) == 4
    for want in truth["posts"]:
        p = posts[(want["kind"], want["posted"])]
        assert p["text"] == want["text"] and names(p) == want["media"], (want, p["text"], names(p))
    single = posts[("post", truth["posts"][0]["posted"])]
    assert single["hashtags"] == ["sun"] and single["mentions"] == ["trace_friend"]
    ig1 = by_name(client)["ig_1.jpg"]
    md = client.get(f"/api/evidence/{ig1['id']}/detail").json()["metadata"]
    assert abs(md["gps_lat"] - 24.7136) < 1e-9 and md["gps_source"].startswith("Instagram export")
    assert md["capture_time_weak"] is False or md["capture_time_utc"] is None


def test_tiktok_both_layouts(client, open_case, p2):
    truth = p2["manifest"]["tiktok"]
    res = run_import(client, "tiktok", p2["dir"] / "tiktok")["result"]
    assert res["account"]["handle"] == "trace.fixture.tt" and res["counts"]["posts_new"] == 3
    posts = sorted(posts_of(client, res["account"]["id"]), key=lambda p: p["posted_at_utc"])
    assert [p["posted_at_utc"] for p in posts] == [w["posted"] for w in truth["older"]["posts"]]
    assert [p["text"] for p in posts] == [w["text"] for w in truth["older"]["posts"]]
    assert posts[0]["links"] == [truth["older"]["posts"][0]["link"]]
    assert posts[1]["hashtags"] == ["fyp"] and posts[1]["mentions"] == ["trace.friend"]
    assert posts[1]["place"]["name"] == "Riyadh"
    assert all("UTC assumed" in p["posted_time_source"] for p in posts)
    assert all(p["media"] == [] for p in posts)  # TikTok exports carry links, not files
    # favourites / likes are other people's videos and are not imported
    assert client.get("/api/posts", params={"q": "tiktok.com/@x"}).json()["total"] == 0

    res2 = run_import(client, "tiktok", p2["dir"] / "tiktok_post_layout")["result"]
    assert res2["account"]["handle"] == "trace.fixture.tt2" and res2["layout"] == "Post/Posts/VideoList"
    posts2 = sorted(posts_of(client, res2["account"]["id"]), key=lambda p: p["posted_at_utc"])
    assert [(p["posted_at_utc"], p["text"]) for p in posts2] == [
        (w["posted"], w["text"]) for w in truth["newer"]["posts"]]
    acc2 = next(a for a in client.get("/api/accounts").json() if a["handle"] == "trace.fixture.tt2")
    assert acc2["display_name"] == "TT Two"


def test_wrong_platform_and_html_exports_are_explained(client, open_case, p2, tmp_path):
    job = run_import(client, "facebook", p2["dir"] / "instagram_export.zip", expect="failed")
    assert "looks like a Instagram export" in job["error"] or "looks like an Instagram" in job["error"]
    html = tmp_path / "fb_html"
    (html / "your_facebook_activity" / "posts").mkdir(parents=True)
    (html / "your_facebook_activity" / "posts" / "your_posts_1.html").write_text("<html></html>")
    job = run_import(client, "facebook", html, expect="failed")
    assert "HTML format" in job["error"] and "JSON" in job["error"]
    assert not job["error"].startswith("RuntimeError")
    assert client.get("/api/posts").json()["total"] == 0


def test_folder_upload_batch(client, open_case, p2):
    """Uploading the extracted folder through the browser (files + relative paths) works like a path import."""
    root = p2["dir"] / "instagram_export"
    batch = client.post("/api/evidence/uploads").json()["batch_id"]
    for f in sorted(root.rglob("*")):
        if f.is_file():
            rel = "instagram-x/" + f.relative_to(root).as_posix()
            r = client.post(f"/api/evidence/uploads/{batch}/files", data={"relative_path": rel},
                            files={"file": (f.name, f.read_bytes())})
            assert r.status_code == 200
    r = client.post("/api/collect/platform-export", json={"platform": "instagram", "batch_id": batch})
    job = wait_job(client, r.json())
    assert job["status"] == "done", job
    assert job["result"]["counts"]["posts_new"] == 4 and job["result"]["counts"]["media_files"] == 6


# --- manual entry, accounts, session ----------------------------------------------------------


def test_manual_post_entry(client, open_case, fixtures_basic):
    shot = next(p for p in fixtures_basic if p.suffix == ".png")
    imp = wait_job(client, client.post("/api/evidence/import-paths", json={"paths": [str(shot)]}).json())
    eid = imp["result"]["imported"][0]["id"]
    r = client.post("/api/posts", json={
        "platform": "x", "new_account": {"handle": "@seen_online", "display_name": "Seen Online"},
        "post_url": "https://x.com/seen_online/status/1", "text": "Seen but deleted #gone",
        "posted_local": "2024-05-01T13:45", "posted_tz": "Asia/Riyadh", "evidence_ids": [eid]})
    assert r.status_code == 200, r.text
    p = r.json()
    assert p["posted_at_utc"] == "2024-05-01T10:45:00Z"
    assert p["posted_time_input"] == "2024-05-01T13:45 Asia/Riyadh" and "Asia/Riyadh" in p["posted_time_source"]
    assert p["kind"] == "manual" and p["source"] == "manual" and p["hashtags"] == ["gone"]
    assert p["account"]["handle"] == "seen_online" and [m["evidence_id"] for m in p["media"]] == [eid]
    d = client.get(f"/api/evidence/{eid}/detail").json()
    assert d["posts"][0]["post_id"] == p["id"] and d["account"]["handle"] == "seen_online"
    assert {a["action"] for a in p["audit"]} == {"post.create"}
    assert client.post("/api/posts", json={"platform": "x", "account_id": p["account"]["id"]}).status_code == 400
    bad = client.post("/api/posts", json={"platform": "x", "account_id": p["account"]["id"], "text": "t",
                                          "posted_local": "2024-05-01T13:45", "posted_tz": "Mars/Base"})
    assert bad.status_code == 400


def test_current_account_and_session(client, open_case):
    acc = client.post("/api/accounts", json={"platform": "instagram", "handle": "subject"}).json()
    assert client.post("/api/accounts", json={"platform": "instagram", "handle": "SUBJECT"}).status_code == 409
    client.put("/api/accounts/current", json={"account_id": acc["id"]})
    cur = client.get("/api/cases/current").json()
    assert cur["current_account"]["handle"] == "subject"
    s = client.post("/api/session/start", json={"notes": "first look"}).json()
    assert s["active"]["account_id"] == acc["id"] and s["active"]["examiner"] == "Tester"
    assert client.post("/api/session/start", json={}).status_code == 409
    s = client.post("/api/session/stop").json()
    assert s["active"] is None and s["history"][0]["ended_at"]
    actions = [a["action"] for a in client.get("/api/log", params={"limit": 100}).json()["items"]]
    assert {"account.create", "case.current_account", "session.start", "session.stop"} <= set(actions)
    r = client.patch(f"/api/accounts/{acc['id']}", json={"display_name": "Subject Person"})
    assert r.json()["display_name"] == "Subject Person"


# --- URL capture ------------------------------------------------------------------------------


@pytest.fixture(scope="module")
def site(tmp_path_factory: pytest.TempPathFactory) -> Iterator[str]:
    d = tmp_path_factory.mktemp("site")
    make_fixtures.make_capture_site(d, make_fixtures._find_ffmpeg())

    class Handler(SimpleHTTPRequestHandler):
        def log_message(self, *a: Any) -> None:
            pass

        def end_headers(self) -> None:
            self.send_header("X-Trace-Test", "yes")
            super().end_headers()

        def do_GET(self) -> None:  # noqa: N802
            if self.path == "/go":
                self.send_response(302)
                self.send_header("Location", "/index.html")
                self.end_headers()
                return
            super().do_GET()

    srv = ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Handler, directory=str(d)))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{srv.server_address[1]}"
    srv.shutdown()


def _capture(client: TestClient, url: str, media: bool = False, expect: str = "done") -> dict[str, Any]:
    r = client.post("/api/collect/capture", json={"url": url, "download_media": media})
    assert r.status_code == 200, r.text
    job = wait_job(client, r.json())
    assert job["status"] == expect, job
    return job


def test_capture_local_page_png_html_mhtml_hashed(client, open_case, site):
    job = _capture(client, f"{site}/go")
    cap = job["result"]["capture"]
    assert cap["http_status"] == 200 and cap["final_url"] == f"{site}/index.html"
    assert cap["title"] == "Trace capture fixture"
    assert cap["redirects"] == [{"url": f"{site}/go", "status": 302, "location": "/index.html"}]
    assert cap["headers"]["x-trace-test"] == "yes"
    assert "Chromium" in cap["browser"]
    ids, sha = cap["evidence_ids"], cap["sha256"]
    assert set(ids) == {"png", "html", "mhtml", "json"}
    case_root = Path(client.get("/api/cases/current").json()["path"])
    stored: dict[str, bytes] = {}
    for role in ("png", "html", "mhtml", "json"):
        ev = client.get(f"/api/evidence/{ids[role]}").json()
        data = (case_root / ev["stored_path"]).read_bytes()
        stored[role] = data
        assert hashlib.sha256(data).hexdigest() == sha[role] == ev["sha256"], role
        assert ev["source"] == "url_capture"
    assert stored["png"][:8] == b"\x89PNG\r\n\x1a\n"
    import io

    from PIL import Image

    w, h = Image.open(io.BytesIO(stored["png"])).size
    assert w == 1366 and h > 900  # full page, not just the viewport
    html = stored["html"].decode("utf-8")
    assert "END OF PAGE" in html and "مرحبا" in html and "café" in html
    mhtml = stored["mhtml"].decode("utf-8", "replace")
    assert "multipart/related" in mhtml and "Snapshot-Content-Location: " + f"{site}/index.html" in mhtml
    assert "pic.png" in mhtml  # sub-resources are inside the archive
    record = json.loads(stored["json"])
    assert {r: record["files"][r]["sha256"] for r in ("png", "html", "mhtml")} == \
        {r: sha[r] for r in ("png", "html", "mhtml")}
    assert record["requested_url"] == f"{site}/go" and record["http_status"] == 200
    kinds = {r: client.get(f"/api/evidence/{ids[r]}").json()["kind"] for r in ids}
    assert kinds == {"png": "image", "html": "webcapture", "mhtml": "webcapture", "json": "document"}
    d = client.get(f"/api/evidence/{ids['mhtml']}/detail").json()
    assert d["capture"]["role"] == "mhtml" and d["capture"]["id"] == cap["id"]
    a = audit(client, "capture.create")
    assert len(a) == 1 and a[0]["details"]["sha256"]["png"] == sha["png"]
    assert client.get("/api/collect/captures").json()["total"] == 1
    assert client.post("/api/log/verify").json()["ok"]


def test_capture_with_media_download(client, open_case, site):
    job = _capture(client, f"{site}/clip.mp4", media=True)
    cap = job["result"]["capture"]
    assert cap["media_status"] == "downloaded"
    media = [client.get(f"/api/evidence/{i}").json() for i in cap["evidence_ids"]["media"]]
    infos = [client.get(f"/api/evidence/{i}").json() for i in cap["evidence_ids"]["info_json"]]
    assert [m["kind"] for m in media] == ["video"] and [m["source"] for m in media] == ["ytdlp"]
    assert infos and infos[0]["kind"] == "document" and infos[0]["original_name"].endswith(".info.json")


def test_capture_page_without_media_reports_it(client, open_case, site):
    job = _capture(client, f"{site}/index.html", media=True)
    assert job["result"]["capture"]["media_status"] == "failed: no downloadable media found on this page"
    assert set(job["result"]["capture"]["evidence_ids"]) == {"png", "html", "mhtml", "json"}


def test_capture_failure_is_reported_and_audited(client, open_case):
    import socket

    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()  # nothing listens here now
    job = _capture(client, f"http://127.0.0.1:{port}/", expect="failed")
    assert job["error"].startswith("Could not capture the page")
    assert len(audit(client, "capture.fail")) == 1
    assert client.post("/api/collect/capture", json={"url": "file:///C:/Windows"}).status_code == 400
    assert client.get("/api/evidence").json()["total"] == 0

