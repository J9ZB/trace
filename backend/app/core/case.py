"""Case folders, per-case SQLite databases and the currently open case."""

from __future__ import annotations

import re
import sqlite3
import threading
import unicodedata
from collections.abc import Callable, Iterator
from contextlib import contextmanager, suppress
from pathlib import Path
from zoneinfo import ZoneInfo

import tzlocal
from alembic import command
from alembic.config import Config
from sqlalchemy import Engine, event
from sqlalchemy.exc import SQLAlchemyError
from sqlmodel import Session, create_engine, select

from app.core import config, safety
from app.core.ws import hub
from app.models import Case

MIGRATIONS_DIR = Path(__file__).resolve().parent.parent / "migrations"
DB_NAME = "case.db"
SUBDIRS = ("evidence/originals", "evidence/derived", "captures", "exports", "log")


class CaseError(Exception):
    """A user-facing problem with a case (bad path, not a case, already exists...)."""


def slugify(name: str) -> str:
    s = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode()
    s = re.sub(r"[^A-Za-z0-9]+", "-", s).strip("-").lower()
    return s[:60] or "case"


def unique_folder(root: Path, slug: str) -> Path:
    candidate = root / slug
    n = 2
    while candidate.exists():
        candidate = root / f"{slug}-{n}"
        n += 1
    return candidate


def _engine_for(db_path: Path) -> Engine:
    engine = create_engine(
        f"sqlite:///{db_path.as_posix()}",
        connect_args={"check_same_thread": False, "timeout": 30},
    )

    @event.listens_for(engine, "connect")
    def _pragmas(dbapi_conn: sqlite3.Connection, _rec: object) -> None:
        cur = dbapi_conn.cursor()
        cur.execute("PRAGMA journal_mode=WAL")
        cur.execute("PRAGMA foreign_keys=ON")
        cur.close()

    return engine


def migrate(engine: Engine) -> None:
    cfg = Config()
    cfg.set_main_option("script_location", str(MIGRATIONS_DIR))
    with engine.begin() as conn:
        cfg.attributes["connection"] = conn
        command.upgrade(cfg, "head")


class CaseContext:
    """An open case: its folder, database engine and audit logger."""

    def __init__(self, root: Path) -> None:
        from app.core.audit import AuditLogger  # local import to avoid a cycle

        self.root = root.resolve()
        self.db_path = self.root / DB_NAME
        if not self.db_path.exists():
            raise CaseError(f"Not a Trace project folder (no {DB_NAME}): {self.root}")
        self.engine = _engine_for(self.db_path)
        if problem := safety.project_problem(self.engine):
            self.engine.dispose()
            raise CaseError(problem)
        for sub in SUBDIRS:
            (self.root / sub).mkdir(parents=True, exist_ok=True)
        migrate(self.engine)
        self.audit = AuditLogger(self)

    # --- paths -------------------------------------------------------------------------
    @property
    def originals(self) -> Path:
        return self.root / "evidence" / "originals"

    @property
    def derived(self) -> Path:
        return self.root / "evidence" / "derived"

    @property
    def exports(self) -> Path:
        return self.root / "exports"

    @property
    def staging(self) -> Path:
        p = self.root / ".staging"
        p.mkdir(exist_ok=True)
        return p

    @property
    def audit_jsonl(self) -> Path:
        return self.root / "log" / "audit.jsonl"

    # --- db ----------------------------------------------------------------------------
    @contextmanager
    def session(self) -> Iterator[Session]:
        with Session(self.engine, expire_on_commit=False) as s:
            yield s

    def info(self) -> Case:
        with self.session() as s:
            case = s.exec(select(Case)).first()
            if case is None:
                raise CaseError("The project database has no project record")
            return case

    def examiner(self) -> str:
        try:
            return self.info().examiner_name or config.load_settings().examiner_name or "you"
        except CaseError:
            return "you"

    def checkpoint(self) -> None:
        with self.engine.connect() as conn:
            conn.exec_driver_sql("PRAGMA wal_checkpoint(TRUNCATE)")

    def snapshot_db(self, dest: Path) -> None:
        """Consistent copy of case.db using SQLite's online backup API."""
        src = sqlite3.connect(self.db_path)
        try:
            dst = sqlite3.connect(dest)
            try:
                src.backup(dst)
            finally:
                dst.close()
        finally:
            src.close()

    def close(self) -> None:
        with suppress(Exception):  # best effort on close
            self.checkpoint()
        self.engine.dispose()


def create_case_folder(
    name: str,
    description: str = "",
    timezone_default: str = "UTC",
    examiner_name: str = "",
    root: Path | None = None,
) -> Path:
    name = name.strip()
    if not name:
        raise CaseError("A project name is required")
    base = Path(root) if root else Path(config.load_settings().cases_root)
    base.mkdir(parents=True, exist_ok=True)
    slug = slugify(name)
    folder = unique_folder(base, slug)
    folder.mkdir(parents=True)
    for sub in SUBDIRS:
        (folder / sub).mkdir(parents=True, exist_ok=True)
    engine = _engine_for(folder / DB_NAME)
    try:
        migrate(engine)
        with Session(engine) as s:
            s.add(Case(name=name, slug=folder.name, description=description,
                       timezone_default=timezone_default, examiner_name=examiner_name))
            s.commit()
    finally:
        engine.dispose()
    return folder


# --- currently open case (one per app instance) ------------------------------------------

_current: CaseContext | None = None
_current_lock = threading.Lock()
before_close: list[Callable[[], None]] = []  # things that belong to the open case and must end with it


def _end_case_things() -> None:
    for fn in before_close:
        with suppress(Exception):  # closing must always work
            fn()


def _switch(to: CaseContext | None) -> None:
    """The new project is current before the old one's things end, so nothing can start for the old one in between."""
    global _current
    with _current_lock:
        old, _current = _current, to
    _end_case_things()
    if old is not None:
        old.close()
    hub.broadcast({"type": "case"})


def open_case(path: Path) -> CaseContext:
    path = Path(path)
    if not path.is_dir():
        raise CaseError(f"Folder not found: {path}")
    ctx = CaseContext(path)
    _switch(ctx)
    config.remember_recent_case(ctx.root)
    return ctx


def close_case() -> None:
    _switch(None)


def workspace_path() -> Path | None:
    p = config.load_settings().workspace
    return Path(p) if p else None


def open_workspace() -> CaseContext:
    """Opens the personal workspace: a normal case folder that is made on first use, so there is always one."""
    ws = workspace_path()
    made = ws is None or not (ws / DB_NAME).exists()
    if ws is None or made:
        ws = create_case_folder("My workspace", timezone_default=new_project_timezone())
        s = config.load_settings()
        s.workspace = str(ws.resolve())
        config.save_settings(s)
    ctx = open_case(ws)
    about = {"path": str(ctx.root), "workspace": True}
    if made:
        ctx.audit.log("case.create", "case", ctx.info().id or "", about)
    ctx.audit.log("case.open", "case", ctx.info().id or "", about)
    return ctx


def open_last() -> CaseContext:
    """What was open last time. On the first start, or when that one no longer opens, the workspace."""
    recent = config.load_settings().recent_cases
    ws = workspace_path()
    if ws is not None and recent and Path(recent[0]) != ws:
        with suppress(CaseError, OSError, SQLAlchemyError):
            ctx = open_case(Path(recent[0]))
            ctx.audit.log("case.open", "case", ctx.info().id or "", {"path": str(ctx.root), "on_start": True})
            return ctx
    return open_workspace()


def new_project_timezone() -> str:
    return config.load_settings().project_timezone or local_timezone()


def local_timezone() -> str:
    try:
        name = tzlocal.get_localzone_name()
        ZoneInfo(name)
        return name
    except Exception:  # an unusual Windows setting must not stop the start
        return "UTC"


def current_case() -> CaseContext | None:
    return _current
