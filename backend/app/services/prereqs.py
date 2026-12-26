"""Locate and test external tools (ffmpeg, ffprobe, ExifTool, Tesseract, Playwright Chromium)."""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any

from app.core import config, paths

CREATE_NO_WINDOW = 0x08000000 if os.name == "nt" else 0

TOOLS: dict[str, dict[str, Any]] = {
    "ffmpeg": {"args": ["-version"], "phase": 1, "winget": "Gyan.FFmpeg",
               "purpose": "Video/audio decoding, frame extraction"},
    "ffprobe": {"args": ["-version"], "phase": 1, "winget": "Gyan.FFmpeg",
                "purpose": "Video/audio metadata"},
    "exiftool": {"args": ["-ver"], "phase": 1, "winget": "OliverBetz.ExifTool",
                 "purpose": "Image/video metadata (EXIF, XMP, QuickTime)"},
    "tesseract": {"args": ["--version"], "phase": 5, "winget": "UB-Mannheim.TesseractOCR",
                  "purpose": "OCR (Texts screen)"},
}


def _known_locations(name: str) -> list[Path]:
    local = Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData" / "Local"))
    pf = [Path(os.environ.get(v, "")) for v in ("ProgramFiles", "ProgramFiles(x86)") if os.environ.get(v)]
    exe = f"{name}.exe"
    out: list[Path] = []
    if name == "tesseract":
        out += [p / "Tesseract-OCR" / exe for p in pf]
        out.append(local / "Programs" / "Tesseract-OCR" / exe)
    if name == "exiftool":
        out += [local / "Programs" / "ExifTool" / "ExifTool.exe"] + [p / "ExifTool" / "ExifTool.exe" for p in pf]
    if name in ("ffmpeg", "ffprobe"):
        pkgs = local / "Microsoft" / "WinGet" / "Packages"
        if pkgs.exists():
            out += sorted(pkgs.glob(f"Gyan.FFmpeg*/*/bin/{exe}"))
        out.append(local / "Microsoft" / "WinGet" / "Links" / exe)
    return out


def find_tool(name: str) -> str | None:
    configured = getattr(config.load_settings().tool_paths, name, "")
    if configured and Path(configured).is_file():
        return configured
    found = shutil.which(name)
    if found:
        return found
    for p in _known_locations(name):
        if p.is_file():
            return str(p)
    return None


def test_tool(name: str, path: str | None = None) -> dict[str, Any]:
    spec = TOOLS[name]
    exe = path or find_tool(name)
    info: dict[str, Any] = {"name": name, "purpose": spec["purpose"], "needed_from_phase": spec["phase"],
                            "install": f"winget install -e --id {spec['winget']}", "path": exe,
                            "ok": False, "version": None, "error": None}
    if not exe:
        info["error"] = "Not found"
        return info
    try:
        proc = subprocess.run([exe, *spec["args"]], capture_output=True, text=True, timeout=15,
                              creationflags=CREATE_NO_WINDOW)
        text = (proc.stdout or proc.stderr).strip()
        first = text.splitlines()[0] if text else ""
        m = re.search(r"\d+(\.\d+)+", first)
        info["version"] = m.group(0) if m else first[:60]
        info["ok"] = proc.returncode == 0
        if name == "tesseract" and info["ok"]:
            langs = subprocess.run([exe, "--list-langs"], capture_output=True, text=True, timeout=15,
                                   creationflags=CREATE_NO_WINDOW)
            info["languages"] = [ln.strip() for ln in langs.stdout.splitlines()[1:] if ln.strip()]
        if not info["ok"]:
            info["error"] = first or f"exit code {proc.returncode}"
    except (OSError, subprocess.TimeoutExpired) as exc:
        info["error"] = str(exc)
    return info


def _edge() -> str | None:
    for v in ("ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"):
        p = Path(os.environ.get(v) or "?") / "Microsoft" / "Edge" / "Application" / "msedge.exe"
        if p.is_file():
            return str(p)
    return None


def playwright_chromium() -> dict[str, Any]:
    base = Path(os.environ.get("PLAYWRIGHT_BROWSERS_PATH") or
                Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData" / "Local")) / "ms-playwright")
    found = sorted(base.glob("chromium-*")) if base.exists() else []
    if not found and (edge := _edge()):
        return {"name": "playwright-chromium", "purpose": "Web page capture, PDF files", "needed_from_phase": 2,
                "install": "", "path": edge, "ok": True, "version": "Microsoft Edge", "error": None}
    return {"name": "playwright-chromium", "purpose": "Web page capture, PDF files", "needed_from_phase": 2,
            "install": ".venv\\Scripts\\python -m playwright install chromium",
            "path": str(found[-1]) if found else None, "ok": bool(found),
            "version": found[-1].name.split("-", 1)[1] if found else None,
            "error": None if found else "Not installed"}


def ytdlp() -> dict[str, Any]:
    try:
        from yt_dlp.version import __version__ as v
    except ImportError:
        v = None
    return {"name": "yt-dlp", "purpose": "Optional media download in URL capture (public content only)",
            "needed_from_phase": 2, "install": ".venv\\Scripts\\python -m pip install yt-dlp",
            "path": "python package" if v else None, "ok": bool(v), "version": v,
            "error": None if v else "Not installed"}


def check_all() -> dict[str, Any]:
    py_ok = sys.version_info >= (3, 12)
    if paths.PACKAGED:  # Python and yt-dlp are inside the program: nothing to install or to miss
        items = [*(test_tool(n) for n in TOOLS), playwright_chromium()]
        return {"items": items, "all_ok": all(i["ok"] for i in items)}
    items = [{"name": "python", "purpose": "Backend runtime", "needed_from_phase": 0,
              "install": "winget install -e --id Python.Python.3.12", "path": sys.executable, "ok": py_ok,
              "version": ".".join(map(str, sys.version_info[:3])),
              "error": None if py_ok else "Python 3.12+ required"}]
    items += [test_tool(n) for n in TOOLS]
    items.append(playwright_chromium())
    items.append(ytdlp())
    return {"items": items, "all_ok": all(i["ok"] for i in items)}
