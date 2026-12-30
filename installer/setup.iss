; The installer, see build.mjs.
#define Name "SeedVista"
; What the program was called at first. Its data is still in a folder of that name, see app/main.mjs.
#define FirstName "Terrain Seed Viewer"

[Setup]
AppId={{6E0B3C55-2B0E-4C57-9C9C-7B1D5A3F8E21}
AppName={#Name}
AppVersion={#Version}
AppVerName={#Name} {#Version}
VersionInfoVersion={#NumericVersion}
VersionInfoTextVersion={#Version}
VersionInfoProductTextVersion={#Version}
; For the current user only, which needs no administrator.
PrivilegesRequired=lowest
DefaultDirName={autopf}\{#Name}
DisableProgramGroupPage=yes
DisableDirPage=no
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
WizardStyle=modern
SetupIconFile=output\icon.ico
UninstallDisplayIcon={app}\{#Name}.exe
OutputDir=output
OutputBaseFilename={#Name}-Setup-{#Version}
Compression=lzma2/max
SolidCompression=yes
CloseApplications=yes

[Languages]
Name: "german"; MessagesFile: "compiler:Languages\German.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[InstallDelete]
; Files of an earlier version.
Type: filesandordirs; Name: "{app}\resources"
Type: files; Name: "{app}\{#FirstName}.exe"
Type: files; Name: "{autoprograms}\{#FirstName}.lnk"
Type: files; Name: "{autodesktop}\{#FirstName}.lnk"

[Files]
Source: "app\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\{#Name}"; Filename: "{app}\{#Name}.exe"; AppUserModelID: "TerrainSeedViewer"
Name: "{autodesktop}\{#Name}"; Filename: "{app}\{#Name}.exe"; AppUserModelID: "TerrainSeedViewer"; Tasks: desktopicon

[Run]
Filename: "{app}\{#Name}.exe"; Description: "{cm:LaunchProgram,{#Name}}"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
; Temporary terrain and the Minecraft servers that mods ran in.
Type: filesandordirs; Name: "{localappdata}\{#FirstName}"
