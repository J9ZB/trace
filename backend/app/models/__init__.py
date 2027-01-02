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
    current_account_id: int | None = None  # the subject account being examined (Session screen)


class Account(SQLModel, table=True):
    id: int | None = Field(default=None, primary_key=True)
    platform: str
    handle: str
    display_name: str = ""
    profile_url: str = ""
    notes: str = ""
    platform_user_id: str = ""
    source: str = "manual"  # manual | fb_export | ig_export | tiktok_export
    created_at: str = Field(default_factory=utcnow_iso)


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


POST_SOURCES = ("fb_export", "ig_export", "tiktok_export", "manual")


class Post(SQLModel, table=True):
    """A post (or album, story, reel, video entry) from a platform export or entered by hand."""

    id: int | None = Field(default=None, primary_key=True)
    account_id: int | None = Field(default=None, foreign_key="account.id", index=True)
    platform: str = Field(index=True)  # facebook | instagram | tiktok | x | youtube | telegram | other
    kind: str = "post"  # post | album | video | photo | reel | story | manual
    post_url: str = ""
    title: str = ""
    text: str = ""
    posted_at_utc: str | None = Field(default=None, index=True)
    posted_time_source: str = ""  # human-readable: which field / what timezone assumption
    posted_time_input: str = ""  # manual entry: what the examiner typed, with its timezone
    hashtags_json: str = "[]"
    mentions_json: str = "[]"
    links_json: str = "[]"
    place_json: str | None = None
    raw_json: str = "{}"
    source: str = "manual"
    source_ref: str = ""  # export file + index, or "manual"
    fingerprint: str = Field(index=True, unique=True)
    created_at: str = Field(default_factory=utcnow_iso)
    notes: str = ""


class PostMedia(SQLModel, table=True):
    """Media referenced by a post. evidence_id is None when the export lists a file that is missing."""

    id: int | None = Field(default=None, primary_key=True)
    post_id: int = Field(foreign_key="post.id", index=True)
    evidence_id: int | None = Field(default=None, foreign_key="evidence.id", index=True)
    position: int = 0
    uri: str = ""  # path as written in the export
    taken_at_utc: str | None = None  # media_metadata ... taken_timestamp
    uploaded_at_utc: str | None = None  # creation_timestamp / upload_timestamp
    upload_ip: str | None = None
    lat: float | None = None
    lon: float | None = None
    camera: str | None = None
    title: str = ""
    description: str = ""
    raw_json: str = "{}"


class Capture(SQLModel, table=True):
    id: int | None = Field(default=None, primary_key=True)
    url: str
    final_url: str = ""
    title: str = ""
    captured_at: str = Field(default_factory=utcnow_iso, index=True)
    finished_at: str | None = None
    http_status: int | None = None
    headers_json: str = "{}"
    redirects_json: str = "[]"
    evidence_ids_json: str = "{}"  # role -> evidence id: png, html, mhtml, json, media[], info_json[]
    sha256s_json: str = "{}"  # role -> sha256
    browser: str = ""
    media_status: str = ""  # "" (not requested) | downloaded | failed: ...
    highlights_json: str = "[]"  # Phase 9 capture browser
    account_id: int | None = Field(default=None, foreign_key="account.id")
    post_id: int | None = Field(default=None, foreign_key="post.id")
    notes: str = ""


class ExamSession(SQLModel, table=True):
    """An examination session: who worked on the case and when (Session screen)."""

    id: int | None = Field(default=None, primary_key=True)
    examiner: str = ""
    started_at: str = Field(default_factory=utcnow_iso)
    ended_at: str | None = None
    account_id: int | None = Field(default=None, foreign_key="account.id")
    notes: str = ""


EVENT_KINDS = ("external", "note")


class TimelineEvent(SQLModel, table=True):
    """A user-added timeline item: an external event (purple lane) or an examiner note."""

    id: int | None = Field(default=None, primary_key=True)
    kind: str = "external"  # external | note
    time_utc: str = Field(index=True)
    time_end_utc: str | None = None
    time_input: str = ""  # what the examiner typed, with its timezone
    title: str = ""
    description: str = ""
    color: str = ""
    evidence_id: int | None = Field(default=None, foreign_key="evidence.id")
    post_id: int | None = Field(default=None, foreign_key="post.id")
    source: str = "manual"  # manual | csv
    created_at: str = Field(default_factory=utcnow_iso)


class TimelineHidden(SQLModel, table=True):
    """Items removed from the timeline view ("Remove selected"). The evidence itself is untouched."""

    id: int | None = Field(default=None, primary_key=True)
    item_key: str = Field(unique=True)  # ev:12 | post:3
    created_at: str = Field(default_factory=utcnow_iso)


DERIVED_KINDS = ("version", "frame")


class Derived(SQLModel, table=True):
    """A file made from an evidence item by the viewer (SPEC §7): a processed version (filters / forensic view,
    with the exact recipe recorded) or a grabbed video frame. Stored in evidence/derived/versions/, hashed,
    read-only; the original is never touched. Re-running the recipe on the parent reproduces ``pixel_sha256``."""

    id: int | None = Field(default=None, primary_key=True)
    evidence_id: int = Field(foreign_key="evidence.id", index=True)  # the parent (original) item
    kind: str = "version"  # version | frame
    label: str = ""
    recipe_json: str = "[]"
    report_json: str = "{}"
    frame_index: int | None = None
    frame_time: float | None = None  # seconds from the start of the video stream
    stored_path: str  # relative to the case folder
    sha256: str = Field(index=True)
    md5: str
    size: int
    pixel_sha256: str
    width: int
    height: int
    mime: str = "image/png"
    parent_sha256: str = ""
    tool_versions_json: str = "{}"
    created_at: str = Field(default_factory=utcnow_iso)
    notes: str = ""


class OcrResult(SQLModel, table=True):
    """Text Tesseract read from an image, or from one sampled video frame (SPEC §8). ``boxes_json`` holds word
    boxes in source-pixel coordinates: [{"x","y","w","h","text","conf","line"}]. Frames whose text repeats the
    previous stored frame are not stored again."""

    id: int | None = Field(default=None, primary_key=True)
    evidence_id: int = Field(foreign_key="evidence.id", index=True)
    frame_index: int | None = None
    frame_ms: int | None = None
    text: str = ""
    lang: str = ""  # tesseract language string used, e.g. "eng+ara"
    boxes_json: str = "[]"
    confidence: float = 0.0  # mean word confidence 0-100
    width: int = 0
    height: int = 0
    created_at: str = Field(default_factory=utcnow_iso)


class Detection(SQLModel, table=True):
    """One object found by the YOLO detector in an image or a sampled video frame. Box in source pixels."""

    id: int | None = Field(default=None, primary_key=True)
    evidence_id: int = Field(foreign_key="evidence.id", index=True)
    frame_index: int | None = None
    frame_ms: int | None = None
    label: str = Field(index=True)
    class_id: int = 0
    confidence: float = 0.0  # 0-1
    x: float = 0
    y: float = 0
    w: float = 0
    h: float = 0
    width: int = 0  # size of the image / frame the box refers to
    height: int = 0
    model: str = ""
    created_at: str = Field(default_factory=utcnow_iso)


class ScanState(SQLModel, table=True):
    """Which evidence items have been through OCR / object detection, and with which settings, so a scan
    with nothing found is not repeated and a change of settings is visible."""

    evidence_id: int = Field(primary_key=True, foreign_key="evidence.id")
    kind: str = Field(primary_key=True)  # ocr | objects
    settings_json: str = "{}"
    version: int = 0
    frames: int = 0
    found: int = 0
    error: str = ""
    scanned_at: str = Field(default_factory=utcnow_iso)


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


class BoardCard(SQLModel, table=True):
    """One card on the investigation board. Ids are made by the client so undo can bring back the same card."""

    id: str = Field(primary_key=True)
    type: str = Field(index=True)  # media | person | post | link | note | text | map | model
    ref_id: int | None = None  # evidence / account / post / capture id, depending on the type
    x: float = 0
    y: float = 0
    w: float = 220
    h: float = 180
    data_json: str = "{}"
    created_at: str = Field(default_factory=lambda: utcnow_iso())


class BoardGroup(SQLModel, table=True):
    id: str = Field(primary_key=True)
    name: str = ""
    color: str = "#2dd4bf"
    card_ids_json: str = "[]"


class BoardEdge(SQLModel, table=True):
    """A thread between two cards."""

    id: str = Field(primary_key=True)
    source_card: str = Field(foreign_key="boardcard.id", index=True)
    target_card: str = Field(foreign_key="boardcard.id", index=True)
    label: str = ""
    relation: str = "related"
    color: str = "#94a3b8"
    style: str = "solid"  # solid | dashed


class BoardState(SQLModel, table=True):
    """Single row (id 1): the revision stops two windows from silently overwriting each other."""

    id: int | None = Field(default=None, primary_key=True)
    revision: int = 0


class AudioAnnotation(SQLModel, table=True):
    """A drawing or note on a spectrogram, stored in seconds and hertz so it fits every zoom level."""

    id: int | None = Field(default=None, primary_key=True)
    evidence_id: int = Field(foreign_key="evidence.id", index=True)
    shape: str  # line | free | rect | note | measure
    t_start: float
    t_end: float
    f_low: float
    f_high: float
    points_json: str = "[]"  # [[seconds, hertz], ...] in drawing order
    label: str = ""
    color: str = "#f59e0b"
    created_at: str = Field(default_factory=lambda: utcnow_iso())


class AudioResult(SQLModel, table=True):
    """One analysis run in the Audio Lab: what was measured, with which settings, on which sound."""

    id: int | None = Field(default=None, primary_key=True)
    evidence_id: int = Field(foreign_key="evidence.id", index=True)
    kind: str = Field(index=True)
    channel: str = "mono"
    recipe_json: str = "[]"  # edits applied before measuring (empty: the original sound)
    settings_json: str = "{}"
    result_json: str = "{}"
    evidence_sha256: str = ""
    tool_versions_json: str = "{}"
    created_at: str = Field(default_factory=lambda: utcnow_iso())


class Viewpoint(SQLModel, table=True):
    """A place the photo could have been taken from, with the horizon computed for it."""

    id: int | None = Field(default=None, primary_key=True)
    label: str  # A, B, C ... AA; never reused inside a case
    name: str = ""
    lat: float
    lon: float
    observer_m: float = 1.6
    range_km: float = 25.0
    sea_flat: bool = True  # heights below 0 m are open water
    source_evidence_id: int | None = Field(default=None, foreign_key="evidence.id", index=True)
    horizon_json: str | None = None  # None: not computed yet for these values
    computed_at: str | None = None
    created_at: str = Field(default_factory=lambda: utcnow_iso())


class Skyline(SQLModel, table=True):
    """The skyline drawn on a picture, the camera values, and the last comparison with the viewpoints."""

    id: int | None = Field(default=None, primary_key=True)
    evidence_id: int = Field(foreign_key="evidence.id", index=True)
    frame: int | None = None  # video frame number
    trace_json: str = "[]"  # one height (0 top .. 1 bottom) or null per column
    trace_source: str = ""  # hand | auto | auto+hand
    fov_deg: float = 60.0
    fov_source: str = ""  # exif | manual | "" (a guess nobody confirmed)
    heading_deg: float | None = None  # None: search all directions
    tolerance_deg: float = 180.0
    result_json: str | None = None
    evidence_sha256: str = ""
    created_at: str = Field(default_factory=lambda: utcnow_iso())
    updated_at: str = Field(default_factory=lambda: utcnow_iso())


class MapProject(SQLModel, table=True):
    """A saved Landmark map with its own pins and measurements."""

    id: int | None = Field(default=None, primary_key=True)
    name: str
    created_at: str = Field(default_factory=lambda: utcnow_iso())


class MapPin(SQLModel, table=True):
    id: int | None = Field(default=None, primary_key=True)
    project_id: int = Field(foreign_key="mapproject.id", index=True)
    lat: float
    lon: float
    label: str = ""
    note: str = ""
    colour: str = "#2dd4bf"
    icon: str = "pin"
    evidence_id: int | None = Field(default=None, foreign_key="evidence.id", index=True)
    frame: int | None = None  # video frame number
    crop_json: str | None = None  # [x, y, width, height] as parts of the upright picture
    how: str = ""  # how the place was found
    created_at: str = Field(default_factory=lambda: utcnow_iso())
    updated_at: str = Field(default_factory=lambda: utcnow_iso())


class MapShape(SQLModel, table=True):
    """A measured line, an area, or a link between two pins."""

    id: int | None = Field(default=None, primary_key=True)
    project_id: int = Field(foreign_key="mapproject.id", index=True)
    kind: str  # distance | area | link
    label: str = ""
    colour: str = "#ffa047"
    points_json: str = "[]"  # [[lon, lat], ...]; empty for links, which follow their pins
    pin_a: int | None = Field(default=None, foreign_key="mappin.id", index=True)
    pin_b: int | None = Field(default=None, foreign_key="mappin.id", index=True)
    duration_s: float | None = None  # how long the way took, for the speed
    created_at: str = Field(default_factory=lambda: utcnow_iso())


class Highlight(SQLModel, table=True):
    """Text marked on a web page in the capture browser."""

    id: int | None = Field(default=None, primary_key=True)
    url: str
    title: str = ""
    text: str
    before: str = ""
    after: str = ""
    note: str = ""
    sha256: str = ""  # of the text, UTF-8
    created_at: str = Field(default_factory=lambda: utcnow_iso(), index=True)
    capture_id: int | None = Field(default=None, foreign_key="capture.id", index=True)


class Exercise(SQLModel, table=True):
    """A published OSINT exercise the user works on."""

    id: int | None = Field(default=None, primary_key=True)
    title: str
    url: str = ""
    author: str = ""
    difficulty: int = 0  # 1 to 5 as the user sees it, 0 = not rated
    note: str = ""
    spent_s: int = 0
    created_at: str = Field(default_factory=lambda: utcnow_iso())


class ExerciseMedia(SQLModel, table=True):
    id: int | None = Field(default=None, primary_key=True)
    exercise_id: int = Field(foreign_key="exercise.id", index=True)
    evidence_id: int = Field(foreign_key="evidence.id", index=True)


class ExerciseTask(SQLModel, table=True):
    """One question. The answer is locked with a time stamp before the solution can be written down."""

    id: int | None = Field(default=None, primary_key=True)
    exercise_id: int = Field(foreign_key="exercise.id", index=True)
    question: str
    kind: str  # coordinates | datetime | distance | speed | height | name
    answer_json: str = ""
    sure: str = ""  # low | medium | high, chosen by the user
    locked_at: str = ""
    locked_spent_s: int = 0
    hints_json: str = "[]"  # [{"text", "at"}]
    solution_json: str = ""
    solution_at: str = ""
    result_json: str = ""  # the computed error
    lesson: str = ""
    created_at: str = Field(default_factory=lambda: utcnow_iso())


class Clue(SQLModel, table=True):
    """What was seen, what it suggests, how that was checked."""

    id: int | None = Field(default=None, primary_key=True)
    task_id: int = Field(foreign_key="exercisetask.id", index=True)
    saw: str
    means: str = ""
    checked: str = ""
    source: str = ""
    confidence: str = "medium"
    evidence_id: int | None = Field(default=None, foreign_key="evidence.id", index=True)
    frame: int | None = None
    crop_json: str = ""  # [x, y, w, h] in 0..1 of the upright picture
    created_at: str = Field(default_factory=lambda: utcnow_iso())
    updated_at: str = Field(default_factory=lambda: utcnow_iso())


class Idea(SQLModel, table=True):
    """A possible answer with reasons for and against. Rejected ones stay, with the reason."""

    id: int | None = Field(default=None, primary_key=True)
    task_id: int = Field(foreign_key="exercisetask.id", index=True)
    text: str
    status: str = "open"  # open | likely | rejected
    reason: str = ""
    points_json: str = "[]"  # [{"side": "for" | "against", "text"}]
    created_at: str = Field(default_factory=lambda: utcnow_iso())
    updated_at: str = Field(default_factory=lambda: utcnow_iso())


class SunCheck(SQLModel, table=True):
    """A saved calculation from the Sun page: what went in and what came out."""

    id: int | None = Field(default=None, primary_key=True)
    name: str
    kind: str  # day | times | places
    inputs_json: str = "{}"
    result_json: str = "{}"
    created_at: str = Field(default_factory=lambda: utcnow_iso())


class Lookup(SQLModel, table=True):
    """One question from the Look up page: what was asked, who was asked, and what each of them said."""

    __table_args__ = {"sqlite_autoincrement": True}  # pins point to the number, so it is never given out again

    id: int | None = Field(default=None, primary_key=True)
    kind: str  # lookup/detect.py KINDS
    target: str
    status: str = "running"  # running | done | stopped
    results_json: str = "{}"
    created_at: str = Field(default_factory=lambda: utcnow_iso())


class PinSection(SQLModel, table=True):
    """A named part of the pinned list. Its text becomes the text of that part in the report."""

    id: int | None = Field(default=None, primary_key=True)
    name: str
    text: str = ""
    position: int = 0
    created_at: str = Field(default_factory=lambda: utcnow_iso())


class Pinned(SQLModel, table=True):
    """Something the user wants at hand: a pointer to an item, never a copy of it."""

    id: int | None = Field(default=None, primary_key=True)
    kind: str  # evidence | post | place | audio | horizon | sun | lookup
    ref_id: int
    frame: int | None = None  # video frame, for evidence
    title: str = ""  # its name when it was pinned, for when the item itself is deleted later
    note: str = ""
    section_id: int | None = Field(default=None, foreign_key="pinsection.id", index=True)
    position: int = 0
    created_at: str = Field(default_factory=lambda: utcnow_iso())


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
