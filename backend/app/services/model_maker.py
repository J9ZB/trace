"""Makes a 3D model from one picture, on this PC (SPEC §20).

The work happens in a second program (``app/workers/make_3d.py``) with its own Python in ``models/3d/env``: its
libraries are large and must not be mixed with Trace's. This file starts it, passes its progress on, stops it when
the job is cancelled, and stores the finished file as a new item that names the picture it came from.
"""

from __future__ import annotations

import contextlib
import io
import json
import os
import queue
import struct
import subprocess
import sys
import tempfile
import threading
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageOps

from app.core import paths
from app.core.case import CaseContext
from app.core.jobs import JobContext, JobError
from app.models import Evidence
from app.services import landmark as lm
from app.services import reverse_search
from app.services.importer import ImportItem, import_items, remove_tree
from app.services.prereqs import CREATE_NO_WINDOW
from app.services.viewer import original_path

SOURCE = "made_3d"
WORKER = Path(__file__).resolve().parents[1] / "workers" / "make_3d.py"
MAKER = "Hunyuan3D-2mini Turbo (shape), Hunyuan3D-2 Paint Turbo (colours)"
GUESSED = "Made by a computer from one picture. The sides the picture does not show are guessed."
DETAIL = {"normal": (40_000, 256), "fine": (90_000, 380)}  # most triangles, steps of the grid the shape is read from
NEEDED = ("isnet-general-use.onnx", "code/hy3dgen/__init__.py",
          "Hunyuan3D-2mini/hunyuan3d-dit-v2-mini-turbo/model.fp16.safetensors",
          "Hunyuan3D-2mini/hunyuan3d-vae-v2-mini-turbo/model.fp16.safetensors",
          "Hunyuan3D-2/hunyuan3d-paint-v2-0-turbo/unet/diffusion_pytorch_model.safetensors",
          "Hunyuan3D-2/hunyuan3d-delight-v2-0/unet/diffusion_pytorch_model.safetensors")
NEEDS_MB = 4900  # measured: 4.7 GB at the peak


def home() -> Path:
    """Looked for by its own name: the packaged program has a models folder inside that holds only the small ones."""
    env = os.environ.get("TRACE_MODELS")
    return Path(env) / "3d" if env else paths.find("models/3d")


def python() -> Path:
    env = home() / "env"
    return env / "Scripts" / "python.exe" if sys.platform == "win32" else env / "bin" / "python"


def card_is_busy() -> str:
    """The shape alone needs most of an 8 GB card. When a game holds it, the work moves to normal memory and takes many
    times longer, so this is said before the start."""
    try:
        out = subprocess.run(["nvidia-smi", "--query-gpu=memory.total,memory.used", "--format=csv,noheader,nounits"],
                             capture_output=True, text=True, timeout=5,
                             creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        total, used = (int(v) for v in out.stdout.splitlines()[0].split(","))
    except (OSError, ValueError, IndexError, subprocess.SubprocessError):
        return ""
    if total - used >= NEEDS_MB:
        return ""
    return (f"Other programs are using {used / 1024:.1f} of the {total / 1024:.0f} GB on your graphics card. "
            "Close games first, or this can take ten minutes and more instead of two.")


def status() -> dict[str, Any]:
    missing = [p for p in (python(), *(home() / n for n in NEEDED)) if not p.is_file()]
    return {"ready": not missing, "maker": MAKER, "note": GUESSED, "busy": card_is_busy(),
            "problem": f"The 3D maker is not complete: {missing[0].name} is missing. "
                       "Run scripts\\get-3d.ps1 to set it up." if missing else ""}


def command(image: Path, out: Path, detail: str, colours: bool) -> list[str]:
    faces, grid = DETAIL[detail]
    cmd = [str(python()), str(WORKER), "--home", str(home()), "--image", str(image), "--out", str(out),
           "--faces", str(faces), "--detail", str(grid)]
    return cmd if colours else [*cmd, "--no-texture"]


def label_glb(data: bytes, facts: dict[str, Any]) -> bytes:
    """Write into the file itself how it was made, so the label stays with a copy. Also makes the surface matt: the
    maker leaves the metal setting out, and the format reads that as bare metal, which looks nearly black."""
    if data[:4] != b"glTF" or len(data) < 20:
        raise JobError("The 3D maker wrote a file that Trace cannot read")
    size, kind = struct.unpack_from("<I4s", data, 12)
    if kind != b"JSON":
        raise JobError("The 3D maker wrote a file that Trace cannot read")
    doc = json.loads(data[20:20 + size])
    doc["asset"] = {**doc.get("asset", {}), "extras": facts}
    for m in doc.get("materials", []):
        m.setdefault("pbrMetallicRoughness", {}).update(metallicFactor=0.0, roughnessFactor=0.85)
    text = json.dumps(doc, separators=(",", ":"), ensure_ascii=False).encode()
    text += b" " * (-len(text) % 4)
    body = struct.pack("<I4s", len(text), b"JSON") + text + data[20 + size:]
    return struct.pack("<4sII", b"glTF", 2, 12 + len(body)) + body


def _run(j: JobContext, cmd: list[str], log: Path) -> dict[str, Any]:
    lines: queue.Queue[str | None] = queue.Queue()
    with log.open("wb") as err:
        # The worker stops by itself when this pipe closes, so it can not stay behind if Trace is shut down.
        p = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=err, encoding="utf-8",
                             errors="replace", creationflags=CREATE_NO_WINDOW,
                             env={**os.environ, "PYTHONUTF8": "1"})

        def read() -> None:
            assert p.stdout
            for line in p.stdout:
                lines.put(line)
            lines.put(None)

        threading.Thread(target=read, daemon=True).start()
        result: dict[str, Any] = {}
        try:
            while True:
                j.check_cancelled()
                try:
                    line = lines.get(timeout=0.3)
                except queue.Empty:
                    continue
                if line is None:
                    break
                with contextlib.suppress(ValueError):
                    said = json.loads(line)
                    if "progress" in said:
                        j.update(float(said["progress"]), str(said["message"]))
                    result = said.get("result", result)
            code = p.wait(timeout=30)
        finally:
            if p.poll() is None:
                p.kill()
                p.wait()
            for pipe in (p.stdin, p.stdout):
                if pipe:
                    with contextlib.suppress(OSError):
                        pipe.close()
    if code or not result:
        raise JobError(_reason(log.read_text(encoding="utf-8", errors="replace"), code))
    return result


def _reason(text: str, code: int) -> str:
    """The worker's own explanation, or the last line of its error report."""
    last = [ln.strip() for ln in text.splitlines() if ln.strip()][-1:]
    for ln in text.splitlines():
        if ln.startswith("REASON: "):
            return ln[8:]
    return f"The 3D maker stopped (code {code}). {last[0][:300] if last else ''}".strip()


def picture(ctx: CaseContext, ev: Evidence, frame: int | None, crop: list[float] | None) -> bytes:
    """What the maker gets: upright, without tags. A picture that was already cut out keeps its transparency."""
    if ev.kind == "image" and (cut := _cut_out_before(ctx, ev, lm.check_crop(crop) if crop else None)):
        return cut
    return reverse_search.picture(ctx, ev.id or 0, frame, crop)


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
    img.thumbnail((reverse_search.MAX_SIDE, reverse_search.MAX_SIDE))
    out = io.BytesIO()
    img.save(out, "PNG")
    return out.getvalue()


def make(ctx: CaseContext, j: JobContext, ev: Evidence, picture: bytes, detail: str, colours: bool,
         origin: dict[str, Any]) -> dict[str, Any]:
    """Two of these at once do not fit on one graphics card: submit it with ``one_at_a_time``."""
    work = Path(tempfile.mkdtemp(prefix="model-", dir=ctx.staging))
    try:
        (work / "in.png").write_bytes(picture)
        done = _run(j, command(work / "in.png", work, detail, colours), work / "log.txt")
        made = work / ("textured.glb" if done.get("textured") else "shape.glb")
        facts = {**origin, "maker": MAKER, "note": GUESSED, "detail": detail, "colours": bool(done.get("textured"))}
        name = f"{(Path(ev.original_name).stem or f'item {ev.id}')[:200]} 3D model.glb"
        final = work / "final.glb"  # the name of the picture can be too long for one more folder
        final.write_bytes(label_glb(made.read_bytes(), facts))
        j.check_cancelled()
        report = import_items(ctx, [ImportItem(final, name, "")], source=SOURCE, source_ref=json.dumps(facts))
        if 0 not in report.ids:
            raise JobError("The finished model could not be stored")
        return {"id": report.ids[0], "name": name, "source_id": ev.id, "note": done.get("note", ""),
                "seconds": done.get("seconds"), "colours": facts["colours"]}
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
