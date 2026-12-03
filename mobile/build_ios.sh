#!/bin/bash
# 스코어메이트 iPhone·iPad 앱 만들기 (Mac에서 실행)
#  1) 앱에 들어갈 화면 파일을 모으고  2) Xcode 프로젝트를 최신으로 맞춘 뒤  3) Xcode를 열어 줘요.
#  그다음은 Xcode에서 ▶(실행) 한 번이면 연결한 iPhone·iPad에 설치돼요. (자세한 순서: 앱_설치_안내.md)
set -e
cd "$(dirname "$0")"

say() { printf '\n\033[1;34m▶ %s\033[0m\n' "$1"; }
fail() { printf '\n\033[1;31m✖ %s\033[0m\n' "$1"; exit 1; }

[ "$(uname)" = "Darwin" ] || fail "iPhone·iPad 앱은 Mac에서만 만들 수 있어요."
xcodebuild -version >/dev/null 2>&1 || fail "Xcode가 필요해요. App Store에서 'Xcode'를 설치한 뒤 한 번 실행해서 추가 구성요소 설치까지 마쳐 주세요."
if ! command -v node >/dev/null 2>&1; then
  if command -v brew >/dev/null 2>&1; then say "Node.js 설치 중 (Homebrew)"; brew install node
  else fail "Node.js가 필요해요. https://nodejs.org 에서 LTS 버전을 설치한 뒤 다시 실행해 주세요."; fi
fi
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
[ "$NODE_MAJOR" -ge 22 ] || fail "Node.js 22 이상이 필요해요 (지금 $(node -v)). https://nodejs.org 에서 새 LTS를 설치해 주세요."

say "앱 부품 설치 중 (처음 한 번은 1~2분)"
npm install --no-fund --no-audit

say "앱 화면 파일 모으는 중"
node scripts/prepare-www.mjs

say "Xcode 프로젝트 맞추는 중"
npx cap sync ios

say "Xcode를 열어요"
open ios/App/App.xcodeproj
cat <<'MSG'

✔ 준비 끝! Xcode에서 이렇게 해 주세요.
  1) 왼쪽 'App' → 가운데 'Signing & Capabilities' → Team에서 내 Apple ID(Personal Team) 고르기
     (목록에 없으면 Xcode → Settings → Accounts → + 로 Apple ID 추가)
  2) iPhone·iPad를 케이블로 연결하고, 위쪽 기기 목록에서 그 기기 고르기
  3) ▶ 버튼 → 설치 끝
  ※ 처음에는 iPhone 설정 → 개인정보 보호 및 보안 → 개발자 모드 켜기,
     설정 → 일반 → VPN 및 기기 관리 → 내 Apple ID 신뢰 를 한 번 해 주세요.
  ※ 무료 Apple ID로 설치한 앱은 7일마다 다시 ▶를 눌러 연장해야 해요. (악보·보관함은 그대로 남아요)
MSG
