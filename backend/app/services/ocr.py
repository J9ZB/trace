"""OCR with Tesseract 5 (SPEC §8).

Language data is looked up in the project's ``tools/tessdata`` (filled by scripts/get-models.ps1), then the
Tesseract install's own ``tessdata``. Pixels are read exactly as stored, so word boxes line up with what the
viewer shows. Small images are enlarged 2x before OCR (Tesseract wants ~30 px letters); boxes are mapped back.
"""

from __future__ import annotations

import os
import threading
from pathlib import Path
from typing import Any

import cv2
import numpy as np

from app.core import config
from app.services import prereqs

OCR_VERSION = 1
ROOT = Path(__file__).resolve().parents[3]
_lock = threading.Lock()


class OcrUnavailable(Exception):
    pass


def tessdata_dirs() -> list[Path]:
    out: list[Path] = []
    env = os.environ.get("TRACE_TESSDATA")
    if env:
        out.append(Path(env))
    out.append(ROOT / "tools" / "tessdata")
    exe = prereqs.find_tool("tesseract")
    if exe:
        out.append(Path(exe).parent / "tessdata")
    return [p for p in out if p.is_dir()]


def available_languages() -> dict[str, str]:
    """language code -> folder its .traineddata comes from (first folder wins)."""
    langs: dict[str, str] = {}
    for d in tessdata_dirs():
        for f in sorted(d.glob("*.traineddata")):
            if f.stem != "osd":
                langs.setdefault(f.stem, str(d))
    return langs


def resolve(languages: list[str] | None = None) -> tuple[str, str, str]:
    """(tesseract exe, tessdata dir, "eng+ara") for the wanted languages. All languages must come from one folder
    because Tesseract takes a single --tessdata-dir; the project folder holds eng+osd+ara for that reason."""
    exe = prereqs.find_tool("tesseract")
    if not exe:
        raise OcrUnavailable("Tesseract is not installed. Settings → External tools shows how to install it.")
    want = languages or config.load_settings().ocr_languages
    have = available_languages()
    missing = [lang for lang in want if lang not in have]
    if missing:
        raise OcrUnavailable(f"OCR language data missing: {', '.join(missing)}. Run scripts\\get-models.ps1.")
    for d in tessdata_dirs():
        if all((d / f"{lang}.traineddata").exists() for lang in want):
            return exe, str(d), "+".join(want)
    raise OcrUnavailable("The chosen OCR languages are in different tessdata folders. Run scripts\\get-models.ps1.")


def tesseract_version() -> str:
    try:
        import pytesseract

        exe = prereqs.find_tool("tesseract")
        if exe:
            pytesseract.pytesseract.tesseract_cmd = exe
        return str(pytesseract.get_tesseract_version())
    except Exception:  # noqa: BLE001
        return ""


SCALES = (1.0, 2.0, 0.5)
_BIDI = dict.fromkeys([0x200E, 0x200F, *range(0x202A, 0x202F), *range(0x2066, 0x206A)])  # bidi marks


def _score(words: list[dict[str, Any]]) -> float:
    """How much confident text a pass read: summed confidence of words Tesseract is at least 50% sure of."""
    return sum(w["conf"] * len(w["text"]) for w in words if w["conf"] >= 50)


def _pass(gray: np.ndarray, scale: float, exe: str, tessdata: str, lang: str) -> list[dict[str, Any]]:
    import pytesseract

    if scale != 1.0:
        interp = cv2.INTER_CUBIC if scale > 1 else cv2.INTER_AREA
        gray = cv2.resize(gray, None, fx=scale, fy=scale, interpolation=interp)
    with _lock:  # pytesseract's command path and TESSDATA_PREFIX are process-wide
        pytesseract.pytesseract.tesseract_cmd = exe
        os.environ["TESSDATA_PREFIX"] = tessdata
        data = pytesseract.image_to_data(gray, lang=lang, config="--psm 3 --oem 1",
                                         output_type=pytesseract.Output.DICT)
    words: list[dict[str, Any]] = []
    for i, raw in enumerate(data["text"]):
        txt = (raw or "").translate(_BIDI).strip()
        conf = float(data["conf"][i])
        if not txt or conf < 0:
            continue
        words.append({
            "x": round(data["left"][i] / scale, 1), "y": round(data["top"][i] / scale, 1),
            "w": round(data["width"][i] / scale, 1), "h": round(data["height"][i] / scale, 1),
            "text": txt, "conf": round(conf, 1),
            "key": (int(data["block_num"][i]), int(data["par_num"][i]), int(data["line_num"][i])),
        })
    return words


def read_text(rgb: np.ndarray, languages: list[str] | None = None) -> dict[str, Any]:
    """OCR one image. Tesseract reads best when letters are roughly 20-50 px tall, and the size of text in a photo
    is unknown, so the image is read at 1x and, when that finds little, also at 2x and 0.5x; the pass with the
    most confident text wins. Returns text (one line per OCR line), word boxes in source pixels, mean confidence,
    and the scale used."""
    exe, tessdata, lang = resolve(languages)
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    best: tuple[float, float, list[dict[str, Any]]] | None = None
    for scale in SCALES:
        if scale > 1 and max(gray.shape[:2]) * scale > 4000:
            continue
        if scale < 1 and min(gray.shape[:2]) * scale < 100:
            continue
        words = _pass(gray, scale, exe, tessdata, lang)
        sc = _score(words)
        if best is None or sc > best[0]:
            best = (sc, scale, words)
        good = [w for w in words if w["conf"] >= 50]
        if good and sum(w["conf"] for w in good) / len(good) >= 85 and len(good) >= 0.8 * len(words):
            break  # a clean read at this scale; no need to try others
    assert best is not None
    _sc, scale, words = best
    order: list[tuple[int, int, int]] = []
    lines: dict[tuple[int, int, int], list[str]] = {}
    for w in words:
        key = w.pop("key")
        if key not in lines:
            lines[key] = []
            order.append(key)
        lines[key].append(w["text"])
        w["line"] = order.index(key)
    text = "\n".join(" ".join(lines[k]) for k in order)
    conf = round(sum(w["conf"] for w in words) / len(words), 1) if words else 0.0
    return {"text": text, "boxes": words, "confidence": conf, "lang": lang, "scale": scale,
            "width": int(rgb.shape[1]), "height": int(rgb.shape[0])}
