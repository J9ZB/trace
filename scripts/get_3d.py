"""Fetch the files the 3D maker needs into models/3d. Every file is checked against the list in models_3d.json, and a
download that was cut off goes on where it stopped: ``python scripts/get_3d.py``."""

from __future__ import annotations

import hashlib
import io
import json
import sys
import tempfile
import time
import urllib.error
import urllib.request
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEST = ROOT / "models" / "3d"


def right(path: Path, f: dict) -> bool:
    if not path.is_file() or path.stat().st_size != f["size"]:
        return False
    h = hashlib.sha256() if not f["git_sha1"] else hashlib.sha1(b"blob %d\0" % f["size"])
    with path.open("rb") as fh:
        while part := fh.read(1 << 22):
            h.update(part)
    want = f["git_sha1"] or f["sha256"]
    return want is None or h.hexdigest() == want


def fetch(f: dict) -> str:
    dest = DEST / f["path"]
    done = dest.with_name(dest.name + ".ok")
    if dest.is_file() and done.is_file() and dest.stat().st_size == f["size"]:
        return f"have {f['path']}"
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_name(dest.name + ".part")
    for attempt in range(20):
        have = part.stat().st_size if part.exists() else 0
        if have < f["size"]:
            head = {"User-Agent": "Trace desktop app", "Range": f"bytes={have}-"}
            req = urllib.request.Request(f["url"], headers=head)
            try:
                with urllib.request.urlopen(req, timeout=60) as r, part.open("ab" if r.status == 206 else "wb") as out:
                    while chunk := r.read(1 << 20):
                        out.write(chunk)
            except (OSError, urllib.error.URLError) as exc:
                print(f"retry {f['path']}: {exc}", flush=True)
                time.sleep(min(30, 2 + attempt * 2))
                continue
        if right(part, f):
            part.replace(dest)
            done.write_text("", encoding="utf8")
            return f"got {f['path']} ({f['size'] / 1e6:.0f} MB)"
        if part.stat().st_size >= f["size"]:
            part.unlink()  # complete but wrong
    raise RuntimeError(f"{f['path']} could not be downloaded")


def tree_sum(root: Path) -> str:
    h = hashlib.sha256()
    for f in sorted(x for x in root.rglob("*") if x.is_file() and "__pycache__" not in x.parts):
        h.update(f.relative_to(root).as_posix().encode() + b"\0" + hashlib.sha256(f.read_bytes()).digest())
    return h.hexdigest()


def fetch_code(url: str, want: str) -> None:
    """The maker's Python code. A zip from GitHub is not always packed the same way, so the files in it are checked."""
    dest = DEST / "code"
    if dest.is_dir():
        if tree_sum(dest) == want:
            return print("have code")
        raise RuntimeError(f"{dest} was changed. Delete or rename it to get a fresh copy.")
    req = urllib.request.Request(url, headers={"User-Agent": "Trace desktop app"})
    with urllib.request.urlopen(req, timeout=60) as r:
        z = zipfile.ZipFile(io.BytesIO(r.read()))
    DEST.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=DEST) as tmp:
        new = Path(tmp) / "code"
        for i in z.infolist():
            inside = i.filename.split("/", 1)[1]
            if not i.is_dir() and (inside.startswith("hy3dgen/") or inside in ("LICENSE", "NOTICE")):
                out = (new / inside).resolve()
                if not out.is_relative_to(new.resolve()):
                    raise RuntimeError("Unsafe path in the zip")
                out.parent.mkdir(parents=True, exist_ok=True)
                out.write_bytes(z.read(i))
        if tree_sum(new) != want:
            raise RuntimeError("The code is not the version Trace was tested with")
        new.replace(dest)
    print("got code")


def main() -> int:
    listed = json.loads((ROOT / "scripts" / "models_3d.json").read_text(encoding="utf8"))
    files = listed["files"]
    fetch_code(listed["code"], listed["code_sha256"])
    with ThreadPoolExecutor(4) as pool:
        for line in pool.map(fetch, sorted(files, key=lambda f: f["size"])):
            print(line, flush=True)
    print("All files are here and correct.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
