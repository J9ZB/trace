"""Facebook "Download your information" export, JSON format.

Layouts handled (all paths matched case-insensitively, anywhere in the tree):
  posts   your_facebook_activity/posts/your_posts*.json            (2023+)
          posts/your_posts*.json                                  (older)
  albums  **/posts/album/*.json                                   {name, photos[], description, ...}
  videos  **/posts/your_videos*.json                              {videos_v2: [...]} (older: videos)
  photos  **/posts/your_uncategorized_photos*.json                {other_photos_v2: [...]}
  profile **/profile_information/profile_information.json         {profile_v2: {...}}
Media entries: {uri, creation_timestamp, title, description,
                media_metadata: {photo_metadata|video_metadata: {exif_data: [{taken_timestamp, upload_ip,
                latitude, longitude, camera_make, camera_model, upload_timestamp, ...}]}}}
"""

from __future__ import annotations

from typing import Any

from app.services.platforms.common import (
    ExportTree,
    ParsedAccount,
    ParsedMedia,
    ParsedPost,
    ParseResult,
    epoch_iso,
    num,
    urls,
)

PLATFORM = "facebook"
POST_TIME = "Facebook export timestamp (Unix time, UTC)"


def parse_media(tree: ExportTree, m: dict[str, Any]) -> ParsedMedia:
    uri = str(m.get("uri") or "")
    meta = m.get("media_metadata") or {}
    exif: dict[str, Any] = {}
    for key in ("photo_metadata", "video_metadata"):
        block = meta.get(key) or {}
        for e in block.get("exif_data") or []:
            if isinstance(e, dict):
                exif.update({k: v for k, v in e.items() if v not in (None, "", 0)})
    make, model = exif.get("camera_make"), exif.get("camera_model")
    lat, lon = num(exif.get("latitude")), num(exif.get("longitude"))
    if lat is not None and lon is not None and (lat == 0 and lon == 0 or not (-90 <= lat <= 90)):
        lat = lon = None
    return ParsedMedia(
        uri=uri,
        path=tree.resolve(uri),
        taken_at_utc=epoch_iso(exif.get("taken_timestamp")),
        uploaded_at_utc=epoch_iso(m.get("creation_timestamp") or exif.get("upload_timestamp")),
        upload_ip=str(exif["upload_ip"]) if exif.get("upload_ip") else None,
        lat=lat, lon=lon,
        camera=" ".join(str(x) for x in (make, model) if x) or None,
        title=str(m.get("title") or ""),
        description=str(m.get("description") or ""),
        raw=m,
    )


def _post_items(doc: Any) -> list[dict[str, Any]]:
    if isinstance(doc, list):
        return [x for x in doc if isinstance(x, dict)]
    if isinstance(doc, dict):  # some versions wrap the list
        for v in doc.values():
            if isinstance(v, list) and v and isinstance(v[0], dict) and "timestamp" in v[0]:
                return v
    return []


def parse_post(tree: ExportTree, item: dict[str, Any], src: str, idx: int) -> ParsedPost:
    texts: list[str] = []
    for d in item.get("data") or []:
        if isinstance(d, dict) and d.get("post"):
            texts.append(str(d["post"]))
    media: list[ParsedMedia] = []
    links: list[str] = []
    place: dict[str, Any] | None = None
    for att in item.get("attachments") or []:
        for d in (att or {}).get("data") or []:
            if not isinstance(d, dict):
                continue
            if isinstance(d.get("media"), dict):
                media.append(parse_media(tree, d["media"]))
            ext = d.get("external_context")
            if isinstance(ext, dict) and ext.get("url"):
                links.append(str(ext["url"]))
            pl = d.get("place")
            if isinstance(pl, dict):
                coord = pl.get("coordinate") or {}
                place = {"name": pl.get("name") or "", "address": pl.get("address") or "",
                         "url": pl.get("url") or "", "lat": num(coord.get("latitude")),
                         "lon": num(coord.get("longitude"))}
            if d.get("text") and not texts:
                texts.append(str(d["text"]))
    text = "\n".join(texts)
    if not text and len(media) == 1 and media[0].description:
        text = media[0].description  # photo-only posts carry the caption on the media
    tags = [str(t.get("name") if isinstance(t, dict) else t) for t in item.get("tags") or []]
    return ParsedPost(
        platform=PLATFORM, kind="post", posted_at_utc=epoch_iso(item.get("timestamp")), posted_time_source=POST_TIME,
        text=text, title=str(item.get("title") or ""), media=media,
        links=list(dict.fromkeys(links + urls(text))), place=place, tags=tags,
        source_file=src, source_index=idx, raw=item,
    )


def parse_profile(tree: ExportTree, res: ParseResult) -> None:
    for p in tree.glob("**/profile_information.json"):
        doc = tree.load_json(p, res.warnings)
        prof = (doc or {}).get("profile_v2") or (doc or {}).get("profile") if isinstance(doc, dict) else None
        if not isinstance(prof, dict):
            continue
        res.source_files.append(p)
        name = prof.get("name") or {}
        full = name.get("full_name") if isinstance(name, dict) else str(name)
        username = str(prof.get("username") or "")
        url = str(prof.get("profile_uri") or "")
        handle = username or (url.rstrip("/").rsplit("/", 1)[-1] if url else "") or str(full or "")
        if handle:
            res.account = ParsedAccount(handle=handle, display_name=str(full or ""), profile_url=url, raw=prof)
        return


def parse(tree: ExportTree) -> ParseResult:
    res = ParseResult(platform=PLATFORM)
    parse_profile(tree, res)

    post_files = tree.glob("**/posts/your_posts*.json")
    res.layout = ("your_facebook_activity/posts (2023+)" if any("your_facebook_activity/" in tree.rel(p).lower()
                                                               for p in post_files) else "posts/ (older)")
    seen_uris: set[str] = set()
    for p in post_files:
        doc = tree.load_json(p, res.warnings)
        items = _post_items(doc)
        if doc is not None and not items:
            res.warnings.append(f"{tree.rel(p)}: no posts found in this file (unrecognised layout?)")
            continue
        res.source_files.append(p)
        for i, item in enumerate(items):
            post = parse_post(tree, item, tree.rel(p), i)
            res.posts.append(post)
            seen_uris.update(m.uri for m in post.media)

    # albums: one post per album, grouping its photos (photos may also belong to posts above)
    for p in tree.glob("**/posts/album/*.json"):
        doc = tree.load_json(p, res.warnings)
        if not isinstance(doc, dict) or not isinstance(doc.get("photos"), list):
            continue
        res.source_files.append(p)
        photos = [parse_media(tree, m) for m in doc["photos"] if isinstance(m, dict)]
        times = sorted(t for t in (m.uploaded_at_utc for m in photos) if t)
        res.posts.append(ParsedPost(
            platform=PLATFORM, kind="album",
            posted_at_utc=epoch_iso(doc.get("last_modified_timestamp")) or (times[0] if times else None),
            posted_time_source="Facebook album last_modified_timestamp (UTC)" if doc.get("last_modified_timestamp")
            else "Earliest photo creation_timestamp in the album (UTC)",
            title=str(doc.get("name") or ""), text=str(doc.get("description") or ""), media=photos,
            source_file=tree.rel(p), raw={k: v for k, v in doc.items() if k != "photos"}))

    # videos and uncategorised photos: one entry each, unless already part of a post
    for pattern, keys, kind in (("**/posts/your_videos*.json", ("videos_v2", "videos"), "video"),
                                ("**/posts/your_uncategorized_photos*.json", ("other_photos_v2", "other_photos"),
                                 "photo")):
        for p in tree.glob(pattern):
            doc = tree.load_json(p, res.warnings)
            entries = next((doc[k] for k in keys if isinstance(doc, dict) and isinstance(doc.get(k), list)), None)
            if entries is None:
                if doc is not None:
                    res.warnings.append(f"{tree.rel(p)}: expected one of {', '.join(keys)}")
                continue
            res.source_files.append(p)
            for i, m in enumerate(entries):
                if not isinstance(m, dict) or str(m.get("uri") or "") in seen_uris:
                    continue
                pm = parse_media(tree, m)
                seen_uris.add(pm.uri)
                res.posts.append(ParsedPost(
                    platform=PLATFORM, kind=kind, posted_at_utc=pm.uploaded_at_utc,
                    posted_time_source="Facebook media creation_timestamp (UTC)", text=pm.description,
                    title=pm.title, media=[pm], links=urls(pm.description), source_file=tree.rel(p),
                    source_index=i, raw=m))

    if not res.posts and not res.account:
        res.warnings.append("No Facebook posts, albums, videos or profile found.")
    return res


def looks_like(tree: ExportTree) -> bool:
    return bool(tree.glob("**/posts/your_posts*.json") or tree.glob("**/profile_information.json"))

