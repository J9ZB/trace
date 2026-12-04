"""Collect: platform export import (Facebook / Instagram / TikTok) and single URL capture."""

from __future__ import annotations

import json
import os
from pathlib import Path, PurePosixPath
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlmodel import col, func, select

from app.api.analysis import start_analysis
from app.api.deps import require_case
from app.api.evidence import _batch_dir
from app.core.case import CaseContext
from app.core.jobs import JobError, job_to_dict, manager
from app.models import Capture
from app.services import accounts
from app.services import capture as capture_svc
from app.services.importer import remove_tree
from app.services.platforms.common import LABEL, PLATFORMS, ExportError
from app.services.platforms.ingest import ingest

router = APIRouter(prefix="/api/collect", tags=["collect"])


class ExportImport(BaseModel):
    platform: str
    path: str | None = None  # zip file or extracted folder on this PC
    batch_id: str | None = None  # or: an upload batch (one zip, or a folder's files with relative paths)
    account_id: int | None = None


class CaptureIn(BaseModel):
    url: str
    download_media: bool = False
    account_id: int | None = None
    post_id: int | None = None


def _batch_to_tree(batch: Path) -> tuple[Path, str]:
    """Rebuild the uploaded files under batch/tree/<relative path>. A single zip is returned as-is."""
    metas = sorted(batch.glob("*.json"))
    if not metas:
        raise HTTPException(400, "The upload batch is empty")
    if len(metas) == 1:
        meta = json.loads(metas[0].read_text(encoding="utf-8"))
        if meta["name"].lower().endswith(".zip"):
            z = batch / meta["name"]
            os.replace(metas[0].with_suffix(".bin"), z)
            return z, meta["name"]
    tree = batch / "tree"
    top = ""
    for m in metas:
        meta = json.loads(m.read_text(encoding="utf-8"))
        rel = PurePosixPath(str(meta.get("relative_path") or meta["name"]).replace("\\", "/"))
        parts = [p for p in rel.parts if p not in ("", ".", "..", "/")]
        if not parts:
            continue
        top = top or (parts[0] if len(parts) > 1 else "")
        dest = tree.joinpath(*parts)
        dest.parent.mkdir(parents=True, exist_ok=True)
        os.replace(m.with_suffix(".bin"), dest)
    return tree, top or "uploaded folder"


@router.post("/platform-export")
def import_platform_export(body: ExportImport, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    if body.platform not in PLATFORMS:
        raise HTTPException(400, f"Platform must be one of: {', '.join(PLATFORMS)}")
    if body.account_id is not None and not accounts.get(ctx, body.account_id):
        raise HTTPException(404, "Account not found")
    cleanup: Path | None = None
    if body.batch_id:
        batch = _batch_dir(ctx, body.batch_id)
        src, name = _batch_to_tree(batch)
        cleanup = batch
    elif body.path and body.path.strip():
        src, name = Path(body.path.strip().strip('"')), ""
        if not src.exists():
            raise HTTPException(404, f"Not found: {src}")
        name = src.name
    else:
        raise HTTPException(400, "Choose the export zip or folder")

    def run(j: Any) -> dict[str, Any]:
        try:
            try:
                res = ingest(ctx, body.platform, src, j, body.account_id, display_name=name)
            except ExportError as exc:
                raise JobError(str(exc)) from exc
        finally:
            if cleanup:
                remove_tree(cleanup)
        ids = sorted(set(res["linked_evidence_ids"]) | set(res["new_evidence_ids"]))
        if ids:
            res["analysis_job"] = start_analysis(ctx, evidence_ids=ids)["id"]
        return res

    return job_to_dict(manager.submit("platform.import", run, ctx.root, f"{LABEL[body.platform]} export: {name}"))


@router.post("/capture")
def start_capture(body: CaptureIn, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    try:
        url = capture_svc.validate_url(body.url)
    except capture_svc.CaptureError as exc:
        raise HTTPException(400, str(exc)) from exc
    if body.account_id is not None and not accounts.get(ctx, body.account_id):
        raise HTTPException(404, "Account not found")

    def run(j: Any) -> dict[str, Any]:
        try:
            res = capture_svc.capture(ctx, url, j, body.download_media, body.account_id, body.post_id)
        except capture_svc.CaptureError as exc:
            raise JobError(str(exc)) from exc
        if res["new_evidence_ids"]:
            res["analysis_job"] = start_analysis(ctx, evidence_ids=res["new_evidence_ids"])["id"]
        return res

    return job_to_dict(manager.submit("url.capture", run, ctx.root, f"Capturing {url}"))


@router.get("/captures")
def list_captures(account_id: int | None = None, offset: int = 0, limit: int = Query(100, le=500),
                  ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    stmt = select(Capture)
    if account_id is not None:
        stmt = stmt.where(Capture.account_id == account_id)
    with ctx.session() as s:
        total = s.exec(select(func.count()).select_from(stmt.subquery())).one()
        rows = s.exec(stmt.order_by(col(Capture.id).desc()).offset(offset).limit(limit)).all()
    return {"total": total, "items": [capture_svc.capture_dict(c) for c in rows]}


@router.get("/captures/{capture_id}")
def get_capture(capture_id: int, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    with ctx.session() as s:
        c = s.get(Capture, capture_id)
    if not c:
        raise HTTPException(404, "Capture not found")
    return capture_svc.capture_dict(c)
