"""Per-item metadata extraction: capture time resolution, GPS, camera, image indicators, video stats,
perceptual hashes and thumbnails.

Capture-time resolution order (SPEC §5), the winner is recorded in capture_time_source:
  1. EXIF DateTimeOriginal + OffsetTimeOriginal   (no offset → case timezone assumed, said so)
  2. QuickTime com.apple.quicktime.creationdate    (Keys:CreationDate, carries its own offset)
  3. ffprobe creation_time                          (UTC by QuickTime convention)
  4. platform export taken_timestamp                (Phase 2 importers)
  5. source file modified time                      (flagged weak)
"""

from __future__ import annotations

import hashlib
import io
import json
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import imagehash
import numpy as np
from PIL import Image, ImageOps

from app.services import tools

ANALYSIS_VERSION = 2  # 2: photos imported together with a 3D model had lost their metadata

try:  # HEIC/HEIF/AVIF support for Pillow
    import pillow_heif

    pillow_heif.register_heif_opener()
except ImportError:  # pragma: no cover
    pass

Image.MAX_IMAGE_PIXELS = 400_000_000  # forensic images can be large; still guard decompression bombs

# IJG standard tables (natural order) for JPEG quality estimation
STD_LUMA = [16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56,
            14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92,
            49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99]
STD_CHROMA = [17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99,
              47, 66, 99, 99, 99, 99, 99, 99] + [99] * 32

METADATA_GROUPS = ("IFD0", "ExifIFD", "GPS", "IFD1", "InteropIFD", "XMP", "IPTC", "MakerNotes", "ICC-header")


@dataclass
class Extracted:
    fields: dict[str, Any] = field(default_factory=dict)
    hashes: list[dict[str, Any]] = field(default_factory=list)
    errors: list[str] = field(default_factory=list)


# --- tag helpers ------------------------------------------------------------------------------


def tag(md: dict[str, Any], name: str, groups: tuple[str, ...] = ()) -> Any:
    """Find a tag by name, preferring the given ExifTool group order, then any group."""
    for g in groups:
        v = md.get(f"{g}:{name}")
        if v not in (None, ""):
            return v
    for k, v in md.items():
        if k.split(":", 1)[-1] == name and v not in (None, ""):
            return v
    return None


def _clean_str(v: Any) -> str | None:
    if v is None:
        return None
    s = str(v).strip().strip("\x00").strip()
    return s or None


def parse_exif_datetime(value: Any) -> tuple[datetime | None, str | None]:
    """'2024:05:01 13:00:00[.123][+03:00|Z]' → (datetime, offset string or None)."""
    if not value or not isinstance(value, str):
        return None, None
    s = value.strip()
    if s.startswith("0000"):
        return None, None
    offset = None
    main = s
    if s.endswith("Z"):
        main, offset = s[:-1], "+00:00"
    elif len(s) > 19 and s[-6] in "+-" and s[-3] == ":":
        main, offset = s[:-6], s[-6:]
    for fmt in ("%Y:%m:%d %H:%M:%S.%f", "%Y:%m:%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S.%f", "%Y-%m-%dT%H:%M:%S",
                "%Y-%m-%d %H:%M:%S"):
        try:
            dt = datetime.strptime(main, fmt)
            break
        except ValueError:
            continue
    else:
        return None, None
    if dt.year < 1971:  # 0 / epoch placeholders written by encoders
        return None, None
    return dt, offset


def _apply_offset(dt: datetime, offset: str) -> datetime:
    sign = 1 if offset[0] == "+" else -1
    h, m = offset[1:].split(":")
    return (dt - sign * timedelta(hours=int(h), minutes=int(m))).replace(tzinfo=UTC)


def iso_utc(dt: datetime) -> str:
    return dt.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ") if dt.microsecond == 0 else \
        dt.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def resolve_capture_time(exif: dict[str, Any], probe: dict[str, Any] | None, source_mtime: str | None,
                         case_tz: str, export_taken: str | None = None,
                         export_label: str = "Platform export taken_timestamp") -> dict[str, Any]:
    # 1. EXIF DateTimeOriginal (+ OffsetTimeOriginal)
    dto, off_inline = parse_exif_datetime(tag(exif, "DateTimeOriginal", ("ExifIFD", "XMP-exif", "XMP-photoshop")))
    if dto:
        off = off_inline or _clean_str(tag(exif, "OffsetTimeOriginal", ("ExifIFD",))) or \
            _clean_str(tag(exif, "OffsetTime", ("ExifIFD",)))
        if off and len(off) == 6:
            return {"capture_time_utc": iso_utc(_apply_offset(dto, off)), "tz_offset": off,
                    "capture_time_source": "EXIF DateTimeOriginal + OffsetTimeOriginal", "capture_time_weak": False}
        local = dto.replace(tzinfo=ZoneInfo(case_tz))
        return {"capture_time_utc": iso_utc(local), "tz_offset": None, "capture_time_weak": False,
                "capture_time_source": f"EXIF DateTimeOriginal (no offset in file, project timezone {case_tz} assumed)"}
    # 2. QuickTime com.apple.quicktime.creationdate
    qt, qt_off = parse_exif_datetime(tag(exif, "CreationDate", ("Keys", "ItemList", "UserData")))
    if qt and qt_off:
        return {"capture_time_utc": iso_utc(_apply_offset(qt, qt_off)), "tz_offset": qt_off,
                "capture_time_source": "QuickTime com.apple.quicktime.creationdate", "capture_time_weak": False}
    # 3. ffprobe creation_time
    if probe:
        ct = (probe.get("format", {}).get("tags", {}) or {}).get("creation_time")
        if not ct:
            for s in probe.get("streams", []):
                ct = (s.get("tags") or {}).get("creation_time")
                if ct:
                    break
        dt, _ = parse_exif_datetime(ct)
        if dt:
            return {"capture_time_utc": iso_utc(dt.replace(tzinfo=UTC)), "tz_offset": None, "capture_time_weak": False,
                    "capture_time_source": "ffprobe creation_time (UTC by container convention)"}
    # 4. platform export taken_timestamp
    if export_taken:
        return {"capture_time_utc": export_taken, "tz_offset": None, "capture_time_weak": False,
                "capture_time_source": export_label}
    # 5. source file modified time
    if source_mtime:
        return {"capture_time_utc": source_mtime, "tz_offset": None, "capture_time_weak": True,
                "capture_time_source": "Source file modified time (weak — changes when files are copied)"}
    return {"capture_time_utc": None, "tz_offset": None, "capture_time_weak": False,
            "capture_time_source": "No time found"}


def resolve_gps(exif: dict[str, Any]) -> dict[str, Any]:
    lat = tag(exif, "GPSLatitude", ("Composite",))
    lon = tag(exif, "GPSLongitude", ("Composite",))
    try:
        latf, lonf = float(lat), float(lon)
    except (TypeError, ValueError):
        return {"gps_lat": None, "gps_lon": None, "gps_alt": None, "gps_source": None}
    if not (-90 <= latf <= 90 and -180 <= lonf <= 180) or (latf == 0 and lonf == 0):
        return {"gps_lat": None, "gps_lon": None, "gps_alt": None, "gps_source": None}
    # Composite values are signed. If only raw GPS group values exist, apply the refs.
    if not any(k.startswith("Composite:GPSLatitude") for k in exif):
        if str(tag(exif, "GPSLatitudeRef", ("GPS",)) or "N").upper().startswith("S"):
            latf = -abs(latf)
        if str(tag(exif, "GPSLongitudeRef", ("GPS",)) or "E").upper().startswith("W"):
            lonf = -abs(lonf)
    alt = tag(exif, "GPSAltitude", ("Composite", "GPS"))
    try:
        altf: float | None = float(alt) if alt is not None else None
    except (TypeError, ValueError):
        altf = None
    src_group = next((k.split(":")[0] for k in exif if k.endswith(":GPSCoordinates")), None)
    source = "QuickTime GPSCoordinates" if src_group else ("EXIF GPS" if any(k.startswith("GPS:") for k in exif)
                                                         else "XMP GPS")
    return {"gps_lat": latf, "gps_lon": lonf, "gps_alt": altf, "gps_source": source}


# --- images -----------------------------------------------------------------------------------


def estimate_jpeg_quality(qtables: dict[int, list[int]]) -> int | None:
    """IJG-style estimate from the luminance table's scaling relative to the standard table."""
    if not qtables or 0 not in qtables:
        return None
    luma = list(qtables[0])
    if len(luma) != 64:
        return None
    if all(v == 1 for v in luma):
        return 100
    scale = sum(luma) / sum(STD_LUMA) * 100
    q = (200 - scale) / 2 if scale <= 100 else 5000 / scale
    return int(round(max(1, min(100, q))))


def image_hashes(img: Image.Image) -> dict[str, str]:
    return {"phash": str(imagehash.phash(img)), "dhash": str(imagehash.dhash(img)),
            "ahash": str(imagehash.average_hash(img))}


def hamming(a: str, b: str) -> int:
    return bin(int(a, 16) ^ int(b, 16)).count("1")


def _exif_thumbnail(path: Path) -> bytes | None:
    try:
        import piexif

        thumb: bytes | None = piexif.load(str(path)).get("thumbnail")
        return thumb or None
    except Exception:  # noqa: BLE001 - not every JPEG has parseable EXIF
        return None


def analyse_image(path: Path, mime: str, exif: dict[str, Any], thumb_out: Path, res: Extracted) -> None:
    f = res.fields
    has_meta = any(k.split(":")[0] in METADATA_GROUPS or k.split(":")[0].startswith("XMP") for k in exif)
    f["has_exif"] = has_meta
    f["metadata_stripped"] = (not has_meta) and mime in ("image/jpeg", "image/heic", "image/heif", "image/webp")
    try:
        with Image.open(path) as im:
            im.load()
            f["width"], f["height"] = im.size
            f["codec"] = im.format
            if im.format == "JPEG":
                q = getattr(im, "quantization", None) or {}
                f["jpeg_quality"] = estimate_jpeg_quality(q)
                f["jpeg_qtables_json"] = json.dumps({str(k): list(v) for k, v in q.items()})
            frame = im.convert("RGBA" if "A" in im.getbands() else "RGB")
            f["pixel_sha256"] = hashlib.sha256(
                f"{frame.mode}:{frame.size[0]}x{frame.size[1]}:".encode() + frame.tobytes()).hexdigest()
            upright = ImageOps.exif_transpose(im.convert("RGB"))
            res.hashes.append({"frame_index": 0, "frame_ms": None, **image_hashes(upright)})
            thumb_out.parent.mkdir(parents=True, exist_ok=True)
            t = upright.copy()
            t.thumbnail((320, 320), Image.Resampling.LANCZOS)
            t.save(thumb_out, "JPEG", quality=82)
            # embedded EXIF thumbnail vs. the main image (indicator of editing after capture)
            if im.format == "JPEG":
                tb = _exif_thumbnail(path)
                if tb:
                    with Image.open(io.BytesIO(tb)) as ti:
                        ti_rgb = ti.convert("RGB")
                        main_small = im.convert("RGB").resize(ti_rgb.size, Image.Resampling.LANCZOS)
                        d = hamming(str(imagehash.phash(ti_rgb)), str(imagehash.phash(main_small)))
                        ar_main = im.size[0] / im.size[1]
                        ar_thumb = ti_rgb.size[0] / ti_rgb.size[1]
                        f["thumb_distance"] = d
                        f["thumb_mismatch"] = d > 12 or abs(ar_main - ar_thumb) > 0.05
                else:
                    f["thumb_mismatch"] = None
    except Exception as exc:  # noqa: BLE001 - corrupt/unsupported images are reported, not fatal
        res.errors.append(f"Image decode failed: {exc}")


# --- video / audio ----------------------------------------------------------------------------


def _ratio(s: str | None) -> float | None:
    if not s or s in ("0/0",):
        return None
    try:
        if "/" in s:
            a, b = s.split("/")
            return float(a) / float(b) if float(b) else None
        return float(s)
    except ValueError:
        return None


def apply_probe(probe: dict[str, Any], f: dict[str, Any]) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
    fmt = probe.get("format", {})
    streams = probe.get("streams", [])
    v = next((s for s in streams if s.get("codec_type") == "video" and not
              (s.get("disposition") or {}).get("attached_pic")), None)
    a = next((s for s in streams if s.get("codec_type") == "audio"), None)
    try:
        f["duration"] = round(float(fmt.get("duration")), 3) if fmt.get("duration") else None
    except ValueError:
        f["duration"] = None
    f["bitrate"] = int(fmt["bit_rate"]) if str(fmt.get("bit_rate", "")).isdigit() else None
    f["container"] = fmt.get("format_long_name") or fmt.get("format_name")
    f["encoder"] = (fmt.get("tags") or {}).get("encoder")
    if v:
        f["codec"] = v.get("codec_name")
        f["width"], f["height"] = v.get("width"), v.get("height")
        fps = _ratio(v.get("avg_frame_rate")) or _ratio(v.get("r_frame_rate"))
        f["fps"] = round(fps, 3) if fps else None
        rot = None
        for sd in v.get("side_data_list") or []:
            if "rotation" in sd:
                rot = int(float(sd["rotation"]))
        if rot is None and (v.get("tags") or {}).get("rotate"):
            rot = int(v["tags"]["rotate"])
        f["rotation"] = rot
        if not f.get("encoder"):
            f["encoder"] = (v.get("tags") or {}).get("encoder")
    if a:
        f["audio_codec"] = a.get("codec_name")
        f["audio_channels"] = a.get("channels")
        f["sample_rate"] = int(a["sample_rate"]) if str(a.get("sample_rate", "")).isdigit() else None
        if not v:
            f["codec"] = a.get("codec_name")
    return v, a


def analyse_video(path: Path, thumb_out: Path, res: Extracted) -> dict[str, Any] | None:
    try:
        probe = tools.ffprobe(path)
    except (RuntimeError, tools.ToolMissing) as exc:
        res.errors.append(str(exc))
        return None
    v, _a = apply_probe(probe, res.fields)
    dur = res.fields.get("duration") or 0.0
    if v:
        res.fields["keyframes"] = tools.count_keyframes(path)
        try:
            frames, interval = tools.sample_gray_frames(path, dur)
            for i, fr in enumerate(frames):
                img = Image.fromarray(fr, "L")
                res.hashes.append({"frame_index": i, "frame_ms": int(round(i * interval * 1000)),
                                   **image_hashes(img)})
        except (RuntimeError, tools.ToolMissing) as exc:
            res.errors.append(str(exc))
        if not tools.video_thumbnail(path, thumb_out, min(dur * 0.1, 5.0) if dur else 0):
            tools.video_thumbnail(path, thumb_out, 0)
    return probe


def analyse_audio(path: Path, res: Extracted) -> dict[str, Any] | None:
    try:
        probe = tools.ffprobe(path)
    except (RuntimeError, tools.ToolMissing) as exc:
        res.errors.append(str(exc))
        return None
    apply_probe(probe, res.fields)
    return probe


# --- entry point --------------------------------------------------------------------------------


def extract(path: Path, kind: str, mime: str, exif: dict[str, Any] | None, source_mtime: str | None,
            case_tz: str, thumb_out: Path, platform_hint: dict[str, Any] | None = None) -> Extracted:
    """platform_hint (from a platform export's media_metadata): {"taken", "taken_label", "lat", "lon",
    "gps_label"}. Used only when the file itself has no capture time / GPS (Meta strips EXIF)."""
    res = Extracted()
    exif = exif or {}
    f = res.fields
    probe: dict[str, Any] | None = None
    if kind == "image":
        analyse_image(path, mime, exif, thumb_out, res)
    elif kind == "video":
        probe = analyse_video(path, thumb_out, res)
    elif kind == "audio":
        probe = analyse_audio(path, res)

    hint = platform_hint or {}
    f.update(resolve_capture_time(exif, probe, source_mtime, case_tz, hint.get("taken"),
                                  hint.get("taken_label") or "Platform export taken_timestamp"))
    f.update(resolve_gps(exif))
    if f.get("gps_lat") is None and hint.get("lat") is not None and hint.get("lon") is not None:
        f.update({"gps_lat": hint["lat"], "gps_lon": hint["lon"], "gps_alt": None,
                  "gps_source": hint.get("gps_label") or "Platform export media_metadata"})
    f["make"] = _clean_str(tag(exif, "Make", ("IFD0", "QuickTime", "Keys", "XMP-tiff")))
    f["model"] = _clean_str(tag(exif, "Model", ("IFD0", "QuickTime", "Keys", "XMP-tiff")))
    f["software"] = _clean_str(tag(exif, "Software", ("IFD0", "XMP-xmp", "Keys"))) or \
        _clean_str(tag(exif, "CreatorTool", ("XMP-xmp",)))
    if kind != "image" and not f.get("width"):
        w, h = tag(exif, "ImageWidth"), tag(exif, "ImageHeight")
        f["width"] = int(w) if isinstance(w, int | float) else None
        f["height"] = int(h) if isinstance(h, int | float) else None
    f["raw_exiftool_json"] = json.dumps(exif, ensure_ascii=False, default=str) if exif else None
    f["ffprobe_json"] = json.dumps(probe, ensure_ascii=False) if probe else None
    return res


def hashes_to_int(hexes: list[str]) -> np.ndarray:
    return np.array([int(h, 16) for h in hexes], dtype=np.uint64)
