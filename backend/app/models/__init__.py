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
    last_analysed_at: str | None = None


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
    source_mtime: str | None = None  # last-modified time of the file we imported from (UTC ISO)


class Metadata(SQLModel, table=True):
    """Extracted metadata, one row per evidence item. Raw tool output is kept verbatim."""

    evidence_id: int = Field(primary_key=True, foreign_key="evidence.id")
    raw_exiftool_json: str | None = None
    ffprobe_json: str | None = None
    capture_time_utc: str | None = Field(default=None, index=True)
    capture_time_source: str | None = None  # human-readable: which field won
    capture_time_weak: bool = False
    tz_offset: str | None = None  # e.g. "+03:00" when known from the file
    gps_lat: float | None = None
    gps_lon: float | None = None
    gps_alt: float | None = None
    gps_source: str | None = None
    make: str | None = None
    model: str | None = None
    software: str | None = None
    width: int | None = None
    height: int | None = None
    duration: float | None = None
    fps: float | None = None
    codec: str | None = None
    bitrate: int | None = None
    audio_channels: int | None = None
    sample_rate: int | None = None
    # image indicators
    has_exif: bool | None = None
    metadata_stripped: bool | None = None
    jpeg_quality: int | None = None
    jpeg_qtables_json: str | None = None
    thumb_mismatch: bool | None = None
    thumb_distance: int | None = None
    pixel_sha256: str | None = None
    # video extras
    rotation: int | None = None
    encoder: str | None = None
    keyframes: int | None = None
    audio_codec: str | None = None
    container: str | None = None
    # bookkeeping
    analysed_at: str | None = None
    analysis_version: int = 0
    errors_json: str = "[]"


class PHash(SQLModel, table=True):
    id: int | None = Field(default=None, primary_key=True)
    evidence_id: int = Field(index=True, foreign_key="evidence.id")
    frame_index: int = 0
    frame_ms: int | None = None
    phash: str  # 16 hex chars (64-bit)
    dhash: str
    ahash: str


class DuplicateGroup(SQLModel, table=True):
    id: int | None = Field(default=None, primary_key=True)
    method: str  # pixels | phash | video_keyframes
    threshold: int = 0
    created_at: str = Field(default_factory=lambda: utcnow_iso())


class DuplicateMember(SQLModel, table=True):
    id: int | None = Field(default=None, primary_key=True)
    group_id: int = Field(index=True, foreign_key="duplicategroup.id")
    evidence_id: int = Field(foreign_key="evidence.id")
    distance: float = 0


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
