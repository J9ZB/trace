"""Practice (SPEC §18): exercises with clues, ideas and an answer that is locked before the solution is written down.

Nothing here is filled in for the user: errors and progress are computed only from what they answered and checked.
"""

from __future__ import annotations

import json
import math
import re
from datetime import date, datetime, time
from typing import Any

from sqlmodel import Session, col, select

from app.core.case import CaseContext
from app.models import Clue, Evidence, Exercise, ExerciseMedia, ExerciseTask, Idea, utcnow_iso
from app.services import landmark as lm
from app.services.analysis import thumb_path

KINDS = {"coordinates": "Place", "datetime": "Date or time", "distance": "Distance", "speed": "Speed",
         "height": "Height", "name": "Name or object"}
SURE = ("low", "medium", "high")
VERDICTS = ("right", "partly", "wrong")
UNITS: dict[str, dict[str, float]] = {
    "distance": {"m": 1, "km": 1000, "mi": 1609.344, "ft": 0.3048, "nmi": 1852},
    "height": {"m": 1, "ft": 0.3048},
    "speed": {"km/h": 1, "m/s": 3.6, "mph": 1.609344, "kn": 1.852},
}
BASE = {"distance": "m", "height": "m", "speed": "km/h"}
CLUE_TEXT = ("saw", "means", "checked", "source")
MAX_TICK = 60
GRALHIX = re.compile(r"gralhix\.com/list-of-osint-exercises/osint-exercise-(\d+)", re.I)


class PracticeError(Exception):
    """Shown to the user."""


# ---------------------------------------------------------------- answers

def clean_answer(kind: str, v: dict[str, Any]) -> dict[str, Any]:
    """The answer in one fixed form, with the text to show. Raises when it is not an answer of this kind."""
    if kind == "coordinates":
        try:
            lon, lat = lm.check_point(float(v["lon"]), float(v["lat"]))
        except (KeyError, TypeError, ValueError) as exc:
            raise PracticeError("Give a latitude and a longitude") from exc
        except lm.LandmarkError as exc:
            raise PracticeError(str(exc)) from exc
        return {"lat": lat, "lon": lon, "text": f"{lat:.6f}, {lon:.6f}"}
    if kind == "datetime":
        try:
            d = date.fromisoformat(v["date"]) if v.get("date") else None
            t = time.fromisoformat(v["time"]).replace(tzinfo=None, microsecond=0) if v.get("time") else None
        except (TypeError, ValueError) as exc:
            raise PracticeError("This is not a date or a time") from exc
        if not d and not t:
            raise PracticeError("Give a date, a time, or both")
        clock = t.isoformat("seconds" if t.second else "minutes") if t else None
        return {"date": d.isoformat() if d else None, "time": clock,
                "text": " ".join(x for x in (d.isoformat() if d else "", clock or "") if x)}
    if kind in UNITS:
        try:
            value = float(v["value"])
            factor = UNITS[kind][v["unit"]]
        except (KeyError, TypeError, ValueError) as exc:
            raise PracticeError("Give a number and its unit") from exc
        if not (math.isfinite(value) and 0 < value < 1e12):
            raise PracticeError("The number must be larger than zero")
        return {"value": value, "unit": v["unit"], "base": value * factor, "text": f"{value:g} {v['unit']}"}
    text = str(v.get("text") or "").strip()
    if not text:
        raise PracticeError("Write your answer first")
    return {"text": text[:2000]}


def span(minutes: float) -> str:
    m = round(minutes, 1)
    if m < 120:
        return f"{m:g} min"
    if m < 2880:
        return f"{int(m // 60)} h {round(m % 60)} min"
    return f"{m / 1440:.1f} days"


def compare(kind: str, mine: dict[str, Any], real: dict[str, Any], verdict: str | None) -> dict[str, Any]:
    """The error, always in the same unit per kind: metres, minutes or percent."""
    if kind == "coordinates":
        m = lm.measure([[mine["lon"], mine["lat"]], [real["lon"], real["lat"]]])["total_m"]
        return {"error": m, "unit": "m", "text": f"{m:.0f} m away" if m < 1000 else f"{m / 1000:,.2f} km away"}
    if kind == "datetime":
        if mine["date"] and real["date"]:
            both = bool(mine["time"] and real["time"])
            a, b = (datetime.combine(date.fromisoformat(x["date"]), time.fromisoformat(x["time"]) if both else time())
                    for x in (mine, real))
            minutes = abs((a - b).total_seconds()) / 60
            part = "" if both else ("the date only" if mine["time"] or real["time"] else "")
            note = f" (compared {part})" if part else ""
            text = "the same" if not minutes else (f"{minutes / 1440:.0f} days off" if not both and minutes != 1440
                                                   else "1 day off" if not both else f"{span(minutes)} off")
            return {"error": minutes, "unit": "min", "text": text + note}
        if mine["time"] and real["time"]:
            a2, b2 = (time.fromisoformat(x["time"]) for x in (mine, real))
            d = abs((a2.hour - b2.hour) * 60 + a2.minute - b2.minute + (a2.second - b2.second) / 60)
            d = min(d, 1440 - d)  # 23:50 and 00:10 are 20 minutes apart
            note = " (compared the time only)" if mine["date"] or real["date"] else ""
            return {"error": d, "unit": "min", "text": ("the same" if not d else f"{span(d)} off") + note}
        raise PracticeError("Your answer has only a date and the solution only a time, or the other way round, "
                            "so they cannot be compared")
    if kind in UNITS:
        off = (mine["base"] - real["base"]) / real["base"] * 100
        unit = BASE[kind]
        diff = f"{abs(mine['base'] - real['base']):,.4g} {unit}"
        text = "the same" if abs(off) < 0.05 else f"{abs(off):.1f} % too {'high' if off > 0 else 'low'} ({diff})"
        return {"error": abs(off), "unit": "%", "text": text}
    if verdict not in VERDICTS:
        raise PracticeError("Say whether your answer was right")
    return {"error": {"right": 0, "partly": 50, "wrong": 100}[verdict], "unit": "verdict", "verdict": verdict,
            "text": {"right": "right", "partly": "partly right", "wrong": "wrong"}[verdict]}


# ---------------------------------------------------------------- reading

def _load(s: Session, model: Any, row_id: int, what: str) -> Any:
    row = s.get(model, row_id)
    if not row:
        raise PracticeError(f"This {what} no longer exists")
    return row


def _j(text: str) -> Any:
    return json.loads(text) if text else None


def _clue(c: Clue, t: ExerciseTask, names: dict[int | None, str]) -> dict[str, Any]:
    return {**c.model_dump(exclude={"crop_json"}), "crop": _j(c.crop_json), "evidence_name": names.get(c.evidence_id),
            "late": bool(t.locked_at and c.updated_at > t.locked_at)}


def _task(s: Session, t: ExerciseTask) -> dict[str, Any]:
    clues = s.exec(select(Clue).where(Clue.task_id == t.id).order_by(col(Clue.id))).all()
    ideas = s.exec(select(Idea).where(Idea.task_id == t.id).order_by(col(Idea.id))).all()
    used = {c.evidence_id for c in clues if c.evidence_id}
    names = dict(s.exec(select(Evidence.id, Evidence.original_name).where(col(Evidence.id).in_(used))).all())
    d = t.model_dump(exclude={"answer_json", "solution_json", "hints_json", "result_json"})
    return {**d, "answer": _j(t.answer_json), "solution": _j(t.solution_json), "result": _j(t.result_json),
            "hints": json.loads(t.hints_json), "clues": [_clue(c, t, names) for c in clues],
            "ideas": [{**i.model_dump(exclude={"points_json"}), "points": json.loads(i.points_json),
                       "late": bool(t.locked_at and i.updated_at > t.locked_at)} for i in ideas]}


def _tasks(s: Session, eid: int) -> list[ExerciseTask]:
    q = select(ExerciseTask).where(ExerciseTask.exercise_id == eid).order_by(col(ExerciseTask.id))
    return list(s.exec(q).all())


def get_exercise(ctx: CaseContext, eid: int) -> dict[str, Any]:
    with ctx.session() as s:
        e = _load(s, Exercise, eid, "exercise")
        media = s.exec(select(Evidence).join(ExerciseMedia, col(ExerciseMedia.evidence_id) == Evidence.id)
                       .where(ExerciseMedia.exercise_id == eid).order_by(col(ExerciseMedia.id))).all()
        return {**e.model_dump(), "tasks": [_task(s, t) for t in _tasks(s, eid)],
                "media": [{"id": m.id, "name": m.original_name, "kind": m.kind, "sha256": m.sha256,
                           "has_thumb": thumb_path(ctx, m).exists()} for m in media]}


def overview(ctx: CaseContext) -> dict[str, Any]:
    """All exercises, and every checked task in the order it was checked: the only source for progress."""
    with ctx.session() as s:
        tasks: dict[int, list[ExerciseTask]] = {}
        for t in s.exec(select(ExerciseTask).order_by(col(ExerciseTask.id))).all():
            tasks.setdefault(t.exercise_id, []).append(t)
        first: dict[int, int] = {}
        for m, kind in s.exec(select(ExerciseMedia, Evidence.kind).join(
                Evidence, col(ExerciseMedia.evidence_id) == Evidence.id).order_by(col(ExerciseMedia.id))).all():
            if kind in ("image", "video"):
                first.setdefault(m.exercise_id, m.evidence_id)
        rows, checked = [], []
        for e in s.exec(select(Exercise).order_by(col(Exercise.id).desc())).all():
            mine = tasks.get(e.id or 0, [])
            rows.append({**e.model_dump(), "picture": first.get(e.id or 0), "tasks": len(mine),
                         "locked": sum(1 for t in mine if t.locked_at),
                         "checked": sum(1 for t in mine if t.solution_at), "kinds": sorted({t.kind for t in mine})})
            for t in mine:
                if t.result_json:
                    checked.append({**json.loads(t.result_json), "task": t.id, "exercise": e.id, "title": e.title,
                                    "question": t.question, "kind": t.kind, "sure": t.sure, "at": t.solution_at,
                                    "hints": len(json.loads(t.hints_json)), "spent_s": t.locked_spent_s})
        return {"exercises": rows, "checked": sorted(checked, key=lambda c: c["at"])}


# ---------------------------------------------------------------- exercises

def _line(text: str | None, what: str = "") -> str:
    text = " ".join((text or "").split())
    if what and not text:
        raise PracticeError(f"Give the {what} a name" if what == "exercise" else f"Write the {what} first")
    return text


def _url(url: str | None) -> str:
    url = (url or "").strip()
    if not url:
        return ""
    if not re.match(r"^[a-z][a-z0-9+.-]*://", url, re.I):
        url = "https://" + url
    if not re.match(r"^https?://[^\s/]+\.[^\s]+$", url, re.I):
        raise PracticeError("This is not the address of a web page")
    return url


def add_exercise(ctx: CaseContext, v: dict[str, Any]) -> dict[str, Any]:
    url = _url(v.get("url"))
    number = GRALHIX.search(url)
    title = _line(v.get("title")) or (f"OSINT exercise {number[1].zfill(3)}" if number else "")
    e = Exercise(title=_line(title, "exercise"), url=url, difficulty=v.get("difficulty") or 0,
                 author=_line(v.get("author")) or ("Sofia Santos" if number else ""))
    with ctx.audit.together() as (s, append):
        s.add(e)
        s.flush()
        append("practice.exercise_add", "exercise", str(e.id), {"title": e.title, "url": e.url, "author": e.author})
        eid = e.id or 0
    return get_exercise(ctx, eid)


def _change(row: Any, values: dict[str, Any]) -> dict[str, Any]:
    changed = {k: [getattr(row, k), v] for k, v in values.items() if getattr(row, k) != v}
    for k, (_, v) in changed.items():
        setattr(row, k, v)
    return changed


def edit_exercise(ctx: CaseContext, eid: int, v: dict[str, Any]) -> dict[str, Any]:
    if "title" in v:
        v["title"] = _line(v["title"], "exercise")
    if "url" in v:
        v["url"] = _url(v["url"])
    with ctx.audit.together() as (s, append):
        e = _load(s, Exercise, eid, "exercise")
        changed = _change(e, v)
        if changed:
            s.add(e)
            append("practice.exercise_edit", "exercise", str(eid), {"changed": changed})
    return get_exercise(ctx, eid)


def delete_exercise(ctx: CaseContext, eid: int) -> None:
    """The pictures stay in the library. What was written goes into the log entry."""
    was = get_exercise(ctx, eid)
    with ctx.audit.together() as (s, append):
        e = _load(s, Exercise, eid, "exercise")
        for t in _tasks(s, eid):
            _drop_task(s, t)
        for m in s.exec(select(ExerciseMedia).where(ExerciseMedia.exercise_id == eid)).all():
            s.delete(m)
        s.flush()
        s.delete(e)
        append("practice.exercise_delete", "exercise", str(eid), was)


def add_media(ctx: CaseContext, eid: int, ids: list[int]) -> dict[str, Any]:
    with ctx.audit.together() as (s, append):
        _load(s, Exercise, eid, "exercise")
        have = set(s.exec(select(ExerciseMedia.evidence_id).where(ExerciseMedia.exercise_id == eid)).all())
        new = [i for i in dict.fromkeys(ids) if i not in have]
        for i in new:
            _load(s, Evidence, i, "item")
            s.add(ExerciseMedia(exercise_id=eid, evidence_id=i))
        if new:
            append("practice.media_add", "exercise", str(eid), {"evidence_ids": new})
    return get_exercise(ctx, eid)


def remove_media(ctx: CaseContext, eid: int, evidence_id: int) -> dict[str, Any]:
    with ctx.audit.together() as (s, append):
        m = s.exec(select(ExerciseMedia).where(ExerciseMedia.exercise_id == eid,
                                               ExerciseMedia.evidence_id == evidence_id)).first()
        if m:
            s.delete(m)
            append("practice.media_remove", "exercise", str(eid), {"evidence_id": evidence_id})
    return get_exercise(ctx, eid)


def tick(ctx: CaseContext, eid: int, seconds: int) -> int:
    """The screen counts while it is open and in front. Not in the log on its own: locking an answer writes it down."""
    with ctx.session() as s:
        e = _load(s, Exercise, eid, "exercise")
        e.spent_s += max(0, min(MAX_TICK, seconds))
        s.add(e)
        s.commit()
        return int(e.spent_s)


# ---------------------------------------------------------------- tasks

def _kind(kind: str) -> str:
    if kind not in KINDS:
        raise PracticeError("Unknown kind of answer")
    return kind


def add_task(ctx: CaseContext, eid: int, question: str, kind: str) -> dict[str, Any]:
    t = ExerciseTask(exercise_id=eid, question=_line(question, "question"), kind=_kind(kind))
    with ctx.audit.together() as (s, append):
        _load(s, Exercise, eid, "exercise")
        s.add(t)
        s.flush()
        append("practice.task_add", "exercise_task", str(t.id), {"exercise": eid, "question": t.question, "kind": kind})
    return get_exercise(ctx, eid)


def edit_task(ctx: CaseContext, tid: int, v: dict[str, Any]) -> dict[str, Any]:
    with ctx.audit.together() as (s, append):
        t = _load(s, ExerciseTask, tid, "task")
        eid = t.exercise_id
        if t.locked_at and v.keys() - {"lesson"}:
            raise PracticeError("The answer is locked, so the question cannot be changed any more")
        if "question" in v:
            v["question"] = _line(v["question"], "question")
        if "kind" in v and _kind(v["kind"]) != t.kind:
            v["answer_json"] = ""  # an answer of the old kind has no meaning for the new one
        changed = _change(t, v)
        if changed:
            s.add(t)
            append("practice.task_edit", "exercise_task", str(tid), {"exercise": eid, "changed": changed})
    return get_exercise(ctx, eid)


def _drop_task(s: Session, t: ExerciseTask) -> None:
    for model in (Clue, Idea):
        for row in s.exec(select(model).where(model.task_id == t.id)).all():
            s.delete(row)
    s.flush()
    s.delete(t)


def delete_task(ctx: CaseContext, tid: int) -> dict[str, Any]:
    with ctx.audit.together() as (s, append):
        t = _load(s, ExerciseTask, tid, "task")
        eid, was = t.exercise_id, _task(s, t)
        _drop_task(s, t)
        append("practice.task_delete", "exercise_task", str(tid), was)
    return get_exercise(ctx, eid)


def set_answer(ctx: CaseContext, tid: int, value: dict[str, Any] | None, sure: str) -> dict[str, Any]:
    """A draft. It can be changed until it is locked."""
    if sure and sure not in SURE:
        raise PracticeError("Unknown confidence")
    with ctx.audit.together() as (s, append):
        t = _load(s, ExerciseTask, tid, "task")
        eid = t.exercise_id
        if t.locked_at:
            raise PracticeError("The answer is locked and cannot be changed any more")
        new = json.dumps(clean_answer(t.kind, value), ensure_ascii=False) if value else ""
        changed = _change(t, {"answer_json": new, "sure": sure})
        if changed:
            s.add(t)
            append("practice.answer", "exercise_task", str(tid), {"answer": _j(new), "sure": sure})
    return get_exercise(ctx, eid)


def lock(ctx: CaseContext, tid: int) -> dict[str, Any]:
    with ctx.audit.together() as (s, append):
        t = _load(s, ExerciseTask, tid, "task")
        eid = t.exercise_id
        if t.locked_at:
            raise PracticeError("The answer is already locked")
        if not t.answer_json:
            raise PracticeError("Write your answer first")
        t.locked_at = utcnow_iso()
        t.locked_spent_s = _load(s, Exercise, eid, "exercise").spent_s
        s.add(t)
        append("practice.lock", "exercise_task", str(tid), {
            "exercise": eid, "question": t.question, "answer": _j(t.answer_json), "sure": t.sure,
            "locked_at": t.locked_at, "spent_s": t.locked_spent_s, "hints": len(json.loads(t.hints_json))})
    return get_exercise(ctx, eid)


def solve(ctx: CaseContext, tid: int, value: dict[str, Any], verdict: str | None,
          lesson: str | None) -> dict[str, Any]:
    """The published solution, only after the answer is locked. A typing mistake in it can be corrected later."""
    with ctx.audit.together() as (s, append):
        t = _load(s, ExerciseTask, tid, "task")
        eid = t.exercise_id
        if not t.locked_at:
            raise PracticeError("Lock your answer before you write down the solution")
        real = clean_answer(t.kind, value)
        result = compare(t.kind, _j(t.answer_json), real, verdict)
        changed = _change(t, {"solution_json": json.dumps(real, ensure_ascii=False),
                              "result_json": json.dumps(result, ensure_ascii=False),
                              "lesson": t.lesson if lesson is None else lesson.strip()})
        if changed:
            t.solution_at = t.solution_at or utcnow_iso()
            s.add(t)
            append("practice.check", "exercise_task", str(tid), {
                "exercise": eid, "answer": _j(t.answer_json), "solution": real, "result": result, "lesson": t.lesson})
    return get_exercise(ctx, eid)


def add_hint(ctx: CaseContext, tid: int, text: str) -> dict[str, Any]:
    with ctx.audit.together() as (s, append):
        t = _load(s, ExerciseTask, tid, "task")
        eid = t.exercise_id
        if t.locked_at:
            raise PracticeError("The answer is locked, so a hint no longer counts")
        hint = {"text": _line(text, "hint"), "at": utcnow_iso()}
        t.hints_json = json.dumps([*json.loads(t.hints_json), hint], ensure_ascii=False)
        s.add(t)
        append("practice.hint", "exercise_task", str(tid), hint)
    return get_exercise(ctx, eid)


# ---------------------------------------------------------------- clues and ideas

def _clue_values(s: Session, v: dict[str, Any], old: Clue | None) -> dict[str, Any]:
    out: dict[str, Any] = {k: (v[k] or "").strip() for k in CLUE_TEXT if k in v}
    if not out.get("saw", old.saw if old else ""):
        raise PracticeError("Write down what you saw")
    if "confidence" in v:
        if v["confidence"] not in SURE:
            raise PracticeError("Unknown confidence")
        out["confidence"] = v["confidence"]
    if "evidence_id" in v:
        ev = _load(s, Evidence, v["evidence_id"], "picture") if v["evidence_id"] is not None else None
        if ev and ev.kind not in ("image", "video"):
            raise PracticeError("Only a part of a picture or a video can be marked")
        try:
            crop = json.dumps(lm.check_crop(v["crop"])) if ev and v.get("crop") else ""
        except lm.LandmarkError as exc:
            raise PracticeError(str(exc)) from exc
        out |= {"evidence_id": ev.id if ev else None, "crop_json": crop,
                "frame": (v.get("frame") or 0) if ev and ev.kind == "video" else None}
    return out


def add_clue(ctx: CaseContext, tid: int, v: dict[str, Any]) -> dict[str, Any]:
    with ctx.audit.together() as (s, append):
        t = _load(s, ExerciseTask, tid, "task")
        eid = t.exercise_id
        values = _clue_values(s, v, None)
        now = utcnow_iso()
        c = Clue(task_id=tid, created_at=now, updated_at=now, **values)
        s.add(c)
        s.flush()
        append("practice.clue_add", "clue", str(c.id), {"task": tid, **values})
    return get_exercise(ctx, eid)


def edit_clue(ctx: CaseContext, cid: int, v: dict[str, Any]) -> dict[str, Any]:
    with ctx.audit.together() as (s, append):
        c = _load(s, Clue, cid, "clue")
        eid = _load(s, ExerciseTask, c.task_id, "task").exercise_id
        changed = _change(c, _clue_values(s, v, c))
        if changed:
            c.updated_at = utcnow_iso()
            s.add(c)
            append("practice.clue_edit", "clue", str(cid), {"task": c.task_id, "changed": changed})
    return get_exercise(ctx, eid)


def delete_clue(ctx: CaseContext, cid: int) -> dict[str, Any]:
    with ctx.audit.together() as (s, append):
        c = _load(s, Clue, cid, "clue")
        eid, was = _load(s, ExerciseTask, c.task_id, "task").exercise_id, c.model_dump()
        s.delete(c)
        append("practice.clue_delete", "clue", str(cid), was)
    return get_exercise(ctx, eid)


def _idea_values(v: dict[str, Any], old: Idea | None) -> dict[str, Any]:
    out: dict[str, Any] = {}
    if "text" in v or not old:
        out["text"] = _line(v.get("text"), "idea")
    if "points" in v:
        points = [{"side": p["side"], "text": _line(p["text"])} for p in v["points"]]
        out["points_json"] = json.dumps([p for p in points if p["text"]], ensure_ascii=False)
    for k in ("status", "reason"):
        if k in v:
            out[k] = v[k].strip()
    status = out.get("status", old.status if old else "open")
    if status == "rejected" and not out.get("reason", old.reason if old else ""):
        raise PracticeError("Write down why you reject this idea")
    return out


def add_idea(ctx: CaseContext, tid: int, v: dict[str, Any]) -> dict[str, Any]:
    values = _idea_values(v, None)
    with ctx.audit.together() as (s, append):
        eid = _load(s, ExerciseTask, tid, "task").exercise_id
        now = utcnow_iso()
        i = Idea(task_id=tid, created_at=now, updated_at=now, **values)
        s.add(i)
        s.flush()
        append("practice.idea_add", "idea", str(i.id), {"task": tid, **values})
    return get_exercise(ctx, eid)


def edit_idea(ctx: CaseContext, iid: int, v: dict[str, Any]) -> dict[str, Any]:
    with ctx.audit.together() as (s, append):
        i = _load(s, Idea, iid, "idea")
        eid = _load(s, ExerciseTask, i.task_id, "task").exercise_id
        changed = _change(i, _idea_values(v, i))
        if changed:
            i.updated_at = utcnow_iso()
            s.add(i)
            append("practice.idea_edit", "idea", str(iid), {"task": i.task_id, "changed": changed})
    return get_exercise(ctx, eid)


def delete_idea(ctx: CaseContext, iid: int) -> dict[str, Any]:
    with ctx.audit.together() as (s, append):
        i = _load(s, Idea, iid, "idea")
        eid, was = _load(s, ExerciseTask, i.task_id, "task").exercise_id, i.model_dump()
        s.delete(i)
        append("practice.idea_delete", "idea", str(iid), was)
    return get_exercise(ctx, eid)
