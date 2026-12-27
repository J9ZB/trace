<#
.SYNOPSIS
  Download the 3D maker (picture to 3D model). The "Make 3D" window in Trace does the same with one button.

.DESCRIPTION
  Everything goes into models\trellis in the project folder: about 7 GB. Every file is checked against its checksum,
  and a download that was cut off goes on where it stopped. It runs on this PC and never sends a picture anywhere.
#>
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Push-Location (Join-Path $root 'backend')
try { & (Join-Path $root '.venv\Scripts\python.exe') -m app.services.maker_files }
finally { Pop-Location }
if ($LASTEXITCODE -ne 0) { throw 'The download did not finish. Run this script again to go on.' }
