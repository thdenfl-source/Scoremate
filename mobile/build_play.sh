#!/bin/bash
# 구글 플레이에 올릴 파일(AAB) 만들기 — 유튜브 받아 적기·화면 녹화 권한을 뺀 플레이판
#  필요: android/play-signing.properties 와 android/play-upload.jks (업로드 열쇠 묶음에서 복사)
#  필요: Android Studio (설치 후 한 번 실행해서 SDK 받기), Node.js 22 이상
set -e
cd "$(dirname "$0")"
fail() { printf '\n\033[1;31m✖ %s\033[0m\n' "$1"; exit 1; }

# Android Studio에 들어 있는 Java와 SDK 사용
if [ -z "$JAVA_HOME" ] && [ -d "/Applications/Android Studio.app/Contents/jbr/Contents/Home" ]; then
  export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
fi
[ -n "$ANDROID_HOME" ] || export ANDROID_HOME="$HOME/Library/Android/sdk"
[ -d "$ANDROID_HOME" ] || fail "Android SDK가 없어요. Android Studio를 설치하고 한 번 실행해서 SDK를 받아 주세요."
command -v node >/dev/null 2>&1 || fail "Node.js가 필요해요. https://nodejs.org 에서 LTS 버전을 설치해 주세요."
echo "sdk.dir=$ANDROID_HOME" > android/local.properties

[ -f android/play-signing.properties ] || fail "업로드 열쇠가 없어요. 열쇠 묶음의 play-signing.properties와 play-upload.jks를 mobile/android 폴더에 넣어 주세요."
npm install --no-fund --no-audit
node scripts/prepare-www.mjs
npx cap sync android
(cd android && ./gradlew bundlePlayRelease)
VER=$(cat ../VERSION)
cp android/app/build/outputs/bundle/playRelease/app-play-release.aab "../ScoreMate-Play-${VER}.aab"
echo
echo "✔ 완료: ScoreMate-Play-${VER}.aab (스코어메이트 폴더 안) — Play Console의 새 버전 만들기에 올리세요."
