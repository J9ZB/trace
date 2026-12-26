"""The write-up of an exercise as Markdown and PDF. It arranges what the user wrote and adds no findings of its own."""

from __future__ import annotations

import re
from datetime import UTC, datetime
from typing import Any

from sqlmodel import col, select

from app.core import config
from app.core.case import CaseContext
from app.models import AuditLog, Evidence
from app.services import landmark as lm
from app.services.doc_out import DocOut, jpeg, png_bytes, utc
from app.services.practice import KINDS, PracticeError, get_exercise
from app.services.viewer import ViewerError

SURE = {"low": "not sure", "medium": "fairly sure", "high": "very sure", "": "not said"}
STATUS = {"open": "still open", "likely": "most likely", "rejected": "ruled out"}


def _time(seconds: int) -> str:
    if seconds < 60:
        return "less than a minute"
    h, m = divmod(round(seconds / 60), 60)
    return f"{h} h {m} min" if h else f"{m} min"


def _png(data: str) -> bytes:
    try:
        return png_bytes(data)
    except ValueError as exc:
        raise PracticeError("The map picture is damaged") from exc


def _lock_hash(ctx: CaseContext, tid: int) -> str:
    with ctx.session() as s:
        e = s.exec(select(AuditLog).where(AuditLog.action == "practice.lock", AuditLog.target_id == str(tid))
                   .order_by(col(AuditLog.id).desc())).first()
        return e.entry_hash if e else ""


def write(ctx: CaseContext, eid: int, maps: dict[int, str]) -> list[dict[str, Any]]:
    e = get_exercise(ctx, eid)
    if not e["tasks"]:
        raise PracticeError("Add a task first")
    pictures = {tid: _png(data) for tid, data in maps.items()}
    slug = re.sub(r"[^A-Za-z0-9]+", "-", e["title"]).strip("-")[:40] or "exercise"
    o = DocOut(ctx, f"writeup-{datetime.now(UTC).strftime('%Y%m%d-%H%M%S-%f')[:-3]}-{slug}",
               "practice.writeup", "/api/practice/exports/", {"exercise": eid})
    o.head(1, e["title"])
    facts = [["Exercise by", e["author"]], ["Page", e["url"]],
             ["Worked out by", "" if ctx.examiner() == "you" else ctx.examiner()],
             ["Difficulty", f"{e['difficulty']} of 5" if e["difficulty"] else ""], ["Time spent", _time(e["spent_s"])],
             ["Written", f"{datetime.now(UTC):%Y-%m-%d %H:%M} UTC with {config.APP_NAME} {config.APP_VERSION}"]]
    o.table((["", ""], [f for f in facts if f[1]]))
    o.text(e["note"])
    if e["media"]:
        o.head(2, "Material")
        with ctx.session() as s:
            for m in e["media"]:
                ev = s.get(Evidence, m["id"])
                if ev and m["kind"] == "image":
                    try:
                        o.picture(f"-m{m['id']}.jpg", jpeg(lm.cutout(ctx, ev, None, None)[0]), m["name"])
                    except ViewerError:
                        o.text(f"{m['name']} could not be opened.")
        o.table((["File", "SHA-256"], [[m["name"], m["sha256"]] for m in e["media"]]))
    for n, t in enumerate(e["tasks"], 1):
        o.head(2, f"{n}. {t['question']}")
        _task(ctx, o, t, pictures.get(t["id"]))
    return o.finish(e["title"])


def _task(ctx: CaseContext, o: DocOut, t: dict[str, Any], picture: bytes | None) -> None:
    if t["answer"]:
        a = t["answer"]
        o.h.append("<div class='answer'>")
        o.text(a["text"], "Answer")
        lines = [["Kind of answer", KINDS[t["kind"]]], ["How sure", SURE[t["sure"]]]]
        if t["locked_at"]:
            lines += [["Locked", utc(t["locked_at"])], ["Time spent until then", _time(t["locked_spent_s"])],
                      ["Log entry", _lock_hash(ctx, t["id"])]]
        else:
            lines.append(["Locked", "no, this is still a draft"])
        o.table((["", ""], lines))
        if t["solution"]:
            o.text(t["solution"]["text"], "Published solution")
            o.text(t["result"]["text"], "Difference")
        o.h.append("</div>")
    else:
        o.text("No answer yet.")
    if picture:
        o.picture(f"-t{t['id']}-map.png", picture, "Map with the answer")
    if t["clues"]:
        o.head(3, "Clues")
    for i, c in enumerate(t["clues"], 1):
        o.h.append("<div class='clue'>")
        o.text(c["saw"], f"{i}. Seen")
        if c["evidence_id"]:
            with ctx.session() as s:
                ev = s.get(Evidence, c["evidence_id"])
            if ev:
                try:
                    o.picture(f"-c{c['id']}.jpg", jpeg(lm.cutout(ctx, ev, c["frame"], c["crop"])[0]), c["saw"])
                except ViewerError:
                    o.text("The picture could not be opened.")
                where = ev.original_name + (f", frame {c['frame'] + 1}" if c["frame"] is not None else "")
                o.text(where + (" (cut out)" if c["crop"] else ""), "Picture")
        o.text(c["means"], "Suggests")
        o.text(c["checked"], "Checked by")
        o.text(c["source"], "Source")
        o.text(SURE[c["confidence"]] + (", written after the answer was locked" if c["late"] else ""), "How sure")
        o.h.append("</div>")
    if t["ideas"]:
        o.head(3, "Ideas")
        for i in t["ideas"]:
            sides = {s: "; ".join(p["text"] for p in i["points"] if p["side"] == s) for s in ("for", "against")}
            late = ", written after the answer was locked" if i["late"] else ""
            o.text(f"{i['text']} ({STATUS[i['status']]}{late})", "Idea")
            o.text(sides["for"], "For")
            o.text(sides["against"], "Against")
            if i["status"] == "rejected":
                o.text(i["reason"], "Reason")
    if t["hints"]:
        o.text("\n".join(h["text"] for h in t["hints"]), "Hints used")
    o.text(t["lesson"], "What I learned")
