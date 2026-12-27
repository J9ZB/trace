"""Rules for things that come from somebody else: projects, zip files and saved pages."""

from __future__ import annotations

import re
import shutil
import zipfile
from pathlib import Path, PureWindowsPath

from sqlalchemy import Engine, text

# What the window may run. pywebview asks the page questions with eval, so that one word has to stay.
PAGE_POLICY = ("script-src 'self' 'unsafe-eval'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; "
               "form-action 'self'; frame-ancestors 'none'")
# A saved web page or an SVG file opened on its own: nothing in it runs, and nothing is fetched.
FILE_POLICY = "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'; frame-ancestors 'none'"
# The whole value has to fit: browsers read "image/png;,text/html" as a web page.
CANNOT_RUN = re.compile(r"(image/(jpeg|png|gif|webp|bmp|avif|heic|heif|tiff)|(video|audio)/[a-z0-9-]+|"
                        r"application/(json|pdf)|text/plain)(; ?charset=[a-z0-9-]+)?", re.IGNORECASE)
SHA256 = re.compile(r"[0-9a-f]{64}")
SLUG = re.compile(r"[a-z0-9-]+")
KEEP_FREE = 500 << 20


def policy_for(path: str, media_type: str) -> str | None:
    if not path.startswith("/api/"):
        return PAGE_POLICY
    return None if CANNOT_RUN.fullmatch(media_type) else FILE_POLICY


def is_inside(name: str) -> bool:
    """Is this a plain path below a folder? Decided from the text alone: only looking at a path such as
    \\\\server\\share already sends the Windows sign-in of the user to that server."""
    p = PureWindowsPath(name)
    return bool(name) and not p.drive and not p.root and ":" not in name and all(
        part.strip(" .") for part in p.parts)


def project_problem(engine: Engine) -> str | None:
    """A project folder can come from anybody. Its database may only name files of its own and may not hold code."""
    with engine.connect() as conn:
        rows = conn.execute(text("SELECT type, name FROM sqlite_master")).all()
        if any(kind in ("trigger", "view") for kind, _ in rows):
            return "This project holds parts that Trace did not make, so it was not opened"
        outside = "This project points at files outside its own folder, so it was not opened"
        tables = {str(name).lower() for kind, name in rows if kind == "table"}  # SQLite does not care about capitals
        for table in ("evidence", "derived"):
            if table not in tables:
                continue
            # the fingerprint is the name of the thumbnail and of the folders with frames and sound
            for path, sha in conn.execute(text(f"SELECT stored_path, sha256 FROM {table}")):  # one of the two above
                if not is_inside(str(path)) or PureWindowsPath(str(path)).parts[0] != "evidence":
                    return outside
                if not SHA256.fullmatch(str(sha)):
                    return outside
        if "case_info" in tables:
            for (slug,) in conn.execute(text("SELECT slug FROM case_info")):  # the name of an exported file
                if not SLUG.fullmatch(str(slug)):
                    return outside
    return None


def fits(zf: zipfile.ZipFile, dest: Path) -> bool:
    """A small zip can unpack to more than the disk holds. Reading stops at the sizes that are added up here."""
    return sum(i.file_size for i in zf.infolist()) + KEEP_FREE < shutil.disk_usage(dest).free
