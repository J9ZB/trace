"""Fetches the 3D maker: the programs and its models, about 7 GB. Every file is checked against a known checksum, and a
download that was cut off goes on where it stopped. The 3D window starts it, and so does ``scripts/get-3d.ps1``."""

from __future__ import annotations

import hashlib
import shutil
import threading
import time
import urllib.error
import urllib.request
import zipfile
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path

from app.core.jobs import JobContext, JobError
from app.services import model_maker

PROGRAMS = "https://github.com/pwilkin/trellis.cpp/releases/download/v0.8.1/"
WEIGHTS = "https://huggingface.co/ilintar/trellis2-gguf/resolve/b351a711f70feb136c98297c501a69b28586e594/q4/"


@dataclass(frozen=True)
class File:
    name: str  # where it goes, below models/trellis
    url: str
    size: int
    sha256: str


NVIDIA = File("cuda.zip", PROGRAMS + "trellis-cuda-windows-x64.zip", 715040905,
              "d2ea7b57174d3bff438064faf0b5fbcc55c29c31e6bba5f41030936fa366ed48")
OTHER_CARD = File("vulkan.zip", PROGRAMS + "trellis-vulkan-windows-x64.zip", 14131887,
                  "d6c70678635f5367f9aa93261e9310e7c0c327ca8395399cf2ef869ccc2e72ba")
PACKER = File("pack.zip", "https://github.com/zeux/meshoptimizer/releases/download/v1.3/gltfpack-windows.zip", 1482895,
              "f6e9c09d66af23da3da71b86f0652d2413e81c734e0aecd1cd3d0e6e6e8645c0")
MODELS = [File(f"w/{name}.gguf", f"{WEIGHTS}{name}.gguf", size, sha) for name, size, sha in (
    ("birefnet", 882749024, "10c5dd4dcac904cf81c9a16180eb66f167dd52ab55867f54a44567b0b2babbc1"),
    ("dinov3", 172662976, "6473cf96fd275bf84f5cc0556975a2abaa10b641e4a07101dcad561df1917ef2"),
    ("shape_dec", 845423552, "79a52ddfed3454f724683940c11cfbfcf76c427ab3b7fdeb4c3cfc6d26647de4"),
    ("shape_flow_1024", 730520576, "54e49e3408b9f77bdc85c3f5a400a58a1d9fc091e111986eda7caeaea621b305"),
    ("shape_flow_512", 730520576, "de7b87a92280035258c94314258e3b8314de39e5f001eac1ada0b4087785fb63"),
    ("ss_dec", 147379392, "2790b5eecb261cc877d9bf175ce2bd6dd48cd65be8c042c5f5bc023dfca01cf7"),
    ("ss_flow", 730496672, "a43c6393ee4a763a03e382de750d4f62752bacf969940442fd856230e62b88c2"),
    ("tex_dec", 845414272, "20b208e402db907c6800dd4ad486a0d6e927e4511a6ff87fb51049794988927b"),
    ("tex_flow_1024", 730548224, "028d3be82075f8a4d8b4bd08985e1215ac3783ed332dbf7e8fd6535fcdd3d5a8"),
    ("tex_flow_512", 730548224, "fff7bca6418ad607b8b9ff24034ff63f591d0a9b72f308960bffd6f5cd17390b"),
)]


class Stopped(Exception):
    pass


def program() -> File:
    return NVIDIA if model_maker.card() else OTHER_CARD


def wanted() -> list[File]:
    """What is still missing. A file only gets its real name after its checksum was right."""
    home = model_maker.home()
    have = (home / "bin" / "trellis-cli.exe").is_file()
    packer = (home / "pack" / "gltfpack.exe").is_file()
    return [*([] if have else [program()]), *([] if packer else [PACKER]), *(f for f in MODELS if not _here(home, f))]


def _here(home: Path, f: File) -> bool:
    p = home / f.name
    return p.is_file() and p.stat().st_size == f.size


def fetch(f: File, dest: Path, moved: Callable[[int], None], stop: Callable[[], bool]) -> None:
    """``moved`` hears how many bytes of this file are here."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_name(dest.name + ".part")
    if dest.is_file() and dest.stat().st_size == f.size and _sum(dest, stop) == f.sha256:
        moved(f.size)  # it was here already, but could not be unpacked
        return
    for attempt in range(12):
        have = part.stat().st_size if part.exists() else 0
        if have < f.size:
            ask = urllib.request.Request(f.url, headers={"User-Agent": "Trace desktop app", "Range": f"bytes={have}-"})
            try:
                with urllib.request.urlopen(ask, timeout=60) as r, part.open("ab" if r.status == 206 else "wb") as out:
                    while chunk := r.read(1 << 20):
                        if stop():
                            raise Stopped
                        out.write(chunk)
                        moved(out.tell())
            except (OSError, urllib.error.URLError):
                if isinstance(part, Path) and shutil.disk_usage(dest.parent).free < 50 << 20:
                    raise JobError("The disk is full") from None
                for _ in range(min(30, 2 + attempt * 2) * 5):
                    if stop():
                        raise Stopped from None
                    time.sleep(0.2)
                continue
        if part.stat().st_size == f.size and _sum(part, stop) == f.sha256:
            part.replace(dest)
            moved(f.size)
            return
        if part.stat().st_size >= f.size:
            part.unlink()  # complete but wrong
    raise JobError(f"{dest.name} could not be downloaded. Check the internet connection and try again; "
                   "it goes on where it stopped.")


def _sum(path: Path, stop: Callable[[], bool]) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        while chunk := fh.read(1 << 22):
            if stop():
                raise Stopped
            h.update(chunk)
    return h.hexdigest()


def unpack(archive: Path, folder: Path) -> None:
    """Only the program and its libraries, by their plain names."""
    new = folder.with_name(folder.name + ".new")
    shutil.rmtree(new, ignore_errors=True)
    new.mkdir(parents=True)
    with zipfile.ZipFile(archive) as z:
        for i in z.infolist():
            name = Path(i.filename).name
            if not i.is_dir() and name.lower().endswith((".dll", ".exe")) and name != "trellis-server.exe":
                with z.open(i) as src, (new / name).open("wb") as out:
                    shutil.copyfileobj(src, out)
    shutil.rmtree(folder, ignore_errors=True)
    new.replace(folder)
    archive.unlink()


def setup(j: JobContext) -> dict[str, bool]:
    home = model_maker.home()
    todo = wanted()
    total = sum(f.size for f in todo)
    if not todo:
        return {"ready": True}
    home.mkdir(parents=True, exist_ok=True)
    here = {f.name: (p.stat().st_size if (p := home / f"{f.name}.part").exists() else 0) for f in todo}
    if shutil.disk_usage(home).free < total - sum(here.values()) + (2 << 30):
        raise JobError(f"There is not enough room on this disk. {total / 1e9 + 2:.0f} GB are needed.")
    failed = threading.Event()
    began, at_first = time.monotonic(), sum(here.values())

    def say() -> None:
        done = sum(here.values())
        speed = (done - at_first) / max(1.0, time.monotonic() - began)
        left = f", {max(1, round((total - done) / speed / 60))} min left" if speed > 10_000 and done < total else ""
        j.update(done / total * 0.98, f"Downloading: {done / 1e9:.1f} of {total / 1e9:.1f} GB{left}")

    def one(f: File) -> None:
        def moved(n: int) -> None:
            here[f.name] = n
            say()

        try:
            fetch(f, home / f.name, moved, lambda: j.cancelled or failed.is_set())
            if f.name.endswith(".zip"):
                unpack(home / f.name, home / ("pack" if f is PACKER else "bin"))
        except BaseException:
            failed.set()
            raise

    say()
    with ThreadPoolExecutor(3) as pool:
        results = [pool.submit(one, f) for f in todo]
    j.check_cancelled()
    errors = [e for r in results if (e := r.exception()) and not isinstance(e, Stopped)]
    if errors:
        raise errors[0]
    return {"ready": True}


def main() -> int:
    class Printed:
        cancelled = False
        said = 0.0

        def update(self, _at: float, text: str) -> None:
            if time.monotonic() - self.said > 5:
                self.said = time.monotonic()
                print(text, flush=True)

        def check_cancelled(self) -> None:
            pass

    try:
        setup(Printed())  # type: ignore[arg-type]
    except JobError as exc:
        print(exc)
        return 1
    print("The 3D maker is here and complete.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
