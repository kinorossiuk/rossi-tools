# 개발 및 검증

명령은 `feature/api-tool` 작업 트리의 루트에서 실행합니다. 실행기 소스와 테스트는 모두 `dev-tools/api/`에 둡니다. 테스트는 임시 로그인과 루프백 서버를 만들고 종료합니다. 사내 서버나 별도 등록 계정이 필요 없습니다.

```sh
python3 -IB dev-tools/api/tests/test_api.py
node --test dev-tools/api/tests/model.cjs
node --test dev-tools/api/tests/browser.cjs
python3 -IB dev-tools/api/build.py
sh bin/package-web.sh HEAD
/usr/bin/python3 -IB tests/deploy_iwinv.py -b
```

- 실행기에는 Python 3.10 이상이 필요합니다. TLS 테스트는 OpenSSL CLI가 있을 때 실행됩니다.
- JS 테스트는 Node.js 22 이상에서 실행합니다. 브라우저 테스트에만 Playwright와 Chromium, Firefox, WebKit이 필요합니다. 별도 디렉터리에 설치한 경우 `NODE_PATH`로 모듈 위치를 지정합니다. `CHROME_BIN`으로 설치된 Chrome 실행 파일을 지정할 수 있습니다. `ENGINE=chromium`처럼 한 종류만 실행할 수도 있습니다.
- `build.py`는 지정한 실행 파일 및 가이드만 `tmp/Rossi-API.zip`에 넣습니다. 이 ZIP은 개인 개발 기기용입니다. 운영 패키지 검사 두 개는 별도로 실행합니다.
- `bin/package-web.sh HEAD`는 커밋한 버전을 검사합니다. 개발 도구는 운영 사이트에 등록하거나 배포하지 않습니다.
