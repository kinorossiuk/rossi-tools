# ROSSI TOOLS 작업 지침

## 저장소 기준

- 현재 GitHub 저장소는 `https://github.com/kinorossiuk/rossi-tools`이다.
- 작업 시작 시 현재 디렉터리에 Git 메타데이터가 없으면 위 원격 저장소의 `main`을 기준으로 복구·동기화한다.
- GitHub 푸시는 SSH 원격 `git@github.com:kinorossiuk/wp_sms_api_reminder.git`와 `/home/puyen/.ssh/wp_sms_api_reminder` 키를 `IdentitiesOnly=yes`로 사용한다. 키 내용·비밀값은 출력하거나 커밋하지 않는다.
- GitHub 키 지문은 `SHA256:yDdYXy8gPdmkryrh8YBCW2huaZwYXbigdlE0cwEI3h4`이다. 기존 SSH 원격은 현재 저장소로 연결된다.

## 현재 운영 서버에서 제외하는 도구

- 자동화 작성 도구는 `feature/automation-tool`의 `dev-tools/automation/`, API 도구는 `feature/api-tool`의 `dev-tools/api/`에서 별도로 개발한다. 각 기능 브랜치로만 푸시하며 두 도구를 `main`이나 iwinv 운영 릴리스에 포함하지 않는다.
- 두 도구의 화면, 요청 처리 코드와 정적 파일은 모두 공개 패키지 밖에 둔다. 운영 도구 목록, 바로가기, 분할 화면에 등록하지 않는다. 분할 탭 이름, URL 매개변수나 로컬 설정으로 활성화하지 않는다.
- `sh bin/package-web.sh HEAD`와 `/usr/bin/python3 -IB tests/deploy_iwinv.py -b`로 운영 패키지를 검사한다. 두 도구가 감지되면 해당 코드를 개발 전용 경로로 옮긴다.

## 완료 및 배포

- 코드 변경 작업을 마칠 때 최종 응답에 `배포 상태`를 반드시 적는다.
- 사용자가 배포, 릴리스, 커밋·푸시·태그 또는 마무리를 요청한 경우 구현과 검증에서 멈추지 말고 아래 절차를 끝까지 수행한다.
  1. 작업과 관련된 파일만 검토하고 검사한다.
  2. `main`의 최신 원격 이력 위에 커밋한다.
  3. 커밋을 `origin/main`에 푸시한다.
  4. 기존 태그를 확인하고 변경 성격에 맞는 `vX.Y.Z` 주석 태그를 만들어 푸시한다. 운영 배포가 요청된 경우에만 주석 마지막 문단에 `Deploy-from: vX.Y.Z`를 한 줄로 넣는다. 여기에 적는 버전은 실제 직전 운영 태그이며 GitHub의 최신 태그와 다를 수 있다.
  5. 원격 `main`과 주석 태그가 가리키는 커밋을 다시 확인한다.
- 운영 배포는 GitHub Actions의 **iwinv 운영 배포**(`.github/workflows/deploy.yml`)로 진행한다. **iwinv 연결 확인**은 읽기 전용이다. 운영 파일을 로컬에서 직접 업로드하지 않는다.
- 운영 배포 워크플로에서 `production` 환경의 `IWINV_SFTP_PASSWORD`는 배포 단계에만 전달한다. 서버 지문 확인과 1회 인증, 직전 운영본 대조, 원본 백업, 공개 파일 교체, SFTP 및 HTTPS 검증을 유지한다.
- 배포 완료 전 해당 태그 실행의 `publish` 작업 성공과 `https://rossiuk.xyz/` 및 변경된 경로의 실제 응답을 확인한다. 건너뛴 작업은 배포 성공으로 보지 않는다. 최종 응답에 태그, 실행 링크와 확인 범위를 적는다.
- `.ssh`, API 키, 비밀번호, `.rossi-tools` 및 기타 운영 설정 파일은 절대 커밋하거나 로그에 출력하지 않는다.
- 네트워크, 권한 또는 Git 이력 문제로 배포하지 못하면 완료했다고 표현하지 말고 정확한 차단 원인과 보존된 변경 상태를 보고한다.
