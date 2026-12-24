"""In-process background job queue with progress pushed over WebSocket.

A job function receives a JobContext. It reports progress with ctx.update(fraction, message)
and must call ctx.check_cancelled() regularly so Cancel works. Whatever it returns becomes the
job's result (JSON-serialisable). Finished jobs are persisted to the owning case's job table.
"""

from __future__ import annotations

import contextlib
import json
import threading
import time
import traceback
import uuid
from collections.abc import Callable
from concurrent.futures import Future, ThreadPoolExecutor
from pathlib import Path
from typing import Any

from app.core import ws
from app.models import Job, utcnow_iso


class JobCancelled(Exception):
    pass


class JobError(Exception):
    """An expected failure whose message is written for the user (no exception type, no traceback)."""


class JobContext:
    def __init__(self, manager: JobManager, job: Job) -> None:
        self._m = manager
        self.job = job
        self.cancel_event = threading.Event()
        self._last_push = 0.0

    def update(self, progress: float | None = None, message: str | None = None, force: bool = False) -> None:
        if progress is not None:
            self.job.progress = max(0.0, min(1.0, progress))
        if message is not None:
            self.job.message = message
        now = time.monotonic()
        if force or now - self._last_push > 0.1:  # throttle to ~10 updates/s
            self._last_push = now
            self._m.publish(self.job)

    def check_cancelled(self) -> None:
        if self.cancel_event.is_set():
            raise JobCancelled()

    @property
    def cancelled(self) -> bool:
        return self.cancel_event.is_set()


class SubJob(JobContext):
    """A step of a bigger job: its 0..1 progress is mapped onto [start, end] of the parent."""

    def __init__(self, parent: JobContext, start: float, end: float) -> None:  # noqa: D107
        self._parent, self._a, self._b = parent, start, end
        self.job = parent.job
        self.cancel_event = parent.cancel_event

    def update(self, progress: float | None = None, message: str | None = None, force: bool = False) -> None:
        p = None if progress is None else self._a + (self._b - self._a) * max(0.0, min(1.0, progress))
        self._parent.update(p, message, force)


JobFn = Callable[[JobContext], Any]


class JobManager:
    def __init__(self, max_workers: int = 4) -> None:
        self._pool = ThreadPoolExecutor(max_workers=max_workers, thread_name_prefix="trace-job")
        self._one = ThreadPoolExecutor(max_workers=1, thread_name_prefix="trace-one")
        self._jobs: dict[str, Job] = {}
        self._ctx: dict[str, JobContext] = {}
        self._case_root: dict[str, Path | None] = {}
        self._waiting: dict[str, tuple[Future[None], Callable[[], None] | None]] = {}
        self._lock = threading.Lock()

    def submit(self, job_type: str, fn: JobFn, case_root: Path | None = None, message: str = "",
               never_ran: Callable[[], None] | None = None, one_at_a_time: bool = False) -> Job:
        """``never_ran`` is called instead of ``fn`` when the job is cancelled while it still waits.

        ``one_at_a_time``: for work that needs the whole graphics card. It waits in a line of its own, so everything
        else goes on meanwhile.
        """
        job = Job(id=uuid.uuid4().hex[:12], type=job_type, status="queued", message=message or "Queued")
        ctx = JobContext(self, job)
        with self._lock:
            self._jobs[job.id] = job
            self._ctx[job.id] = ctx
            self._case_root[job.id] = case_root
        self.publish(job)
        future = (self._one if one_at_a_time else self._pool).submit(self._run, ctx, fn, never_ran)
        with self._lock:
            self._waiting[job.id] = (future, never_ran)
        future.add_done_callback(lambda _f: self._waiting.pop(job.id, None))
        return job

    def _run(self, ctx: JobContext, fn: JobFn, never_ran: Callable[[], None] | None) -> None:
        job = ctx.job
        if ctx.cancelled:
            job.status = "cancelled"
            if never_ran:
                never_ran()
            self._finish(job)
            return
        job.status = "running"
        self.publish(job)
        try:
            result = fn(ctx)
            job.status = "done"
            job.progress = 1.0
            job.result_json = json.dumps(result, default=str) if result is not None else None
        except JobCancelled:
            job.status = "cancelled"
            job.message = "Cancelled"
        except JobError as exc:
            job.status = "failed"
            job.error = job.message = str(exc)
        except Exception as exc:  # noqa: BLE001 - job failures are reported, not raised
            job.status = "failed"
            job.error = f"{type(exc).__name__}: {exc}"
            job.message = str(exc)
            traceback.print_exc()
        self._finish(job)

    def _finish(self, job: Job) -> None:
        job.finished_at = utcnow_iso()
        self.publish(job)
        self._persist(job)

    def _persist(self, job: Job) -> None:
        from app.core.case import current_case

        root = self._case_root.get(job.id)
        ctx = current_case()
        if root is None or ctx is None or ctx.root != root:
            return
        with ctx.session() as s:
            s.merge(Job.model_validate(job.model_dump()))
            s.commit()

    def cancel(self, job_id: str) -> bool:
        ctx = self._ctx.get(job_id)
        if not ctx or ctx.job.status not in ("queued", "running"):
            return False
        ctx.cancel_event.set()
        future, never_ran = self._waiting.get(job_id, (None, None))
        if future and future.cancel():  # it still waits, so nothing has to be stopped first
            ctx.job.status = "cancelled"
            ctx.job.message = "Cancelled"
            if never_ran:
                never_ran()
            self._finish(ctx.job)
            return True
        ctx.update(message="Cancelling…", force=True)
        return True

    def stop_all(self, timeout: float = 10.0) -> None:
        """Trace is closing: a job that goes on would keep the program, and the graphics card, busy unseen."""
        live = [j for j in self.list() if j.status in ("queued", "running")]
        for j in live:
            self.cancel(j.id)
        end = time.monotonic() + timeout
        for j in live:
            with contextlib.suppress(TimeoutError):
                self.wait(j.id, max(0.0, end - time.monotonic()))

    def get(self, job_id: str) -> Job | None:
        return self._jobs.get(job_id)

    def list(self) -> list[Job]:
        with self._lock:
            return sorted(self._jobs.values(), key=lambda j: j.created_at, reverse=True)

    def clear_finished(self) -> None:
        with self._lock:
            for jid in [j.id for j in self._jobs.values() if j.status in ("done", "failed", "cancelled")]:
                self._jobs.pop(jid, None)
                self._ctx.pop(jid, None)
                self._case_root.pop(jid, None)

    def wait(self, job_id: str, timeout: float = 60.0) -> Job:
        """Block until a job finishes (used by tests and CLI scripts)."""
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            job = self._jobs[job_id]
            if job.status in ("done", "failed", "cancelled"):
                return job
            time.sleep(0.02)
        raise TimeoutError(job_id)

    def publish(self, job: Job) -> None:
        ws.hub.broadcast({"type": "job", "job": job_to_dict(job)})


def job_to_dict(job: Job) -> dict[str, Any]:
    d = job.model_dump()
    d["result"] = json.loads(job.result_json) if job.result_json else None
    d.pop("result_json", None)
    return d


manager = JobManager()
