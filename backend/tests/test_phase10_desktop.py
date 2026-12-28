"""Phase 10: the program with its own window, as far as it can be tested without opening one."""

from __future__ import annotations

import http.server
import subprocess
import sys
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

import pytest

from app import desktop


@contextmanager
def serving(health: bytes, page: bytes) -> Iterator[int]:
    class H(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            self.send_response(200)
            self.end_headers()
            self.wfile.write(health if self.path.startswith("/api/") else page)

        def log_message(self, *_a: Any) -> None: ...

    s = http.server.HTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    try:
        yield s.server_port
    finally:
        s.shutdown()
        s.server_close()


@pytest.mark.parametrize(("health", "page", "ok"), [
    (b'{"app": "Trace"}', b'<div id="root">', True),
    (b'{"app": "Trace"}', b'{"detail": "Not Found"}', False),  # a server for development, without its page
    (b'{"app": "Other"}', b'<div id="root">', False),
    (b"[]", b'<div id="root">', False),
    (b"hello", b"", False),
])
def test_only_a_trace_with_its_page_is_joined(health: bytes, page: bytes, ok: bool) -> None:
    with serving(health, page) as port:
        assert desktop.running(port) == (f"http://127.0.0.1:{port}" if ok else None)
    assert desktop.running(port) is None


def test_a_taken_port_is_left_alone() -> None:
    a = desktop._free_socket()
    b = desktop._free_socket()
    try:
        assert a.getsockname()[1] != b.getsockname()[1]
        assert a.getsockname()[0] == b.getsockname()[0] == "127.0.0.1"
    finally:
        a.close()
        b.close()


def test_only_its_own_pages_open_in_its_own_window() -> None:
    here = "http://127.0.0.1:8765"
    assert desktop.is_own(f"{here}/landmark?window=1", here)
    for other in ("http://127.0.0.1:87651/", "http://127.0.0.1:8765@example.org/", "https://127.0.0.1:8765/", "file:///c:/"):
        assert not desktop.is_own(other, here)


def test_all_parts_are_here(monkeypatch: pytest.MonkeyPatch) -> None:
    files = {"frontend/dist/index.html", "models/yolo11n.onnx", "tools/tessdata/eng.traineddata"}
    assert set(desktop.missing_parts()) <= files  # these three are built or downloaded
    monkeypatch.setattr(desktop.paths, "CODE", Path("nowhere"))
    assert "app/services/browser_bar.js" in desktop.missing_parts()


@pytest.mark.skipif(sys.platform != "win32", reason="Windows only")
def test_helpers_start_without_a_black_window(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[int] = []

    def fake(_self: Any, *_a: Any, **kw: Any) -> None:
        seen.append(kw["creationflags"])

    monkeypatch.setattr(subprocess.Popen, "__init__", fake)
    monkeypatch.setattr(subprocess.Popen, "__del__", lambda _s: None)
    desktop._quiet_children()
    subprocess.Popen(["x"])
    subprocess.Popen(["x"], creationflags=subprocess.CREATE_NEW_PROCESS_GROUP)
    assert seen == [subprocess.CREATE_NO_WINDOW, subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP]


class Page:
    """Stands in for the window: answers like lib/leave.ts."""

    def __init__(self, *says: Any) -> None:
        self.says, self.closed = list(says), threading.Event()

    def evaluate_js(self, _code: str) -> Any:
        said = self.says.pop(0)
        if isinstance(said, Exception):
            raise said
        return said

    def destroy(self) -> None:
        self.closed.set()


@pytest.mark.parametrize("says", [["saving", "saving", "saved"], [RuntimeError("no page")], [None]])
def test_closing_waits_until_all_is_saved(says: list[Any]) -> None:
    page = Page(*says)
    closing = desktop.closing_guard(page)
    assert closing() is False
    assert page.closed.wait(5) and not page.says
    assert closing() is True


def test_closing_asks_when_something_is_not_saved(monkeypatch: pytest.MonkeyPatch) -> None:
    answers, asked = [False, True], []
    monkeypatch.setattr(desktop, "_ask", lambda text: asked.append(text) or answers.pop(0))
    page = Page("failed", "failed")
    closing = desktop.closing_guard(page)
    assert closing() is False
    for _ in range(100):
        if asked:
            break
        page.closed.wait(0.05)
    assert not page.closed.wait(0.3)  # the user stays
    assert closing() is False  # and tries again later
    assert page.closed.wait(5) and len(asked) == 2


def test_a_page_that_hangs_does_not_keep_the_window() -> None:
    page = Page()
    page.evaluate_js = lambda _code: threading.Event().wait(3)  # type: ignore[method-assign, assignment]
    assert desktop._all_saved(page, 0.2)


@pytest.mark.skipif(sys.platform != "win32", reason="Windows only")
def test_the_second_start_waits_for_the_first_to_end(monkeypatch: pytest.MonkeyPatch) -> None:
    name = f"Local\\TraceTest{id(monkeypatch)}"
    monkeypatch.delenv("TRACE_HOME", raising=False)
    monkeypatch.setattr(desktop, "LOCK", name)
    monkeypatch.setattr(desktop, "_show_running", lambda: False)
    hold = ("import ctypes,sys,time; k=ctypes.WinDLL('kernel32'); k.CreateMutexW.restype=ctypes.c_void_p;"
            f"h=k.CreateMutexW(None, True, {name!r}); print('held', flush=True); sys.stdin.read()")
    p = subprocess.Popen([sys.executable, "-c", hold], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    assert p.stdin and p.stdout and p.stdout.readline().strip() == b"held"
    assert desktop._wait_for_turn(0.5) == ""
    threading.Timer(0.5, p.stdin.close).start()
    assert desktop._wait_for_turn(20) == "mine"
    p.wait(10)


def test_big_models_are_found_next_to_the_packaged_program(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from app.services import model_maker, objects

    monkeypatch.delenv("TRACE_MODELS", raising=False)
    inside, project = tmp_path / "in", tmp_path / "project"
    for f in (inside / "models/yolo11n.onnx", project / "models/yolo11s.onnx", project / "models/trellis/x"):
        f.parent.mkdir(parents=True, exist_ok=True)
        f.touch()
    monkeypatch.setattr(desktop.paths, "_places", lambda: [inside, project])
    assert model_maker.home() == project / "models/trellis"
    assert objects.model_path("yolo11s") == project / "models/yolo11s.onnx"
    assert objects.installed_models() == ["yolo11n", "yolo11s"]


def test_without_webview_edge_gives_the_window(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    ran: list[list[str]] = []
    clock = iter([0.0, 60.0, 0.0, 1.0])
    monkeypatch.setattr(desktop, "_edge", lambda: "msedge.exe")
    monkeypatch.setattr(desktop, "app_home", lambda: tmp_path)
    monkeypatch.setattr(desktop.subprocess, "run", lambda cmd, **_k: ran.append(cmd))
    monkeypatch.setattr(desktop.time, "monotonic", lambda: next(clock))
    assert desktop._edge_window("http://127.0.0.1:1")
    assert "--app=http://127.0.0.1:1" in ran[0] and f"--user-data-dir={tmp_path / 'edge'}" in ran[0]
    assert not desktop._edge_window("http://127.0.0.1:1")  # it ended at once: the browser and a message take over
    monkeypatch.setattr(desktop, "_edge", lambda: None)
    assert not desktop._edge_window("http://127.0.0.1:1")


def test_a_data_folder_of_its_own_has_its_own_lock(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("TRACE_HOME", raising=False)
    assert desktop._lock_name() == desktop.LOCK
    monkeypatch.setenv("TRACE_HOME", "C:\\a")
    a = desktop._lock_name()
    monkeypatch.setenv("TRACE_HOME", "C:\\b")
    assert len({a, desktop._lock_name(), desktop.LOCK}) == 3
