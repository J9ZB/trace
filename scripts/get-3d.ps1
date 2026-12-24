<#
.SYNOPSIS
  Set up the 3D maker (picture to 3D model). It runs on this PC and never sends a picture anywhere.

.DESCRIPTION
  Everything goes into models\3d in the project folder: about 15 GB of model files and 5 GB for its own Python.
  It needs an NVIDIA graphics card with 8 GB of memory. A download that was cut off goes on where it stopped.

  The models are Hunyuan3D-2 by Tencent. Their licence does not cover the European Union, the United Kingdom and
  South Korea: models\3d\code\LICENSE.
#>
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$home3d = Join-Path $root 'models\3d'
$python = Join-Path $home3d 'env\Scripts\python.exe'

& (Join-Path $root '.venv\Scripts\python.exe') (Join-Path $PSScriptRoot 'get_3d.py')
if ($LASTEXITCODE -ne 0) { throw 'The download did not finish. Run this script again to go on.' }

if (-not (Test-Path $python)) { py -3.12 -m venv (Join-Path $home3d 'env') }
& $python -m pip install --disable-pip-version-check -r (Join-Path $PSScriptRoot 'requirements_3d.txt')
if ($LASTEXITCODE -ne 0) { throw 'The Python packages could not be installed' }
$wheel = Get-ChildItem (Join-Path $home3d 'wheels\custom_rasterizer-*.whl') | Select-Object -First 1
& $python -m pip install --disable-pip-version-check --no-deps $wheel.FullName
if ($LASTEXITCODE -ne 0) { throw 'The painting part could not be installed' }
Write-Host 'The 3D maker is ready.' -ForegroundColor Green
