@echo off
cd /d "%~dp0"
echo Starting NIKA / K.A.I Lightweight Web Mode (no Electron + auto-start Pipecat)...
start "" "http://127.0.0.1:3950/?overlay=1"
npm run web
pause
