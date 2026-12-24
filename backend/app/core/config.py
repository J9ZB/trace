"""Application-level configuration (not per case).

Stored as JSON in the app home folder (default %LOCALAPPDATA%\\Trace). Tests point
TRACE_HOME / TRACE_CASES_ROOT at temp folders.
"""

from __future__ import annotations

import json
import os
import threading
from pathlib import Path
from typing import Any

from pydantic import BaseModel, Field

APP_NAME = "Trace"
APP_VERSION = "0.1.0"


def app_home() -> Path:
    env = os.environ.get("TRACE_HOME")
    if env:
        base = Path(env)
    else:
        local = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
        base = Path(local) / APP_NAME
    base.mkdir(parents=True, exist_ok=True)
    return base


def default_cases_root() -> Path:
    env = os.environ.get("TRACE_CASES_ROOT")
    if env:
        return Path(env)
    return Path.home() / "Documents" / "Trace Cases"


class ToolPaths(BaseModel):
    ffmpeg: str = ""
    ffprobe: str = ""
    exiftool: str = ""
    tesseract: str = ""


class AppSettings(BaseModel):
    workspace: str = ""  # folder of the personal workspace that is always there
    cases_root: str = Field(default_factory=lambda: str(default_cases_root()))
    examiner_name: str = ""
    default_timezone: str = "UTC"
    theme: str = "dark"
    tool_paths: ToolPaths = Field(default_factory=ToolPaths)
    phash_threshold: int = 8
    recent_cases: list[str] = Field(default_factory=list)
    # Texts & Objects (Phase 5)
    ocr_languages: list[str] = Field(default_factory=lambda: ["eng", "ara"])
    yolo_model: str = "yolo11n"
    yolo_confidence: float = 0.25  # detections below this are not stored
    scan_every_seconds: float = 2.0  # video frames sampled for OCR / objects
    scan_max_frames: int = 30
    auto_scan: bool = True  # run OCR + objects after each analysis
    # Terrain (Phase 8)
    tile_cache_mb: int = Field(default=1000, ge=50, le=50_000)


_lock = threading.Lock()


def _settings_file() -> Path:
    return app_home() / "settings.json"


def load_settings() -> AppSettings:
    f = _settings_file()
    if f.exists():
        try:
            data: dict[str, Any] = json.loads(f.read_text(encoding="utf-8"))
            return AppSettings.model_validate(data)
        except (ValueError, OSError):
            pass
    return AppSettings()


def save_settings(settings: AppSettings) -> None:
    with _lock:
        f = _settings_file()
        tmp = f.with_suffix(".tmp")
        tmp.write_text(settings.model_dump_json(indent=2), encoding="utf-8")
        os.replace(tmp, f)


def remember_recent_case(path: Path) -> None:
    s = load_settings()
    p = str(path.resolve())
    s.recent_cases = [p] + [r for r in s.recent_cases if r != p]
    s.recent_cases = s.recent_cases[:20]
    save_settings(s)


def forget_recent_case(path: str) -> None:
    s = load_settings()
    s.recent_cases = [r for r in s.recent_cases if r != path]
    save_settings(s)
