@echo off
chcp 65001 > nul
setlocal
cd /d "%~dp0"

rem ── 파이썬 찾기: py 런처 → python (마이크로소프트 스토어 바로가기는 제외) ──
set "PY="
py -3 -c "import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)" >nul 2>nul && set "PY=py -3"
if not defined PY (
  python -c "import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)" >nul 2>nul && set "PY=python"
)
if not defined PY (
  echo [!] Python 3.9 이상이 없습니다. https://www.python.org/downloads/ 에서 설치해 주세요.
  echo     설치할 때 "Add Python to PATH" 를 꼭 체크하세요.
  echo     ^(설정 - 앱 - 고급 앱 설정 - 앱 실행 별칭에서 python.exe 스토어 바로가기를 꺼야 할 수도 있어요^)
  pause
  exit /b 1
)

rem ── 가상환경(.venv)이 없거나 망가져 있으면 새로 만듦 ──
set "VENV_OK="
if exist ".venv\Scripts\python.exe" (
  ".venv\Scripts\python.exe" -c "import pip" >nul 2>nul && set "VENV_OK=1"
)
if not defined VENV_OK (
  if exist ".venv" (echo 지난번에 덜 만들어진 구성요소를 새로 만듭니다...) else (echo 처음 실행: 필요한 구성요소를 설치합니다 ^(몇 분 걸려요^)...)
  %PY% -m venv --clear .venv
  if errorlevel 1 (
    echo [!] 가상환경을 만들지 못했어요. Python을 다시 설치해 보세요.
    pause
    exit /b 1
  )
  ".venv\Scripts\python.exe" -m pip install --upgrade pip >nul 2>nul
  if exist ".venv\.scoremate-req" del ".venv\.scoremate-req"
)

rem ── 새 버전에서 추가된 구성요소 설치 (바뀐 게 없으면 건너뜀) ──
fc /b requirements.txt ".venv\.scoremate-req" >nul 2>nul
if errorlevel 1 (
  ".venv\Scripts\python.exe" -m pip install -q -r requirements.txt
  if errorlevel 1 (
    ".venv\Scripts\python.exe" -c "import fastapi, uvicorn" >nul 2>nul
    if errorlevel 1 (
      echo [!] 필요한 구성요소를 설치하지 못했어요. 인터넷 연결을 확인하고 다시 실행해 주세요.
      pause
      exit /b 1
    )
    echo [!] 구성요소 확인에 실패했어요 ^(인터넷 연결?^). 있는 것으로 일단 실행합니다.
  ) else (
    copy /y requirements.txt ".venv\.scoremate-req" >nul
  )
)
".venv\Scripts\python.exe" server\app.py
pause
