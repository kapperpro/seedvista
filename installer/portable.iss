; The program without installing it, see build.mjs. It is unpacked to a temporary folder, started,
; and deleted together with everything it saved once it is closed.
#define Name "SeedVista"

[Setup]
AppId={{B0B0D0F4-6E0C-4B8C-8B43-5A1B7C7E2D90}
AppName={#Name} Portable
AppVersion={#Version}
AppVerName={#Name} {#Version}
VersionInfoVersion={#NumericVersion}
VersionInfoTextVersion={#Version}
VersionInfoProductTextVersion={#Version}
PrivilegesRequired=lowest
; Nothing to choose, and nothing that Windows remembers.
Uninstallable=no
CreateAppDir=no
DisableWelcomePage=yes
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableReadyPage=yes
DisableFinishedPage=yes
ShowLanguageDialog=no
CloseApplications=no
UsePreviousLanguage=no
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
WizardStyle=modern
SetupIconFile=output\icon.ico
OutputDir=output
OutputBaseFilename={#Name}-Portable-{#Version}
Compression=lzma2/max
SolidCompression=yes

[Languages]
Name: "german"; MessagesFile: "compiler:Languages\German.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[CustomMessages]
german.Starting=SeedVista wird gestartet
german.Unpacking=Es wird nichts installiert. Nach dem Schließen wird alles wieder gelöscht.
german.Remains=Einige Dateien waren noch in Verwendung und konnten nicht gelöscht werden. Der nächste Start löscht sie, oder Sie löschen diesen Ordner selbst:
german.Blocked=SeedVista läuft bereits. Bitte schließen Sie es zuerst.
english.Starting=Starting SeedVista
english.Unpacking=Nothing is installed. Everything is deleted again once you close it.
english.Remains=Some files were still in use and could not be deleted. The next start deletes them, or you can delete this folder yourself:
english.Blocked=SeedVista is already running. Please close it first.

[Files]
Source: "app\*"; DestDir: "{code:Folder}\app"; Flags: ignoreversion recursesubdirs createallsubdirs

[Code]
function SetVariable(Name, Value: String): Boolean;
  external 'SetEnvironmentVariableW@kernel32.dll stdcall';

const
  BM_CLICK = $00F5;
  { Only one at a time, as the folder is always the same. That way it also removes what a crash or a shutdown left behind. }
  RUNNING = 'SeedVistaPortable';

var
  IsOurs: Boolean;

function Folder(Param: String): String;
begin
  Result := AddBackslash(GetEnv('TEMP')) + 'SeedVista Portable';
end;

{ Programs need a moment to let go of their files. A folder that is in use cannot be renamed, so nothing is deleted from under a running program. }
function Clean(Seconds: Integer): Boolean;
var
  I: Integer;
  Old: String;
begin
  Old := Folder('') + ' (old)';
  for I := 0 to Seconds * 4 do begin
    if DirExists(Old) then DelTree(Old, True, True, True);
    if DirExists(Folder('')) and not DirExists(Old) and RenameFile(Folder(''), Old) then DelTree(Old, True, True, True);
    Result := not DirExists(Folder('')) and not DirExists(Old);
    if Result then Break;
    Sleep(250);
  end;
end;

function InitializeSetup: Boolean;
begin
  Result := not CheckForMutexes(RUNNING);
  if Result then begin
    CreateMutex(RUNNING);
    Result := Clean(5);
  end;
  IsOurs := Result;
  if not Result then SuppressibleMsgBox(CustomMessage('Blocked'), mbError, MB_OK, IDOK);
end;

procedure CurPageChanged(CurPageID: Integer);
begin
  { It is shown even if disabled, as the only page before unpacking. }
  if CurPageID = wpReady then PostMessage(WizardForm.NextButton.Handle, BM_CLICK, 0, 0);
  if CurPageID = wpInstalling then begin
    WizardForm.PageNameLabel.Caption := CustomMessage('Starting');
    WizardForm.PageDescriptionLabel.Caption := CustomMessage('Unpacking');
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  Code: Integer;
  Temporary: String;
begin
  if CurStep <> ssPostInstall then Exit;
  Temporary := GetEnv('TEMP');
  ForceDirectories(Folder('') + '\data\temp');
  SetVariable('SEED_VIEWER_DATA', Folder('') + '\data');
  { What the program and its parts put into the temporary folder of Windows would stay there otherwise. }
  SetVariable('TMP', Folder('') + '\data\temp');
  SetVariable('TEMP', Folder('') + '\data\temp');
  WizardForm.Hide;
  if not Exec(AddBackslash(Temporary) + 'SeedVista Portable\app\{#Name}.exe', '', AddBackslash(Temporary) + 'SeedVista Portable\app', SW_SHOWNORMAL, ewWaitUntilTerminated, Code) then
    SuppressibleMsgBox(SysErrorMessage(Code), mbError, MB_OK, IDOK);
  SetVariable('TMP', Temporary);
  SetVariable('TEMP', Temporary);
end;

procedure DeinitializeSetup;
begin
  if IsOurs and not Clean(20) then
    SuppressibleMsgBox(CustomMessage('Remains') + #13#10 + Folder(''), mbInformation, MB_OK, IDOK);
end;
