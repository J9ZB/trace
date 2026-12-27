"""Starts the browser that makes PDFs and captures: Playwright's Chromium, or the Edge that Windows already has."""

from __future__ import annotations

from typing import Any

MISSING = "Executable doesn't exist"
NONE_HERE = ("This needs a browser on this PC: Microsoft Edge, or Chromium for Playwright "
             "(.venv\\Scripts\\python -m playwright install chromium)")


def _no_edge(exc: Exception) -> bool:
    return MISSING in str(exc) or "is not found at" in str(exc)


def launch(pw: Any, **options: Any) -> Any:
    from playwright.sync_api import Error

    options.setdefault("chromium_sandbox", True)  # Playwright leaves it off, and captures open pages of strangers
    try:
        return pw.chromium.launch(**options)
    except Error as exc:
        if MISSING not in str(exc):
            raise
    try:
        return pw.chromium.launch(channel="msedge", **options)
    except Error as exc:
        raise Error(NONE_HERE) if _no_edge(exc) else exc from exc


async def launch_async(pw: Any, **options: Any) -> Any:
    from playwright.async_api import Error

    try:
        return await pw.chromium.launch(**options)
    except Error as exc:
        if MISSING not in str(exc):
            raise
    try:
        return await pw.chromium.launch(channel="msedge", **options)
    except Error as exc:
        raise Error(NONE_HERE) if _no_edge(exc) else exc from exc
