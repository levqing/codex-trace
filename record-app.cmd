@echo off
setlocal
node "%~dp0start.mjs" --record-app --app-only
if errorlevel 1 pause
