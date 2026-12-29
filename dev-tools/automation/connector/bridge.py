"""Local, user-started screen reader for the private ROSSI automation editor."""
import base64
import http.client
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import sys
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import urlsplit

ORIGIN = "https://rossiuk.xyz"
HOST, PORT = "127.0.0.1", 8914
ROUTE = "/rossi-screen/v1"
WEB = ("chromium", "firefox", "webkit")
MB = 1024 * 1024


class ScreenError(Exception):
    """Only these fixed, user-facing errors may reach the browser."""


def adb(*args):
    binary = shutil.which("adb")
    if not binary:
        raise ScreenError("Android SDK의 platform-tools 또는 Termux의 android-tools를 설치하세요.")
    try:
        result = subprocess.run([binary, *args], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                stdin=subprocess.DEVNULL, timeout=12, check=True)
    except (OSError, subprocess.SubprocessError) as exc:
        raise ScreenError("기기 잠금을 해제하고 디버깅 연결과 권한을 확인하세요.") from exc
    if len(result.stdout) > 12 * MB:
        raise ScreenError("기기 화면 데이터가 너무 큽니다.")
    return result.stdout


def android_devices(dex):
    found = []
    for line in adb("devices", "-l").decode("utf-8", "replace").splitlines():
        entry = re.fullmatch(r"([a-zA-Z0-9][\w.:-]{0,190})\s+device\b(.*)", line, re.ASCII)
        if not entry:
            continue
        serial, info = entry.groups()
        if dex and not re.fullmatch(r"127\.0\.0\.1:[0-9]{1,5}", serial):
            continue
        model = re.search(r"\bmodel:([\w.-]+)", info)
        name = model[1].replace("_", " ") if model else "Android"
        label = "이 휴대폰 · " + name if dex else name + " · " + serial[-4:]
        found.append({"serial": serial, "label": label})
    return found


def foreground(dump):
    # The phone and an external DeX display can each have a resumed app.
    data = dump.decode("utf-8", "replace")
    phone = re.search(r"(?ms)^\s*Display #0\b(.*?)(?=^\s*Display #\d+\b|\Z)", data)
    text = phone[1] if phone else data
    result = re.search(r"(?:mResumedActivity|topResumedActivity|ResumedActivity)[^\n]*?\bu\d+\s+"
                       r"([a-zA-Z0-9_.]+)/([a-zA-Z0-9_.$]+)", text)
    if not result:
        raise ScreenError("휴대폰 기본 화면에 대상 앱을 열고 다시 가져오세요.")
    return result.groups()


def android_screen(serial, dex):
    if not any(d["serial"] == serial for d in android_devices(dex)):
        raise ScreenError("선택한 기기의 연결이 끊겼습니다. 기기 목록을 새로고침하세요.")

    def read(*args):
        return adb("-s", serial, "exec-out", *args)

    app, activity = foreground(read("dumpsys", "activity", "activities"))
    raw = read("uiautomator", "dump", "/dev/tty")
    start, end = raw.find(b"<hierarchy"), raw.find(b"</hierarchy>")
    if not 0 <= start < end or len(raw) > 6 * MB:
        raise ScreenError("화면 요소를 읽지 못했습니다. 휴대폰에서 대상 앱을 다시 선택하세요.")
    png = read("screencap", "-p")
    if not png.startswith(b"\x89PNG\r\n\x1a\n") or foreground(read("dumpsys", "activity", "activities")) != (app, activity):
        raise ScreenError("앱이 바뀌었거나 캡처가 제한되었습니다. 같은 화면에서 다시 시도하세요.")
    return {"appPackage": app, "appActivity": activity, "xml": raw[start:end+12].decode("utf-8"),
            "image": base64.b64encode(png).decode("ascii")}


def appium_value(route, limit):
    # No session discovery, custom destinations, proxy environment or redirects.
    client = http.client.HTTPConnection(HOST, 4723, timeout=12)
    try:
        client.request("GET", route, headers={"Accept": "application/json"})
        response = client.getresponse()
        if response.status != 200:
            raise ScreenError("Appium Inspector에서 네이티브 앱 세션 ID와 만료 여부를 확인하세요.")
        data = response.read(limit+1)
        if len(data) > limit:
            raise ScreenError("iOS 화면 데이터가 너무 큽니다.")
        payload = json.loads(data)
        if not isinstance(payload, dict) or not isinstance(payload.get("value"), str):
            raise ScreenError("XCUITest 세션에서 화면을 읽을 수 없습니다.")
        return payload["value"]
    except (OSError, http.client.HTTPException, ValueError) as exc:
        raise ScreenError("이 컴퓨터의 127.0.0.1:4723에서 실행 중인 Appium을 확인하세요.") from exc
    finally:
        client.close()


def ios_screen(session):
    if not isinstance(session, str) or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}", session):
        raise ScreenError("로컬 Appium 세션 ID를 확인하세요.")
    path = "/session/" + session
    xml = appium_value(path + "/source", 6 * MB)
    image = appium_value(path + "/screenshot", 16 * MB)
    if not image.startswith("iVBORw0KGgo"):
        raise ScreenError("iOS 캡처를 읽지 못했습니다.")
    return {"xml": xml, "image": image}


def http_address(address):
    if not isinstance(address, str) or len(address) > 2048 or re.search(r"[\s\\\x00-\x1f]", address):
        raise ScreenError("시작 URL을 확인하세요.")
    try:
        parsed = urlsplit(address)
        if (parsed.scheme in ("http", "https") and parsed.hostname and parsed.username is None and
                parsed.password is None and parsed.port != PORT):
            return address
    except ValueError:
        pass
    raise ScreenError("계정 정보가 없는 HTTP(S) 웹페이지를 사용하세요.")


class WebPage:
    """One visible, temporary profile. Only explicit captures return a frame."""

    def __init__(self, engine):
        self.engine = engine
        self.runner = self.browser = self.page = self.address = None

    def close(self):
        if self.runner:
            try:
                if self.browser:
                    self.browser.close()
            finally:
                self.runner.stop()
                self.runner = self.browser = self.page = self.address = None

    def open(self, url):
        from playwright.sync_api import sync_playwright

        address = http_address(url)
        if self.address == address and self.page and not self.page.is_closed():
            return {"opened": True}
        self.close()
        self.runner = sync_playwright().start()
        options = {"headless": False}
        if self.engine == "chromium":
            options["chromium_sandbox"] = True
        self.browser = getattr(self.runner, self.engine).launch(**options)
        context = self.browser.new_context(
            viewport={"width": 1920, "height": 1080},
            accept_downloads=False, locale="ko-KR", reduced_motion="reduce", service_workers="block",
        )
        self.page = context.new_page()
        self.page.set_default_timeout(12000)
        self.page.goto(address, wait_until="domcontentloaded")
        self.address = address
        return {"opened": True}

    def capture(self):
        page = self.page
        if not page or page.is_closed():
            raise ScreenError("먼저 웹페이지를 열어 주세요.")
        before = http_address(page.url)
        source = Path(__file__).with_name("web-targets.js").read_text(encoding="utf-8")
        expression = "() => { const module = undefined;\n" + source + "\nreturn inspect({width:innerWidth,height:innerHeight}); }"
        items = page.evaluate(expression)
        jpeg = page.screenshot(type="jpeg", quality=88, animations="disabled", scale="css", mask_color="#363c33",
                               mask=[page.locator('input[type=password]')])
        if page.url != before or len(jpeg) > 12 * MB or not isinstance(items, list) or len(items) > 500:
            raise ScreenError("웹페이지가 바뀌었거나 너무 큽니다. 다시 가져오세요.")
        return {"image": base64.b64encode(jpeg).decode("ascii"), "items": items}


class Reader:
    def __init__(self, target):
        self.target = target
        self.web = WebPage(target) if target in WEB else None
        self.pin = f"{secrets.randbelow(100000000):08d}"
        self.token = None
        self.remaining = 5
        self.deadline = time.monotonic() + 300
        self.closed = False

    def expired(self):
        return self.closed or time.monotonic() >= self.deadline

    def handle(self, code, body):
        if self.expired():
            return 410, {"error": "연결이 종료됐습니다. 연결 도구를 다시 실행하세요."}
        op = body.get("op")
        if op == "pair" and self.pin:
            if not re.fullmatch(r"[0-9]{8}", code) or not secrets.compare_digest(code, self.pin):
                self.remaining -= 1
                self.closed = not self.remaining
                return 401, {"error": "연결 코드를 확인하세요." if self.remaining else "연결 도구를 다시 실행하세요."}
            if body.get("target") != self.target:
                return 409, {"error": "대상에 맞는 연결 파일을 실행하세요."}
            self.pin = None
            self.token = secrets.token_hex(32)
            self.deadline = time.monotonic() + 1800
            return 200, {"token": self.token}
        if not self.token or not code.isascii() or not secrets.compare_digest(code, self.token):
            return 401, {"error": "연결 도구를 다시 실행하고 새 코드를 입력하세요."}
        self.deadline = time.monotonic() + 1800
        if op == "stop":
            self.closed = True
            return 200, {"stopped": True}
        if self.target in ("android", "dex"):
            if op == "devices":
                return 200, {"devices": android_devices(self.target == "dex")}
            if op == "android":
                return 200, android_screen(body.get("serial"), self.target == "dex")
        if self.target == "ios" and op == "ios":
            return 200, ios_screen(body.get("session"))
        if self.web:
            if op == "open":
                return 200, self.web.open(body.get("url"))
            if op == "web":
                return 200, self.web.capture()
        return 400, {"error": "실행한 연결 도구와 선택한 대상을 확인하세요."}

    def close(self):
        self.closed = True
        self.pin = self.token = None
        if self.web:
            self.web.close()


class LocalServer(HTTPServer):
    # A single thread owns the temporary Playwright profile.
    allow_reuse_address = os.name != "nt"

    def get_request(self):
        stream, peer = super().get_request()
        stream.settimeout(3)
        return stream, peer

    def handle_error(self, request, client_address):
        pass  # No tracebacks with local URLs, IDs or session material.


class Request(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def valid(self):
        return (self.client_address[0] == HOST and self.path == ROUTE
                and self.headers.get_all("Host") == [f"{HOST}:{PORT}"]
                and self.headers.get_all("Origin") == [ORIGIN])

    def reply(self, status, payload=None):
        data = json.dumps(payload, ensure_ascii=True, allow_nan=False).encode() if payload is not None else b""
        if len(data) > 30 * MB:
            return self.reply(413, {"error": "화면 데이터가 너무 큽니다."})
        self.send_response(status)
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        if self.valid():
            self.send_header("Access-Control-Allow-Origin", ORIGIN)
            self.send_header("Vary", "Origin")
            if self.command == "OPTIONS":
                self.send_header("Access-Control-Allow-Methods", "POST")
                self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Rossi-Screen")
                self.send_header("Access-Control-Allow-Private-Network", "true")
        self.end_headers()
        self.wfile.write(data)

    def do_OPTIONS(self):
        if not self.valid() or self.headers.get("Access-Control-Request-Method") != "POST":
            return self.reply(403)
        self.reply(204)

    def do_POST(self):
        if (not self.valid() or self.headers.get_all("Content-Type") != ["application/json"]
                or len(self.headers.get_all("X-Rossi-Screen", [])) != 1
                or "Transfer-Encoding" in self.headers or len(self.headers.get_all("Content-Length", [])) != 1):
            return self.reply(403)
        size = self.headers["Content-Length"]
        if not re.fullmatch(r"[0-9]{1,4}", size) or not 0 < int(size) <= 8192:
            return self.reply(413)
        try:
            body = json.loads(self.rfile.read(int(size)))
            if not isinstance(body, dict):
                return self.reply(400)
        except (ValueError, RecursionError):
            return self.reply(400)
        try:
            status, result = self.server.reader.handle(self.headers["X-Rossi-Screen"], body)
        except ScreenError as error:
            status, result = 422, {"error": str(error)}
        except Exception:
            status, result = 500, {"error": "화면을 가져오지 못했습니다. 연결 도구와 대상 창을 확인하세요."}
        self.reply(status, result)


def main(target):
    if target not in (*WEB, "dex", "android", "ios"):
        raise SystemExit("대상에 맞는 실행 파일을 선택하세요.")
    try:
        server = LocalServer((HOST, PORT), Request)
    except OSError:
        raise SystemExit("8914 포트가 사용 중입니다. 이전 연결 도구를 종료한 뒤 다시 실행하세요.") from None
    with server:
        server.timeout = 1
        reader = server.reader = Reader(target)
        try:
            print(f"ROSSI 화면 연결 · {target} · 127.0.0.1:8914")
            print("이 창을 유지하세요. 종료하려면 Ctrl+C를 누르세요.")
            print("5분 안에 https://rossiuk.xyz/cbt/automation/ 에서만 입력하세요.")
            print("연결 코드  " + reader.pin, flush=True)
            while not reader.expired():
                server.handle_request()
        except KeyboardInterrupt:
            pass
        finally:
            reader.close()
        print("화면 연결이 종료되었습니다.")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) == 2 else "")
