@echo off
chcp 65001 > nul
cd /d "%~dp0"
where python >nul 2>nul
if errorlevel 1 (
  echo [!] Python이 없습니다. https://www.python.org/downloads/ 에서 설치해 주세요.
  echo     설치할 때 "Add Python to PATH" 를 꼭 체크하세요.
  pause
  exit /b 1
)
if not exist ".venv" (
  echo 처음 실행: 필요한 구성요소를 설치합니다...
  python -m venv .venv
  .venv\Scripts\python -m pip install --upgrade pip >nul
)
.venv\Scripts\python -m pip install -q -r requirements.txt
.venv\Scripts\python server\app.py
pause
