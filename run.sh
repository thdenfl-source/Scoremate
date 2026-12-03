#!/usr/bin/env bash
# 스코어메이트 실행 (macOS / Linux)
set -e
cd "$(dirname "$0")"
PY=python3
command -v $PY >/dev/null 2>&1 || { echo "[!] python3 이 필요합니다: https://www.python.org/downloads/"; exit 1; }
if [ ! -d .venv ]; then
  echo "처음 실행: 필요한 구성요소를 설치합니다..."
  $PY -m venv .venv
  .venv/bin/python -m pip install --upgrade pip >/dev/null
fi
# 새 버전에서 추가된 구성요소가 있으면 설치 (이미 있으면 금방 끝남)
.venv/bin/python -m pip install -q -r requirements.txt
exec .venv/bin/python server/app.py "$@"
