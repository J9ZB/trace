from __future__ import annotations

import tempfile
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from app.core import case as case_mod
from app.core import config
from app.services import objects, ocr, prereqs

router = APIRouter(prefix="/api/system", tags=["system"])


@router.get("/health")
def health() -> dict[str, Any]:
    return {"ok": True, "app": config.APP_NAME, "version": config.APP_VERSION}


@router.get("/prereqs")
def get_prereqs() -> dict[str, Any]:
    return prereqs.check_all()


class ToolTest(BaseModel):
    name: str
    path: str | None = None


@router.post("/prereqs/test")
def test_tool(body: ToolTest) -> dict[str, Any]:
    if body.name not in prereqs.TOOLS:
        raise HTTPException(400, f"Unknown tool: {body.name}")
    return prereqs.test_tool(body.name, body.path or None)


@router.get("/settings")
def get_settings() -> dict[str, Any]:
    return {"values": config.load_settings().model_dump(exclude={"recent_cases", "workspace"}),
            "languages": sorted(ocr.available_languages()), "models": objects.installed_models(),
            "pc_timezone": case_mod.local_timezone(), "default_cases_root": str(config.default_cases_root())}


class SettingsIn(BaseModel):
    """Only the fields that are sent change. Ranges are the ones of ``AppSettings``."""

    model_config = ConfigDict(extra="forbid")

    cases_root: str | None = Field(None, max_length=400)
    examiner_name: str | None = Field(None, max_length=200)
    language: str | None = None
    project_timezone: str | None = Field(None, max_length=100)
    tool_paths: config.ToolPaths | None = None
    phash_threshold: int | None = None
    ocr_languages: list[str] | None = Field(None, min_length=1, max_length=8)
    yolo_model: str | None = None
    yolo_confidence: float | None = None
    scan_every_seconds: float | None = None
    scan_max_frames: int | None = None
    auto_scan: bool | None = None
    mains_hz: int | None = None
    welcome_done: bool | None = None
    tile_cache_mb: int | None = None


def _check(v: dict[str, Any]) -> None:
    if zone := v.get("project_timezone"):
        try:
            ZoneInfo(zone)
        except (ZoneInfoNotFoundError, ValueError, OSError) as exc:
            raise HTTPException(400, f"Unknown timezone: {zone}") from exc
    if "cases_root" in v:
        p = Path(v["cases_root"].strip().strip('"'))
        if not p.is_absolute():
            raise HTTPException(400, "Give the whole path of the folder, such as D:\\Trace projects")
        try:
            p.mkdir(parents=True, exist_ok=True)
            with tempfile.TemporaryFile(dir=p):
                pass
        except OSError as exc:
            raise HTTPException(400, f"This folder cannot be used: {exc.strerror or exc}") from exc
        v["cases_root"] = str(p)
    if "ocr_languages" in v:
        bad = [x for x in v["ocr_languages"] if x not in ocr.available_languages()]
        if bad:
            raise HTTPException(400, f"No language data for: {', '.join(bad)}")
        v["ocr_languages"] = list(dict.fromkeys(v["ocr_languages"]))
    if "yolo_model" in v and v["yolo_model"] not in objects.installed_models():
        raise HTTPException(400, f"This model is not installed: {v['yolo_model']}")
    if "tool_paths" in v:
        now = config.load_settings().tool_paths
        for name, path in v["tool_paths"].items():
            path = v["tool_paths"][name] = path.strip().strip('"')
            if path and path != getattr(now, name) and not (t := prereqs.test_tool(name, path))["ok"]:
                raise HTTPException(400, f"{name} does not work from {path}: {t['error']}")


@router.put("/settings")
def put_settings(body: SettingsIn) -> dict[str, Any]:
    values = body.model_dump(exclude_none=True)
    _check(values)
    before = config.load_settings().model_dump()
    try:
        after = config.change_settings(**values).model_dump()
    except ValidationError as exc:
        e = exc.errors()[0]
        raise HTTPException(400, f"{e['loc'][0]}: {e['msg']}") from exc
    diff = {k: [before[k], after[k]] for k in values if before[k] != after[k]}
    ctx = case_mod.current_case()
    if ctx and diff.keys() - {"welcome_done"}:
        ctx.audit.log("settings.change", "settings", "", diff)
    return get_settings()
