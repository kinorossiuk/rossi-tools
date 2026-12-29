#!/bin/bash
# ROSSI · open a local screen reader for the chosen target.
set -euo pipefail
umask 077
target='@TARGET@'
cd "$(dirname "$0")/.."
[ "$(uname -s)" = Darwin ] || { echo "macOS에서 실행하세요."; exit 1; }
if [ -x /opt/homebrew/bin/brew ]; then export PATH="/opt/homebrew/bin:$PATH"; fi
if ! command -v brew >/dev/null; then echo "https://brew.sh/ko/ 에서 Homebrew를 준비하세요."; exit 1; fi
brew list --formula --versions python@3.13 >/dev/null 2>&1 || brew install python@3.13
python="$(brew --prefix python@3.13)/bin/python3.13"
case "$target" in
  android)
    export PATH="$PATH:$HOME/Rossi-Automation/sdk/platform-tools:$HOME/Library/Android/sdk/platform-tools"
    command -v adb >/dev/null || brew install --cask android-platform-tools ;;
  ios) ;;
  chromium|firefox|webkit)
    root="$HOME/.local/share/rossi-screen/playwright-1.65.0"
    if [ ! -x "$root/bin/python" ]; then "$python" -I -m venv "$root"; fi
    python="$root/bin/python"
    "$python" -I -m pip install --disable-pip-version-check 'playwright==1.65.0'
    "$python" -I -m playwright install "$target" ;;
  *) exit 1 ;;
esac
exec "$python" -IB -u bridge.py "$target"
