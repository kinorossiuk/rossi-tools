# 개발 및 검증

API CBT는 브라우저에서 직접 요청을 보냅니다. 아래 명령은 `feature/api-tool` 작업 트리의 루트에서 실행합니다. 테스트는 임시 로그인과 루프백 서버를 만들고 종료합니다. 사내 서버나 별도 등록 계정이 필요 없습니다.

```sh
python3 -IB dev-tools/api/tests/test_api.py
node --test dev-tools/api/tests/{model,share}.cjs
node --test dev-tools/api/tests/browser.cjs
sh bin/package-web.sh HEAD
/usr/bin/python3 -IB tests/deploy_iwinv.py -b
```

- 실행기에는 Python 3.10 이상이 필요합니다. TLS 테스트는 OpenSSL CLI가 있을 때 실행됩니다.
- JS 테스트는 Node.js 22 이상에서 실행합니다. 브라우저 테스트에만 Playwright와 Chromium, Firefox, WebKit이 필요합니다. 별도 디렉터리에 설치한 경우 `NODE_PATH`로 모듈 위치를 지정합니다. `CHROME_BIN`으로 설치된 Chrome 실행 파일을 지정할 수 있습니다. `ENGINE=chromium`처럼 한 종류만 실행할 수도 있습니다.
- `model.cjs`와 `share.cjs`는 요청 구성, 검증, 공유 형식, 비밀값 제외와 암호화 저장을 검사합니다. `browser.cjs`와 Python 테스트는 개발용 루프백 구현의 회귀 검사입니다. 이 구현과 `build.py`는 CBT에서 제공하지 않습니다.
- 인증된 웹 편집기 전체 검사는 `main`의 `bin/build-cbt-api.py`에 이 브랜치의 검토한 커밋을 고정한 뒤 `tests/README.md`의 Private CBT checks를 따릅니다. 웹 편집기에는 `web/local.js`, Python 코드와 기기 실행 파일을 넣지 않습니다.
- `bin/package-web.sh HEAD`는 커밋한 버전을 검사합니다. 개발 도구는 운영 사이트에 등록하거나 배포하지 않습니다.
