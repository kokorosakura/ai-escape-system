@echo off
chcp 65001 >nul
cd /d %~dp0
start "" http://localhost:8000/
python -m server.app --port 8000
if errorlevel 1 py -m server.app --port 8000
pause
