@echo off
rem DSH profile self-heal guard: strip BOM from profile JSON, remove stale package.json.lock.
rem Usage: dsh-profile-bom-doctor.cmd [--check] [--quiet] [--fix] [--home <dir>]
rem Default (no args) = --quiet --fix, used by the logon task.
setlocal
set "DOCTOR=%~dp0dsh-profile-bom-doctor.mjs"
set "NODE="
for %%F in ("%USERPROFILE%\.dsh\dsh-runtimes\*\dependencies\node\bin\node.exe") do if exist "%%~fF" set "NODE=%%~fF"
if not defined NODE if exist "%LOCALAPPDATA%\Programs\DeepSeek Harness\DeepSeek Harness.exe" (
  set "ELECTRON_RUN_AS_NODE=1"
  set "NODE=%LOCALAPPDATA%\Programs\DeepSeek Harness\DeepSeek Harness.exe"
)
if not defined NODE exit /b 0
set "ARGS=%*"
if not defined ARGS set "ARGS=--quiet --fix"
"%NODE%" "%DOCTOR%" %ARGS%
endlocal
