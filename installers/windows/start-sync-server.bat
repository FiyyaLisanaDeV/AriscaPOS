@echo off
title Arisca POS — Multi-Device LAN Sync Server
setlocal

set "DATA_DIR=%ProgramData%\AriscaPOS\sync"
if not exist "%DATA_DIR%" mkdir "%DATA_DIR%"

set "KASMINI_SYNC_DB=%DATA_DIR%\sync_central.db"
set "KASMINI_SYNC_ADDR=0.0.0.0:8080"

set "TOKEN_FILE=%DATA_DIR%\sync-token.txt"
if not exist "%TOKEN_FILE%" (
  powershell -NoProfile -Command "$bytes = New-Object byte[] 24; [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes); [System.IO.File]::WriteAllText('%TOKEN_FILE%', [Convert]::ToBase64String($bytes))"
)
set /p KASMINI_SYNC_TOKEN=<"%TOKEN_FILE%"

echo ============================================================
echo   Arisca POS LAN Sync Server
echo   Port     : 8080
echo   Database : %KASMINI_SYNC_DB%
echo   Token    : %KASMINI_SYNC_TOKEN%
echo   (Masukkan URL http://IP-PC-INI:8080 ^& Token di Pengaturan HP)
echo ============================================================

"%~dp0pos-sync-server.exe"
pause
