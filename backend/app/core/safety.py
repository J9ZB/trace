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
CANNOT_RUN = re.compile(r"(image/(?!svg)[\w.+-]+|(video|audio)/[\w.+-]+|application/(json|pdf)|text/plain)\s*(;|$)",
                        re.IGNORECASE)
KEEP_FREE = 500 << 20


def policy_for(path: str, media_type: str) -> str | None:
    if not path.startswith("/api/"):
        return PAGE_POLICY
    return None if CANNOT_RUN.match(media_type) else FILE_POLICY


def is_inside(name: str) -> bool:
    """Is this a plain path below a folder? Decided from the text alone: only looking at a path such as
    \\\\server\\share already sends the Windows sign-in of the user to that server."""
    p = PureWindowsPath(name)
    return bool(name) and not p.drive and not p.root and ":" not in name and ".." not in p.parts


def project_problem(engine: Engine) -> str | None:
    """A project folder can come from anybody. Its database may only name files of its own and may not hold code."""
    with engine.connect() as conn:
        rows = conn.execute(text("SELECT type, name FROM sqlite_master")).all()
        if any(kind in ("trigger", "view") for kind, _ in rows):
            return "This project holds parts that Trace did not make, so it was not opened"
        tables = {name for kind, name in rows if kind == "table"}
        for table in ("evidence", "derived"):
            if table not in tables:
                continue
            for (path,) in conn.execute(text(f"SELECT stored_path FROM {table}")):  # one of the two names above
                if not is_inside(str(path)) or PureWindowsPath(str(path)).parts[0] != "evidence":
                    return "This project points at files outside its own folder, so it was not opened"
    return None


def fits(zf: zipfile.ZipFile, dest: Path) -> bool:
    """A small zip can unpack to more than the disk holds. Reading stops at the sizes that are added up here."""
    return sum(i.file_size for i in zf.infolist()) + KEEP_FREE < shutil.disk_usage(dest).free
