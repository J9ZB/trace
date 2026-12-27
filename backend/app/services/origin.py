"""What a file says about itself: marks that cameras, AI image makers, editors and apps leave behind (SPEC §21).

A mark that is found is a fact about the file. Anyone can also write or remove one, and a file without marks proves
nothing.
"""

from __future__ import annotations

import base64
import binascii
import contextlib
import json
import mmap
import re
import struct
import tempfile
import zlib
from collections.abc import Iterator
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from app.core.case import CaseContext
from app.models import Evidence
from app.services.importer import ImportItem, import_items, remove_tree

SOURCE = "file_tail"
MOST_TEXT = 4 << 20  # what one packed text may grow to
MOST_CREDENTIALS = 32 << 20
MOST_TAIL = 4 << 30
C2PA_BOX = bytes.fromhex("d8fec3d61b0e483c92975828877ec481")
NOTE = ("These marks are written in the file or its name. Anyone can add or remove them, and most apps remove them. "
        "A file without marks can still be edited or made by AI.")


class OriginError(ValueError):
    """Something the user can read and act on."""


@dataclass
class Inside:
    """What reading the file from start to end gave."""

    end: int | None = None  # where the picture or video ends; None: this kind of file is not followed
    cut_off: bool = False
    texts: dict[str, str] = field(default_factory=dict)
    credentials: bytes = b""


# --- reading the containers ------------------------------------------------------------------------------------------


def _jpeg(m: Any, size: int) -> Inside:
    out, at = Inside(cut_off=True), 2
    parts: dict[int, list[tuple[int, bytes]]] = {}
    while at + 4 <= size:
        if m[at] != 0xFF:
            return Inside(credentials=_joined(parts))  # damaged: say nothing about its end
        code = m[at + 1]
        if code == 0xFF:
            at += 1
            continue
        if code == 0xD9:
            break
        if code == 0x01 or 0xD0 <= code <= 0xD8:
            at += 2
            continue
        n = int.from_bytes(m[at + 2:at + 4], "big")
        if n < 2:
            return Inside(credentials=_joined(parts))
        body = m[at + 4:at + 2 + n] if code in (0xEB, 0xFE) else b""
        if code == 0xEB and body[:2] == b"JP" and len(body) > 16:
            parts.setdefault(int.from_bytes(body[2:4], "big"), []).append((int.from_bytes(body[4:8], "big"), body[8:]))
        elif code == 0xFE:
            out.texts.setdefault("Comment", body.decode("utf-8", "replace"))
        at += 2 + n
        if code == 0xDA:  # the picture itself, up to the next real marker
            while True:
                at = m.find(b"\xff", at)
                if at < 0 or at + 1 >= size:
                    at = size
                    break
                if m[at + 1] == 0 or 0xD0 <= m[at + 1] <= 0xD7:
                    at += 2
                elif m[at + 1] == 0xFF:
                    at += 1
                else:
                    break
    out.credentials = _joined(parts)
    if at + 2 <= size and m[at:at + 2] == b"\xff\xd9":
        out.cut_off = False
        out.end = at + 2
    return out


def _joined(parts: dict[int, list[tuple[int, bytes]]]) -> bytes:
    """Content Credentials in a JPEG are cut in pieces. Each piece repeats the first 8 bytes."""
    out = b""
    for pieces in parts.values():
        pieces.sort(key=lambda p: p[0])
        out += pieces[0][1] + b"".join(p[8:] for _, p in pieces[1:])
    return out[:MOST_CREDENTIALS]


def _unpacked(data: bytes, most: int) -> str:
    try:
        return zlib.decompressobj().decompress(data, max(1, most)).decode("utf-8", "replace")
    except zlib.error:
        return ""


def _png(m: Any, size: int) -> Inside:
    out, at, room = Inside(cut_off=True), 8, MOST_TEXT  # room for all texts together
    while at + 12 <= size:
        n = int.from_bytes(m[at:at + 4], "big")
        name = m[at + 4:at + 8]
        if at + 12 + n > size:
            break
        if name in (b"tEXt", b"zTXt", b"iTXt") and n <= room:
            key, _, rest = m[at + 8:at + 8 + n].partition(b"\0")
            if name == b"tEXt":
                text = rest.decode("utf-8", "replace")
            elif name == b"zTXt":
                text = _unpacked(rest[1:], room)
            else:
                packed, rest = rest[:1] == b"\1", rest[2:].split(b"\0", 2)[-1]
                text = _unpacked(rest, room) if packed else rest.decode("utf-8", "replace")
            room -= max(n, len(text))
            out.texts.setdefault(key.decode("latin-1"), text)
        elif name == b"caBX":
            out.credentials += m[at + 8:at + 8 + min(n, MOST_CREDENTIALS)]
        at += 12 + n
        if name == b"IEND":
            out.end, out.cut_off = at, False
            break
    return out


def _gif(m: Any, size: int) -> Inside:
    if size < 13:
        return Inside(cut_off=True)
    at = 13 + (3 << ((m[10] & 7) + 1) if m[10] & 0x80 else 0)
    while at < size:
        kind = m[at]
        if kind == 0x3B:
            return Inside(end=at + 1)
        if kind == 0x21:
            at += 2
        elif kind == 0x2C and at + 10 <= size:
            at += 11 + (3 << ((m[at + 9] & 7) + 1) if m[at + 9] & 0x80 else 0)
        else:
            return Inside()
        while at < size and m[at]:
            at += 1 + m[at]
        at += 1
    return Inside(cut_off=True)


def _webp(m: Any, size: int) -> Inside:
    end = 8 + int.from_bytes(m[4:8], "little")
    end += end & 1
    out, at = Inside(end=min(end, size), cut_off=end > size + 1), 12
    while at + 8 <= min(end, size):
        n = int.from_bytes(m[at + 4:at + 8], "little")
        if m[at:at + 4] == b"C2PA":
            out.credentials += m[at + 8:at + 8 + min(n, MOST_CREDENTIALS)]
        at += 8 + n + (n & 1)
    return out


BOXES = (b"ftyp", b"moov", b"mdat", b"free", b"skip", b"wide", b"uuid", b"meta", b"moof", b"mfra", b"sidx", b"styp")


def _boxes(m: Any, size: int) -> Inside:
    """MP4, MOV, HEIC and AVIF."""
    out, at, seen = Inside(), 0, False
    while at + 8 <= size:
        n = int.from_bytes(m[at:at + 4], "big")
        name = m[at + 4:at + 8]
        if not re.fullmatch(rb"[A-Za-z0-9 _\-\xa9]{4}", name):
            break
        head = 8
        if n == 1 and at + 16 <= size:
            n, head = int.from_bytes(m[at + 8:at + 16], "big"), 16
        elif n == 0:
            n = size - at
        if n < head:
            break
        if at + n > size:
            if name not in BOXES:  # not a part of the video at all, but something that follows it
                break
            out.cut_off = True
            at = size
            break
        if name == b"uuid" and m[at + head:at + head + 16] == C2PA_BOX:
            out.credentials += m[at + head + 16:at + min(n, MOST_CREDENTIALS)]
        seen = seen or name in (b"moov", b"meta")
        at += n
    if seen:
        out.end = at
    return out


def _read(m: Any, size: int) -> Inside:
    if m[:3] == b"\xff\xd8\xff":
        return _jpeg(m, size)
    if m[:8] == b"\x89PNG\r\n\x1a\n":
        return _png(m, size)
    if m[:4] == b"GIF8":
        return _gif(m, size)
    if m[:4] == b"RIFF" and m[8:12] == b"WEBP":
        return _webp(m, size)
    if m[4:8] == b"ftyp":
        return _boxes(m, size)
    return Inside()


# --- data after the end ----------------------------------------------------------------------------------------------


def _tail(m: Any, end: int, size: int) -> dict[str, Any] | None:
    n = size - end
    if n <= 0:
        return None
    head = m[end:end + 4096]
    if not m[end:min(size, end + (1 << 20))].strip(b"\0\xff \r\n\t"):
        return None  # only filling
    start = head.lstrip(b"\0")
    samsung = m[max(end, size - 4):size] == b"SEFT"
    video = m.find(b"ftyp", end, min(size, end + (64 << 20)))
    if start[:4] == b"PK\x03\x04":
        what, normal, ext = "A ZIP archive (also used by Office files and Android apps)", False, ".zip"
    elif start[:6] == b"Rar!\x1a\x07":
        what, normal, ext = "A RAR archive", False, ".rar"
    elif start[:6] == b"7z\xbc\xaf\x27\x1c":
        what, normal, ext = "A 7-Zip archive", False, ".7z"
    elif start[:5] == b"%PDF-":
        what, normal, ext = "A PDF document", False, ".pdf"
    elif video >= 4 and (samsung or video - end < 4096):
        what, normal, ext = "A short video. Phones store one behind the photo when Motion Photo is on", True, ".mp4"
    elif samsung:
        what, normal, ext = "Notes that Samsung phones add to their photos", True, ".bin"
    elif start[:3] == b"\xff\xd8\xff":
        what, normal, ext = "Another picture. Phones store a brightness map or a second lens there", True, ".jpg"
    elif start[:8] == b"\x89PNG\r\n\x1a\n":
        what, normal, ext = "Another picture (PNG)", False, ".png"
    else:
        text = head.decode("utf-8", "ignore")
        readable = sum(c.isprintable() or c in "\r\n\t" for c in text)
        if len(text) > 0.9 * len(head) and readable > 0.95 * len(text):
            return {"what": "Text", "normal": False, "size": n, "at": end, "from": end, "ext": ".txt",
                    "words": text.strip()[:400]}
        what, normal, ext = "Data that Trace does not recognise", False, ".bin"
    begin = video - 4 if ext == ".mp4" else end + (len(head) - len(start) if ext != ".bin" else 0)
    return {"what": what, "normal": normal, "size": n, "at": end, "from": begin, "ext": ext, "words": ""}


# --- Content Credentials ---------------------------------------------------------------------------------------------


def _cbor(b: bytes, at: int, deep: int = 0) -> tuple[Any, int]:
    """The small part of CBOR that Content Credentials use."""
    if deep > 24:
        raise ValueError("too deep")
    first = b[at]
    major, n, at = first >> 5, first & 31, at + 1
    endless = n == 31
    if 24 <= n <= 27:
        w = 1 << (n - 24)
        if major == 7 and n > 24:
            raw = b[at:at + w]
            return struct.unpack({2: ">e", 4: ">f", 8: ">d"}[w], raw)[0], at + w
        n, at = int.from_bytes(b[at:at + w], "big"), at + w
    elif n > 27 and not endless:
        raise ValueError("not CBOR")
    if major == 0:
        return n, at
    if major == 1:
        return -1 - n, at
    if major in (2, 3):
        if endless:
            joined = b""
            while b[at] != 0xFF:
                piece, at = _cbor(b, at, deep + 1)
                joined += piece if isinstance(piece, bytes) else str(piece).encode()
            at += 1
        else:
            if at + n > len(b):
                raise ValueError("cut off")
            joined, at = b[at:at + n], at + n
        return (joined if major == 2 else joined.decode("utf-8", "replace")), at
    if major == 4:
        items: list[Any] = []
        while (b[at] != 0xFF) if endless else (len(items) < n):
            item, at = _cbor(b, at, deep + 1)
            items.append(item)
        return items, at + endless
    if major == 5:
        pairs: dict[Any, Any] = {}
        count = 0
        while (b[at] != 0xFF) if endless else (count < n):
            k, at = _cbor(b, at, deep + 1)
            v, at = _cbor(b, at, deep + 1)
            pairs[k if isinstance(k, str | int) else str(k)] = v
            count += 1
        return pairs, at + endless
    if major == 6:
        return _cbor(b, at, deep + 1)
    return {20: False, 21: True}.get(n), at


def _labelled(b: bytes, a: int, z: int) -> Iterator[tuple[bytes, int, int]]:
    """The boxes from a to z: name, where the content starts and where it ends."""
    while a + 8 <= z:
        n, name, head = int.from_bytes(b[a:a + 4], "big"), b[a + 4:a + 8], 8
        if n == 1:
            n, head = int.from_bytes(b[a + 8:a + 16], "big"), 16
        elif n == 0:
            n = z - a
        if n < head:
            return
        yield name, a + head, min(a + n, z)
        a += n


def _title(b: bytes, inner: int, end: int) -> str:
    return b[inner + 17:end].split(b"\0")[0].decode("utf-8", "replace") \
        if end - inner > 17 and b[inner + 16] & 2 else ""


def _jumbf(b: bytes, a: int, z: int, label: str = "", deep: int = 0) -> Iterator[tuple[str, Any]]:
    """Every (name, content) in the boxes of Content Credentials."""
    if deep >= 12:
        return
    for name, inner, end in _labelled(b, a, z):
        if name == b"jumb":
            yield from _jumbf(b, inner, end, label, deep + 1)
        elif name == b"jumd":
            label = _title(b, inner, end) or label
        elif name == b"cbor":
            with contextlib.suppress(ValueError, IndexError, KeyError, struct.error):
                yield label, _cbor(b[inner:end], 0)[0]
        elif name == b"json":
            with contextlib.suppress(ValueError, RecursionError):
                yield label, json.loads(b[inner:end])


def _manifests(b: bytes, at: int) -> dict[str, list[tuple[str, Any]]]:
    """The entries of the credentials. The last one is about the file itself, the others are about what went into it."""
    out: dict[str, list[tuple[str, Any]]] = {}
    for name, inner, end in _labelled(b, at, len(b)):
        if name != b"jumb":
            continue
        parts = list(_labelled(b, inner, end))
        if parts and parts[0][0] == b"jumd" and _title(b, *parts[0][1:]) == "c2pa":
            for sub, s, e in parts:
                if sub == b"jumb":
                    first = next(_labelled(b, s, e), None)
                    title = _title(b, *first[1:]) if first and first[0] == b"jumd" else ""
                    out[title or f"no name {len(out)}"] = list(_jumbf(b, s, e))
        else:
            out[f"no name {len(out)}"] = list(_jumbf(b, inner, end))
    return out


def _history(manifests: dict[str, list[tuple[str, Any]]]) -> list[str]:
    """The entry of the file and those of its earlier versions, oldest first. What was only placed in it is left out."""
    line = list(manifests)[-1:]
    for name in line:  # grows while it is read
        for label, v in manifests[name]:
            parent = isinstance(v, dict) and v.get("relationship") == "parentOf"
            if not parent or not label.startswith("c2pa.ingredient"):
                continue
            to = v.get("activeManifest") or v.get("c2pa_manifest")
            m = re.search(r"/c2pa/([^/]+)", str(to.get("url"))) if isinstance(to, dict) else None
            if m and m[1] in manifests and m[1] not in line:
                line.append(m[1])
    return line[::-1]


def _agent(v: Any) -> str:
    if isinstance(v, dict):
        return " ".join(str(v[k]) for k in ("name", "version") if v.get(k))
    return str(v or "")


STEPS = {"created": "made", "opened": "opened", "placed": "placed in", "edited": "edited", "converted": "converted",
         "published": "published", "cropped": "cropped", "resized": "resized", "color_adjustments": "colours changed",
         "filtered": "filter used", "transcoded": "converted", "repackaged": "repacked", "drawing": "drawn on",
         "removed": "something removed", "watermarked": "watermark added", "orientation": "turned"}


def _steps(v: Any) -> list[dict[str, Any]]:
    steps = v.get("actions") if isinstance(v, dict) else None
    return [s for s in steps if isinstance(s, dict)] if isinstance(steps, list) else []


def credentials(data: bytes) -> dict[str, Any] | None:
    """Who made the file and what was done, as written in its Content Credentials (C2PA)."""
    at = data.find(b"jumb")  # in MP4 a few bytes about the box come first
    if at < 4:
        return None
    by: list[str] = []
    steps: list[str] = []
    kinds: list[str] = []
    manifests = _manifests(data, at - 4)
    own = _history(manifests)
    placed = [str(step["digitalSourceType"]) for name, rows in manifests.items() if name not in own
              for label, v in rows if label.startswith("c2pa.actions") for step in _steps(v)
              if step.get("digitalSourceType")]
    for label, v in (row for name in own for row in manifests[name]):
        if not isinstance(v, dict):
            continue
        if label.startswith("c2pa.claim"):
            info = v.get("claim_generator_info")
            for name in [_agent(x) for x in (info if isinstance(info, list) else [info])] or []:
                if name and name not in by:
                    by.append(name)
            if not by and v.get("claim_generator"):
                by.append(str(v["claim_generator"]).split(" ")[0].replace("_", " "))
        elif label.startswith("c2pa.actions"):
            for step in _steps(v):
                name = str(step.get("action", "")).removeprefix("c2pa.")
                agent = _agent(step.get("softwareAgent"))
                words = STEPS.get(name, name.replace("_", " ")) + (f" with {agent}" if agent else "")
                if words not in steps:
                    steps.append(words)
                if step.get("digitalSourceType"):
                    kinds.append(str(step["digitalSourceType"]))
    return {"by": by[:6], "steps": steps[:20], "source_types": kinds, "placed": placed}


def _made_by_ai(source_type: str) -> str | None:
    s = re.sub(r"[^a-z]", "", source_type.rsplit("/", 1)[-1].lower())
    if s.startswith("compositewithtrained") or s.startswith("compositesynthetic"):
        return "part"
    return "all" if s.startswith("trainedalgorithmic") else None


# --- names of programs and files -------------------------------------------------------------------------------------

# In a field that names the program, a name is enough. In a caption, "imagen", "sora" and "canvas" are ordinary words.
AI_NAMES = re.compile(r"midjourney|\bdall[·\-. ]?e\b|stable[ _-]?diffusion|comfyui|novelai|invokeai|adobe firefly|"
                      r"\bideogram|leonardo\.ai|\bflux\.1|made with google ai|\bimagen\b|chatgpt|openai|\bsora\b|"
                      r"grok imagine|bing image creator", re.I)
AI_IN_WORDS = re.compile(r"\bmidjourney\b|\bdall[·-]e\b|\bstable diffusion\b|\bcomfyui\b|\bnovelai\b|\binvokeai\b|"
                         r"\badobe firefly\b|\bleonardo\.ai\b|\bmade with google ai\b|\bchatgpt\b|\bopenai\b|"
                         r"\bgrok imagine\b|\bbing image creator\b", re.I)
EDITORS = re.compile(r"photoshop|lightroom|\bgimp\b|snapseed|picsart|\bcanva\b|\baffinity\b|paint\.net|pixelmator|"
                     r"facetune|capcut|premiere|after effects|davinci|inshot|\bvsco\b|picasa|photopea|krita|"
                     r"inkscape|paintshop|acdsee|darktable|capture one|\bpixlr|\bremini\b|meitu|beautyplus|kinemaster|"
                     r"final cut|imovie|windows photo|ms paint|irfanview|fotor|polarr|luminar", re.I)
CONVERTERS = re.compile(r"\blav[fc]\d|handbrake|ffmpeg|imagemagick|xnview", re.I)
MADE_WITH = re.compile(r"\b(?:created|made|edited|saved|processed) (?:with|by|in|using) ", re.I)
WORD_TAGS = ("Credit", "ImageDescription", "Description", "Comment", "UserComment")
PROGRAM_TAGS = ("Software", "CreatorTool", "ProcessingSoftware", "HistorySoftwareAgent", "Encoder", "WritingApp",
                "HandlerVendorID", "Producer", "Application", "Generator")

NAMES: list[tuple[re.Pattern[str], str, str]] = [
    (re.compile(r"^(IMG|VID|AUD|PTT|STK|DOC)-(\d{8})-WA\d+", re.I), "WhatsApp",
     "WhatsApp on Android names received and sent files like this. The date is the day it was sent or received."),
    (re.compile(r"^WhatsApp (Image|Video|Audio|Ptt) \d{4}-\d\d-\d\d", re.I), "WhatsApp",
     "WhatsApp on a computer or iPhone names saved files like this. The time is when it was sent."),
    (re.compile(r"^(photo|video|audio|sticker|document|file)_\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d|"
                r"^(photo|video)_\d+@\d\d-", re.I),
     "Telegram", "Telegram on a computer names saved files like this. The time is when it was sent."),
    (re.compile(r"^signal-\d{4}-\d\d-\d\d", re.I), "Signal", "Signal names saved files like this."),
    (re.compile(r"^received_\d{8,}", re.I), "Messenger", "Facebook Messenger names saved files like this."),
    (re.compile(r"^Snapchat-\d+", re.I), "Snapchat", "Snapchat names saved files like this."),
    (re.compile(r"^(Screenshot|Screen Shot|Screen Recording|Screenrecording|Screen_Recording|Bildschirmfoto|"
                r"لقطة شاشة)[ _\-\d].*\d", re.I), "a screenshot",
     "Phones and computers name pictures of the screen like this."),
    (re.compile(r"^(DALL[·. ]?E \d{4}|ChatGPT Image|Gemini_Generated_Image|Firefly[ _]|grok[-_]image|"
                r"ComfyUI_\d+)", re.I),
     "an AI image maker", "Pictures downloaded from an AI image maker have names like this."),
]


def _stamp(seconds: float) -> str | None:
    now = datetime.now(UTC).timestamp()
    if not 1.1e9 < seconds < now + 86400:
        return None
    return datetime.fromtimestamp(seconds, UTC).strftime("%Y-%m-%d %H:%M:%S UTC")


def name_marks(name: str) -> list[dict[str, Any]]:
    """What the name of the file looks like. Always 'maybe': a name is changed in a second."""
    out = [_mark("name", False, f"The name looks like {who}", words, name)
           for pattern, who, words in NAMES if pattern.search(name)]
    if (m := re.match(r"^FB_IMG_(\d{13})", name, re.I)) and (when := _stamp(int(m[1]) / 1000)):
        out.append(_mark("name", False, "The name looks like Facebook",
                         f"The Facebook app names saved pictures by the moment they were saved: {when}.", name))
    if m := re.match(r"^PXL_(\d{4})(\d\d)(\d\d)_(\d\d)(\d\d)(\d\d)", name):
        out.append(_mark("name", False, "The name looks like a Google Pixel phone",
                         f"Pixel phones name photos by the time in UTC, not local time: {m[1]}-{m[2]}-{m[3]} "
                         f"{m[4]}:{m[5]}:{m[6]} UTC.", name))
    if (m := re.search(r"(?<!\d)([67]\d{18})(?!\d)", name)) and (when := _stamp(int(m[1]) >> 32)):
        out.append(_mark("name", False, "The name holds a TikTok number",
                         f"TikTok numbers contain the time of the upload: {when}.", m[1]))
    m = re.match(r"^([A-H][A-Za-z0-9_-]{8}A[A-Za-z0-9_-]{5})(?:[.:_ ](?:jpe?g|png|webp|orig|large|mp4)|$)", name)
    if m and re.search(r"[a-z]", m[1]) and re.search(r"[A-Z]", m[1][1:]) and re.search(r"\d", m[1]):
        with contextlib.suppress(binascii.Error, ValueError):
            number = int.from_bytes(base64.urlsafe_b64decode(m[1] + "=")[:8], "big")
            if when := _stamp(((number >> 22) + 1288834974657) / 1000):
                out.append(_mark("name", False, "The name looks like a picture from X (Twitter)",
                                 f"X writes the time of the upload into such a name: {when}.", m[1]))
    return out


# --- all together ----------------------------------------------------------------------------------------------------


def _mark(kind: str, sure: bool, title: str, words: str, seen: str = "") -> dict[str, Any]:
    return {"kind": kind, "sure": sure, "title": title, "words": words, "seen": " ".join(seen.split())[:300]}


def _said(exif: dict[str, Any]) -> Iterator[tuple[str, str]]:
    for key, v in exif.items():
        yield key.split(":")[-1], " | ".join(map(str, v)) if isinstance(v, list) else str(v)


def _ai_marks(texts: dict[str, str], tags: list[tuple[str, str]]) -> Iterator[dict[str, Any]]:
    everything = [*texts.items(), *tags]
    settings = next((v for k, v in everything if k.lower() in ("parameters", "usercomment", "comment")
                     and re.search(r"\bSteps: \d+, ", v)), None)
    if settings:
        yield _mark("ai", True, "Settings of an AI image maker", "Stable Diffusion programs write the text they were "
                    "given, and their settings, into the picture.", settings)
    lower = {k.lower(): v for k, v in everything}
    flow = lower.get("workflow") or lower.get("prompt") or ""
    if '"class_type"' in flow or ('"nodes"' in flow and '"links"' in flow):
        yield _mark("ai", True, "A ComfyUI work plan", "ComfyUI writes the whole plan of how the picture was made into "
                    "it.", flow)
    for key in ("invokeai_metadata", "sd-metadata", "dream"):
        if key in lower:
            yield _mark("ai", True, "Settings of InvokeAI", "This AI image maker writes its settings into the picture.",
                        lower[key])
            break
    for key, v in everything:
        if key.lower() == "digitalsourcetype" and (how := _made_by_ai(v)):
            yield _mark("ai", True, "Marked as made by AI" if how == "all" else "Marked as partly made by AI",
                        "The standard field for the source of a picture says so.", v)
            break
    for key, v in everything:
        if len(v) > 5000:
            continue
        if key in PROGRAM_TAGS and (m := AI_NAMES.search(v)):
            yield _mark("ai", True, f"Names an AI image maker: {m[0]}", f"Written in the field {key}, where programs "
                        "write their name.", v)
            break
        if (key in WORD_TAGS or key in texts) and (m := AI_IN_WORDS.search(v)):
            own = key == "Credit"  # where AI makers sign
            yield _mark("ai", own, f"{'Signed by' if own else 'The text names'} an AI image maker: {m[0]}",
                        f"Written in the field {key}." + ("" if own else " A caption can also just talk about it."), v)
            break
        if key == "Description" and re.search(r"\bJob ID: [0-9a-f-]{36}", v):
            yield _mark("ai", True, "A Midjourney job", "Midjourney writes the text it was given and a job number into "
                        "its pictures.", v)
            break


def marks(path: Path, name: str, exif: dict[str, Any], preview_differs: bool | None) -> dict[str, Any]:
    """Everything the file says about where it comes from. Reads the file, changes nothing."""
    size = path.stat().st_size
    inside, tail = Inside(), None
    if size > 16:
        with path.open("rb") as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as m:
            inside = _read(m, size)
            if inside.end is not None:
                tail = _tail(m, inside.end, size)
    out: list[dict[str, Any]] = []
    tags = list(_said(exif))
    c = None
    if inside.credentials:
        try:
            c = credentials(inside.credentials)
        except Exception:  # noqa: BLE001 - made by strangers; the other marks must still be shown
            out.append(_mark("credentials", True, "Has Content Credentials", "Trace cannot read them. They may be "
                             "damaged."))
    if c:
        how = {_made_by_ai(k) for k in c["source_types"]}
        words = (f"Written by {', '.join(c['by'])}. " if c["by"] else "") + \
            (f"Steps: {'; '.join(c['steps'])}. " if c["steps"] else "") + \
            "Trace did not check the signature, so this could be forged."
        if "all" in how or "part" in how:
            title = "Content Credentials say it was " + ("partly made by AI" if "part" in how else "made by AI")
            out.append(_mark("ai", True, title, words))
        elif any(_made_by_ai(k) for k in c["placed"]):
            out.append(_mark("ai", True, "Content Credentials say something made by AI was used in it", words))
        else:
            out.append(_mark("credentials", True, "Has Content Credentials", words))
    out.extend(_ai_marks(inside.texts, tags))
    programs: set[str] = set()
    for key, v in [*tags, *inside.texts.items()]:
        said = key in WORD_TAGS and MADE_WITH.search(v)  # GIMP writes "Created with GIMP" as a comment
        if (key not in PROGRAM_TAGS and not said) or len(v) > 2000:
            continue
        if (m2 := EDITORS.search(v)) and m2[0].lower() not in programs:
            programs.add(m2[0].lower())
            out.append(_mark("editor", True, f"Saved with an editing program: {m2[0]}", "This shows that the program "
                             "wrote the file. It does not show what was changed, if anything.", f"{key}: {v}"))
        elif (m2 := CONVERTERS.search(v)) and "convert" not in programs:
            programs.add("convert")
            out.append(_mark("converter", True, "Written by a converter", "Websites and download tools convert files "
                             "like this. It is not the original from a camera.", f"{key}: {v}"))
    for key, v in tags:
        if key in ("SpecialInstructions", "Instructions") and v.startswith("FBMD"):
            out.append(_mark("app", True, "Has been on Facebook or Instagram", "Both write a line that starts with "
                             "FBMD into pictures that people download.", v))
            break
    if preview_differs:
        out.append(_mark("preview", True, "The small preview shows something else", "Cameras store a small copy inside "
                         "the photo. Some editors forget to update it, so it can show the photo before the change."))
    if inside.cut_off:
        out.append(_mark("cut", True, "The file is not complete", "It stops before its end, like a broken download."))
    if tail:
        out.append(_mark("tail", True, "There is more behind the picture" if not tail["normal"] else
                         "Extra data from the phone", f"{tail['what']}.", tail["words"]))
    out.extend(name_marks(name))
    return {"marks": out, "tail": tail, "preview": bool(preview_differs), "note": NOTE}


def take_out(ctx: CaseContext, ev: Evidence, path: Path) -> dict[str, Any]:
    """Save what lies behind the end of a file as an item of its own. It is not opened."""
    tail = marks(path, ev.original_name, {}, None)["tail"]
    if not tail:
        raise OriginError("There is nothing behind the end of this file")
    if tail["size"] > MOST_TAIL:
        raise OriginError("The data behind the end is larger than 4 GB")
    facts = {"note": "Found behind the end of another file.", "at": tail["from"],
             "from": [{"id": ev.id, "name": ev.original_name, "sha256": ev.sha256}]}
    work = Path(tempfile.mkdtemp(prefix="tail-", dir=ctx.staging))
    try:
        name = f"{(Path(ev.original_name).stem or f'item {ev.id}')[:200]} behind{tail['ext']}"
        file = work / f"tail{tail['ext']}"
        with path.open("rb") as src, file.open("wb") as dst:
            src.seek(tail["from"])
            while chunk := src.read(1 << 20):
                dst.write(chunk)
        report = import_items(ctx, [ImportItem(file, name, "")], source=SOURCE, source_ref=json.dumps(facts))
        if 0 not in report.ids:
            raise OriginError("The data could not be stored")
        return {"id": report.ids[0], "name": name, "new": bool(report.imported)}
    finally:
        with contextlib.suppress(OSError):
            remove_tree(work)
