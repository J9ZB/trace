"""FastAPI entry point. Serves the API and, when built, the frontend from frontend/dist."""

from __future__ import annotations

import asyncio
import logging
import mimetypes
import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.datastructures import Headers, MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send
from starlette.websockets import WebSocketClose

from app.api import (
    accounts,
    analysis,
    audio,
    board,
    browser,
    cases,
    collect,
    compare,
    evidence,
    jobs,
    landmark,
    log,
    lookup,
    models3d,
    objects,
    pins,
    posts,
    practice,
    report,
    session,
    sun,
    system,
    terrain,
    texts,
    timeline,
    viewer,
    where,
)
from app.core import case as case_mod
from app.core import paths, safety
from app.core.config import APP_NAME, APP_VERSION
from app.core.jobs import manager
from app.core.ws import hub

log_start = logging.getLogger("trace")
FRONTEND_DIST = Path(os.environ.get("TRACE_FRONTEND_DIST") or paths.find("frontend/dist"))


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    hub.bind_loop(asyncio.get_running_loop())
    if not os.environ.get("TRACE_NO_WORKSPACE"):
        try:
            await asyncio.to_thread(case_mod.open_last)
        except Exception:  # the app must start; Home shows the reason and offers to try again
            log_start.exception("The workspace could not be opened")
    yield
    await asyncio.to_thread(manager.stop_all)
    case_mod.close_case()


# Windows reads these from the registry, where they are often plain text or missing. Then lines and shapes on
# the maps are missing.
for ending in (".js", ".mjs"):
    mimetypes.add_type("text/javascript", ending)

# no /docs: that page loads its scripts from another website
app = FastAPI(title=APP_NAME, version=APP_VERSION, lifespan=lifespan, docs_url=None, redoc_url=None)

for r in (system.router, cases.router, evidence.router, analysis.router, log.router, jobs.router, accounts.router,
          posts.router, collect.router, session.router, timeline.router, viewer.router, texts.router, objects.router,
          board.router, audio.router, terrain.router, landmark.router,
          browser.router, models3d.router, compare.router, sun.router, practice.router,
          pins.router, report.router, where.router, lookup.router):
    app.include_router(r)


class AskAgain:
    """Item numbers restart in every case, so a browser may not reuse an API answer on its own judgement."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or not scope["path"].startswith("/api/"):
            return await self.app(scope, receive, send)

        async def tagged(message: Message) -> None:
            if message["type"] == "http.response.start":
                MutableHeaders(scope=message).setdefault("Cache-Control", "no-cache")
            await send(message)

        await self.app(scope, receive, tagged)


app.add_middleware(AskAgain)


class OnlyThisPc:
    """Trace answers only its own page. Without this, any website open on this PC could send it orders, or open a
    file of the Library in a tab of its own."""

    HOSTS = {"localhost", "127.0.0.1", "::1", "testserver"}

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] in ("http", "websocket"):
            h = Headers(scope=scope)
            host = h.get("host", "")
            strange = _host(f"//{host}") not in self.HOSTS or h.get("origin", f"http://{host}") != f"http://{host}"
            other = scope["path"].startswith("/api/") and h.get("sec-fetch-site") in ("cross-site", "same-site")
            if strange or other:
                if scope["type"] == "websocket":
                    return await WebSocketClose(1008)(scope, receive, send)
                return await JSONResponse({"detail": "Only Trace's own page may do this"}, 403)(scope, receive, send)
        await self.app(scope, receive, send)


def _host(address: str) -> str:
    try:
        return (urlsplit(address).hostname or "").lower()
    except ValueError:
        return ""


app.add_middleware(OnlyThisPc)


class NothingRuns:
    """Only the program's own scripts may run in its window, and nothing at all in a file that is opened from it."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            return await self.app(scope, receive, send)

        async def tagged(message: Message) -> None:
            if message["type"] == "http.response.start":
                h = MutableHeaders(scope=message)
                h["X-Content-Type-Options"] = "nosniff"
                h["Cross-Origin-Resource-Policy"] = "same-origin"
                if policy := safety.policy_for(scope["path"], h.get("content-type", "")):
                    h["Content-Security-Policy"] = policy
            await send(message)

        await self.app(scope, receive, tagged)


app.add_middleware(NothingRuns)


@app.exception_handler(case_mod.CaseError)
async def case_error_handler(_req: Request, exc: case_mod.CaseError) -> JSONResponse:
    return JSONResponse({"detail": str(exc)}, status_code=400)


if FRONTEND_DIST.is_dir():
    assets = FRONTEND_DIST / "assets"
    if assets.is_dir():
        app.mount("/assets", StaticFiles(directory=assets), name="assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    async def spa(full_path: str) -> FileResponse:
        if full_path.startswith("api/"):
            raise HTTPException(404)
        f = (FRONTEND_DIST / full_path).resolve()
        if full_path and f.is_file() and FRONTEND_DIST.resolve() in f.parents:
            return FileResponse(f)
        return FileResponse(FRONTEND_DIST / "index.html")
