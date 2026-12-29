# ROSSI TOOLS 자동화 작성 도구

## 비공개 CBT에서 화면을 보며 단계 만들기

[자동화 CBT](https://rossiuk.xyz/cbt/automation/)에 로그인하고 상단의 **기기 화면에서 선택** 또는 **웹페이지에서 선택**을 누릅니다. 실행 OS가 다르면 먼저 변경하세요. 편집기는 Chrome, Edge 또는 Firefox에서 열고 로컬 네트워크 접근을 허용하세요. 웹 미리보기에는 별도 Chromium, Firefox 또는 WebKit 창을 사용합니다.

| 편집 환경 | 가져올 화면 | 처음 할 일 |
|---|---|---|
| 삼성 DeX | 같은 휴대폰의 기본 화면 | Termux에 저장소 접근을 허용한 뒤 DeX 연결 도구를 실행합니다. Wi-Fi에서 [무선 디버깅](https://developer.android.com/tools/adb#connect-to-a-device-over-wi-fi)을 켜고 스마트폰 안에서만 페어링합니다. |
| Windows · macOS | 웹페이지 | PC 연결 도구의 ZIP을 풀고 선택한 브라우저 이름의 실행 파일을 사용합니다. 새 창에서 이동하거나 스크롤하면 편집기에서 현재 화면을 다시 가져옵니다. |
| Windows · macOS | Android 앱 · Chrome | Android 연결 파일을 실행하고 USB 디버깅을 승인한 기기나 에뮬레이터를 고릅니다. |
| Windows · macOS | iOS 앱 | iOS 연결 파일을 실행합니다. Appium Inspector에서 연 XCUITest 네이티브 앱 세션 ID를 입력합니다. [Windows 직접 연결 조건](https://appium.github.io/appium-xcuitest-driver/v12/guides/non-macos-hosts/)을 확인하세요. |

1. 도구 창의 8자리 연결 코드를 편집기에 입력합니다. Android 무선 페어링의 6자리 코드는 Termux에서만 사용합니다. DeX에서는 Python과 android-tools를 사용하며 Node.js가 필요하지 않습니다.
2. 민감한 정보와 알림을 닫고 **현재 화면 가져오기**를 누릅니다. DeX에서 휴대폰 앱에 초점을 옮겨야 하면 **3초 후 가져오기**를 켭니다. 스크린샷과 항목 정보는 이 기기에서만 처리합니다.
3. 파란 테두리 안의 입력칸이나 버튼을 누릅니다. 제안된 동작과 선택자를 확인하고 **단계 추가**를 누릅니다. 화면을 바꾸려면 실제 페이지나 기기에서 직접 조작하고 다시 가져오세요. 파일만 사용하려면 **PNG와 XML로 선택**을 누릅니다.
4. **연결 종료**로 도구를 닫고 필요할 때 무선 디버깅을 끕니다. 앱 식별자와 시작 Activity를 확인하고 JSON을 저장하세요. 실제 시나리오를 실행할 때는 별도 실행 환경을 준비합니다.

연결 도구는 `127.0.0.1:8914`에서 동작합니다. 5분 안에 한 번만 쓸 수 있는 연결 코드를 사용하고 30분간 요청이 없으면 종료합니다. 편집기와 같은 탭에서 단계를 이어서 만들 수 있습니다. iOS는 로컬 4723 포트에서 지정한 세션의 화면과 소스만 조회합니다. PC의 웹 창은 임시 프로필이며 열어 둔 다른 브라우저의 쿠키나 로그인 내용을 가져오지 않습니다.

## 독립 실행

[독립 실행 안내](LOCAL.md)에 따라 **Rossi-Automation.html**을 브라우저로 열거나 ZIP의 **Start.command**를 실행합니다. HTML에서는 네트워크 없이 편집과 코드 생성, Android·iOS 화면 파일 가져오기가 가능합니다. ZIP에서는 공개 웹과 Android 화면, Mac의 XCUITest 세션을 사용할 수 있습니다. Git 저장소와 원격 검증 서버는 사용하지 않습니다.

삼성 DeX에서 **PC 웹 → 예시로 시작 → 예시 실행**으로 내장 주문 조회를 연습할 수 있습니다. 브라우저 안에서 입력·클릭·문구 검증을 확인하며, 실제 Playwright나 Appium 스크립트는 별도 실행 환경에서 실행합니다. 파일 선택기나 다운로드를 사용할 수 없을 때는 **JSON 텍스트**에 붙여넣거나 복사하세요.

소스에서 실행하려면 저장소 루트에서 다음 명령을 사용하세요. 로컬 실행판은 `http://127.0.0.1:8913/automation/`에만 열리고 비밀번호는 이 컴퓨터 전용입니다.

```sh
npm ci --prefix dev-tools/automation --ignore-scripts
npm start --prefix dev-tools/automation
```

## 기존 브랜치 검증 서버

[자동화 검증](http://127.0.0.1:8911/automation/)에서 로그인합니다. 서버를 처음 준비할 때 저장소 루트에서 `npm ci --prefix dev-tools/automation --ignore-scripts`를 실행합니다. 서버 시작 명령은 `node dev-tools/preview/server.cjs automation`입니다. [index.html](index.html)에서도 로그인 화면으로 이동할 수 있습니다.

처음에는 서버를 실행한 계정으로 `node dev-tools/preview/setup.cjs automation`을 실행하고 12자 이상의 검증 비밀번호를 두 번 입력합니다. 운영과 API 검증에는 각각 다른 비밀번호를 사용하세요. [브라우저에서 설정하거나 다른 기기에서 접속하기](../preview/README.md)

## 처음 써 보기

1. **PC 웹**의 **시작 URL**에 검증할 공개 웹페이지를 입력하고 **화면 미리보기**를 누릅니다. 화면의 파란 테두리나 대상 목록에서 버튼, 입력칸, 문구를 고릅니다. 작은 대상은 **원본 크기**로 확대합니다.
2. 추천된 동작과 선택자를 확인하고 필요한 값을 적습니다. **단계 추가**로 여러 단계를 만들거나 **편집기로 가져오기**로 수동 수정합니다. 미리보기는 캡처이므로 선택한 버튼을 실제로 누르거나 다음 화면으로 이동하지 않습니다.
3. **코드 미리보기**에서 대상과 실행 내용을 확인합니다. **JSON 저장**으로 편집본을 남기고 **.js 다운로드**로 실행 파일을 받습니다.
4. 실제 테스트를 실행하려면 **사용 가이드**에서 선택한 환경의 설치·실행 명령을 확인하세요. 실행 폴더에 같은 이름의 캡처가 있으면 덮어씁니다.

| 대상 | 실행 파일 | 주요 동작 |
| --- | --- | --- |
| PC 웹 · Chromium, WebKit, Firefox | Playwright `.js` 또는 열람용 `.txt` | 클릭, 입력 교체, 표시 확인, 문구 검증, 대기. 단계마다 성공·실패 화면을 저장하고 첫 실패에서 중단합니다. |
| Android Chrome · iOS Safari | Appium `.py` | 터치, 입력 추가, 표시 확인, 스크롤, 캡처, 뒤로가기 |
| Android · iOS 앱 | Appium `.py` | 앱 식별자와 기기를 지정합니다. iOS 앱에서는 화면의 뒤로가기 버튼을 터치하세요. |

앱 예시의 식별자와 선택자는 가상 주문 조회 화면을 가정합니다. 테스트할 앱에 맞게 바꿔 주세요.

PC 웹과 모바일 네 환경은 각각 별도 초안을 유지합니다. **JSON 저장**은 현재 대상의 유효한 설정과 실행 순서에 추가한 단계만 저장합니다. **JSON 열기**로 저장한 파일을 다시 편집할 수 있습니다. 로그아웃하거나 새로고침하거나 창을 닫으면 메모리에만 있던 초안은 사라집니다.

## 웹 미리보기

버튼을 누르면 도구를 실행한 컴퓨터의 독립된 Chrome 브라우저가 시작 URL을 열고 화면과 선택 가능한 요소를 돌려줍니다. macOS와 Linux의 기본 경로를 확인하며 `CHROME_BIN`으로 지정할 수도 있습니다. 편집기 로그인 쿠키나 입력한 단계 값은 대상 사이트로 전달하지 않습니다. 화면은 서버 디스크에 따로 저장하지 않습니다. 주소에 비밀번호나 토큰을 넣지 마세요.

공개 IPv4의 표준 HTTP(S) 포트에서 GET 요청만 지원합니다. 로그인·외부 프레임·사내망·동적 페이지는 표시가 다르거나 일부 요소를 선택할 수 있습니다. 한 화면에서 세로 최대 4,320픽셀, 대상 최대 500개까지 표시합니다. 생성된 선택자는 실제 실행 환경에서 확인하세요. 내려받은 스크립트를 실행하면 지정한 사이트나 Appium 서버에 연결합니다.

## Android 기기에서 선택하기

오프라인 HTML에서는 **모바일 → Android → 네이티브 앱 → Android 화면 미리보기**에서 같은 화면의 PNG와 UIAutomator XML을 한 개씩 또는 함께 엽니다. 전체 화면 원본과 동일한 픽셀 좌표가 필요합니다. 여러 앱이 섞인 XML은 패키지명을 먼저 입력해야 합니다. 선택한 패키지명만 적용되며 Activity와 UDID는 유지됩니다. 로컬 실행판에서도 저장한 화면 파일을 열 수 있습니다.

ADB로 읽을 때는 다음 순서를 따르세요.

1. 도구를 실행한 컴퓨터에서 Android 에뮬레이터를 실행하거나 테스트 기기를 USB로 연결하고 해당 기기에서 디버깅을 허용합니다. `adb devices`에서 `device`로 표시되는 기기만 사용할 수 있습니다.
2. **모바일 → Android**에서 **네이티브 앱** 또는 **모바일 웹**을 고릅니다. 기기에서 대상 앱 또는 Chrome 페이지를 미리 열어 둡니다. 모바일 웹에서는 편집기 시작 URL도 맞춰 주세요.
3. **기기 화면 미리보기**에서 기기를 선택하고 **현재 화면 가져오기**를 누릅니다. 선택한 기기의 현재 화면 전체가 편집기에 표시되므로 개인 정보가 보이는 앱과 알림을 닫아 두세요. 화면이 바뀌면 다시 가져옵니다.
4. 화면의 대상을 고르고 단계를 추가합니다. 네이티브 앱은 고유한 리소스 ID, 접근성 이름 또는 텍스트를 사용합니다. 모바일 웹은 Chrome에서 읽을 수 있는 고유 문구만 사용합니다. 기기 ID와 현재 앱 정보가 적용되므로 실제 앱을 처음 실행할 Activity가 다르면 수정하세요.

기기 미리보기는 ADB를 통해 화면과 요소 구조를 읽습니다. 실제 동작 실행은 별도로 Appium 환경이 필요합니다. **웹 미리보기**는 Chrome의 모바일 화면 크기를 사용합니다. JSON, 코드, 실행 로그, 캡처에는 테스트 데이터만 사용하세요.

## iOS 네이티브 앱 화면에서 선택하기

**모바일 → iOS → 네이티브 앱 → iOS 화면 미리보기**에서 같은 화면의 PNG와 XML을 함께 또는 한 개씩 선택하세요. Mac 로컬 실행판에서는 Appium Inspector에서 열어 둔 XCUITest 세션 ID로 현재 화면을 가져올 수도 있습니다. 이때 편집기는 프로젝트에 입력한 서버 주소와 관계없이 `127.0.0.1:4723`의 [화면과 소스 조회](https://appium.io/docs/en/latest/reference/api/webdriver/)만 사용합니다. 세션을 생성하거나 닫지 않습니다. 앱 Bundle ID와 기기 정보는 직접 지정하세요.

## 개발과 검증

iwinv의 Playwright·Appium 작성 화면을 옮겼습니다. `scenario.js`가 입력 검사와 코드 생성을, `editor.js`가 대상별 초안과 파일 처리를 맡습니다. 이 도구는 `feature/automation-tool`의 개발 전용 폴더에만 유지하며 운영 메뉴와 배포 ZIP에서 제외합니다.

저장소 루트에서 Node.js와 Python 3으로 생성기와 모의 Appium 세션을 검사합니다. 독립 실행 파일은 `tmp/rossi-automation-local/`에 생성되며 배포 패키지에 들어가지 않습니다.

HTML만 만들려면 `python3 -IB dev-tools/automation/build-local.py --html-only`를 실행하세요. 이 경우 Node.js나 네트워크가 필요 없으며 기존 ZIP은 갱신되지 않습니다.

```sh
node --test dev-tools/automation/tests/scenario.test.cjs
python3 -IB dev-tools/automation/tests/bridge.py -b
python3 dev-tools/automation/build-local.py
```

편집기와 생성된 웹 스크립트를 세 브라우저에서 검사합니다. 웹 스크립트는 로컬 주문 조회 화면에서 실행합니다. Appium 테스트는 기본적으로 실기기나 플랫폼 드라이버를 사용하지 않습니다.

```sh
dev-tools/automation/node_modules/.bin/playwright install chromium firefox webkit
ENGINES=chromium,firefox,webkit \
  ROSSI_OFFLINE_HTML="$PWD/tmp/rossi-automation-local/Rossi-Automation.html" \
  node --test dev-tools/preview/*.test.cjs dev-tools/automation/tests/*.test.cjs
```

`ENGINES`를 생략하면 Chromium만 사용합니다. 설치된 Chrome을 사용하려면 `CHROME_BIN`에 실행 파일 경로를 지정합니다. 생성한 웹 스크립트도 이 설정을 따르며 `HEADLESS=1`로 창 없이 실행할 수 있습니다. 기기 연결 테스트는 영문 Android 설정에서 Display가 보이는 테스트용 에뮬레이터의 일련번호를 `ROSSI_TEST_EMULATOR`에 지정할 때만 실행됩니다.
