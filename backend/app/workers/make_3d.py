"""Makes a 3D model from one picture. Runs as its own program, in the environment in models/3d/env.

    python make_3d.py --home models/3d --image in.png --out folder [--faces 40000] [--detail 256] [--no-texture]

It never uses the internet. It prints one JSON object per line: {"progress": 0.4, "message": "..."}, and at the end
{"result": {...}}. The parts are loaded one after another, because together they do not fit on an 8 GB graphics card.
"""

from __future__ import annotations

import argparse
import contextlib
import gc
import json
import os
import sys
import threading
import time
import traceback
from collections.abc import Iterator
from pathlib import Path
from typing import Any, NoReturn

os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", DIFFUSERS_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1",
                  PYTHONUTF8="1", PYTORCH_CUDA_ALLOC_CONF="expandable_segments:False")

SHAPE_STEPS = 5
REAL_OUT = sys.stdout


def say(**line: Any) -> None:
    print(json.dumps(line), file=REAL_OUT, flush=True)


def stop(reason: str) -> NoReturn:
    """End with a sentence for the user."""
    print(f"REASON: {reason}", file=sys.stderr, flush=True)
    raise SystemExit(1)


def end_with_trace() -> None:
    """Trace holds the other end of our input open. When it goes away, so do we."""
    if sys.platform != "win32":
        sys.stdin.read()
        os._exit(1)
    import ctypes
    import msvcrt

    # Only look, never read: while one thread waits in a read, Windows stops every other use of the pipe, and the
    # libraries look at it while they load.
    pipe = msvcrt.get_osfhandle(0)
    look = ctypes.WinDLL("kernel32", use_last_error=True).PeekNamedPipe
    look.argtypes = [ctypes.c_void_p] * 6
    while look(pipe, None, None, None, None, None):
        time.sleep(1)
    if ctypes.get_last_error() == 109:  # the other end is closed
        os._exit(1)


def out_of_memory(exc: BaseException) -> str:
    """Which memory ran out, in words for the user. Empty when the error is something else."""
    text = str(exc).lower()
    if type(exc).__name__ == "OutOfMemoryError":
        return "The graphics card ran out of memory"
    if isinstance(exc, MemoryError) or getattr(exc, "winerror", None) in (8, 14, 1455) or any(
            t in text for t in ("not enough memory", "paging file is too small", "os error 1455")):
        return "The PC ran out of memory"
    return ""


def free() -> None:
    import torch

    gc.collect()
    torch.cuda.empty_cache()


@contextlib.contextmanager
def built_empty() -> Iterator[None]:
    """The makers' code first fills a new network with throwaway numbers, twice as big as needed, and then copies the
    real weights over them. That needs about 11 GB for a 4 GB network. In here a network starts without numbers and
    takes the loaded weights as its own, so the result is the same. A part that got no weights stops with an error."""
    import torch
    from accelerate import init_empty_weights

    load, keep = torch.nn.Module.load_state_dict, torch.nn.Module.register_parameter

    def take(self: Any, state: Any, strict: bool = True, assign: bool = True) -> Any:
        empty = torch.nn.Module.register_parameter
        torch.nn.Module.register_parameter = keep  # or the real weights would be emptied as well
        try:
            return load(self, state, strict=strict, assign=True)
        finally:
            torch.nn.Module.register_parameter = empty

    torch.nn.Module.load_state_dict = take
    try:
        with init_empty_weights(include_buffers=False):
            yield
    finally:
        torch.nn.Module.load_state_dict = load


def cut_out(image: Any, home: Path) -> Any:
    """The object without its background. A picture that already has a transparent background is used as it is."""
    import numpy as np
    import onnxruntime as ort
    from PIL import Image

    if image.mode == "RGBA" and image.getchannel("A").getextrema()[0] < 250:
        return image
    rgb = image.convert("RGB")
    x = np.asarray(rgb.resize((1024, 1024), Image.Resampling.BILINEAR), dtype=np.float32) / 255 - 0.5
    net = ort.InferenceSession(str(home / "isnet-general-use.onnx"), providers=["CPUExecutionProvider"])
    m = net.run(None, {net.get_inputs()[0].name: x.transpose(2, 0, 1)[None]})[0].squeeze()
    m = (m - m.min()) / max(float(m.max() - m.min()), 1e-6)
    mask = Image.fromarray((m * 255).astype("uint8")).resize(rgb.size, Image.Resampling.BILINEAR)
    if (np.asarray(mask) > 127).mean() < 0.005:
        stop("No clear object was found in this picture. Crop closer around it and try again.")
    rgb.putalpha(mask)
    return rgb


def make_shape(image: Any, home: Path, faces: int, detail: int, seed: int) -> Any:
    import torch
    from hy3dgen.shapegen import DegenerateFaceRemover, FaceReducer, FloaterRemover, Hunyuan3DDiTFlowMatchingPipeline
    from hy3dgen.shapegen.models.autoencoders import ShapeVAE

    root = str(home / "Hunyuan3D-2mini")
    fast = ShapeVAE.from_pretrained(root, subfolder="hunyuan3d-vae-v2-mini-turbo", device="cuda")
    with built_empty():
        pipe = Hunyuan3DDiTFlowMatchingPipeline.from_pretrained(
            root, subfolder="hunyuan3d-dit-v2-mini-turbo", vae=fast)
    del fast
    pipe.enable_flashvdm(mc_algo="mc", replace_vae=False)
    say(progress=0.2, message="Building the shape")
    mesh = pipe(image=image, num_inference_steps=SHAPE_STEPS, octree_resolution=detail, num_chunks=8000,
                generator=torch.manual_seed(seed), output_type="trimesh")[0]
    del pipe
    free()
    if mesh is None or not len(mesh.faces):
        stop("No shape came out of this picture. Try a clearer one, cropped closer around the object.")
    say(progress=0.4, message="Cleaning the shape")
    for step in (FloaterRemover(), DegenerateFaceRemover()):
        mesh = step(mesh)
    return FaceReducer()(mesh, max_facenum=faces)


def draw_on_the_processor() -> None:
    """The ready-made drawing part has no code for every graphics card. Its slower way on the processor always works,
    and six small drawings take little time."""
    import custom_rasterizer as cr

    draw = cr.rasterize

    def rasterize(pos: Any, tri: Any, resolution: Any, clamp_depth: Any = None, use_depth_prior: int = 0) -> Any:
        import torch

        depth = torch.zeros(0) if clamp_depth is None else clamp_depth.cpu()
        found, weights = draw(pos.cpu(), tri.cpu(), resolution, depth, use_depth_prior)
        return found.to(pos.device), weights.to(pos.device)

    cr.rasterize = rasterize


def read_the_safe_files() -> None:
    """The paint code asks for a .bin file. The .safetensors file next to it holds the same numbers and
    can not run code. It also has the weights of a picture add-on that this painter does not use."""
    import torch
    from safetensors.torch import load_file

    load = torch.load

    def safe(name: Any, *args: Any, **kw: Any) -> Any:
        better = Path(name).with_suffix(".safetensors") if isinstance(name, str | Path) else None
        if not better or not better.is_file():
            return load(name, *args, **{**kw, "weights_only": True})
        return {k: v for k, v in load_file(str(better)).items() if "image_proj" not in k and "_ip." not in k}

    torch.load = safe


def make_texture(mesh: Any, image: Any, home: Path) -> Any:
    """The same steps as the maker's own pipeline, but each model is on the card only while it works."""
    import torch
    from hy3dgen.texgen import Hunyuan3DPaintPipeline, Hunyuan3DTexGenConfig
    from hy3dgen.texgen.utils.dehighlight_utils import Light_Shadow_Remover
    from hy3dgen.texgen.utils.multiview_utils import Multiview_Diffusion_Net

    draw_on_the_processor()
    read_the_safe_files()
    root = home / "Hunyuan3D-2"
    name = "hunyuan3d-paint-v2-0-turbo"
    config = Hunyuan3DTexGenConfig(str(root / "hunyuan3d-delight-v2-0"), str(root / name), name)

    class OneAtATime:
        def __init__(self, kind: Any, progress: float, message: str) -> None:
            self.kind, self.progress, self.message = kind, progress, message

        def __call__(self, *args: Any) -> Any:
            say(progress=self.progress, message=self.message)
            free()
            config.device = "cpu"
            with built_empty() if self.kind is Multiview_Diffusion_Net else contextlib.nullcontext():
                model = self.kind(config)
            config.device = model.device = "cuda"
            model.pipeline.enable_model_cpu_offload(device="cuda")
            if self.kind is Multiview_Diffusion_Net:
                model.pipeline.enable_vae_slicing()
            try:
                return model(*args)
            finally:
                model.pipeline.remove_all_hooks()
                del model
                free()

    class Painter(Hunyuan3DPaintPipeline):  # type: ignore[misc]
        def load_models(self) -> None:
            self.models["delight_model"] = OneAtATime(Light_Shadow_Remover, 0.45, "Evening out the light")
            self.models["multiview_model"] = OneAtATime(Multiview_Diffusion_Net, 0.6, "Painting six sides")

        def bake_from_multiview(self, *args: Any, **kw: Any) -> Any:
            say(progress=0.9, message="Putting the paint on the shape")
            return super().bake_from_multiview(*args, **kw)

    with torch.no_grad():
        return Painter(config)(mesh, image=image)


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--home", type=Path, required=True)
    p.add_argument("--image", type=Path, required=True)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--faces", type=int, default=40000)
    p.add_argument("--detail", type=int, default=256)
    p.add_argument("--seed", type=int, default=1234)
    p.add_argument("--no-texture", action="store_true")
    a = p.parse_args()
    threading.Thread(target=end_with_trace, daemon=True).start()
    a.home, a.image, a.out = a.home.resolve(), a.image.resolve(), a.out.resolve()
    sys.stdout = sys.stderr  # the libraries talk a lot; only our own lines go to the app
    sys.path.insert(0, str(a.home / "code"))
    os.environ["HF_HOME"] = str(a.home / "cache")
    t0 = time.time()

    from PIL import Image

    say(progress=0.03, message="Finding the object")
    cut = cut_out(Image.open(a.image), a.home)
    cut.save(a.out / "object.png")
    say(progress=0.08, message="Loading the 3D model maker")
    import torch

    if not torch.cuda.is_available():
        stop("This needs an NVIDIA graphics card, and none was found.")
    try:
        mesh = make_shape(cut, a.home, a.faces, a.detail, a.seed)
    except Exception as exc:
        if short := out_of_memory(exc):
            stop(f"{short}. Close games and other heavy programs, then try again.")
        raise
    mesh.export(a.out / "shape.glb")
    peak = torch.cuda.max_memory_allocated()
    shape_s, note, textured = time.time() - t0, "", False
    if not a.no_texture:
        try:
            make_texture(mesh, cut, a.home).export(a.out / "textured.glb")
            textured = True
        except Exception as exc:  # noqa: BLE001 - the shape is finished and worth keeping
            traceback.print_exc()
            if short := out_of_memory(exc):
                note = (f"{short} while painting, so this model has a shape but no colours. "
                        "Close games and other heavy programs, then make it again.")
            else:
                note = f"The painting step failed ({type(exc).__name__}), so this model has a shape but no colours."
    say(result={"textured": textured, "note": note, "seconds": round(time.time() - t0, 1),
                "shape_seconds": round(shape_s, 1),
                "peak_gb": round(max(peak, torch.cuda.max_memory_allocated()) / 1e9, 2), "faces": len(mesh.faces)})


if __name__ == "__main__":
    main()
