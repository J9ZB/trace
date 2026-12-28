<#
.SYNOPSIS
  Make the two downloads from the finished program: Trace-setup.exe and Trace-windows.zip.

.DESCRIPTION
  Run scripts\build.ps1 first. The setup file is made with Inno Setup, which is fetched once into build\inno
  and not installed.

.EXAMPLE
  .\scripts\build-setup.ps1
#>
param([string]$Out, [string[]]$Define = @(), [switch]$NoZip)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (-not $Out) { $Out = Join-Path $root 'dist' }
$program = Join-Path $Out 'Trace'
if (-not (Test-Path "$program\Trace.exe.config")) { throw 'There is no program yet. Run scripts\build.ps1 first.' }
$version = [regex]::Match((Get-Content "$root\backend\app\core\config.py" -Raw), 'APP_VERSION = "([\d.]+)"').Groups[1].Value

$inno = Join-Path $root 'build\inno'
if (-not (Test-Path "$inno\tools\ISCC.exe")) {
    New-Item -ItemType Directory -Force $inno | Out-Null
    $pack = Join-Path $inno 'inno.zip'
    Invoke-WebRequest 'https://api.nuget.org/v3-flatcontainer/tools.innosetup/7.1.1/tools.innosetup.7.1.1.nupkg' -OutFile $pack
    if ((Get-FileHash $pack).Hash -ne '116cc1548c861f2f9bb9aef9b3017ed834e49804b6435853a8b6ba2e8f76ba67') { throw 'The download of Inno Setup is not the expected file' }
    Expand-Archive $pack $inno -Force
}
& "$inno\tools\ISCC.exe" /Qp "/DVersion=$version" "/DProgram=$program" "/DOut=$Out" @Define "$PSScriptRoot\trace.iss"
if ($LASTEXITCODE -ne 0) { throw 'The setup file could not be made' }
if (-not $NoZip) {
    & "$root\.venv\Scripts\python.exe" -c "import shutil,sys; shutil.make_archive(sys.argv[1], 'zip', sys.argv[2], 'Trace')" "$Out\Trace-windows" $Out
    if ($LASTEXITCODE -ne 0) { throw 'The zip could not be made' }
}
Get-ChildItem $Out -File -Filter Trace-* | ForEach-Object { '{0}  {1:N0} MB  SHA-256 {2}' -f $_.Name, ($_.Length / 1MB), (Get-FileHash $_).Hash }
