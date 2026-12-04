# ============================================================================
# Arisca POS — Build Windows Master Installer (PowerShell)
# Jalankan di Windows 10/11 dengan Rust, Node.js/pnpm, dan Inno Setup 6.
# Output: dist-windows\Arisca-POS-v<version>-Master-Setup.exe
# ============================================================================
$ErrorActionPreference = "Stop"

$RootDir = Resolve-Path (Join-Path $PSScriptRoot "..\..")
Set-Location $RootDir

$TauriConf = Get-Content "src-tauri\tauri.conf.json" -Raw | ConvertFrom-Json
$AppVersion = $TauriConf.version
Write-Host "==> Building Arisca POS v$AppVersion Windows Master Installer..." -ForegroundColor Cyan

# 1. Build Web + Tauri Desktop App (.exe + .msi)
pnpm install
pnpm build:web
pnpm tauri build --bundles msi,nsis

# 2. Build Multi-Device LAN Sync Server
cargo build --release -p pos-sync-server

# 3. Download official runtime dependencies if not already cached
$DepsDir = Join-Path $PSScriptRoot "deps"
New-Item -ItemType Directory -Force -Path $DepsDir | Out-Null

$WebView2Installer = Join-Path $DepsDir "MicrosoftEdgeWebView2Setup.exe"
if (-not (Test-Path $WebView2Installer)) {
  Write-Host "==> Downloading Microsoft Edge WebView2 Bootstrapper..."
  Invoke-WebRequest -Uri "https://go.microsoft.com/fwlink/p/?LinkId=2124703" -OutFile $WebView2Installer
}

$VcRedistInstaller = Join-Path $DepsDir "vc_redist.x64.exe"
if (-not (Test-Path $VcRedistInstaller)) {
  Write-Host "==> Downloading Visual C++ 2015-2022 Redistributable (x64)..."
  Invoke-WebRequest -Uri "https://aka.ms/vs/17/release/vc_redist.x64.exe" -OutFile $VcRedistInstaller
}

# 4. Compile Master Installer with Inno Setup 6
$IsccPath = "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe"
if (-not (Test-Path $IsccPath)) {
  $IsccPath = (Get-Command iscc -ErrorAction SilentlyContinue).Source
}
if (-not $IsccPath -or -not (Test-Path $IsccPath)) {
  throw "Inno Setup 6 (ISCC.exe) tidak ditemukan. Install via: winget install JRSoftware.InnoSetup"
}

& $IsccPath "/DAppVersion=$AppVersion" (Join-Path $PSScriptRoot "AriscaPOS-Master.iss")
Write-Host "==> Master Installer ready: dist-windows\Arisca-POS-v$AppVersion-Master-Setup.exe" -ForegroundColor Green
