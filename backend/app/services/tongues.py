"""Which language are these words in? Offline, with py3langid (SPEC §23).

The model compares groups of letters with 140 languages. One word is often not enough, so several languages come back
with their share, and only those that some country really writes.
"""

from __future__ import annotations

import re
from functools import lru_cache
from typing import Any

METHOD = "py3langid 0.4, letter groups of 140 languages"
SHORTEST = 3  # letters
SHORT = 25
# Spoken forms that are written like the main language, and codes the country table names differently.
SAME = {"ary": "ar", "arz": "ar", "nb": "no", "nn": "no", "arb": "ar", "pes": "fa", "cmn": "zh",
        "grc": "el", "tl": "fil"}
# Languages of books and of the net, not of streets.
NOT_ON_STREETS = frozenset(("la", "eo", "vo", "ia", "ie", "io", "jbo"))


class TongueError(ValueError):
    pass


@lru_cache(maxsize=1)
def _model() -> Any:
    from py3langid.langid import MODEL_DIR, MODEL_FILE, LanguageIdentifier

    return LanguageIdentifier.from_modelpath(MODEL_DIR / MODEL_FILE, norm_probs=True)


def guess(text: str) -> list[tuple[str, float]]:
    """Languages with their part of 1, the likeliest first."""
    words = " ".join(re.sub(r"https?://\S+|www\.\S+|[@#]\S+|\d+", " ", text).split())[:3000]
    if words.isupper():  # signs are often written in capitals, the model learned from running text
        words = words.lower()
    share: dict[str, float] = {}
    for code, p in _model().rank(words):
        code = SAME.get(code, code)
        if code not in NOT_ON_STREETS:
            share[code] = share.get(code, 0.0) + float(p)
    total = sum(share.values()) or 1.0
    return sorted(((c, p / total) for c, p in share.items()), key=lambda x: -x[1])


def letters(text: str) -> int:
    return sum(c.isalpha() for c in text)


def read(text: str) -> dict[str, Any]:
    n = letters(text)
    if n < SHORTEST:
        raise TongueError("Type at least one word from the sign")
    best = [{"code": c, "share": round(p, 4)} for c, p in guess(text)[:6] if p >= 0.02]
    return {"languages": best, "short": n < SHORT, "method": METHOD}
