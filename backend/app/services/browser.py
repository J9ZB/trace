"""Capture browser (SPEC §13): a Chromium window that Trace controls, with highlights and "Save page".

The examiner browses; Trace only opens addresses it is told to open and saves what the examiner asks for. Every start
uses a fresh profile, so no sign-in or cookie is kept. Playwright's async API runs in one thread of its own.

The bar inside the pages lives in an isolated JavaScript world (``Page.addScriptToEvaluateOnNewDocument`` with a world
name), so a page can neither call Trace nor read what the bar does.
"""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import json
import os
import threading
from collections.abc import Coroutine
from concurrent.futures import TimeoutError as FutureTimeout
from pathlib import Path
from typing import Any, TypeVar
from urllib.parse import urldefrag

from sqlmodel import col, select

from app.core import case as case_mod
from app.core.arabic import Words
from app.core.case import CaseContext
from app.core.jobs import JobCancelled, JobContext, JobError, job_to_dict, manager
from app.core.ws import hub
from app.models import Highlight, utcnow_iso
from app.services import capture as cap
from app.services import chromium

WORLD = "trace"
BAR_JS = (Path(__file__).parent / "browser_bar.js").read_text(encoding="utf-8")
BAR_WORDS = ("Highlight", "Save the selected text with the address and the time", "Select some text on the page first",
             "Save page", "Save this page as a picture, HTML and MHTML", "Hide", "Make this bar small",
             "Saving this page…")
ZOOMS = (0.5, 3.0)
MAX_TABS = 20
T = TypeVar("T")


def bar_script() -> str:
    """The bar in the language of Trace. A tab keeps the language it was opened with."""
    t = Words()
    words = {w: t(w) for w in BAR_WORDS} if t.rtl else {}
    return f"globalThis.traceWords = {json.dumps(words)};\n{BAR_JS}"


class BrowserError(Exception):
    """Shown to the user."""


def _is_web(url: str) -> bool:
    return url.startswith(("http://", "https://"))


class Tab:
    def __init__(self, tid: int, page: Any) -> None:
        self.id = tid
        self.page = page
        self.cdp: Any = None
        self.world: int | None = None  # execution context of the bar in the current document
        self.ready = asyncio.Event()
        self.title = ""
        self.loading = False
        self.error = ""
        self.zoom = 1.0
        self.response: Any = None  # last main document
        self.visited = ""
        self.recording = False

    def as_dict(self) -> dict[str, Any]:
        url = self.page.url
        return {"id": self.id, "url": url if url != "about:blank" else "", "title": self.title,
                "loading": self.loading, "error": self.error, "zoom": self.zoom, "recording": self.recording,
                "http_status": self.response.status if self.response else None}


class BrowserWindow:
    def __init__(self, ctx: CaseContext) -> None:
        self.ctx = ctx
        self.headless = os.environ.get("TRACE_BROWSER_HEADLESS") == "1"
        self.tabs: dict[int, Tab] = {}
        self.active: int | None = None
        self.closed = False
        self._next = 1
        self._tasks: set[asyncio.Task[Any]] = set()
        self._pw: Any = None
        self._browser: Any = None
        self._context: Any = None
        self.version = ""
        self.loop = asyncio.new_event_loop()
        self.thread = threading.Thread(target=self._run, name="trace-browser", daemon=True)
        self.thread.start()
        try:
            self.call(self._start(), 60)
        except BaseException:
            self.close()
            raise

    # --- threads ---------------------------------------------------------------------------------------------

    def _run(self) -> None:
        asyncio.set_event_loop(self.loop)
        self.loop.run_forever()
        with contextlib.suppress(Exception):
            self.loop.run_until_complete(self.loop.shutdown_asyncgens())
        self.loop.close()

    def call(self, work: Coroutine[Any, Any, T], timeout: float = 30, job: JobContext | None = None) -> T:
        """Run in the browser's thread and wait, from any other thread."""
        from playwright.async_api import Error as PlaywrightError

        if self.loop.is_closed() or not self.thread.is_alive():
            work.close()
            raise BrowserError("The browser window is closed")
        future = asyncio.run_coroutine_threadsafe(work, self.loop)
        waited = 0.0
        while True:
            try:
                return future.result(0.2)
            except FutureTimeout as exc:
                if future.done():  # the work itself ran out of time
                    raise BrowserError("The page did not answer in time") from exc
                waited += 0.2
                if job and job.cancelled:
                    future.cancel()
                    raise JobCancelled() from None
                if waited >= timeout or self.closed:
                    future.cancel()
                    raise BrowserError("The browser window is closed" if self.closed
                                       else "The page did not answer in time") from exc
            except PlaywrightError as exc:
                raise BrowserError(_plain(exc)) from exc

    def _spawn(self, work: Coroutine[Any, Any, Any]) -> None:
        task = self.loop.create_task(work)
        self._tasks.add(task)

        def done(t: asyncio.Task[Any]) -> None:
            self._tasks.discard(t)
            if not t.cancelled():
                t.exception()  # a page that goes away in the middle is normal

        task.add_done_callback(done)

    # --- life ------------------------------------------------------------------------------------------------

    async def _start(self) -> None:
        from playwright.async_api import async_playwright

        self._pw = await async_playwright().start()
        self._browser = await chromium.launch_async(
            self._pw, headless=self.headless, chromium_sandbox=True,
            args=[] if self.headless else ["--window-size=1320,940"])
        self.version = self._browser.version
        size: Any = {"viewport": cap.VIEWPORT} if self.headless else {"no_viewport": True}
        self._context = await self._browser.new_context(locale="en-US", accept_downloads=False, **size)
        self._context.on("page", lambda page: self._spawn(self._adopt(page)))
        self._browser.on("disconnected", lambda *_: self._gone())

    def _gone(self) -> None:
        if not self.closed:
            self.closed = True
            threading.Thread(target=self.close, name="trace-browser-end", daemon=True).start()

    async def _stop(self) -> None:
        for step in (self._browser and self._browser.close, self._pw and self._pw.stop):
            if step:
                with contextlib.suppress(Exception):
                    await asyncio.wait_for(step(), 8)

    def close(self) -> None:
        self.closed = True
        if self.thread.is_alive() and not self.loop.is_closed():
            with contextlib.suppress(Exception):
                asyncio.run_coroutine_threadsafe(self._stop(), self.loop).result(20)
            with contextlib.suppress(RuntimeError):
                self.loop.call_soon_threadsafe(self.loop.stop)
            self.thread.join(5)
        _forget(self)

    # --- tabs ------------------------------------------------------------------------------------------------

    async def _adopt(self, page: Any) -> Tab:
        """Take a new page (ours or a pop-up) under control: tab entry, events and the bar."""
        for t in self.tabs.values():
            if t.page is page:
                await asyncio.wait_for(t.ready.wait(), 15)
                return t
        tab = Tab(self._next, page)
        self._next += 1
        self.tabs[tab.id] = tab
        self.active = tab.id
        page.on("close", lambda *_: self._closed(tab))
        page.on("response", lambda r: self._answered(tab, r))
        page.on("framenavigated", lambda f: self._spawn(self._moved(tab)) if f == page.main_frame else None)
        page.on("domcontentloaded", lambda *_: self._spawn(self._settled(tab, loading=True)))
        page.on("load", lambda *_: self._spawn(self._settled(tab, loading=False)))
        bar = bar_script()
        try:
            tab.cdp = cdp = await self._context.new_cdp_session(page)
            cdp.on("Runtime.bindingCalled", lambda e: self._called(tab, e))
            await cdp.send("Runtime.enable")
            await cdp.send("Runtime.addBinding", {"name": "traceSay", "executionContextName": WORLD})
            await cdp.send("Page.enable")
            await cdp.send("Page.addScriptToEvaluateOnNewDocument", {"source": bar, "worldName": WORLD})
            # a pop-up can already show its page: give that document the bar too
            tree = await cdp.send("Page.getFrameTree")
            made = await cdp.send("Page.createIsolatedWorld", {
                "frameId": tree["frameTree"]["frame"]["id"], "worldName": WORLD})
            tab.world = made["executionContextId"]
            await cdp.send("Runtime.evaluate", {"expression": bar, "contextId": tab.world})
        finally:
            tab.ready.set()
        self.tell()
        return tab

    def _called(self, tab: Tab, event: dict[str, Any]) -> None:
        if event.get("name") != "traceSay":
            return
        m = json.loads(event["payload"])
        if m["do"] == "hello":  # the bar of a new document in the top frame
            tab.world = event["executionContextId"]
        elif event["executionContextId"] == tab.world:
            self._spawn(self._heard(tab, m))

    def _closed(self, tab: Tab) -> None:
        self.tabs.pop(tab.id, None)
        if self.active == tab.id:
            self.active = max(self.tabs, default=None)
        if not self.tabs and not self.closed:  # the examiner closed the last tab, so the window is gone
            self._gone()
        else:
            self.tell()

    def _answered(self, tab: Tab, response: Any) -> None:
        with contextlib.suppress(Exception):
            if response.request.is_navigation_request() and response.frame == tab.page.main_frame:
                tab.response = response

    async def _moved(self, tab: Tab) -> None:
        url = tab.page.url
        if not _is_web(url) and url != "about:blank" and not url.startswith("chrome-error:"):
            tab.title = ""
        if _is_web(url):
            tab.error = ""
            bare = urldefrag(url)[0]
            if bare != tab.visited:
                tab.visited = bare
                await asyncio.to_thread(self.ctx.audit.log, "browser.visit", "web_page", "", {"url": url})
        self.tell()

    async def _settled(self, tab: Tab, loading: bool) -> None:
        tab.loading = loading
        with contextlib.suppress(Exception):
            tab.title = await tab.page.title()
        if tab.zoom != 1:
            with contextlib.suppress(Exception):
                await self.bar(tab, f"zoom({tab.zoom})")
        self.tell()

    def tab(self, tid: int | None = None) -> Tab:
        found = self.tabs.get(tid if tid is not None else self.active or 0)
        if not found:
            raise BrowserError("This tab is closed")
        return found

    # --- the bar inside the page -----------------------------------------------------------------------------

    async def bar(self, tab: Tab, code: str) -> Any:
        """Call one function of the bar in the current document."""
        r = await tab.cdp.send("Runtime.evaluate", {
            "expression": f"globalThis.traceBar?.{code}", "contextId": tab.world, "returnByValue": True})
        if "exceptionDetails" in r:
            raise BrowserError("The page did not allow this")
        return r["result"].get("value")

    async def note(self, tab: Tab, text: str) -> None:
        await self.bar(tab, f"note({json.dumps(Words().known(text))})")

    async def _heard(self, tab: Tab, m: dict[str, Any]) -> None:
        if m["do"] == "front":
            if self.active != tab.id:
                self.active = tab.id
                self.tell()
        elif m["do"] == "highlight":
            try:
                n = await self._keep(tab, m)
                await self.note(tab, f"Highlight saved ({n} on this page)")
            except (cap.CaptureError, BrowserError) as exc:
                await self.note(tab, str(exc))
        elif m["do"] == "record":
            try:
                record(self, tab.id)
            except BrowserError as exc:
                await self.bar(tab, "busy(false)")
                await self.note(tab, str(exc))

    async def _keep(self, tab: Tab, m: dict[str, Any]) -> int:
        url = tab.page.url
        if not _is_web(url):
            raise BrowserError("Only web pages can be highlighted")
        title = await tab.page.title()
        await asyncio.to_thread(add_highlight, self.ctx, url, title, m)
        self.tell()
        return len(await asyncio.to_thread(loose_highlights, self.ctx, url))

    # --- what the screen asks for ----------------------------------------------------------------------------

    async def open(self, url: str, tid: int | None) -> int:
        """Start loading an address in a new tab, or in the given one."""
        if tid is None:
            if len(self.tabs) >= MAX_TABS:
                raise BrowserError(f"{MAX_TABS} tabs are open. Close some first.")
            tab = await self._adopt(await self._context.new_page())
        else:
            tab = self.tab(tid)
        self._spawn(self._go(tab, url))
        with contextlib.suppress(Exception):
            await tab.page.bring_to_front()
        self.active = tab.id
        return tab.id

    async def _go(self, tab: Tab, url: str) -> None:
        tab.loading, tab.error = True, ""
        self.tell()
        try:
            await tab.page.goto(url, wait_until="load", timeout=cap.NAV_TIMEOUT_MS)
        except Exception as exc:  # noqa: BLE001 - shown on the tab
            if "interrupted by another navigation" not in str(exc) and not tab.page.is_closed():
                tab.error = _plain(exc)
        tab.loading = False
        self.tell()

    async def act(self, tid: int, what: str, zoom: float | None = None) -> None:
        tab = self.tab(tid)
        page = tab.page
        if what == "close":
            await page.close()
        elif what == "front":
            await page.bring_to_front()
            self.active = tab.id
        elif what == "zoom":
            tab.zoom = round(min(max(zoom or 1.0, ZOOMS[0]), ZOOMS[1]), 2)
            await self.bar(tab, f"zoom({tab.zoom})")
        elif what in ("back", "forward", "reload"):
            step = {"back": page.go_back, "forward": page.go_forward, "reload": page.reload}[what]
            self._spawn(self._step(tab, step))
        self.tell()

    async def _step(self, tab: Tab, step: Any) -> None:
        tab.loading, tab.error = True, ""
        self.tell()
        try:
            await step(wait_until="load", timeout=cap.NAV_TIMEOUT_MS)
        except Exception as exc:  # noqa: BLE001 - shown on the tab
            if not tab.page.is_closed():
                tab.error = _plain(exc)
        tab.loading = False
        self.tell()

    async def highlight(self, tid: int) -> int:
        tab = self.tab(tid)
        got = await self.bar(tab, "grab()")
        if not got:
            raise BrowserError("Select some text on the page first")
        return await self._keep(tab, got)

    async def save_page(self, tab: Tab, work: Path) -> dict[str, Any]:
        """The page exactly as it stands now, without the bar, the marks and the zoom."""
        page = tab.page
        info: dict[str, Any] = {"load_started_at": None, "captured_at": utcnow_iso()}
        await self.bar(tab, "stash()")
        try:
            url = page.url
            (work / "page.html").write_text(await page.content(), encoding="utf-8")
            snap = await tab.cdp.send("Page.captureSnapshot", {"format": "mhtml"})
            (work / "page.mhtml").write_text(snap["data"], encoding="utf-8", newline="")
            await page.screenshot(path=str(work / "page.png"), full_page=True, timeout=60_000)
            title = await page.title()
            agent = await page.evaluate("navigator.userAgent")
            shown = await page.evaluate("({width: innerWidth, height: innerHeight, scroll_y: scrollY})")
            if page.url != url:
                raise BrowserError("The page changed while it was being saved. "
                                   "Wait until it is ready and save it again.")
        finally:
            with contextlib.suppress(Exception):
                await self.bar(tab, "back()")
        r = tab.response
        redirects = []
        step = r.request.redirected_from if r else None
        while step:
            answer = await step.response()
            redirects.append({"url": step.url, "status": answer.status if answer else None,
                              "location": answer.headers.get("location") if answer else None})
            step = step.redirected_from
        if r and urldefrag(r.url)[0] != urldefrag(url)[0]:
            info["note"] = (f"The page changed its address without loading a new document. "
                            f"Status and headers belong to {r.url}.")
        headers: dict[str, str] = {}
        if r:
            with contextlib.suppress(Exception):
                headers = await asyncio.wait_for(r.all_headers(), 5)
        info.update({
            "how": "Saved by hand in the Trace browser, as the page was at that moment.",
            "final_url": url, "title": title, "http_status": r.status if r else None,
            "status_text": r.status_text if r else "", "headers": headers, "redirects": redirects[::-1],
            "favicon": None, "viewport": shown, "user_agent": agent,
            "browser": f"Chromium {self.version} (Playwright, {'headless' if self.headless else 'visible window'})"})
        return info

    # --- state -----------------------------------------------------------------------------------------------

    def as_dict(self) -> dict[str, Any]:
        return {"open": not self.closed, "active": self.active, "visible": not self.headless,
                "tabs": [t.as_dict() for t in list(self.tabs.values())]}

    def tell(self) -> None:
        hub.broadcast({"type": "browser"})


def _plain(exc: BaseException) -> str:
    text = str(exc).splitlines()[0] if str(exc) else type(exc).__name__
    for sign, said in (("ERR_NAME_NOT_RESOLVED", "This address does not exist, or there is no internet connection"),
                       ("ERR_INTERNET_DISCONNECTED", "There is no internet connection"),
                       ("ERR_CONNECTION", "The site did not accept the connection"),
                       ("ERR_CERT", "The security certificate of this site is not valid"),
                       ("Timeout", "The page is still loading after 45 seconds"),
                       ("needs a browser on this PC", chromium.NONE_HERE),
                       ("has been closed", "The browser window is closed")):
        if sign in str(exc):
            return said
    return text.split(": ", 1)[-1][:300]


# ---------------------------------------------------------------- the one window

_window: BrowserWindow | None = None
_lock = threading.RLock()


def _forget(w: BrowserWindow) -> None:
    global _window
    if _window is w:
        _window = None
    hub.broadcast({"type": "browser"})


def close_window() -> None:
    with _lock:  # a window that is just starting must be there first, or it would outlive its project
        if _window:
            _window.close()


case_mod.before_close.append(close_window)


def window(ctx: CaseContext, start: bool = False) -> BrowserWindow:
    """The open window of this case. A window never outlives its case, so nothing lands in the wrong one."""
    global _window
    with _lock:
        if _window and (_window.closed or _window.ctx is not ctx):
            close_window()
        if not _window:
            if not start:
                raise BrowserError("The browser window is closed")
            if case_mod.current_case() is not ctx:
                raise BrowserError("Another project was opened. Try again.")
            _window = BrowserWindow(ctx)
            ctx.audit.log("browser.start", "browser", "", {"browser": f"Chromium {_window.version}",
                                                           "profile": "fresh, nothing is kept"})
        return _window


def state(ctx: CaseContext) -> dict[str, Any]:
    w = _window
    return w.as_dict() if w and not w.closed and w.ctx is ctx else {
        "open": False, "active": None, "visible": False, "tabs": []}


def open_urls(ctx: CaseContext, urls: list[str], tid: int | None = None) -> dict[str, Any]:
    try:
        checked = [cap.validate_url(u) for u in urls]
    except cap.CaptureError as exc:
        raise BrowserError(str(exc)) from exc
    from playwright.async_api import Error as PlaywrightError

    try:
        w = window(ctx, start=True)
    except PlaywrightError as exc:
        raise BrowserError(_plain(exc)) from exc
    for i, u in enumerate(checked):
        w.call(w.open(u, tid if i == 0 else None))
    return w.as_dict()


# ---------------------------------------------------------------- record

def record(w: BrowserWindow, tid: int, account_id: int | None = None) -> dict[str, Any]:
    """Save the page of a tab as evidence, in a job. Highlights made on it go into the record."""
    from app.api.analysis import start_analysis  # the API module imports the services

    tab = w.tab(tid)
    url = tab.page.url
    if not _is_web(url):
        raise BrowserError("There is no web page in this tab yet")
    if tab.recording:
        raise BrowserError("This page is already being saved")
    tab.recording = True
    ctx = w.ctx

    def tell(ok: bool, text: str) -> None:
        tab.recording = False
        with contextlib.suppress(Exception):
            w.call(_answer(text), 10)
        w.tell()

    async def _answer(text: str) -> None:
        await w.bar(tab, "busy(false)")
        await w.note(tab, text)

    def load(_url: str, work: Path, job: JobContext | None) -> dict[str, Any]:
        if job:
            job.update(0.2, "Saving picture, HTML and MHTML…", force=True)
        return w.call(w.save_page(tab, work), 120, job)

    def run(job: JobContext) -> dict[str, Any]:
        try:
            if tab.page.url != url:
                raise BrowserError("The page changed before it was saved. Try again.")
            marks = [h["id"] for h in loose_highlights(ctx, url)]
            res = cap.capture(ctx, url, job, account_id=account_id, load=load, highlight_ids=marks)
        except JobCancelled:
            tell(False, "Saving cancelled")
            raise
        except (BrowserError, cap.CaptureError) as exc:
            tell(False, f"Not saved: {exc}")
            raise JobError(str(exc)) from exc
        except BaseException:
            tell(False, "Not saved")
            raise
        tell(True, "Saved in the Library")
        if res["new_evidence_ids"]:
            res["analysis_job"] = start_analysis(ctx, evidence_ids=res["new_evidence_ids"])["id"]
        return res

    w.tell()
    return job_to_dict(manager.submit("browser.record", run, ctx.root, f"Saving {url}",
                                      lambda: tell(False, "Saving cancelled")))


# ---------------------------------------------------------------- highlights

def add_highlight(ctx: CaseContext, url: str, title: str, m: dict[str, Any]) -> dict[str, Any]:
    text = str(m["text"])
    h = Highlight(url=url, title=title[:300], text=text, before=str(m.get("before") or "")[:200],
                  after=str(m.get("after") or "")[:200], sha256=hashlib.sha256(text.encode()).hexdigest())
    with ctx.audit.together() as (s, append):
        s.add(h)
        s.flush()
        append("browser.highlight", "highlight", str(h.id), {"url": url, "text": text[:500], "sha256": h.sha256})
        s.refresh(h)
        return cap.highlight_dict(h)


def loose_highlights(ctx: CaseContext, url: str) -> list[dict[str, Any]]:
    """Highlights made on this page that are not part of a recorded page yet."""
    bare = urldefrag(url)[0]
    with ctx.session() as s:
        rows = s.exec(select(Highlight).where(col(Highlight.capture_id).is_(None),
                                              col(Highlight.url).startswith(bare, autoescape=True))).all()
    return [cap.highlight_dict(h) for h in rows if urldefrag(h.url)[0] == bare]


def highlights(ctx: CaseContext) -> list[dict[str, Any]]:
    with ctx.session() as s:
        return [cap.highlight_dict(h) for h in s.exec(select(Highlight).order_by(col(Highlight.id).desc())).all()]


def edit_highlight(ctx: CaseContext, hid: int, note: str) -> dict[str, Any]:
    with ctx.audit.together() as (s, append):
        h = s.get(Highlight, hid)
        if not h:
            raise BrowserError("This highlight no longer exists")
        note = note.strip()
        if h.note != note:
            before, h.note = h.note, note
            s.add(h)
            append("browser.highlight_note", "highlight", str(hid), {"from": before, "to": note})
            s.refresh(h)
        return cap.highlight_dict(h)


def delete_highlight(ctx: CaseContext, hid: int) -> None:
    with ctx.audit.together() as (s, append):
        h = s.get(Highlight, hid)
        if not h:
            raise BrowserError("This highlight no longer exists")
        was = cap.highlight_dict(h)
        s.delete(h)
        append("browser.highlight_delete", "highlight", str(hid), was)
