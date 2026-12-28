<#
.SYNOPSIS
  Test dist\Trace\Trace.exe the way a new user would meet it: empty user folders, and no Python or Node to be found.

.DESCRIPTION
  This is not a second Windows account, but the program gets nothing from yours. It starts, answers, loads
  every part it carries, and stops. No window is opened.
#>
param([string]$Exe)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (-not $Exe) { $Exe = Join-Path $root 'dist\Trace\Trace.exe' }
if (-not (Test-Path $exe)) { throw 'There is no program yet. Run scripts\build.ps1' }
$user = Join-Path ([IO.Path]::GetTempPath()) "trace-new-user-$PID"
foreach ($d in 'AppData\Local\Temp', 'AppData\Roaming', 'Documents') { New-Item -ItemType Directory -Force (Join-Path $user $d) | Out-Null }

$start = [Diagnostics.ProcessStartInfo]::new($exe, '--check')
$start.UseShellExecute = $false
$start.WorkingDirectory = $user
foreach ($k in @($start.Environment.Keys)) { if ($k -match '^(TRACE_|PYTHON|VIRTUAL_ENV|NODE|PLAYWRIGHT)') { [void]$start.Environment.Remove($k) } }
$start.Environment['USERPROFILE'] = $user
$start.Environment['LOCALAPPDATA'] = "$user\AppData\Local"
$start.Environment['APPDATA'] = "$user\AppData\Roaming"
$start.Environment['TEMP'] = $start.Environment['TMP'] = "$user\AppData\Local\Temp"
$start.Environment['PATH'] = "$env:SystemRoot\System32;$env:SystemRoot"
# Windows marks files that come from the internet. The program must have its window then too.
$libraries = Get-ChildItem (Split-Path $exe) -Recurse -File -Include *.dll, *.exe, *.config
foreach ($f in $libraries) { Set-Content -LiteralPath $f.FullName -Stream Zone.Identifier -Value "[ZoneTransfer]`r`nZoneId=3" }
try {
    $p = [Diagnostics.Process]::Start($start)
    if (-not $p.WaitForExit(180000)) { $p.Kill($true); throw 'The program did not finish its test in 3 minutes' }
} finally { $libraries | Unblock-File }
$report = "$user\AppData\Local\Trace\check.json"
if (Test-Path $report) { Get-Content $report -Raw | Write-Host } else { throw "The program wrote no report (exit code $($p.ExitCode))" }
if ($p.ExitCode -ne 0) { throw "The program is not complete. Its log: $user\AppData\Local\Trace\desktop.log" }
if (-not (Get-Content $report -Raw | ConvertFrom-Json).window) { throw "The program has no window of its own when it was downloaded. Its log: $user\AppData\Local\Trace\desktop.log" }
Remove-Item -Recurse -Force $user
Write-Host 'The program works for a new user.' -ForegroundColor Green
