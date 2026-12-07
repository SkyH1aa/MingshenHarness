@echo off
setlocal EnableExtensions
cd /d "%~dp0"

if not defined MSH_USER_DATA_DIR set "MSH_USER_DATA_DIR=%LOCALAPPDATA%\MingshenHarnessExperimental"
set "MSH_EXPERIMENTAL=1"
set "MSH_1400_ROOT_ACCEPTANCE="
if /I "%~1"=="--acceptance" set "MSH_1400_ROOT_ACCEPTANCE=1"

set "NODE_EXE="
for %%P in (node.exe) do if not defined NODE_EXE if exist "%%~$PATH:P" set "NODE_EXE=%%~$PATH:P"
if not defined NODE_EXE if exist "D:\NodeJs\node.exe" set "NODE_EXE=D:\NodeJs\node.exe"
if not defined NODE_EXE if exist "C:\Program Files\nodejs\node.exe" set "NODE_EXE=C:\Program Files\nodejs\node.exe"
if not defined NODE_EXE if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "NODE_EXE=%LOCALAPPDATA%\Programs\nodejs\node.exe"
if not defined NODE_EXE if exist "%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe" set "NODE_EXE=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe"
if defined NODE_EXE for %%D in ("%NODE_EXE%") do set "PATH=%%~dpD;%PATH%"

set "PNPM_CMD="
for %%P in (pnpm.cmd) do if not defined PNPM_CMD if exist "%%~$PATH:P" set "PNPM_CMD=%%~$PATH:P"
if not defined PNPM_CMD if exist "%APPDATA%\npm\pnpm.cmd" set "PNPM_CMD=%APPDATA%\npm\pnpm.cmd"
if not defined PNPM_CMD if exist "%LOCALAPPDATA%\pnpm\pnpm.cmd" set "PNPM_CMD=%LOCALAPPDATA%\pnpm\pnpm.cmd"
if not defined PNPM_CMD if exist "D:\NodeJs\pnpm.cmd" set "PNPM_CMD=D:\NodeJs\pnpm.cmd"
if not defined PNPM_CMD if exist "C:\Program Files\nodejs\pnpm.cmd" set "PNPM_CMD=C:\Program Files\nodejs\pnpm.cmd"
if not defined PNPM_CMD if exist "%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\bin\fallback\pnpm.cmd" set "PNPM_CMD=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\bin\fallback\pnpm.cmd"

set "PNPM_COREPACK="
if not defined PNPM_CMD for %%P in (corepack.cmd) do if not defined PNPM_CMD if exist "%%~$PATH:P" set "PNPM_CMD=%%~$PATH:P"
if defined PNPM_CMD for %%D in ("%PNPM_CMD%") do if /I "%%~nxD"=="corepack.cmd" set "PNPM_COREPACK=1"
if defined PNPM_CMD for %%D in ("%PNPM_CMD%") do set "PATH=%%~dpD;%PATH%"

if not defined NODE_EXE (
  echo Node.js was not found.
  echo Install Node.js 24 or newer, then run this file again.
  if /I "%~1"=="--check" exit /b 2
  goto :error
)

if not defined PNPM_CMD (
  echo pnpm was not found.
  echo Install pnpm 11 or newer, then run this file again.
  if /I "%~1"=="--check" exit /b 3
  goto :error
)

set "PNPM_COREPACK_ARG="
if defined PNPM_COREPACK set "PNPM_COREPACK_ARG=1"
"%NODE_EXE%" scripts\check-experimental-prerequisites.cjs "%PNPM_CMD%" "%PNPM_COREPACK_ARG%"
if not "%ERRORLEVEL%"=="0" (
  echo Install the required Node.js and pnpm versions, then run this file again.
  if /I "%~1"=="--check" exit /b 4
  goto :error
)

if "%~1"=="--check" (
  echo Node: %NODE_EXE%
  echo pnpm: %PNPM_CMD%
  echo Data: %MSH_USER_DATA_DIR%
  exit /b 0
)

if defined MSH_1400_ROOT_ACCEPTANCE (
  if not defined MSH_1400_ROOT_BUILD_SELECTION goto :acceptance_error
  if not defined MSH_1400_ROOT_LAUNCH_REQUEST goto :acceptance_error
  if not defined MSH_1400_ROOT_LAUNCH_MANIFEST goto :acceptance_error
  if not defined MSH_1400_ROOT_LAUNCH_EXIT goto :acceptance_error
)

echo Verifying the pinned native Windows sandbox runtime...
"%NODE_EXE%" scripts\provision-native-runtime.mjs
if not "%ERRORLEVEL%"=="0" goto :error

if exist "node_modules" goto :verify_electron
echo Installing dependencies...
if defined PNPM_COREPACK (
  call "%PNPM_CMD%" pnpm install
) else (
  call "%PNPM_CMD%" install
)
if not "%ERRORLEVEL%"=="0" goto :error

:verify_electron
"%NODE_EXE%" scripts\provision-electron-runtime.cjs
if not "%ERRORLEVEL%"=="0" goto :error

:build
echo Building the current Mingshen Harness experimental version...
"%NODE_EXE%" scripts\build-experimental-runtime.cjs "%PNPM_CMD%" "%PNPM_COREPACK%"
if not "%ERRORLEVEL%"=="0" goto :error

:launch
echo Starting Mingshen Harness 1.4.00 experimental build...
if defined MSH_1400_ROOT_ACCEPTANCE (
  "%NODE_EXE%" scripts\prepare-experimental-runtime.cjs --launch --acceptance
) else (
  "%NODE_EXE%" scripts\prepare-experimental-runtime.cjs --launch
)
if not "%ERRORLEVEL%"=="0" goto :error
exit /b 0

:acceptance_error
echo Acceptance launch request or receipt paths are missing.
exit /b 1

:error
echo.
echo Mingshen Harness failed to start.
if /I "%~1"=="--acceptance" exit /b 1
if /I not "%~1"=="--check" pause
exit /b 1
