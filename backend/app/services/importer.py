"""Evidence intake: copy into evidence/originals/<sha256>.<ext>, hash, dedupe, audit.

Source files are only ever opened for reading. The stored copy is set read-only.
"""

from __future__ import annotations

import os
import shutil
import stat
import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from sqlmodel import select

from app.core.case import CaseContext
from app.core.hashing import copy_and_hash
from app.core.jobs import JobContext
from app.models import Evidence
from app.services.filetype import sniff_file


@dataclass
class ImportItem:
    path: Path  # file to read
    original_name: str
    original_path: str  # informational: absolute source path or uploaded relative path
    mtime: float | None = None  # source last-modified time (POSIX seconds), if known
    kind: str | None = None  # force a kind (e.g. "webcapture" for saved pages); None = detect from content


@dataclass
class ImportReport:
    imported: list[dict[str, Any]] = field(default_factory=list)
    duplicates: list[dict[str, Any]] = field(default_factory=list)
    skipped: list[dict[str, Any]] = field(default_factory=list)
    # item index -> evidence id (new or the existing duplicate); lets callers link what they imported
    ids: dict[int, int] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {
            "counts": {"total": len(self.imported) + len(self.duplicates) + len(self.skipped),
                       "imported": len(self.imported), "duplicates": len(self.duplicates),
                       "skipped": len(self.skipped)},
            "imported": self.imported,
            "duplicates": self.duplicates,
            "skipped": self.skipped,
        }


def collect_paths(paths: list[Path]) -> tuple[list[ImportItem], list[dict[str, Any]]]:
    """Expand files and folders (recursively) into import items."""
    items: list[ImportItem] = []
    missing: list[dict[str, Any]] = []
    for p in paths:
        p = Path(p)
        if p.is_file():
            items.append(ImportItem(p, p.name, str(p.resolve()), p.stat().st_mtime))
        elif p.is_dir():
            base = p.resolve()
            for root, dirs, files in os.walk(base):
                dirs.sort()
                for name in sorted(files):
                    fp = Path(root) / name
                    if fp.is_symlink():
                        continue
                    items.append(ImportItem(fp, name, str(fp), fp.stat().st_mtime))
        else:
            missing.append({"name": p.name, "path": str(p), "reason": "Not found"})
    return items, missing


def _iso(ts: float | None) -> str | None:
    if ts is None:
        return None
    return datetime.fromtimestamp(ts, UTC).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def set_read_only(path: Path) -> None:
    os.chmod(path, stat.S_IREAD | stat.S_IRGRP | stat.S_IROTH)


def import_items(
    ctx: CaseContext,
    items: list[ImportItem],
    job: JobContext | None = None,
    source: str = "file",
    source_ref: str = "",
    report: ImportReport | None = None,
) -> ImportReport:
    report = report or ImportReport()
    total = len(items)
    seen: dict[str, int] = {}  # sha256 -> evidence id, for this batch + existing
    with ctx.session() as s:
        for sha, eid in s.exec(select(Evidence.sha256, Evidence.id)):
            seen[sha] = eid or 0

    for i, item in enumerate(items):
        if job:
            job.check_cancelled()
            job.update(i / max(total, 1), f"Importing {i + 1}/{total}: {item.original_name}")
        tmp = ctx.originals / f".incoming-{uuid.uuid4().hex}"
        try:
            with open(item.path, "rb") as src, open(tmp, "wb") as dst:
                sha, md5, size = copy_and_hash(src, dst)
        except OSError as exc:
            tmp.unlink(missing_ok=True)
            report.skipped.append({"name": item.original_name, "path": item.original_path,
                                   "reason": f"Could not read: {exc.strerror or exc}"})
            continue

        if sha in seen:
            report.ids[i] = seen[sha]
            tmp.unlink(missing_ok=True)
            report.duplicates.append({"name": item.original_name, "path": item.original_path,
                                      "sha256": sha, "existing_id": seen[sha]})
            continue

        kind, mime, ext = sniff_file(tmp)
        if item.kind:
            kind = item.kind
        if not ext:
            ext = Path(item.original_name).suffix.lower()[:10]
        final = ctx.originals / f"{sha}{ext}"
        if final.exists():
            # orphan from an interrupted import: identical bytes by name, keep the existing copy
            tmp.unlink(missing_ok=True)
        else:
            os.replace(tmp, final)
            set_read_only(final)

        ev = Evidence(
            kind=kind, original_name=item.original_name, original_path=item.original_path,
            stored_path=final.relative_to(ctx.root).as_posix(), sha256=sha, md5=md5, size=size,
            mime=mime, source=source, source_ref=source_ref, source_mtime=_iso(item.mtime),
        )
        with ctx.session() as s:
            s.add(ev)
            s.commit()
            s.refresh(ev)
        assert ev.id is not None
        seen[sha] = ev.id
        report.ids[i] = ev.id
        ctx.audit.log("evidence.import", "evidence", ev.id, {
            "original_name": ev.original_name, "original_path": ev.original_path, "sha256": sha, "md5": md5,
            "size": size, "kind": kind, "mime": mime, "stored_path": ev.stored_path, "source": source,
            "source_mtime": ev.source_mtime,
        })
        report.imported.append({"id": ev.id, "name": ev.original_name, "kind": kind, "mime": mime,
                                "size": size, "sha256": sha, "md5": md5})

    if job:
        job.update(1.0, "Import finished", force=True)
    ctx.audit.log("evidence.import_batch", "case", "", {
        "source": source, "source_ref": source_ref, **report.to_dict()["counts"]})
    return report


def remove_tree(path: Path) -> None:
    """Delete a folder that may contain read-only files (staging/extracted temp only)."""

    def onexc(func: Any, p: str, _exc: BaseException) -> None:
        os.chmod(p, stat.S_IWRITE)
        func(p)

    if path.exists():
        shutil.rmtree(path, onexc=onexc)
