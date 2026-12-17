@echo off
chcp 65001 >nul
cd /d "%~dp0"

powershell -NoProfile -Command "if (Get-NetTCPConnection -LocalPort 4780 -ErrorAction SilentlyContinue) { exit 0 } else { exit 1 }"
if %errorlevel% neq 0 (
    echo 正在启动本地样页预览服务 (http://localhost:4780)...
    start "CreatorWorkbenchPreview" /min cmd /c "node preview-server.mjs"
    timeout /t 2 /nobreak >nul
)

start "" "http://localhost:4780/"
