from __future__ import annotations

import threading
import time

import pytest

from app.core.jobs import JobContext, JobManager
from app.services.filetype import sniff_bytes


@pytest.mark.parametrize("head,kind,mime", [
    (b"\xff\xd8\xff\xe0" + b"\x00" * 20, "image", "image/jpeg"),
    (b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom", "video", "video/mp4"),
    (b"\x00\x00\x00\x14ftypqt  \x00\x00\x00\x00qt  ", "video", "video/quicktime"),
    (b"\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heic", "image", "image/heic"),
    (b"\x00\x00\x00\x18ftypM4A \x00\x00\x00\x00M4A mp42", "audio", "audio/mp4"),
    (b"ID3\x04\x00" + b"\x00" * 10, "audio", "audio/mpeg"),
    (b"OggS\x00\x02" + b"\x00" * 22 + b"OpusHead", "audio", "audio/ogg"),
    (b"\x1a\x45\xdf\xa3\x01\x00\x00\x00\x00\x00\x00\x1f\x42\x86\x81\x01webm", "video", "video/webm"),
    (b"%PDF-1.7\n", "document", "application/pdf"),
    (b"glTF\x02\x00\x00\x00", "model3d", "model/gltf-binary"),
    (b"<!DOCTYPE html><html>", "document", "text/html"),
    (b"\x00\x01\x02\x03\x00\x00", "other", "application/octet-stream"),
    (b"", "other", "application/octet-stream"),
])
def test_sniff(head: bytes, kind: str, mime: str) -> None:
    k, m, _ = sniff_bytes(head)
    assert (k, m) == (kind, mime)


def test_job_progress_and_cancel() -> None:
    m = JobManager(max_workers=2)
    started = threading.Event()

    def slow(ctx: JobContext) -> int:
        started.set()
        for i in range(500):
            ctx.check_cancelled()
            ctx.update(i / 500, f"step {i}")
            time.sleep(0.01)
        return 1

    job = m.submit("test.slow", slow)
    started.wait(5)
    assert m.cancel(job.id)
    assert m.wait(job.id, 10).status == "cancelled"

    done = m.submit("test.fast", lambda ctx: {"answer": 42})
    finished = m.wait(done.id, 10)
    assert finished.status == "done" and finished.progress == 1.0 and '"answer": 42' in (finished.result_json or "")

    failed = m.wait(m.submit("test.fail", lambda ctx: 1 / 0).id, 10)
    assert failed.status == "failed" and "ZeroDivisionError" in (failed.error or "")


def test_websocket_receives_job_events(client) -> None:
    from app.core.jobs import manager

    with client.websocket_connect("/api/ws") as ws:
        hello = ws.receive_json()
        assert hello["type"] == "hello"
        job = manager.submit("test.ws", lambda ctx: "ok")
        seen = set()
        while "done" not in seen:
            msg = ws.receive_json()
            if msg["type"] == "job" and msg["job"]["id"] == job.id:
                seen.add(msg["job"]["status"])
        assert "done" in seen


def test_prereqs_endpoint(client) -> None:
    r = client.get("/api/system/prereqs").json()
    names = [i["name"] for i in r["items"]]
    assert names[:2] == ["python", "ffmpeg"] and "tesseract" in names
    assert r["items"][0]["ok"]


def test_api_answers_are_not_reused_across_cases(client, open_case):
    """Item 1 exists in every case: a browser must ask again unless a route says otherwise."""
    assert client.get("/api/cases/current").headers["cache-control"] == "no-cache"
    assert client.get("/api/evidence/999/file").headers["cache-control"] == "no-cache"
