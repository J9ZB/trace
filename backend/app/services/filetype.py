"""Detect file kind from magic bytes (never from the extension).

Returns (kind, mime, ext). kind is one of app.models.EVIDENCE_KINDS.
"""

from __future__ import annotations

from pathlib import Path

HEAD = 4096


def _ftyp(head: bytes) -> tuple[str, str, str] | None:
    if len(head) < 12 or head[4:8] != b"ftyp":
        return None
    brand = head[8:12]
    # collect compatible brands too
    brands = {brand}
    size = int.from_bytes(head[0:4], "big")
    for i in range(16, min(size, len(head)) - 3, 4):
        brands.add(head[i:i + 4])
    if brands & {b"heic", b"heix", b"heim", b"heis", b"hevc", b"hevx"}:
        return ("image", "image/heic", ".heic")
    if brands & {b"avif", b"avis"}:
        return ("image", "image/avif", ".avif")
    if brand in (b"mif1", b"msf1"):
        return ("image", "image/heif", ".heif")
    if brand in (b"M4A ", b"M4B ", b"F4A "):
        return ("audio", "audio/mp4", ".m4a")
    if brand == b"qt  ":
        return ("video", "video/quicktime", ".mov")
    if brand in (b"3gp4", b"3gp5", b"3gp6", b"3g2a", b"3gs7"):
        return ("video", "video/3gpp", ".3gp")
    return ("video", "video/mp4", ".mp4")


def sniff_bytes(head: bytes) -> tuple[str, str, str]:
    h = head
    if h.startswith(b"\xff\xd8\xff"):
        return ("image", "image/jpeg", ".jpg")
    if h.startswith(b"\x89PNG\r\n\x1a\n"):
        return ("image", "image/png", ".png")
    if h[:6] in (b"GIF87a", b"GIF89a"):
        return ("image", "image/gif", ".gif")
    if h[:4] == b"RIFF" and h[8:12] == b"WEBP":
        return ("image", "image/webp", ".webp")
    if h[:4] == b"RIFF" and h[8:12] == b"WAVE":
        return ("audio", "audio/wav", ".wav")
    if h[:4] == b"RIFF" and h[8:12] == b"AVI ":
        return ("video", "video/x-msvideo", ".avi")
    if h.startswith(b"BM") and len(h) > 14 and int.from_bytes(h[2:6], "little") > 0:
        return ("image", "image/bmp", ".bmp")
    if h[:4] in (b"II*\x00", b"MM\x00*"):
        return ("image", "image/tiff", ".tif")
    if h[:4] == b"8BPS":
        return ("image", "image/vnd.adobe.photoshop", ".psd")
    ft = _ftyp(h)
    if ft:
        return ft
    if h.startswith(b"\x1a\x45\xdf\xa3"):
        if b"webm" in h[:64]:
            return ("video", "video/webm", ".webm")
        return ("video", "video/x-matroska", ".mkv")
    if h.startswith(b"FLV"):
        return ("video", "video/x-flv", ".flv")
    if h[:4] == b"\x00\x00\x01\xba" or h[:4] == b"\x00\x00\x01\xb3":
        return ("video", "video/mpeg", ".mpg")
    if len(h) > 188 and h[0] == 0x47 and h[188] == 0x47:
        return ("video", "video/mp2t", ".ts")
    if h.startswith(b"ID3") or (len(h) > 1 and h[0] == 0xFF and (h[1] & 0xE0) == 0xE0 and (h[1] & 0x06) != 0):
        return ("audio", "audio/mpeg", ".mp3")
    if h.startswith(b"fLaC"):
        return ("audio", "audio/flac", ".flac")
    if h.startswith(b"OggS"):
        if b"OpusHead" in h[:64]:
            return ("audio", "audio/ogg", ".opus")
        if b"\x01vorbis" in h[:64]:
            return ("audio", "audio/ogg", ".ogg")
        return ("video", "video/ogg", ".ogv")
    if h[:4] == b"FORM" and h[8:12] in (b"AIFF", b"AIFC"):
        return ("audio", "audio/aiff", ".aiff")
    if h.startswith(b"#!AMR"):
        return ("audio", "audio/amr", ".amr")
    if len(h) > 1 and h[0] == 0xFF and (h[1] & 0xF6) == 0xF0:
        return ("audio", "audio/aac", ".aac")
    if h.startswith(b"%PDF-"):
        return ("document", "application/pdf", ".pdf")
    if h.startswith(b"glTF"):
        return ("model3d", "model/gltf-binary", ".glb")
    if h.startswith(b"ply\n") or h.startswith(b"ply\r\n"):
        return ("model3d", "application/ply", ".ply")
    if h.startswith(b"PK\x03\x04"):
        if b"word/" in h:
            return ("document", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".docx")
        if b"xl/" in h:
            return ("document", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ".xlsx")
        if b"ppt/" in h:
            return ("document", "application/vnd.openxmlformats-officedocument.presentationml.presentation",
                    ".pptx")
        return ("other", "application/zip", ".zip")
    if h.startswith(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"):
        return ("document", "application/x-ole-storage", ".doc")
    if h.startswith(b"{\\rtf"):
        return ("document", "application/rtf", ".rtf")
    return _sniff_text(h)


def _sniff_text(h: bytes) -> tuple[str, str, str]:
    if not h:
        return ("other", "application/octet-stream", "")
    if b"\x00" in h[:1024]:
        return ("other", "application/octet-stream", "")
    try:
        text = h.decode("utf-8")
    except UnicodeDecodeError:
        # may be a truncated multibyte char at the end of the head buffer
        try:
            text = h[:-4].decode("utf-8")
        except UnicodeDecodeError:
            return ("other", "application/octet-stream", "")
    t = text.lstrip("﻿ \t\r\n").lower()
    if t.startswith("<!doctype html") or t.startswith("<html"):
        return ("document", "text/html", ".html")
    if t.startswith("<?xml") or t.startswith("<svg"):
        if "<svg" in t:
            return ("image", "image/svg+xml", ".svg")
        if "<kml" in t:
            return ("document", "application/vnd.google-earth.kml+xml", ".kml")
        return ("document", "application/xml", ".xml")
    if t.startswith("{") or t.startswith("["):
        return ("document", "application/json", ".json")
    lines = [ln.strip() for ln in text.splitlines() if ln.strip() and not ln.strip().startswith("#")]
    if lines and sum(1 for ln in lines[:50] if ln.startswith(("v ", "vn ", "vt ", "f ", "o ", "g ", "mtllib",
                                                               "usemtl", "s "))) >= max(3, len(lines[:50]) * 0.8):
        return ("model3d", "model/obj", ".obj")
    return ("document", "text/plain", ".txt")


def sniff_file(path: Path) -> tuple[str, str, str]:
    with open(path, "rb") as f:
        head = f.read(HEAD)
    kind, mime, ext = sniff_bytes(head)
    # Text-type ambiguity: keep a more specific original extension for plain text formats.
    if mime == "text/plain":
        suf = path.suffix.lower()
        if suf in (".csv", ".srt", ".vtt", ".md", ".log", ".tsv"):
            ext = suf
            mime = {".csv": "text/csv", ".tsv": "text/tab-separated-values", ".srt": "application/x-subrip",
                    ".vtt": "text/vtt", ".md": "text/markdown"}.get(suf, "text/plain")
    return kind, mime, ext
