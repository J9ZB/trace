"""Pinned list API (SPEC §3)."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from app.api.deps import require_case
from app.core.case import CaseContext
from app.services import pins

router = APIRouter(prefix="/api/pins", tags=["pins"])
Row = dict[str, Any]


def _do(fn: Callable[..., Any], *args: Any) -> Any:
    try:
        return fn(*args)
    except pins.PinError as exc:
        raise HTTPException(404 if "no longer exists" in str(exc) else 400, str(exc)) from exc


class PinIn(BaseModel):
    kind: Literal["evidence", "post", "place", "audio", "horizon", "sun", "lookup"]
    ref_id: int
    frame: int | None = Field(None, ge=0)
    section_id: int | None = None


class PinEdit(BaseModel):
    note: str = Field(max_length=5000)


class SectionIn(BaseModel):
    name: str = Field(max_length=200)


class SectionEdit(BaseModel):
    name: str | None = Field(None, max_length=200)
    text: str | None = Field(None, max_length=20_000)


class Part(BaseModel):
    section_id: int | None = None
    pins: list[int] = Field(max_length=10_000)


class Layout(BaseModel):
    layout: list[Part] = Field(max_length=1000)


@router.get("")
def get_pins(ctx: CaseContext = Depends(require_case)) -> Row:
    return pins.overview(ctx)


@router.post("")
def add_pin(body: PinIn, ctx: CaseContext = Depends(require_case)) -> Row:
    return _do(pins.add, ctx, body.kind, body.ref_id, body.frame, body.section_id)


@router.post("/sections")
def add_section(body: SectionIn, ctx: CaseContext = Depends(require_case)) -> Row:
    return _do(pins.add_section, ctx, body.name)


@router.patch("/sections/{sid}")
def edit_section(sid: int, body: SectionEdit, ctx: CaseContext = Depends(require_case)) -> Row:
    return _do(pins.edit_section, ctx, sid, body.name, body.text)


@router.delete("/sections/{sid}")
def delete_section(sid: int, ctx: CaseContext = Depends(require_case)) -> Row:
    _do(pins.delete_section, ctx, sid)
    return {"deleted": sid}


@router.put("/order")
def arrange(body: Layout, ctx: CaseContext = Depends(require_case)) -> Row:
    return _do(pins.arrange, ctx, [p.model_dump() for p in body.layout])


@router.patch("/{pid}")
def edit_pin(pid: int, body: PinEdit, ctx: CaseContext = Depends(require_case)) -> Row:
    return _do(pins.edit, ctx, pid, body.note)


@router.delete("/{pid}")
def delete_pin(pid: int, ctx: CaseContext = Depends(require_case)) -> Row:
    _do(pins.remove, ctx, pid)
    return {"deleted": pid}
