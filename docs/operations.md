# 설치·운영 가이드

[ROSSI TOOLS 사용법](../README.md)

[최초 설치](#최초-설치) · [SMS 설정](#sms-설정) · [예약 작업](#예약-작업) · [운영 배포](#github-actions로-iwinv-운영-배포) · [호스팅 이전](#호스팅-이전)

현재 [rossiuk.xyz](https://rossiuk.xyz/)의 업데이트는 **GitHub Actions**에서 진행합니다.
아래 [최초 설치](#최초-설치)와 [호스팅 이전](#호스팅-이전)은 새 계정을 준비할 때만 사용합니다. 운영 서버에 로컬 파일을 직접 덮어쓰지 마세요.

## 최초 설치

### 실행 환경과 공개 파일

- Apache 2.4, PHP 8.1 이상, HTTPS, `.htaccess` 적용 권한과 `mod_rewrite`·`mod_headers`가 필요합니다. SMS를 쓰려면 MySQL과 PHP 확장 PDO MySQL·cURL·OpenSSL을 준비합니다.
- [루트 .htaccess](../.htaccess)는 `rossiuk.xyz`만 허용하고 HTTP를 HTTPS로 보냅니다. 호스팅 기본 주소에서는 403이 정상입니다. 다른 도메인에 설치할 때는 호스트 조건과 리디렉션 주소, 도구의 주소 표기, 배포 대상과 검증 경로를 함께 검토하세요.
- 명령은 웹 루트 밖에 둔 저장소의 최상위 디렉터리에서 실행합니다. 경로 검사에는 PHP CLI가, 공개 파일 패키지에는 Git과 커밋된 소스, Python 3.9 이상이 필요합니다. 패키지 검사는 Python 표준 라이브러리만 사용합니다.

```bash
sh tests/check-hosting-paths.sh
sh bin/package-web.sh HEAD
```

[패키지 스크립트](../bin/package-web.sh)가 출력한 ZIP에서 `public_html/`과 숨김 파일 `.htaccess`를 확인합니다.
ZIP에는 해당 커밋의 웹 실행 파일만 들어갑니다. 작업 중인 변경, Git 이력, 문서, 테스트, `bin/`, DB 스키마와 운영 설정은 포함되지 않습니다.
새 계정에는 다른 사이트와 분리한 웹 루트를 사용합니다. ZIP의 `public_html/` 안에 있는 파일과 폴더를 `.htaccess`까지 포함해 웹 루트에 설치하고 보호 폴더까지 준비한 뒤 서비스를 공개하세요.

### 운영에서 제외하는 도구

자동화 작성 도구와 API 도구는 각각 `dev-tools/automation/`과 `dev-tools/api/`에서 개발합니다. 두 디렉터리는 공개 ZIP에 들어가지 않습니다. `rossiuk.xyz`에서는 분할 탭을 `sandbox`나 `cbt`로 바꿔도 두 도구를 사용할 수 없습니다.

패키지 검사에서 두 도구의 파일명, 도구 목록의 등록 키, 직접 링크와 분할 바로가기를 확인합니다. 공개 파일에서 해당 항목을 발견하면 ZIP 생성을 중단합니다. 운영 배포 시 `verify`에서 먼저 검사하고 `publish`에서도 서버에 연결하기 전에 다시 확인합니다. 오류가 나면 해당 파일과 등록 코드를 개발 전용 경로로 옮긴 뒤 다시 검사하세요.

### 보호 폴더

기본 위치는 `public_html/`과 같은 높이의 `~/.rossi-tools/`입니다. PHP 실행 계정이 읽고 쓸 수 있어야 하며 디렉터리는 `0700`, 비공개 파일은 `0600`으로 관리합니다.
비밀번호 해시, 발송 설정, 토큰 해시, 단축 주소, 로그와 백업은 Git이나 공개 ZIP에 넣지 않습니다.

**계정 홈에 쓸 수 없는 공유 호스팅**에서만 [저장 경로 판별 코드](../app/private-dir.php)의 예외 경로를 사용합니다.
앱이 `public_html/` 바로 아래에 있어야 하며, 홈의 보호 폴더가 이미 있으면 그쪽이 우선합니다.

1. 루트의 `.htaccess`를 적용하고 `public_html/.rossi-tools/`를 `0700`으로 만듭니다. [차단 규칙](../bin/protected-storage.htaccess)을 그 안에 `.htaccess`로 그대로 복사해 `0600`으로 설정합니다.
2. 폴더와 차단 파일은 앱 PHP 파일과 소유자가 같아야 합니다. 심볼릭 링크는 허용되지 않습니다. 앱은 루트 재작성 규칙이 설정한 `ROSSI_PRIVATE_GUARD`와 파일 내용, 권한, 쓰기 가능 여부를 확인합니다.
3. 비밀값을 넣기 전에 무해한 시험 파일로 PHP의 읽기·쓰기와 모든 연결 도메인의 HTTP·HTTPS 접근 차단을 확인합니다. 내용이 노출되면 설치를 중단합니다. 확인 후 시험 파일을 치우고 서버 설정이나 권한이 바뀌면 차단을 다시 검사합니다.

현재 [iwinv 배포 스크립트](../bin/deploy_iwinv.py)는 `/public_html/.rossi-tools/`의 차단 규칙과 권한을 확인하고 이 안에 복구용 백업을 만듭니다.

### 최초 비밀번호 설정

비밀번호·토큰 생성과 잠금 해제 명령은 `$HOME/.rossi-tools/`를 사용합니다. 먼저 **명령을 실행할 계정의 경로**가 웹 앱의 보호 폴더와 일치하는지 확인하세요.
최초 설치 시 `stty`를 쓸 수 있는 비공개 터미널에서 다음 명령을 실행하고 12자 이상의 비밀번호를 두 번 입력합니다.

```bash
php bin/set-password.php
```

**다시 실행하면 기존 `security.php`의 비밀번호 해시를 모두 교체합니다.** 기존 비밀번호도 계속 허용하려면 [추가 비밀번호 설정](#추가-비밀번호-설정)을 따르세요.

서버에 터미널이 없거나 보호 경로가 다르면 위 명령 대신 로컬에서 별도 홈을 만들어 사용합니다.

```bash
umask 077
private_home=$(mktemp -d)
HOME="$private_home" php bin/set-password.php
```

새 계정에 `$private_home/.rossi-tools/security.php`를 설치할 때는 앞서 확인한 보호 폴더에만 두세요.
예약 작업도 쓴다면 같은 셸에서 [토큰 생성 명령](#예약-작업) 앞에도 `HOME="$private_home"`을 붙입니다. 로그인과 예약 작업을 확인한 뒤 임시 설정 사본을 안전하게 정리합니다.

### 추가 비밀번호 설정

기존 `security.php`가 있는 홈에서 `php bin/add-password.php`를 실행합니다. 추가한 비밀번호도 같은 대시보드와 서버 데이터에 접근합니다.
작업 탭이나 비밀번호별로 별도 사용자 계정이 생기지는 않습니다.

## 보안 정책

- [로그인 처리](../app/auth.php)는 12시간 동안 활동이 없으면 세션을 만료합니다. 로그인 후 내부 도구를 같은 출처의 분할 칸에서 열 때만 프레임 표시를 허용합니다. 로그인 화면과 일반 도구 페이지에는 `X-Frame-Options: DENY`를 적용합니다.
- 앱은 CSRF 토큰, 보안 쿠키와 콘텐츠 보안 정책(CSP)을 사용합니다. 루트 `.htaccess`는 디렉터리 목록을 끄고 요청 메서드를 GET·HEAD·POST로, 요청 본문을 32 KiB까지로 제한합니다.
- 같은 IP에서 15분 내 로그인 실패 5회면 30분 차단됩니다. 7일 내 차단 3회 또는 10분 내 보호 대상 경로 탐색 2회면 영구 차단됩니다.
- 관리자가 특정 IP만 해제하려면 `php bin/unblock-ip.php 203.0.113.12`의 예시 주소를 대상 IP로 바꿉니다. `php bin/clear-lockouts.php`는 모든 IP의 로그인 실패와 차단 기록을 지우므로 대상 홈과 범위를 먼저 확인하세요.
- 공개 단축 주소 `/s/{code}`는 로그인 없이 GET·HEAD로 접근하면 원본으로 302 이동합니다. 매핑은 `short-links.json`에 저장되며 생성·목록·삭제에는 로그인이 필요합니다. `/cron.php`는 [별도 요청 토큰](#예약-작업)으로 인증합니다.

## SMS 설정

1. MySQL 데이터베이스와 사용자를 준비합니다. 웹 DB 관리 화면을 쓴다면 [테이블 정의](../database/sms_schema.sql)를 해당 DB에 가져옵니다. 기존 데이터를 이전할 때는 [이전 절차](#호스팅-이전)를 따르세요.
2. SOLAPI에서 등록·활성화한 발신번호와 동의를 받은 수신번호를 준비합니다.
3. `/tools/sms/`의 **SOLAPI 및 환경 설정**에서 DB 연결 정보, API Key와 Secret, 발신번호, 허용 수신번호를 저장합니다. 여러 수신번호는 쉼표로 구분합니다.
4. CLI로 테이블을 만드는 경우 1단계의 SQL 가져오기를 생략하고, 저장한 `sms.php`를 읽을 수 있는 환경에서 테이블 생성 권한을 확인한 뒤 `php bin/setup-sms-db.php`를 실행합니다.

발송 설정은 보호 폴더의 `sms.php`에 `0600`으로 저장됩니다. 저장한 API Secret과 DB 비밀번호는 화면에서 다시 보여 주지 않습니다. 기존 기록을 읽으려면 이 파일의 암호화 키가 필요합니다.

**하루 예약 한도**는 한국 시간으로 요청을 등록한 날을 기준으로 즉시 발송과 예약을 합산합니다. 기본 20건이며 1~1,000건으로 조절할 수 있습니다. `FAILED`와 `CANCELLED`는 집계에서 제외됩니다.
발송은 SOLAPI가 처리합니다. 화면과 예약 작업은 접수한 요청의 상태를 조회합니다. **확인 필요**가 표시되면 SOLAPI에서 결과를 대조한 뒤 재발송 여부를 결정하세요.

## 예약 작업

처음 설정하거나 토큰을 교체할 때만 비공개 터미널에서 `php bin/set-cron-token.php`를 실행합니다.
보호 폴더의 `cron-token.php`에는 해시가 저장되고, 원문은 생성할 때 한 번만 표시됩니다. 토큰을 URL, Git 또는 작업 로그에 남기지 마세요.

cron-job.org 등 외부 스케줄러에서 다음 요청을 등록합니다. 토큰을 교체했다면 요청 헤더도 갱신하세요.

1. `https://rossiuk.xyz/cron.php`로 매분 `POST` 요청을 보내도록 설정합니다.
2. `X-Rossi-Cron-Token` 요청 헤더에 생성한 토큰 원문을 넣습니다.
3. 본문은 비워 두고 응답 저장을 끕니다.

[스케줄러](../app/cron-scheduler.php)는 전역 잠금으로 중복 실행을 막고 작업마다 마지막 성공 시각과 재시도 간격을 확인합니다.

- 5분마다 `cron-status.json`을 갱신합니다. SMS가 설정되어 있으면 5분 간격으로 상태를 동기화하고 `sms-sync-status.json`에 확인 결과를 기록합니다.
- 매일 한국 시간 03시 20분 이후 첫 실행에서 `cron-scheduler.log`가 1 MiB를 초과하면 최근 256 KiB만 남깁니다.
- HTTP 204는 실행할 작업이 없거나 다른 요청이 실행 중이어도 반환됩니다. 실제 동작은 `cron-state.json`과 각 상태 파일의 갱신 시각, 로그로 확인합니다. SMS 동기화 오류가 로그에만 남을 수도 있습니다.

`php bin/run-cron.php --force`는 **등록된 작업을 실제로 실행**합니다. 대상 보호 폴더와 SMS 연결 여부를 확인한 뒤 사용하세요.

## GitHub Actions로 iwinv 운영 배포

[배포 워크플로](../.github/workflows/deploy.yml)는 새 `vX.Y.Z` 태그를 푸시하면 시작합니다.
`main` 푸시만으로는 배포되지 않습니다. [iwinv 연결 확인](../.github/workflows/main.yml)은 읽기 전용입니다.

### 검사와 태그

1. `git fetch --tags origin main`으로 최신 이력과 태그를 확인합니다. 변경 파일을 검토하고 [기능 테스트](../tests/README.md)와 아래 검사를 실행합니다.
2. 최신 `origin/main` 위에 관련 파일만 커밋해 `main`으로 푸시합니다. 새 버전에는 아직 쓰지 않은 `vX.Y.Z` 형식의 **주석 태그**를 사용합니다.
3. **GitHub에만 반영**할 때는 태그 주석에 `Deploy-from`을 넣지 않습니다. 이 경우 `verify`만 실행되고 `publish`는 건너뜁니다.
4. **운영 반영을 요청받은 경우** [실행 기록](https://github.com/kinorossiuk/rossi-tools/actions/workflows/deploy.yml)에서 마지막으로 `publish`가 성공한 태그와 실제 운영본을 대조합니다. 최신 GitHub 태그와 다를 수 있습니다. 태그 주석의 마지막 문단에 직전 운영 버전을 `Deploy-from: vX.Y.Z` 한 줄로 지정합니다.

```bash
set -eu
for file in *.php app/*.php tools/*.php; do php -l "$file"; done
for file in static/*.js; do node --check "$file"; done
sh tests/check-hosting-paths.sh
/usr/bin/python3 -IB tests/deploy_iwinv.py -b
```

아래 예시는 **운영 배포용**입니다. `release`와 `previous`에 각각 새 태그와 직전 운영 태그를 지정한 뒤 실행합니다.

```bash
set -eu
test -n "$release"
test -n "$previous"
git tag -a "$release" -m "ROSSI TOOLS $release" -m "Deploy-from: $previous"
git push origin "refs/tags/$release"
git ls-remote origin refs/heads/main "refs/tags/$release" "refs/tags/$release^{}"
```

원격 `main`과 `^{}`로 끝나는 태그의 **커밋**이 일치해야 합니다. 주석 태그 자체의 객체 ID는 커밋과 다릅니다.

### 배포 확인과 복구

- `publish`는 직전 운영 태그와 새 태그의 패키지를 준비합니다. `production` 환경의 `IWINV_SFTP_PASSWORD`는 배포 단계에만 전달하며, 서버 지문을 확인한 다음 한 번 인증합니다.
- 파일을 쓰기 전에 관리 대상 파일과 보호 폴더를 대조합니다. 예상하지 못한 변경, 두 버전이 섞인 상태, 기존 공개 파일 삭제가 감지되면 중단합니다. 이미 새 버전과 일치하면 다시 쓰지 않고 검증합니다.
- 교체할 기존 파일과 `manifest.json`을 보호 폴더의 `backup-실행번호-시도번호`에 백업합니다. 새 파일을 임시 위치에서 대조한 뒤 파일별로 교체하고 SFTP와 HTTPS로 검증합니다.
- 같은 태그의 `verify`와 **`publish`가 모두 성공**했는지 확인합니다. [운영 홈](https://rossiuk.xyz/), `/tools/split/`, `/tools/json/?panel=1`의 비로그인 응답과 변경된 정적 파일을 확인하고, 변경한 기능의 실제 경로도 별도로 점검합니다.
- 교체나 검증에 실패하면 같은 연결에서 기존 파일을 복원하고 추가한 파일을 회수합니다. 연결이 끊기거나 다른 변경이 발견되면 재시도 전에 실행 로그와 백업의 `manifest.json`으로 복구 상태를 확인합니다.

## 호스팅 이전

1. 기존 보호 폴더와 MySQL 덤프를 비공개로 백업합니다. `short-links.json`이 없으면 기존 단축 주소를 복원할 수 없습니다. SMS 이력은 DB와 기존 `sms.php`의 암호화 키가 모두 필요합니다.
2. [최초 설치](#최초-설치)에 따라 새 계정의 공개 파일과 보호 경로를 준비합니다. 기존 설정을 복원하고 DB 접속 정보를 갱신합니다. 기존 세션과 잠금 파일은 옮기지 않습니다. SOLAPI에서 이미 접수된 예약을 확인하고 중복 등록하지 않습니다.
3. 새 계정에 도메인을 연결하고 기존 DNS 레코드를 옮깁니다. 루트 도메인의 A 레코드와 새 네임서버의 응답을 확인하고 필요한 경우 등록업체에서 네임서버를 변경합니다. HTTPS 인증서를 준비합니다.
4. 로그인, 분할과 도구 페이지, 기존 단축 주소 이동, 예약 작업의 상태 갱신을 확인합니다. 호스트가 바뀌었다면 자동 배포를 재개하기 전에 서버 지문, 대상 경로, 운영본과 기준 태그를 다시 대조합니다.
