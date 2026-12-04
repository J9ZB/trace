"""TikTok "Download your data" export, JSON format (one file: user_data_tiktok.json or user_data.json).

Layouts handled:
  {"Video": {"Videos": {"VideoList": [...]}}}      (older)
  {"Post":  {"Posts":  {"VideoList": [...]}}}      (newer)
  any other object holding a "VideoList" list is found by a recursive search.
VideoList items: {"Date": "YYYY-MM-DD HH:MM:SS", "Link": <CDN url>, "Likes", "Sound", "Location",
                  "Title"|"Desc"|"Description", "CoverImage", ...}
Profile: {"Profile": {"Profile Information"|"Profile Info": {"ProfileMap": {"userName", "displayName"?,
          "bioDescription", ...}}}}

The export contains no video files, only links that expire; posts are created without media.
TikTok does not state the timezone of "Date"; it is treated as UTC and the post says so.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from app.services.platforms.common import ExportTree, ParsedAccount, ParsedPost, ParseResult, urls

PLATFORM = "tiktok"
TIME_SOURCE = "TikTok export Date (no timezone in the export — UTC assumed)"
CAPTION_KEYS = ("Title", "Desc", "Description", "Caption", "title", "desc")


def _parse_date(v: Any) -> str | None:
    s = str(v or "").strip()
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S", "%Y-%m-%d %H:%M"):
        try:
            return datetime.strptime(s, fmt).replace(tzinfo=UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
        except ValueError:
            continue
    return None


# Sections that list other people's videos (likes, favourites, watch history) are not the subject's posts.
NOT_OWN = ("favorite", "favourite", "like", "browsing", "watch", "share history")


def _find_video_lists(v: Any, path: str = "") -> list[tuple[str, list[Any]]]:
    """Every "VideoList" in the document, except under sections about other people's videos."""
    out: list[tuple[str, list[Any]]] = []
    if isinstance(v, dict):
        for k, x in v.items():
            p = f"{path}/{k}" if path else k
            if any(w in k.lower() for w in NOT_OWN):
                continue
            if k == "VideoList" and isinstance(x, list):
                out.append((p, x))
            else:
                out.extend(_find_video_lists(x, p))
    return out


def _profile(doc: dict[str, Any]) -> ParsedAccount | None:
    prof = doc.get("Profile") or doc.get("Your Activity", {}).get("Profile") or {}
    for key in ("Profile Information", "Profile Info", "ProfileInfo"):
        pm = (prof.get(key) or {}).get("ProfileMap") if isinstance(prof, dict) else None
        if isinstance(pm, dict):
            handle = str(pm.get("userName") or pm.get("username") or "")
            if handle:
                return ParsedAccount(handle=handle, display_name=str(pm.get("displayName") or pm.get("nickName") or ""),
                                     profile_url=f"https://www.tiktok.com/@{handle}", raw=pm)
    return None


def parse(tree: ExportTree) -> ParseResult:
    res = ParseResult(platform=PLATFORM)
    files = tree.glob("**/user_data_tiktok.json") or tree.glob("**/user_data.json")
    for p in files:
        doc = tree.load_json(p, res.warnings)
        if not isinstance(doc, dict):
            continue
        res.source_files.append(p)
        res.account = res.account or _profile(doc)
        lists = _find_video_lists(doc)
        if not lists:
            res.warnings.append(f"{tree.rel(p)}: no VideoList found (no posted videos, or unrecognised layout)")
        for path, items in lists:
            res.layout = path
            for i, it in enumerate(items):
                if not isinstance(it, dict):
                    continue
                caption = next((str(it[k]) for k in CAPTION_KEYS if it.get(k)), "")
                link = str(it.get("Link") or it.get("VideoLink") or "")
                ts = _parse_date(it.get("Date") or it.get("date"))
                if it.get("Date") and not ts:
                    res.warnings.append(f"{tree.rel(p)} {path}[{i}]: unreadable Date {it.get('Date')!r}")
                res.posts.append(ParsedPost(
                    platform=PLATFORM, kind="video", posted_at_utc=ts, posted_time_source=TIME_SOURCE,
                    text=caption, links=list(dict.fromkeys(([link] if link else []) + urls(caption))),
                    place={"name": str(it["Location"])} if it.get("Location") else None,
                    source_file=tree.rel(p), source_index=i, raw=it))
    if not files:
        res.warnings.append("No user_data_tiktok.json / user_data.json found. Request the export in JSON format.")
    return res


def looks_like(tree: ExportTree) -> bool:
    return bool(tree.glob("**/user_data_tiktok.json") or tree.glob("**/user_data.json"))
