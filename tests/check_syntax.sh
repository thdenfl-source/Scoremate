#!/usr/bin/env bash
# 빠른 문법 검사: web/js/*.js, web/sw.js (node --check) + server/*.py (py_compile)
#  ES 모듈(import/export 가 있는 파일)은 Node 20 에서도 되도록 --input-type=module 로 검사
set -u
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
PY=python3
[ -x "$ROOT/.venv/bin/python" ] && PY="$ROOT/.venv/bin/python"

export PYTHONPYCACHEPREFIX="${TMPDIR:-/tmp}/scoremate-pycache"  # server/ 안에 __pycache__ 를 만들지 않게
fail=0
for f in web/js/*.js web/sw.js; do
  if grep -qE '^[[:space:]]*(import|export)[[:space:]{*]' "$f"; then
    node --input-type=module --check <"$f" || { echo "✖ $f"; fail=1; }
  else
    node --check "$f" || { echo "✖ $f"; fail=1; }
  fi
done
for f in server/*.py; do
  "$PY" -m py_compile "$f" || { echo "✖ $f"; fail=1; }
done
[ $fail -eq 0 ] && echo "✔ 문법 검사 통과" || echo "✖ 문법 오류가 있어요"
exit $fail
