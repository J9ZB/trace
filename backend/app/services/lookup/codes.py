"""QR codes and barcodes in a picture, read on this PC."""

from __future__ import annotations

from typing import Any

import cv2
import numpy as np

from app.services.lookup import detect


def _views(img: np.ndarray) -> list[np.ndarray]:
    """The picture as it is, then larger, clearer and turned into a negative: small and pale codes need it."""
    grey = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY) if img.ndim == 3 else img
    out = [img, grey]
    side = max(grey.shape)
    if side < 1600:
        out.append(cv2.resize(grey, None, fx=2, fy=2, interpolation=cv2.INTER_CUBIC))
    elif side > 2400:
        k = 1600 / side
        out.append(cv2.resize(grey, None, fx=k, fy=k, interpolation=cv2.INTER_AREA))
    out.append(cv2.createCLAHE(3.0, (8, 8)).apply(grey))
    out.append(cv2.adaptiveThreshold(grey, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY, 51, 8))
    out.append(cv2.bitwise_not(grey))
    return out


def read(data: bytes) -> list[dict[str, Any]]:
    """[{type, text, guesses}] of every code that could be read. Empty: none, or none that is sharp enough."""
    img = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR) if data else None
    if img is None:
        raise ValueError("This file is not a picture that can be read")
    if max(img.shape[:2]) > 5000:
        k = 5000 / max(img.shape[:2])
        img = cv2.resize(img, None, fx=k, fy=k, interpolation=cv2.INTER_AREA)
    found: dict[str, str] = {}
    qr, bars = cv2.QRCodeDetector(), cv2.barcode.BarcodeDetector()
    for v in _views(img):
        try:
            ok, texts, _, _ = qr.detectAndDecodeMulti(v)
            for x in texts if ok else ():
                if x:
                    found.setdefault(x, "QR code")
        except cv2.error:
            pass  # some sizes upset the finder; the next view is tried
        try:
            ok, texts, types, _ = bars.detectAndDecodeWithType(v)
            for x, kind in zip(texts, types, strict=True) if ok else ():
                if x:
                    found.setdefault(x, str(kind).replace("_", "-"))
        except (cv2.error, ValueError):
            pass
        if found:
            break
    return [{"type": kind, "text": x, "guesses": [{"kind": g.kind, "target": g.target} for g in detect.detect(x)[:2]]}
            for x, kind in found.items()]
