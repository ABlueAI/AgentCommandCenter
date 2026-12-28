@echo off
rem Mako's claude wrapper for a pane (row S96, issue #756; app/claude-wrapper.js). For cmd.exe.
rem Starts the real Claude Code, the first one on PATH after this folder, with --strict-mcp-config.
rem If it can't, it says so and starts nothing.
setlocal EnableExtensions DisableDelayedExpansion
set "MAKO_PAST="
set "MAKO_REAL="
set "MAKO_STRICT=--strict-mcp-config"
if "%~1"=="daemon" goto unsafe
if "%~1"=="respawn" goto unsafe
rem These act on a background session that already runs; Claude Code reads the flag before them as a chat.
for %%S in (attach logs stop kill rm) do if "%~1"=="%%S" set "MAKO_STRICT="
for %%D in ("%PATH:;=" "%") do call :look "%%~D"
if not defined MAKO_PAST goto nopath
if not defined MAKO_REAL goto noreal
endlocal & "%MAKO_REAL%" %MAKO_STRICT% %*
exit /b

:look
rem A relative entry would run a claude out of the project's own folder.
set "MAKO_DIR=%~1"
if not defined MAKO_DIR exit /b 0
if not "%MAKO_DIR:~1,2%"==":\" if not "%MAKO_DIR:~1,2%"==":/" if not "%MAKO_DIR:~0,2%"=="\\" exit /b 0
if "%MAKO_DIR:~-1%"=="\" set "MAKO_DIR=%MAKO_DIR:~0,-1%"
if /i "%MAKO_DIR%\"=="%~dp0" (
  set "MAKO_PAST=1"
  set "MAKO_REAL="
  exit /b 0
)
if not defined MAKO_PAST exit /b 0
if defined MAKO_REAL exit /b 0
for %%N in (claude.cmd claude.exe) do if exist "%MAKO_DIR%\%%N" set "MAKO_REAL=%MAKO_DIR%\%%N"
exit /b 0

:unsafe
echo Mako: claude was not started. 'claude %~1' can start sessions without Mako's settings. Use a terminal outside Mako for it.>&2
exit /b 1
:nopath
echo Mako: claude was not started. Mako's claude wrapper is not on this pane's PATH. Close the pane and open a new one.>&2
exit /b 1
:noreal
echo Mako: claude was not started. Claude Code was not found on this pane's PATH. Install it, then restart Mako.>&2
exit /b 1
