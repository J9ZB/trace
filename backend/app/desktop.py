"""Trace as a program: starts the server on this PC and shows it in a window of its own."""

from __future__ import annotations

import ctypes
import json
import logging
import multiprocessing
import os
import socket
import subprocess
import sys
import threading
import time
import urllib.request
import webbrowser
import zlib
from collections.abc import Callable
from logging.handlers import RotatingFileHandler
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from app.core import paths
from app.core.arabic import Words
from app.core.config import APP_NAME, app_home
from app.services import model_maker

PORT = 8765
BACKGROUND = "#0b0506"
LOCK = "Local\\TraceDesktop"
log = logging.getLogger("trace.desktop")


def main() -> int:
    multiprocessing.freeze_support()
    _log_to_file()
    if "--check" in sys.argv:
        return check()
    turn = _wait_for_turn()
    if turn != "mine":
        return 0 if turn == "shown" else _sorry(Words()("Trace is still starting or closing. Give it a moment."))
    try:
        return run()
    except Exception as exc:
        log.exception("Trace could not start")
        return _sorry(Words()("Trace could not start.\n\n{0}\n\nDetails: {1}", exc, app_home() / "desktop.log"))


def run() -> int:
    # with a data folder of its own it never joins the Trace that is already there
    address = None if os.environ.get("TRACE_HOME") else running(PORT)
    server = None if address else Server()
    if server:
        address = server.start()
    assert address
    try:
        if has_webview():
            _window(address)
        elif not _edge_window(address):
            webbrowser.open(address)
            _box(Words()("Trace is open in your browser.\n\nPress OK here when you are done, and Trace stops."), 0x40)
    finally:
        if server:
            server.stop()
    return 0


class Server:
    def __init__(self) -> None:
        import uvicorn

        from app.main import app

        self.socket = _free_socket()
        self.port: int = self.socket.getsockname()[1]
        # log_config=None: a program without a console has no output that uvicorn could colour
        self.uvicorn = uvicorn.Server(uvicorn.Config(app, log_config=None, access_log=False,
                                                     timeout_graceful_shutdown=3))
        self.thread = threading.Thread(target=self.uvicorn.run, kwargs={"sockets": [self.socket]}, name="server")

    def start(self) -> str:
        self.thread.start()
        end = time.monotonic() + 90
        while time.monotonic() < end and self.thread.is_alive():
            if self.uvicorn.started and (address := running(self.port)):
                return address
            time.sleep(0.1)
        self.stop()
        raise RuntimeError("The server inside Trace did not start")

    def stop(self) -> None:
        self.uvicorn.should_exit = True
        self.thread.join(30)
        self.socket.close()


def _free_socket() -> socket.socket:
    """The usual port when it is free, because the page keeps its own settings per address."""
    for port in (PORT, 0):
        s = socket.socket()
        try:
            s.bind(("127.0.0.1", port))
            return s
        except OSError:
            s.close()
    raise RuntimeError("No free port on this PC")


def running(port: int) -> str | None:
    """The address of a Trace that answers there and has its page with it."""
    address = f"http://127.0.0.1:{port}"
    try:
        with urllib.request.urlopen(f"{address}/api/system/health", timeout=2) as r:
            if json.load(r).get("app") != APP_NAME:
                return None
        with urllib.request.urlopen(address, timeout=2) as r:
            return address if b'id="root"' in r.read(20_000) else None
    except (OSError, ValueError, AttributeError):
        return None


def has_webview() -> bool:
    try:
        from webview.platforms import winforms

        return bool(winforms._is_chromium())
    except Exception:
        log.exception("No window possible")
        return False


def _edge_window(address: str) -> bool:
    """Without Microsoft's window part (WebView2, missing on some PCs with Windows 10): a window of Edge without tabs
    or an address bar. Trace stops when it is closed, so no page stays behind without its server."""
    if not (edge := _edge()):
        return False
    log.info("No WebView2, so the window comes from Edge")
    began = time.monotonic()
    try:
        # a profile of its own: with the usual one, an open Edge takes the page over and this process ends at once
        subprocess.run([edge, f"--app={address}", f"--user-data-dir={app_home() / 'edge'}", "--window-size=1480,940",
                        "--no-first-run", "--no-default-browser-check", "--disable-background-mode"], check=False)
    except OSError:
        log.exception("Edge did not start")
        return False
    return time.monotonic() - began > 5


def _edge() -> str | None:
    for name in ("ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"):
        path = Path(os.environ.get(name, "")) / "Microsoft/Edge/Application/msedge.exe"
        if path.is_absolute() and path.is_file():
            return str(path)
    return None


def _window(address: str) -> None:
    import webview
    from webview.platforms.edgechromium import EdgeChrome

    def new_window(_self: Any, _sender: Any, args: Any) -> None:
        """Trace's own pages, such as the map, get a window of Trace. Everything else opens in the browser."""
        args.set_Handled(True)
        url = str(args.get_Uri())
        if is_own(url, address):
            threading.Thread(target=lambda: _open(webview, url, 1400, 900), daemon=True).start()
        elif urlsplit(url).scheme in ("http", "https"):
            webbrowser.open(url)

    def saving(self: Any, _sender: Any, args: Any) -> None:
        """Files go to the Downloads folder, and the page says so when they are there."""
        args.set_Handled(True)
        file = args.get_DownloadOperation()

        def changed(_s: Any, _a: Any) -> None:
            state = str(file.get_State())
            if state != "InProgress":
                path = str(file.get_ResultFilePath()) if state == "Completed" else ""
                js = f"window.traceSaved && window.traceSaved({json.dumps(path)})"
                # not from here: this is the thread that the page needs for its answer
                threading.Thread(target=self.pywebview_window.evaluate_js, args=(js,), daemon=True).start()

        file.StateChanged += changed

    EdgeChrome.on_new_window_request = new_window  # type: ignore[method-assign]
    EdgeChrome.on_download_starting = saving  # type: ignore[method-assign]
    webview.settings["ALLOW_DOWNLOADS"] = True
    _open(webview, address, 1480, 940)
    icon = paths.find("scripts/trace.ico")
    # not private: the window keeps choices such as the timezone of the clock
    webview.start(gui="edgechromium", private_mode=False, storage_path=str(app_home() / "window"),
                  icon=str(icon) if icon.is_file() else None)


def _open(webview: Any, url: str, width: int, height: int) -> None:
    window = webview.create_window(APP_NAME, url, width=width, height=height, min_size=(980, 640),
                                   background_color=BACKGROUND, text_select=True, zoomable=True)
    window.events.closing += closing_guard(window)


def closing_guard(window: Any) -> Callable[[], bool]:
    """Keeps the window open for the moment it takes to save what is being typed, then closes it."""
    busy, done = threading.Event(), threading.Event()

    def leave() -> None:
        if not _all_saved(window) and not _ask(Words()("Not everything could be saved.\n\nClose Trace anyway?")):
            busy.clear()
            return
        done.set()
        window.destroy()

    def closing() -> bool:
        if not done.is_set() and not busy.is_set():
            busy.set()
            threading.Thread(target=leave, name="leave", daemon=True).start()
        return done.is_set()

    return closing


def _all_saved(window: Any, limit: float = 15) -> bool:
    """False only when the page says so. A page that does not answer must not keep the window open for ever."""
    answer: list[str] = []

    def ask() -> None:
        try:
            while (said := window.evaluate_js("window.traceLeave ? window.traceLeave() : 'saved'")) == "saving":
                time.sleep(0.1)
            answer.append(str(said))
        except Exception:
            log.exception("The page could not be asked to save")

    t = threading.Thread(target=ask, name="save", daemon=True)
    t.start()
    t.join(limit)
    return "failed" not in answer


def is_own(url: str, address: str) -> bool:
    a, b = urlsplit(url), urlsplit(address)
    return (a.scheme, a.netloc) == (b.scheme, b.netloc)


def check() -> int:
    """Starts everything except the window and writes what it found. scripts/build.ps1 uses it to test the program."""
    out: dict[str, Any] = {"ok": False}
    try:
        server = Server()
        try:
            address = server.start()
            with urllib.request.urlopen(f"{address}/api/system/prereqs", timeout=60) as r:
                tools = json.load(r)["items"]
            out = {"ok": True, "window": has_webview(), "home": str(app_home()),
                   "tools": {t["name"]: t["ok"] for t in tools}, "missing": missing_parts(),
                   "maker": model_maker.status()["ready"]}
            out["ok"] = not out["missing"]
        finally:
            server.stop()
    except Exception as exc:
        log.exception("Check failed")
        out["error"] = f"{type(exc).__name__}: {exc}"
    (app_home() / "check.json").write_text(json.dumps(out, indent=2), encoding="utf-8")
    return 0 if out["ok"] else 1


def missing_parts() -> list[str]:
    """Libraries and files that are only loaded when a tool is used, so a bad package would hide until then."""
    import importlib

    bad = []
    for name in ("cv2", "onnxruntime", "scipy.signal", "scipy.optimize", "pyproj", "pillow_heif", "imagehash",
                 "pytesseract", "yt_dlp", "exiftool", "piexif", "playwright.sync_api", "tzdata"):
        try:
            importlib.import_module(name)
        except Exception as exc:
            bad.append(f"{name}: {exc}")
    files = ("frontend/dist/index.html", "models/yolo11n.onnx", "tools/tessdata/eng.traineddata")
    bad += [f for f in files if not paths.find(f).is_file()]
    inside = ("services/browser_bar.js", "core/arabic.json", "migrations/env.py", "migrations/versions")
    return bad + [f"app/{f}" for f in inside if not (paths.CODE / f).exists()]


# ---- Windows ----

def _wait_for_turn(limit: float = 45) -> str:
    """ "mine": no other Trace runs. "shown": the one that runs is now in front. A Trace that is still saving and
    closing has no window but keeps the lock, so this waits for either of the two."""
    if sys.platform != "win32":
        return "mine"
    k = ctypes.WinDLL("kernel32", use_last_error=True)
    k.CreateMutexW.restype = ctypes.c_void_p
    lock = ctypes.c_void_p(k.CreateMutexW(None, False, _lock_name()))  # Windows lets go of it when this program ends
    end = time.monotonic() + limit
    while True:
        if k.WaitForSingleObject(lock, 200) in (0, 0x80):  # free, or its owner ended without letting go
            return "mine"
        if _show_running():
            return "shown"
        if time.monotonic() > end:
            return ""


def _lock_name() -> str:
    """One Trace per data folder: a test with its own folder does not get in the way of the one in use."""
    home = os.environ.get("TRACE_HOME")
    return f"{LOCK}-{zlib.crc32(home.lower().encode()):x}" if home else LOCK


def _show_running() -> bool:
    """Started twice: bring the window that is there to the front."""
    if not (hwnd := _find_window()):
        return False
    u = ctypes.WinDLL("user32")
    handle = ctypes.c_void_p(hwnd)
    if u.IsIconic(handle):
        u.ShowWindow(handle, 9)
    u.SetForegroundWindow(handle)
    time.sleep(1)
    return bool(u.IsWindow(handle))  # it may have been closing just then


def _find_window() -> int | None:
    """A window of the program. A folder that is called Trace has the same title, but another class."""
    u = ctypes.WinDLL("user32")
    u.FindWindowExW.restype = ctypes.c_void_p
    hwnd, name = None, ctypes.create_unicode_buffer(100)
    while hwnd := u.FindWindowExW(None, ctypes.c_void_p(hwnd), None, APP_NAME):
        u.GetClassNameW(ctypes.c_void_p(hwnd), name, 100)
        # its own window, the one from Edge, or the message that stands in for a window
        ours = name.value.startswith(("WindowsForms", "Chrome_WidgetWin", "#32770"))
        if ours and u.IsWindowVisible(ctypes.c_void_p(hwnd)):
            return int(hwnd)
    return None


def _box(text: str, kind: int) -> None:
    if sys.platform == "win32":
        ctypes.WinDLL("user32").MessageBoxW(None, text, APP_NAME, kind)
    else:
        print(text)


def _ask(text: str) -> bool:
    if sys.platform != "win32":
        return True
    return bool(ctypes.WinDLL("user32").MessageBoxW(None, text, APP_NAME, 0x4 | 0x30 | 0x100) == 6)  # "No" is chosen


def _sorry(text: str) -> int:
    _box(text, 0x10)
    return 1


def _log_to_file() -> None:
    handler = RotatingFileHandler(app_home() / "desktop.log", maxBytes=1_000_000, backupCount=1, encoding="utf-8")
    logging.basicConfig(level=logging.INFO, handlers=[handler],
                        format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    # without a console there is no output, and libraries that print would stop with an error
    if sys.stdout is None or sys.stderr is None:
        nowhere = open(os.devnull, "w", encoding="utf-8")  # noqa: SIM115 - stays open as long as the program runs
        sys.stdout = sys.stdout or nowhere
        sys.stderr = sys.stderr or nowhere
        _quiet_children()


def _quiet_children() -> None:
    """A program without a console would flash a black window for every helper that a library starts."""
    if sys.platform != "win32":
        return
    start = subprocess.Popen.__init__

    def quiet(self: Any, *args: Any, **kw: Any) -> None:
        kw["creationflags"] = kw.get("creationflags", 0) | subprocess.CREATE_NO_WINDOW
        start(self, *args, **kw)

    subprocess.Popen.__init__ = quiet  # type: ignore[method-assign]


if __name__ == "__main__":
    raise SystemExit(main())
