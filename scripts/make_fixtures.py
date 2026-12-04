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


# ---------------------------------------------------------------------------------------------
# Phase 1 set: metadata, near-duplicates, video, audio with mains hum.
# A manifest.json next to the files records the ground truth the tests check against.
# ---------------------------------------------------------------------------------------------


def _scene(seed: int, size: tuple[int, int] = (640, 480)) -> Image.Image:
    """Natural-looking synthetic scene: smooth random field + a few shapes. Different seeds give
    perceptually different images (large pHash distance)."""
    rng = np.random.default_rng(1000 + seed)
    w, h = size
    small = rng.random((6, 8, 3))
    base = Image.fromarray((small * 255).astype(np.uint8), "RGB").resize((w, h), Image.Resampling.BICUBIC)
    d = ImageDraw.Draw(base)
    for _ in range(6):
        x0, y0 = int(rng.integers(0, w - 80)), int(rng.integers(0, h - 80))
        r = int(rng.integers(20, 80))
        col = tuple(int(v) for v in rng.integers(0, 255, 3))
        if rng.random() < 0.5:
            d.ellipse([x0, y0, x0 + r, y0 + r], fill=col)
        else:
            d.rectangle([x0, y0, x0 + r, y0 + r // 2], fill=col)
    return base


def _deg_to_rational(value: float) -> tuple[tuple[int, int], tuple[int, int], tuple[int, int]]:
    v = abs(value)
    deg = int(v)
    minutes_f = (v - deg) * 60
    minutes = int(minutes_f)
    seconds = round((minutes_f - minutes) * 60 * 1_000_000)
    return ((deg, 1), (minutes, 1), (seconds, 1_000_000))


def _exif_bytes(
    dt: str | None = None,
    offset: str | None = None,
    gps: tuple[float, float, float] | None = None,
    make: str = "TraceCam",
    model: str = "Synth 1",
    thumbnail: bytes | None = None,
) -> bytes:
    import piexif

    zeroth = {piexif.ImageIFD.Make: make.encode(), piexif.ImageIFD.Model: model.encode(),
              piexif.ImageIFD.Software: b"trace-fixture-gen"}
    exif: dict[int, object] = {}
    if dt:
        exif[piexif.ExifIFD.DateTimeOriginal] = dt.encode()
        exif[piexif.ExifIFD.DateTimeDigitized] = dt.encode()
    if offset:
        exif[piexif.ExifIFD.OffsetTimeOriginal] = offset.encode()
    gps_ifd: dict[int, object] = {}
    if gps:
        lat, lon, alt = gps
        gps_ifd = {
            piexif.GPSIFD.GPSLatitudeRef: b"N" if lat >= 0 else b"S",
            piexif.GPSIFD.GPSLatitude: _deg_to_rational(lat),
            piexif.GPSIFD.GPSLongitudeRef: b"E" if lon >= 0 else b"W",
            piexif.GPSIFD.GPSLongitude: _deg_to_rational(lon),
            piexif.GPSIFD.GPSAltitudeRef: 0,
            piexif.GPSIFD.GPSAltitude: (int(alt * 100), 100),
        }
    data = {"0th": zeroth, "Exif": exif, "GPS": gps_ifd, "1st": {}, "thumbnail": thumbnail}
    if thumbnail:
        data["1st"] = {piexif.ImageIFD.Compression: 6}
    return piexif.dump(data)


def _jpeg(img: Image.Image, quality: int, exif: bytes | None = None) -> bytes:
    buf = io.BytesIO()
    kw: dict[str, object] = {"quality": quality}
    if exif:
        kw["exif"] = exif
    img.save(buf, "JPEG", **kw)
    return buf.getvalue()


def _find_ffmpeg() -> str | None:
    import os
    import shutil

    found = shutil.which("ffmpeg")
    if found:
        return found
    local = Path(os.environ.get("LOCALAPPDATA", ""))
    hits = sorted((local / "Microsoft" / "WinGet" / "Packages").glob("Gyan.FFmpeg*/*/bin/ffmpeg.exe"))
    return str(hits[-1]) if hits else None


def _video(ffmpeg: str, out: Path, src: str, seconds: float, size: str, rate: int, creation: str | None,
           location: str | None = None, crf: int = 23) -> None:
    import subprocess

    cmd = [ffmpeg, "-y", "-v", "error", "-f", "lavfi", "-i", f"{src}=duration={seconds}:size={size}:rate={rate}",
           "-f", "lavfi", "-i", f"sine=frequency=440:duration={seconds}:sample_rate=44100",
           "-c:v", "libx264", "-preset", "veryfast", "-crf", str(crf), "-pix_fmt", "yuv420p", "-g", str(rate),
           "-c:a", "aac", "-b:a", "96k", "-shortest", "-fflags", "+bitexact", "-map_metadata", "-1"]
    if creation:
        cmd += ["-metadata", f"creation_time={creation}"]
    if location:
        cmd += ["-metadata", f"location={location}"]
    cmd.append(str(out))
    subprocess.run(cmd, check=True)


def _hum_wav(seconds: float = 10.0, rate: int = 44100, mains: float = 50.0) -> bytes:
    rng = np.random.default_rng(7)
    t = np.arange(int(seconds * rate)) / rate
    sig = 0.2 * np.sin(2 * math.pi * mains * t)
    for k, a in ((2, 0.05), (3, 0.08), (5, 0.03)):
        sig += a * np.sin(2 * math.pi * mains * k * t)
    sig += 0.01 * rng.standard_normal(t.size)
    pcm = (np.clip(sig, -1, 1) * 32767).astype("<i2")
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(pcm.tobytes())
    return buf.getvalue()


def make_phase1(out: Path) -> dict:
    """Metadata / duplicate / video fixtures. Returns the manifest (also written to manifest.json)."""
    out.mkdir(parents=True, exist_ok=True)
    m: dict[str, dict] = {}

    def put(name: str, data: bytes, **truth: object) -> None:
        (out / name).write_bytes(data)
        m[name] = truth

    # GPS + capture time (with offset) — includes southern/western hemisphere for sign handling
    for name, seed, gps, dt, off in (
        ("gps_riyadh.jpg", 1, (24.7136, 46.6753, 612.0), "2024:05:01 13:00:00", "+03:00"),
        ("gps_manama.jpg", 2, (26.2235, 50.5876, 5.0), "2024:05:03 09:15:30", "+03:00"),
        ("gps_lima.jpg", 3, (-12.0464, -77.0428, 154.0), "2024:04:20 18:45:00", "-05:00"),
    ):
        put(name, _jpeg(_scene(seed), 90, _exif_bytes(dt, off, gps)), kind="image", gps=list(gps),
            capture_utc=_to_utc(dt, off), capture_source="exif", quality=90, has_exif=True)

    # EXIF time without offset → case timezone assumed
    put("exif_no_offset.jpg", _jpeg(_scene(4), 88, _exif_bytes("2024:05:05 20:00:00")), kind="image",
        gps=None, capture_source="exif_no_offset", local_time="2024-05-05T20:00:00", quality=88, has_exif=True)

    # Stripped (no metadata at all), various qualities
    put("stripped_q75.jpg", _jpeg(_scene(5), 75), kind="image", gps=None, has_exif=False, quality=75,
        capture_source="mtime")
    put("stripped_q95.jpg", _jpeg(_scene(6), 95), kind="image", gps=None, has_exif=False, quality=95,
        capture_source="mtime")

    # EXIF thumbnail of a different picture → mismatch indicator
    thumb = _scene(99, (160, 120))
    tb = io.BytesIO()
    thumb.save(tb, "JPEG", quality=80)
    put("thumb_mismatch.jpg", _jpeg(_scene(7), 90, _exif_bytes("2024:05:06 10:00:00", "+03:00",
                                                                 thumbnail=tb.getvalue())),
        kind="image", thumb_mismatch=True, quality=90, has_exif=True)
    good_thumb = io.BytesIO()
    _scene(8).resize((160, 120), Image.Resampling.LANCZOS).save(good_thumb, "JPEG", quality=80)
    put("thumb_match.jpg", _jpeg(_scene(8), 90, _exif_bytes("2024:05:06 11:00:00", "+03:00",
                                                              thumbnail=good_thumb.getvalue())),
        kind="image", thumb_mismatch=False, quality=90, has_exif=True)

    # Near duplicates of scene 50: original, resized+recompressed, PNG re-save
    base = _scene(50)
    put("near_dup_original.jpg", _jpeg(base, 92), kind="image", dup_group="scene50")
    put("near_dup_resized_q60.jpg", _jpeg(base.resize((320, 240), Image.Resampling.LANCZOS), 60), kind="image",
        dup_group="scene50")
    put("near_dup_crop_q70.jpg", _jpeg(base.crop((8, 6, 632, 474)), 70), kind="image", dup_group="scene50")

    # Identical pixels, different bytes (PNG text chunk differs)
    from PIL import PngImagePlugin

    px = _scene(60, (400, 300))
    for i in (1, 2):
        info = PngImagePlugin.PngInfo()
        info.add_text("Comment", f"copy {i}")
        b = io.BytesIO()
        px.save(b, "PNG", pnginfo=info)
        put(f"same_pixels_{i}.png", b.getvalue(), kind="image", dup_group="pixels60", pixel_exact="pixels60")

    # Distinct images (must NOT cluster)
    for s in (70, 71, 72):
        put(f"distinct_{s}.jpg", _jpeg(_scene(s), 85), kind="image", dup_group=None, quality=85)

    # Audio with 50 Hz mains hum
    put("hum_50hz.wav", _hum_wav(), kind="audio", duration=10.0, sample_rate=44100)

    # Videos
    ffmpeg = _find_ffmpeg()
    if ffmpeg:
        _video(ffmpeg, out / "video_a.mp4", "testsrc", 4, "320x240", 25, "2024-05-02T08:30:00.000000Z",
               "+26.2235+050.5876/")
        m["video_a.mp4"] = {"kind": "video", "duration": 4.0, "fps": 25, "width": 320, "height": 240,
                            "capture_utc": "2024-05-02T08:30:00Z", "capture_source": "ffprobe",
                            "gps": [26.2235, 50.5876, None], "dup_group": "videoA"}
        _video(ffmpeg, out / "video_a_small.mp4", "testsrc", 4, "160x120", 25, None, crf=32)
        m["video_a_small.mp4"] = {"kind": "video", "duration": 4.0, "fps": 25, "width": 160, "height": 120,
                                  "dup_group": "videoA"}
        _video(ffmpeg, out / "video_b.mp4", "testsrc2", 6, "640x360", 30, "2024-05-04T17:00:00.000000Z")
        m["video_b.mp4"] = {"kind": "video", "duration": 6.0, "fps": 30, "width": 640, "height": 360,
                            "capture_utc": "2024-05-04T17:00:00Z", "dup_group": None}
    else:
        print("ffmpeg not found — video fixtures skipped", file=sys.stderr)

    manifest = {"files": m, "ffmpeg": bool(ffmpeg)}
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return manifest


def _to_utc(dt: str, offset: str) -> str:
    from datetime import datetime

    d = datetime.strptime(f"{dt}{offset}", "%Y:%m:%d %H:%M:%S%z")
    return d.astimezone(tz=None).astimezone(__import__("datetime").UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def main() -> None:
    out = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parents[1] / "fixtures"
    paths = make_basic(out / "basic")
    print(f"Wrote {len(paths)} files to {out / 'basic'}")
    man = make_phase1(out / "phase1")
    print(f"Wrote {len(man['files'])} files to {out / 'phase1'}")


if __name__ == "__main__":
    main()
