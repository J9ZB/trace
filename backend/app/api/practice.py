"""Practice API (SPEC §18): exercises, tasks, clues, ideas, locked answers and the write-up."""

from __future__ import annotations

import re
from collections.abc import Callable
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from app.api.deps import require_case
from app.core.case import CaseContext
from app.services import practice as pr
from app.services import practice_writeup
from app.services.pdf import PdfError
from app.services.viewer import ViewerError

router = APIRouter(prefix="/api/practice", tags=["practice"])
Row = dict[str, Any]
Text = Field("", max_length=5000)
Kind = Literal["coordinates", "datetime", "distance", "speed", "height", "name"]


def _do(fn: Callable[..., Any], *args: Any) -> Any:
    try:
        return fn(*args)
    except (pr.PracticeError, PdfError, ViewerError) as exc:
        raise HTTPException(404 if "no longer exists" in str(exc) else 400, str(exc)) from exc


class ExerciseIn(BaseModel):
    title: str = Field("", max_length=200)
    url: str = Field("", max_length=2000)
    author: str = Field("", max_length=200)
    difficulty: int = Field(0, ge=0, le=5)


class ExerciseEdit(BaseModel):
    title: str | None = Field(None, max_length=200)
    url: str | None = Field(None, max_length=2000)
    author: str | None = Field(None, max_length=200)
    difficulty: int | None = Field(None, ge=0, le=5)
    note: str | None = Field(None, max_length=20_000)


class MediaIn(BaseModel):
    evidence_ids: list[int] = Field(min_length=1, max_length=200)


class TickIn(BaseModel):
    seconds: int = Field(ge=0, le=pr.MAX_TICK)


class TaskIn(BaseModel):
    question: str = Field(max_length=2000)
    kind: Kind


class TaskEdit(BaseModel):
    question: str | None = Field(None, max_length=2000)
    kind: Kind | None = None
    lesson: str | None = Field(None, max_length=5000)


class AnswerIn(BaseModel):
    value: Row | None = None
    sure: Literal["", "low", "medium", "high"] = ""


class SolutionIn(BaseModel):
    value: Row
    verdict: Literal["right", "partly", "wrong"] | None = None
    lesson: str | None = Field(None, max_length=5000)


class HintIn(BaseModel):
    text: str = Field(max_length=2000)


class ClueIn(BaseModel):
    saw: str | None = Field(None, max_length=5000)
    means: str | None = Field(None, max_length=5000)
    checked: str | None = Field(None, max_length=5000)
    source: str | None = Field(None, max_length=5000)
    confidence: Literal["low", "medium", "high"] | None = None
    evidence_id: int | None = None
    frame: int | None = Field(None, ge=0)
    crop: list[float] | None = Field(None, min_length=4, max_length=4)


class Point(BaseModel):
    side: Literal["for", "against"]
    text: str = Field(max_length=2000)


class IdeaIn(BaseModel):
    text: str | None = Field(None, max_length=2000)
    status: Literal["open", "likely", "rejected"] | None = None
    reason: str | None = Field(None, max_length=2000)
    points: list[Point] | None = Field(None, max_length=100)


class WriteupIn(BaseModel):
    maps: dict[int, str] = {}


def _clue(body: ClueIn) -> Row:
    sent = body.model_dump(exclude_unset=True)
    if "evidence_id" in sent:  # the picture, its frame and its cut-out always change together
        sent |= {"frame": body.frame, "crop": body.crop}
    if sent.get("confidence", "") is None:
        del sent["confidence"]
    return sent


@router.get("")
def overview(ctx: CaseContext = Depends(require_case)) -> Row:
    return pr.overview(ctx)


@router.post("")
def add(body: ExerciseIn, ctx: CaseContext = Depends(require_case)) -> Row:
    return _do(pr.add_exercise, ctx, body.model_dump())


@router.get("/exports/{name}")
def export_file(name: str, ctx: CaseContext = Depends(require_case)) -> FileResponse:
    if not re.fullmatch(r"writeup-[\w-]+\.(pdf|md|jpg|png)", name) or not (ctx.exports / name).is_file():
        raise HTTPException(404, "Export not found")
    return FileResponse(ctx.exports / name, filename=name)


@router.get("/{eid}")
def one(eid: int, ctx: CaseContext = Depends(require_case)) -> Row:
    return _do(pr.get_exercise, ctx, eid)


@router.patch("/{eid}")
def edit(eid: int, body: ExerciseEdit, ctx: CaseContext = Depends(require_case)) -> Row:
    return _do(pr.edit_exercise, ctx, eid, body.model_dump(exclude_none=True))


@router.delete("/{eid}")
def delete(eid: int, ctx: CaseContext = Depends(require_case)) -> dict[str, bool]:
    _do(pr.delete_exercise, ctx, eid)
    return {"ok": True}


@router.post("/{eid}/media")
def add_media(eid: int, body: MediaIn, ctx: CaseContext = Depends(require_case)) -> Row:
    return _do(pr.add_media, ctx, eid, body.evidence_ids)


@router.delete("/{eid}/media/{evidence_id}")
def remove_media(eid: int, evidence_id: int, ctx: CaseContext = Depends(require_case)) -> Row:
    return _do(pr.remove_media, ctx, eid, evidence_id)


@router.post("/{eid}/time")
def tick(eid: int, body: TickIn, ctx: CaseContext = Depends(require_case)) -> dict[str, int]:
    return {"spent_s": _do(pr.tick, ctx, eid, body.seconds)}


@router.post("/{eid}/writeup")
def writeup(eid: int, body: WriteupIn, ctx: CaseContext = Depends(require_case)) -> list[Row]:
    return _do(practice_writeup.write, ctx, eid, body.maps)


@router.post("/{eid}/tasks")
def add_task(eid: int, body: TaskIn, ctx: CaseContext = Depends(require_case)) -> Row:
    return _do(pr.add_task, ctx, eid, body.question, body.kind)


@router.patch("/tasks/{tid}")
def edit_task(tid: int, body: TaskEdit, ctx: CaseContext = Depends(require_case)) -> Row:
    return _do(pr.edit_task, ctx, tid, body.model_dump(exclude_none=True))


@router.delete("/tasks/{tid}")
def delete_task(tid: int, ctx: CaseContext = Depends(require_case)) -> Row:
    return _do(pr.delete_task, ctx, tid)


@router.put("/tasks/{tid}/answer")
def answer(tid: int, body: AnswerIn, ctx: CaseContext = Depends(require_case)) -> Row:
    return _do(pr.set_answer, ctx, tid, body.value, body.sure)


@router.post("/tasks/{tid}/lock")
def lock(tid: int, ctx: CaseContext = Depends(require_case)) -> Row:
    return _do(pr.lock, ctx, tid)


@router.put("/tasks/{tid}/solution")
def solution(tid: int, body: SolutionIn, ctx: CaseContext = Depends(require_case)) -> Row:
    return _do(pr.solve, ctx, tid, body.value, body.verdict, body.lesson)


@router.post("/tasks/{tid}/hints")
def hint(tid: int, body: HintIn, ctx: CaseContext = Depends(require_case)) -> Row:
    return _do(pr.add_hint, ctx, tid, body.text)


@router.post("/tasks/{tid}/clues")
def add_clue(tid: int, body: ClueIn, ctx: CaseContext = Depends(require_case)) -> Row:
    return _do(pr.add_clue, ctx, tid, _clue(body))


@router.patch("/clues/{cid}")
def edit_clue(cid: int, body: ClueIn, ctx: CaseContext = Depends(require_case)) -> Row:
    return _do(pr.edit_clue, ctx, cid, _clue(body))


@router.delete("/clues/{cid}")
def delete_clue(cid: int, ctx: CaseContext = Depends(require_case)) -> Row:
    return _do(pr.delete_clue, ctx, cid)


@router.post("/tasks/{tid}/ideas")
def add_idea(tid: int, body: IdeaIn, ctx: CaseContext = Depends(require_case)) -> Row:
    return _do(pr.add_idea, ctx, tid, body.model_dump(exclude_none=True))


@router.patch("/ideas/{iid}")
def edit_idea(iid: int, body: IdeaIn, ctx: CaseContext = Depends(require_case)) -> Row:
    return _do(pr.edit_idea, ctx, iid, body.model_dump(exclude_none=True))


@router.delete("/ideas/{iid}")
def delete_idea(iid: int, ctx: CaseContext = Depends(require_case)) -> Row:
    return _do(pr.delete_idea, ctx, iid)
