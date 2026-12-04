#!/usr/bin/env bash
# 스코어메이트 실행 (macOS / Linux)
set -e
cd "$(dirname "$0")"

red() { printf '\033[1;31m[!] %s\033[0m\n' "$1"; }

PY="$(command -v python3 || true)"
if [ -z "$PY" ]; then
  red "python3 이 없습니다."
  if command -v apt >/dev/null 2>&1; then echo "    터미널에서: sudo apt install -y python3 python3-venv"; else echo "    https://www.python.org/downloads/ 에서 설치해 주세요."; fi
  exit 1
fi
if ! "$PY" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)'; then
  red "Python 3.9 이상이 필요합니다. 지금: $("$PY" --version 2>&1)"
  exit 1
fi

# 가상환경(.venv)이 없거나, 지난번에 만들다 실패해서 망가져 있으면 새로 만듦
venv_ok() { [ -x .venv/bin/python ] && .venv/bin/python -c 'import pip' >/dev/null 2>&1; }
if ! venv_ok; then
  # 우분투·데비안 계열은 venv 부품(python3.X-venv)을 따로 설치해야 함 — 미리 확인해서 알아듣기 쉽게 안내
  if ! "$PY" -c 'import ensurepip' >/dev/null 2>&1; then
    VER="$("$PY" -c 'import sys; print(f"{sys.version_info[0]}.{sys.version_info[1]}")')"
    red "파이썬 가상환경 부품(python${VER}-venv)이 없습니다."
    echo "    아래 명령으로 설치한 뒤 다시 실행해 주세요:"
    echo
    echo "    sudo apt install -y python${VER}-venv"
    echo
    exit 1
  fi
  if [ -e .venv ]; then echo "지난번에 덜 만들어진 구성요소를 새로 만듭니다..."; else echo "처음 실행: 필요한 구성요소를 설치합니다 (몇 분 걸려요)..."; fi
  "$PY" -m venv --clear .venv
  .venv/bin/python -m pip install --upgrade pip >/dev/null 2>&1 || true
  rm -f .venv/.scoremate-req
fi

# 새 버전에서 추가된 구성요소가 있으면 설치 (바뀐 게 없으면 건너뜀)
if ! cmp -s requirements.txt .venv/.scoremate-req 2>/dev/null; then
  if .venv/bin/python -m pip install -q -r requirements.txt; then
    cp requirements.txt .venv/.scoremate-req
  elif .venv/bin/python -c 'import fastapi, uvicorn' >/dev/null 2>&1; then
    red "구성요소 확인에 실패했어요 (인터넷 연결?). 있는 것으로 일단 실행합니다."
  else
    red "필요한 구성요소를 설치하지 못했어요. 인터넷 연결을 확인하고 다시 실행해 주세요."
    exit 1
  fi
fi
exec .venv/bin/python server/app.py "$@"
