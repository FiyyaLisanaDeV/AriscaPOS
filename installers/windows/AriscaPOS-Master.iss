; ============================================================================
; Arisca POS v2.5.0 — Windows Master Installer (Inno Setup 6)
; Menginstal seluruh kebutuhan aplikasi dalam 1 paket:
;   1. Arisca POS Desktop (Tauri v2 + SQLite WAL)
;   2. Microsoft Edge WebView2 Runtime (otomatis jika belum terpasang)
;   3. Visual C++ Redistributable x64 (otomatis jika belum terpasang)
;   4. Opsional: Multi-Device LAN Sync Server (pos-sync-server.exe) + Firewall
; ============================================================================

#ifndef AppVersion
  #define AppVersion "2.5.0"
#endif

#define AppName "Arisca POS"
#define AppPublisher "Toko Plastik Arisca"
#define AppExeName "Arisca POS.exe"

[Setup]
AppId={{8E5F2C10-4A93-4D62-9B18-77C0A150E250}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} v{#AppVersion}
AppPublisher={#AppPublisher}
DefaultDirName={autopf}\AriscaPOS
DefaultGroupName={#AppName}
DisableProgramGroupPage=yes
OutputDir=..\..\dist-windows
OutputBaseFilename=Arisca-POS-v{#AppVersion}-Master-Setup
SetupIconFile=..\..\src-tauri\icons\icon.ico
UninstallDisplayIcon={app}\{#AppExeName}
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequired=admin
CloseApplications=yes
RestartApplications=no

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Types]
Name: "kasir"; Description: "Komputer Kasir / Klien (Aplikasi POS + Runtime)"
Name: "server"; Description: "Komputer Utama / Server Toko (Aplikasi POS + Server Sync LAN + Runtime)"
Name: "custom"; Description: "Kustom (Pilih komponen sendiri)"; Flags: iscustom

[Components]
Name: "app"; Description: "Aplikasi Kasir & Stok Arisca POS (Wajib)"; Types: kasir server custom; Flags: fixed
Name: "runtime"; Description: "Runtime Sistem (WebView2 & Visual C++ x64 jika belum ada)"; Types: kasir server custom; Flags: fixed
Name: "syncserver"; Description: "Server Sinkronisasi LAN Multi-Perangkat (untuk sinkronisasi ke HP/PC lain)"; Types: server

[Tasks]
Name: "desktopicon"; Description: "Buat ikon pintasan di Desktop"; GroupDescription: "Pintasan:"; Components: app
Name: "firewallrule"; Description: "Buka Port Firewall 8080 (Jaringan Lokal / LAN)"; GroupDescription: "Server Sinkronisasi LAN:"; Components: syncserver
Name: "autostartsync"; Description: "Jalankan Server Sync otomatis saat Windows menyala"; GroupDescription: "Server Sinkronisasi LAN:"; Components: syncserver; Flags: unchecked

[Files]
; 1. Binary utama Arisca POS (Cargo outputs kasmini-pos.exe, installed as Arisca POS.exe)
Source: "..\..\target\release\kasmini-pos.exe"; DestDir: "{app}"; DestName: "{#AppExeName}"; Flags: ignoreversion; Components: app
Source: "..\..\src-tauri\icons\icon.ico"; DestDir: "{app}"; Flags: ignoreversion; Components: app

; 2. Runtime Dependencies (dibundel di folder deps\)
Source: "deps\MicrosoftEdgeWebView2Setup.exe"; DestDir: "{tmp}"; Flags: deleteafterinstall; Components: runtime
Source: "deps\vc_redist.x64.exe"; DestDir: "{tmp}"; Flags: deleteafterinstall; Components: runtime

; 3. Multi-Device LAN Sync Server + launcher script
Source: "..\..\target\release\pos-sync-server.exe"; DestDir: "{app}\sync-server"; Flags: ignoreversion; Components: syncserver
Source: "start-sync-server.bat"; DestDir: "{app}\sync-server"; Flags: ignoreversion; Components: syncserver

[Dirs]
Name: "{commonappdata}\AriscaPOS\sync"; Components: syncserver; Permissions: users-modify

[Icons]
Name: "{group}\{#AppName}"; Filename: "{app}\{#AppExeName}"; IconFilename: "{app}\icon.ico"; Components: app
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#AppExeName}"; IconFilename: "{app}\icon.ico"; Tasks: desktopicon
Name: "{group}\Jalankan Server Sync LAN"; Filename: "{app}\sync-server\start-sync-server.bat"; WorkingDir: "{app}\sync-server"; IconFilename: "{app}\icon.ico"; Components: syncserver
Name: "{group}\Uninstall {#AppName}"; Filename: "{uninstallexe}"; Components: app

[Run]
; Install VC++ Redistributable x64 jika belum terpasang
Filename: "{tmp}\vc_redist.x64.exe"; Parameters: "/install /quiet /norestart"; StatusMsg: "Memasang Visual C++ Runtime x64..."; Check: NeedsVCRedist; Flags: waituntilterminated; Components: runtime

; Install WebView2 Runtime jika belum terpasang
Filename: "{tmp}\MicrosoftEdgeWebView2Setup.exe"; Parameters: "/silent /install"; StatusMsg: "Memasang Microsoft Edge WebView2 Runtime..."; Check: NeedsWebView2; Flags: waituntilterminated; Components: runtime

; Buka Firewall port 8080 untuk LAN Sync
Filename: "netsh"; Parameters: "advfirewall firewall add rule name=""Arisca POS LAN Sync"" dir=in action=allow protocol=TCP localport=8080 profile=private,domain"; StatusMsg: "Membuka akses Firewall LAN (port 8080)..."; Flags: runhidden waituntilterminated; Tasks: firewallrule

; Daftarkan auto-start Task Scheduler untuk Sync Server (jika dicentang)
Filename: "schtasks"; Parameters: "/Create /TN ""AriscaPOS_SyncServer"" /TR ""\""{app}\sync-server\start-sync-server.bat\"""" /SC ONSTART /RU SYSTEM /F"; StatusMsg: "Mendaftarkan layanan otomatis Server Sync..."; Flags: runhidden waituntilterminated; Tasks: autostartsync

; Jalankan Arisca POS setelah selesai
Filename: "{app}\{#AppExeName}"; Description: "Jalankan {#AppName} sekarang"; Flags: nowait postinstall skipifsilent; Components: app

[UninstallRun]
Filename: "schtasks"; Parameters: "/Delete /TN ""AriscaPOS_SyncServer"" /F"; Flags: runhidden; RunOnceId: "RemoveSyncTask"
Filename: "netsh"; Parameters: "advfirewall firewall delete rule name=""Arisca POS LAN Sync"""; Flags: runhidden; RunOnceId: "RemoveFirewallRule"

[Code]
function NeedsWebView2(): Boolean;
var
  Version: String;
begin
  Result := not (
    RegQueryStringValue(HKEY_LOCAL_MACHINE, 'SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}', 'pv', Version) or
    RegQueryStringValue(HKEY_CURRENT_USER, 'Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}', 'pv', Version)
  ) or (Version = '');
end;

function NeedsVCRedist(): Boolean;
var
  Installed: Cardinal;
begin
  Result := not RegQueryDWordValue(HKEY_LOCAL_MACHINE, 'SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64', 'Installed', Installed) or (Installed <> 1);
end;
