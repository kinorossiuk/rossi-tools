#!/bin/bash
# ROSSI TOOLS · macOS
set -euo pipefail
umask 077
target='@TARGET@'
root="$HOME/Rossi-Automation"
files=$(cd "$(dirname "$0")" && pwd)
fail() { echo "ROSSI: $*" >&2; exit 1; }
formula() { brew list --formula --versions "$1" >/dev/null 2>&1 || brew install "$1"; }

[ "$(uname -s)" = Darwin ] || fail "macOS에서 실행하세요."
case "$target" in chromium|webkit|firefox|android|ios) ;; *) fail "지원하지 않는 대상입니다." ;; esac
if [ -e "$root" ] && { [ -L "$root" ] || [ ! -f "$root/.rossi-setup-v1" ]; }; then
  fail "$root 폴더가 이미 있습니다. 기존 파일을 먼저 확인하세요."
fi
command -v brew >/dev/null || fail "먼저 https://brew.sh/ko/ 에서 Homebrew를 설치하세요."
action=${1:-install}
case "$action" in
  install)
    echo "ROSSI · macOS · $target 설치"
    mkdir -p "$root/results"
    touch "$root/.rossi-setup-v1"
    cd "$root"
    formula node@24 ;;
  run|server) cd "$root/results" ;;
  *) fail "지원하는 인수는 run과 server입니다." ;;
esac
node_dir=$(brew --prefix node@24)
export PATH="$node_dir/bin:$PATH"
export PLAYWRIGHT_BROWSERS_PATH="$root/browsers"
unset APPIUM_HOME
if [ "$action" = run ]; then
  case "$target" in
    android|ios) exec "$root/mobile/bin/python" -I "$files/appium_scenario.py" ;;
    *) export NODE_PATH="$root/web/node_modules"
       exec node - < "$files/playwright_scenario.js" ;;
  esac
fi

if [ "$target" = android ]; then
  if [ "$action" = install ]; then
    formula openjdk@21
    brew list --cask --versions android-cli >/dev/null 2>&1 || brew install --cask android-cli
  fi
  jdk=$(brew --prefix openjdk@21)
  export JAVA_HOME="$jdk/libexec/openjdk.jdk/Contents/Home"
  export ANDROID_HOME="$root/sdk"
  export PATH="$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$PATH"
fi
if [ "$action" = server ]; then
  case "$target" in
    android) adb devices ;;
    ios) xcodebuild -version || fail "Xcode 설치 및 초기 설정을 완료하세요." ;;
    *) fail "모바일 대상으로만 서버를 시작할 수 있습니다." ;;
  esac
  cd "$root/$target"
  exec node_modules/.bin/appium --address 127.0.0.1
fi

if [ "$target" = android ] || [ "$target" = ios ]; then
  formula python@3.13
  python_dir=$(brew --prefix python@3.13)
  "$python_dir/bin/python3.13" -m venv mobile
  mobile/bin/python -m pip install 'Appium-Python-Client==6.8.0'
  mobile/bin/python -I -c 'from appium import webdriver'
  if [ "$target" = android ]; then
    mkdir -p "$ANDROID_HOME"
    android --sdk="$ANDROID_HOME" sdk install platform-tools platforms/android-36 build-tools/36.0.0
    adb version
    driver=appium-uiautomator2-driver@10.12.5
  else
    driver=appium-xcuitest-driver@13.16.0
    echo "서버를 시작하기 전에 Xcode와 기기를 준비하세요."
  fi
  mkdir -p "$target"
  cd "$target"
  npm install --prefix "$PWD" --save-exact --no-audit --no-fund appium@4.1.0 "$driver"
  node_modules/.bin/appium driver list --installed
else
  mkdir -p web
  npm install --prefix "$root/web" --save-exact --ignore-scripts --no-audit --no-fund playwright@1.65.0
  web/node_modules/.bin/playwright install "$target"
fi
echo "설치 완료 · CBT 가이드의 실행 명령을 사용하세요."
