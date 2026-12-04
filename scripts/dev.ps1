<#
.SYNOPSIS
  Start Trace for development: backend (FastAPI on :8765) + frontend (Vite on :5173).

.DESCRIPTION
  First run (or with -Setup) creates .venv with Python 3.12 and installs backend + frontend
  dependencies. Nothing is installed system-wide. Then the backend starts in its own window
  and Vite runs in this one. Open http://localhost:5173

.EXAMPLE
  .\scripts\dev.ps1
  .\scripts\dev.ps1 -Setup
#>
param([switch]$Setup)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$venvPy = Join-Path $root '.venv\Scripts\python.exe'

& (Join-Path $PSScriptRoot 'check-prereqs.ps1') -Quiet
if ($LASTEXITCODE -ne 0) { Write-Host 'Fix the missing core prerequisites above, then run again.' -ForegroundColor Red; exit 1 }

if ($Setup -or -not (Test-Path $venvPy)) {
    Write-Host '== Creating Python venv (.venv, Python 3.12)' -ForegroundColor Cyan
    py -3.12 -m venv (Join-Path $root '.venv')
    & $venvPy -m pip install --upgrade pip --quiet
    & $venvPy -m pip install -e "$root\backend[dev]" --quiet
}
if ($Setup -or -not (Test-Path (Join-Path $root 'frontend\node_modules'))) {
    Write-Host '== Installing frontend packages' -ForegroundColor Cyan
    Push-Location (Join-Path $root 'frontend'); npm install --no-fund --no-audit; Pop-Location
}

Write-Host '== Starting backend on http://127.0.0.1:8765 (new window)' -ForegroundColor Cyan
$backendCmd = "Set-Location '$root\backend'; & '$venvPy' -m uvicorn app.main:app --host 127.0.0.1 --port 8765 --reload"
Start-Process pwsh -ArgumentList '-NoExit', '-Command', $backendCmd -WorkingDirectory "$root\backend" -ErrorAction SilentlyContinue
if (-not $?) { Start-Process powershell -ArgumentList '-NoExit', '-Command', $backendCmd }

Write-Host '== Starting frontend on http://localhost:5173' -ForegroundColor Cyan
Push-Location (Join-Path $root 'frontend')
try { npm run dev } finally { Pop-Location }
