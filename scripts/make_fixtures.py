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
from functools import lru_cache
from pathlib import Path

import cv2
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
        (b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R "
         b"/Resources << /Font << /F1 5 0 R >> >> >>"),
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
    out.parent.mkdir(parents=True, exist_ok=True)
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


# --- Phase 2: platform exports + capture site ----------------------------------------------------


def _meta_mojibake(v: object) -> object:
    """Meta exports write UTF-8 bytes as Latin-1 code points (\\u00c3\\u00a9 for é)."""
    if isinstance(v, str):
        return v.encode("utf-8").decode("latin-1")
    if isinstance(v, list):
        return [_meta_mojibake(x) for x in v]
    if isinstance(v, dict):
        return {k: _meta_mojibake(x) for k, x in v.items()}
    return v


def _write_meta_json(path: Path, obj: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(_meta_mojibake(obj), ensure_ascii=True, indent=2), encoding="utf-8")


def _zip_dir(src: Path, zip_path: Path, prefix: str = "") -> None:
    import zipfile

    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zf:
        for f in sorted(src.rglob("*")):
            if f.is_file():
                zf.write(f, (prefix + "/" if prefix else "") + f.relative_to(src).as_posix())


def _photo(path: Path, seed: int) -> None:
    """Platform-delivered photo: re-encoded, no EXIF (Meta strips it)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(_jpeg(_scene(seed, (480, 360)), 85))


FB_ROOT_PREFIX = "facebook-tracefixture-20240510"
T0 = 1714557600  # 2024-05-01T10:00:00Z
DAY = 86400


def _iso(ts: int) -> str:
    from datetime import UTC, datetime

    return datetime.fromtimestamp(ts, UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def make_facebook(root: Path, ffmpeg: str | None) -> dict:
    media = "your_facebook_activity/posts/media/Mobileuploads_3141"

    def m(uri: str, created: int, exif: dict | None = None, video: bool = False, **kw: object) -> dict:
        d: dict = {"uri": uri, "creation_timestamp": created, **kw}
        if exif is not None:
            d["media_metadata"] = {("video_metadata" if video else "photo_metadata"): {"exif_data": [exif]}}
        return d

    photo1 = m(f"{media}/fb_photo_1.jpg", T0 + DAY - 60,
               {"upload_ip": "203.0.113.10", "taken_timestamp": T0 + DAY - 3600, "latitude": 26.2235,
                "longitude": 50.5876, "camera_make": "TraceCam", "camera_model": "Synth 1", "iso_speed": 100},
               title="Mobile uploads")
    photo2 = m(f"{media}/fb_photo_2.jpg", T0 + DAY - 50,
               {"upload_ip": "203.0.113.10", "taken_timestamp": T0 + DAY - 3300}, title="Mobile uploads")
    video1 = m(f"{media}/fb_video_1.mp4", T0 + 2 * DAY - 10,
               {"upload_ip": "198.51.100.7", "upload_timestamp": T0 + 2 * DAY - 10}, video=True)
    photo3 = m(f"{media}/fb_photo_3.jpg", T0 + 6 * DAY, {"upload_ip": "203.0.113.11"}, description="Sunset ❤️")
    missing = m(f"{media}/fb_photo_missing.jpg", T0 + 5 * DAY, {"upload_ip": "203.0.113.12"})
    album2 = m("your_facebook_activity/posts/media/Trip_2024/fb_album_2.jpg", T0 + 7 * DAY,
               {"taken_timestamp": T0 + 7 * DAY - 7200}, description="Harbour at dusk")
    video2 = m("your_facebook_activity/posts/media/videos/fb_video_2.mp4", T0 + 8 * DAY, {"upload_ip": "198.51.100.8"},
               video=True, description="Standalone video #clip", title="")
    uncat = m("your_facebook_activity/posts/media/uncategorized/fb_uncat_1.jpg", T0 + 9 * DAY, {},
              description="Uncategorised photo")

    def post(ts: int, text: str | None, atts: list[dict], title: str = "Trace Fixture Rémi updated his status.",
             **kw: object) -> dict:
        d: dict = {"timestamp": ts, "title": title, **kw}
        if text is not None:
            d["data"] = [{"post": text}, {"update_timestamp": ts + 5}]
        if atts:
            d["attachments"] = [{"data": atts}]
        return d

    text1 = "Café au lait ☕ — مرحبا بالعالم 🌍 #morning @friend.one"
    posts = [
        post(T0, text1, []),
        post(T0 + DAY, "Two photos from the market", [{"media": photo1}, {"media": photo2}],
             tags=[{"name": "Friend One"}]),
        post(T0 + 2 * DAY, "Short clip", [{"media": video1}]),
        post(T0 + 3 * DAY, "Read this https://example.org/article?id=1 #news",
             [{"external_context": {"url": "https://example.org/article?id=1", "name": "Article"}}]),
        post(T0 + 4 * DAY, "At the souq", [{"place": {"name": "Souq Waqif", "address": "Doha",
                                                        "coordinate": {"latitude": 25.2867, "longitude": 51.5333},
                                                        "url": "https://www.facebook.com/souqwaqif"}}]),
        post(T0 + 5 * DAY, "Lost photo", [{"media": missing}]),
        post(T0 + 6 * DAY, None, [{"media": photo3}], title="Trace Fixture Rémi added a new photo."),
    ]
    _write_meta_json(root / "your_facebook_activity/posts/your_posts__check_ins__photos_and_videos_1.json", posts)
    _write_meta_json(root / "your_facebook_activity/posts/album/0.json", {
        "name": "Trip ✈️ 2024", "description": "Album description", "last_modified_timestamp": T0 + 7 * DAY + 600,
        "photos": [photo1, album2], "cover_photo": photo1})
    _write_meta_json(root / "your_facebook_activity/posts/your_videos.json", {"videos_v2": [video1, video2]})
    _write_meta_json(root / "your_facebook_activity/posts/your_uncategorized_photos.json", {"other_photos_v2": [uncat]})
    _write_meta_json(root / "personal_information/profile_information/profile_information.json", {"profile_v2": {
        "name": {"full_name": "Trace Fixture Rémi", "first_name": "Rémi", "last_name": "Fixture"},
        "username": "trace.fixture.remi", "profile_uri": "https://www.facebook.com/trace.fixture.remi",
        "registration_timestamp": T0 - 400 * DAY}})
    # an unrelated activity file the importer should ignore without complaint
    _write_meta_json(root / "your_facebook_activity/comments_and_reactions/comments.json", {"comments_v2": []})

    for i, d in enumerate((photo1, photo2, photo3, album2, uncat)):
        _photo(root / d["uri"], 900 + i)
    if ffmpeg:
        _video(ffmpeg, root / video1["uri"], "testsrc", 2, "320x240", 25, None)
        _video(ffmpeg, root / video2["uri"], "testsrc2", 2, "320x240", 25, None)

    return {
        "account": {"handle": "trace.fixture.remi", "display_name": "Trace Fixture Rémi",
                    "profile_url": "https://www.facebook.com/trace.fixture.remi"},
        "posts": [
            {"kind": "post", "posted": _iso(T0), "text": text1, "media": [], "hashtags": ["morning"],
             "mentions": ["friend.one"]},
            {"kind": "post", "posted": _iso(T0 + DAY), "text": "Two photos from the market",
             "media": ["fb_photo_1.jpg", "fb_photo_2.jpg"], "tags": ["Friend One"]},
            {"kind": "post", "posted": _iso(T0 + 2 * DAY), "text": "Short clip", "media": ["fb_video_1.mp4"]},
            {"kind": "post", "posted": _iso(T0 + 3 * DAY), "text": "Read this https://example.org/article?id=1 #news",
             "media": [], "links": ["https://example.org/article?id=1"], "hashtags": ["news"]},
            {"kind": "post", "posted": _iso(T0 + 4 * DAY), "text": "At the souq", "media": [],
             "place": {"name": "Souq Waqif", "lat": 25.2867, "lon": 51.5333}},
            {"kind": "post", "posted": _iso(T0 + 5 * DAY), "text": "Lost photo", "media": [],
             "missing": ["fb_photo_missing.jpg"]},
            {"kind": "post", "posted": _iso(T0 + 6 * DAY), "text": "Sunset ❤️", "media": ["fb_photo_3.jpg"]},
            {"kind": "album", "posted": _iso(T0 + 7 * DAY + 600), "title": "Trip ✈️ 2024", "text": "Album description",
             "media": ["fb_photo_1.jpg", "fb_album_2.jpg"]},
            {"kind": "video", "posted": _iso(T0 + 8 * DAY), "text": "Standalone video #clip",
             "media": ["fb_video_2.mp4"]},
            {"kind": "photo", "posted": _iso(T0 + 9 * DAY), "text": "Uncategorised photo", "media": ["fb_uncat_1.jpg"]},
        ],
        "media_files": 7,
        "missing": ["fb_photo_missing.jpg"],
        "media_truth": {
            "fb_photo_1.jpg": {"taken": _iso(T0 + DAY - 3600), "ip": "203.0.113.10", "lat": 26.2235, "lon": 50.5876,
                               "camera": "TraceCam Synth 1", "posts": 2},
            "fb_photo_2.jpg": {"taken": _iso(T0 + DAY - 3300), "ip": "203.0.113.10"},
            "fb_video_1.mp4": {"taken": None, "ip": "198.51.100.7"},
            "fb_album_2.jpg": {"taken": _iso(T0 + 7 * DAY - 7200), "ip": None},
        },
    }


def make_facebook_old(root: Path) -> dict:
    """Pre-2023 layout: posts/your_posts_1.json, photos_and_videos/ media, profile_information/."""
    photo = {"uri": "photos_and_videos/MobileUploads_1/old_1.jpg", "creation_timestamp": T0 - 300 * DAY,
             "media_metadata": {"photo_metadata": {"exif_data": [{"upload_ip": "192.0.2.4",
                                                                 "taken_timestamp": T0 - 301 * DAY}]}}}
    _write_meta_json(root / "posts/your_posts_1.json", [
        {"timestamp": T0 - 300 * DAY, "data": [{"post": "Old layout — première publication"}],
         "attachments": [{"data": [{"media": photo}]}], "title": "Old post"},
        {"timestamp": T0 - 299 * DAY, "data": [{"post": "Second old post"}]},
    ])
    _write_meta_json(root / "profile_information/profile_information.json", {"profile": {
        "name": "Old Layout User", "profile_uri": "https://www.facebook.com/old.layout.user"}})
    _photo(root / photo["uri"], 950)
    return {"account": {"handle": "old.layout.user"},
            "posts": [{"posted": _iso(T0 - 300 * DAY), "text": "Old layout — première publication",
                       "media": ["old_1.jpg"]},
                      {"posted": _iso(T0 - 299 * DAY), "text": "Second old post", "media": []}]}


def make_instagram(root: Path, ffmpeg: str | None) -> dict:
    def med(uri: str, ts: int, title: str = "", lat: float | None = None, lon: float | None = None,
            video: bool = False) -> dict:
        d: dict = {"uri": uri, "creation_timestamp": ts, "title": title}
        if lat is not None:
            d["media_metadata"] = {("video_metadata" if video else "photo_metadata"): {
                "exif_data": [{"latitude": lat, "longitude": lon}]}}
        return d

    single = med("media/posts/202405/ig_1.jpg", T0, "Morning light ☀️ #sun @trace_friend", 24.7136, 46.6753)
    car = [med(f"media/posts/202405/ig_car_{i}.jpg", T0 + DAY + i) for i in range(3)]
    reel = med("media/reels/202405/ig_reel_1.mp4", T0 + 2 * DAY, "Reel caption 🎬", video=True)
    story = med("media/stories/202405/ig_story_1.jpg", T0 + 3 * DAY, "")
    _write_meta_json(root / "your_instagram_activity/content/posts_1.json", [
        {"media": [single]},
        {"media": car, "title": "Carousel — três fotos 📸", "creation_timestamp": T0 + DAY},
    ])
    _write_meta_json(root / "your_instagram_activity/content/reels.json", {"ig_reels_media": [{"media": [reel]}]})
    _write_meta_json(root / "your_instagram_activity/content/stories.json", {"ig_stories": [story]})
    _write_meta_json(root / "personal_information/personal_information/personal_information.json", {"profile_user": [
        {"string_map_data": {"Username": {"value": "trace_fixture_ig", "timestamp": 0},
                             "Name": {"value": "Trace Fixtüre", "timestamp": 0}}}]})
    for i, d in enumerate([single, *car, story]):
        _photo(root / d["uri"], 960 + i)
    if ffmpeg:
        _video(ffmpeg, root / reel["uri"], "testsrc", 2, "240x320", 25, None)
    return {
        "account": {"handle": "trace_fixture_ig", "display_name": "Trace Fixtüre"},
        "posts": [
            {"kind": "post", "posted": _iso(T0), "text": "Morning light ☀️ #sun @trace_friend", "media": ["ig_1.jpg"],
             "lat": 24.7136, "lon": 46.6753},
            {"kind": "post", "posted": _iso(T0 + DAY), "text": "Carousel — três fotos 📸",
             "media": ["ig_car_0.jpg", "ig_car_1.jpg", "ig_car_2.jpg"]},
            {"kind": "reel", "posted": _iso(T0 + 2 * DAY), "text": "Reel caption 🎬", "media": ["ig_reel_1.mp4"]},
            {"kind": "story", "posted": _iso(T0 + 3 * DAY), "text": "", "media": ["ig_story_1.jpg"]},
        ],
    }


def make_tiktok(out: Path) -> dict:
    older = {
        "Profile": {"Profile Information": {"ProfileMap": {"userName": "trace.fixture.tt", "bioDescription": "bio ✨",
                                                           "likesReceived": "12"}}},
        "Video": {"Videos": {"VideoList": [
            {"Date": "2024-05-01 10:00:00", "Link": "https://v16.tiktokcdn.example/obj/v1.mp4", "Likes": "3"},
            {"Date": "2024-05-02 18:30:15", "Link": "https://v16.tiktokcdn.example/obj/v2.mp4", "Likes": "0",
             "Title": "Dance #fyp @trace.friend", "Location": "Riyadh"},
            {"Date": "2024-05-03 07:05:00", "Link": "https://v16.tiktokcdn.example/obj/v3.mp4", "Likes": "1"},
        ]}},
        "Activity": {"Favorite Videos": {"FavoriteVideoList": [{"Date": "2024-01-01 00:00:00",
                                                                "Link": "https://www.tiktok.com/@x/video/1"}]},
                     "Like List": {"ItemFavoriteList": [{"date": "2024-01-02 00:00:00",
                                                         "link": "https://www.tiktok.com/@y/video/2"}]}},
    }
    newer = {
        "Profile": {"Profile Info": {"ProfileMap": {"userName": "trace.fixture.tt2", "displayName": "TT Two"}}},
        "Post": {"Posts": {"VideoList": [
            {"Date": "2024-06-01 12:00:00", "Link": "https://v16.tiktokcdn.example/obj/n1.mp4",
             "Desc": "Newer layout 🙂"},
            {"Date": "2024-06-02 12:00:00", "Link": "https://v16.tiktokcdn.example/obj/n2.mp4", "Desc": ""},
        ]}},
    }
    (out / "tiktok").mkdir(parents=True, exist_ok=True)
    (out / "tiktok" / "user_data_tiktok.json").write_text(json.dumps(older, ensure_ascii=False, indent=2),
                                                          encoding="utf-8")
    (out / "tiktok_post_layout").mkdir(parents=True, exist_ok=True)
    (out / "tiktok_post_layout" / "user_data_tiktok.json").write_text(json.dumps(newer, ensure_ascii=False, indent=2),
                                                                      encoding="utf-8")
    return {
        "older": {"account": {"handle": "trace.fixture.tt"}, "posts": [
            {"posted": "2024-05-01T10:00:00Z", "text": "", "link": "https://v16.tiktokcdn.example/obj/v1.mp4"},
            {"posted": "2024-05-02T18:30:15Z", "text": "Dance #fyp @trace.friend", "hashtags": ["fyp"],
             "mentions": ["trace.friend"]},
            {"posted": "2024-05-03T07:05:00Z", "text": ""}]},
        "newer": {"account": {"handle": "trace.fixture.tt2", "display_name": "TT Two"}, "posts": [
            {"posted": "2024-06-01T12:00:00Z", "text": "Newer layout 🙂"},
            {"posted": "2024-06-02T12:00:00Z", "text": ""}]},
    }


def make_capture_site(site: Path, ffmpeg: str | None) -> None:
    site.mkdir(parents=True, exist_ok=True)
    (site / "pic.png").write_bytes(_save(_pattern_image(77, (300, 200)), "PNG"))
    long_text = "".join(f"<p>Paragraph {i}: synthetic capture content for Trace.</p>" for i in range(60))
    (site / "index.html").write_text(f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Trace capture fixture</title>
<style>body{{font-family:sans-serif;background:#fafafa;margin:24px}} .box{{width:300px;height:200px}}</style></head>
<body><h1>Trace capture fixture</h1>
<p id="unicode">Unicode check: café — مرحبا — 🌍</p>
<img class="box" src="pic.png" alt="pattern">
<p><a href="page2.html">Second page</a></p>
{long_text}
<p id="end">END OF PAGE</p>
</body></html>
""", encoding="utf-8")
    (site / "page2.html").write_text("<!doctype html><title>Page two</title><h1>Page two</h1>", encoding="utf-8")
    if ffmpeg:
        _video(ffmpeg, site / "clip.mp4", "testsrc", 2, "320x240", 25, None)


def make_phase2(out: Path) -> dict:
    import shutil

    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)
    ffmpeg = _find_ffmpeg()
    fb = make_facebook(out / "facebook_export", ffmpeg)
    _zip_dir(out / "facebook_export", out / "facebook_export.zip", FB_ROOT_PREFIX)
    fb_old = make_facebook_old(out / "facebook_old")
    ig = make_instagram(out / "instagram_export", ffmpeg)
    _zip_dir(out / "instagram_export", out / "instagram_export.zip")
    tt = make_tiktok(out)
    make_capture_site(out / "capture_site", ffmpeg)
    manifest = {"facebook": fb, "facebook_old": fb_old, "instagram": ig, "tiktok": tt, "ffmpeg": bool(ffmpeg)}
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
    return manifest


def make_phase3(out: Path) -> dict:
    """Timeline fixtures: event CSVs (2,000 rows for the performance test, a small mixed-timezone one, a broken
    one) and two EXIF-dated photos for the capture-after-post check."""
    import csv
    import random
    import shutil
    from datetime import UTC, datetime, timedelta

    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)
    rng = random.Random(3)
    base = datetime(2024, 5, 1, tzinfo=UTC)
    zones = ["UTC", "Asia/Qatar", "Europe/London", "America/New_York"]
    with (out / "events_2000.csv").open("w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["time", "end_time", "title", "description", "timezone", "kind"])
        for i in range(2000):
            t = base + timedelta(seconds=rng.randint(0, 30 * 86400))
            end = (t + timedelta(minutes=rng.randint(30, 600))).strftime("%Y-%m-%dT%H:%M:%SZ") if i % 7 == 0 else ""
            w.writerow([t.strftime("%Y-%m-%dT%H:%M:%SZ"), end, f"Synthetic event {i + 1}",
                        f"Generated row {i + 1} for the timeline performance test", "",
                        "note" if i % 5 == 0 else "external"])
    small = [
        ["time", "end_time", "title", "description", "timezone"],
        ["2024-05-02T09:00:00Z", "", "Protest reported", "UTC time with Z", ""],
        ["2024-05-03 14:30", "2024-05-03 16:00", "Road closed — إغلاق الطريق", "Naive, row timezone", "Asia/Qatar"],
        ["2024-05-04T08:15:00+03:00", "", "Statement issued", "Own offset", "Europe/London"],
        ["2024-05-05T20:00", "", "Video first seen elsewhere", "Naive time, default timezone", ""],
    ]
    with (out / "events_small.csv").open("w", newline="", encoding="utf-8") as f:
        csv.writer(f).writerows(small)
    bad = ["time,title", "2024-05-01T10:00Z,Fine", "yesterday,Broken row"]
    (out / "events_bad.csv").write_text("\n".join(bad) + "\n", encoding="utf-8")
    # EXIF 2024-05-10 12:00:00 +03:00 = 09:00Z; attach to a post at 08:00Z -> captured 1 h after posting (flag)
    (out / "late_capture.jpg").write_bytes(_jpeg(_scene(301), 90, _exif_bytes("2024:05:10 12:00:00", "+03:00")))
    # EXIF 2024-05-09 10:00:00 +03:00 = 07:00Z; attach to a post at 2024-05-10 08:00Z -> 1 d 1 h gap, no flag
    (out / "early_capture.jpg").write_bytes(_jpeg(_scene(302), 90, _exif_bytes("2024:05:09 10:00:00", "+03:00")))
    manifest = {"events_2000": 2000, "events_small": len(small) - 1, "zones_used": zones,
                "late_capture_utc": "2024-05-10T09:00:00Z", "early_capture_utc": "2024-05-09T07:00:00Z"}
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return manifest


def _jpeg_roundtrip(arr: np.ndarray, quality: int) -> np.ndarray:
    return np.asarray(Image.open(io.BytesIO(_jpeg(Image.fromarray(arr), quality))).convert("RGB"))


def _noisy(img: Image.Image, rng: np.random.Generator, sigma: float) -> np.ndarray:
    return np.clip(np.asarray(img).astype(np.float64) + rng.normal(0, sigma, (img.height, img.width, 3)),
                   0, 255).round().astype(np.uint8)


FRAME_BITS = 7


def frame_code_image(i: int, size: tuple[int, int] = (320, 240)) -> np.ndarray:
    """Frame ``i`` of frames.mp4: a gradient with the frame number written as 7 black/white bars (bit 6 left)."""
    w, h = size
    y, x = np.mgrid[0:h, 0:w]
    arr = np.dstack([(x * 255 // w), (y * 255 // h), np.full((h, w), (i * 3) % 256)]).astype(np.uint8)
    bw = w // FRAME_BITS
    for b in range(FRAME_BITS):
        bit = (i >> (FRAME_BITS - 1 - b)) & 1
        arr[h // 2 - 30:h // 2 + 30, b * bw + 4:(b + 1) * bw - 4] = 235 if bit else 16
    return arr


def read_frame_code(arr: np.ndarray) -> int:
    h, w = arr.shape[:2]
    bw = w // FRAME_BITS
    n = 0
    for b in range(FRAME_BITS):
        cell = arr[h // 2 - 20:h // 2 + 20, b * bw + 10:(b + 1) * bw - 10].astype(float).mean()
        n = (n << 1) | int(cell > 125)
    return n


def make_phase4(out: Path) -> dict:
    """Viewer fixtures: a textured base image for the filter golden hashes, a spliced JPEG for ELA (background
    saved at q75 first, an uncompressed patch pasted in, then the whole picture saved at q92), a copy-move image
    for clone detection, and a short video whose frames carry their own frame number for exact frame tests."""
    import shutil
    import subprocess

    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)
    rng = np.random.default_rng(404)
    # filter base: smooth scene + texture + text + sharp shapes, saved lossless
    base = Image.fromarray(_noisy(_scene(401, (480, 360)), rng, 5))
    d = ImageDraw.Draw(base)
    d.text((12, 12), "TRACE PHASE 4", fill=(255, 255, 255))
    d.line([(0, 250), (480, 230)], fill=(20, 20, 20), width=2)
    base.save(out / "filters_base.png", optimize=False)
    # spliced: background compressed at q75, uncompressed patch pasted, whole saved at q92
    bg = _jpeg_roundtrip(_noisy(_scene(402, (640, 480)), rng, 6), 75)
    patch = _noisy(_pattern_image(5, (160, 120)), rng, 6)
    spliced = bg.copy()
    sx, sy, sw, sh = 380, 220, 160, 120
    spliced[sy:sy + sh, sx:sx + sw] = patch
    (out / "spliced.jpg").write_bytes(_jpeg(Image.fromarray(spliced), 92))
    # copy-move: a textured patch copied to another place, saved lossless
    cm = _noisy(_scene(403, (640, 480)), rng, 4)
    tex = _noisy(_pattern_image(9, (120, 90)), rng, 10)
    cm[60:150, 70:190] = tex
    cm[300:390, 420:540] = tex
    Image.fromarray(cm).save(out / "clone.png")
    manifest: dict = {"spliced": {"file": "spliced.jpg", "box": [sx, sy, sw, sh], "background_quality": 75,
                                  "final_quality": 92},
                      "clone": {"file": "clone.png", "source_box": [70, 60, 120, 90], "copy_box": [420, 300, 120, 90]},
                      "filters_base": {"file": "filters_base.png", "size": [480, 360]}}
    ffmpeg = _find_ffmpeg()
    if ffmpeg:
        n, rate = 90, 30
        raw = b"".join(frame_code_image(i).tobytes() for i in range(n))
        subprocess.run([ffmpeg, "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "320x240",
                        "-r", str(rate), "-i", "-", "-c:v", "libx264", "-preset", "veryfast", "-crf", "16",
                        "-pix_fmt", "yuv420p", "-g", "30", "-bf", "2", "-fflags", "+bitexact", "-map_metadata", "-1",
                        "-movflags", "+faststart", str(out / "frames.mp4")], input=raw, check=True)
        manifest["frames"] = {"file": "frames.mp4", "count": n, "fps": rate, "size": [320, 240]}
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return manifest


# Arabic presentation forms (isolated, final, initial, medial). Pillow without libraqm cannot shape Arabic, so the
# fixtures shape it here: pick each letter's contextual form, then reverse the line for left-to-right drawing.
_AR_FORMS: dict[str, tuple[int, ...]] = {
    "ا": (0xFE8D, 0xFE8E), "ب": (0xFE8F, 0xFE90, 0xFE91, 0xFE92), "ت": (0xFE95, 0xFE96, 0xFE97, 0xFE98),
    "ث": (0xFE99, 0xFE9A, 0xFE9B, 0xFE9C), "ج": (0xFE9D, 0xFE9E, 0xFE9F, 0xFEA0), "ح": (0xFEA1, 0xFEA2, 0xFEA3, 0xFEA4),
    "خ": (0xFEA5, 0xFEA6, 0xFEA7, 0xFEA8), "د": (0xFEA9, 0xFEAA), "ذ": (0xFEAB, 0xFEAC), "ر": (0xFEAD, 0xFEAE),
    "ز": (0xFEAF, 0xFEB0), "س": (0xFEB1, 0xFEB2, 0xFEB3, 0xFEB4), "ش": (0xFEB5, 0xFEB6, 0xFEB7, 0xFEB8),
    "ص": (0xFEB9, 0xFEBA, 0xFEBB, 0xFEBC), "ض": (0xFEBD, 0xFEBE, 0xFEBF, 0xFEC0), "ط": (0xFEC1, 0xFEC2, 0xFEC3, 0xFEC4),
    "ظ": (0xFEC5, 0xFEC6, 0xFEC7, 0xFEC8), "ع": (0xFEC9, 0xFECA, 0xFECB, 0xFECC), "غ": (0xFECD, 0xFECE, 0xFECF, 0xFED0),
    "ف": (0xFED1, 0xFED2, 0xFED3, 0xFED4), "ق": (0xFED5, 0xFED6, 0xFED7, 0xFED8), "ك": (0xFED9, 0xFEDA, 0xFEDB, 0xFEDC),
    "ل": (0xFEDD, 0xFEDE, 0xFEDF, 0xFEE0), "م": (0xFEE1, 0xFEE2, 0xFEE3, 0xFEE4), "ن": (0xFEE5, 0xFEE6, 0xFEE7, 0xFEE8),
    "ه": (0xFEE9, 0xFEEA, 0xFEEB, 0xFEEC), "و": (0xFEED, 0xFEEE), "ي": (0xFEF1, 0xFEF2, 0xFEF3, 0xFEF4),
    "ة": (0xFE93, 0xFE94),
}


def shape_arabic(text: str) -> str:
    """Logical Arabic text (no lam-alef pairs) → visual left-to-right string of presentation forms."""
    out = []
    for i, ch in enumerate(text):
        forms = _AR_FORMS.get(ch)
        if not forms:
            out.append(ch)
            continue
        prev = text[i - 1] if i else ""
        nxt = text[i + 1] if i + 1 < len(text) else ""
        joins_prev = len(_AR_FORMS.get(prev, ())) == 4
        joins_next = len(forms) == 4 and nxt in _AR_FORMS
        idx = 3 if joins_prev and joins_next else 1 if joins_prev else 2 if joins_next else 0
        out.append(chr(forms[idx]))
    return "".join(reversed(out))


def _font(size: int) -> object:
    from PIL import ImageFont

    for name in ("arial.ttf", "tahoma.ttf", "segoeui.ttf"):
        p = Path("C:/Windows/Fonts") / name
        if p.exists():
            return ImageFont.truetype(str(p), size)
    raise RuntimeError("No Windows font with Arabic glyphs found (arial.ttf / tahoma.ttf)")


def _text_card(size: tuple[int, int], lines: list[tuple[str, int, bool]], bg: tuple[int, int, int] = (250, 248, 240),
               fg: tuple[int, int, int] = (20, 20, 30)) -> Image.Image:
    """White card with lines of text (text, font size, is_arabic); Arabic lines are right-aligned."""
    img = Image.new("RGB", size, bg)
    d = ImageDraw.Draw(img)
    y = 30
    for text, fs, arabic in lines:
        f = _font(fs)
        s = shape_arabic(text) if arabic else text
        w = d.textlength(s, font=f)  # type: ignore[arg-type]
        x = size[0] - 40 - w if arabic else 40
        d.text((x, y), s, font=f, fill=fg)  # type: ignore[arg-type]
        y += int(fs * 1.6)
    return img


# Public test photos (no people) for the object detector. Downloaded once into fixtures/_downloads, hash-checked.
PHOTO_DOWNLOADS = {
    "cat.jpg": ("https://upload.wikimedia.org/wikipedia/commons/3/3a/Cat03.jpg",
                "ec8ff0a6954a5f54e4ad246f0a788d076f675e457bca16a04248718cca3fe631",
                "Cat03.jpg, Wikimedia Commons, GFDL 1.2"),
    "car.jpg": (("https://upload.wikimedia.org/wikipedia/commons/thumb/a/a4/"
                 "2019_Toyota_Corolla_Icon_Tech_VVT-i_Hybrid_1.8.jpg/"
                 "1280px-2019_Toyota_Corolla_Icon_Tech_VVT-i_Hybrid_1.8.jpg"),
                "33d399334c615d8b9fa38524341e366ea21a99f354929cbd0c4ebb47d7e52ecf",
                "2019 Toyota Corolla Icon Tech VVT-i Hybrid 1.8.jpg (1280 px), Wikimedia Commons, CC BY-SA 4.0"),
}


def download_photo(name: str) -> Path:
    import hashlib
    import urllib.request

    url, sha, _credit = PHOTO_DOWNLOADS[name]
    cache = Path(__file__).resolve().parents[1] / "fixtures" / "_downloads"
    cache.mkdir(parents=True, exist_ok=True)
    dest = cache / name
    if dest.exists() and hashlib.sha256(dest.read_bytes()).hexdigest() == sha:
        return dest
    req = urllib.request.Request(url, headers={"User-Agent": "trace-fixtures/0.1 (offline test fixture download)"})
    with urllib.request.urlopen(req, timeout=60) as r:
        data = r.read()
    if hashlib.sha256(data).hexdigest() != sha:
        raise RuntimeError(f"Downloaded {name} does not match its pinned SHA-256")
    dest.write_bytes(data)
    return dest


def make_phase5(out: Path, photos: bool = True) -> dict:
    """Texts & Objects fixtures: rendered English and Arabic signs, a mixed-language poster (JPEG), an image with
    no text, a video where a sign appears only after 3 s, and (downloaded) a car photo and a cat photo."""
    import shutil
    import subprocess

    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)
    _text_card((1000, 420), [("HARBOUR GATE CAFE", 54, False), ("Open daily 7am to 11pm", 36, False),
                             ("Call +44 20 7946 0958", 36, False), ("www.harbourgate.example", 36, False),
                             ("Plate KSA 4821", 36, False)]).save(out / "sign_en.png")
    _text_card((1000, 300), [("مدرسة النور", 64, True), ("شارع الملك فهد", 56, True)]).save(out / "sign_ar.png")
    mixed = _text_card((1000, 320), [("MARKET STREET 24", 52, False), ("سوق الذهب", 60, True),
                                     ("#goldsouq @trace_demo", 36, False)], bg=(236, 242, 250))
    (out / "poster_mixed.jpg").write_bytes(_jpeg(mixed, 90))
    _scene(501, (640, 480)).save(out / "notext.png")
    manifest: dict = {
        "sign_en": {"file": "sign_en.png", "words": ["HARBOUR", "GATE", "CAFE"], "phone": "+44 20 7946 0958",
                    "url": "www.harbourgate.example", "plate": "KSA 4821"},
        "sign_ar": {"file": "sign_ar.png", "words": ["مدرسة", "النور", "شارع", "الملك", "فهد"]},
        "poster_mixed": {"file": "poster_mixed.jpg", "words": ["MARKET", "STREET", "سوق", "الذهب"],
                         "hashtag": "#goldsouq", "handle": "@trace_demo"},
        "notext": {"file": "notext.png"},
    }
    ffmpeg = _find_ffmpeg()
    if ffmpeg:
        n, rate, size = 60, 10, (640, 360)
        blank = np.asarray(_scene(502, size))
        sign = _text_card(size, [("EXIT 12 NORTH", 64, False)], bg=(30, 110, 60), fg=(255, 255, 255))
        sign_arr = np.asarray(sign)
        raw = b"".join((blank if i < 30 else sign_arr).tobytes() for i in range(n))
        subprocess.run([ffmpeg, "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24",
                        "-s", f"{size[0]}x{size[1]}", "-r", str(rate), "-i", "-",
                        "-c:v", "libx264", "-preset", "veryfast", "-crf", "18",
                        "-pix_fmt", "yuv420p", "-fflags", "+bitexact", "-map_metadata", "-1",
                        str(out / "sign_clip.mp4")], input=raw, check=True)
        manifest["sign_clip"] = {"file": "sign_clip.mp4", "count": n, "fps": rate, "text_from_frame": 30,
                                 "words": ["EXIT", "NORTH"]}
    if photos:
        for name, (_url, _sha, credit) in PHOTO_DOWNLOADS.items():
            shutil.copyfile(download_photo(name), out / name)
            manifest[name.split(".")[0]] = {"file": name, "credit": credit, "expect": name.split(".")[0]}
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
    return manifest


def _mat(name: str, r: float, g: float, b: float) -> dict:
    return {"name": name, "pbrMetallicRoughness": {"baseColorFactor": [r, g, b, 1], "metallicFactor": 0}}


def make_phase6(out: Path) -> dict:
    """Investigation Board fixtures: the same small synthetic house as OBJ (no colours), PLY (vertex colours) and
    GLB (two materials), plus two flat scene pictures. No people, nothing scanned."""
    import shutil
    import struct

    from PIL import Image, ImageDraw

    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)
    v = [(-1, 0, -1), (1, 0, -1), (1, 0, 1), (-1, 0, 1), (-1, 1, -1), (1, 1, -1), (1, 1, 1), (-1, 1, 1), (0, 1.8, 0)]
    walls = [(0, 1, 2), (0, 2, 3), (0, 4, 5), (0, 5, 1), (1, 5, 6), (1, 6, 2), (2, 6, 7), (2, 7, 3), (3, 7, 4),
             (3, 4, 0)]
    roof = [(4, 8, 5), (5, 8, 6), (6, 8, 7), (7, 8, 4)]
    (out / "house.obj").write_text(
        "# synthetic house\no house\n" + "".join(f"v {x} {y} {z}\n" for x, y, z in v)
        + "".join(f"f {a + 1} {b + 1} {c + 1}\n" for a, b, c in walls + roof), encoding="ascii")
    colours = [(200, 180, 150)] * 4 + [(230, 210, 180)] * 4 + [(190, 60, 50)]
    (out / "house.ply").write_text(
        f"ply\nformat ascii 1.0\nelement vertex {len(v)}\nproperty float x\nproperty float y\nproperty float z\n"
        "property uchar red\nproperty uchar green\nproperty uchar blue\n"
        f"element face {len(walls + roof)}\nproperty list uchar int vertex_indices\nend_header\n"
        + "".join(f"{x} {y} {z} {r} {g} {b}\n" for (x, y, z), (r, g, b) in zip(v, colours, strict=True))
        + "".join(f"3 {a} {b} {c}\n" for a, b, c in walls + roof), encoding="ascii")
    pos = b"".join(struct.pack("<3f", *p) for p in v)
    i1, i2 = (b"".join(struct.pack("<3H", *f) for f in part) for part in (walls, roof))
    i1_pad = i1 + b"\0" * (-len(i1) % 4)
    blob = pos + i1_pad + i2
    blob += b"\0" * (-len(blob) % 4)
    gltf = {
        "asset": {"version": "2.0", "generator": "Trace fixtures"}, "scene": 0, "scenes": [{"nodes": [0]}],
        "nodes": [{"mesh": 0, "name": "house"}],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0}, "indices": 1, "material": 0},
                                   {"attributes": {"POSITION": 0}, "indices": 2, "material": 1}]}],
        "materials": [_mat("wall", 0.8, 0.7, 0.55),
                      _mat("roof", 0.7, 0.15, 0.1)],
        "accessors": [{"bufferView": 0, "componentType": 5126, "count": len(v), "type": "VEC3",
                       "min": [-1, 0, -1], "max": [1, 1.8, 1]},
                      {"bufferView": 1, "componentType": 5123, "count": len(walls) * 3, "type": "SCALAR"},
                      {"bufferView": 2, "componentType": 5123, "count": len(roof) * 3, "type": "SCALAR"}],
        "bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": len(pos)},
                        {"buffer": 0, "byteOffset": len(pos), "byteLength": len(i1)},
                        {"buffer": 0, "byteOffset": len(pos) + len(i1_pad), "byteLength": len(i2)}],
        "buffers": [{"byteLength": len(blob)}],
    }
    js = json.dumps(gltf, separators=(",", ":")).encode()
    js += b" " * (-len(js) % 4)
    (out / "house.glb").write_bytes(
        struct.pack("<4sII", b"glTF", 2, 12 + 8 + len(js) + 8 + len(blob))
        + struct.pack("<I4s", len(js), b"JSON") + js + struct.pack("<I4s", len(blob), b"BIN\0") + blob)
    for name, sky, ground in (("scene_day.png", (120, 180, 230), (90, 150, 80)),
                              ("scene_dusk.png", (230, 130, 80), (60, 70, 90))):
        im = Image.new("RGB", (640, 420), sky)
        d = ImageDraw.Draw(im)
        d.rectangle([0, 280, 640, 420], fill=ground)
        d.rectangle([240, 180, 400, 320], fill=(210, 190, 160))
        d.polygon([(220, 180), (420, 180), (320, 100)], fill=(180, 60, 50))
        im.save(out / name)
    return {"models": ["house.obj", "house.ply", "house.glb"], "images": ["scene_day.png", "scene_dusk.png"],
            "vertices": len(v), "faces": len(walls + roof)}


def _write_wav(path: Path, x: np.ndarray, rate: int) -> None:
    """16-bit WAV from floats in -1..1, shape [samples] or [samples, channels]."""
    x = x if x.ndim == 2 else x[:, None]
    with wave.open(str(path), "wb") as w:
        w.setnchannels(x.shape[1])
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(np.rint(np.clip(x, -1, 1) * 32767).astype("<i2").tobytes())


def _mains_curve(mains: float, seconds: int, seed: int) -> np.ndarray:
    """A believable grid frequency, one value per second: a slow wander that is pulled back to the nominal value."""
    rng = np.random.default_rng(seed)
    f = np.zeros(seconds)
    for i in range(1, seconds):
        f[i] = 0.985 * f[i - 1] + rng.normal(0, 0.0045)
    return mains + np.convolve(np.pad(f, 7, mode="edge"), np.ones(15) / 15, mode="valid")


def _hum(freq: np.ndarray, rate: int, level: float = 0.02) -> np.ndarray:
    """Hum (with harmonics 2 and 3) that follows a per-second frequency curve."""
    t = np.arange((freq.size - 1) * rate) / rate
    ph = 2 * np.pi * np.cumsum(np.interp(t, np.arange(freq.size), freq)) / rate
    return level * (np.sin(ph) + 0.6 * np.sin(2 * ph + 0.7) + 0.3 * np.sin(3 * ph + 1.9))


def make_phase7(out: Path) -> dict:
    """Audio Lab: every sound has a known answer, returned in the manifest."""
    from scipy import signal

    out.mkdir(parents=True, exist_ok=True)
    rng = np.random.default_rng(7)
    man: dict = {}

    rate = 48000
    t = np.arange(10 * rate) / rate
    tones = [(441.3, -20.0), (1000.0, -12.0), (5210.7, -30.0)]
    _write_wav(out / "tones.wav", sum(10 ** (d / 20) * np.sin(2 * np.pi * f * t) for f, d in tones)
               + rng.normal(0, 1e-4, t.size), rate)
    man["tones"] = tones
    f0 = 217.4
    _write_wav(out / "harmonic.wav", sum(0.2 / h * np.sin(2 * np.pi * f0 * h * t + h) for h in range(1, 9))
               + rng.normal(0, 1e-3, t.size), rate)
    man["f0"] = f0

    man["enf"] = {}
    rate = 8000
    for mains, seed in ((50, 1), (60, 2)):
        ref = _mains_curve(mains, 3600, seed)
        offset = 1200
        x = _hum(ref[offset:offset + 241], rate) + rng.normal(0, 0.004, 240 * rate)
        _write_wav(out / f"enf{mains}.wav", x, rate)
        with (out / f"enf{mains}_reference.csv").open("w", newline="", encoding="utf-8") as fh:
            fh.write("time,frequency_hz\n")
            for i, f in enumerate(ref):
                h, rest = divmod(i, 3600)
                fh.write(f"2026-01-15T{12 + h:02d}:{rest // 60:02d}:{rest % 60:02d}Z,{f:.5f}\n")
        man["enf"][str(mains)] = {"offset": offset, "freq": [round(float(v), 6) for v in ref[offset:offset + 241]]}

    # speech-like noise bursts, made at 8 kHz and converted to 44.1 kHz; the control has the full range
    def bursts(rate: int, seconds: int) -> np.ndarray:
        n = rate * seconds
        tilt = signal.lfilter([1.0], [1.0, -0.6], rng.normal(0, 0.05, n))
        return tilt * (0.25 + 0.75 * (np.sin(2 * np.pi * 1.7 * np.arange(n) / rate) > 0))

    _write_wav(out / "upsampled_8k_to_44k1.wav", signal.resample_poly(bursts(8000, 12), 441, 80), 44100)
    _write_wav(out / "fullband_44k1.wav", bursts(44100, 12), 44100)

    # edits: the background rises at 14 s; 6.37 s are missing at 27 s (only the hum's phase shows it)
    rate = 16000
    hum = _hum(_mains_curve(50, 60, 3), rate, 0.012)
    noise = rng.normal(0, 0.002, hum.size)
    clean = (hum + noise)[:40 * rate]
    _write_wav(out / "unspliced.wav", clean, rate)
    skip = int(6.37 * rate)
    cut = np.concatenate([hum[:27 * rate], hum[27 * rate + skip:]])[:40 * rate]
    nz = noise[:40 * rate].copy()
    nz[14 * rate:] *= 4
    _write_wav(out / "spliced.wav", cut + nz, rate)
    man["splices"] = {"noise": 14.0, "phase": 27.0}

    # 12 noise bursts in a room whose echo falls by 60 dB in 0.6 s
    rt60 = 0.6
    dry = np.zeros(24 * rate)
    for i in range(12):
        dry[int((0.3 + 2 * i) * rate):int((0.7 + 2 * i) * rate)] = rng.normal(0, 0.12, int(0.4 * rate))
    n = int(1.2 * rate)
    ir = rng.normal(0, 1, n) * 10 ** (-3 * np.arange(n) / rate / rt60)
    ir /= np.sqrt(np.sum(ir ** 2))
    _write_wav(out / "room.wav", signal.fftconvolve(dry, ir)[:dry.size] + rng.normal(0, 1e-4, dry.size), rate)
    man["rt60"] = rt60

    rate = 44100
    t = np.arange(6 * rate) / rate
    pair = [0.25 * np.sin(2 * np.pi * 500 * t), 0.125 * np.sin(2 * np.pi * 1500 * t)]
    _write_wav(out / "stereo.wav", np.stack(pair, 1), rate)
    ffmpeg = _find_ffmpeg()
    if ffmpeg:
        import subprocess

        subprocess.run([ffmpeg, "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=25:duration=8",
                        "-f", "lavfi", "-i", "sine=frequency=880:sample_rate=48000:duration=8", "-c:v", "libx264",
                        "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
                        str(out / "clip_with_sound.mp4")], check=True)
    (out / "manifest.json").write_text(json.dumps(man), encoding="utf-8")
    return man


def _to_utc(dt: str, offset: str) -> str:
    from datetime import datetime

    d = datetime.strptime(f"{dt}{offset}", "%Y:%m:%d %H:%M:%S%z")
    return d.astimezone(tz=None).astimezone(__import__("datetime").UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


# ---------------------------------------------------------------- phase 8: a made-up world for Terrain & horizon

#: a flat plain, a single cone mountain, and hilly land with three places the photo could be from
TERRAIN = {
    "flat": (10.0, 10.0, 100.0),
    "cone": {"lat": 20.0, "lon": 20.0, "azimuth": 60.0, "distance": 8000.0, "height": 1500.0, "radius": 3000.0},
    "hills": {"A": (45.02, 7.02), "B": (45.00, 7.10), "C": (44.95, 7.03)},
    "photo": {"from": "B", "heading": 150.0, "pitch": 6.0, "roll": 1.5, "f35": 28.0},
}


def terrain_height(lat: np.ndarray, lon: np.ndarray) -> np.ndarray:
    """Metres above sea level anywhere in the made-up world."""
    from pyproj import Geod

    h = np.full(lat.shape, TERRAIN["flat"][2])
    c = TERRAIN["cone"]
    near = (np.abs(lat - c["lat"]) < 3) & (np.abs(lon - c["lon"]) < 3)
    if near.any():
        g = Geod(ellps="WGS84")
        x, y, _ = g.fwd(c["lon"], c["lat"], c["azimuth"], c["distance"])
        n = int(near.sum())
        d = g.inv(np.full(n, x), np.full(n, y), lon[near], lat[near])[2]
        h[near] = c["height"] * np.clip(1 - np.asarray(d) / c["radius"], 0, None)
    hills = (np.abs(lat - 45) < 3) & (np.abs(lon - 7) < 3)
    if hills.any():
        rng = np.random.default_rng(8)
        ky, kx = (lat[hills] - 45) * 111.2, (lon[hills] - 7) * 78.8  # km
        out = np.full(ky.shape, 500.0)
        for _ in range(90):
            cx, cy, r, top = rng.uniform(-28, 28), rng.uniform(-28, 28), rng.uniform(0.7, 2.6), rng.uniform(150, 1300)
            # keep the three places in open valleys
            if any(np.hypot((o - 7) * 78.8 - cx, (a - 45) * 111.2 - cy) < 1.9 * r
                   for a, o in TERRAIN["hills"].values()):
                continue
            out += top * np.exp(-((kx - cx) ** 2 + (ky - cy) ** 2) / (2 * r * r))
        h[hills] = out
    return h


@lru_cache(2000)
def terrain_tile(z: int, x: int, y: int) -> bytes:
    """One elevation tile of the made-up world, in the format of the public tiles."""
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
    from app.services.terrain import encode_terrarium

    n = 256 * 2**z
    mx, my = (x * 256 + np.arange(256) + 0.5) / n, (y * 256 + np.arange(256) + 0.5) / n
    lon, lat = np.meshgrid(mx * 360 - 180, np.degrees(np.arctan(np.sinh(np.pi * (1 - 2 * my)))))
    return encode_terrarium(terrain_height(lat, lon))


def _square(kind: int, lat: float, lon: float, side_m: float, tags: dict) -> dict:
    d = side_m / 2 / 111_320
    e = d / math.cos(math.radians(lat))
    ring = [(-1, -1), (-1, 1), (1, 1), (1, -1), (-1, -1)]
    return {"type": "way", "id": kind, "tags": tags,
            "geometry": [{"lat": lat + a * d, "lon": lon + b * e} for a, b in ring]}


# A made-up town: a mosque 80 m from the edge of a football pitch, and another mosque with no pitch near it.
_MOSQUE = {"amenity": "place_of_worship", "religion": "muslim"}
_PITCH = {"leisure": "pitch", "sport": "soccer"}
TOWN = {"osm3s": {"timestamp_osm_base": "2026-12-01T00:00:00Z"}, "elements": [
    {"type": "node", "id": 1, "lat": 25.2875, "lon": 51.5333, "tags": {**_MOSQUE, "name": "First Mosque"}},
    _square(2, 25.2875 + 130 / 111_320, 51.5333, 100, _PITCH),
    {"type": "node", "id": 3, "lat": 25.2975, "lon": 51.5433, "tags": {**_MOSQUE, "name": "Far Mosque"}},
    # a park as OpenStreetMap really sends it: a relation whose outline comes in two pieces, with a hole for a lake
    {"type": "relation", "id": 4, "tags": {"type": "multipolygon", "leisure": "park", "name": "Big Park"}, "members": [
        {"type": "way", "ref": 41, "role": "outer", "geometry": [
            {"lat": a, "lon": o} for a, o in ((25.33, 51.53), (25.33, 51.55), (25.35, 51.55))]},
        {"type": "way", "ref": 42, "role": "outer", "geometry": [
            {"lat": a, "lon": o} for a, o in ((25.35, 51.55), (25.35, 51.53), (25.33, 51.53))]},
        {"type": "way", "ref": 43, "role": "inner", "geometry": _square(0, 25.336, 51.536, 400, {})["geometry"]}]},
    {"type": "node", "id": 5, "lat": 25.342, "lon": 51.542, "tags": {"amenity": "fountain", "name": "Park Fountain"}},
    {"type": "node", "id": 6, "lat": 25.336, "lon": 51.536, "tags": {"amenity": "fountain", "name": "Lake Fountain"}},
]}


def made_weather(path: str) -> dict:
    """Clear and dry, except on every 10th of a month: cloudy, with rain from 12:00 to 14:59 UTC."""
    from datetime import datetime, timedelta
    from urllib.parse import parse_qs, urlparse

    q = {k: v[0] for k, v in parse_qs(urlparse(path).query).items()}
    at, last = (datetime.strptime(q[k], "%Y%m%d") for k in ("start", "end"))
    out: dict[str, dict[str, float]] = {k: {} for k in q["parameters"].split(",")}
    while at < last + timedelta(days=1):
        wet = at.day == 10
        row = {"T2M": 20 + 5 * math.sin((at.hour - 6) / 24 * 2 * math.pi), "RH2M": 50, "WS10M": 5,
               "WD10M": 180 if wet else 0, "PRECTOTCORR": 2.0 if wet and 12 <= at.hour < 15 else 0,
               "CLOUD_AMT": 95 if wet else 5}
        for k, hours in out.items():
            hours[at.strftime("%Y%m%d%H")] = row[k]
        at += timedelta(hours=1)
    return {"properties": {"parameter": out}}


def made_sky() -> bytes:
    """Blue sea, brown land in the east and one white cloud."""
    img = Image.new("RGB", (900, 900), (18, 50, 90))
    d = ImageDraw.Draw(img)
    d.rectangle([450, 0, 899, 899], fill=(150, 125, 90))
    d.ellipse([200, 150, 420, 300], fill=(245, 245, 245))
    return _jpeg(img, 90)


def terrain_server(port: int = 0):
    """A local tile server for tests, so they never need the internet. ``.asked`` lists the tiles it was asked for."""
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:  # name fixed by the base class
            from urllib.parse import parse_qs

            text = self.rfile.read(int(self.headers["Content-Length"])).decode()
            if self.path.startswith("/lookup/"):
                return self.look_up()
            self.server.questions.append(parse_qs(text)["data"][0])
            self.answer(json.dumps(TOWN).encode(), "application/json")

        def do_GET(self) -> None:  # name fixed by the base class
            self.server.asked.append(self.path)
            if self.path.startswith("/lookup/"):
                return self.look_up()
            if self.path.startswith("/weather?"):
                return self.answer(json.dumps(made_weather(self.path)).encode(), "application/json")
            if self.path.startswith("/sky?"):
                return self.answer(made_sky(), "image/jpeg")
            if self.path.startswith("/search?"):
                return self.names()
            try:
                z, x, y = (int(v) for v in self.path.removesuffix(".png").strip("/").split("/"))
                body = terrain_tile(z, x, y)
            except ValueError:
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def look_up(self) -> None:
            import lookup_answers

            status, kind, body = lookup_answers.answer(self.path.removeprefix("/lookup"))
            self.answer(body, kind, status)

        def answer(self, body: bytes, kind: str, status: int = 200) -> None:
            self.send_response(status)
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def names(self) -> None:
            """Answers like the place search of OpenStreetMap: it knows only the made-up market."""
            hits = [{"lat": str(round(25.2875 + i / 100, 4)), "lon": "51.5333",
                     "name": "Sample Market", "type": "marketplace",
                     "display_name": f"Sample Market, Street {i + 1}, Sampletown",
                     "boundingbox": [str(25.286 + i / 100), str(25.289 + i / 100), "51.531", "51.535"]}
                    for i in range(2)] if "market" in self.path.lower() else []
            body = json.dumps(hits).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_a) -> None:
            pass

    class Server(ThreadingHTTPServer):
        request_queue_size = 128  # with the default of 5, Windows refuses some of Trace's requests on a busy PC

    server = Server(("127.0.0.1", port), Handler)
    server.asked, server.questions = [], []
    return server


def terrain_photo(angle_deg: list[float], out: Path, noise: float = 6) -> dict:
    """A drawn "photo" of a horizon with camera data in EXIF. Returns the skyline as heights per column."""
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
    from app.services import horizon as hz

    cam, w, h = TERRAIN["photo"], 1500, 1000
    fov = hz.fov_from_35mm(cam["f35"], w / h)
    az = np.arange(-70, 70, 0.05)
    x, y = hz.project(az, hz.lookup(np.asarray(angle_deg), cam["heading"] + az), w / h, fov, cam["pitch"], cam["roll"])
    line = np.interp((np.arange(w) + 0.5) / w, x, y) * h
    rows, rng = np.arange(h)[:, None], np.random.default_rng(88)
    sky = np.stack([150 + 50 * rows / h, 180 + 35 * rows / h, np.full(rows.shape, 225.0)], -1)
    land = np.stack([85 - 30 * rows / h, 95 - 25 * rows / h, 80 - 35 * rows / h], -1)
    cover = np.clip(rows + 1 - line[None, :], 0, 1)[..., None]
    img = sky * (1 - cover) + land * cover + rng.normal(0, noise, (h, w, 1)) * (0.4 + cover)
    exif = Image.Exif()
    exif[0x010F], exif[0x0110] = "TraceCam", "Skyline 1"
    exif.get_ifd(0x8769)[0xA405] = round(cam["f35"])
    out.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(np.clip(img, 0, 255).astype(np.uint8)).save(out, quality=93, exif=exif)
    return {"fov": fov, "line": np.interp((np.arange(hz.COLS) + 0.5) / hz.COLS, x, y).tolist()}


def make_phase8(out: Path) -> dict:
    """The skyline photo, made from the exact horizon of place B (every ray through the made-up world, no tiles)."""
    from pyproj import Geod

    lat, lon = TERRAIN["hills"][TERRAIN["photo"]["from"]]
    d = np.r_[np.arange(30.0, 4000, 12), np.arange(4000.0, 25_000, 40)]
    eye = float(terrain_height(np.array([lat]), np.array([lon]))[0]) + 1.6
    angles = []
    for az in np.arange(0, 360, 0.25):
        x, y, _ = Geod(ellps="WGS84").fwd(np.full(d.size, lon), np.full(d.size, lat), np.full(d.size, az), d)
        h = terrain_height(np.asarray(y), np.asarray(x))
        angles.append(float(np.degrees(np.arctan(((h - eye - d**2 * 0.87 / (2 * 6371000)) / d).max()))))
    return {**terrain_photo(angles, out / "skyline.jpg"), "angles": angles}


def mug_picture(size: int = 640) -> Image.Image:
    """A red mug with a pale stripe, drawn as a solid with light on it: something the 3D maker can work with."""
    def solid(p: np.ndarray) -> np.ndarray:
        x, y, z = p[..., 0], p[..., 1], p[..., 2]
        ring = np.hypot(x, z)
        d = np.stack([ring - 0.95, np.abs(y) - 1.15], -1)
        body = np.minimum(d.max(-1), 0) + np.linalg.norm(np.maximum(d, 0), axis=-1) - 0.05
        hole = np.maximum(ring - 0.82, -1.0 - y)
        handle = np.hypot(np.hypot(x - 1.0, y) - 0.6, z) - 0.13
        return np.minimum(np.maximum(body, -hole), np.maximum(handle, 0.9 - ring))

    v, u = np.mgrid[0:size, 0:size] / size * 2 - 1
    tilt = np.radians(28)
    right, up = np.array([1.0, 0, 0]), np.array([0, np.cos(tilt), -np.sin(tilt)])
    ahead = np.array([0, -np.sin(tilt), -np.cos(tilt)])
    p = (u[..., None] * 2.1 + 0.25) * right - v[..., None] * 2.1 * up - ahead * 5
    for _ in range(90):
        p = p + solid(p)[..., None] * 0.9 * ahead
    hit = np.abs(solid(p)) < 0.01
    e = 1e-3
    n = np.stack([solid(p + e * a) - solid(p - e * a) for a in np.eye(3)], -1)
    n /= np.linalg.norm(n, axis=-1, keepdims=True) + 1e-9
    light = np.array([-0.5, 0.65, 0.58])
    shade = 0.32 + 0.68 * np.clip(n @ light, 0, 1)
    shine = np.clip(n @ (light - ahead) / np.linalg.norm(light - ahead), 0, 1) ** 60
    paint = np.where((np.abs(p[..., 1]) < 0.35)[..., None], [236, 224, 200], [190, 22, 30])
    back = (178 - 34 * (v[..., None] + 1)) * np.array([1.0, 1.02, 1.06])
    img = np.where(hit[..., None], paint * shade[..., None] + 90 * shine[..., None], back)
    return Image.fromarray(np.clip(img, 0, 255).astype("uint8"))


def room_seen_from_a_ball(d: np.ndarray) -> np.ndarray:
    """A made-up room as seen from the ball. ``d``: directions, x to the photo's right, y down, z to the camera."""
    out = np.full((*d.shape[:-1], 3), 40, np.float32)
    ahead = np.maximum(d[..., 2:], 1e-6)
    # the word FOX on a wall in front of the ball, written for somebody who stands at the ball
    sign = np.full((200, 400, 3), 230, np.uint8)
    cv2.putText(sign, "FOX", (40, 145), cv2.FONT_HERSHEY_DUPLEX, 4.4, (20, 20, 20), 12)
    u, v = -d[..., 0] / ahead[..., 0] * 260 + 200, d[..., 1] / ahead[..., 0] * 260 + 100
    seen = cv2.remap(sign, u.astype(np.float32), v.astype(np.float32), cv2.INTER_LINEAR, borderValue=(0, 0, 0))
    on = (d[..., 2] > 0.1) & (u > 0) & (u < 399) & (v > 0) & (v < 199)
    out[on] = seen[on]
    lamp = np.array([-1.0, 0, 0])  # straight to the right of somebody who looks at the camera
    out[(d @ lamp) > np.cos(np.radians(8))] = (250, 40, 40)
    return out


def mirror_ball(size: int, reach: float = 1.0) -> np.ndarray:
    """The ball that shows it. ``reach`` under 1 is the front of a bigger ball, such as an eye."""
    v, u = (np.mgrid[0:size, 0:size] + 0.5) / size * 2 - 1
    r2 = (u * u + v * v) * reach**2
    n = np.stack([u * reach, v * reach, np.sqrt(np.maximum(1 - r2, 0))], -1)
    d = 2 * n[..., 2:] * n - np.array([0, 0, 1.0])
    img = np.where((u * u + v * v <= 1)[..., None], room_seen_from_a_ball(d), 128)
    return np.clip(img, 0, 255).astype(np.uint8)


def poster_wall(w: int = 1200, h: int = 800) -> np.ndarray:
    """A flat wall with plenty of different marks on it."""
    rng = np.random.default_rng(4)
    img = np.full((h, w, 3), 200, np.uint8)
    for _ in range(260):
        x, y, s = int(rng.integers(0, w)), int(rng.integers(0, h)), int(rng.integers(8, 60))
        colour = tuple(int(v) for v in rng.integers(0, 255, 3))
        if rng.random() < 0.5:
            cv2.rectangle(img, (x, y), (x + s, y + int(s * rng.uniform(0.4, 2))), colour, -1)
        else:
            cv2.putText(img, "ABKRST"[int(rng.integers(0, 6))], (x, y), cv2.FONT_HERSHEY_SIMPLEX, s / 22, colour, 3)
    return cv2.GaussianBlur(img, (3, 3), 0)


def make_phase9v(out: Path) -> dict:
    root = out / "phase9v"
    root.mkdir(parents=True, exist_ok=True)
    if not (root / "mug.jpg").exists():  # takes a few seconds to draw
        mug_picture().save(root / "mug.jpg", quality=93)
    wall = poster_wall()
    cv2.imwrite(str(root / "wall-a.jpg"), wall[..., ::-1])
    corners = np.array([[150, 90], [1010, 40], [1100, 760], [90, 650]], np.float32)
    size = (900, 700)
    away = cv2.getPerspectiveTransform(corners, np.array([[0, 0], [size[0], 0], size, [0, size[1]]], np.float32))
    later = wall.copy()
    cv2.circle(later, (640, 420), 55, (250, 250, 250), -1)  # the one thing that is new in the second picture
    cv2.imwrite(str(root / "wall-b.jpg"), cv2.warpPerspective(later, away, size)[..., ::-1])
    room = np.full((900, 1200, 3), 128, np.uint8)
    room[150:750, 300:900] = mirror_ball(600)
    cv2.imwrite(str(root / "ball.jpg"), room[..., ::-1])
    chat = Image.new("RGB", (1179, 2556), (18, 22, 28))
    d = ImageDraw.Draw(chat)
    for i, (left, width) in enumerate([(60, 640), (420, 700), (60, 820), (520, 600), (60, 420)]):
        d.rounded_rectangle((left, 420 + i * 330, left + width, 650 + i * 330), 48,
                            fill=(44, 52, 62) if left == 60 else (22, 92, 70))
    chat.save(root / "chat.png")
    return {"mug": "phase9v/mug.jpg", "wall": ["phase9v/wall-a.jpg", "phase9v/wall-b.jpg"], "ball": "phase9v/ball.jpg",
            "screenshot": "phase9v/chat.png"}


# A post and its shadow in Cairo at a moment NASA JPL Horizons gives the sun for: azimuth 110.627049°, elevation
# 31.271540° without air. Refraction lifts it by 0.0265°. So the scene does not depend on Trace's own sun code.
SHADOW = {"lat": 30.0444, "lon": 31.2357, "utc": "2025-03-20T06:30:00Z", "date": "2025-03-20", "clock": "08:30",
          "tz": "Africa/Cairo", "azimuth": 110.627049, "elevation": 31.271540 + 0.0265, "f35": 28, "heading": 250.0,
          "pitch": -7.0, "eye": 1.6, "foot": (-1.2, 6.0), "height": 1.8, "size": (1500, 1000)}


def make_phase9p(out: Path) -> dict:
    """A drawn photo of a post on flat ground. Returns where its foot, top and shadow end are (0..1)."""
    from PIL import ImageDraw

    s, (w, h), up = SHADOW, SHADOW["size"], 3
    f = w / 36 * s["f35"]  # the 35 mm focal length belongs to the diagonal of a 3:2 picture, so to its width too
    sin, cos = np.sin(np.radians(s["pitch"])), np.cos(np.radians(s["pitch"]))

    def put(x: float, y: float, z: float) -> tuple[float, float]:
        z -= s["eye"]
        forward, rise = y * cos + z * sin, -y * sin + z * cos
        return 0.5 + f * x / forward / w, 0.5 - f * rise / forward / h

    (fx, fy), length = s["foot"], s["height"] / np.tan(np.radians(s["elevation"]))
    way = np.radians(s["azimuth"] + 180 - s["heading"])
    dx, dy = np.sin(way), np.cos(way)
    tip, half = (fx + length * dx, fy + length * dy), 0.03
    img = Image.new("RGB", (w * up, h * up), (172, 200, 226))
    d = ImageDraw.Draw(img)

    def shape(points: list[tuple[float, float]], colour: tuple[int, int, int]) -> None:
        d.polygon([(x * w * up, y * h * up) for x, y in points], fill=colour)

    level = 0.5 + f * np.tan(np.radians(s["pitch"])) / h
    shape([(0, level), (1, level), (1, 1), (0, 1)], (196, 178, 142))
    side = (dy * half, -dx * half)
    shape([put(fx + side[0], fy + side[1], 0), put(tip[0] + side[0], tip[1] + side[1], 0),
           put(tip[0] - side[0], tip[1] - side[1], 0), put(fx - side[0], fy - side[1], 0)], (112, 98, 78))
    shape([put(fx - half, fy, 0), put(fx + half, fy, 0), put(fx + half, fy, s["height"]),
           put(fx - half, fy, s["height"])], (64, 46, 40))
    img = img.resize((w, h), Image.Resampling.LANCZOS)
    noisy = np.asarray(img, dtype=float) + np.random.default_rng(9).normal(0, 4, (h, w, 1))
    exif = Image.Exif()
    exif[0x010F], exif[0x0110] = "TraceCam", "Shadow 1"
    exif.get_ifd(0x8769)[0xA405] = s["f35"]
    path = out / "phase9p" / "shadow.jpg"
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(np.clip(noisy, 0, 255).astype(np.uint8)).save(path, quality=93, exif=exif)
    return {"base": put(fx, fy, 0), "top": put(fx, fy, s["height"]), "tip": put(*tip, 0),
            "horizon": ((0.05, level), (0.95, level)), "shadow_direction": (s["azimuth"] + 180) % 360,
            "shadow_m": float(length)}


def turning_camera(yaws_deg: list[float], size: tuple[int, int] = (640, 400), fov_deg: float = 60,
                   seed: int = 11) -> list[np.ndarray]:
    """What a camera that turns on the spot sees of a made-up scene painted around it."""
    rng = np.random.default_rng(seed)
    w, h = size
    pw, ph = 4096, 1024  # 180 x 45 degrees
    scene = Image.fromarray((rng.random((8, 32, 3)) * 255).astype(np.uint8)).resize((pw, ph), Image.Resampling.BICUBIC)
    d = ImageDraw.Draw(scene)
    for _ in range(420):
        x, y, r = int(rng.integers(0, pw)), int(rng.integers(0, ph)), int(rng.integers(8, 60))
        box, col = [x, y, x + r, y + int(rng.integers(8, 60))], tuple(int(v) for v in rng.integers(0, 255, 3))
        (d.rectangle if rng.random() < 0.6 else d.ellipse)(box, fill=col)
    around = np.asarray(scene)
    f = w / 2 / math.tan(math.radians(fov_deg / 2))
    x, y = np.meshgrid(np.arange(w) - (w - 1) / 2, np.arange(h) - (h - 1) / 2)
    out = []
    for yaw in yaws_deg:
        side = np.degrees(np.arctan2(x, f)) + yaw
        up = np.degrees(np.arctan2(y, np.hypot(x, f)))
        out.append(cv2.remap(around, ((side + 90) / 180 * pw).astype(np.float32),
                             ((up + 22.5) / 45 * ph).astype(np.float32), cv2.INTER_LINEAR,
                             borderMode=cv2.BORDER_REPLICATE))
    return out


def make_phase11(out: Path) -> Path:
    """Overlapping photos and a panning video, a file with a ZIP behind it, and one with the marks of an AI program."""
    import shutil
    import subprocess
    import tempfile
    import zipfile

    d = out / "phase11"
    d.mkdir(parents=True, exist_ok=True)
    for i, img in enumerate(turning_camera([-30, 0, 30])):
        (d / f"turn_{i + 1}.jpg").write_bytes(_jpeg(Image.fromarray(img), 92))
    if ffmpeg := _find_ffmpeg():
        work = Path(tempfile.mkdtemp(prefix="trace-pan-"))
        for i, img in enumerate(turning_camera([float(v) for v in np.linspace(-30, 30, 60)])):
            Image.fromarray(img).save(work / f"{i:03d}.png")
        subprocess.run([ffmpeg, "-y", "-v", "error", "-framerate", "15", "-i", str(work / "%03d.png"), "-c:v",
                        "libx264", "-crf", "18", "-pix_fmt", "yuv420p", str(d / "pan.mp4")], check=True)
        shutil.rmtree(work)
    packed = io.BytesIO()
    with zipfile.ZipFile(packed, "w") as z:
        z.writestr("note.txt", "Hidden behind the picture.")
    (d / "with_zip.jpg").write_bytes(_jpeg(_scene(41), 90) + packed.getvalue())
    from PIL.PngImagePlugin import PngInfo

    said = PngInfo()
    said.add_text("parameters", "a lighthouse at night\nSteps: 20, Sampler: Euler a, CFG scale: 7, Seed: 1")
    _scene(42).save(d / "made_by_ai.png", pnginfo=said)
    return d


def main() -> None:
    out = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parents[1] / "fixtures"
    paths = make_basic(out / "basic")
    print(f"Wrote {len(paths)} files to {out / 'basic'}")
    man = make_phase1(out / "phase1")
    print(f"Wrote {len(man['files'])} files to {out / 'phase1'}")
    man2 = make_phase2(out / "phase2")
    print(f"Wrote platform exports ({len(man2['facebook']['posts'])} Facebook, {len(man2['instagram']['posts'])} "
          f"Instagram posts), TikTok JSON and a capture site to {out / 'phase2'}")
    make_phase3(out / "phase3")
    print(f"Wrote timeline event CSVs and capture-after-post photos to {out / 'phase3'}")
    make_phase4(out / "phase4")
    print(f"Wrote viewer fixtures (filter base, spliced JPEG, copy-move image, frame-coded video) to {out / 'phase4'}")
    make_phase5(out / "phase5")
    print(f"Wrote Texts & Objects fixtures (English/Arabic signs, sign video, car + cat photos) to {out / 'phase5'}")
    make_phase6(out / "phase6")
    print(f"Wrote board fixtures (OBJ / PLY / GLB house, two scene pictures) to {out / 'phase6'}")
    make_phase7(out / "phase7")
    print(f"Wrote Audio Lab fixtures (tones, mains hum, upsampled, spliced, room, stereo) to {out / 'phase7'}")
    make_phase8(out / "phase8")
    print(f"Wrote the skyline photo to {out / 'phase8'}")
    make_phase9v(out)
    print(f"Wrote the mug picture for the 3D maker to {out / 'phase9v'}")
    make_phase9p(out)
    print(f"Wrote the picture of a post and its shadow to {out / 'phase9p'}")
    print(f"Wrote overlapping photos, a panning video and files with marks to {make_phase11(out)}")


if __name__ == "__main__":
    main()
