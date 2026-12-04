"""WebSocket hub: worker threads call hub.broadcast(), connected UIs receive JSON events."""

from __future__ import annotations

import asyncio
import json
from typing import Any

from fastapi import WebSocket


class Hub:
    def __init__(self) -> None:
        self._clients: set[WebSocket] = set()
        self._loop: asyncio.AbstractEventLoop | None = None

    def bind_loop(self, loop: asyncio.AbstractEventLoop) -> None:
        self._loop = loop

    async def connect(self, ws: WebSocket) -> None:
        await ws.accept()
        self._clients.add(ws)

    def disconnect(self, ws: WebSocket) -> None:
        self._clients.discard(ws)

    async def _send_all(self, text: str) -> None:
        dead = []
        for client in list(self._clients):
            try:
                await client.send_text(text)
            except Exception:  # noqa: BLE001 - drop broken sockets
                dead.append(client)
        for d in dead:
            self._clients.discard(d)

    def broadcast(self, message: dict[str, Any]) -> None:
        """Thread-safe: may be called from worker threads."""
        loop = self._loop
        if loop is None or loop.is_closed() or not self._clients:
            return
        text = json.dumps(message, default=str)
        try:
            running = asyncio.get_running_loop()
        except RuntimeError:
            running = None
        if running is loop:
            loop.create_task(self._send_all(text))
        else:
            asyncio.run_coroutine_threadsafe(self._send_all(text), loop)


hub = Hub()
