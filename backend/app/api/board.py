"""Investigation board: load, autosave (one batch = one transaction = one audit entry), snapshots, exports."""

from __future__ import annotations

import base64
import binascii
import hashlib
import io
import re
import uuid
from datetime import UTC, datetime
from typing import Any
from xml.etree import ElementTree

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import FileResponse
from PIL import Image
from pydantic import BaseModel, Field

from app.api.deps import require_case
from app.core.case import CaseContext
from app.services import board

router = APIRouter(prefix="/api/board", tags=["board"])

PNG_SIG = b"\x89PNG\r\n\x1a\n"
MAX_IMAGE = 60_000_000
MAX_PIXELS = 120_000_000
EXPORT_RE = re.compile(r"^board-[0-9]{8}-[0-9]{6}-[0-9a-f]{4}\.(png|svg|pdf)$")


@router.get("")
def get_board(ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    return board.load(ctx)


class Upsert(BaseModel):
    cards: list[dict[str, Any]] = Field(default_factory=list)
    groups: list[dict[str, Any]] = Field(default_factory=list)
    edges: list[dict[str, Any]] = Field(default_factory=list)


class Remove(BaseModel):
    cards: list[str] = Field(default_factory=list)
    groups: list[str] = Field(default_factory=list)
    edges: list[str] = Field(default_factory=list)


class Changes(BaseModel):
    case: str  # which case the client loaded: a late autosave must never land in another case
    revision: int
    upsert: Upsert = Field(default_factory=Upsert)
    remove: Remove = Field(default_factory=Remove)


def _apply(ctx: CaseContext, revision: int, upsert: dict[str, Any], remove: dict[str, Any]) -> dict[str, Any]:
    try:
        return board.apply(ctx, revision, upsert, remove)
    except board.RevisionConflict as exc:
        raise HTTPException(409, "The board was changed in another window") from exc
    except board.BoardError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.post("/changes")
def save_changes(body: Changes, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    if body.case != str(ctx.root):
        raise HTTPException(409, "Another project is open now")
    return _apply(ctx, body.revision, body.upsert.model_dump(), body.remove.model_dump())


class SendIn(BaseModel):
    case: str  # the case the sending screen shows: its item numbers mean other items in another case
    type: str
    ref_id: int | None = None
    data: dict[str, Any] = Field(default_factory=dict)
    w: float = 240
    h: float = 210


@router.post("/send")
def send(body: SendIn, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    """Add one card from another screen (viewer, drawers, timeline); the server picks a free place."""
    if body.case != str(ctx.root):
        raise HTTPException(409, "Another project is open now")
    with board._write_lock:
        with ctx.session() as s:
            rev = board._revision(s)
            x, y = board.free_spot(s, body.w, body.h)
        card = {"id": uuid.uuid4().hex, "type": body.type, "ref_id": body.ref_id, "data": body.data,
                "x": x, "y": y, "w": body.w, "h": body.h}
        res = _apply(ctx, rev, {"cards": [card]}, {})
    return {"card": card, **res}


# ---------------------------------------------------------------- snapshots (map and 3D cards)

def _png(raw: str) -> bytes:
    try:
        data = base64.b64decode(raw.split(",", 1)[-1], validate=True)
    except (binascii.Error, ValueError) as exc:
        raise HTTPException(400, "Not valid base64") from exc
    if not data.startswith(PNG_SIG) or len(data) > MAX_IMAGE:
        raise HTTPException(400, "Not a PNG image, or too large")
    try:
        with Image.open(io.BytesIO(data)) as im:
            if im.width * im.height > MAX_PIXELS:
                raise HTTPException(400, "The image is too large")
            im.verify()
    except (OSError, SyntaxError, Image.DecompressionBombError) as exc:
        raise HTTPException(400, "The PNG image is damaged") from exc
    return data


class AssetIn(BaseModel):
    png_base64: str


@router.post("/assets")
def save_asset(body: AssetIn, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    """Store a card snapshot, named by its SHA-256 so the same picture is kept once."""
    data = _png(body.png_base64)
    sha = hashlib.sha256(data).hexdigest()
    p = board.asset_dir(ctx) / f"{sha}.png"
    if not p.exists():
        p.parent.mkdir(parents=True, exist_ok=True)
        tmp = p.with_name(f"{sha}.{uuid.uuid4().hex}.tmp")
        tmp.write_bytes(data)
        tmp.replace(p)
        ctx.audit.log("board.snapshot", "board_asset", p.name, {"sha256": sha, "size": len(data)})
    return {"name": p.name}


@router.get("/assets/{name}")
def get_asset(name: str, ctx: CaseContext = Depends(require_case)) -> FileResponse:
    p = board.asset_dir(ctx) / name
    if not board.ASSET_RE.match(name) or not p.is_file():
        raise HTTPException(404, "Snapshot not found")
    return FileResponse(p, media_type="image/png", headers={"Cache-Control": "max-age=31536000, immutable"})


# ---------------------------------------------------------------- export

class ExportIn(BaseModel):
    format: str  # png | svg | pdf
    png_base64: str | None = None
    svg: str | None = None
    scope: str = "board"  # board | selection
    cards: int = 0


def _svg(text: str) -> bytes:
    """Only our own kind of drawing is stored: well-formed SVG, no scripts, no outside links."""
    data = text.encode("utf-8")
    if len(data) > MAX_IMAGE or "<!DOCTYPE" in text or "<!ENTITY" in text:
        raise HTTPException(400, "Not an SVG image, or too large")
    try:
        root = ElementTree.fromstring(data)
    except ElementTree.ParseError as exc:
        raise HTTPException(400, "Not an SVG image") from exc
    if root.tag != "{http://www.w3.org/2000/svg}svg":
        raise HTTPException(400, "Not an SVG image")
    for el in root.iter():
        tag = str(el.tag).rsplit("}", 1)[-1].lower()
        if tag in ("script", "foreignobject", "iframe"):
            raise HTTPException(400, f"SVG element not allowed: {tag}")
        for k, v in el.attrib.items():
            name = k.rsplit("}", 1)[-1].lower()
            if name.startswith("on") or (name == "href" and not v.startswith(("data:image/", "#"))):
                raise HTTPException(400, f"SVG attribute not allowed: {name}")
    return data


@router.post("/export")
def export(body: ExportIn, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    if body.format == "svg" and body.svg:
        data = _svg(body.svg)
    elif body.format in ("png", "pdf") and body.png_base64:
        data = _png(body.png_base64)
        if body.format == "pdf":
            buf = io.BytesIO()
            with Image.open(io.BytesIO(data)) as im:
                im.convert("RGB").save(buf, "PDF", resolution=144.0, quality=92, title=f"{ctx.info().name}: board")
            data = buf.getvalue()
    else:
        raise HTTPException(400, "format must be png, svg or pdf, with its image")
    name = f"board-{datetime.now(UTC).strftime('%Y%m%d-%H%M%S')}-{uuid.uuid4().hex[:4]}.{body.format}"
    ctx.exports.mkdir(parents=True, exist_ok=True)
    (ctx.exports / name).write_bytes(data)
    sha = hashlib.sha256(data).hexdigest()
    ctx.audit.log("board.export", "export", name, {"sha256": sha, "size": len(data), "format": body.format,
                                                   "scope": body.scope, "cards": body.cards})
    return {"name": name, "sha256": sha, "size": len(data), "url": f"/api/board/exports/{name}"}


@router.get("/exports/{name}")
def get_export(name: str, download: bool = Query(False), ctx: CaseContext = Depends(require_case)) -> FileResponse:
    p = ctx.exports / name
    if not EXPORT_RE.match(name) or not p.is_file():
        raise HTTPException(404, "Export not found")
    media = {"png": "image/png", "svg": "image/svg+xml", "pdf": "application/pdf"}[p.suffix[1:]]
    csp = {"Content-Security-Policy": "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'"}
    return FileResponse(p, media_type=media, filename=f"{ctx.info().slug}-{name}",
                        content_disposition_type="attachment" if download else "inline",
                        headers=csp if p.suffix == ".svg" else None)
