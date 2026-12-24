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
          board.router, audio.router):
    app.include_router(r)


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
