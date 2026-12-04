"""SQLModel tables stored in each case's case.db.

Timestamps are stored as ISO-8601 UTC strings ending in "Z" so they hash and sort
deterministically (the audit chain depends on that).
"""

from __future__ import annotations

from datetime import UTC, datetime

from sqlmodel import Field, SQLModel


def utcnow_iso() -> str:
    return datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


class Case(SQLModel, table=True):
    __tablename__ = "case_info"
    id: int | None = Field(default=None, primary_key=True)
    name: str
    slug: str
    description: str = ""
    created_at: str = Field(default_factory=utcnow_iso)
    timezone_default: str = "UTC"
    examiner_name: str = ""


class Account(SQLModel, table=True):
    id: int | None = Field(default=None, primary_key=True)
    platform: str
    handle: str
    display_name: str = ""
    profile_url: str = ""
    notes: str = ""


EVIDENCE_KINDS = ("image", "video", "audio", "document", "webcapture", "model3d", "other")
EVIDENCE_SOURCES = ("file", "fb_export", "ig_export", "tiktok_export", "url_capture", "ytdlp")


class Evidence(SQLModel, table=True):
    id: int | None = Field(default=None, primary_key=True)
    kind: str = Field(index=True)
    original_name: str
    original_path: str = ""  # where it came from (path on disk or relative upload path)
    stored_path: str  # relative to the case folder
    sha256: str = Field(index=True, unique=True)
    md5: str
    size: int
    mime: str
    imported_at: str = Field(default_factory=utcnow_iso)
    source: str = "file"
    source_ref: str = ""
    account_id: int | None = Field(default=None, foreign_key="account.id")
    post_id: int | None = None
    notes: str = ""


class AuditLog(SQLModel, table=True):
    id: int | None = Field(default=None, primary_key=True)
    ts_utc: str = Field(index=True)
    actor: str
    action: str = Field(index=True)
    target_type: str = ""
    target_id: str = ""
    details_json: str = "{}"
    prev_hash: str
    entry_hash: str


class Job(SQLModel, table=True):
    id: str = Field(primary_key=True)
    type: str
    status: str  # queued|running|done|failed|cancelled
    progress: float = 0.0
    message: str = ""
    created_at: str = Field(default_factory=utcnow_iso)
    finished_at: str | None = None
    error: str | None = None
    result_json: str | None = None
