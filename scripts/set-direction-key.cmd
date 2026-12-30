@echo off
setlocal
rem Double-clickable launcher for set-direction-key.ps1.
rem The key is entered into a hidden prompt and stored only in the current
rem user's environment as DIRECTION_API_KEY.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0set-direction-key.ps1" %*
set "rc=%ERRORLEVEL%"
echo.
if not "%rc%"=="0" echo Failed with exit code %rc%.
pause
exit /b %rc%
