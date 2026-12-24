"""Single URL capture (SPEC §4.4): a public page is loaded in headless Chromium (Playwright) and saved as
a full-page PNG, the rendered HTML and an MHTML archive, together with the HTTP status, response
headers, redirect chain, final URL and timestamps (capture.json). Optionally the page's media is
downloaded with yt-dlp (public content only: no cookies, no login), with its .info.json.

Everything is imported as evidence (hashed, read-only) and audit-logged; a Capture row ties it together.
"""

from __future__ import annotations

import base64
import contextlib
import hashlib
import json
import re
import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Any, cast
from urllib.parse import urlsplit

from sqlmodel import col, select

from app.core.case import CaseContext
from app.core.jobs import JobCancelled, JobContext
from app.models import Capture, Evidence, Highlight, utcnow_iso
from app.services import tools
from app.services.importer import ImportItem, import_items, remove_tree
from app.services.platforms.common import sha256_file

VIEWPORT: Any = {"width": 1366, "height": 900}
NAV_TIMEOUT_MS = 45_000


class CaptureError(Exception):
    """Shown to the user as the job error."""


def validate_url(url: str) -> str:
    url = url.strip()
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.netloc:
        raise CaptureError("Enter a full http:// or https:// address")
    return url


def _slug(s: str) -> str:
    return re.sub(r"[^A-Za-z0-9.-]+", "-", s).strip("-")[:60] or "page"


AUTOSCROLL_JS = """async () => {
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  let last = -1;
  for (let i = 0; i < 40; i++) {
    window.scrollBy(0, window.innerHeight);
    await sleep(120);
    const y = window.scrollY + window.innerHeight;
    if (y >= document.documentElement.scrollHeight || window.scrollY === last) break;
    last = window.scrollY;
  }
  window.scrollTo(0, 0);
  await sleep(200);
}"""


def _fetch_favicon(page: Any) -> dict[str, Any] | None:
    """The site's own icon (small, best effort), kept inside the capture record for the board's link cards."""
    try:
        href = page.evaluate("""() => document.querySelector('link[rel~="icon"]')?.href
                                      || new URL('/favicon.ico', location.href).href""")
        if not str(href).startswith(("http://", "https://")):
            return None
        r = page.context.request.get(href, timeout=5000)
        mime = r.headers.get("content-type", "").split(";")[0].strip().lower()
        body = r.body()
        if not r.ok or not mime.startswith("image/") or not 0 < len(body) <= 65_536:
            return None
        return {"url": href, "mime": mime, "sha256": hashlib.sha256(body).hexdigest(),
                "base64": base64.b64encode(body).decode("ascii")}
    except Exception:  # noqa: BLE001 - an icon must never make a capture fail
        return None


def _load_page(url: str, work: Path, job: JobContext | None) -> dict[str, Any]:
    from playwright.sync_api import Error as PlaywrightError
    from playwright.sync_api import TimeoutError as PlaywrightTimeout
    from playwright.sync_api import sync_playwright

    def step(p: float, msg: str) -> None:
        if job:
            job.check_cancelled()
            job.update(p, msg, force=True)

    info: dict[str, Any] = {}
    try:
        with sync_playwright() as pw:
            step(0.05, "Starting Chromium…")
            browser = pw.chromium.launch()
            try:
                context = browser.new_context(viewport=VIEWPORT, locale="en-US", service_workers="block")
                page = context.new_page()
                step(0.1, f"Loading {url}…")
                info["load_started_at"] = utcnow_iso()
                resp = page.goto(url, wait_until="load", timeout=NAV_TIMEOUT_MS)
                try:
                    page.wait_for_load_state("networkidle", timeout=10_000)
                except PlaywrightTimeout:
                    info["note"] = "Network did not go idle within 10 s; captured anyway."
                step(0.3, "Scrolling to load lazy content…")
                page.evaluate(AUTOSCROLL_JS)
                info["captured_at"] = utcnow_iso()
                step(0.4, "Saving full-page screenshot…")
                page.screenshot(path=str(work / "page.png"), full_page=True)
                step(0.5, "Saving HTML…")
                (work / "page.html").write_text(page.content(), encoding="utf-8")
                step(0.55, "Saving MHTML…")
                cdp = context.new_cdp_session(page)
                (work / "page.mhtml").write_text(cdp.send("Page.captureSnapshot", {"format": "mhtml"})["data"],
                                                 encoding="utf-8", newline="")
                redirects: list[dict[str, Any]] = []
                if resp:
                    r = resp.request.redirected_from
                    while r:
                        rr = r.response()
                        redirects.append({"url": r.url, "status": rr.status if rr else None,
                                          "location": (rr.headers.get("location") if rr else None)})
                        r = r.redirected_from
                    redirects.reverse()
                info["favicon"] = _fetch_favicon(page)
                info.update({
                    "final_url": page.url, "title": page.title(), "http_status": resp.status if resp else None,
                    "status_text": resp.status_text if resp else "", "headers": resp.all_headers() if resp else {},
                    "redirects": redirects, "browser": f"Chromium {browser.version} (Playwright, headless)",
                    "user_agent": page.evaluate("navigator.userAgent"), "viewport": VIEWPORT,
                })
            finally:
                browser.close()
    except JobCancelled:
        raise
    except PlaywrightTimeout as exc:
        raise CaptureError(f"The page did not load within {NAV_TIMEOUT_MS // 1000} s: {url}") from exc
    except PlaywrightError as exc:
        msg = str(exc).splitlines()[0]
        if "Executable doesn't exist" in str(exc):
            msg = "Chromium for Playwright is not installed: run .venv\\Scripts\\python -m playwright install chromium"
        raise CaptureError(f"Could not capture the page: {msg}") from exc
    return info


class _QuietLogger:
    """yt-dlp prints errors to stderr even when quiet; the error is reported in the result instead."""

    def debug(self, msg: str) -> None: ...

    def info(self, msg: str) -> None: ...

    def warning(self, msg: str) -> None: ...

    def error(self, msg: str) -> None: ...


def _download_media(url: str, dest: Path, job: JobContext | None) -> tuple[list[Path], list[Path], str, dict[str, Any]]:
    """yt-dlp, public content only. Returns (media files, info.json files, status, summary)."""
    try:
        import yt_dlp
        from yt_dlp.version import __version__ as ytdlp_version
    except ImportError:
        return [], [], "failed: yt-dlp is not installed", {}
    dest.mkdir(parents=True, exist_ok=True)

    def hook(d: dict[str, Any]) -> None:
        if job:
            job.check_cancelled()
            if d.get("status") == "downloading":
                total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
                frac = (d.get("downloaded_bytes") or 0) / total if total else 0
                job.update(0.62 + 0.2 * min(frac, 1.0), f"Downloading media… {int(frac * 100)}%")

    opts: dict[str, Any] = {
        "outtmpl": str(dest / "%(extractor)s-%(id)s.%(ext)s"), "writeinfojson": True, "noplaylist": True,
        "quiet": True, "no_warnings": True, "noprogress": True, "restrictfilenames": True,
        "socket_timeout": 30, "retries": 2, "progress_hooks": [hook], "cookiefile": None,
        "logger": _QuietLogger(),
    }
    with contextlib.suppress(tools.ToolMissing):
        opts["ffmpeg_location"] = tools.tool("ffmpeg")
    try:
        with yt_dlp.YoutubeDL(opts) as ydl:
            info = ydl.extract_info(url, download=True) or {}
    except JobCancelled:
        raise
    except Exception as exc:  # noqa: BLE001 - yt-dlp raises many types; report, do not fail the capture
        msg = re.sub(r"\x1b\[[0-9;]*m", "", str(exc)).replace("ERROR: ", "").strip()
        if "Unsupported URL" in msg:
            msg = "no downloadable media found on this page"
        return [], [], f"failed: {msg[:300]}", {}
    files = sorted(p for p in dest.iterdir() if p.is_file() and not p.name.endswith((".part", ".ytdl")))
    infos = [p for p in files if p.name.endswith(".info.json")]
    media = [p for p in files if p not in infos]
    summary = {"yt_dlp": ytdlp_version, "extractor": info.get("extractor"), "id": info.get("id"),
               "title": info.get("title"), "uploader": info.get("uploader"), "upload_date": info.get("upload_date"),
               "webpage_url": info.get("webpage_url")}
    return media, infos, ("downloaded" if media else "failed: yt-dlp finished without a media file"), summary


def capture(ctx: CaseContext, url: str, job: JobContext | None = None, download_media: bool = False,
            account_id: int | None = None, post_id: int | None = None,
            load: Callable[[str, Path, JobContext | None], dict[str, Any]] | None = None,
            highlight_ids: list[int] | None = None) -> dict[str, Any]:
    """``load`` saves the page into a folder; the capture browser passes its own, for the page as it stands there."""
    url = validate_url(url)
    cap = Capture(url=url, account_id=account_id, post_id=post_id)
    with ctx.session() as s:
        s.add(cap)
        s.commit()
        s.refresh(cap)
    cid = cap.id or 0
    work = ctx.staging / f"capture-{uuid.uuid4().hex}"
    work.mkdir(parents=True)
    try:
        try:
            info = (load or _load_page)(url, work, job)
        except BaseException as exc:
            with ctx.session() as s:
                row = s.get(Capture, cid)
                if row:
                    row.finished_at = utcnow_iso()
                    row.notes = f"Capture failed: {exc}"[:500]
                    s.add(row)
                    s.commit()
            ctx.audit.log("capture.fail", "capture", cid, {"url": url, "error": str(exc)[:500]})
            raise

        media: list[Path] = []
        infos: list[Path] = []
        media_status, media_summary = "", cast(dict[str, Any], {})
        if download_media:
            if job:
                job.update(0.6, "Looking for downloadable media (yt-dlp)…", force=True)
            media, infos, media_status, media_summary = _download_media(url, work / "media", job)

        with ctx.session() as s:
            marked = [highlight_dict(h) for h in s.exec(
                select(Highlight).where(col(Highlight.id).in_(highlight_ids or [])).order_by(col(Highlight.id)))]
        host = _slug(urlsplit(info.get("final_url") or url).hostname or "page")
        base = f"capture{cid}_{host}"
        page_files = {"png": work / "page.png", "html": work / "page.html", "mhtml": work / "page.mhtml"}
        hashes = {role: sha256_file(p) for role, p in page_files.items()}
        record = {
            "tool": "Trace URL capture", "capture_id": cid, "requested_url": url, **info,
            "html_note": "page.html is the rendered DOM at the moment of capture (page.content()).",
            "highlights": marked,
            "files": {role: {"name": f"{base}_page.{p.suffix[1:]}", "sha256": hashes[role],
                             "size": p.stat().st_size} for role, p in page_files.items()},
            "media": {"requested": download_media, "status": media_status, **media_summary,
                      "files": [{"name": p.name, "sha256": sha256_file(p), "size": p.stat().st_size}
                                for p in media + infos]},
            "finished_at": utcnow_iso(),
        }
        (work / "capture.json").write_text(json.dumps(record, indent=2, ensure_ascii=False), encoding="utf-8")

        if job:
            job.update(0.85, "Importing capture files as evidence…", force=True)
        page_items = [
            ImportItem(page_files["png"], f"{base}_page.png", url, None, None),
            ImportItem(page_files["html"], f"{base}_page.html", url, None, "webcapture"),
            ImportItem(page_files["mhtml"], f"{base}_page.mhtml", url, None, "webcapture"),
            ImportItem(work / "capture.json", f"{base}_capture.json", url, None, "document"),
        ]
        rep = import_items(ctx, page_items, None, source="url_capture", source_ref=f"capture #{cid}: {url}")
        roles = ["png", "html", "mhtml", "json"]
        ids: dict[str, Any] = {r: rep.ids.get(i) for i, r in enumerate(roles)}
        sha: dict[str, Any] = {**hashes, "json": sha256_file(work / "capture.json")}
        new_ids = [r["id"] for r in rep.imported]
        if media or infos:
            m_items = [ImportItem(p, f"{base}_{p.name}", url, None, "document" if p in infos else None)
                       for p in media + infos]
            mrep = import_items(ctx, m_items, None, source="ytdlp", source_ref=f"capture #{cid}: {url}")
            ids["media"] = [mrep.ids[i] for i, p in enumerate(media + infos) if p in media and i in mrep.ids]
            ids["info_json"] = [mrep.ids[i] for i, p in enumerate(media + infos) if p in infos and i in mrep.ids]
            sha["media"] = [f["sha256"] for f in record["media"]["files"]]
            new_ids += [r["id"] for r in mrep.imported]

        all_ids = [i for i in (ids.get("png"), ids.get("html"), ids.get("mhtml"), ids.get("json"),
                               *ids.get("media", []), *ids.get("info_json", [])) if i]
        with ctx.session() as s:
            row = s.get(Capture, cid)
            assert row is not None
            row.final_url = info.get("final_url", "")
            row.title = info.get("title", "")
            row.captured_at = info.get("captured_at") or row.captured_at
            row.finished_at = record["finished_at"]
            row.http_status = info.get("http_status")
            row.headers_json = json.dumps(info.get("headers", {}), ensure_ascii=False)
            row.redirects_json = json.dumps(info.get("redirects", []), ensure_ascii=False)
            row.evidence_ids_json = json.dumps(ids)
            row.sha256s_json = json.dumps(sha)
            row.browser = info.get("browser", "")
            row.media_status = media_status
            row.highlights_json = json.dumps(marked, ensure_ascii=False)
            for h in s.exec(select(Highlight).where(col(Highlight.id).in_([m["id"] for m in marked]))):
                h.capture_id = cid
                s.add(h)
            s.add(row)
            if account_id or post_id:
                for eid in all_ids:
                    ev = s.get(Evidence, eid)
                    if ev:
                        ev.account_id = ev.account_id or account_id
                        ev.post_id = ev.post_id or post_id
                        s.add(ev)
            s.commit()
            s.refresh(row)
        ctx.audit.log("capture.create", "capture", cid, {
            "url": url, "final_url": row.final_url, "http_status": row.http_status, "title": row.title,
            "captured_at": row.captured_at, "browser": row.browser, "favicon": info.get("favicon"),
            "evidence_ids": ids, "sha256": sha,
            "redirects": info.get("redirects", []), "media_status": media_status,
            "highlights": [m["id"] for m in marked],
            "account_id": account_id, "post_id": post_id})
        if job:
            job.update(1.0, f"Captured {row.final_url or url}", force=True)
        return {"capture": capture_dict(row), "new_evidence_ids": new_ids, "media_status": media_status,
                "counts": {"imported": len(new_ids), "total": len(all_ids)}}
    finally:
        remove_tree(work)


def highlight_dict(h: Highlight) -> dict[str, Any]:
    return h.model_dump()


def capture_dict(c: Capture) -> dict[str, Any]:
    d = c.model_dump(exclude={"headers_json", "redirects_json", "evidence_ids_json", "sha256s_json", "highlights_json"})
    d.update({"headers": json.loads(c.headers_json or "{}"), "redirects": json.loads(c.redirects_json or "[]"),
              "evidence_ids": json.loads(c.evidence_ids_json or "{}"), "sha256": json.loads(c.sha256s_json or "{}"),
              "highlights": json.loads(c.highlights_json or "[]")})
    return d
