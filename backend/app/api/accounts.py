from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlmodel import col, func, select

from app.api.deps import require_case
from app.core.case import CaseContext
from app.models import Account, Capture, Evidence, Post
from app.services import accounts

router = APIRouter(prefix="/api/accounts", tags=["accounts"])


class AccountIn(BaseModel):
    platform: str
    handle: str
    display_name: str = ""
    profile_url: str = ""
    notes: str = ""


class AccountPatch(BaseModel):
    handle: str | None = None
    display_name: str | None = None
    profile_url: str | None = None
    notes: str | None = None


class CurrentIn(BaseModel):
    account_id: int | None


def account_list(ctx: CaseContext) -> list[dict[str, Any]]:
    with ctx.session() as s:
        posts = dict(s.exec(select(Post.account_id, func.count()).group_by(col(Post.account_id))).all())
        evs = dict(s.exec(select(Evidence.account_id, func.count()).group_by(col(Evidence.account_id))).all())
        caps = dict(s.exec(select(Capture.account_id, func.count()).group_by(col(Capture.account_id))).all())
        rows = s.exec(select(Account).order_by(col(Account.id))).all()
        current = ctx.info().current_account_id
    return [{**a.model_dump(), "post_count": posts.get(a.id, 0), "evidence_count": evs.get(a.id, 0),
             "capture_count": caps.get(a.id, 0), "current": a.id == current} for a in rows]


@router.get("")
def list_accounts(ctx: CaseContext = Depends(require_case)) -> list[dict[str, Any]]:
    return account_list(ctx)


@router.post("")
def create_account(body: AccountIn, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    if body.platform not in accounts.PLATFORM_CHOICES:
        raise HTTPException(400, f"Platform must be one of: {', '.join(accounts.PLATFORM_CHOICES)}")
    if not accounts.normalise_handle(body.handle):
        raise HTTPException(400, "Handle is required")
    if accounts.find(ctx, body.platform, body.handle):
        raise HTTPException(409, f"{body.platform} account {body.handle!r} already exists in this case")
    acc = accounts.create(ctx, body.platform, body.handle, body.display_name, body.profile_url, notes=body.notes)
    return acc.model_dump()


@router.patch("/{account_id}")
def patch_account(account_id: int, body: AccountPatch, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    changes = body.model_dump(exclude_none=True)
    if "handle" in changes:
        changes["handle"] = accounts.normalise_handle(changes["handle"])
        if not changes["handle"]:
            raise HTTPException(400, "Handle is required")
    with ctx.session() as s:
        acc = s.get(Account, account_id)
        if not acc:
            raise HTTPException(404, "Account not found")
        if "handle" in changes:
            other = accounts.find(ctx, acc.platform, changes["handle"])
            if other and other.id != account_id:
                raise HTTPException(409, "Another account in this case already has that handle")
        diff = {k: {"from": getattr(acc, k), "to": v} for k, v in changes.items() if getattr(acc, k) != v}
        for k, v in changes.items():
            setattr(acc, k, v)
        s.add(acc)
        s.commit()
        s.refresh(acc)
    if diff:
        ctx.audit.log("account.update", "account", account_id, diff)
    return acc.model_dump()


@router.put("/current")
def set_current(body: CurrentIn, ctx: CaseContext = Depends(require_case)) -> dict[str, Any]:
    """The subject account currently being examined (shown in the sidebar)."""
    if body.account_id is not None and not accounts.get(ctx, body.account_id):
        raise HTTPException(404, "Account not found")
    with ctx.session() as s:
        info = ctx.info()
        before = info.current_account_id
        info.current_account_id = body.account_id
        s.add(info)
        s.commit()
    if before != body.account_id:
        ctx.audit.log("case.current_account", "case", info.id or "", {"from": before, "to": body.account_id})
    return {"current_account_id": body.account_id}
