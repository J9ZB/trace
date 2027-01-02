"""On which websites does a page with this username exist? (SPEC §26)

The list of websites is WhatsMyName (CC BY-SA 4.0). One question per website, and only the existence of the page is
kept: no names, pictures or texts of it. A page counts only when both the code and the text of the answer fit, because
many websites answer "200 OK" for everybody. Trace says who it is: the list knows websites that only answer a browser,
and those count as "could not tell", with a link to open by hand.
"""

from __future__ import annotations

import json
import os
import re
import tempfile
import threading
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlsplit

from app.core.config import app_home
from app.services.lookup.facts import web
from app.services.lookup.net import AskError, fetch, join

LIST = "https://raw.githubusercontent.com/WebBreacher/WhatsMyName/main/wmn-data.json"
WEEK = 7 * 86400
AT_ONCE = 24
# private matters of a person: only asked when the user ticks them
SENSITIVE = {"xx NSFW xx": "adult", "dating": "dating", "health": "health", "political": "political"}


NOT_A_PAGE = {"HudsonRock"}  # answers about infected PCs, not about a page with this name


@dataclass(frozen=True)
class Site:
    name: str
    cat: str
    ask: str
    page: str
    e_code: int
    e_string: str
    m_code: int
    m_string: str
    body: str
    headers: tuple[tuple[str, str], ...]
    strip: str


def _read(raw: bytes) -> tuple[list[Site], int]:
    d = json.loads(raw)
    out: list[Site] = []
    blocked = 0
    for x in d["sites"]:
        if x.get("valid") is False:
            continue
        if set(x.get("protection") or []) - {"user-agent"} or x["name"] in NOT_A_PAGE:
            blocked += 1
            continue
        url = str(x["uri_check"])
        if not url.startswith(("https://", "http://")) or not x.get("e_string"):
            continue
        out.append(
            Site(
                str(x["name"]),
                str(x.get("cat") or "misc"),
                url,
                str(x.get("uri_pretty") or url),
                int(x["e_code"]),
                str(x["e_string"]),
                int(x.get("m_code") or 0),
                str(x.get("m_string") or ""),
                str(x.get("post_body") or ""),
                tuple((str(k), str(v)) for k, v in (x.get("headers") or {}).items() if k.lower() != "user-agent"),
                str(x.get("strip_bad_char") or ""),
            )
        )
    return out, blocked


_lock = threading.Lock()


def _file() -> Path:
    return app_home() / "cache" / "whatsmyname.json"


def sites() -> tuple[list[Site], int]:
    """The list, fetched once a week. Without internet the last one is used."""
    with _lock:
        f = _file()
        if not f.is_file() or time.time() - f.stat().st_mtime > WEEK:
            try:
                r = fetch(LIST, timeout=30)
                if r.status != 200:
                    raise AskError("The list of websites could not be downloaded")
                if len(_read(r.body)[0]) < 1:
                    raise ValueError
                f.parent.mkdir(parents=True, exist_ok=True)
                fd, tmp = tempfile.mkstemp(dir=f.parent)
                with os.fdopen(fd, "wb") as h:
                    h.write(r.body)
                os.replace(tmp, f)
            except (AskError, KeyError, ValueError, TypeError) as exc:
                if not f.is_file():
                    raise AskError("The list of websites could not be downloaded") from exc
        try:
            return _read(f.read_bytes())
        except (KeyError, ValueError, TypeError) as exc:
            f.unlink(missing_ok=True)
            raise AskError("The list of websites could not be downloaded") from exc


def choose(extra: tuple[str, ...]) -> tuple[list[Site], int, int]:
    """(what is asked, how many block such questions, how many are left out because nobody ticked them)"""
    every, blocked = sites()
    mine = [s for s in every if SENSITIVE.get(s.cat) is None or SENSITIVE[s.cat] in extra]
    return mine, blocked, len(every) - len(mine)


def check(s: Site, name: str, stop: Callable[[], None] = lambda: None) -> tuple[str, str]:
    """("found" | "no" | "unknown", address of the page)"""
    asked = "".join(c for c in name if c not in s.strip)
    url = s.ask.replace("{account}", quote(asked, safe=""))
    page = s.page.replace("{account}", quote(asked, safe=""))
    headers = dict(s.headers)
    headers.setdefault("Accept", "*/*")
    body = s.body.replace("{account}", json.dumps(asked)[1:-1]).encode() if s.body else None
    if body and not any(k.lower() == "content-type" for k in headers):
        headers["Content-Type"] = "application/json" if body[:1] in b"{[" else "application/x-www-form-urlencoded"
    how: dict[str, Any] = {
        "headers": headers,
        "timeout": 10,
        "limit": 2 << 20,
        "cut": True,
        "follow": False,
        "public_only": True,
        "stop": stop,
    }
    try:
        r = fetch(url, body=body, **how)
        if r.status in (301, 302, 307, 308) and r.status not in (s.e_code, s.m_code) and not body:
            there = join(url, r.headers.get("location", ""))  # the same page at its new address
            same = urlsplit(there).netloc.removeprefix("www.") == urlsplit(url).netloc.removeprefix("www.")
            if same and asked.casefold() in there.casefold():
                r = fetch(there, **how)
    except AskError:
        return "unknown", page
    text = r.text()
    yes = r.status == s.e_code and s.e_string in text
    no = r.status == s.m_code and bool(s.m_string) and s.m_string in text
    if yes and not no:
        return "found", page
    if (
        no
        or (s.m_code and s.m_code != s.e_code and r.status == s.m_code)
        or (r.status == s.e_code == 200 and not s.m_string and not yes)
    ):
        return "no", page
    return "unknown", page


def variants(name: str) -> list[str]:
    """Other ways people write the same name."""
    words = [w for w in re.split(r"[._\-]+", name) if w]
    bare = re.sub(r"\d+$", "", name)
    out = [
        "".join(words),
        "_".join(words),
        ".".join(words),
        "-".join(words),
        f"{name}1",
        f"_{name}",
        f"{name}_",
        f"real{name}",
        f"the{name}",
        f"{name}official",
    ]
    if bare and bare != name and len(bare) > 2:
        out.insert(0, bare)
    return [x for x in dict.fromkeys(out) if x != name][:10]


def run(
    name: str, extra: tuple[str, ...], stop: Callable[[], None], tell: Callable[[dict[str, Any]], None]
) -> dict[str, Any]:
    """Asks every website once. ``tell`` gets the same after every answer, as far as it is known."""
    mine, blocked, left_out = choose(extra)
    found: list[dict[str, str]] = []
    unsure: list[dict[str, str]] = []
    no = 0

    def known(done: int) -> dict[str, Any]:
        a, b = (sorted(rows, key=lambda x: (x["category"], x["name"].lower())) for rows in (found, unsure))
        return {"found": a, "unsure": b, "done": done, "asked": len(mine), "no": no, "blocked": blocked,
                "left_out": left_out}

    tell(known(0))
    with ThreadPoolExecutor(AT_ONCE) as pool:
        jobs = {pool.submit(check, s, name, stop): s for s in mine}
        try:
            for i, f in enumerate(as_completed(jobs), 1):
                stop()
                what, page = f.result()
                s = jobs[f]
                if what == "no":
                    no += 1
                else:
                    (found if what == "found" else unsure).append({"name": s.name, "category": s.cat, "url": web(page)})
                tell(known(i))
        except BaseException:
            pool.shutdown(wait=False, cancel_futures=True)
            raise
    return known(len(mine))


__all__ = ["check", "choose", "run", "sites", "variants"]
