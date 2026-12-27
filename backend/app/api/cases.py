from __future__ import annotations

import json
import shutil
import uuid
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel
from sqlalchemy.exc import SQLAlchemyError
from sqlmodel import func, select

from app.api.deps import require_case
from app.core import case as case_mod
from app.core import config
from app.core.case import CaseContext, CaseError
from app.core.jobs import job_to_dict, manager
from app.core.words import count
from app.models import Account, AuditLog, Evidence, Post
from app.services import case_archive

router = APIRouter(prefix="/api/cases", tags=["cases"])


class CaseCreate(BaseModel):
    name: str
    description: str = ""
    timezone_default: str = "UTC"
    examiner_name: str = ""


class CaseUpdate(BaseModel):
    name: str | None = None
    description: str | None = None
    timezone_default: str | None = None
    examiner_name: str | None = None


class OpenRequest(BaseModel):
    path: str


class ImportPathRequest(BaseModel):
    path: str


def _check_tz(tz: str) -> None:
    try:
        ZoneInfo(tz)
    except (ZoneInfoNotFoundError, ValueError) as exc:
        raise HTTPException(400, f"Unknown timezone: {tz}") from exc


def _summary(path: Path) -> dict[str, Any] | None:
    """Read basic info about a case folder without opening it as the current case."""
    import sqlite3

    db = path / case_mod.DB_NAME
    if not db.exists():
        return None
    try:
        con = sqlite3.connect(f"file:{db.as_posix()}?mode=ro", uri=True)
        try:
            row = con.execute("SELECT name, description, created_at, examiner_name FROM case_info LIMIT 1").fetchone()
            n = con.execute("SELECT COUNT(*) FROM evidence").fetchone()[0]
        finally:
            con.close()
    except sqlite3.Error:
        return {"path": str(path), "name": path.name, "error": "This project could not be read"}
    if not row:
        return None
    return {"path": str(path), "name": row[0], "description": row[1], "created_at": row[2],
            "examiner_name": row[3], "evidence_count": n, "is_workspace": path == case_mod.workspace_path()}


def current_payload(ctx: CaseContext) -> dict[str, Any]:
    info = ctx.info()
    with ctx.session() as s:
        n_ev = s.exec(select(func.count()).select_from(Evidence)).one()
        n_log = s.exec(select(func.count()).select_from(AuditLog)).one()
        kinds = dict(s.exec(select(Evidence.kind, func.count()).group_by(Evidence.kind)).all())
        total_size = s.exec(select(func.coalesce(func.sum(Evidence.size), 0))).one()
        accounts = [a.model_dump() for a in s.exec(select(Account))]
        n_posts = s.exec(select(func.count()).select_from(Post)).one()
        cur = s.get(Account, info.current_account_id) if info.current_account_id else None
    return {**info.model_dump(), "path": str(ctx.root), "evidence_count": n_ev, "log_count": n_log,
            "evidence_by_kind": kinds, "evidence_bytes": total_size, "accounts": accounts, "post_count": n_posts,
            "current_account": cur.model_dump() if cur else None,
            "is_workspace": ctx.root == case_mod.workspace_path()}


@router.get("")
def list_cases() -> dict[str, Any]:
    s = config.load_settings()
    seen: set[str] = set()
    recent: list[dict[str, Any]] = []
    for p in s.recent_cases:
        info = _summary(Path(p))
        if info:
            recent.append(info)
            seen.add(str(Path(p).resolve()))
    in_root: list[dict[str, Any]] = []
    root = Path(s.cases_root)
    if root.is_dir():
        for d in sorted(root.iterdir()):
            if d.is_dir() and str(d.resolve()) not in seen:
                info = _summary(d)
                if info:
                    in_root.append(info)
    cur = case_mod.current_case()
    return {"cases_root": str(root), "recent": recent, "in_root": in_root,
            "current": str(cur.root) if cur else None}


@router.post("")
def create_case(body: CaseCreate) -> dict[str, Any]:
    _check_tz(body.timezone_default)
    try:
        folder = case_mod.create_case_folder(body.name, body.description, body.timezone_default,
                                             body.examiner_name)
        ctx = case_mod.open_case(folder)
    except CaseError as exc:
        raise HTTPException(400, str(exc)) from exc
    ctx.audit.log("case.create", "case", ctx.info().id or "", body.model_dump() | {"path": str(folder)})
    ctx.audit.log("case.open", "case", ctx.info().id or "", {"path": str(folder)})
    return current_payload(ctx)


@router.post("/open")
def open_case(body: OpenRequest) -> dict[str, Any]:
    try:
        ctx = case_mod.open_case(Path(body.path))
    except CaseError as exc:
        raise HTTPException(400, str(exc)) from exc
    ctx.audit.log("case.open", "case", ctx.info().id or "", {"path": str(ctx.root)})
    return current_payload(ctx)


@router.post("/workspace")
def open_workspace() -> dict[str, Any]:
    """Back to the personal workspace."""
    before = case_mod.current_case()
    if before is not None and before.root == case_mod.workspace_path():
        return current_payload(before)
    try:
        return current_payload(case_mod.open_workspace())
    except (CaseError, OSError, SQLAlchemyError) as exc:
        raise HTTPException(400, f"Your workspace could not be opened: {exc}") from exc


@router.post("/close")
def close_case() -> dict[str, Any]:
    ctx = case_mod.current_case()
    if ctx:
        ctx.audit.log("case.close", "case", ctx.info().id or "", {"path": str(ctx.root)})
    case_mod.close_case()
    return {"ok": True}


@router.post("/forget")
def forget_case(body: OpenRequest) -> dict[str, Any]:
    """Remove a case from the recent list (does not touch its folder)."""
    config.forget_recent_case(body.path)
    return {"ok": True}


@router.get("/current")
def get_current() -> dict[str, Any] | None:
    ctx = case_mod.current_case()
    return current_payload(ctx) if ctx else None


@router.patch("/current")
def update_current(body: CaseUpdate, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    changes = body.model_dump(exclude_none=True)
    if "timezone_default" in changes:
        _check_tz(changes["timezone_default"])
    if "name" in changes and not changes["name"].strip():
        raise HTTPException(400, "A project name is required")
    with ctx.session() as s:
        info = ctx.info()
        before = {k: getattr(info, k) for k in changes}
        for k, v in changes.items():
            setattr(info, k, v)
        s.add(info)
        s.commit()
    diff = {k: {"from": before[k], "to": v} for k, v in changes.items() if before[k] != v}
    if diff:
        ctx.audit.log("case.update", "case", info.id or "", diff)
    return current_payload(ctx)


@router.post("/current/export")
def export_current(ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    job = manager.submit("case.export", lambda j: case_archive.export_case(ctx, j), ctx.root,
                         "Exporting the project")
    return job_to_dict(job)


@router.get("/current/exports")
def list_exports(ctx: CaseContext = Depends(require_case)) -> list[dict[str, Any]]:
    out = []
    for f in sorted(ctx.exports.glob("*.tracecase"), reverse=True):
        out.append({"name": f.name, "size": f.stat().st_size, "path": str(f)})
    return out


@router.get("/current/exports/{name}")
def download_export(name: str, ctx: CaseContext = Depends(require_case)) -> FileResponse:
    f = (ctx.exports / name).resolve()
    if f.parent != ctx.exports.resolve() or not f.is_file():
        raise HTTPException(404, "Export not found")
    return FileResponse(f, filename=f.name, media_type="application/zip")


def _import_job(archive: Path, cleanup: Path | None) -> Any:
    def run(j: Any) -> dict[str, Any]:
        try:
            return case_archive.import_case_archive(archive, job=j)
        except CaseError as exc:
            msg = str(exc)
            try:
                detail = json.loads(msg)
            except ValueError:
                detail = None
            if detail:
                raise CaseError(f"{detail['message']}: {count(len(detail['problems']), 'problem')}: "
                                + "; ".join(f"{p['path']} ({p['problem']})" for p in detail["problems"][:10])
                                ) from None
            raise
        finally:
            if cleanup:
                shutil.rmtree(cleanup, ignore_errors=True)
    return run


@router.post("/import")
async def import_archive(file: UploadFile = File(...)) -> dict[str, Any]:
    tmpdir = config.app_home() / "incoming" / uuid.uuid4().hex
    tmpdir.mkdir(parents=True)
    dest = tmpdir / Path(file.filename or "case.tracecase").name
    with open(dest, "wb") as out:
        while chunk := await file.read(1024 * 1024):
            out.write(chunk)
    job = manager.submit("case.import", _import_job(dest, tmpdir), None, "Importing a project")
    return job_to_dict(job)


@router.post("/import-path")
def import_archive_path(body: ImportPathRequest) -> dict[str, Any]:
    p = Path(body.path)
    if not p.is_file():
        raise HTTPException(400, f"File not found: {p}")
    job = manager.submit("case.import", _import_job(p, None), None, "Importing a project")
    return job_to_dict(job)


@router.get("/timezones")
def timezones() -> list[str]:
    from zoneinfo import available_timezones

    return sorted(available_timezones())
