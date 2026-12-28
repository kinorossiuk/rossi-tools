#!/usr/bin/env bash
# ROSSI TOOLS · Samsung DeX / Termux
set -euo pipefail
umask 077
target='@TARGET@'
root="$HOME/Rossi-Automation"
files=$(cd "$(dirname "$0")" && pwd)
fail() { echo "ROSSI: $*" >&2; exit 1; }

[ "$(uname -o)" = Android ] || fail "Android에서 실행하세요."
command -v pkg >/dev/null || fail "Termux에서 실행하세요."
case "$target" in chromium|android|ios) ;; *) fail "지원하지 않는 대상입니다." ;; esac
if [ -e "$root" ] && { [ -L "$root" ] || [ ! -f "$root/.rossi-setup-v1" ]; }; then
  fail "$root 폴더가 이미 있습니다. 기존 파일을 먼저 확인하세요."
fi
if [ "${1:-}" = run ]; then
  cd "$root/results"
  if [ "$target" = chromium ]; then
    # Playwright has no Android browser cache. Use the Termux browser directly.
    export PLAYWRIGHT_BROWSERS_PATH=0 HEADLESS=1 NODE_PATH="$root/web/node_modules"
    CHROME_BIN=$(command -v chromium-browser || command -v chromium) || fail "Chromium이 필요합니다."
    export CHROME_BIN
    exec node - < "$files/playwright_scenario.js"
  fi
  exec "$root/mobile/bin/python" -I "$files/appium_scenario.py"
fi
[ "$#" = 0 ] || fail "설치하려면 인수 없이 실행하세요. 실행 인수는 run입니다."

echo "ROSSI · 삼성 DeX · $target 설치"
mkdir -p "$root/results"
touch "$root/.rossi-setup-v1"
cd "$root"
pkg update
if [ "$target" = chromium ]; then
  if ! command -v chromium-browser >/dev/null && ! command -v chromium >/dev/null; then
    pkg install -y x11-repo
    pkg update
    pkg install -y chromium
  fi
  if command -v node >/dev/null; then
    pkg install -y npm
  else
    pkg install -y nodejs-lts npm
  fi
  node -e 'if (+process.versions.node.split(".")[0] < 22) process.exit(1)' || fail "Node.js 22 이상이 필요합니다."
  mkdir -p web
  npm install --prefix "$root/web" --save-exact --ignore-scripts --no-audit --no-fund playwright@1.65.0
  PLAYWRIGHT_BROWSERS_PATH=0 node -e 'require("./web/node_modules/playwright")'
else
  pkg install -y python python-pip openssh
  python -m venv --without-pip mobile
  python -m pip --python "$root/mobile/bin/python" install 'Appium-Python-Client==6.8.0'
  mobile/bin/python -I -c 'from appium import webdriver'
  echo "별도 컴퓨터의 Appium 서버에 연결하세요."
fi
echo "설치 완료 · CBT 가이드의 실행 명령을 사용하세요."
