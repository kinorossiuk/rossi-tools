#!/bin/sh
set -eu
cd "$(dirname "$0")"
if [ -d automation ]; then cd automation; fi
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null || ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)'; then
  echo '기기 연결과 웹 미리보기에는 Node.js 22 이상이 필요합니다.'
  echo 'https://nodejs.org/ 에서 설치하거나 Rossi-Automation.html을 열어 오프라인으로 작성하세요.'
  exit 1
fi
exec node start.cjs
