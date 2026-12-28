#!/bin/sh
set -eu
cd "$(dirname "$0")"
if ! command -v python3 >/dev/null 2>&1 || ! python3 -IB -c 'import sys, hashlib; sys.exit(sys.version_info < (3,10) or not hasattr(hashlib, "scrypt"))' 2>/dev/null; then
    printf '%s\n' 'Python 3.10 이상이 필요합니다. python.org에서 macOS용 Python을 설치한 뒤 다시 실행하세요.'
    printf '%s' 'Enter 키를 누르면 닫습니다.'
    read -r _
    exit 1
fi
exec python3 -IB server.py "$@"
