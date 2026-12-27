"""Turn a platform export (zip or folder) into evidence, an account, posts and post↔media links.

Chain of custody:
  * the zip (if any) is hashed before it is opened; the hash goes into the audit log and the report
  * every JSON file that was read is imported as evidence itself (kind "document")
  * every media file is imported like any other evidence (copied, hashed, read-only)
  * every post, account and link is audit-logged
Re-importing the same export adds nothing: media are duplicates by hash, posts by fingerprint.
"""

from __future__ import annotations

import json
import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Any

from sqlmodel import select

from app.core.case import CaseContext
from app.core.jobs import JobContext, SubJob
from app.core.words import count
from app.models import Account, Evidence, Post, PostMedia
from app.services import accounts
from app.services.importer import ImportItem, import_items, remove_tree
from app.services.platforms import facebook, instagram, tiktok
from app.services.platforms.common import (
    LABEL,
    SOURCE_FOR,
    ExportError,
    ExportTree,
    ParseResult,
    hashtags,
    mentions,
    safe_extract,
    sha256_file,
)

PARSERS: dict[str, Any] = {"facebook": facebook, "instagram": instagram, "tiktok": tiktok}


def _open(ctx: CaseContext, src: Path, job: JobContext | None) -> tuple[Path, dict[str, Any], Callable[[], None]]:
    """Return (export root, source info, cleanup)."""
    if src.is_dir():
        return src, {"name": src.name, "path": str(src), "type": "folder"}, lambda: None
    if src.is_file():
        if job:
            job.update(0.01, f"Hashing {src.name}…", force=True)
        info = {"name": src.name, "path": str(src), "type": "zip", "sha256": sha256_file(src),
                "size": src.stat().st_size}
        dest = ctx.staging / f"export-{uuid.uuid4().hex}"
        dest.mkdir(parents=True)
        if job:
            job.update(0.03, f"Extracting {src.name}…", force=True)
        try:
            safe_extract(src, dest)
        except BaseException:
            remove_tree(dest)
            raise
        return dest, info, lambda: remove_tree(dest)
    raise ExportError(f"Not found: {src}")


def _detect_other(tree: ExportTree, platform: str) -> str | None:
    for other, mod in PARSERS.items():
        if other != platform and mod.looks_like(tree):
            return other
    return None


def ingest(ctx: CaseContext, platform: str, src: Path, job: JobContext | None = None,
           account_id: int | None = None, display_name: str | None = None) -> dict[str, Any]:
    if platform not in PARSERS:
        raise ExportError(f"Unknown platform {platform!r}")
    label = LABEL[platform]
    root, source, cleanup = _open(ctx, src, job)
    if display_name:
        source["name"] = display_name
    try:
        tree = ExportTree(root)
        if tree.has_html_only():
            raise ExportError(f"This {label} export is in HTML format. Trace reads the JSON format: "
                              f"request a new download and choose Format: JSON.")
        mod = PARSERS[platform]
        if not mod.looks_like(tree):
            other = _detect_other(tree, platform)
            if other:
                raise ExportError(f"This looks like a {LABEL[other]} export, not {label}. "
                                  f"Choose {LABEL[other]} and try again.")
            raise ExportError(f"No {label} JSON export found in {source['name']}. "
                              f"Select the downloaded zip or the folder you extracted it to.")
        if job:
            job.update(0.05, f"Reading {label} JSON files…", force=True)
        parsed: ParseResult = mod.parse(tree)
        return _store(ctx, platform, tree, parsed, source, job, account_id)
    finally:
        cleanup()


def _store(ctx: CaseContext, platform: str, tree: ExportTree, parsed: ParseResult, source: dict[str, Any],
           job: JobContext | None, account_id: int | None) -> dict[str, Any]:
    label, src_kind = LABEL[platform], SOURCE_FOR[platform]
    warnings = list(parsed.warnings)
    source_ref = f"{source['name']}" + (f" (sha256 {source['sha256']})" if source.get("sha256") else "")
    from_folder = source["type"] == "folder"

    # --- files to import: the JSON we read, then each media file once
    items: list[ImportItem] = []
    index_of: dict[Path, int] = {}

    def add(p: Path, kind: str | None = None) -> None:
        if p in index_of:
            return
        index_of[p] = len(items)
        items.append(ImportItem(p, p.name, f"{label} export: {tree.rel(p)}",
                                p.stat().st_mtime if from_folder else None, kind))

    for p in parsed.source_files:
        add(p, "document")
    for parsed_post in parsed.posts:
        for m in parsed_post.media:
            if m.path:
                add(m.path)
    files = import_items(ctx, items, SubJob(job, 0.05, 0.85) if job else None, source=src_kind,
                         source_ref=source_ref)
    eid_for = {p: files.ids[i] for p, i in index_of.items() if i in files.ids}

    # --- account
    created = False
    acc: Account | None = None
    if account_id is not None:
        acc = accounts.get(ctx, account_id)
        if not acc:
            raise ExportError(f"Account #{account_id} does not exist")
        if parsed.account and parsed.account.handle.lower() != acc.handle.lower():
            warnings.append(f"The export belongs to {parsed.account.handle!r} but was assigned to account "
                            f"{acc.handle!r} as requested.")
    elif parsed.account:
        a = parsed.account
        acc, created = accounts.find_or_create(ctx, platform, a.handle, display_name=a.display_name,
                                               profile_url=a.profile_url, source=src_kind,
                                               platform_user_id=a.platform_user_id)
    else:
        acc, created = accounts.find_or_create(ctx, platform, f"unknown-{platform}-export",
                                               display_name=f"Unidentified {label} account", source=src_kind)
        warnings.append("No profile information in the export; posts were assigned to an 'unidentified' account. "
                        "Rename it on the Session screen once you know who it is.")
    assert acc is not None and acc.id is not None
    account_key = f"{platform}:{acc.handle.lower()}"

    # --- posts and links
    n_new = n_existing = 0
    missing: list[dict[str, Any]] = []
    linked: set[int] = set()
    new_posts: list[dict[str, Any]] = []
    total = len(parsed.posts)
    with ctx.session() as s:
        existing_fp = set(s.exec(select(Post.fingerprint)).all())
    for n, pp in enumerate(parsed.posts):
        if job:
            job.check_cancelled()
            job.update(0.85 + 0.13 * n / max(total, 1), f"Adding posts {n + 1}/{total}…")
        fp = pp.fingerprint(account_key)
        media_ids = [eid_for.get(m.path) if m.path else None for m in pp.media]
        if fp in existing_fp:
            n_existing += 1
            linked.update(i for i in media_ids if i)
            continue
        existing_fp.add(fp)
        text_all = "\n".join(x for x in (pp.text, *(m.description for m in pp.media)) if x)
        post = Post(
            account_id=acc.id, platform=platform, kind=pp.kind, post_url=pp.url, title=pp.title, text=pp.text,
            posted_at_utc=pp.posted_at_utc, posted_time_source=pp.posted_time_source,
            hashtags_json=json.dumps(hashtags(text_all), ensure_ascii=False),
            mentions_json=json.dumps(mentions(text_all), ensure_ascii=False),
            links_json=json.dumps(pp.links, ensure_ascii=False),
            place_json=json.dumps(pp.place, ensure_ascii=False) if pp.place else None,
            raw_json=json.dumps(pp.raw | ({"tags": pp.tags} if pp.tags else {}), ensure_ascii=False, default=str),
            source=src_kind, source_ref=f"{pp.source_file}#{pp.source_index}", fingerprint=fp,
        )
        links_made: list[int] = []
        with ctx.session() as s:
            s.add(post)
            s.commit()
            s.refresh(post)
            for pos, (m, eid) in enumerate(zip(pp.media, media_ids, strict=True)):
                s.add(PostMedia(post_id=post.id or 0, evidence_id=eid, position=pos, uri=m.uri,
                                taken_at_utc=m.taken_at_utc, uploaded_at_utc=m.uploaded_at_utc,
                                upload_ip=m.upload_ip, lat=m.lat, lon=m.lon, camera=m.camera, title=m.title,
                                description=m.description, raw_json=json.dumps(m.raw, ensure_ascii=False)))
                if eid is None:
                    missing.append({"uri": m.uri, "post_id": post.id, "post_kind": pp.kind})
                    continue
                ev = s.get(Evidence, eid)
                if ev and (ev.post_id is None or ev.account_id is None):
                    ev.post_id = ev.post_id or post.id
                    ev.account_id = ev.account_id or acc.id
                    s.add(ev)
                    links_made.append(eid)
                linked.add(eid)
            s.commit()
        n_new += 1
        ctx.audit.log("post.create", "post", post.id or "", {
            "platform": platform, "kind": pp.kind, "account_id": acc.id, "posted_at_utc": pp.posted_at_utc,
            "source": src_kind, "source_ref": post.source_ref, "fingerprint": fp,
            "media_evidence_ids": [i for i in media_ids if i],
            "missing_media": [m.uri for m in pp.media if not m.path]})
        for eid in links_made:
            ctx.audit.log("evidence.link", "evidence", eid, {"post_id": post.id, "account_id": acc.id})
        if len(new_posts) < 500:
            new_posts.append({"id": post.id, "kind": pp.kind, "posted_at_utc": pp.posted_at_utc,
                              "text": pp.text[:280], "title": pp.title[:120], "media": len(pp.media),
                              "missing": len([m for m in pp.media if not m.path])})

    # the JSON source files belong to the account too
    with ctx.session() as s:
        for p in parsed.source_files:
            eid = eid_for.get(p)
            ev = s.get(Evidence, eid) if eid else None
            if ev and ev.account_id is None:
                ev.account_id = acc.id
                s.add(ev)
        s.commit()

    media_paths = {m.path for pp in parsed.posts for m in pp.media if m.path}
    media_new = len([p for p in media_paths if index_of[p] in files.ids
                     and any(r["id"] == files.ids[index_of[p]] for r in files.imported)])
    counts = {
        "posts_found": total, "posts_new": n_new, "posts_existing": n_existing,
        "media_listed": sum(len(pp.media) for pp in parsed.posts), "media_files": len(media_paths),
        "media_imported": media_new, "media_duplicates": len(media_paths) - media_new,
        "media_missing": len(missing), "source_files": len(parsed.source_files),
        "files_skipped": len(files.skipped),
    }
    if files.skipped:
        warnings.extend(f"Could not import {x['path']}: {x['reason']}" for x in files.skipped[:20])
    result = {
        "platform": platform, "label": label, "layout": parsed.layout, "source": source,
        "account": {"id": acc.id, "handle": acc.handle, "display_name": acc.display_name, "created": created},
        "counts": counts, "missing": missing, "warnings": warnings, "posts": new_posts,
        "linked_evidence_ids": sorted(linked),
        "new_evidence_ids": sorted(r["id"] for r in files.imported),
    }
    ctx.audit.log("platform.import", "account", acc.id, {
        "platform": platform, "source": source, "layout": parsed.layout, "counts": counts,
        "warnings": warnings[:50], "missing": [m["uri"] for m in missing][:200]})
    if job:
        job.update(1.0, f"{label}: {count(n_new, 'new post')}, {count(media_new, 'media file')} imported", force=True)
    return result
