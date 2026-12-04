#!/usr/bin/env bash
# 스코어메이트 — 리눅스 앱 설치 (앱 메뉴 아이콘)
#
# 사용법: 터미널에서 scoremate 폴더로 이동한 뒤  bash install_linux_app.sh
#
# 하는 일
#  1) 프로그램 파일을 ~/.local/share/ScoreMate 로 복사
#     (설치 후에는 다운로드 폴더의 scoremate 폴더를 지워도 됩니다)
#  2) 필요한 구성요소(Python 패키지) 설치
#  3) 앱 메뉴에 '스코어메이트' 아이콘 만들기
#     아이콘을 누르면 서버가 뒤에서 켜지고 브라우저가 열려요.
#     이미 켜져 있으면 브라우저만 열어요. 브라우저 탭을 닫으면 3분 뒤 저절로 꺼져요.
set -e

SRC="$(cd "$(dirname "$0")" && pwd)"
DEST="$HOME/.local/share/ScoreMate"
APPS="$HOME/.local/share/applications"

say() { printf '\n\033[1;34m▶ %s\033[0m\n' "$1"; }
fail() { printf '\n\033[1;31m[!] %s\033[0m\n' "$1"; exit 1; }

[ "$(uname)" = "Linux" ] || fail "이 스크립트는 리눅스 전용입니다. (Mac은 install_mac_app.sh)"
[ -f "$SRC/server/app.py" ] || fail "scoremate 폴더 안에서 실행해 주세요."

# ── 1. Python 확인 ──
say "Python 확인"
PY="$(command -v python3 || true)"
[ -n "$PY" ] || fail "python3 가 없습니다. 터미널에서: sudo apt install -y python3 python3-venv"
"$PY" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)' \
  || fail "Python 3.9 이상이 필요합니다."
"$PY" -c 'import ensurepip' 2>/dev/null \
  || fail "python3-venv 가 없습니다. 터미널에서: sudo apt install -y python3-venv  (또는 python3.12-venv) 를 실행한 뒤 다시 해 주세요."

# ── 2. 프로그램 파일 복사 (.venv 는 빼고 — 새 자리에서 새로 만듦) ──
say "프로그램 파일 복사 → $DEST"
if pgrep -f "$DEST/server/app.py" >/dev/null 2>&1; then
  pkill -f "$DEST/server/app.py" || true
  sleep 1
fi
mkdir -p "$DEST"
if [ "$SRC" != "$DEST" ]; then
  (cd "$SRC" && tar --exclude='./.venv' --exclude='./mobile' --exclude='*/__pycache__' -cf - .) | (cd "$DEST" && tar -xf -)
fi

# ── 3. 구성요소 설치 ──
say "구성요소 설치 (처음엔 몇 분 걸려요)"
if [ ! -x "$DEST/.venv/bin/python" ] || ! "$DEST/.venv/bin/python" -c 'import sys' 2>/dev/null; then
  "$PY" -m venv --clear "$DEST/.venv" || fail "가상환경을 만들지 못했어요. sudo apt install -y python3-venv 후 다시 해 주세요."
fi
"$DEST/.venv/bin/python" -m pip install -q --upgrade pip
"$DEST/.venv/bin/python" -m pip install -q -r "$DEST/requirements.txt"
cp "$DEST/requirements.txt" "$DEST/.venv/.scoremate-req"

# ── 4. 실행 스크립트 ──
say "실행 스크립트 만들기"
cat > "$DEST/scoremate-launch.sh" <<'LAUNCH'
#!/usr/bin/env bash
# 스코어메이트 켜기: 이미 켜져 있으면 브라우저만, 아니면 서버를 뒤에서 켬 (자세한 일은 server/launch.py)
D="$HOME/.local/share/ScoreMate"
exec "$D/.venv/bin/python" "$D/server/launch.py"
LAUNCH
chmod +x "$DEST/scoremate-launch.sh"

# ── 5. 앱 메뉴 아이콘 ──
say "앱 메뉴에 아이콘 만들기"
mkdir -p "$APPS"
ICON="$DEST/web/icons/icon-512.png"
[ -f "$ICON" ] || ICON="$DEST/mac/icon.png"
cat > "$APPS/scoremate.desktop" <<DESK
[Desktop Entry]
Type=Application
Name=스코어메이트
Name[en]=ScoreMate
Comment=악보 인식·연주·편집·자동 채보
Exec="$DEST/scoremate-launch.sh"
Icon=$ICON
Terminal=false
Categories=AudioVideo;Audio;Music;Education;
StartupNotify=false
DESK
chmod +x "$APPS/scoremate.desktop"
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$APPS" >/dev/null 2>&1 || true

# ── 6. 악보 인식 엔진 (선택) ──
if [ ! -x /opt/audiveris/bin/Audiveris ] && [ -t 0 ]; then
  echo
  read -r -p "PC에서 PDF·사진 악보 인식도 쓸까요? 인식 엔진(Audiveris, 60MB쯤)을 함께 설치해요 [y/N] " A || true
  if [[ "$A" =~ ^([Yy]|[Yy]es|ㅛ|예|네)$ ]]; then
    bash "$DEST/install_audiveris_linux.sh" || echo "  인식 엔진은 나중에 설치해도 돼요:  bash ~/.local/share/ScoreMate/install_audiveris_linux.sh"
  else
    echo "  나중에 설치하려면:  bash ~/.local/share/ScoreMate/install_audiveris_linux.sh"
  fi
fi

printf '\n\033[1;32m✔ 설치 완료!\033[0m\n'
echo "  · 앱 메뉴에서 '스코어메이트'를 찾아 누르세요. (오른쪽 클릭 → 독(Dock)에 고정도 돼요)"
echo "  · 브라우저 탭을 닫으면 3분 뒤 서버가 저절로 꺼져요."
echo "  · 다운로드 폴더의 scoremate 폴더는 이제 지워도 돼요."
echo "  · 지우려면: ~/.local/share/ScoreMate 폴더와 ~/.local/share/applications/scoremate.desktop 파일을 지우세요."
