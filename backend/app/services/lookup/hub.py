"""One look-up from start to end: who is asked, what came back, and what of it is kept (SPEC §26).

The row exists before the first question goes out and is saved after every answer, so nothing is lost when Trace is
closed half way. The answers themselves are kept in lookups/<number>/ as they came, with their SHA-256 in the log.
"""

from __future__ import annotations

import hashlib
import json
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import suppress
from pathlib import Path
from typing import Any

from sqlmodel import col, select

from app.core.arabic import Words
from app.core.case import CaseContext
from app.core.jobs import JobCancelled, JobContext, JobError, manager
from app.models import Job, Lookup, utcnow_iso
from app.services.importer import ImportItem, import_items
from app.services.lookup import detect, sources, usernames
from app.services.lookup.net import Ask, AskError, Nothing, Reply

AT_ONCE = 6
KEEP_RAW = 2 << 20
JOB = "lookup.run"
WMN = "WhatsMyName"
KIND_NAMES = {
    "email": "Email address",
    "username": "Username",
    "domain": "Website",
    "link": "Link",
    "ip": "IP address",
    "phone": "Phone number",
    "name": "Person or company",
    "aircraft": "Aircraft",
    "ship": "Ship",
    "vin": "Car number (VIN)",
    "iban": "Bank account (IBAN)",
    "vat": "EU VAT number",
    "wallet": "Crypto wallet",
    "hash": "File hash",
    "place": "Position",
    "mac": "MAC address",
    "cve": "Security hole (CVE)",
}

_live: dict[tuple[Path, int], str] = {}  # look-ups that run now: their job
_lock = threading.Lock()


class LookUpError(ValueError):
    """Shown to the user."""


def describe_source(s: sources.Source) -> dict[str, Any]:
    return {
        "id": s.id,
        "service": s.name,
        "host": s.host,
        "about": s.about,
        "sends": s.sends,
        "on": s.on,
        "touches": s.touches,
        "licence": s.licence,
    }


def options(kind: str, target: str) -> dict[str, Any]:
    """What can be said without asking anybody, and who could be asked."""
    return {
        "kind": kind,
        "target": target,
        "facts": [f.as_dict() for f in sources.local(kind, target)],
        "sources": [describe_source(s) for s in sources.for_kind(kind, target)],
        "variants": usernames.variants(target) if kind == "username" else [],
    }


def _save(ctx: CaseContext, lookup_id: int, results: dict[str, Any], status: str | None = None) -> None:
    with ctx.session() as s:
        row = s.get(Lookup, lookup_id)
        if row is None:
            return
        row.results_json = json.dumps(results, ensure_ascii=False)
        if status:
            row.status = status
        s.add(row)
        s.commit()


def start(ctx: CaseContext, kind: str, text: str, chosen: list[str] | None, extra: list[str]) -> dict[str, Any]:
    guess = detect.check(kind, text)
    target = guess.target
    can = sources.for_kind(kind, target)
    ask = [s for s in can if s.on] if chosen is None else [s for s in can if s.id in chosen]
    local = [f.as_dict() for f in sources.local(kind, target)]
    if not ask and kind != "username" and not local:
        raise LookUpError("Choose at least one source")
    results: dict[str, Any] = {
        "local": local,
        "problem": guess.problem,
        "sources": [
            {
                "id": s.id,
                "service": s.name,
                "host": s.host,
                "status": "waiting",
                "url": s.view.replace("{}", sources.q(target)) if s.view else "",
            }
            for s in ask
        ],
    }
    goes_to = {s.name: s.sends for s in ask}
    sensitive = tuple(x for x in extra if x in usernames.SENSITIVE.values())
    if kind == "username":
        results["username"] = {"status": "waiting", "done": 0, "asked": 0, "found": [], "unsure": []}
        goes_to[WMN] = "The username, to every website on the list"
    with ctx.audit.together() as (s, append):
        row = Lookup(kind=kind, target=target, results_json=json.dumps(results, ensure_ascii=False))
        s.add(row)
        s.flush()
        lookup_id = int(row.id or 0)
        append("lookup.start", "lookup", lookup_id, {"kind": kind, "target": target, "asked": goes_to})
    key = (ctx.root, lookup_id)

    def work(j: JobContext) -> dict[str, Any]:
        try:
            _run(ctx, j, lookup_id, kind, target, ask, results, sensitive)
        finally:
            with _lock:
                _live.pop(key, None)
        return {"id": lookup_id}

    def never() -> None:
        with _lock:
            _live.pop(key, None)
        _stopped(ctx, lookup_id, results)

    with _lock:  # the job may end before submit() comes back
        job: Job = manager.submit(JOB, work, ctx.root, f"Looking up {target[:80]}", never_ran=never)
        _live[key] = job.id
    return {"id": lookup_id, "job": job.id}


def _skip(results: dict[str, Any]) -> None:
    """Whatever had no answer yet when it ended."""
    for x in [*results.get("sources", []), *([results["username"]] if "username" in results else [])]:
        if x["status"] in ("waiting", "asking"):
            x["status"] = "skipped"


def _stopped(ctx: CaseContext, lookup_id: int, results: dict[str, Any]) -> None:
    _skip(results)
    _save(ctx, lookup_id, results, "stopped")
    ctx.audit.log("lookup.stop", "lookup", lookup_id, {"answers": _hashes(results), **_pages(results)})


def _hashes(results: dict[str, Any]) -> dict[str, Any]:
    return {
        x["id"]: {"status": x["status"], **({"sha256": x["sha256"]} if x.get("sha256") else {})}
        for x in results["sources"]
    }


def _pages(results: dict[str, Any]) -> dict[str, int]:
    return {"pages_found": len(results["username"]["found"])} if "username" in results else {}


def _run(
    ctx: CaseContext,
    j: JobContext,
    lookup_id: int,
    kind: str,
    target: str,
    ask: list[sources.Source],
    results: dict[str, Any],
    extra: tuple[str, ...],
) -> None:
    write = threading.Lock()
    slots = {x["id"]: x for x in results["sources"]}

    def one(s: sources.Source) -> None:
        if j.cancelled:
            return
        with write:
            slots[s.id]["status"] = "asking"
        got = _ask(s, target, j)
        if got is None:
            return
        found, replies = got
        found["files"] = _keep(ctx, lookup_id, s.id, replies)
        with write:
            slots[s.id].update(found)
            _save(ctx, lookup_id, results)

    try:
        with ThreadPoolExecutor(AT_ONCE) as pool:
            jobs = [pool.submit(one, s) for s in ask]
            for i, f in enumerate(as_completed(jobs), 1):
                f.result()
                j.update(i / max(1, len(jobs)) * (0.1 if kind == "username" else 1))
        j.check_cancelled()
        if kind == "username":
            _username(ctx, j, lookup_id, target, results, extra)
    except JobCancelled:
        _stopped(ctx, lookup_id, results)
        raise
    except Exception:
        _stopped(ctx, lookup_id, results)
        raise
    _save(ctx, lookup_id, results, "done")
    ctx.audit.log(
        "lookup.finish",
        "lookup",
        lookup_id,
        {"answers": _hashes(results), **_pages(results)},
    )


def _ask(s: sources.Source, target: str, j: JobContext) -> tuple[dict[str, Any], list[Reply]] | None:
    ask = Ask(stop=j.check_cancelled)
    out: dict[str, Any] = {"time": "", "facts": [], "problem": ""}
    try:
        out["facts"] = [f.as_dict() for f in s.run(ask, target)]
        out["status"] = "found" if out["facts"] else "nothing"
    except JobCancelled:
        return None
    except Nothing:
        out["status"] = "nothing"
    except AskError as exc:
        out["status"], out["problem"] = "failed", str(exc)
    except (KeyError, TypeError, ValueError, IndexError, AttributeError):
        out["status"], out["problem"] = "failed", "The answer could not be read"
    out["time"] = utcnow_iso()
    out["sha256"] = ask.sha256()
    return out, ask.replies


def _username(
    ctx: CaseContext, j: JobContext, lookup_id: int, name: str, results: dict[str, Any], extra: tuple[str, ...]
) -> None:
    box = results["username"]
    box["status"] = "asking"
    _save(ctx, lookup_id, results)

    saved = 0.0

    def tell(known: dict[str, Any]) -> None:
        nonlocal saved
        box.update(known, time=utcnow_iso())
        done, of = known["done"], known["asked"]
        j.update(0.1 + 0.9 * done / max(1, of), f"{done} of {of} websites asked, {len(known['found'])} found")
        if time.monotonic() - saved > 1:  # the page shows what is saved
            _save(ctx, lookup_id, results)
            saved = time.monotonic()

    try:
        box.update(usernames.run(name, extra, j.check_cancelled, tell), status="found")
    except AskError as exc:
        box.update(status="failed", problem=str(exc))


def folder(ctx: CaseContext, lookup_id: int) -> Path:
    return ctx.root / "lookups" / str(int(lookup_id))


def _keep(ctx: CaseContext, lookup_id: int, source_id: str, replies: list[Reply]) -> list[dict[str, Any]]:
    """The answers as they came. Very long ones are cut, and say so; the hash is always of the whole answer."""
    out = []
    for i, r in enumerate(replies, 1):
        kind = r.headers.get("content-type", "")
        end = "json" if "json" in kind else "html" if "html" in kind else "txt"
        name = f"{source_id}-{i}.{end}"
        try:
            folder(ctx, lookup_id).mkdir(parents=True, exist_ok=True)
            (folder(ctx, lookup_id) / name).write_bytes(r.body[:KEEP_RAW])
        except OSError as exc:
            raise JobError("The answers could not be saved. Is the disk full?") from exc
        out.append(
            {
                "file": name,
                "url": r.url,
                "sha256": hashlib.sha256(r.body).hexdigest(),
                "size": len(r.body),
                "cut": len(r.body) > KEEP_RAW,
            }
        )
    return out


# ---------------------------------------------------------------- what was asked before


def _dict(ctx: CaseContext, row: Lookup, full: bool) -> dict[str, Any]:
    job = _live.get((ctx.root, int(row.id or 0)))
    status = "stopped" if row.status == "running" and not job else row.status
    results = json.loads(row.results_json)
    out = {
        "id": row.id,
        "kind": row.kind,
        "target": row.target,
        "status": status,
        "created_at": row.created_at,
        "job": job,
    }
    if full:
        if status == "stopped":  # Trace was closed in the middle
            _skip(results)
        return {**out, **results}
    hits = sum(x["status"] == "found" for x in results.get("sources", []))
    return {
        **out,
        "answers": hits,
        "asked": len(results.get("sources", [])),
        "pages": len(results.get("username", {}).get("found", [])),
    }


def get(ctx: CaseContext, lookup_id: int) -> dict[str, Any]:
    with ctx.session() as s:
        row = s.get(Lookup, lookup_id)
    if row is None:
        raise LookUpError("This look-up no longer exists")
    return _dict(ctx, row, True)


def history(ctx: CaseContext, limit: int = 500) -> list[dict[str, Any]]:
    with ctx.session() as s:
        rows = s.exec(select(Lookup).order_by(col(Lookup.id).desc()).limit(limit)).all()
    return [_dict(ctx, r, False) for r in rows]


def delete(ctx: CaseContext, lookup_id: int) -> None:
    if (ctx.root, lookup_id) in _live:
        raise LookUpError("This look-up is still running. Stop it first")
    with ctx.audit.together() as (s, append):
        row = s.get(Lookup, lookup_id)
        if row is None:
            raise LookUpError("This look-up no longer exists")
        gone = {"kind": row.kind, "target": row.target, "asked_at": row.created_at}
        s.delete(row)
        s.flush()
        append("lookup.delete", "lookup", lookup_id, gone)
    box = folder(ctx, lookup_id)
    with suppress(OSError):
        for f in box.iterdir():
            f.unlink()
        box.rmdir()


# ---------------------------------------------------------------- as a text


def _fact_line(f: dict[str, Any], t: Words) -> str:
    said = ", ".join(x for x in (f.get("text", ""), f.get("country", "")) if x)
    say = t.known(f.get("say", ""))
    url = f.get("url", "")
    body = f"{said}. {say}" if said and say else said or say
    return f"{t(f['label'])}: {body}" + (f" ({url})" if url and url != said else "")


def told(row: dict[str, Any], t: Words) -> list[tuple[str, list[str]]]:
    """(source, lines) for a report or a text file."""
    out: list[tuple[str, list[str]]] = []
    if row.get("local"):
        out.append((t("Worked out on this PC"), [_fact_line(f, t) for f in row["local"]]))
    for x in row.get("sources", []):
        head = f"{x['service']} ({x['host']})" if x["host"] else x["service"]
        if x["status"] == "found":
            lines = [_fact_line(f, t) for f in x["facts"]]
        elif x["status"] == "nothing":
            lines = [t("Nothing found")]
        elif x["status"] == "failed":
            lines = [t("No answer: {0}", t.known(x["problem"]))]
        else:
            lines = [t("Not asked")]
        if x.get("time"):
            lines.append(t("Asked on {0}", x["time"]))
        if x.get("sha256"):
            lines.append(f"SHA-256: {x['sha256']}")
        out.append((head, lines))
    if box := row.get("username"):
        lines = [f"{f['name']}: {f['url']}" for f in box["found"]]
        over = box["status"] not in ("skipped", "failed")
        if box["status"] == "failed":
            lines.append(t("No answer: {0}", t.known(box.get("problem", ""))))
        elif not over and not box.get("done"):
            lines.append(t("Not asked"))
        else:
            if over and not lines:
                lines.append(t("Nothing found"))
            if not over:
                lines.append(t("Stopped after {0} of {1} websites", box["done"], box["asked"]))
            n = box["asked"] if over else box["done"]
            lines.append(t("{0} websites asked, {1} could not be judged", n, len(box.get("unsure", []))))
        if box["found"]:
            lines.append(t("A page with the same name can belong to somebody else."))
        out.append((WMN, lines))
    return out


def to_library(ctx: CaseContext, lookup_id: int) -> dict[str, Any]:
    """A readable report as an item of the library, so it can be pinned, tagged and hashed like everything else."""
    row = get(ctx, lookup_id)
    if row["status"] == "running":
        raise LookUpError("This look-up is still running. Stop it first")
    t = Words()
    text = [f"{t(KIND_NAMES.get(row['kind'], row['kind']))}: {row['target']}", t("Asked on {0}", row["created_at"]), ""]
    for name, lines in told(row, t):
        text += [name, *[f"  {x}" for x in lines], ""]
    safe = re.sub(r"[^\w.@+-]+", "_", row["target"])[:80].strip("._") or "target"
    name = f"Look-up {lookup_id} {safe}.txt"
    path = ctx.staging / f"lookup-{lookup_id}-{threading.get_ident()}.txt"
    try:
        path.write_text("\n".join(text), encoding="utf-8")
        report = import_items(
            ctx,
            [ImportItem(path, name, "")],
            source="lookup",
            source_ref=json.dumps({"lookup": lookup_id, "kind": row["kind"], "target": row["target"]}),
        )
    finally:
        path.unlink(missing_ok=True)
    if 0 not in report.ids:
        raise LookUpError("The report could not be saved")
    ctx.audit.log("lookup.save", "lookup", lookup_id, {"item": report.ids[0]})
    return {"id": report.ids[0], "name": name}
