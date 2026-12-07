@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Claude subscription proxy (Toonflow)
if not exist node_modules\@anthropic-ai\claude-agent-sdk (
  echo Installing dependencies ...
  call npm install --no-audit --no-fund
  if errorlevel 1 ( echo npm install FAILED & pause & exit /b 1 )
)
node server.mjs
pause
