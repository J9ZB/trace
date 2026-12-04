<#
.SYNOPSIS
  Run every check: backend pytest + ruff + mypy, frontend tsc + eslint + vitest.
  Add -E2E to also run the Playwright end-to-end tests (starts its own servers).
#>
param([switch]$E2E)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$py = Join-Path $root '.venv\Scripts\python.exe'
$failed = @()

function Step([string]$name, [scriptblock]$cmd) {
    Write-Host "== $name" -ForegroundColor Cyan
    & $cmd
    if ($LASTEXITCODE -ne 0) { $script:failed += $name }
}

Push-Location (Join-Path $root 'backend')
Step 'pytest' { & $py -m pytest }
Step 'ruff' { & $py -m ruff check app tests ..\scripts }
Step 'mypy' { & $py -m mypy app }
Pop-Location

Push-Location (Join-Path $root 'frontend')
Step 'tsc' { npx tsc --noEmit }
Step 'eslint' { npx eslint src tests }
Step 'vitest' { npx vitest run }
if ($E2E) { Step 'playwright' { npx playwright test } }
Pop-Location

if ($failed) { Write-Host "FAILED: $($failed -join ', ')" -ForegroundColor Red; exit 1 }
Write-Host 'All checks passed.' -ForegroundColor Green
