<#
.SYNOPSIS
  Check the Windows prerequisites for Trace. Installs nothing — prints the winget command
  for anything missing. Exit code 1 if a core prerequisite (Python 3.12, Node 20+, Git) is missing.
#>
param([switch]$Quiet)

$ErrorActionPreference = 'Continue'
# pick up PATH changes from installs made after this shell started
$env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')

function Find-Tool([string]$name, [string[]]$extra) {
    $c = Get-Command $name -ErrorAction SilentlyContinue
    if ($c) { return $c.Source }
    foreach ($p in $extra) { if ($p -and (Test-Path $p)) { return $p } }
    return $null
}

$local = $env:LOCALAPPDATA
$rows = @()

$py = $null
try { $py = (& py -3.12 -c "import sys;print(sys.executable)" 2>$null) } catch {}
$rows += [pscustomobject]@{ Tool = 'Python 3.12'; Core = $true; Found = [bool]$py; Where = $py; Install = 'winget install -e --id Python.Python.3.12' }

$node = Find-Tool 'node' @()
$nodeOk = $false
if ($node) { $v = (& node --version) -replace '^v', ''; $nodeOk = [int]($v.Split('.')[0]) -ge 20 }
$rows += [pscustomobject]@{ Tool = 'Node 20+'; Core = $true; Found = $nodeOk; Where = $node; Install = 'winget install -e --id OpenJS.NodeJS.LTS' }

$git = Find-Tool 'git' @()
$rows += [pscustomobject]@{ Tool = 'Git'; Core = $true; Found = [bool]$git; Where = $git; Install = 'winget install -e --id Git.Git' }

$ff = Find-Tool 'ffmpeg' @((Get-ChildItem "$local\Microsoft\WinGet\Packages\Gyan.FFmpeg*\*\bin\ffmpeg.exe" -ErrorAction SilentlyContinue | Select-Object -First 1).FullName)
$rows += [pscustomobject]@{ Tool = 'ffmpeg/ffprobe'; Core = $false; Found = [bool]$ff; Where = $ff; Install = 'winget install -e --id Gyan.FFmpeg' }

$et = Find-Tool 'exiftool' @("$local\Programs\ExifTool\ExifTool.exe", "$env:ProgramFiles\ExifTool\ExifTool.exe")
$rows += [pscustomobject]@{ Tool = 'ExifTool'; Core = $false; Found = [bool]$et; Where = $et; Install = 'winget install -e --id OliverBetz.ExifTool' }

$ts = Find-Tool 'tesseract' @("$env:ProgramFiles\Tesseract-OCR\tesseract.exe", "$local\Programs\Tesseract-OCR\tesseract.exe")
$rows += [pscustomobject]@{ Tool = 'Tesseract'; Core = $false; Found = [bool]$ts; Where = $ts; Install = 'winget install -e --id UB-Mannheim.TesseractOCR' }

$pw = Get-ChildItem "$local\ms-playwright\chromium-*" -Directory -ErrorAction SilentlyContinue | Select-Object -Last 1
$rows += [pscustomobject]@{ Tool = 'Playwright Chromium'; Core = $false; Found = [bool]$pw; Where = $pw.FullName; Install = '.venv\Scripts\python -m playwright install chromium   (user profile only)' }

$missingCore = $rows | Where-Object { $_.Core -and -not $_.Found }
if (-not $Quiet -or $missingCore) {
    foreach ($r in $rows) {
        if ($r.Found) { Write-Host ("  [ok]      {0,-20} {1}" -f $r.Tool, $r.Where) -ForegroundColor Green }
        else { Write-Host ("  [missing] {0,-20} {1}" -f $r.Tool, $r.Install) -ForegroundColor $(if ($r.Core) { 'Red' } else { 'Yellow' }) }
    }
}
if ($missingCore) { exit 1 } else { exit 0 }
