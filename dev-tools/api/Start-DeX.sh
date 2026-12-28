#!/data/data/com.termux/files/usr/bin/sh
set -eu
cd "$(dirname "$0")"
if ! command -v python >/dev/null 2>&1 || ! python -IB -c 'import sys, hashlib; sys.exit(sys.version_info < (3,10) or not hasattr(hashlib, "scrypt"))' 2>/dev/null; then
    printf '%s\n' 'Termux에서 pkg install python 명령을 실행한 뒤 다시 시작하세요.'
    exit 1
fi
exec python -IB server.py "$@"
