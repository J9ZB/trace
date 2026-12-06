<#
.SYNOPSIS
  Download the offline models Trace uses for Texts (OCR) and Objects (YOLO) into the project.

.DESCRIPTION
  Nothing is written outside the project folder (and a temporary folder that is deleted).
    tools\tessdata\   eng + osd copied from the Tesseract install, ara.traineddata (tessdata_fast)
    models\           yolo11n.onnx, exported once from Ultralytics' yolo11n.pt

  The ONNX export needs the `ultralytics` package and CPU-only PyTorch. They are installed into a
  throwaway venv under %TEMP% and deleted afterwards; Trace itself only needs onnxruntime.
  Each download is checked against a pinned SHA-256.

.EXAMPLE
  .\scripts\get-models.ps1
  .\scripts\get-models.ps1 -SkipYolo
#>
param([switch]$SkipYolo, [switch]$Force)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$tessdata = Join-Path $root 'tools\tessdata'
$models = Join-Path $root 'models'
New-Item -ItemType Directory -Force $tessdata, $models | Out-Null

function Get-Pinned([string]$url, [string]$dest, [string]$sha) {
    if ((Test-Path $dest) -and -not $Force) {
        if ((Get-FileHash $dest -Algorithm SHA256).Hash -eq $sha) { Write-Host "  ok    $dest"; return }
    }
    Write-Host "  get   $url"
    $tmp = "$dest.part"
    Invoke-WebRequest -Uri $url -OutFile $tmp -UseBasicParsing
    $got = (Get-FileHash $tmp -Algorithm SHA256).Hash
    if ($got -ne $sha) { Remove-Item $tmp; throw "SHA-256 mismatch for $url (got $got)" }
    Move-Item -Force $tmp $dest
}

Write-Host '== Tesseract language data' -ForegroundColor Cyan
$sysTess = @("$env:ProgramFiles\Tesseract-OCR\tessdata", "$env:LOCALAPPDATA\Programs\Tesseract-OCR\tessdata") |
    Where-Object { Test-Path $_ } | Select-Object -First 1
foreach ($f in 'eng.traineddata', 'osd.traineddata') {
    $d = Join-Path $tessdata $f
    if (-not (Test-Path $d)) {
        if (-not $sysTess) { throw 'Tesseract is not installed (run scripts\check-prereqs.ps1)' }
        Copy-Item (Join-Path $sysTess $f) $d
        Write-Host "  copy  $f"
    } else { Write-Host "  ok    $d" }
}
Get-Pinned 'https://github.com/tesseract-ocr/tessdata_fast/raw/main/ara.traineddata' `
    (Join-Path $tessdata 'ara.traineddata') 'E3206D3DC87FD50C24A0FB9F01838615911D25168F4E64415244B67D2BB3E729'

if ($SkipYolo) { exit 0 }

Write-Host '== YOLO11n (COCO) -> ONNX' -ForegroundColor Cyan
$onnx = Join-Path $models 'yolo11n.onnx'
if ((Test-Path $onnx) -and -not $Force) { Write-Host "  ok    $onnx"; exit 0 }
$work = Join-Path $env:TEMP ("trace-yolo-export-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Force $work | Out-Null
try {
    $pt = Join-Path $work 'yolo11n.pt'
    Get-Pinned 'https://github.com/ultralytics/assets/releases/download/v8.3.0/yolo11n.pt' $pt '0EBBC80D4A7680D14987A577CD21342B65ECFD94632BD9A8DA63AE6417644EE1'
    Write-Host '  temporary venv for the export (ultralytics + CPU PyTorch)'
    py -3.12 -m venv (Join-Path $work 'venv')
    $vpy = Join-Path $work 'venv\Scripts\python.exe'
    & $vpy -m pip install --quiet --upgrade pip
    & $vpy -m pip install --quiet torch --index-url https://download.pytorch.org/whl/cpu
    & $vpy -m pip install --quiet ultralytics onnx onnxslim
    Push-Location $work
    try {
        & $vpy -c "from ultralytics import YOLO; YOLO('yolo11n.pt').export(format='onnx', imgsz=640, opset=12, simplify=True, dynamic=False)"
        if ($LASTEXITCODE -ne 0) { throw 'ONNX export failed' }
    } finally { Pop-Location }
    Copy-Item (Join-Path $work 'yolo11n.onnx') $onnx
    Write-Host "  wrote $onnx  sha256=$((Get-FileHash $onnx -Algorithm SHA256).Hash)"
} finally {
    Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
}
