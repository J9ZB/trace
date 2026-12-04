"""Instagram "Download your information" export, JSON format.

Layouts handled:
  posts    **/content/posts_*.json     [{media: [...], title?, creation_timestamp?}]  (older: **/media/posts_*.json)
  reels    **/content/reels*.json      {ig_reels_media: [{media: [...]}]}
  stories  **/content/stories*.json    {ig_stories: [media, ...]}
  profile  **/personal_information.json {profile_user: [{string_map_data: {Username: {value}, Name: {value}}}]}
Media entries share Meta's format: {uri, creation_timestamp, title, media_metadata: {photo_metadata|video_metadata:
{exif_data: [{latitude, longitude, ...}]}}, cross_post_source}. A single-media post keeps its caption in
media[0].title; a carousel puts it in the post's own title.
"""

from __future__ import annotations

from typing import Any

from app.services.platforms.common import (
    ExportTree,
    ParsedAccount,
    ParsedPost,
    ParseResult,
    epoch_iso,
    urls,
)
from app.services.platforms.facebook import parse_media

PLATFORM = "instagram"


def _entry_to_post(tree: ExportTree, entry: dict[str, Any], kind: str, src: str, idx: int) -> ParsedPost:
    listed = entry.get("media")
    raw_media: list[Any] = listed if isinstance(listed, list) else [entry]
    media = [parse_media(tree, m) for m in raw_media if isinstance(m, dict) and m.get("uri")]
    caption = str(entry.get("title") or "")
    if not caption and len(media) == 1:
        caption = media[0].title
    ts = epoch_iso(entry.get("creation_timestamp"))
    source = "Instagram post creation_timestamp (UTC)"
    if not ts and media:
        ts = min((m.uploaded_at_utc for m in media if m.uploaded_at_utc), default=None)
        source = "Instagram media creation_timestamp (UTC)"
    return ParsedPost(platform=PLATFORM, kind=kind, posted_at_utc=ts, posted_time_source=source, text=caption,
                      media=media, links=urls(caption), source_file=src, source_index=idx,
                      raw={k: v for k, v in entry.items() if k != "media"} | {"media_count": len(media)})


def parse(tree: ExportTree) -> ParseResult:
    res = ParseResult(platform=PLATFORM)
    for p in tree.glob("**/personal_information.json"):
        doc = tree.load_json(p, res.warnings)
        users = doc.get("profile_user") if isinstance(doc, dict) else None
        if not isinstance(users, list) or not users:
            continue
        res.source_files.append(p)
        smd = (users[0] or {}).get("string_map_data") or {}

        def val(*keys: str, _smd: dict[str, Any] = smd) -> str:
            for k in keys:
                v = (_smd.get(k) or {}).get("value")
                if v:
                    return str(v)
            return ""

        handle = val("Username", "Nom d'utilisateur")
        if handle:
            res.account = ParsedAccount(handle=handle, display_name=val("Name", "Nom"),
                                        profile_url=f"https://www.instagram.com/{handle}/", raw=smd)
        break

    post_files = tree.glob("**/content/posts_*.json") or tree.glob("**/media/posts_*.json")
    res.layout = "your_instagram_activity/content" if any("your_instagram_activity/" in tree.rel(p).lower()
                                                          for p in post_files) else "content/ (older)"
    for p in post_files:
        doc = tree.load_json(p, res.warnings)
        if not isinstance(doc, list):
            if doc is not None:
                res.warnings.append(f"{tree.rel(p)}: expected a list of posts")
            continue
        res.source_files.append(p)
        for i, entry in enumerate(doc):
            if isinstance(entry, dict):
                res.posts.append(_entry_to_post(tree, entry, "post", tree.rel(p), i))

    for pattern, key, kind in (("**/content/reels*.json", "ig_reels_media", "reel"),
                               ("**/content/stories*.json", "ig_stories", "story")):
        for p in tree.glob(pattern):
            doc = tree.load_json(p, res.warnings)
            entries = doc.get(key) if isinstance(doc, dict) else None
            if not isinstance(entries, list):
                if doc is not None:
                    res.warnings.append(f"{tree.rel(p)}: expected {key}")
                continue
            res.source_files.append(p)
            for i, entry in enumerate(entries):
                if isinstance(entry, dict):
                    res.posts.append(_entry_to_post(tree, entry, kind, tree.rel(p), i))

    if not res.posts and not res.account:
        res.warnings.append("No Instagram posts, reels, stories or profile found.")
    return res


def looks_like(tree: ExportTree) -> bool:
    return bool(tree.glob("**/content/posts_*.json") or tree.glob("**/content/reels*.json")
                or tree.glob("**/personal_information.json"))
