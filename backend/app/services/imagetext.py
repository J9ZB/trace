"""Text for pictures made with Pillow. Its built-in font has no Arabic, and without the optional Raqm library it neither
joins Arabic letters nor writes from right to left. Both are done here, with fonts that come with Windows."""

from __future__ import annotations

import os
import unicodedata
from functools import lru_cache
from pathlib import Path

from PIL import ImageFont

Font = ImageFont.FreeTypeFont | ImageFont.ImageFont
MIRROR = str.maketrans("()[]{}<>«»", ")(][}{><»«")
FORMS = ("isolated", "final", "initial", "medial")


@lru_cache(1)
def _forms() -> tuple[dict[str, dict[str, str]], dict[str, dict[str, str]]]:
    """letter → its joined shapes, and lam + alef → their ligatures, read from Unicode's own compatibility table."""
    one: dict[str, dict[str, str]] = {}
    two: dict[str, dict[str, str]] = {}
    for c in (*range(0xFB50, 0xFDFC), *range(0xFE70, 0xFEFD)):
        kind, *base = unicodedata.decomposition(chr(c)).split()[:4] or [""]
        kind = kind.strip("<>")
        if kind not in FORMS:
            continue
        text = "".join(chr(int(b, 16)) for b in base)
        if len(text) == 1:
            one.setdefault(text, {}).setdefault(kind, chr(c))
        elif len(text) == 2 and text[0] == "\u0644" and text[1] in "\u0622\u0623\u0625\u0627":
            two.setdefault(text, {}).setdefault(kind, chr(c))
    return one, two


def _clusters(text: str) -> list[str]:
    """Letters with the marks that belong to them."""
    out: list[str] = []
    for ch in text:
        if out and unicodedata.category(ch) == "Mn":
            out[-1] += ch
        elif unicodedata.category(ch) != "Cf" or ch == "\u200c":
            out.append(ch)
    return out


def _join(items: list[str]) -> list[str]:
    one, two = _forms()
    merged: list[str] = []
    for it in items:
        if merged and it[0] in "\u0622\u0623\u0625\u0627" and merged[-1][0] == "\u0644":
            merged[-1] = "\u0644" + it[0] + merged[-1][1:] + it[1:]
        else:
            merged.append(it)

    def shapes(it: str) -> dict[str, str]:
        return two.get(it[:2]) or one.get(it[0], {})

    def on(it: str) -> bool:  # joins to the next letter
        return it[0] == "\u0640" or "initial" in shapes(it)

    def back(it: str) -> bool:  # joins to the letter before
        return it[0] == "\u0640" or "final" in shapes(it)

    out = []
    for i, it in enumerate(merged):
        sh = shapes(it)
        before = i > 0 and on(merged[i - 1]) and back(it)
        after = i + 1 < len(merged) and on(it) and back(merged[i + 1])
        kind = "medial" if before and after else "final" if before else "initial" if after else "isolated"
        out.append(sh.get(kind, it[0]) + it[2 if it[:2] in two else 1:])
    return [o for o in out if o != "\u200c"]


def visual(text: str) -> str:
    """The characters in the order and shape in which they are drawn from left to right."""
    kinds = {unicodedata.bidirectional(c) for c in text}
    if not kinds & {"R", "AL"}:
        return text
    items = _join(_clusters(text))
    cls = [unicodedata.bidirectional(i[0]) for i in items]
    base = 1 if next((c for c in cls if c in ("L", "R", "AL")), "L") != "L" else 0
    level: list[int | None] = []
    strong = "R" if base else "L"
    for c in cls:
        if c in ("L", "R", "AL"):
            strong = "L" if c == "L" else "R"
            level.append(1 if strong == "R" else 2 * base)
        else:
            level.append((2 if strong == "R" else 2 * base) if c in ("EN", "AN") else None)
    # what stands between two parts of the same direction belongs to them, everything else follows the whole text
    i = 0
    while i < len(level):
        if level[i] is not None:
            i += 1
            continue
        j = i
        while j < len(level) and level[j] is None:
            j += 1
        left = level[i - 1] if i else base
        right = level[j] if j < len(level) else base
        assert left is not None and right is not None
        a, b = (1 if cls[i - 1] in ("EN", "AN") and left == 2 else left % 2) if i else base, right % 2
        if j < len(level) and cls[j] in ("EN", "AN") and right == 2:
            b = 1
        # a dot or colon inside a number stays inside it
        inside = i > 0 and j < len(level) and j - i == 1 and cls[i - 1] == cls[j] == "EN" and cls[i] in ("CS", "ES")
        for k in range(i, j):
            level[k] = left if inside else base if a != b else 1 if a else 2 * base
        i = j
    lv = [v or 0 for v in level]
    items = [it.translate(MIRROR) if v % 2 else it for it, v in zip(items, lv, strict=True)]
    for top in range(max(lv), 0, -1):
        i = 0
        while i < len(items):
            j = i
            while j < len(items) and lv[j] >= top:
                j += 1
            if j > i:
                items[i:j], lv[i:j] = items[i:j][::-1], lv[i:j][::-1]
            i = max(j, i + 1)
    return "".join(items)


@lru_cache(32)
def _font(file: str, size: int) -> Font | None:
    try:
        return ImageFont.truetype(str(Path(os.environ.get("SYSTEMROOT", "C:/Windows")) / "Fonts" / file), size)
    except OSError:
        return None


def label(text: str, size: int) -> tuple[str, Font]:
    """The text ready to draw, and a font that has its letters."""
    east = any("\u2e80" <= c <= "\u9fff" or "\uac00" <= c <= "\ud7a3" or "\uf900" <= c <= "\ufaff" for c in text)
    for file in (("msyh.ttc", "malgun.ttf") if east else ()) + ("segoeui.ttf", "arial.ttf", "DejaVuSans.ttf"):
        font = _font(file, size)
        if font:
            return visual(text), font
    return text, ImageFont.load_default(size)
