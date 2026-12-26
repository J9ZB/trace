"""Object detection with YOLO11n (COCO, 80 labels) through ONNX Runtime on the CPU (SPEC §8).

The model file comes from scripts/get-models.ps1 (``models/yolo11n.onnx``). Detections are indicators: each
carries the model name and a confidence, and nothing below the configured minimum is stored.
"""

from __future__ import annotations

import os
import threading
from pathlib import Path
from typing import Any

import cv2
import numpy as np

from app.core import config, paths
from app.core.hashing import sha256_file

OBJECTS_VERSION = 1
INPUT = 640
NMS_IOU = 0.45

COCO = [
    "person", "bicycle", "car", "motorcycle", "airplane", "bus", "train", "truck", "boat", "traffic light",
    "fire hydrant", "stop sign", "parking meter", "bench", "bird", "cat", "dog", "horse", "sheep", "cow",
    "elephant", "bear", "zebra", "giraffe", "backpack", "umbrella", "handbag", "tie", "suitcase", "frisbee",
    "skis", "snowboard", "sports ball", "kite", "baseball bat", "baseball glove", "skateboard", "surfboard",
    "tennis racket", "bottle", "wine glass", "cup", "fork", "knife", "spoon", "bowl", "banana", "apple",
    "sandwich", "orange", "broccoli", "carrot", "hot dog", "pizza", "donut", "cake", "chair", "couch",
    "potted plant", "bed", "dining table", "toilet", "tv", "laptop", "mouse", "remote", "keyboard", "cell phone",
    "microwave", "oven", "toaster", "sink", "refrigerator", "book", "clock", "vase", "scissors", "teddy bear",
    "hair drier", "toothbrush",
]


class ModelUnavailable(Exception):
    pass


_sessions: dict[str, Any] = {}
_lock = threading.Lock()


def model_path(name: str | None = None) -> Path:
    name = name or config.load_settings().yolo_model
    env = os.environ.get("TRACE_MODELS")
    return Path(env) / f"{name}.onnx" if env else paths.find(f"models/{name}.onnx")


def installed_models() -> list[str]:
    env = os.environ.get("TRACE_MODELS")
    return sorted({p.stem for d in ([Path(env)] if env else paths.places("models")) for p in d.glob("yolo*.onnx")})


def model_info(name: str | None = None) -> dict[str, Any]:
    p = model_path(name)
    out: dict[str, Any] = {"name": p.stem, "path": str(p), "available": p.is_file(), "labels": len(COCO)}
    try:
        import onnxruntime as ort

        out["runtime"] = f"onnxruntime {ort.__version__}"
    except ImportError:
        out["runtime"] = ""
        out["available"] = False
    if out["available"]:
        out["sha256"] = _model_sha(str(p), p.stat().st_mtime)
    return out


_sha_cache: dict[tuple[str, float], str] = {}


def _model_sha(path: str, mtime: float) -> str:
    key = (path, mtime)
    if key not in _sha_cache:
        _sha_cache[key] = sha256_file(Path(path))
    return _sha_cache[key]


def session(name: str | None = None) -> Any:
    p = model_path(name)
    if not p.is_file():
        raise ModelUnavailable(f"Object detection model not found ({p.name}). Run scripts\\get-models.ps1.")
    try:
        import onnxruntime as ort
    except ImportError as exc:  # pragma: no cover
        raise ModelUnavailable("onnxruntime is not installed in the Python environment") from exc
    with _lock:
        key = str(p)
        if key not in _sessions:
            opts = ort.SessionOptions()
            opts.intra_op_num_threads = max(1, (os.cpu_count() or 2) // 2)
            _sessions[key] = ort.InferenceSession(key, sess_options=opts, providers=["CPUExecutionProvider"])
        return _sessions[key]


def letterbox(rgb: np.ndarray) -> tuple[np.ndarray, float, float, float]:
    """Resize keeping aspect ratio into a 640x640 grey canvas. Returns (NCHW float input, scale, pad_x, pad_y)."""
    h, w = rgb.shape[:2]
    r = min(INPUT / h, INPUT / w)
    nw, nh = round(w * r), round(h * r)
    img = cv2.resize(rgb, (nw, nh), interpolation=cv2.INTER_LINEAR) if (nw, nh) != (w, h) else rgb
    px, py = (INPUT - nw) / 2, (INPUT - nh) / 2
    top, left = round(py - 0.1), round(px - 0.1)
    canvas = np.full((INPUT, INPUT, 3), 114, np.uint8)
    canvas[top:top + nh, left:left + nw] = img
    blob = canvas.astype(np.float32).transpose(2, 0, 1)[None] / 255.0
    return blob, r, float(left), float(top)


def detect(rgb: np.ndarray, min_conf: float | None = None, name: str | None = None) -> list[dict[str, Any]]:
    """Run the detector on one RGB image. Boxes are in source pixels (x, y = top-left)."""
    min_conf = config.load_settings().yolo_confidence if min_conf is None else min_conf
    sess = session(name)
    blob, r, px, py = letterbox(rgb)
    out = sess.run(None, {sess.get_inputs()[0].name: blob})[0]  # (1, 84, 8400)
    pred = out[0].T  # (8400, 84): cx, cy, w, h, 80 class scores
    scores = pred[:, 4:]
    cls = scores.argmax(1)
    conf = scores[np.arange(len(cls)), cls]
    keep = conf >= min_conf
    pred, cls, conf = pred[keep], cls[keep], conf[keep]
    if not len(pred):
        return []
    h, w = rgb.shape[:2]
    cx, cy, bw, bh = pred[:, 0], pred[:, 1], pred[:, 2], pred[:, 3]
    x0 = np.clip((cx - bw / 2 - px) / r, 0, w)
    y0 = np.clip((cy - bh / 2 - py) / r, 0, h)
    x1 = np.clip((cx + bw / 2 - px) / r, 0, w)
    y1 = np.clip((cy + bh / 2 - py) / r, 0, h)
    results: list[dict[str, Any]] = []
    for c in np.unique(cls):  # class-wise non-maximum suppression
        idx = np.where(cls == c)[0]
        boxes = [[float(x0[i]), float(y0[i]), float(x1[i] - x0[i]), float(y1[i] - y0[i])] for i in idx]
        kept = cv2.dnn.NMSBoxes(boxes, [float(conf[i]) for i in idx], min_conf, NMS_IOU)
        for k in np.array(kept).reshape(-1):
            i = idx[int(k)]
            results.append({
                "label": COCO[int(c)], "class_id": int(c), "confidence": round(float(conf[i]), 4),
                "x": round(float(x0[i]), 1), "y": round(float(y0[i]), 1),
                "w": round(float(x1[i] - x0[i]), 1), "h": round(float(y1[i] - y0[i]), 1),
            })
    results.sort(key=lambda d: -d["confidence"])
    return results
