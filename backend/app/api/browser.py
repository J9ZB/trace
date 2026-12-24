"""Capture browser and reverse image search API (SPEC §13)."""

from __future__ import annotations

import re
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, Field

from app.api.deps import require_case
from app.core.case import CaseContext
from app.services import accounts, browser, reverse_search

router = APIRouter(prefix="/api/browser", tags=["browser"])
KNOWN = (browser.BrowserError, reverse_search.ReverseError)


def _bad(exc: Exception) -> HTTPException:
    return HTTPException(404 if "no longer exists" in str(exc) else 400, str(exc))


@router.get("")
def state(ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    return browser.state(ctx)


class OpenIn(BaseModel):
    urls: list[str] = Field(min_length=1, max_length=10)
    tab: int | None = None  # None: a new tab


@router.post("/open")
def open_urls(body: OpenIn, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    try:
        return browser.open_urls(ctx, body.urls, body.tab)
    except KNOWN as exc:
        raise _bad(exc) from exc


@router.post("/close")
def close(ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    browser.close_window()
    return browser.state(ctx)


class ActIn(BaseModel):
    do: Literal["back", "forward", "reload", "front", "close", "zoom"]
    zoom: float | None = Field(None, ge=0.5, le=3)


@router.post("/tabs/{tid}/act")
def act(tid: int, body: ActIn, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    try:
        w = browser.window(ctx)
        w.call(w.act(tid, body.do, body.zoom))
        return browser.state(ctx)
    except KNOWN as exc:
        raise _bad(exc) from exc


@router.post("/tabs/{tid}/highlight")
def highlight(tid: int, ctx: CaseContext = Depends(require_case)) -> dict[str, int]:
    try:
        w = browser.window(ctx)
        return {"on_page": w.call(w.highlight(tid))}
    except KNOWN as exc:
        raise _bad(exc) from exc


class RecordIn(BaseModel):
    account_id: int | None = None


@router.post("/tabs/{tid}/record")
def record(tid: int, body: RecordIn, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    if body.account_id is not None and not accounts.get(ctx, body.account_id):
        raise HTTPException(404, "Account not found")
    try:
        return browser.record(browser.window(ctx), tid, body.account_id)
    except KNOWN as exc:
        raise _bad(exc) from exc


@router.get("/highlights")
def highlights(ctx: CaseContext = Depends(require_case)) -> list[dict[str, Any]]:
    return browser.highlights(ctx)


class NoteIn(BaseModel):
    note: str = Field(max_length=5000)


@router.patch("/highlights/{hid}")
def edit_highlight(hid: int, body: NoteIn, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    try:
        return browser.edit_highlight(ctx, hid, body.note)
    except KNOWN as exc:
        raise _bad(exc) from exc


@router.delete("/highlights/{hid}")
def delete_highlight(hid: int, ctx: CaseContext = Depends(require_case)) -> dict[str, bool]:
    try:
        browser.delete_highlight(ctx, hid)
    except KNOWN as exc:
        raise _bad(exc) from exc
    return {"ok": True}


# ---------------------------------------------------------------- reverse image search

@router.get("/reverse/engines")
def engines() -> list[dict[str, str]]:
    return [{"id": k, **v} for k, v in reverse_search.ENGINES.items()]


class PictureIn(BaseModel):
    evidence_id: int
    frame: int | None = Field(None, ge=0)
    crop: list[float] | None = Field(None, min_length=4, max_length=4)
    engines: list[str] = Field(default_factory=list, max_length=10)


@router.get("/reverse/picture/{evidence_id}")
def picture(evidence_id: int, frame: int | None = Query(None, ge=0),
            ctx: CaseContext = Depends(require_case)) -> Response:
    """The upright picture to choose a part of."""
    try:
        return Response(reverse_search.picture(ctx, evidence_id, frame, None), media_type="image/png")
    except KNOWN as exc:
        raise _bad(exc) from exc


@router.post("/reverse/prepare")
def prepare(body: PictureIn, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    try:
        return reverse_search.prepare(ctx, body.evidence_id, body.frame, body.crop, body.engines)
    except KNOWN as exc:
        raise _bad(exc) from exc


@router.get("/reverse/files/{name}")
def reverse_file(name: str, ctx: CaseContext = Depends(require_case)) -> FileResponse:
    if not re.fullmatch(r"reverse-[\w-]+\.png", name) or not (ctx.exports / name).is_file():
        raise HTTPException(404, "File not found")
    return FileResponse(ctx.exports / name, filename="picture.png")  # says nothing about the case when uploaded
