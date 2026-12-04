from __future__ import annotations

import json
import re
import uuid
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, Form, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel
from sqlmodel import col, func, or_, select

from app.api.deps import require_case
from app.core.case import CaseContext
from app.core.jobs import job_to_dict, manager
from app.models import Evidence
from app.services.importer import ImportItem, collect_paths, import_items, remove_tree

router = APIRouter(prefix="/api/evidence", tags=["evidence"])

BATCH_RE = re.compile(r"^[0-9a-f]{32}$")


class PathImport(BaseModel):
    paths: list[str]


class EvidencePatch(BaseModel):
    notes: str | None = None


@router.get("")
def list_evidence(
    kind: str | None = None,
    q: str | None = None,
    offset: int = 0,
    limit: int = Query(100, le=1000),
    ctx: CaseContext = Depends(require_case),
) -> dict[str, Any]:
    stmt = select(Evidence)
    count = select(func.count()).select_from(Evidence)
    if kind:
        stmt = stmt.where(Evidence.kind == kind)
        count = count.where(Evidence.kind == kind)
    if q:
        like = f"%{q}%"
        cond = or_(col(Evidence.original_name).like(like), col(Evidence.sha256).like(like),
                   col(Evidence.md5).like(like), col(Evidence.notes).like(like))
        stmt = stmt.where(cond)
        count = count.where(cond)
    with ctx.session() as s:
        total = s.exec(count).one()
        rows = s.exec(stmt.order_by(col(Evidence.id)).offset(offset).limit(limit)).all()
    return {"total": total, "items": [r.model_dump() for r in rows]}


def _get(ctx: CaseContext, evidence_id: int) -> Evidence:
    with ctx.session() as s:
        ev = s.get(Evidence, evidence_id)
    if not ev:
        raise HTTPException(404, "Evidence not found")
    return ev


@router.get("/{evidence_id}")
def get_evidence(evidence_id: int, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    return _get(ctx, evidence_id).model_dump()


@router.patch("/{evidence_id}")
def patch_evidence(evidence_id: int, body: EvidencePatch,
                   ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    with ctx.session() as s:
        ev = s.get(Evidence, evidence_id)
        if not ev:
            raise HTTPException(404, "Evidence not found")
        diff = {}
        if body.notes is not None and body.notes != ev.notes:
            diff["notes"] = {"from": ev.notes, "to": body.notes}
            ev.notes = body.notes
        s.add(ev)
        s.commit()
        s.refresh(ev)
    if diff:
        ctx.audit.log("evidence.update", "evidence", evidence_id, diff)
    return ev.model_dump()


@router.get("/{evidence_id}/file")
def evidence_file(evidence_id: int, download: bool = False,
                  ctx: CaseContext = Depends(require_case)) -> FileResponse:
    ev = _get(ctx, evidence_id)
    path = (ctx.root / ev.stored_path).resolve()
    if not path.is_file() or ctx.originals.resolve() not in path.parents:
        raise HTTPException(404, "Stored file missing")
    return FileResponse(path, media_type=ev.mime,
                        filename=ev.original_name if download else None,
                        content_disposition_type="attachment" if download else "inline")


# --- intake -----------------------------------------------------------------------------


@router.post("/import-paths")
def import_from_paths(body: PathImport, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    if not body.paths:
        raise HTTPException(400, "No paths given")
    paths = [Path(p.strip().strip('"')) for p in body.paths if p.strip()]

    def run(j: Any) -> dict[str, Any]:
        j.update(0, "Scanning folders…", force=True)
        items, missing = collect_paths(paths)
        rep = import_items(ctx, items, j, source="file", source_ref="path")
        rep.skipped.extend(missing)
        return rep.to_dict()

    return job_to_dict(manager.submit("evidence.import", run, ctx.root, "Importing files"))


@router.post("/uploads")
def start_upload(ctx: CaseContext = Depends(require_case)) -> dict[str, str]:
    batch = uuid.uuid4().hex
    (ctx.staging / batch).mkdir(parents=True)
    return {"batch_id": batch}


def _batch_dir(ctx: CaseContext, batch_id: str) -> Path:
    if not BATCH_RE.match(batch_id):
        raise HTTPException(400, "Bad batch id")
    d = ctx.staging / batch_id
    if not d.is_dir():
        raise HTTPException(404, "Upload batch not found")
    return d


@router.post("/uploads/{batch_id}/files")
async def upload_file(batch_id: str, file: UploadFile, relative_path: str = Form(""),
                      ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    d = _batch_dir(ctx, batch_id)
    idx = len(list(d.glob("*.bin")))
    dest = d / f"{idx:06d}.bin"
    size = 0
    with open(dest, "wb") as out:
        while chunk := await file.read(1024 * 1024):
            out.write(chunk)
            size += len(chunk)
    meta = {"name": Path(file.filename or f"file-{idx}").name,
            "relative_path": relative_path or (file.filename or "")}
    (d / f"{idx:06d}.json").write_text(json.dumps(meta), encoding="utf-8")
    return {"index": idx, "size": size}


@router.post("/uploads/{batch_id}/commit")
def commit_upload(batch_id: str, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    d = _batch_dir(ctx, batch_id)
    items: list[ImportItem] = []
    for f in sorted(d.glob("*.bin")):
        meta = json.loads(f.with_suffix(".json").read_text(encoding="utf-8"))
        items.append(ImportItem(f, meta["name"], meta["relative_path"]))

    def run(j: Any) -> dict[str, Any]:
        try:
            return import_items(ctx, items, j, source="file", source_ref="upload").to_dict()
        finally:
            remove_tree(d)

    return job_to_dict(manager.submit("evidence.import", run, ctx.root, f"Importing {len(items)} file(s)"))


@router.delete("/uploads/{batch_id}")
def cancel_upload(batch_id: str, ctx: CaseContext = Depends(require_case)) -> dict[str, bool]:
    remove_tree(_batch_dir(ctx, batch_id))
    return {"ok": True}
