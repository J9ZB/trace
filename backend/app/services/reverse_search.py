"""Reverse image search (SPEC §13): prepares the picture and opens the search pages. The examiner does the search.

Nothing is uploaded by Trace and no result is read: the search engines do not allow that. The prepared copy is a new
PNG made from the pixels only, so camera, time and position from the original are not in it.
"""

from __future__ import annotations

import hashlib
from datetime import UTC, datetime
from typing import Any

from app.core.case import CaseContext
from app.models import Evidence
from app.services import enhance
from app.services import landmark as lm
from app.services.viewer import ViewerError

ENGINES: dict[str, dict[str, str]] = {
    "google": {"name": "Google Lens", "url": "https://images.google.com/",
               "tip": "Click the camera in the search box, then paste."},
    "bing": {"name": "Bing Visual Search", "url": "https://www.bing.com/visualsearch",
             "tip": "Click the page, then paste."},
    "yandex": {"name": "Yandex Images", "url": "https://yandex.com/images/",
               "tip": "Click the camera in the search box, then paste."},
    "tineye": {"name": "TinEye", "url": "https://tineye.com/", "tip": "Paste, or use Upload."},
}
MAX_SIDE = 1600


class ReverseError(Exception):
    """Shown to the user."""


def picture(ctx: CaseContext, evidence_id: int, frame: int | None, crop: list[float] | None,
            side: int = MAX_SIDE) -> bytes:
    with ctx.session() as s:
        ev = s.get(Evidence, evidence_id)
    if not ev:
        raise ReverseError("This item no longer exists")
    if ev.kind not in ("image", "video"):
        raise ReverseError("Only pictures and video frames can be searched")
    try:
        img, _ = lm.cutout(ctx, ev, (frame or 0) if ev.kind == "video" else None, lm.check_crop(crop) if crop else None)
    except (ViewerError, lm.LandmarkError) as exc:
        raise ReverseError(str(exc)) from exc
    return enhance.encode_png(enhance.thumbnail(img, side), 6)


def prepare(ctx: CaseContext, evidence_id: int, frame: int | None, crop: list[float] | None,
            engines: list[str]) -> dict[str, Any]:
    """Save the clean copy in the exports folder and log what will be searched where."""
    unknown = [e for e in engines if e not in ENGINES]
    if unknown:
        raise ReverseError(f"Unknown search page: {unknown[0]}")
    data = picture(ctx, evidence_id, frame, crop)
    sha = hashlib.sha256(data).hexdigest()
    name = f"reverse-{datetime.now(UTC).strftime('%Y%m%d-%H%M%S-%f')[:-3]}-item{evidence_id}.png"
    ctx.exports.mkdir(parents=True, exist_ok=True)
    (ctx.exports / name).write_bytes(data)
    ctx.audit.log("reverse.prepare", "evidence", evidence_id, {
        "file": name, "sha256": sha, "size": len(data), "frame": frame, "crop": crop,
        "search_pages": [ENGINES[e]["name"] for e in engines]})
    return {"name": name, "path": str(ctx.exports / name), "sha256": sha, "size": len(data),
            "url": f"/api/browser/reverse/files/{name}"}
