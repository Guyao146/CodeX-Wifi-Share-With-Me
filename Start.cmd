@echo off
setlocal
chcp 65001 >nul
pushd "%~dp0" || exit /b 1
where.exe node.exe >nul 2>&1
if errorlevel 1 (
  echo Please install Node.js 22 or newer.
  pause
  popd
  exit /b 1
)
node.exe "%~dp0lan.mjs" open
set "rc=%errorlevel%"
popd
if not "%rc%"=="0" pause
exit /b %rc%
