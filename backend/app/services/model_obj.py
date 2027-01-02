"""A 3D model that Trace made, as OBJ for programs that do not read GLB (SPEC §26). The stored file is only read."""

from __future__ import annotations

import hashlib
import io
import json
import struct
import tempfile
import zipfile
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image

from app.core.case import CaseContext
from app.models import Evidence
from app.services.photo_paint import PARTS, SIZES, Arr
from app.services.viewer import original_path

AT_ONCE = 100_000  # lines that are written in one go


class ObjError(Exception):
    """Shown to the user."""


def _rows(f: Any, form: str, rows: Arr) -> None:
    for i in range(0, len(rows), AT_ONCE):
        part = rows[i:i + AT_ONCE]
        f.write(((form * len(part)) % tuple(part.ravel().tolist())).encode())


def _turned(pos: Arr, node: dict[str, Any]) -> Arr:
    """The model as it stands in the file: GLB keeps its place apart from its points, OBJ cannot."""
    if "matrix" in node:
        m = np.array(node["matrix"], np.float64).reshape(4, 4).T
        return pos @ m[:3, :3].T + m[:3, 3]
    x, y, z, w = node.get("rotation", (0, 0, 0, 1))
    r = np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                  [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                  [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])
    return (pos * node.get("scale", (1, 1, 1))) @ r.T + node.get("translation", (0, 0, 0))


def _read(data: bytes) -> tuple[Arr, Arr | None, Arr, bytes | None]:
    """Points, places in the colour picture, triangles, and the picture as JPEG or PNG."""
    size = struct.unpack_from("<I", data, 12)[0]
    doc = json.loads(data[20:20 + size])
    body = data[28 + size:]

    def part(i: int) -> Arr:
        a = doc["accessors"][i]
        v = doc["bufferViews"][a["bufferView"]]
        n, kind = PARTS[a["type"]], np.dtype(SIZES[a["componentType"]])
        step = v.get("byteStride", 0) or n * kind.itemsize
        raw = np.ndarray((a["count"], n), kind, body, v.get("byteOffset", 0) + a.get("byteOffset", 0),
                         (step, kind.itemsize))
        return np.array(raw)

    nodes = [n for n in doc["nodes"] if "mesh" in n]
    prims = [p for m in doc["meshes"] for p in m["primitives"]]
    if len(nodes) != 1 or len(prims) != 1:
        raise ObjError("This model has several parts and cannot be saved as OBJ")
    at = prims[0]["attributes"]
    pos = _turned(part(at["POSITION"]).astype(np.float64), nodes[0])
    uv = part(at["TEXCOORD_0"]).astype(np.float64) if "TEXCOORD_0" in at and doc.get("images") else None
    tri = part(prims[0]["indices"]).reshape(-1, 3).astype(np.int64)
    if uv is None:
        return pos, None, tri, None
    image = doc["images"][0]
    v = doc["bufferViews"][image["bufferView"]]
    start = v.get("byteOffset", 0)
    pic = bytes(body[start:start + v["byteLength"]])
    if image.get("mimeType") != "image/jpeg":
        out = io.BytesIO()
        Image.open(io.BytesIO(pic)).convert("RGB").save(out, "JPEG", quality=95, subsampling=0)
        pic = out.getvalue()
    return pos, uv, tri, pic


def write(data: bytes, note: str, target: Path) -> int:
    """A ZIP with the shape, its material and its colour picture. Gives the number of triangles."""
    try:
        pos, uv, tri, pic = _read(data)
    except (KeyError, IndexError, ValueError, TypeError, struct.error, OSError) as exc:
        raise ObjError("This model could not be read") from exc
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED, compresslevel=1) as z:
        with z.open("model.obj", "w", force_zip64=True) as f:
            f.write(f"# {note}\nmtllib model.mtl\no model\n".encode())
            _rows(f, "v %.6f %.6f %.6f\n", pos)
            if uv is not None:
                _rows(f, "vt %.6f %.6f\n", np.stack([uv[:, 0], 1 - uv[:, 1]], 1))  # OBJ counts up from the bottom
            f.write(b"usemtl colours\ns 1\n")
            if uv is not None:
                _rows(f, "f %d/%d %d/%d %d/%d\n", np.repeat(tri + 1, 2, 1))
            else:
                _rows(f, "f %d %d %d\n", tri + 1)
        look = "newmtl colours\nKd 1 1 1\nKs 0 0 0\nillum 1\n" + ("map_Kd colours.jpg\n" if pic else "")
        z.writestr("model.mtl", look)
        if pic:
            z.writestr(zipfile.ZipInfo("colours.jpg", datetime.now(UTC).timetuple()[:6]), pic)
    return len(tri)


def export(ctx: CaseContext, ev: Evidence, note: str) -> dict[str, Any]:
    ctx.exports.mkdir(parents=True, exist_ok=True)
    name = f"model-{datetime.now(UTC).strftime('%Y%m%d-%H%M%S-%f')[:-3]}-item{ev.id}-obj.zip"
    with tempfile.NamedTemporaryFile(dir=ctx.exports, suffix=".part", delete=False) as t:
        part = Path(t.name)
    try:
        triangles = write(original_path(ctx, ev).read_bytes(), note, part)
        with part.open("rb") as f:
            sha = hashlib.file_digest(f, "sha256").hexdigest()
        part.replace(ctx.exports / name)
    finally:
        part.unlink(missing_ok=True)
    size = (ctx.exports / name).stat().st_size
    ctx.audit.log("model3d.export", "evidence", ev.id or 0, {"file": name, "sha256": sha, "triangles": triangles})
    return {"name": name, "sha256": sha, "size": size, "triangles": triangles}
