#!/data/data/com.termux/files/usr/bin/bash
# ROSSI · 이 휴대폰의 기본 화면만 사용합니다.
set -euo pipefail
umask 077
[ "$(uname -o)" = Android ] && command -v pkg >/dev/null || { echo "Termux에서 실행하세요."; exit 1; }
command -v python >/dev/null || pkg install python
command -v adb >/dev/null || pkg install android-tools
port() {
  read -r -p "$1" number
  [[ "$number" =~ ^[1-9][0-9]{0,4}$ ]] && [ "$number" -lt 65536 ] || { echo "포트 번호를 확인하세요."; exit 1; }
}
if ! adb devices | grep -Eq '^127\.0\.0\.1:[0-9]+[[:space:]]+device$'; then
  echo "Wi-Fi 연결 후 휴대폰 설정 → 개발자 옵션 → 무선 디버깅을 여세요."
  echo "처음 연결하면 페어링 코드로 기기 페어링을 누르세요."
  read -r -p "처음 페어링하나요? (y/n) " answer
  case "$answer" in
    y|Y)
      port "페어링 창의 포트 번호만 입력하세요  "
      adb pair "127.0.0.1:$number"
      ;;
    n|N) ;;
    *) exit 1 ;;
  esac
  port "무선 디버깅 기본 화면의 IP 주소 및 포트에서 포트 번호만 입력하세요  "
  serial="127.0.0.1:$number"
  adb connect "$serial"
  [ "$(adb -s "$serial" get-state)" = device ] || { echo "연결용 포트를 확인하세요."; exit 1; }
  trap 'adb disconnect "$serial" >/dev/null 2>&1 || true' EXIT
fi
echo "사용 후 무선 디버깅을 꺼 주세요."
python -IB -u - dex <<'ROSSI_READER_PY'
# ROSSI_READER
ROSSI_READER_PY
