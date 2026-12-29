"""Authorize one CBT enrollment or smoke-test the existing DEV password over HTTPS.

The tag contains only SHA-256 of a random, single-use registration request. No input
or credential is read from the command line or saved in the checkout.
"""
import hashlib
import hmac
import http.client
from http.cookies import SimpleCookie
import os
from pathlib import Path
import re
import secrets
import stat
import sys
import time
from urllib.parse import urlencode

HOST = "rossiuk.xyz"
AUTO_ROUTE = "/cbt/automation/"
ROUTE = AUTO_ROUTE
API_ROUTE = "/cbt/api/"
AI_COOKIES = {
    "/cbt/ai-tc/": "ROSSIAITCCBTSESSID",
    "/cbt/ai-api/": "ROSSIAIAPICBTSESSID",
    "/cbt/ai-automation/": "ROSSIAIAUTOMATIONCBTSESSID",
}


def credential_route():
    return API_ROUTE if ROUTE in (API_ROUTE, "/cbt/ai-api/") else AUTO_ROUTE


def require(ok, message):
    if not ok:
        raise SystemExit(message)


def dev_credential():
    folder = Path.home() / ".local/state/rossi-preview"
    file = folder / ("api.auth" if credential_route() == API_ROUTE else "automation.auth")
    for path, mode in [(folder, stat.S_IFDIR), (file, stat.S_IFREG)]:
        info = path.lstat()
        require(info.st_uid == os.getuid() and not info.st_mode & 0o077
                and stat.S_IFMT(info.st_mode) == mode, "DEV 인증 경로 또는 권한 확인 필요")
    require(info.st_nlink == 1 and info.st_size <= 128, "DEV 인증 파일 확인 필요")
    match = re.fullmatch(r"scrypt:([0-9a-f]{32}):([0-9a-f]{64})", file.read_text().rstrip())
    require(match, "해당 DEV에서 먼저 비밀번호를 설정하세요.")
    mac = hmac.digest(bytes.fromhex(match[2]), (HOST + credential_route() + "v1").encode(), "sha256")
    return match[1], mac.hex()


def request(method, fields=None, headers=None):
    conn = http.client.HTTPSConnection(HOST, timeout=15)
    headers = {"Cache-Control": "no-store", **(headers or {})}
    if fields:
        headers.update({"Content-Type": "application/x-www-form-urlencoded", "Origin": "https://" + HOST})
    try:
        conn.request(method, ROUTE, urlencode(fields) if fields else None, headers)
        response = conn.getresponse()
        return response.status, response.headers, response.read(1024 * 1024 + 1)
    finally:
        conn.close()


def enroll(salt, credential):
    require(ROUTE in (AUTO_ROUTE, API_ROUTE), "AI CBT는 별도로 비밀번호를 등록하지 않습니다.")
    # The random part prevents the public approval digest from serving as a password verifier.
    registration = f"{secrets.token_hex(32)}:{salt}:{credential}"
    approval = hashlib.sha256(registration.encode()).hexdigest()
    marker = "CBT-API-Enrollment" if ROUTE == API_ROUTE else "CBT-Enrollment"
    print(marker + ": " + approval, flush=True)
    print("운영 배포의 일회성 승인 대기 중 (최대 30분)", flush=True)
    header = {"X-Rossi-CBT-Enroll": approval}
    deadline = time.monotonic() + 1800
    while time.monotonic() < deadline:
        try:
            status, _, _ = request("HEAD", headers=header)
        except (OSError, http.client.HTTPException):
            status = None
        if status == 204:
            status, _, _ = request("POST", {"registration": registration}, header)
            require(status == 204, "CBT 등록 요청 거부")
            print("인증값 등록 요청 접수 완료", flush=True)
            return
        time.sleep(5)
    raise SystemExit("CBT 등록 대기 시간 초과")


def cookie(headers):
    values = SimpleCookie()
    for line in headers.get_all("Set-Cookie", []):
        values.load(line)
    name = AI_COOKIES.get(ROUTE, "ROSSIAPICBTSESSID" if ROUTE == API_ROUTE else "ROSSICBTSESSID")
    item = values.get(name)
    require(item and item["secure"] and item["httponly"] and item["path"] == ROUTE
            and item["samesite"].lower() == "strict", "CBT 세션 보호 확인 실패")
    return {"Cookie": name + "=" + item.value}


def csrf(body):
    match = re.search(rb'name="csrf" value="([a-f0-9]{64})"', body)
    require(match, "CBT 세션 검증값 확인 실패")
    return match[1].decode()


def check_api_editor(editor, headers):
    nonce = re.search(rb'<style nonce="([a-f0-9]{32})">', editor)
    ttl = re.search(rb'data-ttl="([0-9]{1,5})"', editor)
    policy = headers.get("Content-Security-Policy", "")
    require(nonce and ttl and 0 < int(ttl[1]) <= 86400 and headers.get("X-Rossi-Workspace") == "api"
            and "connect-src 'self' https: http:" in policy and "frame-ancestors 'none'" in policy
            and f"script-src 'nonce-{nonce[1].decode()}'" in policy and headers.get("Referrer-Policy") == "no-referrer"
            and headers.get_content_type() == "text/html" and not headers.get("Content-Disposition")
            and b'id="send"' in editor and b'id="share"' in editor and b'Rossi-API.zip' not in editor,
            "API CBT 화면 또는 브라우저 접근 정책 확인 실패")
    expected = Path("tmp/cbt-ai-api.html" if ROUTE == "/cbt/ai-api/" else "tmp/cbt-api.html").read_bytes()
    expected = expected.replace(b"@@NONCE@@", nonce[1]).replace(b"@@TTL@@", ttl[1]).replace(b"@@CSRF@@", csrf(editor).encode())
    require(editor == expected, "API CBT 웹 편집기 대조 실패")


def check_automation_editor(editor, headers):
    tc = ROUTE == "/cbt/ai-tc/"
    target = "'none'" if tc else "http://127.0.0.1:8914/rossi-screen/v1"
    controls = (b'id="ai-needs"', b'id="cases"') if tc else (b'id="pick-device"', b'id="pick-web"')
    nonce = re.search(rb'<style nonce="([a-f0-9]{32})">', editor)
    ttl = re.search(rb"const deadline = Date\.now\(\) \+ Number\('([0-9]{1,5})'\) \* 1000;", editor)
    policy = headers.get("Content-Security-Policy", "")
    require(nonce and ttl and 0 < int(ttl[1]) <= 86400 and headers.get("X-Rossi-Workspace") is None
            and policy.split("connect-src ")[1:] == [target]
            and "frame-ancestors 'none'" in policy and f"script-src 'nonce-{nonce[1].decode()}'" in policy
            and headers.get("Referrer-Policy") == "no-referrer" and headers.get_content_type() == "text/html"
            and not headers.get("Content-Disposition") and all(marker in editor for marker in controls),
            "CBT 화면 또는 연결 정책 확인 실패")
    name = ROUTE.split("/")[2] if ROUTE in AI_COOKIES else "editor"
    expected = Path(f"tmp/cbt-{name}.html").read_bytes()
    expected = expected.replace(b"@@NONCE@@", nonce[1]).replace(b"@@TTL@@", ttl[1]).replace(b"@@CSRF@@", csrf(editor).encode())
    require(editor == expected, "CBT 편집기 대조 실패")


def verify(salt, credential, wait):
    for _ in range(30 if wait else 1):
        status, headers, page = request("GET")
        if status == 200 and f'data-salt="{salt}"'.encode() in page:
            break
        if wait:
            time.sleep(2)
    else:
        raise SystemExit("CBT 인증 설정이 DEV와 다르거나 사용 불가")
    require(b'id="cbt-login"' in page and b'id="composer"' not in page and b'data-mode="browser"' not in page
            and headers.get("X-Rossi-Workspace") is None and "connect-src 'none'" in headers.get("Content-Security-Policy", "")
            and b'id="ai-' not in page and f'rossiuk.xyz{credential_route()}v1'.encode() in page
            and f'action="{ROUTE}"'.encode() in page, "로그인 화면 격리 확인 실패")
    before = cookie(headers)
    status, headers, _ = request("POST", {"action": "login", "csrf": csrf(page), "cbt_key": credential}, before)
    require(status == 303 and headers.get("Location") == ROUTE, "CBT 로그인 실패. 재시도하지 않습니다.")
    active = cookie(headers)
    require(active != before, "CBT 세션 갱신 확인 실패")
    require("max-age=86400" in headers.get("Set-Cookie", "").lower(), "CBT 24시간 세션 확인 실패")
    status, headers, editor = request("GET", headers=active)
    require(status == 200 and f'action="{ROUTE}"'.encode() in editor
            and b"@@NONCE@@" not in editor and b"no-store" in headers["Cache-Control"].encode()
            and b'id="cbt-login"' not in editor, "인증 후 CBT 화면 확인 실패")
    try:
        if credential_route() == API_ROUTE:
            check_api_editor(editor, headers)
            status, headers, data = request("HEAD", headers=active)
            require(status == 200 and headers.get("X-Rossi-Workspace") == "api" and not data
                    and "no-store" in headers.get("Cache-Control", ""), "API CBT 세션 확인 실패")
            print(ROUTE, "인증 후 웹 편집기 전체 일치, 세션 확인 성공", flush=True)
        else:
            check_automation_editor(editor, headers)
            print(ROUTE, "인증 후 편집기 전체 일치, 연결 정책 확인 성공", flush=True)
    finally:
        status, _, _ = request("POST", {"action": "logout", "csrf": csrf(editor)}, active)
        require(status == 303, "CBT 종료 실패")
    status, _, page = request("GET", headers=active)
    require(status == 200 and b'id="cbt-login"' in page and b'id="composer"' not in page
            and b'data-mode="browser"' not in page, "종료한 세션 확인 실패")
    print("CBT 운영 HTTPS 로그인, 24시간 세션 갱신 및 로그아웃 검증 완료")


if __name__ == "__main__":
    options = sys.argv[1:]
    if options[:1] == ["--api"]:
        ROUTE = API_ROUTE
        options = options[1:]
    elif options and options[0] in ("--ai-tc", "--ai-api", "--ai-automation"):
        ROUTE = "/cbt/" + options.pop(0)[2:] + "/"
        require(options == ["--verify"], "AI CBT는 --verify만 사용할 수 있습니다.")
    require(options in (["--enroll"], ["--verify"]), "사용법: cbt-access.py [--api] --enroll | --verify")
    try:
        args = dev_credential()
        initial = options[0] == "--enroll"
        if initial:
            enroll(*args)
        verify(*args, wait=initial)
    except Exception as error:
        raise SystemExit("CBT 처리 중단 (" + type(error).__name__ + ")") from None
