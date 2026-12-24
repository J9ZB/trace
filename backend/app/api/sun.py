"""Sun and shadow API (SPEC §18, chronolocation)."""

from __future__ import annotations

import datetime as dt
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field, model_validator

from app.api.deps import require_case
from app.core.case import CaseContext
from app.services import sun, sun_lab
from app.services.viewer import ViewerError

router = APIRouter(prefix="/api/sun", tags=["sun"])
KNOWN = (sun.SunError, ViewerError)
XY = tuple[float, float]


def _bad(exc: Exception) -> HTTPException:
    return HTTPException(404 if "no longer exists" in str(exc) else 400, str(exc))


class ShadowIn(BaseModel):
    object: float | None = Field(None, allow_inf_nan=False)
    shadow: float | None = Field(None, allow_inf_nan=False)
    error_pct: float | None = Field(None, allow_inf_nan=False)
    sun_height: float | None = Field(None, allow_inf_nan=False)
    height_error: float | None = Field(None, ge=0, le=45, allow_inf_nan=False)
    low: float | None = Field(None, allow_inf_nan=False)
    high: float | None = Field(None, allow_inf_nan=False)
    shadow_direction: float | None = Field(None, ge=0, le=360, allow_inf_nan=False)
    direction_error: float | None = Field(None, allow_inf_nan=False)


class PhotoIn(BaseModel):
    evidence_id: int
    frame: int | None = Field(None, ge=0)
    fov: float = Field(allow_inf_nan=False)
    fov_error_pct: float = Field(5, ge=0, le=60)
    base: XY
    top: XY | None = None
    tip: XY
    horizon: tuple[XY, XY] | None = None
    click_px: float = Field(3, ge=0, le=100)
    heading: float | None = Field(None, ge=0, le=360)
    heading_error: float = Field(5, ge=0, le=90)


class CheckIn(BaseModel):
    kind: Literal["day", "times", "places"]
    lat: float | None = Field(None, allow_inf_nan=False)
    lon: float | None = Field(None, allow_inf_nan=False)
    date: dt.date
    date_to: dt.date | None = None
    time: dt.time = dt.time(12)
    tz: str = Field("UTC", max_length=80)
    shadow: ShadowIn | None = None
    photo: PhotoIn | None = None

    @model_validator(mode="after")
    def complete(self) -> CheckIn:
        if self.kind != "places" and (self.lat is None or self.lon is None):
            raise ValueError("Choose a place first")
        if self.kind != "day" and self.shadow is None:
            raise ValueError("Describe the shadow first")
        return self


class SaveIn(CheckIn):
    name: str = Field("", max_length=120)


class Place(BaseModel):
    lat: float = Field(allow_inf_nan=False)
    lon: float = Field(allow_inf_nan=False)


@router.post("/check")
def check(body: CheckIn) -> dict[str, Any]:
    """Nothing is saved."""
    try:
        return sun_lab.run(body.kind, body.model_dump())
    except KNOWN as exc:
        raise _bad(exc) from exc


@router.post("/zone")
def zone(body: Place) -> dict[str, Any]:
    try:
        return sun.guess_zone(body.lat, body.lon)
    except KNOWN as exc:
        raise _bad(exc) from exc


@router.get("/photo/{evidence_id}")
def photo(evidence_id: int, frame: int | None = Query(None, ge=0),
          ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    try:
        return sun_lab.photo_info(ctx, evidence_id, frame)
    except KNOWN as exc:
        raise _bad(exc) from exc


@router.post("/measure")
def measure(body: PhotoIn, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    try:
        return sun_lab.measure(ctx, body.model_dump())
    except KNOWN as exc:
        raise _bad(exc) from exc


@router.get("/saved")
def saved(ctx: CaseContext = Depends(require_case)) -> list[dict[str, Any]]:
    return sun_lab.saved(ctx)


@router.post("/saved")
def save(body: SaveIn, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    try:
        return sun_lab.save(ctx, body.kind, body.name, body.model_dump(exclude={"name", "kind"}))
    except KNOWN as exc:
        raise _bad(exc) from exc


@router.delete("/saved/{check_id}")
def delete(check_id: int, ctx: CaseContext = Depends(require_case)) -> dict[str, bool]:
    try:
        sun_lab.delete(ctx, check_id)
    except KNOWN as exc:
        raise _bad(exc) from exc
    return {"ok": True}
