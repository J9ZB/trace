; The setup file of Trace. Make it with scripts\build-setup.ps1.
; It installs for the current user only, so Windows asks for no administrator.
#ifndef Name
  #define Name "Trace"
#endif
#ifndef AppKey
  #define AppKey "{{6B0E5C1D-3F0A-4F0B-9A55-7A1E7C9D2B41}"
#endif
#ifndef Lock
  #define Lock "Local\TraceDesktop"
#endif

[Setup]
AppId={#AppKey}
AppName={#Name}
AppVersion={#Version}
AppVerName={#Name} {#Version}
AppPublisher=~rax
AppPublisherURL=https://traceosint.app
AppSupportURL=https://github.com/J9ZB/trace/issues
AppMutex={#Lock}
VersionInfoVersion={#Version}
DefaultDirName={autopf}\{#Name}
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
DisableProgramGroupPage=yes
DisableDirPage=auto
ShowLanguageDialog=auto
WizardStyle=modern dynamic
SetupIconFile=trace.ico
WizardSmallImageFile=setup.png
UninstallDisplayIcon={app}\Trace.exe
UninstallDisplayName={#Name}
OutputDir={#Out}
OutputBaseFilename=Trace-setup
Compression=lzma2/max
SolidCompression=yes
LZMAUseSeparateProcess=yes
LZMANumBlockThreads=4

[Languages]
Name: "en"; MessagesFile: "compiler:Default.isl"
Name: "ar"; MessagesFile: "compiler:Languages\Arabic.isl"

[CustomMessages]
en.WindowPart=Getting the part of Windows that Trace needs for its window...
ar.WindowPart=جارٍ إحضار الجزء الذي يحتاجه Trace من Windows لعرض نافذته...

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"

[InstallDelete]
; an update must not leave parts of the old version behind
Type: filesandordirs; Name: "{app}\_internal"

[Files]
Source: "{#Program}\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion

[Icons]
Name: "{autoprograms}\{#Name}"; Filename: "{app}\Trace.exe"
Name: "{autodesktop}\{#Name}"; Filename: "{app}\Trace.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\Trace.exe"; Description: "{cm:LaunchProgram,{#Name}}"; Flags: nowait postinstall skipifsilent

[Code]
const
  WebView = 'Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';

function HasWebView: Boolean;
var
  V: String;
begin
  Result := (RegQueryStringValue(HKLM32, 'SOFTWARE\' + WebView, 'pv', V) or RegQueryStringValue(HKCU, 'SOFTWARE\' + WebView, 'pv', V))
    and (V <> '') and (V <> '0.0.0.0');
end;

{ Windows 11 has it. When it cannot be fetched on an older PC, Trace still works, in a plain window of Edge. }
procedure CurStepChanged(CurStep: TSetupStep);
var
  Code: Integer;
begin
  if (CurStep <> ssPostInstall) or HasWebView then
    exit;
  WizardForm.StatusLabel.Caption := CustomMessage('WindowPart');
  try
    DownloadTemporaryFile('https://go.microsoft.com/fwlink/p/?LinkId=2124703', 'webview2.exe', '', nil);
    Exec(ExpandConstant('{tmp}\webview2.exe'), '/silent /install', '', SW_HIDE, ewWaitUntilTerminated, Code);
    Log('WebView2 setup ended with ' + IntToStr(Code));
  except
    Log('WebView2 could not be fetched: ' + GetExceptionMessage);
  end;
end;
