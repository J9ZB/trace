# PyInstaller recipe for the Trace program. Run it with scripts\build.ps1.
from pathlib import Path

from PyInstaller.utils.hooks import collect_data_files, collect_submodules, copy_metadata

ROOT = Path(SPECPATH).parent
APP = ROOT / "backend" / "app"

datas = [
    # only the sources: the compiled copies carry the folder names of this PC
    *((str(p), str(Path("app") / p.parent.relative_to(APP))) for p in (APP / "migrations").rglob("*") if p.is_file() and "__pycache__" not in p.parts),
    (str(APP / "services" / "browser_bar.js"), "app/services"),
    (str(APP / "core" / "arabic.json"), "app/core"),
    (str(ROOT / "frontend" / "dist"), "frontend/dist"),
    (str(ROOT / "scripts" / "trace.ico"), "scripts"),
]
for rel in ("tools/tessdata", "models/yolo11n.onnx"):  # from scripts\get-models.ps1
    p = ROOT / rel
    if p.exists():
        datas.append((str(p), rel if p.is_dir() else str(Path(rel).parent)))
datas += collect_data_files("tzdata") + collect_data_files("py3langid") + copy_metadata("imagehash")

a = Analysis(
    [str(APP / "desktop.py")],
    pathex=[str(ROOT / "backend")],
    datas=datas,
    hiddenimports=collect_submodules("app") + collect_submodules("uvicorn") + collect_submodules("tzdata")
    + collect_submodules("phonenumbers.data") + ["phonenumbers"]
    + ["logging.config", "webview.platforms.edgechromium", "webview.platforms.winforms"],
    excludes=["tkinter", "matplotlib", "pytest", "mypy", "IPython", "torch"],
)
pyz = PYZ(a.pure)
exe = EXE(pyz, a.scripts, exclude_binaries=True, name="Trace", console=False, icon=str(ROOT / "scripts" / "trace.ico"))
COLLECT(exe, a.binaries, a.datas, name="Trace")

# Windows marks every file of a download, and .NET then refuses the libraries that draw the window.
# This file next to Trace.exe allows them. Without it a downloaded Trace opens in the browser.
(Path(DISTPATH) / "Trace" / "Trace.exe.config").write_text(
    '<?xml version="1.0" encoding="utf-8"?>\n<configuration><runtime><loadFromRemoteSources enabled="true"/></runtime></configuration>\n',
    encoding="utf-8")
