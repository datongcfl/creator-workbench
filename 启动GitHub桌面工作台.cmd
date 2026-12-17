@echo off
cd /d "%~dp0glance-desktop"
start "" "%~dp0glance-desktop\node_modules\electron\dist\electron.exe" .
