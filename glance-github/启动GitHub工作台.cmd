@echo off
chcp 65001 >nul
cd /d "%~dp0"

powershell -NoProfile -Command "if (Get-NetTCPConnection -LocalPort 4782 -ErrorAction SilentlyContinue) { exit 0 } else { exit 1 }"
if %errorlevel% neq 0 (
    echo 正在启动 GitHub 数据桥 (127.0.0.1:4782)...
    start "GlanceGitHubBridge" /min cmd /c "node github-bridge.mjs"
    timeout /t 2 /nobreak >nul
)

powershell -NoProfile -Command "if (Get-NetTCPConnection -LocalPort 8080 -ErrorAction SilentlyContinue) { exit 0 } else { exit 1 }"
if %errorlevel% neq 0 (
    echo 正在启动官方 Glance (http://localhost:8080)...
    start "GlanceOfficial" /min cmd /c "bin\glance.exe --config glance.yml"
    timeout /t 2 /nobreak >nul
)

start "" "http://localhost:8080/"
