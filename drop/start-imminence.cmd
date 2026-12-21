@echo off
rem Double-click to start Imminence (your VJ app + client uploads). Keep the window open during the event.
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Install it first: winget install OpenJS.NodeJS.LTS
  pause
  exit /b 1
)
node server.mjs %*
pause
