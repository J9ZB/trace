from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, WebSocket, WebSocketDisconnect

from app.core.jobs import job_to_dict, manager
from app.core.ws import hub

router = APIRouter(tags=["jobs"])


@router.get("/api/jobs")
def list_jobs() -> list[dict[str, Any]]:
    return [job_to_dict(j) for j in manager.list()]


@router.get("/api/jobs/{job_id}")
def get_job(job_id: str) -> dict[str, Any]:
    job = manager.get(job_id)
    if not job:
        raise HTTPException(404, "Job not found")
    return job_to_dict(job)


@router.post("/api/jobs/{job_id}/cancel")
def cancel_job(job_id: str) -> dict[str, bool]:
    if not manager.get(job_id):
        raise HTTPException(404, "Job not found")
    return {"cancelled": manager.cancel(job_id)}


@router.post("/api/jobs/clear")
def clear_jobs() -> dict[str, bool]:
    manager.clear_finished()
    return {"ok": True}


@router.websocket("/api/ws")
async def websocket(ws: WebSocket) -> None:
    await hub.connect(ws)
    try:
        await ws.send_json({"type": "hello", "jobs": [job_to_dict(j) for j in manager.list()]})
        while True:
            await ws.receive_text()  # keepalive pings from the client
    except WebSocketDisconnect:
        pass
    finally:
        hub.disconnect(ws)
