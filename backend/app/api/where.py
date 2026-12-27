"""Where is it? Countries from clues, things near each other, the sky of a day, wide pictures, file marks (SPEC §21)."""

from __future__ import annotations

import json
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import date
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from pydantic import BaseModel, Field

from app.api.analysis import start_analysis
from app.api.deps import require_case
from app.core.case import CaseContext
from app.core.jobs import JobContext, job_to_dict, manager
from app.models import Evidence, Metadata
from app.services import clues, nearby, origin, sky, stitch, tongues, viewer
from app.services.metadata import _exif_thumbnail
from app.services.sun import SunError

router = APIRouter(prefix="/api/where", tags=["where"])


@contextmanager
def readable() -> Iterator[None]:
    """What the user can act on becomes an answer instead of an error page."""
    try:
        yield
    except (clues.ClueError, tongues.TongueError, nearby.NearbyError, sky.SkyError, SunError, viewer.ViewerError,
            origin.OriginError) as exc:
        raise HTTPException(400, str(exc)) from exc


def _ev(ctx: CaseContext, evidence_id: int) -> Evidence:
    with ctx.session() as s:
        ev = s.get(Evidence, evidence_id)
    if not ev:
        raise HTTPException(404, "This item no longer exists")
    return ev


@router.get("/clues")
def found_clues(ctx: CaseContext = Depends(require_case)) -> list[dict[str, Any]]:
    return clues.found(ctx)


@router.get("/phone")
def phone(text: str = Query(max_length=60)) -> dict[str, Any]:
    with readable():
        return clues.phone(text)


class WordsIn(BaseModel):
    text: str = Field(max_length=3000)


@router.post("/language")
def language(body: WordsIn) -> dict[str, Any]:
    with readable():
        return tongues.read(body.text)


@router.get("/things")
def things() -> list[dict[str, str]]:
    return nearby.catalogue()


class Thing(BaseModel):
    key: str = Field("", max_length=40)
    name: str = Field("", max_length=60)
    within_m: float = Field(200, ge=1, le=5000)


class NearIn(BaseModel):
    box: tuple[float, float, float, float]
    things: list[Thing] = Field(min_length=1, max_length=4)


@router.post("/nearby")
def near(body: NearIn) -> dict[str, Any]:
    with readable():
        return nearby.search(body.box, [t.model_dump() for t in body.things])


@router.get("/satellites")
def satellites() -> list[dict[str, str]]:
    return [{"key": k, "name": v[0], "first": v[2].isoformat(), "when": v[3]} for k, v in sky.SATELLITES.items()]


@router.get("/weather")
def weather(lat: float, lon: float, on: date) -> dict[str, Any]:
    with readable():
        return sky.day(lat, lon, on)


class DaysIn(BaseModel):
    lat: float
    lon: float
    first: date
    last: date
    hour_from: int = Field(9, ge=0, le=23)
    hour_to: int = Field(17, ge=0, le=23)
    sky: Literal["", "clear", "cloudy"] = ""
    rain: Literal["", "rain", "dry"] = ""
    wind_from: float | None = Field(None, ge=0, le=360)
    temp_min: float | None = None
    temp_max: float | None = None


@router.post("/days")
def days(b: DaysIn) -> dict[str, Any]:
    with readable():
        return sky.days(b.lat, b.lon, b.first, b.last, b.hour_from, b.hour_to, b.sky, b.rain, b.wind_from, b.temp_min,
                        b.temp_max)


@router.get("/satellite")
def satellite(lat: float, lon: float, on: date, name: str = "terra", wide: float = Query(3, ge=0.5, le=20)) -> Response:
    with readable():
        data, box = sky.picture(lat, lon, on, name, wide)
    return Response(data, media_type="image/jpeg", headers={
        "X-Box": json.dumps(box), "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"})


class WideIn(BaseModel):
    ids: list[int] = Field(min_length=1, max_length=stitch.MOST_PICTURES)
    t0: float | None = Field(None, ge=0)
    t1: float | None = Field(None, ge=0)


@router.post("/wide")
def wide(body: WideIn, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    items = [_ev(ctx, i) for i in dict.fromkeys(body.ids)]
    if items[0].kind == "video":
        if len(items) > 1:
            raise HTTPException(400, "Choose one video, or only pictures")
    elif any(e.kind != "image" for e in items) or len(items) < 2:
        raise HTTPException(400, "Choose one video, or at least two pictures that overlap")

    def work(j: JobContext) -> dict[str, Any]:
        made = stitch.make(ctx, j, items, body.t0, body.t1)
        start_analysis(ctx, evidence_ids=[made["id"]])
        return made

    title = f"Wide picture from {items[0].original_name if len(items) == 1 else f'{len(items)} pictures'}"
    return job_to_dict(manager.submit("wide.make", work, ctx.root, title, one_at_a_time=True))


@router.get("/marks/{evidence_id}")
def marks(evidence_id: int, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    ev = _ev(ctx, evidence_id)
    with ctx.session() as s:
        m = s.get(Metadata, evidence_id)
    exif = json.loads(m.raw_exiftool_json) if m and m.raw_exiftool_json else {}
    with readable():
        return origin.marks(viewer.original_path(ctx, ev), ev.original_name, exif, m.thumb_mismatch if m else None)


@router.get("/marks/{evidence_id}/preview")
def preview(evidence_id: int, ctx: CaseContext = Depends(require_case)) -> Response:
    with readable():
        small = _exif_thumbnail(viewer.original_path(ctx, _ev(ctx, evidence_id)))
    if not small or small[:2] != b"\xff\xd8":
        raise HTTPException(404, "There is no preview inside this file")
    return Response(small, media_type="image/jpeg", headers={"X-Content-Type-Options": "nosniff"})


@router.post("/marks/{evidence_id}/take-out")
def take_out(evidence_id: int, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    ev = _ev(ctx, evidence_id)
    with readable():
        made = origin.take_out(ctx, ev, viewer.original_path(ctx, ev))
    if made["new"]:
        start_analysis(ctx, evidence_ids=[made["id"]])
    return made
