<#
.SYNOPSIS
  Put Trace in the Start menu. With -Desktop it also goes on the desktop, with -Remove both are taken away.
#>
param([switch]$Desktop, [switch]$Remove)
$ErrorActionPreference = 'Stop'
$exe = Join-Path (Split-Path -Parent $PSScriptRoot) 'dist\Trace\Trace.exe'
$start = Join-Path ([Environment]::GetFolderPath('Programs')) 'Trace.lnk'
$desk = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Trace.lnk'
$shell = New-Object -ComObject WScript.Shell
if ($Remove) {
    foreach ($l in $start, $desk) { if ((Test-Path $l) -and $shell.CreateShortcut($l).TargetPath -eq $exe) { Remove-Item $l; Write-Host "Removed $l" } }
    return
}
if (-not (Test-Path $exe)) { throw 'There is no program yet. Run scripts\build.ps1 first.' }
foreach ($l in @($start) + $(if ($Desktop) { $desk })) {
    $s = $shell.CreateShortcut($l)
    $s.TargetPath = $exe
    $s.WorkingDirectory = Split-Path $exe
    $s.Description = 'Pictures, videos, sound and places: look closely, on your own PC'
    $s.Save()
    Write-Host "Added $l" -ForegroundColor Green
}
