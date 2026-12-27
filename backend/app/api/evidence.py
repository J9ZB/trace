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

from app.api.analysis import start_analysis
from app.api.deps import require_case
from app.core.case import CaseContext
from app.core.jobs import job_to_dict, manager
from app.core.words import count
from app.models import (
    Account,
    AuditLog,
    Capture,
    DuplicateGroup,
    DuplicateMember,
    Evidence,
    Metadata,
    PHash,
    Post,
    PostMedia,
)
from app.services import analysis, screens
from app.services.importer import ImportItem, collect_paths, import_items, remove_tree
from app.services.metadata import ANALYSIS_VERSION

router = APIRouter(prefix="/api/evidence", tags=["evidence"])

BATCH_RE = re.compile(r"^[0-9a-f]{32}$")


class PathImport(BaseModel):
    paths: list[str]


class EvidencePatch(BaseModel):
    notes: str | None = None


SORTS = {
    "id": col(Evidence.id),
    "name": col(Evidence.original_name),
    "size": col(Evidence.size),
    "imported": col(Evidence.imported_at),
    "captured": col(Metadata.capture_time_utc),
}


@router.get("")
def list_evidence(
    kind: str | None = None,
    q: str | None = None,
    has_gps: bool | None = None,
    analysed: bool | None = None,
    account_id: int | None = None,
    source: str | None = None,
    sort: str = Query("id", pattern="^(id|name|size|imported|captured)$"),
    desc: bool = False,
    offset: int = 0,
    limit: int = Query(100, le=1000),
    ctx: CaseContext = Depends(require_case),
) -> dict[str, Any]:
    stmt = select(Evidence, Metadata).outerjoin(Metadata, col(Metadata.evidence_id) == col(Evidence.id))
    conds: list[Any] = []
    if kind:
        conds.append(col(Evidence.kind).in_(kind.split(",")))
    if q:
        like = f"%{q}%"
        conds.append(or_(col(Evidence.original_name).like(like), col(Evidence.sha256).like(like),
                         col(Evidence.md5).like(like), col(Evidence.notes).like(like),
                         col(Metadata.make).like(like), col(Metadata.model).like(like)))
    if account_id is not None:
        conds.append(Evidence.account_id == account_id)
    if source:
        conds.append(Evidence.source == source)
    if has_gps is not None:
        conds.append(col(Metadata.gps_lat).is_not(None) if has_gps else col(Metadata.gps_lat).is_(None))
    if analysed is not None:
        conds.append(col(Metadata.analysis_version) >= ANALYSIS_VERSION if analysed else
                     (col(Metadata.evidence_id).is_(None)) | (col(Metadata.analysis_version) < ANALYSIS_VERSION))
    for c in conds:
        stmt = stmt.where(c)
    key = SORTS[sort]
    order: list[Any] = [key.is_(None), key.desc() if desc else key.asc(), col(Evidence.id)]  # nulls last
    count = select(func.count()).select_from(stmt.subquery())
    with ctx.session() as s:
        total = s.exec(count).one()
        rows = s.exec(stmt.order_by(*order).offset(offset).limit(limit)).all()
    items = []
    for e, m in rows:
        d = e.model_dump()
        d.update({
            "analysed": bool(m and m.analysis_version >= ANALYSIS_VERSION),
            "capture_time_utc": m.capture_time_utc if m else None,
            "capture_time_weak": m.capture_time_weak if m else False,
            "gps_lat": m.gps_lat if m else None, "gps_lon": m.gps_lon if m else None,
            "width": m.width if m else None, "height": m.height if m else None,
            "duration": m.duration if m else None,
            "has_thumb": analysis.thumb_path(ctx, e).exists(),
        })
        items.append(d)
    return {"total": total, "items": items}


def _get(ctx: CaseContext, evidence_id: int) -> Evidence:
    with ctx.session() as s:
        ev = s.get(Evidence, evidence_id)
    if not ev:
        raise HTTPException(404, "File not found")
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
            raise HTTPException(404, "File not found")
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


@router.get("/{evidence_id}/detail")
def evidence_detail(evidence_id: int, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    """Everything known about one item: record, full metadata (raw tool output), hashes,
    duplicate groups and its audit trail."""
    ev = _get(ctx, evidence_id)
    with ctx.session() as s:
        m = s.get(Metadata, evidence_id)
        hashes = [h.model_dump() for h in s.exec(select(PHash).where(PHash.evidence_id == evidence_id)
                                                 .order_by(col(PHash.frame_index)))]
        groups = []
        for mem, g in s.exec(select(DuplicateMember, DuplicateGroup)
                             .join(DuplicateGroup, col(DuplicateGroup.id) == col(DuplicateMember.group_id))
                             .where(DuplicateMember.evidence_id == evidence_id)):
            others = [o.evidence_id for o in s.exec(select(DuplicateMember).where(DuplicateMember.group_id == g.id))
                      if o.evidence_id != evidence_id]
            groups.append({"group_id": g.id, "method": g.method, "threshold": g.threshold,
                           "distance": mem.distance, "others": others})
        trail = [{**a.model_dump(), "details": json.loads(a.details_json)} for a in
                 s.exec(select(AuditLog).where(AuditLog.target_type == "evidence",
                                               AuditLog.target_id == str(evidence_id)).order_by(col(AuditLog.id)))]
    meta = None
    if m:
        meta = m.model_dump(exclude={"raw_exiftool_json", "ffprobe_json", "jpeg_qtables_json", "errors_json"})
        meta["exiftool"] = json.loads(m.raw_exiftool_json) if m.raw_exiftool_json else None
        meta["ffprobe"] = json.loads(m.ffprobe_json) if m.ffprobe_json else None
        meta["jpeg_qtables"] = json.loads(m.jpeg_qtables_json) if m.jpeg_qtables_json else None
        meta["errors"] = json.loads(m.errors_json or "[]")
    screen = None
    if meta and ev.kind == "image":
        said = [v for k, v in (meta["exiftool"] or {}).items()
                if k.split(":")[-1] in ("UserComment", "Comment", "Description")]
        screen = screens.match(meta["width"], meta["height"], {
            "make": meta["make"], "model": meta["model"], "comment": " ".join(map(str, said)),
            "name": ev.original_name})
    return {"evidence": ev.model_dump(), "metadata": meta, "screen": screen, "hashes": hashes,
            "duplicate_groups": groups,
            "audit": trail, "has_thumb": analysis.thumb_path(ctx, ev).exists(), **_links(ctx, ev)}


def _role_of(ids: dict[str, Any], eid: int) -> str | None:
    """Which part of a capture (png, html, mhtml, json, media, info_json) an evidence id is."""
    for role, v in ids.items():
        if v == eid or (isinstance(v, list) and eid in v):
            return role
    return None


def _links(ctx: CaseContext, ev: Evidence) -> dict[str, Any]:
    """Account, posts (with what the platform export said about this file) and capture for one item."""
    with ctx.session() as s:
        acc = s.get(Account, ev.account_id) if ev.account_id else None
        posts = []
        for pm, p in s.exec(select(PostMedia, Post).join(Post, col(Post.id) == col(PostMedia.post_id))
                            .where(PostMedia.evidence_id == ev.id).order_by(col(Post.posted_at_utc))):
            posts.append({"post_id": p.id, "platform": p.platform, "kind": p.kind, "title": p.title,
                          "text": p.text[:500], "posted_at_utc": p.posted_at_utc,
                          "posted_time_source": p.posted_time_source,
                          "post_url": p.post_url, "source": p.source, "source_ref": p.source_ref,
                          "export_media": {"uri": pm.uri, "taken_at_utc": pm.taken_at_utc,
                                           "uploaded_at_utc": pm.uploaded_at_utc, "upload_ip": pm.upload_ip,
                                           "lat": pm.lat, "lon": pm.lon, "camera": pm.camera,
                                           "raw": json.loads(pm.raw_json or "{}")}})
        cap = None
        if ev.source in ("url_capture", "ytdlp"):
            for c in s.exec(select(Capture).where(col(Capture.evidence_ids_json).like(f"%{ev.id}%"))):
                role = _role_of(json.loads(c.evidence_ids_json or "{}"), ev.id or 0)
                if role:
                    cap = {"id": c.id, "url": c.url, "final_url": c.final_url, "title": c.title, "role": role,
                           "captured_at": c.captured_at, "http_status": c.http_status}
                    break
    return {"account": acc.model_dump() if acc else None, "posts": posts, "capture": cap}


@router.get("/{evidence_id}/thumb")
def evidence_thumb(evidence_id: int, ctx: CaseContext = Depends(require_case)) -> FileResponse:
    ev = _get(ctx, evidence_id)
    p = analysis.thumb_path(ctx, ev)
    if not p.exists():
        raise HTTPException(404, "No preview for this file yet")
    return FileResponse(p, media_type="image/jpeg", headers={"Cache-Control": "max-age=86400"})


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


def _then_analyse(ctx: CaseContext, result: dict[str, Any]) -> dict[str, Any]:
    """Every import queues metadata analysis for the new items (SPEC section 4)."""
    if result["counts"]["imported"]:
        result["analysis_job"] = start_analysis(ctx)["id"]
    return result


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
        return _then_analyse(ctx, rep.to_dict())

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
        raise HTTPException(404, "The upload was not found")
    return d


@router.post("/uploads/{batch_id}/files")
async def upload_file(batch_id: str, file: UploadFile, relative_path: str = Form(""),
                      last_modified: float | None = Form(None),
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
            "relative_path": relative_path or (file.filename or ""),
            # browser File.lastModified is in milliseconds
            "mtime": last_modified / 1000 if last_modified else None}
    (d / f"{idx:06d}.json").write_text(json.dumps(meta), encoding="utf-8")
    return {"index": idx, "size": size}


@router.post("/uploads/{batch_id}/commit")
def commit_upload(batch_id: str, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    d = _batch_dir(ctx, batch_id)
    items: list[ImportItem] = []
    for f in sorted(d.glob("*.bin")):
        meta = json.loads(f.with_suffix(".json").read_text(encoding="utf-8"))
        items.append(ImportItem(f, meta["name"], meta["relative_path"], meta.get("mtime")))

    def run(j: Any) -> dict[str, Any]:
        try:
            return _then_analyse(ctx, import_items(ctx, items, j, source="file", source_ref="upload").to_dict())
        finally:
            remove_tree(d)

    return job_to_dict(manager.submit("evidence.import", run, ctx.root, f"Importing {count(len(items), 'file')}"))


@router.delete("/uploads/{batch_id}")
def cancel_upload(batch_id: str, ctx: CaseContext = Depends(require_case)) -> dict[str, bool]:
    remove_tree(_batch_dir(ctx, batch_id))
    return {"ok": True}
