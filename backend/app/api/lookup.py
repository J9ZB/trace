"""The Look up page: sources that are asked, and tools that work on this PC (SPEC §26)."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, BeforeValidator, Field

from app.api.analysis import start_analysis
from app.api.deps import require_case
from app.core.case import CaseContext
from app.core.jobs import manager
from app.services import reverse_search
from app.services.lookup import codes, detect, grid, hub, mail, offline

router = APIRouter(prefix="/api/lookup", tags=["lookup"])
Row = dict[str, Any]
MOST_PICTURE = 40 << 20


def _whole(v: Any) -> Any:
    """Half a sign, as a cut-off emoji leaves it, cannot be written to a file or sent back."""
    return v.encode("utf-16", "surrogatepass").decode("utf-16", "replace") if isinstance(v, str) else v


Words = Annotated[str, BeforeValidator(_whole)]


class Text(BaseModel):
    text: Words = Field(max_length=200_000)


class AskIn(BaseModel):
    kind: str
    text: Words = Field(min_length=1, max_length=2000)
    sources: list[str] | None = Field(None, max_length=100)
    extra: list[str] = Field([], max_length=10)  # private matters, only when ticked


class PersonIn(BaseModel):
    person: Words = Field(max_length=200)
    domain: Words = Field(max_length=300)


class PictureIn(BaseModel):
    evidence_id: int
    frame: int | None = Field(None, ge=0)
    crop: list[float] | None = Field(None, min_length=4, max_length=4)


@router.get("/kinds")
def kinds() -> list[Row]:
    return [{"id": k, "kind_name": n} for k, n in hub.KIND_NAMES.items()]


@router.post("/detect")
def what_is_it(body: Text) -> list[Row]:
    """What the text can be, the best guess first, each with who could be asked."""
    text = body.text.strip()
    if not text or len(text) > 2000:
        return []
    return [{**hub.options(g.kind, g.target), "problem": g.problem} for g in detect.detect(text)]


@router.post("/options")
def options(body: AskIn) -> Row:
    """The same for a kind the user picked."""
    try:
        g = detect.check(body.kind, body.text)
    except detect.TargetError as exc:
        raise HTTPException(400, str(exc)) from exc
    return {**hub.options(g.kind, g.target), "problem": g.problem}


@router.post("")
def ask(body: AskIn, ctx: CaseContext = Depends(require_case)) -> Row:
    try:
        return hub.start(ctx, body.kind, body.text, body.sources, body.extra)
    except (detect.TargetError, hub.LookUpError) as exc:
        raise HTTPException(400, str(exc)) from exc


@router.get("")
def history(ctx: CaseContext = Depends(require_case)) -> list[Row]:
    return hub.history(ctx)


@router.get("/{lookup_id}")
def one(lookup_id: int, ctx: CaseContext = Depends(require_case)) -> Row:
    return _get(ctx, lookup_id)


def _get(ctx: CaseContext, lookup_id: int) -> Row:
    try:
        return hub.get(ctx, lookup_id)
    except hub.LookUpError as exc:
        raise HTTPException(404, str(exc)) from exc


@router.post("/{lookup_id}/stop")
def stop(lookup_id: int, ctx: CaseContext = Depends(require_case)) -> dict[str, bool]:
    job = _get(ctx, lookup_id)["job"]
    return {"stopped": bool(job and manager.cancel(job))}


@router.delete("/{lookup_id}")
def delete(lookup_id: int, ctx: CaseContext = Depends(require_case)) -> dict[str, bool]:
    _get(ctx, lookup_id)
    try:
        hub.delete(ctx, lookup_id)
    except hub.LookUpError as exc:
        raise HTTPException(400, str(exc)) from exc
    return {"ok": True}


@router.post("/{lookup_id}/save")
def save(lookup_id: int, ctx: CaseContext = Depends(require_case)) -> Row:
    _get(ctx, lookup_id)
    try:
        made = hub.to_library(ctx, lookup_id)
    except hub.LookUpError as exc:
        raise HTTPException(400, str(exc)) from exc
    start_analysis(ctx, evidence_ids=[made["id"]])
    return made


@router.get("/{lookup_id}/raw/{name}")
def raw(lookup_id: int, name: str, ctx: CaseContext = Depends(require_case)) -> FileResponse:
    """An answer as it came. Always as plain text: a page of somebody else never runs inside Trace."""
    known = {f["file"] for x in _get(ctx, lookup_id).get("sources", []) for f in x.get("files", [])}
    path = hub.folder(ctx, lookup_id) / name
    if name not in known or not path.is_file():
        raise HTTPException(404, "This answer is not there any more")
    return FileResponse(path, media_type="text/plain; charset=utf-8", headers={"X-Content-Type-Options": "nosniff"})


# ---------------------------------------------------------------- tools on this PC

@router.post("/tools/decode")
def decode(body: Text) -> Row:
    return {"decoded": offline.decode(body.text), "times": offline.times_in(body.text)}


@router.post("/tools/hashes")
def hashes(body: Text) -> list[dict[str, str]]:
    return offline.hashes_of(body.text)


@router.post("/tools/coordinates")
def coordinates(body: Text) -> list[Row]:
    try:
        return offline.coordinates(body.text)
    except (grid.GridError, ValueError) as exc:
        raise HTTPException(400, str(exc)) from exc


@router.post("/tools/mail")
def mail_headers(body: Text) -> Row:
    try:
        return mail.read(body.text)
    except mail.MailError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.post("/tools/addresses")
def addresses(body: PersonIn) -> list[str]:
    try:
        domain = detect.check("domain", body.domain).target
    except detect.TargetError as exc:
        raise HTTPException(400, str(exc)) from exc
    return offline.addresses(body.person, domain)


@router.post("/tools/codes")
def codes_in_item(body: PictureIn, ctx: CaseContext = Depends(require_case)) -> list[Row]:
    try:
        return codes.read(reverse_search.picture(ctx, body.evidence_id, body.frame, body.crop, 4000))
    except (reverse_search.ReverseError, ValueError) as exc:
        raise HTTPException(400, str(exc)) from exc


@router.post("/tools/codes/upload")
def codes_in_file(file: UploadFile = File(...)) -> list[Row]:
    """A picture that is only read and not kept."""
    data = file.file.read(MOST_PICTURE + 1)
    if len(data) > MOST_PICTURE:
        raise HTTPException(400, "This picture is too large")
    try:
        return codes.read(data)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
