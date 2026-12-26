"""Where the parts that come with Trace are: next to the source code, or inside the packaged program."""

from __future__ import annotations

import sys
from pathlib import Path

PACKAGED = bool(getattr(sys, "frozen", False))
CODE = Path(__file__).resolve().parents[1]  # the "app" folder; the packaged program keeps its data files there too
BUNDLE = Path(getattr(sys, "_MEIPASS", CODE.parents[1]))


def places(relative: str) -> list[Path]:
    """Everywhere that has it. The big models may lie next to the program and the small one inside it."""
    return [p / relative for p in _places() if (p / relative).exists()]


def _places() -> list[Path]:
    if not PACKAGED:
        return [BUNDLE]
    exe = Path(sys.executable).resolve().parent
    # built with scripts/build.ps1 the program sits in <project>/dist/Trace and may use the project's big models
    return [BUNDLE, exe, *([exe.parents[1]] if exe.parent.name == "dist" else [])]


def find(relative: str) -> Path:
    """The first place that has it; when none has, where it belongs."""
    places = _places()
    return next((p / relative for p in places if (p / relative).exists()), places[-1] / relative)
