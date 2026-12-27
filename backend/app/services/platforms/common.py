"""Shared helpers for platform "download your information" exports (JSON format).

The parsers are deliberately defensive: layouts change between export versions, so every
field is optional, every file name is matched by pattern, and anything we do not understand
is reported as a warning instead of failing the whole import.
"""

from __future__ import annotations

import hashlib
import json
import re
import zipfile
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path, PurePosixPath
from typing import Any

from app.core import safety

PLATFORMS = ("facebook", "instagram", "tiktok")
SOURCE_FOR = {"facebook": "fb_export", "instagram": "ig_export", "tiktok": "tiktok_export"}
LABEL = {"facebook": "Facebook", "instagram": "Instagram", "tiktok": "TikTok"}


class ExportError(Exception):
    """The selected folder/zip is not an export we can read (message is shown to the user)."""


# --- text -------------------------------------------------------------------------------------


def fix_mojibake(s: str) -> str:
    """Meta exports write UTF-8 bytes as \\u00XX code points (UTF-8 read as Latin-1).

    Re-encode as Latin-1 and decode as UTF-8. Strings that are not mojibake either fail to
    encode (real characters above U+00FF) or fail to decode, and are returned unchanged.
    """
    if not s or s.isascii():
        return s
    try:
        return s.encode("latin-1").decode("utf-8")
    except (UnicodeEncodeError, UnicodeDecodeError):
        return s


def fix_tree(v: Any) -> Any:
    if isinstance(v, str):
        return fix_mojibake(v)
    if isinstance(v, list):
        return [fix_tree(x) for x in v]
    if isinstance(v, dict):
        return {fix_mojibake(k): fix_tree(x) for k, x in v.items()}
    return v


HASHTAG_RE = re.compile(r"(?<![\w&])#(\w[\w]*)", re.UNICODE)
MENTION_RE = re.compile(r"(?<![\w@])@([A-Za-z0-9_](?:[A-Za-z0-9_.]*[A-Za-z0-9_])?)")
URL_RE = re.compile(r"https?://[^\s<>\"']+")


def hashtags(text: str) -> list[str]:
    return list(dict.fromkeys(m.group(1) for m in HASHTAG_RE.finditer(text or "")))


def mentions(text: str) -> list[str]:
    return list(dict.fromkeys(m.group(1) for m in MENTION_RE.finditer(text or "")))


def urls(text: str) -> list[str]:
    return list(dict.fromkeys(m.group(0).rstrip(".,);]") for m in URL_RE.finditer(text or "")))


# --- time -------------------------------------------------------------------------------------


def epoch_iso(v: Any) -> str | None:
    """Unix seconds (int/float/str) → ISO UTC. Exports use 0 for "unknown"."""
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    if f <= 0 or f > 4_102_444_800:  # after 2100 → nonsense
        return None
    if f > 1e11:  # milliseconds
        f /= 1000
    return datetime.fromtimestamp(f, UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def num(v: Any) -> float | None:
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f


# --- parsed model -----------------------------------------------------------------------------


@dataclass
class ParsedMedia:
    uri: str
    path: Path | None = None  # resolved file inside the export (None = listed but missing)
    taken_at_utc: str | None = None
    uploaded_at_utc: str | None = None
    upload_ip: str | None = None
    lat: float | None = None
    lon: float | None = None
    camera: str | None = None
    title: str = ""
    description: str = ""
    raw: dict[str, Any] = field(default_factory=dict)


@dataclass
class ParsedPost:
    platform: str
    kind: str
    posted_at_utc: str | None
    posted_time_source: str
    text: str = ""
    title: str = ""
    url: str = ""
    media: list[ParsedMedia] = field(default_factory=list)
    links: list[str] = field(default_factory=list)
    place: dict[str, Any] | None = None
    tags: list[str] = field(default_factory=list)
    source_file: str = ""
    source_index: int = 0
    raw: dict[str, Any] = field(default_factory=dict)

    def fingerprint(self, account_key: str) -> str:
        basis = json.dumps([self.platform, account_key, self.kind, self.posted_at_utc, self.text, self.title,
                            sorted(m.uri for m in self.media), self.links], ensure_ascii=False)
        return hashlib.sha256(basis.encode()).hexdigest()[:40]


@dataclass
class ParsedAccount:
    handle: str
    display_name: str = ""
    profile_url: str = ""
    platform_user_id: str = ""
    raw: dict[str, Any] = field(default_factory=dict)


@dataclass
class ParseResult:
    platform: str
    posts: list[ParsedPost] = field(default_factory=list)
    account: ParsedAccount | None = None
    source_files: list[Path] = field(default_factory=list)  # JSON files read (kept as evidence)
    warnings: list[str] = field(default_factory=list)
    layout: str = ""


# --- the export on disk -----------------------------------------------------------------------


class ExportTree:
    """An extracted export folder with case-insensitive, suffix-tolerant path lookup.

    Media URIs are relative to the export root, but zips often add a top folder
    (e.g. "facebook-name-2024-05-10-abc/") and older exports used other prefixes, so a URI is
    matched against the longest suffix of any file path in the tree.
    """

    def __init__(self, root: Path) -> None:
        self.root = root
        self.files: list[Path] = [p for p in root.rglob("*") if p.is_file()]
        self._by_rel: dict[str, Path] = {}
        self._by_name: dict[str, list[Path]] = {}
        for p in self.files:
            rel = p.relative_to(root).as_posix().lower()
            self._by_rel[rel] = p
            self._by_name.setdefault(p.name.lower(), []).append(p)

    def rel(self, p: Path) -> str:
        return p.relative_to(self.root).as_posix()

    def glob(self, pattern: str) -> list[Path]:
        """Match pattern against every relative path (case-insensitive, '**/' allowed)."""
        rx = re.compile(_glob_to_regex(pattern.lower()))
        return sorted(p for rel, p in self._by_rel.items() if rx.fullmatch(rel))

    def resolve(self, uri: str) -> Path | None:
        if not uri or uri.startswith(("http://", "https://")):
            return None
        parts = [x for x in PurePosixPath(uri.replace("\\", "/").lower()).parts if x not in ("", ".", "/")]
        if not parts or ".." in parts:
            return None
        for i in range(len(parts)):
            hit = self._by_rel.get("/".join(parts[i:]))
            if hit:
                return hit
        # suffix match on the full path (export placed under extra folders)
        want = "/".join(parts)
        for cand in self._by_name.get(parts[-1], []):
            if self.rel(cand).lower().endswith(want):
                return cand
        return None

    def load_json(self, p: Path, warnings: list[str]) -> Any:
        try:
            return fix_tree(json.loads(p.read_text(encoding="utf-8-sig")))
        except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
            warnings.append(f"Could not read {self.rel(p)}: {exc}")
            return None

    def has_html_only(self) -> bool:
        return any(p.suffix.lower() == ".html" for p in self.files) and not any(
            p.suffix.lower() == ".json" for p in self.files)


def _glob_to_regex(pattern: str) -> str:
    out = ""
    i = 0
    while i < len(pattern):
        c = pattern[i]
        if pattern.startswith("**/", i):
            out += "(?:.*/)?"
            i += 3
            continue
        if c == "*":
            out += "[^/]*"
        elif c == "?":
            out += "[^/]"
        else:
            out += re.escape(c)
        i += 1
    return out


def sha256_file(p: Path) -> str:
    h = hashlib.sha256()
    with open(p, "rb") as f:
        while chunk := f.read(1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def safe_extract(zip_path: Path, dest: Path) -> None:
    """Extract a zip without letting entries escape dest (zip-slip) or be links."""
    dest = dest.resolve()
    try:
        zf = zipfile.ZipFile(zip_path)
    except zipfile.BadZipFile as exc:
        raise ExportError(f"Not a readable zip file: {exc}") from exc
    with zf:
        if not safety.fits(zf, dest):
            raise ExportError("There is not enough free space on the disk to unpack this")
        for info in zf.infolist():
            name = info.filename.replace("\\", "/")
            if info.is_dir():
                continue
            target = dest / name
            if not safety.is_inside(name):
                raise ExportError(f"Unsafe path in zip, refusing to extract: {info.filename}")
            target.parent.mkdir(parents=True, exist_ok=True)
            with zf.open(info) as src, open(target, "wb") as out:
                while chunk := src.read(1024 * 1024):
                    out.write(chunk)
