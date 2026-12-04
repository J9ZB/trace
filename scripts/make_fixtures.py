"""Generate synthetic test fixtures. Never use real people's media.

Usage:
    .venv\\Scripts\\python scripts\\make_fixtures.py [out_dir]     (default: fixtures/)

Phase 0 set ("basic"): 20 small files of mixed kinds, all generated from code and deterministic.
Later phases add more sets (EXIF/GPS images, videos, near-duplicates, audio with hum...).
"""

from __future__ import annotations

import io
import json
import math
import sys
import wave
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw


def _pattern_image(seed: int, size: tuple[int, int] = (320, 240)) -> Image.Image:
    rng = np.random.default_rng(seed)
    w, h = size
    y, x = np.mgrid[0:h, 0:w]
    r = (np.sin(x / (8 + seed)) * 127 + 128).astype(np.uint8)
    g = (np.cos(y / (6 + seed % 5)) * 127 + 128).astype(np.uint8)
    b = ((x + y + seed * 17) % 256).astype(np.uint8)
    arr = np.dstack([r, g, b])
    img = Image.fromarray(arr, "RGB")
    d = ImageDraw.Draw(img)
    box = max(4, min(w, h) // 4)
    for _ in range(4):
        x0, y0 = int(rng.integers(0, w - box)), int(rng.integers(0, h - box))
        d.rectangle([x0, y0, x0 + int(rng.integers(box // 2, box + 1)), y0 + int(rng.integers(box // 2, box + 1))],
                    fill=tuple(int(v) for v in rng.integers(0, 255, 3)))
    d.text((8, 8), f"FIXTURE {seed}", fill=(255, 255, 255))
    return img


def _wav_bytes(freq: float, seconds: float = 1.0, rate: int = 16000) -> bytes:
    t = np.arange(int(seconds * rate)) / rate
    sig = (0.4 * np.sin(2 * math.pi * freq * t) * 32767).astype("<i2")
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(sig.tobytes())
    return buf.getvalue()


def _pdf_bytes(text: str) -> bytes:
    content = f"BT /F1 18 Tf 72 720 Td ({text}) Tj ET".encode()
    objs = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R "
        b"/Resources << /Font << /F1 5 0 R >> >> >>",
        b"<< /Length " + str(len(content)).encode() + b" >>\nstream\n" + content + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    out = io.BytesIO()
    out.write(b"%PDF-1.4\n")
    offsets = []
    for i, o in enumerate(objs, 1):
        offsets.append(out.tell())
        out.write(f"{i} 0 obj\n".encode() + o + b"\nendobj\n")
    xref = out.tell()
    out.write(f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode())
    for off in offsets:
        out.write(f"{off:010d} 00000 n \n".encode())
    out.write(f"trailer << /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode())
    return out.getvalue()


def _save(img: Image.Image, fmt: str, **kw: object) -> bytes:
    buf = io.BytesIO()
    img.save(buf, fmt, **kw)
    return buf.getvalue()


def make_basic(out: Path) -> list[Path]:
    """20 deterministic files. Some have misleading extensions to exercise magic-byte detection."""
    out.mkdir(parents=True, exist_ok=True)
    files: dict[str, bytes] = {}
    for i in range(5):
        files[f"photo_{i:02d}.jpg"] = _save(_pattern_image(i), "JPEG", quality=85)
    for i in range(4):
        files[f"screenshot_{i:02d}.png"] = _save(_pattern_image(10 + i, (200, 300)), "PNG")
    files["anim_0.gif"] = _save(_pattern_image(20, (64, 64)).convert("P"), "GIF")
    files["sticker.webp"] = _save(_pattern_image(30, (128, 128)), "WEBP", quality=80)
    files["scan.bmp"] = _save(_pattern_image(31, (96, 64)), "BMP")
    for i, f in enumerate((50.0, 440.0, 1000.0)):
        files[f"tone_{int(f)}hz.wav"] = _wav_bytes(f, 0.5 + i * 0.25)
    files["statement.pdf"] = _pdf_bytes("Synthetic fixture document")
    files["notes.txt"] = b"Synthetic notes for Trace fixtures.\nLine two.\n"
    files["post.json"] = json.dumps({"text": "synthetic post", "timestamp": 1700000000}).encode()
    files["cube.obj"] = b"o cube\nv 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nf 1 2 3\nf 1 3 4\n"
    # misleading extension: a PNG named .jpg must be detected as PNG
    files["renamed_really_png.jpg"] = _save(_pattern_image(40, (50, 50)), "PNG")
    paths = []
    for name, data in sorted(files.items()):
        p = out / name
        p.write_bytes(data)
        paths.append(p)
    assert len(paths) == 20
    return paths


def main() -> None:
    out = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parents[1] / "fixtures"
    paths = make_basic(out / "basic")
    print(f"Wrote {len(paths)} files to {out / 'basic'}")


if __name__ == "__main__":
    main()
