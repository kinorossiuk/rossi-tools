@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0" || exit /b 1
py -3 -IB -c "import sys,hashlib;sys.exit(sys.version_info < (3,10) or not hasattr(hashlib,'scrypt'))" >nul 2>&1
if not errorlevel 1 (
    py -3 -IB server.py %*
    goto finish
)
python -IB -c "import sys,hashlib;sys.exit(sys.version_info < (3,10) or not hasattr(hashlib,'scrypt'))" >nul 2>&1
if not errorlevel 1 (
    python -IB server.py %*
    goto finish
)
echo Python 3.10 이상이 필요합니다. python.org에서 Windows용 Python을 설치한 뒤 다시 실행하세요.
pause
exit /b 1
:finish
if errorlevel 1 pause
