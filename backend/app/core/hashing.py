"""Streaming hashing helpers. All evidence hashes are SHA-256 + MD5 over the exact bytes."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any, BinaryIO

CHUNK = 1024 * 1024


def hash_file(path: Path) -> tuple[str, str, int]:
    """Return (sha256, md5, size) of a file."""
    sha = hashlib.sha256()
    md5 = hashlib.md5()
    size = 0
    with open(path, "rb") as f:
        while chunk := f.read(CHUNK):
            sha.update(chunk)
            md5.update(chunk)
            size += len(chunk)
    return sha.hexdigest(), md5.hexdigest(), size


def copy_and_hash(src: BinaryIO, dst: BinaryIO) -> tuple[str, str, int]:
    """Copy a stream while hashing it. Returns (sha256, md5, size)."""
    sha = hashlib.sha256()
    md5 = hashlib.md5()
    size = 0
    while chunk := src.read(CHUNK):
        sha.update(chunk)
        md5.update(chunk)
        dst.write(chunk)
        size += len(chunk)
    return sha.hexdigest(), md5.hexdigest(), size


def sha256_file(path: Path) -> str:
    return hash_file(path)[0]


def canonical_json(obj: Any) -> str:
    """Deterministic JSON used for the audit hash chain."""
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False, default=str)


def sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()
