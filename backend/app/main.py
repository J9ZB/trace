"""FastAPI entry point. Serves the API and, when built, the frontend from frontend/dist."""

from __future__ import annotations

import asyncio
import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.api import (
    accounts,
    analysis,
    audio,
    board,
    cases,
    collect,
    evidence,
    jobs,
    log,
    objects,
    posts,
    session,
    system,
    terrain,
    texts,
    timeline,
    viewer,
)
from app.core import case as case_mod
from app.core.config import APP_NAME, APP_VERSION
from app.core.ws import hub

FRONTEND_DIST = Path(os.environ.get("TRACE_FRONTEND_DIST",
                                    Path(__file__).resolve().parents[2] / "frontend" / "dist"))


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    hub.bind_loop(asyncio.get_running_loop())
    yield
    case_mod.close_case()


app = FastAPI(title=APP_NAME, version=APP_VERSION, lifespan=lifespan)

for r in (system.router, cases.router, evidence.router, analysis.router, log.router, jobs.router, accounts.router,
          posts.router, collect.router, session.router, timeline.router, viewer.router, texts.router, objects.router,
          board.router, audio.router, terrain.router):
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
