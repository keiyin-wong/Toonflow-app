@echo off
chcp 65001 >nul
cd /d "%~dp0"
rem Builds claude-sub-proxy.exe (one file, Bun inside). It must stay in this folder: Claude Code is read from node_modules here.
if not exist node_modules\@anthropic-ai\claude-agent-sdk (
  call npm install --no-audit --no-fund
  if errorlevel 1 ( echo npm install FAILED & pause & exit /b 1 )
)
set "BUN=%USERPROFILE%\.bun\bin\bun.exe"
if not exist "%BUN%" set "BUN=bun"
"%BUN%" build server.mjs --compile --target=bun-windows-x64 --outfile claude-sub-proxy.exe
if errorlevel 1 ( echo build FAILED & pause & exit /b 1 )
echo Built claude-sub-proxy.exe
