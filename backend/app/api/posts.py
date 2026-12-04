from __future__ import annotations

import hashlib
import json
from datetime import UTC, datetime
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlmodel import col, func, or_, select

from app.api.analysis import start_analysis
from app.api.deps import require_case
from app.core.case import CaseContext
from app.models import Account, AuditLog, Evidence, Post, PostMedia, utcnow_iso
from app.services import accounts, analysis
from app.services.platforms.common import hashtags, mentions, urls

router = APIRouter(prefix="/api/posts", tags=["posts"])


class NewAccount(BaseModel):
    handle: str
    display_name: str = ""
    profile_url: str = ""


class ManualPost(BaseModel):
    platform: str
    account_id: int | None = None
    new_account: NewAccount | None = None
    post_url: str = ""
    text: str = ""
    posted_local: str | None = None  # "YYYY-MM-DDTHH:MM[:SS]" as seen on screen
    posted_tz: str = "UTC"  # IANA zone the examiner read the time in
    notes: str = ""
    evidence_ids: list[int] = []


class PostPatch(BaseModel):
    notes: str | None = None


class MediaLink(BaseModel):
    evidence_ids: list[int]


def _media_rows(ctx: CaseContext, post_ids: list[int]) -> dict[int, list[dict[str, Any]]]:
    out: dict[int, list[dict[str, Any]]] = {}
    with ctx.session() as s:
        rows = s.exec(select(PostMedia, Evidence).outerjoin(Evidence, col(Evidence.id) == col(PostMedia.evidence_id))
                      .where(col(PostMedia.post_id).in_(post_ids)).order_by(col(PostMedia.post_id),
                                                                            col(PostMedia.position))).all()
    for pm, ev in rows:
        out.setdefault(pm.post_id, []).append({
            "id": pm.id, "evidence_id": pm.evidence_id, "position": pm.position, "uri": pm.uri,
            "missing": pm.evidence_id is None, "taken_at_utc": pm.taken_at_utc, "uploaded_at_utc": pm.uploaded_at_utc,
            "upload_ip": pm.upload_ip, "lat": pm.lat, "lon": pm.lon, "camera": pm.camera,
            "kind": ev.kind if ev else None, "original_name": ev.original_name if ev else pm.uri.rsplit("/", 1)[-1],
            "has_thumb": bool(ev and analysis.thumb_path(ctx, ev).exists()),
        })
    return out


def post_dict(p: Post, acc: Account | None, media: list[dict[str, Any]], raw: bool = False) -> dict[str, Any]:
    d = p.model_dump(exclude={"raw_json", "hashtags_json", "mentions_json", "links_json", "place_json"})
    d.update({"hashtags": json.loads(p.hashtags_json), "mentions": json.loads(p.mentions_json),
              "links": json.loads(p.links_json), "place": json.loads(p.place_json) if p.place_json else None,
              "account": {"id": acc.id, "handle": acc.handle, "display_name": acc.display_name,
                          "platform": acc.platform} if acc else None,
              "media": media})
    if raw:
        d["raw"] = json.loads(p.raw_json or "{}")
    return d


SORTS = {"posted": col(Post.posted_at_utc), "id": col(Post.id)}


@router.get("")
def list_posts(
    account_id: int | None = None, platform: str | None = None, source: str | None = None, kind: str | None = None,
    q: str | None = None, has_media: bool | None = None,
    sort: str = Query("posted", pattern="^(posted|id)$"), desc: bool = False,
    offset: int = 0, limit: int = Query(100, le=1000), ctx: CaseContext = Depends(require_case),
) -> dict[str, Any]:
    stmt = select(Post, Account).outerjoin(Account, col(Account.id) == col(Post.account_id))
    if account_id is not None:
        stmt = stmt.where(Post.account_id == account_id)
    if platform:
        stmt = stmt.where(Post.platform == platform)
    if source:
        stmt = stmt.where(Post.source == source)
    if kind:
        stmt = stmt.where(Post.kind == kind)
    if q:
        like = f"%{q}%"
        stmt = stmt.where(or_(col(Post.text).like(like), col(Post.title).like(like), col(Post.post_url).like(like),
                              col(Post.hashtags_json).like(like), col(Post.notes).like(like)))
    if has_media is not None:
        sub = select(PostMedia.post_id).where(col(PostMedia.evidence_id).is_not(None))
        stmt = stmt.where(col(Post.id).in_(sub) if has_media else col(Post.id).not_in(sub))
    key = SORTS[sort]
    with ctx.session() as s:
        total = s.exec(select(func.count()).select_from(stmt.subquery())).one()
        rows = s.exec(stmt.order_by(key.is_(None), key.desc() if desc else key.asc(), col(Post.id))
                      .offset(offset).limit(limit)).all()
    media = _media_rows(ctx, [p.id for p, _ in rows if p.id])
    return {"total": total, "items": [post_dict(p, a, media.get(p.id or 0, [])) for p, a in rows]}


def _get(ctx: CaseContext, post_id: int) -> tuple[Post, Account | None]:
    with ctx.session() as s:
        p = s.get(Post, post_id)
        if not p:
            raise HTTPException(404, "Post not found")
        a = s.get(Account, p.account_id) if p.account_id else None
    return p, a


@router.get("/{post_id}")
def get_post(post_id: int, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    p, a = _get(ctx, post_id)
    with ctx.session() as s:
        trail = [{**x.model_dump(), "details": json.loads(x.details_json)} for x in
                 s.exec(select(AuditLog).where(AuditLog.target_type == "post", AuditLog.target_id == str(post_id))
                        .order_by(col(AuditLog.id)))]
    return post_dict(p, a, _media_rows(ctx, [post_id]).get(post_id, []), raw=True) | {"audit": trail}


def _to_utc(local: str, tz: str) -> str:
    try:
        zone = ZoneInfo(tz)
    except (ZoneInfoNotFoundError, ValueError) as exc:
        raise HTTPException(400, f"Unknown timezone {tz!r}") from exc
    try:
        dt = datetime.fromisoformat(local)
    except ValueError as exc:
        raise HTTPException(400, "Posted time must look like 2024-05-01T13:45") from exc
    if dt.tzinfo is not None:
        raise HTTPException(400, "Give the time without an offset and choose its timezone separately")
    return dt.replace(tzinfo=zone).astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def _link(ctx: CaseContext, post: Post, evidence_ids: list[int]) -> list[int]:
    linked: list[int] = []
    with ctx.session() as s:
        have = set(s.exec(select(PostMedia.evidence_id).where(PostMedia.post_id == post.id)).all())
        pos = len(have)
        for eid in evidence_ids:
            ev = s.get(Evidence, eid)
            if not ev:
                raise HTTPException(404, f"Evidence #{eid} not found")
            if eid in have:
                continue
            s.add(PostMedia(post_id=post.id or 0, evidence_id=eid, position=pos, uri=ev.original_name))
            pos += 1
            ev.post_id = ev.post_id or post.id
            ev.account_id = ev.account_id or post.account_id
            s.add(ev)
            linked.append(eid)
        s.commit()
    for eid in linked:
        ctx.audit.log("evidence.link", "evidence", eid, {"post_id": post.id, "account_id": post.account_id})
    return linked


@router.post("")
def create_manual_post(body: ManualPost, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    """Manual post entry (SPEC §4.5): content seen but not downloadable."""
    if body.platform not in accounts.PLATFORM_CHOICES:
        raise HTTPException(400, f"Platform must be one of: {', '.join(accounts.PLATFORM_CHOICES)}")
    if not (body.text.strip() or body.post_url.strip() or body.evidence_ids):
        raise HTTPException(400, "Enter the post text, its URL or attach at least one screenshot")
    if body.account_id is not None:
        acc = accounts.get(ctx, body.account_id)
        if not acc:
            raise HTTPException(404, "Account not found")
    elif body.new_account and accounts.normalise_handle(body.new_account.handle):
        acc, _ = accounts.find_or_create(ctx, body.platform, body.new_account.handle,
                                         display_name=body.new_account.display_name,
                                         profile_url=body.new_account.profile_url)
    else:
        raise HTTPException(400, "Choose the account or enter its handle")
    posted_utc, typed = None, ""
    if body.posted_local:
        posted_utc = _to_utc(body.posted_local, body.posted_tz)
        typed = f"{body.posted_local} {body.posted_tz}"
    text = body.text.strip()
    fp = hashlib.sha256(json.dumps(["manual", acc.id, body.post_url, text, posted_utc, utcnow_iso()]).encode()) \
        .hexdigest()[:40]
    post = Post(account_id=acc.id, platform=body.platform, kind="manual", post_url=body.post_url.strip(), text=text,
                posted_at_utc=posted_utc,
                posted_time_source=f"Entered by examiner ({body.posted_tz})" if posted_utc else "",
                posted_time_input=typed, hashtags_json=json.dumps(hashtags(text), ensure_ascii=False),
                mentions_json=json.dumps(mentions(text), ensure_ascii=False),
                links_json=json.dumps(urls(text), ensure_ascii=False), source="manual",
                source_ref=f"manual entry by {ctx.examiner()}", fingerprint=fp, notes=body.notes)
    with ctx.session() as s:
        s.add(post)
        s.commit()
        s.refresh(post)
    ctx.audit.log("post.create", "post", post.id or "", {
        "platform": body.platform, "kind": "manual", "account_id": acc.id, "post_url": post.post_url,
        "text": text, "posted_at_utc": posted_utc, "posted_time_input": typed, "source": "manual"})
    linked = _link(ctx, post, body.evidence_ids)
    if linked:
        start_analysis(ctx, evidence_ids=linked)
    return get_post(post.id or 0, ctx)


@router.patch("/{post_id}")
def patch_post(post_id: int, body: PostPatch, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    """Only examiner notes are editable: post content is what the source said."""
    with ctx.session() as s:
        p = s.get(Post, post_id)
        if not p:
            raise HTTPException(404, "Post not found")
        diff = {}
        if body.notes is not None and body.notes != p.notes:
            diff["notes"] = {"from": p.notes, "to": body.notes}
            p.notes = body.notes
        s.add(p)
        s.commit()
    if diff:
        ctx.audit.log("post.update", "post", post_id, diff)
    return get_post(post_id, ctx)


@router.post("/{post_id}/media")
def link_media(post_id: int, body: MediaLink, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    p, _ = _get(ctx, post_id)
    linked = _link(ctx, p, body.evidence_ids)
    if linked:
        start_analysis(ctx, evidence_ids=linked)
    return get_post(post_id, ctx)
