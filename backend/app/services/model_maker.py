"""Makes a 3D model from one picture, on this PC (SPEC §24).

The shape and its first colours come from TRELLIS.2, run by a program of its own (trellis.cpp in ``models/trellis``).
Then ``photo_paint`` puts the photo itself back on the side it shows. This file starts the program, turns what it
prints into progress, ends it when the job is cancelled, and stores the finished file as a new item that names the
picture it came from. ``maker_files`` fetches the program and its models.
"""

from __future__ import annotations

import contextlib
import io
import json
import os
import queue
import re
import secrets
import struct
import subprocess
import tempfile
import threading
import time
from collections import deque
from dataclasses import dataclass
from pathlib import Path
from statistics import median
from typing import Any

import numpy as np
from PIL import Image, ImageOps

from app.core import leash, paths
from app.core.case import CaseContext
from app.core.config import app_home
from app.core.jobs import JobContext, JobError
from app.models import Evidence
from app.services import landmark as lm
from app.services import photo_paint, reverse_search
from app.services.importer import ImportItem, import_items, remove_tree
from app.services.prereqs import CREATE_NO_WINDOW
from app.services.viewer import original_path

SOURCE = "made_3d"
MAKER = "TRELLIS.2 (trellis.cpp 0.8.1)"
GUESSED = "Made by a computer from one picture. The sides the picture does not show are guessed."
MOST_SIDE = 2400  # of the picture; more does not reach a 4096 pixel colour picture


@dataclass(frozen=True)
class Quality:
    grid: int  # the shape is worked out on a grid with this many steps
    colours: int  # side of the colour picture, in pixels
    triangles: int  # as many as the program makes, which keeps the most
    seconds: int  # measured on an RTX 3070 Ti
    needs_mb: int  # graphics memory, measured


QUALITY = {
    "quick": Quality(512, 2048, 150_000, 80, 2700),
    "detailed": Quality(1024, 4096, 300_000, 250, 5000),
}
TRIANGLES = (10_000, 50_000, 150_000, 300_000)
NEEDED = ("bin/trellis-cli.exe", "bin/ggml.dll", "pack/gltfpack.exe",
          *(f"w/{n}.gguf" for n in ("birefnet", "dinov3", "ss_flow", "ss_dec", "shape_flow_512", "shape_flow_1024",
                                    "shape_dec", "tex_flow_512", "tex_flow_1024", "tex_dec")))
# what the program prints when a step begins: what to say, and how far that is (measured)
SAY = {"1": "Finding the object", "2": "Finding the object", "3": "Working out the rough shape",
       "4": "Working out the fine shape", "5": "Building the surface", "6": "Working out the colours",
       "7": "Finishing the surface"}
PAINT_FROM = 0.88
QUICK_STEPS = {"1": 0.02, "2": 0.18, "3": 0.19, "4": 0.44, "5": 0.52, "6": 0.57, "7": 0.67, "8": PAINT_FROM}
FINE_STEPS = {"1": 0.02, "2": 0.07, "3": 0.08, "4": 0.17, "5": 0.39, "6": 0.47, "7": 0.62, "8": PAINT_FROM}
OUT_OF_MEMORY = re.compile(
    r"out of memory|alloc(ation)? failed|bad allocation|failed to allocate|not enough memory", re.I)


def home() -> Path:
    """Next to the program or the source code when it is there, otherwise with the settings, which always can be
    written to."""
    if env := os.environ.get("TRACE_MODELS"):
        return Path(env) / "trellis"
    found = paths.find("models/trellis")
    return app_home() / "models" / "trellis" if paths.PACKAGED and not found.exists() else found


def card() -> tuple[int, int] | None:
    """Memory of the NVIDIA card in MB: all of it, and what is in use. None without such a card."""
    try:
        out = subprocess.run(["nvidia-smi", "--query-gpu=memory.total,memory.used", "--format=csv,noheader,nounits"],
                             capture_output=True, text=True, timeout=5,
                             creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        total, used = (int(v) for v in out.stdout.splitlines()[0].split(","))
    except (OSError, ValueError, IndexError, subprocess.SubprocessError):
        return None
    return total, used


def _busy(memory: tuple[int, int] | None, needs_mb: int) -> str:
    """When a game holds the graphics memory the work crawls or stops, so this is said before the start."""
    if not memory or memory[0] - memory[1] >= needs_mb:
        return ""
    total, used = memory
    if total < needs_mb:
        return (f"Your graphics card has {total / 1024:.0f} GB of memory and this needs about "
                f"{needs_mb / 1024:.0f} GB, so it may stop halfway.")
    return (f"Other programs are using {used / 1024:.1f} of the {total / 1024:.0f} GB on your graphics card. "
            "Close games first, or this can take much longer or stop.")


def _times_file() -> Path:
    return app_home() / "model-times.json"


def _times() -> dict[str, list[float]]:
    try:
        known = json.loads(_times_file().read_text(encoding="utf-8"))
        return {str(k): [float(x) for x in v] for k, v in known.items()}
    except (OSError, ValueError, TypeError, AttributeError):
        return {}


def remember_time(quality: str, colours: bool, seconds: float) -> None:
    known = _times()
    key = f"{quality}-{'colours' if colours else 'shape'}"
    known[key] = [*known.get(key, []), round(seconds, 1)][-5:]
    with contextlib.suppress(OSError):
        _times_file().write_text(json.dumps(known), encoding="utf-8")


def expected(quality: str, colours: bool) -> tuple[int, bool]:
    """Seconds it will take, and whether that comes from this PC's own earlier models."""
    if mine := _times().get(f"{quality}-{'colours' if colours else 'shape'}"):
        return round(median(mine)), True
    return round(QUALITY[quality].seconds * (1 if colours else 0.7)), False


def status() -> dict[str, Any]:
    missing = [n for n in NEEDED if not (home() / n).is_file()]
    memory = card()
    choices = []
    for name, q in QUALITY.items():
        (seconds, mine), (plain, plain_mine) = expected(name, True), expected(name, False)
        if memory is None:  # the program for all cards needs about 1.7 times as long
            seconds, plain = round(seconds * (1 if mine else 1.7)), round(plain * (1 if plain_mine else 1.7))
        choices.append({"id": name, "triangles": q.triangles, "seconds": seconds, "measured": mine,
                        "seconds_shape": plain, "measured_shape": plain_mine, "busy": _busy(memory, q.needs_mb)})
    return {"ready": not missing, "maker": MAKER, "note": GUESSED, "card": memory is not None, "qualities": choices,
            "triangles": list(TRIANGLES), "problem": "The 3D maker is not set up yet." if missing else ""}


def command(image: Path, out: Path, quality: str, colours: bool, seed: int) -> list[str]:
    q = QUALITY[quality]
    cmd = [str(home() / "bin" / "trellis-cli.exe"), "-i", str(image), "-o", str(out), "-m", str(home() / "w"),
           "--res", str(q.grid), "--atlas", "2048", "--seed", str(seed), "--require-gpu", "--dump-bg"]
    return cmd if colours else [*cmd, "--no-texture"]


def _parts(data: bytes) -> tuple[dict[str, Any], bytes]:
    try:
        size, kind = struct.unpack_from("<I4s", data, 12)
        if data[:4] != b"glTF" or kind != b"JSON":
            raise ValueError
        return json.loads(data[20:20 + size]), data[20 + size:]
    except (ValueError, struct.error) as exc:
        raise JobError("The 3D maker wrote a file that Trace cannot read") from exc


def label_glb(data: bytes, facts: dict[str, Any], turn: float = 0.0) -> bytes:
    """Write into the file itself how it was made, so the label stays with a copy. ``turn`` (radians) makes the model
    open facing the way it does in the photo. The surface is matt: a shiny one looks nearly black in many viewers."""
    doc, rest = _parts(data)
    doc["asset"] = {**doc.get("asset", {}), "extras": facts}
    for m in doc.get("materials", []):
        m.setdefault("pbrMetallicRoughness", {}).update(metallicFactor=0.0, roughnessFactor=0.85)
    if turn and doc.get("nodes"):
        doc["nodes"][0]["rotation"] = [0.0, round(float(np.sin(-turn / 2)), 6), 0.0, round(float(np.cos(turn / 2)), 6)]
    return photo_paint.pack(doc, rest)


class Watch:
    """Turns what the program prints into progress."""

    def __init__(self, fine: bool = True) -> None:
        self.steps = FINE_STEPS if fine else QUICK_STEPS
        self.at, self.say, self.rounds, self.stage = 0.01, "Starting the 3D maker", 0, ""

    def hear(self, line: str) -> bool:
        """True when a new step begins."""
        if m := re.match(r"\[(\d)/\d\]", line):
            self.stage = m[1]
            self.at, self.say = max(self.at, self.steps.get(m[1], 0)), SAY.get(m[1], self.say)
            self.rounds = 0
            return True
        if self.stage in SAY and (m := re.search(r"\]\s+(\d+)/(\d+) ", line)):
            done = int(m[1]) / max(1, int(m[2]))
            start, end = self.steps[self.stage], self.steps[str(int(self.stage) + 1)]
            if self.stage == "4":  # a rough round first, in Quick the only one, then the long one
                done = done * 0.15 if self.rounds < 2 else 0.15 + done * 0.85
            self.at = max(self.at, start + (end - start) * done)
            self.rounds += done == 1 and self.rounds == 0
        return False


def _run(j: JobContext, cmd: list[str], log: Path, cutout: Path, fine: bool) -> None:
    lines: queue.Queue[str | None] = queue.Queue()
    last: deque[str] = deque(maxlen=400)
    watch = Watch(fine)
    p = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                         encoding="utf-8", errors="replace", creationflags=CREATE_NO_WINDOW, cwd=log.parent)
    leash.hold(p)

    def read() -> None:
        assert p.stdout
        for line in p.stdout:  # also ends a line at \r, which the program uses while it counts
            lines.put(line)
        lines.put(None)

    threading.Thread(target=read, daemon=True).start()
    try:
        while True:
            j.check_cancelled()
            try:
                line = lines.get(timeout=0.3)
            except queue.Empty:
                continue
            if line is None:
                break
            if line.strip():
                last.append(line.rstrip())
            if watch.hear(line.strip()) and watch.stage == "2" and not _something(cutout):
                raise JobError("No clear object was found in this picture. Drag a box around one object and try again.")
            j.update(watch.at, watch.say)
        code = p.wait(timeout=60)
    finally:
        if p.poll() is None:
            p.kill()
            p.wait()
        if p.stdout:
            with contextlib.suppress(OSError):
                p.stdout.close()
        log.write_text("\n".join(last), encoding="utf-8")
    if code:
        raise JobError(_reason("\n".join(last), code))


def _something(cutout: Path) -> bool:
    """Whether anything was left after the background was taken away."""
    try:
        with Image.open(cutout) as im:
            return "A" not in im.getbands() or bool((np.asarray(im.getchannel("A")) > 127).mean() > 0.002)
    except OSError:
        return True  # not written, so there is nothing to judge


def _reason(text: str, code: int) -> str:
    if "no usable GPU backend" in text or "CUDA init failed" in text:
        return "This needs a graphics card with a current driver, and none was found."
    if OUT_OF_MEMORY.search(text):
        return "The graphics card ran out of memory. Close games and other heavy programs, or choose Quick."
    if "no voxels produced" in text:
        return "No shape could be worked out from this picture. Try a picture that shows the whole object."
    last = [ln.strip() for ln in text.splitlines() if ln.strip()][-1:]
    return f"The 3D maker stopped (code {code}). {last[0][:300] if last else ''}".strip()


def picture(ctx: CaseContext, ev: Evidence, frame: int | None, crop: list[float] | None) -> bytes:
    """What the maker gets: upright, without tags. A picture that was already cut out keeps its transparency."""
    if ev.kind == "image" and (cut := _cut_out_before(ctx, ev, lm.check_crop(crop) if crop else None)):
        return cut
    return reverse_search.picture(ctx, ev.id or 0, frame, crop, MOST_SIDE)


def _cut_out_before(ctx: CaseContext, ev: Evidence, crop: list[float] | None) -> bytes | None:
    try:
        with Image.open(original_path(ctx, ev)) as im:
            if not im.has_transparency_data:
                return None
            img = ImageOps.exif_transpose(im).convert("RGBA")
    except (OSError, ValueError, Image.DecompressionBombError):
        return None  # the usual way says what is wrong with it
    if crop:
        x, y, w, h = crop
        ww, hh = img.size
        x0, y0 = min(int(x * ww), ww - 1), min(int(y * hh), hh - 1)
        img = img.crop((x0, y0, max(x0 + 1, round((x + w) * ww)), max(y0 + 1, round((y + h) * hh))))
    clear = float((np.asarray(img.getchannel("A")) < 128).mean())
    if clear > 0.995:
        raise reverse_search.ReverseError("There is nothing to see in this part of the picture: it is transparent.")
    if clear < 0.05:  # only round corners or a soft edge, so the background is still in it
        img = Image.alpha_composite(Image.new("RGBA", img.size, "white"), img).convert("RGB")
    img.thumbnail((MOST_SIDE, MOST_SIDE))
    out = io.BytesIO()
    img.save(out, "PNG")
    return out.getvalue()


def count(data: bytes) -> int:
    doc, _ = _parts(data)
    prims = [p for m in doc.get("meshes", []) for p in m.get("primitives", [])]
    return sum(doc["accessors"][p["indices"]]["count"] for p in prims if "indices" in p) // 3


def fewer(work: Path, data: bytes, triangles: int) -> bytes:
    """The same model with about this many triangles. Small corners and the edges of the colour picture are kept, so a
    complicated object can end with more than was asked for."""
    have = count(data)
    if have <= triangles * 1.05:
        return data
    (work / "many.glb").write_bytes(data)
    cmd = [str(home() / "pack" / "gltfpack.exe"), "-i", str(work / "many.glb"), "-o", str(work / "few.glb"), "-noq",
           "-kv", "-si", f"{triangles / have:.5f}", "-se", "0.05"]
    try:
        done = subprocess.run(cmd, stdin=subprocess.DEVNULL, capture_output=True, text=True, errors="replace",
                              timeout=120, creationflags=CREATE_NO_WINDOW)
        if done.returncode:
            raise JobError(f"The number of triangles could not be reduced. {done.stderr.strip()[-200:]}".strip())
        return (work / "few.glb").read_bytes()
    except (OSError, subprocess.SubprocessError) as exc:
        raise JobError("The number of triangles could not be reduced.") from exc


def _paint(j: JobContext, data: bytes, cutout: Path, side: int) -> tuple[bytes, float, float]:
    """The model with the photo on it, how well the outlines match (0 when the photo was not used), and which way the
    model has to turn to stand as in the photo."""
    try:
        glb = photo_paint.Glb(data)
        with Image.open(cutout) as im:
            seen = np.asarray(im.convert("RGBA"))
    except (OSError, KeyError, IndexError, ValueError, struct.error):
        return data, 0.0, 0.0  # no colour picture in it: the file is good as it is

    def step(f: float) -> None:
        j.check_cancelled()
        j.update(PAINT_FROM + (0.98 - PAINT_FROM) * f, "Putting the photo on the model")

    step(0)
    colour, pose = photo_paint.paint(glb, seen[..., :3], seen[..., 3] > 127, side, step)
    out = io.BytesIO()
    Image.fromarray(colour).save(out, "JPEG", quality=94, subsampling=0)
    good = pose.overlap >= photo_paint.GOOD
    return glb.with_colour(out.getvalue()), pose.overlap if good else 0.0, pose.yaw if good else 0.0


def make(ctx: CaseContext, j: JobContext, ev: Evidence, picture: bytes, quality: str, triangles: int, colours: bool,
         origin: dict[str, Any]) -> dict[str, Any]:
    """Two of these at once do not fit on one graphics card: submit it with ``one_at_a_time``."""
    work = Path(tempfile.mkdtemp(prefix="model-", dir=ctx.staging))
    began = time.monotonic()
    try:
        (work / "in.png").write_bytes(picture)
        seed = secrets.randbelow(2**31)  # another try gives another guess for the sides nobody sees
        j.update(0.01, "Starting the 3D maker", force=True)
        cutout = work / "model_cutout.png"
        cmd = command(work / "in.png", work / "model.glb", quality, colours, seed)
        _run(j, cmd, work / "log.txt", cutout, QUALITY[quality].grid > 512)
        try:
            data = (work / "model.glb").read_bytes()
        except OSError as exc:
            raise JobError(_reason((work / "log.txt").read_text(encoding="utf-8"), 0)) from exc
        match = turn = 0.0
        if colours:
            data, match, turn = _paint(j, data, cutout, QUALITY[quality].colours)
        data = fewer(work, data, triangles)  # after the photo is on: with all points it fits better
        j.check_cancelled()
        j.update(0.98, "Saving the model")
        seconds = round(time.monotonic() - began, 1)
        facts = {**origin, "maker": MAKER, "note": GUESSED, "quality": quality, "triangles": count(data),
                 "seed": seed,
                 "colours": colours, "photo_match": round(match, 3), "seconds": seconds}
        name = f"{(Path(ev.original_name).stem or f'item {ev.id}')[:200]} 3D model.glb"
        final = work / "final.glb"  # the name of the picture can be too long for one more folder
        final.write_bytes(label_glb(data, facts, turn))
        report = import_items(ctx, [ImportItem(final, name, "")], source=SOURCE, source_ref=json.dumps(facts))
        if 0 not in report.ids:
            raise JobError("The finished model could not be stored")
        remember_time(quality, colours, seconds)
        return {"id": report.ids[0], "name": name, "source_id": ev.id, "seconds": seconds, "colours": colours,
                "photo_match": facts["photo_match"]}
    finally:
        with contextlib.suppress(OSError):
            remove_tree(work)


def origin_of(ev: Evidence) -> dict[str, Any] | None:
    """How a model was made, or None for a file that came from outside."""
    if ev.source != SOURCE:
        return None
    with contextlib.suppress(ValueError):
        facts = json.loads(ev.source_ref)
        return facts if isinstance(facts, dict) else None
    return None
