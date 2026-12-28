@echo off
setlocal EnableExtensions DisableDelayedExpansion
rem ROSSI TOOLS - Windows 11
set "TARGET=@TARGET@"
set "ROOT=%USERPROFILE%\Rossi-Automation"
set "PATH=%ProgramFiles%\nodejs;%LOCALAPPDATA%\Microsoft\WinGet\Links;%ProgramFiles%\WinGet\Links;%PATH%"
set "PLAYWRIGHT_BROWSERS_PATH=%ROOT%\browsers"
set "ANDROID_HOME=%ROOT%\sdk"
set "APPIUM_HOME="
set "CLIENT=%ROOT%\mobile\Scripts\python.exe"
if exist "%ROOT%" if not exist "%ROOT%\.rossi-setup-v1" goto conflict
if "%~1"=="run" goto run
if "%~1"=="server" goto server
if not "%~1"=="" goto failed
echo ROSSI - Installing %TARGET%
if not exist "%ROOT%\results" mkdir "%ROOT%\results" || goto failed
cd /d "%ROOT%" || goto failed
type nul > ".rossi-setup-v1" || goto failed
if "%TARGET%"=="ios" goto mobile
call :node || goto failed
if "%TARGET%"=="android" goto mobile

if not exist web mkdir web || goto failed
call npm.cmd install --prefix "%ROOT%\web" --save-exact --ignore-scripts --no-audit --no-fund playwright@1.65.0 || goto failed
call web\node_modules\.bin\playwright.cmd install %TARGET% || goto failed
goto done

:mobile
call :python || goto failed
"%CLIENT%" -m pip install Appium-Python-Client==6.8.0 || goto failed
"%CLIENT%" -I -c "from appium import webdriver" || goto failed
if "%TARGET%"=="ios" (
  echo Client only. Connect to an Appium server running on a Mac.
  goto done
)
call :java
if defined JAVA_HOME goto sdk
winget install --id EclipseAdoptium.Temurin.21.JDK --exact --source winget || goto failed
call :java
if not defined JAVA_HOME goto failed
:sdk
where android.exe >nul 2>&1
if errorlevel 1 winget install --id Google.AndroidCLI --exact --source winget || goto failed
if not exist sdk mkdir sdk || goto failed
android.exe --sdk="%ANDROID_HOME%" sdk install platform-tools platforms/android-36 build-tools/36.0.0 || goto failed
"%ANDROID_HOME%\platform-tools\adb.exe" version || goto failed
if not exist android mkdir android || goto failed
cd android || goto failed
call npm.cmd install --prefix "%CD%" --save-exact --no-audit --no-fund appium@4.1.0 appium-uiautomator2-driver@10.12.5 || goto failed
call node_modules\.bin\appium.cmd driver list --installed || goto failed
goto done

:node
node.exe -e "const [m,v,p]=process.versions.node.split('.').map(Number);process.exit(m===22&&v*100+p>=2202||m===24&&v*100+p>=1500||m>=26?0:1)" >nul 2>&1
if not errorlevel 1 exit /b 0
winget install --id OpenJS.NodeJS.24 --exact --source winget || exit /b 1
node.exe --version || exit /b 1
exit /b 0

:python
if exist "%CLIENT%" exit /b 0
py.exe -3.13 --version >nul 2>&1
if not errorlevel 1 goto launcher
if exist "%LOCALAPPDATA%\Programs\Python\Python313\python.exe" goto userpython
if exist "%ProgramFiles%\Python313\python.exe" goto machinepython
winget install --id Python.Python.3.13 --exact --source winget || exit /b 1
if exist "%LOCALAPPDATA%\Programs\Python\Python313\python.exe" goto userpython
if exist "%ProgramFiles%\Python313\python.exe" goto machinepython
:launcher
py.exe -3.13 -m venv mobile || exit /b 1
exit /b 0
:userpython
"%LOCALAPPDATA%\Programs\Python\Python313\python.exe" -m venv mobile || exit /b 1
exit /b 0
:machinepython
"%ProgramFiles%\Python313\python.exe" -m venv mobile || exit /b 1
exit /b 0

:java
set "JAVA_HOME="
if not exist "%ProgramFiles%\Eclipse Adoptium" exit /b 0
pushd "%ProgramFiles%\Eclipse Adoptium" || exit /b 1
for /d %%J in (jdk-21*) do if exist "%%J\bin\java.exe" set "JAVA_HOME=%CD%\%%J"
popd
exit /b 0

:server
if not "%TARGET%"=="android" goto failed
cd /d "%ROOT%\android" || goto failed
call :java
if not defined JAVA_HOME goto failed
set "PATH=%JAVA_HOME%\bin;%ANDROID_HOME%\platform-tools;%PATH%"
adb.exe devices || goto failed
call node_modules\.bin\appium.cmd --address 127.0.0.1
exit /b %ERRORLEVEL%

:run
cd /d "%ROOT%\results" || goto failed
if "%TARGET%"=="android" goto client
if "%TARGET%"=="ios" goto client
set "NODE_PATH=%ROOT%\web\node_modules"
node.exe - < "%~dp0playwright_scenario.js"
exit /b %ERRORLEVEL%
:client
"%CLIENT%" -I "%~dp0appium_scenario.py"
exit /b %ERRORLEVEL%

:done
echo Installation complete. See the CBT guide for the run command.
pause
exit /b 0
:conflict
echo Existing Rossi-Automation directory found. Check its contents before installing.
:failed
echo Setup failed. Check the error above and ensure WinGet is available.
pause
exit /b 1
