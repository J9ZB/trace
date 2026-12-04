from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.core import config
from app.services import prereqs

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
    return config.load_settings().model_dump()
