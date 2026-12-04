#!/usr/bin/env bash
# 스코어메이트 — 리눅스용 악보 인식 엔진(Audiveris) 설치 도우미
#
# 사용법: 터미널에서  bash install_audiveris_linux.sh
#
# 하는 일
#  1) 운영체계가 어떤 우분투 버전을 바탕으로 하는지 확인 (우분투·elementary OS·민트·팝!OS 등)
#  2) 맞는 Audiveris 설치 파일(.deb)을 GitHub에서 받아 설치 (/opt/audiveris)
#  3) (선택) 한글 가사·코드 글자 인식용 Tesseract 한국어 데이터 설치
# 설치가 끝나면 스코어메이트를 껐다 켜면 '인식 엔진 미설치' 표시가 사라져요.
set -e

FALLBACK_VER="5.9.0"   # GitHub에 물어보지 못할 때 쓸 버전
say() { printf '\n\033[1;34m▶ %s\033[0m\n' "$1"; }
fail() { printf '\n\033[1;31m[!] %s\033[0m\n' "$1"; exit 1; }
ask() { local a; read -r -p "$1 [y/N] " a </dev/tty 2>/dev/null || true; [[ "$a" =~ ^([Yy]|[Yy]es|ㅛ|예|네)$ ]]; }

[ "$(uname)" = "Linux" ] || fail "이 스크립트는 리눅스 전용입니다."

if [ -x /opt/audiveris/bin/Audiveris ]; then
  printf '\n\033[1;32m✔ Audiveris가 이미 설치돼 있어요: /opt/audiveris\033[0m\n'
  if ! ask "다시(최신으로) 설치할까요?"; then
    echo "  그대로 둘게요."
    INSTALLED=1
  fi
fi

if [ -z "$INSTALLED" ]; then
  # ── 1. 컴퓨터 확인 ──
  say "컴퓨터 확인"
  ARCH="$(uname -m)"
  [ "$ARCH" = "x86_64" ] || fail "Audiveris .deb 설치 파일은 x86_64(인텔·AMD) 컴퓨터용만 있어요. 이 컴퓨터: $ARCH
    대신 flatpak으로 설치할 수 있어요:  flatpak install flathub org.audiveris.audiveris"
  command -v apt >/dev/null 2>&1 || fail "apt가 없는 배포판이에요 (페도라·아치 등).
    flatpak으로 설치해 주세요:  flatpak install flathub org.audiveris.audiveris"
  . /etc/os-release
  CODENAME="${UBUNTU_CODENAME:-$VERSION_CODENAME}"
  case "$CODENAME" in
    noble) UBU="24.04" ;;
    jammy) UBU="22.04" ;;
    *)
      if [ "$ID" = "ubuntu" ] && [ -n "$VERSION_ID" ]; then UBU="$VERSION_ID"; fi
      ;;
  esac
  case "$UBU" in
    24.04|22.04) ;;
    "") echo "  우분투 바탕 버전을 알 수 없어요 ($PRETTY_NAME). 24.04용으로 시도할게요."; UBU="24.04" ;;
    2[5-9].*) echo "  우분투 $UBU 바탕이에요. 가장 가까운 24.04용으로 설치할게요."; UBU="24.04" ;;
    *) echo "  우분투 $UBU 바탕이에요. 22.04용으로 시도할게요."; UBU="22.04" ;;
  esac
  echo "  ${PRETTY_NAME:-리눅스} → 우분투 $UBU 용 설치 파일을 쓸게요."

  # ── 2. 최신 설치 파일 주소 찾기 ──
  say "최신 Audiveris 찾는 중"
  API="https://api.github.com/repos/Audiveris/audiveris/releases/latest"
  JSON=""
  if command -v curl >/dev/null 2>&1; then JSON="$(curl -fsSL --max-time 20 "$API" 2>/dev/null || true)";
  elif command -v wget >/dev/null 2>&1; then JSON="$(wget -qO- --timeout=20 "$API" 2>/dev/null || true)"; fi
  URL="$(printf '%s' "$JSON" | python3 -c '
import json, sys
want = sys.argv[1]
try:
    d = json.load(sys.stdin)
except Exception:
    sys.exit(0)
for a in d.get("assets", []):
    n = a.get("name", "")
    if n.endswith(".deb") and f"ubuntu{want}" in n and "x86_64" in n:
        print(a.get("browser_download_url", "")); break
' "$UBU" 2>/dev/null || true)"
  if [ -z "$URL" ]; then
    URL="https://github.com/Audiveris/audiveris/releases/download/${FALLBACK_VER}/Audiveris-${FALLBACK_VER}-ubuntu${UBU}-x86_64.deb"
    echo "  GitHub에 최신 버전을 묻지 못해서 ${FALLBACK_VER} 버전을 받을게요."
  fi
  FILE="$(basename "$URL")"
  echo "  $FILE"

  # ── 3. 받기 ──
  say "내려받는 중 (60MB쯤)"
  TMP="$(mktemp -d)"
  trap 'rm -rf "$TMP"' EXIT
  if command -v curl >/dev/null 2>&1; then curl -fL --progress-bar -o "$TMP/$FILE" "$URL" || fail "내려받지 못했어요. 인터넷 연결을 확인해 주세요.
    직접 받기: https://github.com/Audiveris/audiveris/releases/latest";
  elif command -v wget >/dev/null 2>&1; then wget -q --show-progress -O "$TMP/$FILE" "$URL" || fail "내려받지 못했어요. 인터넷 연결을 확인해 주세요.";
  else fail "curl이나 wget이 필요해요:  sudo apt install -y curl"; fi
  [ -s "$TMP/$FILE" ] || fail "받은 파일이 비어 있어요. 잠시 뒤 다시 해 주세요."
  # apt가 임시 폴더 파일을 읽을 수 있게
  chmod 755 "$TMP"; chmod 644 "$TMP/$FILE"

  # ── 4. 설치 ──
  say "설치 (컴퓨터 로그인 비밀번호를 물어요 — 입력해도 화면에 안 보이는 게 정상)"
  sudo apt update -qq || echo "  (패키지 목록을 새로 받지 못했어요 — 그대로 설치를 시도할게요)"
  if ! sudo apt install -y "$TMP/$FILE"; then
    # 프로그램은 깔렸는데 메뉴 등록 같은 마무리만 실패한 경우는 그대로 써도 돼요
    [ -x /opt/audiveris/bin/Audiveris ] || fail "설치하지 못했어요. 위의 빨간 글씨를 찍어서 알려 주세요."
    echo "  (마무리 단계에서 경고가 있었지만 Audiveris 프로그램은 설치됐어요)"
  fi
  [ -x /opt/audiveris/bin/Audiveris ] || fail "설치는 끝났는데 /opt/audiveris/bin/Audiveris 를 찾지 못했어요."
  printf '\n\033[1;32m✔ Audiveris 설치 완료: /opt/audiveris\033[0m\n'
fi

# ── 5. 한글 가사 인식 (선택) ──
if ! ls /usr/share/tesseract-ocr/*/tessdata/kor.traineddata >/dev/null 2>&1; then
  if ask "한글 가사·코드 글자도 읽게 할까요? (Tesseract 한국어 데이터, 20MB쯤)"; then
    sudo apt install -y tesseract-ocr tesseract-ocr-kor || echo "  한국어 데이터는 설치하지 못했어요. 나중에: sudo apt install -y tesseract-ocr tesseract-ocr-kor"
  fi
fi

echo
echo "  이제 스코어메이트를 껐다 켜 주세요."
echo "  · 아이콘으로 켰다면: 브라우저 탭을 닫고 3분 뒤 다시 아이콘을 누르면 돼요."
echo "  · 터미널(bash run.sh)로 켰다면: 그 창에서 Ctrl+C 후 다시 bash run.sh"
