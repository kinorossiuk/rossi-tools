@echo off
setlocal EnableExtensions DisableDelayedExpansion
set "TARGET=@TARGET@"
set "PATH=%SystemRoot%\System32;%SystemRoot%;%LOCALAPPDATA%\Microsoft\WinGet\Links;%USERPROFILE%\Rossi-Automation\sdk\platform-tools;%LOCALAPPDATA%\Android\Sdk\platform-tools;%PATH%"
cd /d "%~dp0.." || goto fail
call :python
if defined PYTHON goto ready
winget install --id Python.Python.3.13 --exact --source winget || goto fail
call :python
if not defined PYTHON goto fail
:ready
if "%TARGET%"=="ios" goto start
if "%TARGET%"=="android" goto android
set "VENV=%LOCALAPPDATA%\Rossi-Screen\playwright-1.65.0"
if not exist "%VENV%\Scripts\python.exe" "%PYTHON%" -I -m venv "%VENV%" || goto fail
set "PYTHON=%VENV%\Scripts\python.exe"
"%PYTHON%" -I -m pip install --disable-pip-version-check playwright==1.65.0 || goto fail
"%PYTHON%" -I -m playwright install "%TARGET%" || goto fail
goto start

:android
where adb.exe >nul 2>&1
if errorlevel 1 winget install --id Google.PlatformTools --exact --source winget || goto fail
adb.exe version || goto fail
:start
"%PYTHON%" -IB -u -X utf8 bridge.py "%TARGET%" || goto fail
exit /b 0

:python
set "PYTHON="
if exist "%LOCALAPPDATA%\Programs\Python\Python313\python.exe" set "PYTHON=%LOCALAPPDATA%\Programs\Python\Python313\python.exe"
if exist "%ProgramFiles%\Python313\python.exe" set "PYTHON=%ProgramFiles%\Python313\python.exe"
exit /b 0
:fail
echo Check WinGet, Python and the selected device. Extract the ZIP before starting.
pause
exit /b 1
