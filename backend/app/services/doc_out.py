"""Writes the same content as Markdown and as PDF, with the pictures as files next to the Markdown.

Nothing reaches the disk before ``finish``: a write-up that fails or is cancelled leaves no loose files behind.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import html
import io
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from datetime import datetime
from typing import Any

from PIL import Image

from app.core.arabic import Words
from app.core.case import CaseContext
from app.services import enhance
from app.services.audio_export import CSS, Table, _html_table, _md, _md_table, document, right_to_left
from app.services.pdf import html_to_pdf

STYLE = CSS + """.pic{width:auto;height:auto;max-width:100%;max-height:85mm;display:block;margin:4pt 0}
.wide{max-height:150mm}
.clue{break-inside:avoid;margin:10pt 0}
.answer{border:1.5pt solid #8f1020;padding:6pt 10pt;margin:10pt 0;break-inside:avoid}
.w,th{overflow-wrap:normal}
h3{font-size:12pt;margin:12pt 0 3pt;break-after:avoid}"""


def utc(stamp: str) -> str:
    return datetime.fromisoformat(stamp.replace("Z", "+00:00")).strftime("%Y-%m-%d %H:%M:%S UTC")


def png_bytes(data: str) -> bytes:
    """A PNG sent by the page. Raises ValueError when it is not a whole picture."""
    try:
        raw = base64.b64decode(data.split(",", 1)[-1], validate=True)
        with Image.open(io.BytesIO(raw)) as im:
            if im.format != "PNG":
                raise ValueError("not a PNG")
            im.load()
    except (binascii.Error, ValueError, OSError, SyntaxError, Image.DecompressionBombError) as exc:
        raise ValueError("The picture is damaged") from exc
    return raw


def jpeg(img: Any, size: int = 1400) -> bytes:
    buf = io.BytesIO()
    Image.fromarray(enhance.thumbnail(img, size)).convert("RGB").save(buf, "JPEG", quality=88)
    return buf.getvalue()


class DocOut:
    def __init__(self, ctx: CaseContext, base: str, action: str, url: str, details: dict[str, Any]) -> None:
        self.ctx, self.base, self.action, self.url, self.details = ctx, base, action, url, details
        self.t = Words()
        self.md: list[str] = []
        self.h: list[str] = []
        self.waiting: list[tuple[str, bytes]] = []

    def file(self, tail: str, data: bytes) -> str:
        name = f"{self.base}{tail}"
        self.waiting.append((name, data))
        return name

    def head(self, level: int, text: str) -> None:
        self.md += [f"{'#' * level} {_md(text)}", ""]
        self.h.append(f"<h{level}{self.t.side(text)}>{html.escape(text)}</h{level}>")

    def text(self, text: str, label: str = "") -> None:
        if not text:
            return
        label = self.t(label) if label else ""
        lines = [x for x in text.splitlines() if x.strip()]
        self.md += [(f"**{label}:** " if label else "") + "  \n".join(_md(x) for x in lines), ""]
        shown = "<br>".join(f"<span{self.t.side(x)}>{html.escape(x)}</span>" for x in lines)
        self.h.append(f"<p>{f'<b>{label}:</b> ' if label else ''}{shown}</p>")

    def table(self, t: Table, whole: tuple[int, ...] = ()) -> None:
        """``whole``: columns whose words are never cut in two, such as dates and sizes."""
        t = ([self.t(c) if c else "" for c in t[0]], t[1])
        self.md += [*_md_table(t), ""]
        self.h.append(_html_table(t, whole, self.t))

    @contextmanager
    def together(self) -> Iterator[None]:
        """What is written inside stays on one page of the PDF when it fits on one."""
        self.h.append("<div class='clue'>")
        yield
        self.h.append("</div>")

    def picture(self, tail: str, data: bytes, alt: str, wide: bool = False, shown: bytes | None = None) -> None:
        self.link_picture(self.file(tail, data), data, alt, wide, shown)

    def link_picture(self, name: str, data: bytes, alt: str, wide: bool = False, shown: bytes | None = None) -> None:
        """``shown``: a smaller JPEG for the PDF; the Markdown always points at the file itself."""
        kind = "jpeg" if shown or name.endswith("jpg") else "png"
        self.md += [f"![{_md(alt)}]({name})", ""]
        self.h.append(f"<img class='pic{' wide' if wide else ''}' "
                      f"src='data:image/{kind};base64,{base64.b64encode(shown or data).decode()}'>")

    def page(self, title: str) -> str:
        return document(title, STYLE, "".join(self.h), self.t)

    def finish(self, title: str, check: Callable[[], None] | None = None) -> list[dict[str, Any]]:
        """Makes the PDF, then writes everything: PDF, Markdown, pictures and tables."""
        pdf = html_to_pdf(self.page(title))
        if check:
            check()  # the last moment to stop: nothing has been written yet
        md = right_to_left("\n".join(self.md).rstrip() + "\n", self.t).encode()
        self.ctx.exports.mkdir(parents=True, exist_ok=True)
        out = []
        for name, data in [(f"{self.base}.pdf", pdf), (f"{self.base}.md", md), *self.waiting]:
            (self.ctx.exports / name).write_bytes(data)
            sha = hashlib.sha256(data).hexdigest()
            self.ctx.audit.log(self.action, "export", name, {**self.details, "sha256": sha, "size": len(data)})
            out.append({"name": name, "sha256": sha, "size": len(data), "url": f"{self.url}{name}"})
        return out
