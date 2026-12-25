@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
rem Double-click to build the Windows installer: build\desktop\artifacts\toonflow-VERSION-Setup.exe
rem Paths are only used inside quotes and never inside ( ) blocks, so spaces, & and ( ) in folder names are fine.
cd /d "%~dp0"
if errorlevel 1 goto wrong_folder
if not exist "apps\desktop\scripts\packageWindows.ts" goto wrong_folder
set "ROOT=%CD%"
set "LOG=%CD%\package-windows.log"
set "PATH=%USERPROFILE%\.bun\bin;%PATH%"
set "BUN_INSTALL_CACHE_DIR=%CD%\.bun-cache"
echo ===== %date% %time% ===== > "%LOG%"

echo [1/5] Looking for Bun and NSIS ...
where bun >> "%LOG%" 2>&1
if errorlevel 1 goto no_bun

call bun --version >> "%LOG%" 2>&1
set "MAKENSIS="
if defined NSIS_PATH set "NSIS_PATH=%NSIS_PATH:"=%"
if not defined NSIS_PATH goto find_nsis
if exist "%NSIS_PATH%" set "MAKENSIS=%NSIS_PATH%"
if not defined MAKENSIS echo       NSIS_PATH is set, but there is no file at that place. Looking elsewhere ...
:find_nsis
if not defined MAKENSIS if exist "%ProgramFiles(x86)%\NSIS\makensis.exe" set "MAKENSIS=%ProgramFiles(x86)%\NSIS\makensis.exe"
if not defined MAKENSIS if exist "%ProgramFiles%\NSIS\makensis.exe" set "MAKENSIS=%ProgramFiles%\NSIS\makensis.exe"
if not defined MAKENSIS for /f "delims=" %%f in ('where makensis.exe 2^>nul') do if not defined MAKENSIS set "MAKENSIS=%%f"
rem electron-builder keeps its own copy of NSIS, one or two folders deep.
if not defined MAKENSIS for /d %%d in ("%LOCALAPPDATA%\electron-builder\Cache\nsis*") do (
  if exist "%%~d\makensis.exe" set "MAKENSIS=%%~d\makensis.exe"
  for /d %%e in ("%%~d\*") do if exist "%%~e\makensis.exe" set "MAKENSIS=%%~e\makensis.exe"
)
if not defined MAKENSIS goto no_nsis
set "NSIS_PATH=%MAKENSIS%"
echo NSIS: "%NSIS_PATH%" >> "%LOG%"

echo [2/5] Checking that Toonflow is closed ...
:check_running
rem Exit code 3: a program from build\ is running, or the server (build/server/index.js) runs and was not started from another folder.
powershell -NoProfile -ExecutionPolicy Bypass -Command "$r=$env:ROOT+'\'; $all=@(Get-CimInstance Win32_Process); $by=@{}; foreach($p in $all){$by[[int]$p.ProcessId]=$p}; foreach($p in $all){ if($p.ExecutablePath -and $p.ExecutablePath.StartsWith($r+'build\',[StringComparison]::OrdinalIgnoreCase)){exit 3}; if($p.Name -notin 'bun.exe','node.exe' -or $p.CommandLine -notmatch 'build[\\/]server[\\/]index\.js'){continue}; $here=$true; $a=$p; for($i=0; $a -and $i -lt 12; $i++){ $c=[string]$a.CommandLine; if($c.IndexOf($r,[StringComparison]::OrdinalIgnoreCase) -ge 0){break}; if($c -match '[a-z]:\\.*toonflow\.bat'){$here=$false; break}; $a=$by[[int]$a.ParentProcessId] }; if($here){exit 3} }; exit 0" >> "%LOG%" 2>&1
if not "%errorlevel%"=="3" goto not_running
echo.
echo   Toonflow is running from this folder. Packaging replaces files that it uses.
echo   Save your work and close Toonflow: the start-toonflow.bat or quick-start-toonflow.bat window,
echo   or the desktop app. This file does not close it for you.
echo   Then press any key here to go on. To stop without packaging, close this window.
pause >nul
goto check_running
:not_running

echo [3/5] Getting the parts the build needs (bun install) ...
call bun install --frozen-lockfile >> "%LOG%" 2>&1
if not "%errorlevel%"=="0" set "STEP=bun install" & goto failed

if exist ".hutch\dependencies.lock" goto sdk_ready
echo [4/5] Downloading the Electrobun SDK ...
call bun apps/desktop/node_modules/electrobun/bin/electrobun.cjs prepare >> "%LOG%" 2>&1
if not "%errorlevel%"=="0" set "STEP=download of the Electrobun SDK" & goto failed
goto package
:sdk_ready
echo [4/5] Electrobun SDK already there
:package
if exist "claude-sub-proxy\server.mjs" if not exist "claude-sub-proxy\node_modules\@anthropic-ai\claude-agent-sdk" echo       Note: the Claude subscription proxy will not be in the installer. To add it, run "npm install" in claude-sub-proxy first.
echo [5/5] Building the installer. This takes about 4 minutes or more, please wait ...
set "STARTED="
for /f %%t in ('powershell -NoProfile -Command "[DateTime]::UtcNow.Ticks"') do set "STARTED=%%t"
call bun run package:desktop >> "%LOG%" 2>&1
if not "%errorlevel%"=="0" set "STEP=build of the installer" & goto failed

rem Only a file written by this run counts; an older installer is never reported as the new one.
set "INSTALLER="
for /f "delims=" %%f in ('powershell -NoProfile -Command "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-ChildItem -LiteralPath (Join-Path $env:ROOT 'build\desktop\artifacts') -Recurse -Filter 'toonflow-*-Setup.exe' | Where-Object { $_.LastWriteTimeUtc.Ticks -ge [long]$env:STARTED } | Sort-Object LastWriteTimeUtc | Select-Object -Last 1 -ExpandProperty FullName"') do set "INSTALLER=%%f"
if not defined INSTALLER set "STEP=check for the new installer" & goto failed

echo.
echo DONE. The new installer is:
echo   "%INSTALLER%"
echo It is not signed, so Windows may show a warning when you open it.
explorer /select,"%INSTALLER%"
echo.
pause
exit /b 0

:wrong_folder
echo.
echo STOPPED: package-windows.bat must stay in the Toonflow project folder, next to package.json.
goto stopped

:no_bun
echo.
echo STOPPED: Bun is not installed. Toonflow needs it to build.
echo To install it, open PowerShell, paste this line and press Enter:
echo   ^& ([scriptblock]::Create((irm bun.sh/install.ps1))) -Version 1.4.3
echo Then double-click package-windows.bat again.
goto stopped

:no_nsis
echo.
echo STOPPED: NSIS is not installed. It is the free tool that makes the installer.
echo Download NSIS 3 from https://nsis.sourceforge.io/Download and install it in the folder it suggests.
echo Then double-click package-windows.bat again.
echo If you have NSIS in another folder, set NSIS_PATH to the full path of makensis.exe.
goto stopped

:failed
echo.
echo FAILED at this step: %STEP%
echo The details are at the end of this file:
echo   "%LOG%"

:stopped
echo.
echo No new installer was made. If there is a Setup.exe in build\desktop\artifacts, it is an older one.
echo.
pause
exit /b 1
