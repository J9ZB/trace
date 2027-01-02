"""Export a case as a .tracecase archive and import one back with hash verification.

Archive = zip (stored, no compression for media) containing:
  manifest.json   format info + every file's sha256/size + evidence list + audit chain head
  case.db         consistent snapshot (SQLite backup API)
  evidence/...    originals + derived
  captures/...    web captures
  lookups/...     answers of looked up sources, as they came
  log/audit.jsonl audit mirror
"""

from __future__ import annotations

import json
import os
import tempfile
import zipfile
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from sqlmodel import Session, create_engine, select

from app.core import config, safety
from app.core.case import DB_NAME, CaseContext, CaseError, slugify, unique_folder
from app.core.hashing import hash_file
from app.core.jobs import JobContext
from app.models import Case, Evidence
from app.services.importer import remove_tree, set_read_only

FORMAT = "tracecase"
FORMAT_VERSION = 1
INCLUDE_DIRS = ("evidence", "captures", "lookups", "log")
STORED_EXT = {".jpg", ".jpeg", ".png", ".gif", ".webp", ".heic", ".mp4", ".mov", ".mkv", ".webm", ".mp3",
              ".m4a", ".aac", ".ogg", ".opus", ".flac", ".zip", ".glb", ".avif"}


def _case_files(ctx: CaseContext) -> list[Path]:
    files: list[Path] = []
    for d in INCLUDE_DIRS:
        base = ctx.root / d
        if base.exists():
            for root, _dirs, names in os.walk(base):
                for n in sorted(names):
                    if n.startswith(".incoming-"):
                        continue
                    files.append(Path(root) / n)
    return files


def export_case(ctx: CaseContext, job: JobContext | None = None) -> dict[str, Any]:
    case = ctx.info()
    verify = ctx.audit.verify()
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    out = ctx.exports / f"{case.slug}-{stamp}.tracecase"
    files = _case_files(ctx)
    total = len(files) + 1
    with tempfile.TemporaryDirectory() as td:
        snap = Path(td) / DB_NAME
        ctx.snapshot_db(snap)
        entries: list[tuple[Path, str]] = [(snap, DB_NAME)]
        entries += [(f, f.relative_to(ctx.root).as_posix()) for f in files]

        manifest_files: list[dict[str, Any]] = []
        tmp_out = out.with_suffix(".partial")
        with zipfile.ZipFile(tmp_out, "w", allowZip64=True) as zf:
            for i, (src, arc) in enumerate(entries):
                if job:
                    job.check_cancelled()
                    job.update(i / total, f"Packing {arc}")
                sha, md5, size = hash_file(src)
                manifest_files.append({"path": arc, "sha256": sha, "md5": md5, "size": size})
                comp = zipfile.ZIP_STORED if src.suffix.lower() in STORED_EXT else zipfile.ZIP_DEFLATED
                zf.write(src, arc, compress_type=comp)
            with ctx.session() as s:
                evidence = [{"id": e.id, "sha256": e.sha256, "md5": e.md5, "stored_path": e.stored_path,
                             "original_name": e.original_name} for e in s.exec(select(Evidence))]
            manifest = {
                "format": FORMAT, "format_version": FORMAT_VERSION,
                "app": config.APP_NAME, "app_version": config.APP_VERSION,
                "exported_at": datetime.now(UTC).isoformat().replace("+00:00", "Z"),
                "exported_by": ctx.examiner(),
                "case": case.model_dump(),
                "files": manifest_files,
                "evidence": evidence,
                "audit": {"count": verify["count"], "last_hash": verify["last_hash"], "chain_ok": verify["ok"]},
            }
            zf.writestr("manifest.json", json.dumps(manifest, indent=2, ensure_ascii=False))
        if job and job.cancelled:
            tmp_out.unlink(missing_ok=True)
            job.check_cancelled()
        os.replace(tmp_out, out)

    if job:
        job.update(0.99, "Finishing the project file…", force=True)
    sha, md5, size = hash_file(out)
    if job:
        job.update(1.0, f"Exported {out.name}", force=True)
    ctx.audit.log("case.export", "case", case.id or "", {
        "archive": out.name, "sha256": sha, "md5": md5, "size": size, "files": len(entries),
        "evidence": len(evidence), "audit_chain_ok": verify["ok"]})
    return {"archive": out.name, "path": str(out), "sha256": sha, "md5": md5, "size": size,
            "files": len(entries), "evidence": len(evidence), "audit_chain_ok": verify["ok"]}


def _safe_member(name: str) -> bool:
    """The database, or a file in one of the folders that an export holds."""
    return name == DB_NAME or (safety.is_inside(name) and "\\" not in name and name.split("/")[0] in INCLUDE_DIRS)


def import_case_archive(archive: Path, dest_root: Path | None = None,
                        job: JobContext | None = None) -> dict[str, Any]:
    """Extract and verify an archive into a new case folder. On any verification failure the
    extracted folder is removed and CaseError is raised with the full list of problems."""
    archive = Path(archive)
    if not zipfile.is_zipfile(archive):
        raise CaseError("Not a .tracecase archive (not a zip file)")
    archive_sha, _md5, _size = hash_file(archive)
    root = Path(dest_root) if dest_root else Path(config.load_settings().cases_root)
    root.mkdir(parents=True, exist_ok=True)

    with zipfile.ZipFile(archive) as zf:
        try:
            manifest = json.loads(zf.read("manifest.json"))
        except KeyError as exc:
            raise CaseError("Archive has no manifest.json") from exc
        if manifest.get("format") != FORMAT:
            raise CaseError("This archive is not a Trace project")
        if int(manifest.get("format_version", 0)) > FORMAT_VERSION:
            raise CaseError("Archive was made by a newer version of Trace")
        names = [n for n in zf.namelist() if n != "manifest.json" and not n.endswith("/")]
        bad = [n for n in names if not _safe_member(n)]
        if bad:
            raise CaseError(f"Archive contains unsafe paths: {bad[:5]}")
        if not safety.fits(zf, root):
            raise CaseError("There is not enough free space on the disk to unpack this")

        case_meta = manifest.get("case", {})
        folder = unique_folder(root, slugify(case_meta.get("slug") or case_meta.get("name") or "case"))
        folder.mkdir(parents=True)
        problems: list[dict[str, Any]] = []
        try:
            expected = {f["path"]: f for f in manifest.get("files", [])}
            for i, n in enumerate(names):
                if job:
                    job.check_cancelled()
                    job.update(0.8 * i / max(len(names), 1), f"Extracting {n}")
                zf.extract(n, folder)
            # 1. every manifest file present with the right hash; nothing extra
            for i, (path, meta) in enumerate(expected.items()):
                if job:
                    job.update(0.8 + 0.15 * i / max(len(expected), 1), f"Verifying {path}")
                fp = folder / path
                if not fp.exists():
                    problems.append({"path": path, "problem": "missing"})
                    continue
                sha, _m, size = hash_file(fp)
                if sha != meta["sha256"]:
                    problems.append({"path": path, "problem": "hash_mismatch",
                                     "expected": meta["sha256"], "found": sha})
            for n in names:
                if n not in expected:
                    problems.append({"path": n, "problem": "not_in_manifest"})
            if not (folder / DB_NAME).exists():
                raise CaseError("The archive has no project database (case.db)")

            # 2. every evidence row's original matches its recorded sha256
            engine = create_engine(f"sqlite:///{(folder / DB_NAME).as_posix()}")
            try:
                if problem := safety.project_problem(engine):
                    raise CaseError(problem)
                with Session(engine) as s:
                    rows = list(s.exec(select(Evidence)))
                    case_row = s.exec(select(Case)).first()
                    for ev in rows:
                        fp = folder / ev.stored_path
                        if not fp.exists():
                            problems.append({"path": ev.stored_path, "problem": "evidence_missing",
                                             "evidence_id": ev.id})
                            continue
                        sha, _m, _s = hash_file(fp)
                        if sha != ev.sha256:
                            problems.append({"path": ev.stored_path, "problem": "evidence_hash_mismatch",
                                             "evidence_id": ev.id, "expected": ev.sha256, "found": sha})
                    if case_row is not None and case_row.slug != folder.name:
                        case_row.slug = folder.name
                        s.add(case_row)
                        s.commit()
            finally:
                engine.dispose()
            if problems:
                raise CaseError("Verification failed")
        except BaseException:
            remove_tree(folder)
            if problems:
                raise CaseError(json.dumps({"message": "Archive verification failed — nothing was imported",
                                            "problems": problems})) from None
            raise

    # open it (runs migrations), check audit chain and record the import in its log
    ctx = CaseContext(folder)
    try:
        for ev_path in (folder / "evidence" / "originals").glob("*"):
            if ev_path.is_file():
                set_read_only(ev_path)
        chain = ctx.audit.verify()
        ctx.audit.log("case.import", "case", "", {
            "archive": archive.name, "archive_sha256": archive_sha, "files_verified": len(expected),
            "evidence_verified": len(rows), "audit_chain_ok": chain["ok"],
            "exported_at": manifest.get("exported_at"), "exported_by": manifest.get("exported_by")})
    finally:
        ctx.close()
    config.remember_recent_case(folder)
    if job:
        job.update(1.0, "Import verified", force=True)
    return {"path": str(folder), "name": case_meta.get("name"), "files_verified": len(expected),
            "evidence_verified": len(rows), "audit_chain_ok": chain["ok"],
            "audit_breaks": chain["breaks"], "archive_sha256": archive_sha}
