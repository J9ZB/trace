"""Arabic for what the server writes itself: reports, the bar in the browser and message boxes.

``arabic.json`` holds "texts", every message the server sends to the screens (which use the same file), "own", the
words that only stand in documents, and "plurals". English stays the key: t("Found {0} files", n).
"""

from __future__ import annotations

import json
import re
from functools import cache
from pathlib import Path
from typing import Any

from app.core import config

HOLE = re.compile(r"\{(\d+)\}")
RTL = re.compile("[\u0590-\u08ff]")
LATIN = re.compile("[A-Za-z0-9]")
FIRST = re.compile(r"[A-Za-z][A-Za-z'’-]*(?=[ :,.])")
DEGREES = re.compile(r"[-+±]?(?:\{\d+\}|\d[\d.,]*)°")
TOGETHER = "Found by what stands together: "
Pattern = tuple[re.Pattern[str], str, int]


@cache
def _book() -> dict[str, Any]:
    book: dict[str, Any] = json.loads(Path(__file__).with_name("arabic.json").read_text(encoding="utf-8"))
    # after an Arabic word the degree sign would stand on the wrong side of its number
    for part in ("texts", "own"):
        book[part] = {k: DEGREES.sub("\u2066\\g<0>\u2069", v) for k, v in book[part].items()}
    return book


@cache
def _patterns() -> dict[str, list[Pattern]]:
    """Sentences with blanks, by their first word; the one that says most is tried first."""
    out: dict[str, list[Pattern]] = {}
    for key, text in _book()["texts"].items():
        weight = len(re.sub("[^A-Za-z]", "", HOLE.sub("", key)))
        if not HOLE.search(key) or weight < 4:
            continue
        parts = HOLE.split(key)
        order = [int(p) for p in parts[1::2]]
        source = "".join("(.*?)" if i % 2 else re.escape(p) for i, p in enumerate(parts))
        said = HOLE.sub(lambda m, order=order: f"{{{order.index(int(m[1]))}}}", text)  # type: ignore[misc]
        word = FIRST.match(key)
        out.setdefault(word[0] if word else "", []).append((re.compile(source, re.S), said, weight))
    for found in out.values():
        found.sort(key=lambda p: -p[2])
    return out


def _exact(s: str) -> str | None:
    book = _book()
    return book["own"].get(s) or book["texts"].get(s)


def isolate(text: str) -> str:
    """Keeps "640×480" or "photo (1).jpg" whole inside an Arabic sentence."""
    if RTL.search(text) or "\u2066" in text or not LATIN.search(text) or text.isalnum():
        return text
    return f"\u2066{text}\u2069"


def _fill(text: str, args: list[str]) -> str:
    return HOLE.sub(lambda m: isolate(args[int(m[1])]), text)


def count(n: int, word: str) -> str:
    """The Arabic forms for 1, 2, 3 to 10 and 11 and up. ``word`` is the English word for one."""
    one, two, few, many, other = _book()["plurals"][word]
    if n in (1, 2):
        return str(one if n == 1 else two)
    rest = n % 100
    return f"{n:,} {few if 3 <= rest <= 10 else many if rest >= 11 else other}"


def _counted(s: str) -> str | None:
    if m := re.fullmatch(r"(\d[\d,]*) ([A-Za-z0-9][A-Za-z ]*)", s):
        word = m[2]
        for one in (word, word.removesuffix("s"), word.removesuffix("es"), re.sub("ies$", "y", word)):
            if one in _book()["plurals"]:
                return count(int(m[1].replace(",", "")), one)
    return None


def translate(s: str, depth: int = 0) -> str:
    """A sentence of the server in Arabic. Anything that is not a known sentence comes back as it is."""
    if exact := _exact(s):
        return exact
    if counted := _counted(s):
        return counted
    word = FIRST.match(s)
    for key in {word[0] if word else "": 0, "": 0}:
        for pattern, text, _ in _patterns().get(key, []):
            if m := pattern.fullmatch(s):
                return _fill(text, [translate(x, depth + 1) if depth < 2 else x for x in m.groups()])
    return (_sentences(s) if depth == 0 else None) or s


def _sentences(s: str) -> str | None:
    """Several messages in a row: each time as many sentences together as make a known message."""
    parts = re.split(r"(?<=[.!?]) ", s)
    said: list[str] = []
    i = 0
    while i < len(parts):
        for end in range(len(parts), i, -1):
            part = " ".join(parts[i:end])
            out = next((y for x in (part, part + " ") if (y := translate(x, 1)) != x), None)
            if out is not None:
                said.append(out.strip())
                i = end
                break
        else:
            return None
    return " ".join(said)


class Words:
    """What a document or a message is written in. English unless Arabic was chosen in Settings."""

    def __init__(self, language: str | None = None) -> None:
        self.language = language or config.load_settings().language
        self.rtl = self.language == "ar"

    def __call__(self, key: str, *args: Any) -> str:
        """A text of the source with its blanks filled in."""
        said = (_exact(key) or key) if self.rtl else key
        filled = [str(a) for a in args]
        return _fill(said, filled) if self.rtl else HOLE.sub(lambda m: filled[int(m[1])], key)

    def known(self, text: Any) -> Any:
        """A sentence that is ready made, such as the method of a stored result."""
        return translate(text) if self.rtl and isinstance(text, str) and text else text

    def way(self, how: str) -> str:
        """How a place was found: "searched for (decimal coordinates)". The screens do the same in how.ts."""
        ways = _book()["ways"]
        if not self.rtl or not how:
            return how
        for tail in (k.removeprefix("{0}") for k in ways if k.startswith("{0}")):
            if how.endswith(tail):
                return _fill(ways["{0}" + tail], [self.way(how.removesuffix(tail))])
        if how in ways:
            return str(ways[how])
        for key in (k for k in ways if "{0}" in k[1:]):
            if m := re.fullmatch(re.escape(key).replace(r"\{0\}", r"([^\s(]+)"), how):
                return _fill(ways[key], [m[1]])
        if (m := re.fullmatch(r"([^(]+) \((.+)\)", how)) and m[1] in ways:
            inside = self.way(m[2])
            return f"{ways[m[1]]} ({inside if inside != m[2] else isolate(m[2])})"
        if how.startswith(TOGETHER):
            things = how.removeprefix(TOGETHER).removesuffix(" (OpenStreetMap)").split(", ")
            return _fill(ways[TOGETHER + "[]"], ["، ".join(translate(x) for x in things)])
        return translate(how)

    def count(self, n: int, one: str, many: str | None = None) -> str:
        if self.rtl:
            return count(n, one)
        return f"{n:,} {one if n == 1 else many or one + 's'}"

    def time(self, text: str) -> str:
        """A date with a word after it: "2026-12-27 03:49:58 UTC (weak)" would be shown from the wrong end."""
        return isolate(text) if self.rtl else text

    def side(self, text: Any) -> str:
        """The direction attribute of a piece of the document, so a hash or a file name is not shown turned around."""
        s = str(text)
        return ' dir="ltr"' if self.rtl and not RTL.search(s) and LATIN.search(s) else ""
