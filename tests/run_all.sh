#!/usr/bin/env bash
# 스코어메이트 화면 회귀 시험 — 서버 두 개를 띄우고 tests/e2e/*.js 를 차례로 실행
#
#   bash tests/run_all.sh              # 전부
#   bash tests/run_all.sh tabs lic     # 이름으로 골라서
#
# 환경변수
#   SM_PC_URL   PC 서버 주소   (기본 http://localhost:8781)  — 포트는 주소에서 읽음
#   SM_APP_URL  앱 화면 주소   (기본 http://localhost:8795)
#   SM_APP_ROOT 앱 화면 폴더   (기본 web/ — mobile/www 를 쓰려면 그 경로)
#   SM_TEST_TIMEOUT  시험 하나당 제한 시간(초, 기본 300)
#   SM_OUT      화면 사진·기록을 둘 폴더 (기본: 임시 폴더)
#   SM_REUSE_SERVERS=1  포트에 이미 떠 있는 서버를 그대로 씀 (기본: 멈추고 알려 줌)
#
# 이 스크립트가 띄운 프로세스만 끝낼 때 멈춰요. 이미 떠 있던 서버는 건드리지 않아요.
set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

export SM_PC_URL="${SM_PC_URL:-http://localhost:8781}"
export SM_APP_URL="${SM_APP_URL:-http://localhost:8795}"
SM_PC_URL="${SM_PC_URL%/}"; SM_APP_URL="${SM_APP_URL%/}"
PC_PORT="${SM_PC_URL##*:}"
APP_PORT="${SM_APP_URL##*:}"
TEST_TIMEOUT="${SM_TEST_TIMEOUT:-300}"

WORK="$(mktemp -d "${TMPDIR:-/tmp}/scoremate-test.XXXXXX")"
export SM_OUT="${SM_OUT:-$WORK/out}"
mkdir -p "$SM_OUT/logs"

# 시험 순서 (PC 서버 → 앱 화면). 앱 화면 시험에도 PC 서버를 쓰는 것이 있음 (tiles)
TESTS=(uiA bC tabs amt tabs_app menu_all lic playui savedlg tiles side cap fix65 latrec)
# 시험별 제한 시간(초) — 자동 채보는 오래 걸림 (macOS 기본 bash 3.2 에서도 되게 case 로)
limit_for() { case $1 in amt) echo 900 ;; cap) echo 600 ;; *) echo "$TEST_TIMEOUT" ;; esac; }

if [ $# -gt 0 ]; then TESTS=("$@"); fi

PIDS=()
cleanup() {
  for pid in "${PIDS[@]:-}"; do
    [ -n "$pid" ] || continue
    if kill -0 "$pid" 2>/dev/null; then
      kill -TERM "$pid" 2>/dev/null
      for _ in 1 2 3 4 5 6 7 8 9 10; do kill -0 "$pid" 2>/dev/null || break; sleep 0.5; done
      kill -KILL "$pid" 2>/dev/null
    fi
  done
  rm -rf "$WORK/inbox" "$WORK/library"; rmdir "$WORK" 2>/dev/null  # 기록(out)이 없으면 임시 폴더도 지움
}
trap cleanup EXIT
trap 'exit 130' INT TERM

answers() { curl -s -o /dev/null --max-time 2 "$1/"; }

wait_for() { # 주소 이름 pid
  local url=$1 name=$2 pid=$3
  for _ in $(seq 1 120); do
    if answers "$url"; then echo "  ✔ $name 준비됨 ($url)"; return 0; fi
    if ! kill -0 "$pid" 2>/dev/null; then echo "  ✖ $name 가 시작하자마자 끝났어요"; return 1; fi
    sleep 0.5
  done
  echo "  ✖ $name 가 60초 안에 응답하지 않았어요 ($url)"; return 1
}

port_busy() { # 이미 누가 쓰고 있으면: 다시 쓰기(SM_REUSE_SERVERS=1) 아니면 그만
  local url=$1 name=$2
  if answers "$url"; then
    if [ "${SM_REUSE_SERVERS:-0}" = 1 ]; then echo "  • $name: 이미 떠 있는 서버를 씀 ($url)"; return 0; fi
    echo "✖ $url 에 이미 다른 서버가 떠 있어요. 끄거나 SM_PC_URL/SM_APP_URL 로 다른 포트를 쓰거나 SM_REUSE_SERVERS=1 로 다시 쓰세요." >&2
    exit 2
  fi
  return 1
}

PY=python3
[ -x "$ROOT/.venv/bin/python" ] && PY="$ROOT/.venv/bin/python"

echo "▶ 서버 준비"
if ! port_busy "$SM_PC_URL" "PC 서버"; then
  mkdir -p "$WORK/inbox" "$WORK/library"
  SCOREMATE_INBOX="$WORK/inbox" SCOREMATE_LIBRARY="$WORK/library" PORT="$PC_PORT" NO_BROWSER=1 \
    "$PY" server/app.py --no-browser >"$SM_OUT/logs/_pc_server.log" 2>&1 &
  PIDS+=($!)
  wait_for "$SM_PC_URL" "PC 서버" "$!" || { tail -30 "$SM_OUT/logs/_pc_server.log"; exit 2; }
fi
if ! port_busy "$SM_APP_URL" "앱 화면"; then
  node tests/serve_app.js "$APP_PORT" >"$SM_OUT/logs/_app_server.log" 2>&1 &
  PIDS+=($!)
  wait_for "$SM_APP_URL" "앱 화면" "$!" || { tail -30 "$SM_OUT/logs/_app_server.log"; exit 2; }
fi

# 제한 시간: GNU timeout 이 있으면 그것, 없으면(macOS 기본) 직접
run_limited() { # 초 명령...
  local secs=$1; shift
  if command -v timeout >/dev/null 2>&1; then timeout --kill-after=15 "$secs" "$@"; return $?; fi
  "$@" & local pid=$!
  ( sleep "$secs"; kill -TERM "$pid" 2>/dev/null; sleep 15; kill -KILL "$pid" 2>/dev/null ) >/dev/null 2>&1 &
  local dog=$!
  wait "$pid"; local rc=$?
  kill "$dog" 2>/dev/null; wait "$dog" 2>/dev/null
  [ $rc -eq 143 ] || [ $rc -eq 137 ] && rc=124
  return $rc
}

group() { [ -n "${GITHUB_ACTIONS:-}" ] && echo "::group::$*" || echo "──── $*"; }
endgroup() { [ -n "${GITHUB_ACTIONS:-}" ] && echo "::endgroup::"; return 0; }

RESULTS=(); FAILED=0
echo "▶ 시험 ${#TESTS[@]}개 (기록: $SM_OUT)"
for t in "${TESTS[@]}"; do
  f="tests/e2e/$t.js"
  if [ ! -f "$f" ]; then RESULTS+=("$t|FAIL|0|파일 없음"); FAILED=$((FAILED + 1)); continue; fi
  lim=$(limit_for "$t")
  log="$SM_OUT/logs/$t.log"
  start=$(date +%s)
  run_limited "$lim" node "$f" >"$log" 2>&1
  rc=$?
  secs=$(( $(date +%s) - start ))
  case $rc in
    0) st=PASS ;;
    77) st=SKIP ;;
    124) st=TIMEOUT; echo "RESULT TIMEOUT (${lim}s)" >>"$log" ;;
    *) st=FAIL ;;
  esac
  note=$(grep -m1 '^SKIP' "$log" 2>/dev/null | cut -c1-70)
  RESULTS+=("$t|$st|$secs|$note")
  [ "$st" = FAIL ] || [ "$st" = TIMEOUT ] && FAILED=$((FAILED + 1))
  group "$t — $st (${secs}s)"; cat "$log"; endgroup
done

echo
echo "┌────────────┬─────────┬───────┐"
printf "│ %-10s │ %-7s │ %5s │\n" "test" "result" "sec"
echo "├────────────┼─────────┼───────┤"
for r in "${RESULTS[@]}"; do
  IFS='|' read -r n s d note <<<"$r"
  printf "│ %-10s │ %-7s │ %5s │ %s\n" "$n" "$s" "$d" "$note"
done
echo "└────────────┴─────────┴───────┘"
if [ "$FAILED" -gt 0 ]; then echo "✖ 실패 $FAILED개 — 기록: $SM_OUT/logs"; exit 1; fi
echo "✔ 모두 통과"
