"""What a source says, in a form every screen and report can show."""

from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any


@dataclass
class Fact:
    """``label`` is a word of Trace. ``text`` is what the source wrote and is never changed; ``say`` is a sentence of
    Trace and is translated. ``look`` and ``target``: this can be looked up next."""

    label: str
    text: str = ""
    say: str = ""
    url: str = ""
    look: str = ""
    target: str = ""
    lat: float | None = None
    lon: float | None = None
    country: str = ""
    picture: str = ""
    warn: bool = False

    def as_dict(self) -> dict[str, Any]:
        return {k: v for k, v in asdict(self).items() if not (v is None or v is False or v == "") or k == "label"}


def dig(d: Any, *path: Any) -> Any:
    """d["a"][0]["b"], or None where something is missing: answers of other people's servers lose fields."""
    for p in path:
        try:
            d = d[p]
        except (KeyError, IndexError, TypeError):
            return None
    return d


def line(v: Any, n: int = 400) -> str:
    """One line of somebody else's text, not longer than ``n`` and without signs that turn the writing around."""
    if v is None or isinstance(v, (dict, list)):
        return ""
    out = " ".join("".join(c for c in str(v) if c.isprintable() or c.isspace()).split())
    return out if len(out) <= n else out[:n - 1] + "…"


def web(v: Any) -> str:
    """A link that is safe to click."""
    s = line(v, 2000)
    return s if s.lower().startswith(("https://", "http://")) else ""
