@echo off
rem Mako's claude wrapper for a pane (row S96, issue #756; app/claude-wrapper.js). For cmd.exe.
rem Starts the real Claude Code, the first one on PATH after this folder, with --strict-mcp-config.
rem If it can't, it says so and starts nothing. Like every batch file, it makes cmd.exe read the
rem arguments a second time: put an argument with & | ^ or %% in double quotes. Never hand it outside text.
setlocal EnableExtensions DisableDelayedExpansion
set "MAKO_PAST="
set "MAKO_REAL="
set "MAKO_LAST="
set "MAKO_STRICT=--strict-mcp-config"
if "%~1"=="daemon" goto unsafe
if "%~1"=="respawn" goto unsafe
rem These act on a background session that already runs; Claude Code reads the flag before them as a chat.
for %%S in (attach logs stop kill rm) do if "%~1"=="%%S" set "MAKO_STRICT="
if not defined PATH goto nopath
set "MAKO_PATH=%PATH:"=%"
for %%D in ("%MAKO_PATH:;=" "%") do (
  set "MAKO_DIR=%%~D"
  call :look
)
if not defined MAKO_PAST goto nopath
if not defined MAKO_REAL goto noreal
rem The agents view takes the flag as its own option, for the sessions it starts.
if "%~1"=="agents" set "MAKO_LAST=--strict-mcp-config"
endlocal & "%MAKO_REAL%" %MAKO_STRICT% %* %MAKO_LAST%
exit /b

:look
rem A relative entry would run a claude out of the project's own folder.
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
