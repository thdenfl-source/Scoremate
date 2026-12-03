#!/bin/bash
# 스코어메이트 — Mac 앱 설치 (응용 프로그램 폴더 + Dock 아이콘)
#
# 사용법: 터미널에서  bash install_mac_app.sh
#
# 하는 일
#  1) 프로그램 파일을 ~/Library/Application Support/ScoreMate 로 복사
#     (설치 후에는 다운로드 폴더의 scoremate 폴더를 지워도 됩니다)
#  2) 필요한 구성요소(Python 패키지) 설치
#  3) /Applications/ScoreMate.app (화면 이름: 스코어메이트) 생성
#  4) Dock에 아이콘 추가
set -e

SRC="$(cd "$(dirname "$0")" && pwd)"
# 스코어메이트 화면은 이 컴퓨터에서만 열림 (휴대폰 파일은 앱 안의 [휴대폰에서 받기] QR로)
SM_HOST="127.0.0.1"
DEST="$HOME/Library/Application Support/ScoreMate"
APP_NAME="ScoreMate"

say() { printf '\n\033[1;34m▶ %s\033[0m\n' "$1"; }
fail() { printf '\n\033[1;31m[!] %s\033[0m\n' "$1"; exit 1; }

[ "$(uname)" = "Darwin" ] || fail "이 스크립트는 Mac 전용입니다."
[ -f "$SRC/server/app.py" ] || fail "scoremate 폴더 안에서 실행해 주세요."

# ── 1. Python 확인 ──
say "Python 확인"
PY="$(command -v python3 || true)"
[ -n "$PY" ] || fail "python3 가 없습니다. https://www.python.org/downloads/ 에서 설치한 뒤 다시 실행하세요."
"$PY" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)' \
  || fail "Python 3.9 이상이 필요합니다. https://www.python.org/downloads/ 에서 최신 버전을 설치하세요."
echo "  $("$PY" --version)"

# ── 2. 프로그램 파일 복사 ──
echo "  스코어메이트 버전: $(cat "$SRC/VERSION" 2>/dev/null || echo '?')"

# 실행 중인 예전 서버 끄기 (새 버전으로 바꾸기 위해)
launchctl bootout "gui/$(id -u)/local.scoremate.server" 2>/dev/null || true
pkill -f "ScoreMate/.venv/bin/python" 2>/dev/null || true
pkill -f "ScoreMate/server/app.py" 2>/dev/null || true

say "프로그램 파일 복사 → $DEST"
mkdir -p "$DEST"
if [ "$SRC" != "$DEST" ]; then
  rsync -a --delete --exclude '.venv' --exclude '__pycache__' "$SRC/" "$DEST/"
fi

# ── 3. 구성요소 설치 ──
say "구성요소 설치 (처음에는 1~2분 걸려요)"
if [ ! -x "$DEST/.venv/bin/python" ]; then
  "$PY" -m venv "$DEST/.venv"
fi
"$DEST/.venv/bin/python" -m pip install --quiet --upgrade pip
"$DEST/.venv/bin/python" -m pip install --quiet -r "$DEST/requirements.txt"
echo "  완료"

# ── 4. 앱 만들기 ──
APPS_DIR="/Applications"
[ -w "$APPS_DIR" ] || { APPS_DIR="$HOME/Applications"; mkdir -p "$APPS_DIR"; }
APP="$APPS_DIR/$APP_NAME.app"
say "앱 만들기 → $APP"
if [ -d "$APP" ]; then mv "$APP" "$HOME/.Trash/$APP_NAME-old-$(date +%s).app"; fi
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources/ko.lproj"
cp "$DEST/mac/icon.icns" "$APP/Contents/Resources/icon.icns"

cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>ScoreMate</string>
  <key>CFBundleDisplayName</key><string>ScoreMate</string>
  <key>CFBundleIdentifier</key><string>local.scoremate.app</string>
  <key>CFBundleExecutable</key><string>ScoreMate</string>
  <key>CFBundleIconFile</key><string>icon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>CFBundleDevelopmentRegion</key><string>ko</string>
  <key>LSHasLocalizedDisplayName</key><true/>
  <key>LSMinimumSystemVersion</key><string>10.15</string>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
PLIST
printf 'CFBundleDisplayName = "스코어메이트";\nCFBundleName = "스코어메이트";\n' > "$APP/Contents/Resources/ko.lproj/InfoPlist.strings"

# 서버는 macOS LaunchAgent(시스템이 관리하는 백그라운드 작업)로 등록
# → 앱 아이콘 실행 파일이 끝나도 서버가 함께 종료되지 않음
LABEL="local.scoremate.server"
AGENT_DIR="$HOME/Library/LaunchAgents"
AGENT="$AGENT_DIR/$LABEL.plist"
LOGF="$HOME/Library/Logs/ScoreMate.log"
mkdir -p "$AGENT_DIR" "$HOME/Library/Logs"
xml_esc() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }
cat > "$AGENT" <<AGENTPLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(xml_esc "$DEST/.venv/bin/python")</string>
    <string>$(xml_esc "$DEST/server/app.py")</string>
  </array>
  <key>WorkingDirectory</key><string>$(xml_esc "$DEST")</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>NO_BROWSER</key><string>1</string>
    <key>HOST</key><string>$SM_HOST</string>
    <key>AUTO_EXIT</key><string>1</string>
    <key>PYTHONUNBUFFERED</key><string>1</string>
  </dict>
  <key>StandardOutPath</key><string>$(xml_esc "$LOGF")</string>
  <key>StandardErrorPath</key><string>$(xml_esc "$LOGF")</string>
  <key>RunAtLoad</key><false/>
  <key>KeepAlive</key><false/>
  <key>ProcessType</key><string>Interactive</string>
</dict>
</plist>
AGENTPLIST
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$AGENT" 2>/dev/null || launchctl load "$AGENT" 2>/dev/null || true
echo "  서버 등록 완료 ($LABEL)"

# 실행 파일: 서버가 꺼져 있으면 켜고, 브라우저로 화면을 엶
{
  echo '#!/bin/bash'
  echo "DEST=$(printf '%q' "$DEST")"
  cat <<'LAUNCH'
PORT=8765
URL="http://127.0.0.1:$PORT"
LOG="$HOME/Library/Logs/ScoreMate.log"
LABEL="local.scoremate.server"
AGENT="$HOME/Library/LaunchAgents/$LABEL.plist"
DOMAIN="gui/$(id -u)"
alive() { /usr/bin/curl -s -o /dev/null --max-time 1 "$URL/api/status"; }
if ! alive; then
  if [ ! -x "$DEST/.venv/bin/python" ] || [ ! -f "$AGENT" ]; then
    /usr/bin/osascript -e 'display alert "스코어메이트" message "프로그램 파일을 찾을 수 없습니다. scoremate 폴더에서 install_mac_app.sh 를 다시 실행해 주세요."'
    exit 1
  fi
  echo "=== $(date) 시작 ===" >> "$LOG"
  # 시스템(launchd)에 서버 실행을 맡김
  /bin/launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1 || /bin/launchctl bootstrap "$DOMAIN" "$AGENT" 2>>"$LOG" || /bin/launchctl load "$AGENT" 2>>"$LOG"
  /bin/launchctl kickstart "$DOMAIN/$LABEL" 2>>"$LOG" || /bin/launchctl start "$LABEL" 2>>"$LOG"
  for i in $(seq 1 80); do alive && break; sleep 0.25; done
  if ! alive; then
    /usr/bin/osascript -e 'display alert "스코어메이트" message "프로그램을 시작하지 못했습니다. 기록 파일: ~/Library/Logs/ScoreMate.log"'
    exit 1
  fi
fi
# 이미 열려 있는 스코어메이트 탭이 있으면 그 창을 앞으로 (최소화돼 있으면 펼침) — 새로 열지 않아 작업 화면이 그대로 유지됨
focus_tab() {
  # 브라우저마다 따로 실행 (설치 안 된 브라우저는 조용히 건너뜀)
  local B="$1" SEL MIN
  if [ "$B" = "Safari" ]; then SEL='set current tab of w to t'; MIN='set miniaturized of w to false'
  else SEL='set active tab index of w to i'; MIN='set minimized of w to false'; fi
  /usr/bin/osascript 2>/dev/null <<OSA
if application "$B" is not running then return "no"
tell application "$B"
  repeat with w in windows
    set i to 0
    repeat with t in tabs of w
      set i to i + 1
      try
        set u to URL of t
        if u starts with "http://localhost:8765" or u starts with "http://127.0.0.1:8765" then
          $SEL
          try
            $MIN
          end try
          set index of w to 1
          activate
          return "ok"
        end if
      end try
    end repeat
  end repeat
end tell
return "no"
OSA
}
for B in "Safari" "Google Chrome" "Microsoft Edge" "Whale"; do
  [ "$(focus_tab "$B")" = "ok" ] && exit 0
done
/usr/bin/open "http://localhost:$PORT"
LAUNCH
} > "$APP/Contents/MacOS/$APP_NAME"
chmod +x "$APP/Contents/MacOS/$APP_NAME"
touch "$APP"
xattr -cr "$APP" 2>/dev/null || true

# ── 5. Dock에 추가 ──
say "Dock에 아이콘 추가"
if defaults read com.apple.dock persistent-apps 2>/dev/null | grep -q "$APP_NAME.app"; then
  echo "  이미 Dock에 있습니다."
else
  defaults write com.apple.dock persistent-apps -array-add \
    "<dict><key>tile-data</key><dict><key>file-data</key><dict><key>_CFURLString</key><string>$APP</string><key>_CFURLStringType</key><integer>0</integer></dict></dict></dict>"
  killall Dock || true
  echo "  추가했습니다."
fi

printf '\n\033[1;32m✔ 설치 완료!\033[0m\n'
echo "  • Dock의 스코어메이트 아이콘(파란 음표)을 누르면 실행됩니다."
echo "  • 다운로드 폴더의 scoremate 폴더와 zip 파일은 이제 지워도 됩니다."
echo "  • 브라우저 창을 닫고 20분 동안 쓰지 않으면 프로그램이 자동으로 꺼집니다."
echo ""
