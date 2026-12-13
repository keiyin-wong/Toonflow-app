@echo off
rem Quick start: skips bun install and build:server. Use start-toonflow.bat after pulling new code.
chcp 65001 >nul
cd /d "%~dp0"
set "PATH=%USERPROFILE%\.bun\bin;%PATH%"
if not exist "build\server\index.js" (
  echo build\server\index.js not found - run start-toonflow.bat once first.
  pause
  exit /b 1
)
if exist "claude-sub-proxy\start.bat" start "Claude subscription proxy" cmd /c ""%~dp0claude-sub-proxy\start.bat""
start "" cmd /c "timeout /t 5 >nul & start http://127.0.0.1:3000"
echo Starting server on http://127.0.0.1:3000  (close this window to stop)
call bun run start:server
pause
