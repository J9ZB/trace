"""Viewer back end (SPEC §7): load the pixels of an image or a video frame, run recipes with caching, save
processed versions / grabbed frames as derived files, verify them, export them.

Caches live in ``evidence/derived/`` and can be deleted at any time; they are rebuilt from the originals:
- ``frames/<sha256>/index.json`` and ``frames/<sha256>/<n>.png`` — video frame index and decoded frames
- ``cache/<key>.png`` (+ ``.json`` report) — rendered recipes
Saved versions are *not* cache: ``versions/<sha256>.png`` is hashed, read-only and listed in the Derived table.
"""

from __future__ import annotations

import contextlib
import hashlib
import json
import os
import threading
from collections import OrderedDict
from pathlib import Path
from typing import Any

import numpy as np
from sqlmodel import col, select

from app.core.case import CaseContext
from app.core.hashing import hash_file
from app.models import Derived, Evidence, utcnow_iso
from app.services import enhance, frames
from app.services.importer import set_read_only

VIEWABLE_KINDS = ("image", "video")
CACHE_MAX_FILES = 600


class ViewerError(RuntimeError):
    pass


# ---------------------------------------------------------------- small in-memory LRU

class _Lru:
    def __init__(self, size: int) -> None:
        self.size = size
        self.data: OrderedDict[str, Any] = OrderedDict()
        self.lock = threading.Lock()

    def get(self, key: str) -> Any:
        with self.lock:
            if key in self.data:
                self.data.move_to_end(key)
                return self.data[key]
        return None

    def put(self, key: str, value: Any) -> None:
        with self.lock:
            self.data[key] = value
            self.data.move_to_end(key)
            while len(self.data) > self.size:
                self.data.popitem(last=False)


_sources = _Lru(4)
_renders = _Lru(6)


# ---------------------------------------------------------------- paths

def original_path(ctx: CaseContext, ev: Evidence) -> Path:
    p = (ctx.root / ev.stored_path).resolve()
    if not p.is_file() or ctx.originals.resolve() not in p.parents:
        raise ViewerError("The stored original is missing from the project folder")
    return p


def frames_dir(ctx: CaseContext, ev: Evidence) -> Path:
    return ctx.derived / "frames" / ev.sha256


def cache_dir(ctx: CaseContext) -> Path:
    return ctx.derived / "cache"


def versions_dir(ctx: CaseContext) -> Path:
    return ctx.derived / "versions"


def _atomic_write(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{threading.get_ident()}.tmp")
    tmp.write_bytes(data)
    os.replace(tmp, path)


def _prune(d: Path) -> None:
    files = sorted(d.glob("*.png"), key=lambda p: p.stat().st_mtime)
    for f in files[: max(0, len(files) - CACHE_MAX_FILES)]:
        for g in (f, f.with_suffix(".json")):
            with contextlib.suppress(OSError):
                g.unlink()


# ---------------------------------------------------------------- sources

def check_viewable(ev: Evidence) -> None:
    if ev.kind not in VIEWABLE_KINDS:
        raise ViewerError(f"The viewer opens images and video; this item is {ev.kind}")


def video_index(ctx: CaseContext, ev: Evidence) -> dict[str, Any]:
    try:
        return frames.index_for(original_path(ctx, ev), frames_dir(ctx, ev))
    except frames.FrameError as exc:
        raise ViewerError(str(exc)) from exc


def load_source(ctx: CaseContext, ev: Evidence, frame: int | None) -> tuple[np.ndarray, dict[str, Any]]:
    """Pixels of an image, or of video frame ``frame`` (default 0), as 8-bit RGB."""
    check_viewable(ev)
    if ev.kind == "image":
        key = f"{ev.sha256}"
        hit = _sources.get(key)
        if hit is not None:
            return hit
        try:
            img, info = enhance.load_rgb(original_path(ctx, ev))
        except (OSError, ValueError) as exc:
            raise ViewerError(f"Could not decode this image: {exc}") from exc
        _sources.put(key, (img, info))
        return img, info
    n = frame or 0
    key = f"{ev.sha256}#{n}"
    hit = _sources.get(key)
    if hit is not None:
        return hit
    idx = video_index(ctx, ev)
    f = frames_dir(ctx, ev) / f"{n}.png"
    if f.exists():
        img = enhance.decode_png(f.read_bytes())
    else:
        try:
            img = frames.extract_frame(original_path(ctx, ev), idx, n)
        except frames.FrameError as exc:
            raise ViewerError(str(exc)) from exc
        _atomic_write(f, enhance.encode_png(img, 1))
    info = {"mode": "RGB", "frame": n, "frame_time": idx["times"][n], "notes": []}
    if idx.get("rotation"):
        info["notes"].append(f"Rotation metadata ({idx['rotation']}°) is not applied: pixels are shown as stored")
    _sources.put(key, (img, info))
    return img, info


# ---------------------------------------------------------------- rendering

def _render_key(ev: Evidence, frame: int | None, recipe: list[dict[str, Any]]) -> str:
    basis = f"{ev.sha256}|{frame if ev.kind == 'video' else ''}|{enhance.ENHANCE_VERSION}|{enhance.recipe_key(recipe)}"
    return hashlib.sha256(basis.encode()).hexdigest()[:40]


def render(ctx: CaseContext, ev: Evidence, frame: int | None, recipe_in: Any) -> tuple[np.ndarray, dict[str, Any],
                                                                                         bytes | None]:
    """Run a recipe on an item (cached). Returns (pixels, report, png bytes if already encoded)."""
    try:
        recipe = enhance.validate_recipe(recipe_in)
    except enhance.RecipeError as exc:
        raise ViewerError(str(exc)) from exc
    key = _render_key(ev, frame, recipe)
    hit = _renders.get(key)
    if hit is not None:
        return hit
    src, info = load_source(ctx, ev, frame)
    if not recipe:
        report = {"steps": [], "width": int(src.shape[1]), "height": int(src.shape[0]), "source": info}
        _renders.put(key, (src, report, None))
        return src, report, None
    f = cache_dir(ctx) / f"{key}.png"
    j = f.with_suffix(".json")
    if f.exists() and j.exists():
        data = f.read_bytes()
        out = (enhance.decode_png(data), json.loads(j.read_text(encoding="utf-8")), data)
        _renders.put(key, out)
        return out
    try:
        res = enhance.apply_recipe(src, recipe)
    except enhance.RecipeError as exc:
        raise ViewerError(str(exc)) from exc
    report = {**res.report, "source": info}
    data = enhance.encode_png(res.image, 1)
    _atomic_write(f, data)
    _atomic_write(j, json.dumps(report).encode())
    _prune(cache_dir(ctx))
    _renders.put(key, (res.image, report, data))
    return res.image, report, data


def png_of(img: np.ndarray, data: bytes | None) -> bytes:
    return data if data is not None else enhance.encode_png(img, 1)


# ---------------------------------------------------------------- derived files

def derived_dict(d: Derived) -> dict[str, Any]:
    out = d.model_dump(exclude={"recipe_json", "report_json", "tool_versions_json"})
    out["recipe"] = json.loads(d.recipe_json or "[]")
    out["report"] = json.loads(d.report_json or "{}")
    out["tool_versions"] = json.loads(d.tool_versions_json or "{}")
    return out


def list_derived(ctx: CaseContext, evidence_id: int) -> list[dict[str, Any]]:
    with ctx.session() as s:
        rows = s.exec(select(Derived).where(Derived.evidence_id == evidence_id).order_by(col(Derived.id))).all()
    return [derived_dict(d) for d in rows]


def save_derived(ctx: CaseContext, ev: Evidence, frame: int | None, recipe_in: Any, label: str,
                 kind: str = "version") -> tuple[dict[str, Any], bool]:
    """Save a processed version (or a grabbed frame when the recipe is empty and the item is a video).
    Returns (record, created). Saving the same pixels from the same item again returns the existing record."""
    if ev.kind == "video" and frame is None:
        raise ViewerError("Choose a frame of the video first")
    img, report, data = render(ctx, ev, frame if ev.kind == "video" else None, recipe_in)
    recipe = enhance.validate_recipe(recipe_in)
    if not recipe and ev.kind == "image":
        raise ViewerError("Nothing to save: add an adjustment or an editing check first (the original is already "
                          "there)")
    psha = enhance.pixel_sha256(img)
    with ctx.session() as s:
        q = select(Derived).where(Derived.evidence_id == ev.id, Derived.pixel_sha256 == psha)
        q = q.where(Derived.frame_index == frame) if ev.kind == "video" else q.where(col(Derived.frame_index).is_(None))
        existing = s.exec(q).first()
    if existing:
        return derived_dict(existing), False
    png = png_of(img, data)
    sha = hashlib.sha256(png).hexdigest()
    rel = Path("evidence") / "derived" / "versions" / f"{sha}.png"
    dest = ctx.root / rel
    if not dest.exists():
        _atomic_write(dest, png)
        set_read_only(dest)
    fsha, md5, size = hash_file(dest)
    if fsha != sha:
        raise ViewerError("The saved file's hash does not match what was written, so nothing was saved")
    ftime = None
    if ev.kind == "video" and frame is not None:
        ftime = video_index(ctx, ev)["times"][frame]
    d = Derived(evidence_id=ev.id or 0, kind=kind if recipe or ev.kind != "video" else "frame",
                label=label.strip()[:200] or _auto_label(recipe, frame if ev.kind == "video" else None),
                recipe_json=json.dumps(recipe), report_json=json.dumps({k: v for k, v in report.items()
                                                                        if k != "source"}),
                frame_index=frame if ev.kind == "video" else None, frame_time=ftime,
                stored_path=rel.as_posix(), sha256=sha, md5=md5, size=size, pixel_sha256=psha,
                width=int(img.shape[1]), height=int(img.shape[0]), parent_sha256=ev.sha256,
                tool_versions_json=json.dumps(enhance.tool_versions()), created_at=utcnow_iso())
    with ctx.session() as s:
        s.add(d)
        s.commit()
        s.refresh(d)
    ctx.audit.log("derived.create", "derived", d.id or 0, {
        "kind": d.kind, "evidence_id": ev.id, "parent_sha256": ev.sha256, "frame_index": d.frame_index,
        "frame_time": ftime, "recipe": recipe, "label": d.label, "sha256": sha, "md5": md5, "size": size,
        "pixel_sha256": psha, "width": d.width, "height": d.height, "path": d.stored_path,
        "tool_versions": enhance.tool_versions()})
    return derived_dict(d), True


def _auto_label(recipe: list[dict[str, Any]], frame: int | None) -> str:
    names = [enhance.OPS[s["op"]][0].label for s in recipe]
    head = f"Frame {frame + 1}" if frame is not None else ""  # viewer counts frames from 1
    body = " → ".join(names)
    return " · ".join(x for x in (head, body) if x) or "Version"


def get_derived(ctx: CaseContext, derived_id: int) -> Derived:
    with ctx.session() as s:
        d = s.get(Derived, derived_id)
    if not d:
        raise ViewerError("Derived file not found")
    return d


def derived_file(ctx: CaseContext, d: Derived) -> Path:
    p = (ctx.root / d.stored_path).resolve()
    if not p.is_file() or versions_dir(ctx).resolve() not in p.parents:
        raise ViewerError("The derived file is missing from the project folder")
    return p


def verify_derived(ctx: CaseContext, d: Derived) -> dict[str, Any]:
    """Two checks: the stored file still has its recorded SHA-256, and re-running the recorded recipe on the
    original reproduces exactly the same pixels."""
    with ctx.session() as s:
        ev = s.get(Evidence, d.evidence_id)
    if not ev:
        raise ViewerError("The original file is gone from the Library")
    out: dict[str, Any] = {"derived_id": d.id, "verified_at": utcnow_iso()}
    try:
        fsha, _md5, _size = hash_file(derived_file(ctx, d))
        out["file_sha256"] = fsha
        out["file_ok"] = fsha == d.sha256
    except ViewerError as exc:
        out["file_ok"] = False
        out["file_error"] = str(exc)
    out["parent_ok"] = ev.sha256 == d.parent_sha256
    # bypass caches: recompute from the original
    src, _info = (enhance.load_rgb(original_path(ctx, ev)) if ev.kind == "image" else
                  (frames.extract_frame(original_path(ctx, ev), video_index(ctx, ev), d.frame_index or 0), {}))
    recipe = json.loads(d.recipe_json or "[]")
    img = enhance.apply_recipe(src, enhance.validate_recipe(recipe)).image if recipe else src
    out["pixel_sha256"] = enhance.pixel_sha256(img)
    out["reproduced"] = out["pixel_sha256"] == d.pixel_sha256
    recorded = json.loads(d.tool_versions_json or "{}")
    now = enhance.tool_versions()
    out["tool_versions_recorded"] = recorded
    out["tool_versions_now"] = now
    out["ok"] = bool(out["file_ok"] and out["parent_ok"] and out["reproduced"])
    ctx.audit.log("derived.verify", "derived", d.id or 0, {k: v for k, v in out.items()
                                                      if k not in ("tool_versions_recorded",)})
    return out


def export_png(ctx: CaseContext, name_hint: str, png: bytes, details: dict[str, Any]) -> dict[str, Any]:
    from datetime import UTC, datetime

    ctx.exports.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(UTC).strftime("%Y%m%d-%H%M%S-%f")[:-3]
    name = f"viewer-{stamp}-{name_hint}.png"
    p = ctx.exports / name
    p.write_bytes(png)
    sha = hashlib.sha256(png).hexdigest()
    ctx.audit.log("viewer.export", "export", name, {"sha256": sha, "size": len(png), **details})
    return {"name": name, "sha256": sha, "size": len(png), "url": f"/api/viewer/exports/{name}"}
