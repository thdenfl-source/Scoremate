#!/bin/bash
# 스코어메이트 안드로이드 앱(APK) 다시 만들기 — 이미 만든 APK가 함께 들어 있으니, 고칠 게 있을 때만 쓰면 돼요.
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

npm install --no-fund --no-audit
node scripts/prepare-www.mjs
npx cap sync android
(cd android && ./gradlew assembleDirectRelease)
VER=$(cat ../VERSION)
cp android/app/build/outputs/apk/direct/release/app-direct-release.apk "../ScoreMate-${VER}.apk"
echo
echo "✔ 완료: ScoreMate-${VER}.apk (스코어메이트 폴더 안) — 휴대폰으로 보내서 설치하세요."
