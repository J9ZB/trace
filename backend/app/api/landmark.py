"""Landmark API (SPEC §12): saved maps, pins, measurements, place search, exports."""

from __future__ import annotations

import re
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, Field

from app.api.deps import require_case
from app.core.case import CaseContext
from app.services import landmark as lm
from app.services import landmark_export as ex
from app.services import places

router = APIRouter(prefix="/api/landmark", tags=["landmark"])
KNOWN = (lm.LandmarkError, places.PlaceError)
Points = list[tuple[float, float]]


def _bad(exc: Exception) -> HTTPException:
    return HTTPException(404 if "no longer exists" in str(exc) else 400, str(exc))


class NameIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)


@router.get("/maps")
def maps(ctx: CaseContext = Depends(require_case)) -> list[dict[str, Any]]:
    return lm.list_projects(ctx)


@router.post("/maps")
def add_map(body: NameIn, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    try:
        return lm.add_project(ctx, body.name)
    except KNOWN as exc:
        raise _bad(exc) from exc


@router.get("/maps/{pid}")
def get_map(pid: int, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    try:
        return lm.get_project(ctx, pid)
    except KNOWN as exc:
        raise _bad(exc) from exc


@router.patch("/maps/{pid}")
def rename_map(pid: int, body: NameIn, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    try:
        return lm.rename_project(ctx, pid, body.name)
    except KNOWN as exc:
        raise _bad(exc) from exc


@router.delete("/maps/{pid}")
def delete_map(pid: int, ctx: CaseContext = Depends(require_case)) -> dict[str, bool]:
    try:
        lm.delete_project(ctx, pid)
    except KNOWN as exc:
        raise _bad(exc) from exc
    return {"ok": True}


class SearchIn(BaseModel):
    text: str = Field(max_length=8000)
    near: tuple[float, float] | None = None  # [longitude, latitude] of the middle of the map


@router.post("/search")
def search(body: SearchIn) -> list[dict[str, Any]]:
    """Coordinates, a map address, a plus code, or a name that is looked up at OpenStreetMap."""
    try:
        near = (body.near[1], body.near[0]) if body.near else None
        try:
            found = places.find(body.text, near)
        except places.JustWords:
            found = places.by_name(body.text, near)
        return [p.as_dict() for p in found]
    except KNOWN as exc:
        raise _bad(exc) from exc


class MeasureIn(BaseModel):
    points: Points = Field(max_length=lm.MAX_POINTS)
    kind: Literal["distance", "area"] = "distance"


@router.post("/measure")
def measure(body: MeasureIn) -> dict[str, Any]:
    """The exact values for a line that is still being drawn. Nothing is saved."""
    try:
        return lm.measure([lm.check_point(*p) for p in body.points], body.kind)
    except KNOWN as exc:
        raise _bad(exc) from exc


# ---------------------------------------------------------------- pins

class PinIn(BaseModel):
    lat: float = Field(allow_inf_nan=False)
    lon: float = Field(allow_inf_nan=False)
    label: str = Field("", max_length=200)
    note: str = Field("", max_length=10_000)
    colour: str = "#2dd4bf"
    icon: str = "pin"
    evidence_id: int | None = None
    frame: int | None = Field(None, ge=0)
    crop: list[float] | None = Field(None, min_length=4, max_length=4)
    how: str = Field("", max_length=300)


class PinEdit(BaseModel):
    lat: float | None = Field(None, allow_inf_nan=False)
    lon: float | None = Field(None, allow_inf_nan=False)
    label: str | None = Field(None, max_length=200)
    note: str | None = Field(None, max_length=10_000)
    colour: str | None = None
    icon: str | None = None
    evidence_id: int | None = None
    frame: int | None = Field(None, ge=0)
    crop: list[float] | None = Field(None, min_length=4, max_length=4)


@router.post("/maps/{pid}/pins")
def add_pin(pid: int, body: PinIn, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    try:
        return lm.add_pin(ctx, pid, body.model_dump())
    except KNOWN as exc:
        raise _bad(exc) from exc


@router.post("/maps/{pid}/pins/from-items")
def pins_from_items(pid: int, ctx: CaseContext = Depends(require_case)) -> dict[str, int]:
    try:
        return lm.pin_located_items(ctx, pid)
    except KNOWN as exc:
        raise _bad(exc) from exc


@router.patch("/pins/{pin_id}")
def edit_pin(pin_id: int, body: PinEdit, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    values = body.model_dump(exclude_unset=True)
    if any(values.get(k, "") is None for k in ("lat", "lon", "label", "note", "colour", "icon")):
        raise HTTPException(422, "A value is missing")
    try:
        return lm.edit_pin(ctx, pin_id, values)
    except KNOWN as exc:
        raise _bad(exc) from exc


@router.delete("/pins/{pin_id}")
def delete_pin(pin_id: int, ctx: CaseContext = Depends(require_case)) -> dict[str, bool]:
    try:
        lm.delete_pin(ctx, pin_id)
    except KNOWN as exc:
        raise _bad(exc) from exc
    return {"ok": True}


@router.get("/pins/{pin_id}/photo")
def pin_photo(pin_id: int, size: int = Query(480, ge=64, le=1600),
              ctx: CaseContext = Depends(require_case)) -> Response:
    try:
        return Response(lm.photo(ctx, pin_id, size), media_type="image/png")
    except KNOWN as exc:
        raise _bad(exc) from exc


# ---------------------------------------------------------------- lines, areas, links

class ShapeIn(BaseModel):
    kind: Literal["distance", "area", "link"]
    label: str = Field("", max_length=200)
    colour: str = "#ffa047"
    points: Points | None = Field(None, max_length=lm.MAX_POINTS)
    pin_a: int | None = None
    pin_b: int | None = None


class ShapeEdit(BaseModel):
    label: str | None = Field(None, max_length=200)
    colour: str | None = None
    duration_s: float | None = Field(None, allow_inf_nan=False)  # null takes it away


@router.post("/maps/{pid}/shapes")
def add_shape(pid: int, body: ShapeIn, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    try:
        return lm.add_shape(ctx, pid, body.model_dump())
    except KNOWN as exc:
        raise _bad(exc) from exc


@router.patch("/shapes/{shape_id}")
def edit_shape(shape_id: int, body: ShapeEdit, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    try:
        sent = body.model_dump(exclude_unset=True)
        return lm.edit_shape(ctx, shape_id, {k: v for k, v in sent.items() if v is not None or k == "duration_s"})
    except KNOWN as exc:
        raise _bad(exc) from exc


@router.delete("/shapes/{shape_id}")
def delete_shape(shape_id: int, ctx: CaseContext = Depends(require_case)) -> dict[str, bool]:
    try:
        lm.delete_shape(ctx, shape_id)
    except KNOWN as exc:
        raise _bad(exc) from exc
    return {"ok": True}


# ---------------------------------------------------------------- exports

class PictureIn(BaseModel):
    png_base64: str = Field(max_length=60_000_000)
    view: dict[str, Any] = Field(default_factory=dict, max_length=20)


@router.post("/maps/{pid}/export/{kind}")
def export(pid: int, kind: Literal["kml", "geojson"], ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    try:
        return (ex.export_kml if kind == "kml" else ex.export_geojson)(ctx, pid)
    except KNOWN as exc:
        raise _bad(exc) from exc


@router.post("/maps/{pid}/picture")
def export_picture(pid: int, body: PictureIn, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    try:
        return ex.export_png(ctx, pid, body.png_base64, body.view)
    except KNOWN as exc:
        raise _bad(exc) from exc


@router.get("/exports/{name}")
def export_file(name: str, ctx: CaseContext = Depends(require_case)) -> FileResponse:
    if not re.fullmatch(r"landmark-[\w-]+\.(png|kml|geojson)", name) or not (ctx.exports / name).is_file():
        raise HTTPException(404, "Export not found")
    return FileResponse(ctx.exports / name, filename=name)
