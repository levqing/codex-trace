@echo off
setlocal
node "%~dp0start.mjs" --open --record-cli
if errorlevel 1 pause
