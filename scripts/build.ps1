<#
.SYNOPSIS
  Build Trace as a program: dist\Trace\Trace.exe. It needs no Python and no Node on the PC where it runs.

.DESCRIPTION
  Builds the pages, packs them with the server and tests the result. Everything stays in the project folder.
  Close Trace before you build. Your projects are not touched.

.EXAMPLE
  .\scripts\build.ps1

.EXAMPLE
  .\scripts\build.ps1 -Out C:\somewhere     # while the Trace in dist is open
#>
param([string]$Out)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$py = Join-Path $root '.venv\Scripts\python.exe'
if (-not $Out) { $Out = Join-Path $root 'dist' }
$exe = Join-Path $Out 'Trace\Trace.exe'
if (-not (Test-Path $py)) { throw 'Run scripts\dev.ps1 once first. It sets up what the build needs.' }
if (Get-Process Trace -ErrorAction SilentlyContinue | Where-Object Path -eq $exe) { throw 'Trace is running. Close it and build again.' }

& $py -c "from importlib.util import find_spec as f; raise SystemExit(not (f('webview') and f('PyInstaller')))"
if ($LASTEXITCODE -ne 0) {
    & $py -m pip install --quiet --disable-pip-version-check -e "$root\backend[desktop]"
    if ($LASTEXITCODE -ne 0) { throw 'The build tools could not be installed' }
}
foreach ($f in 'models\yolo11n.onnx', 'tools\tessdata\eng.traineddata') {
    if (-not (Test-Path (Join-Path $root $f))) { throw "$f is missing. Run scripts\get-models.ps1 first." }
}

Write-Host '== Building the pages' -ForegroundColor Cyan
Push-Location (Join-Path $root 'frontend')
try { npm run build --silent; if ($LASTEXITCODE -ne 0) { throw 'The pages could not be built' } } finally { Pop-Location }

Write-Host '== Packing the program (a few minutes)' -ForegroundColor Cyan
# Only Windows on the PATH: the packer takes libraries from every folder there, and an old one from
# another program (Eclipse brings a Microsoft runtime from 2020) makes Trace crash. --clean: it would keep them.
$path = $env:PATH
$env:PATH = "$env:SystemRoot\System32;$env:SystemRoot"
try {
    & $py -m PyInstaller --noconfirm --clean --log-level WARN --distpath "$Out" --workpath "$root\build" "$PSScriptRoot\trace.spec"
    if ($LASTEXITCODE -ne 0) { throw 'The program could not be packed' }
} finally { $env:PATH = $path }

Copy-Item (Join-Path $root 'LICENSE'), (Join-Path $root 'THIRD_PARTY.md') (Join-Path $Out 'Trace')

Write-Host '== Testing the program' -ForegroundColor Cyan
& (Join-Path $PSScriptRoot 'test-build.ps1') -Exe $exe

$mb = [math]::Round((Get-ChildItem "$Out\Trace" -Recurse -File | Measure-Object Length -Sum).Sum / 1MB)
Write-Host "Ready: $exe ($mb MB)" -ForegroundColor Green
Write-Host 'Put it in the Start menu with scripts\make-shortcut.ps1. To use it on another PC, copy the whole Trace folder.'
