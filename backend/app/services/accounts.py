"""Subject accounts (the social media accounts being examined)."""

from __future__ import annotations

from typing import Any

from sqlmodel import func, select

from app.core.case import CaseContext
from app.models import Account

PLATFORM_CHOICES = ("facebook", "instagram", "tiktok", "x", "youtube", "telegram", "snapchat", "other")


def normalise_handle(handle: str) -> str:
    return handle.strip().lstrip("@").strip()


def find(ctx: CaseContext, platform: str, handle: str) -> Account | None:
    h = normalise_handle(handle).lower()
    with ctx.session() as s:
        return s.exec(select(Account).where(Account.platform == platform,
                                            func.lower(Account.handle) == h)).first()


def create(ctx: CaseContext, platform: str, handle: str, display_name: str = "", profile_url: str = "",
           source: str = "manual", platform_user_id: str = "", notes: str = "") -> Account:
    acc = Account(platform=platform, handle=normalise_handle(handle), display_name=display_name.strip(),
                  profile_url=profile_url.strip(), source=source, platform_user_id=platform_user_id, notes=notes)
    with ctx.session() as s:
        s.add(acc)
        s.commit()
        s.refresh(acc)
    ctx.audit.log("account.create", "account", acc.id or "", acc.model_dump(exclude={"id"}))
    return acc


def find_or_create(ctx: CaseContext, platform: str, handle: str, **kw: Any) -> tuple[Account, bool]:
    existing = find(ctx, platform, handle)
    if existing:
        return existing, False
    return create(ctx, platform, handle, **kw), True


def get(ctx: CaseContext, account_id: int) -> Account | None:
    with ctx.session() as s:
        return s.get(Account, account_id)
