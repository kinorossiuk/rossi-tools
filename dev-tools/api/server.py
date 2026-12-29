#!/usr/bin/env python3
"""ROSSI local API editor. Binds only to IPv4 loopback."""
from __future__ import annotations

import argparse
import getpass
import hashlib
import hmac
import json
import math
import os
from pathlib import Path
import re
import secrets
import shutil
import ssl
import stat
import subprocess
import sys
import threading
import time
import warnings
import webbrowser
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
from transport import Exchange, Problem, destination

AUTH = Path.home() / ".local" / "state" / "rossi-preview" / "api.auth"
COOKIE = "ROSSI_LOCAL_API"
TTL = 24 * 60 * 60
ASSETS = {"app.css": "text/css", **{f"{name}.js": "text/javascript"
          for name in ("model", "app", "transfer", "library", "ui", "local")}}


def derive(password, salt):
    return hashlib.scrypt(password.encode(), salt=salt, n=2**15, r=8, p=3, maxmem=64 * 1024 * 1024, dklen=32)


def check_file(path, folder=False):
    info = path.lstat()
    if not (stat.S_ISDIR(info.st_mode) if folder else stat.S_ISREG(info.st_mode) and info.st_nlink == 1):
        raise Problem("API 로그인 설정 경로를 확인하세요.")
    if os.name == "posix" and (info.st_uid != os.getuid() or info.st_mode & 0o077):
        raise Problem("API 로그인 설정은 현재 사용자만 접근할 수 있어야 합니다.")


def read_auth(path):
    check_file(path.parent, True)
    check_file(path)
    value = path.read_text("ascii").strip()
    if re.fullmatch(r"[A-Za-z0-9_-]{24}", value):
        return None
    if not re.fullmatch(r"scrypt:[0-9a-f]{32}:[0-9a-f]{64}", value):
        raise Problem("API 로그인 설정 파일을 확인하세요.")
    return value


def validate_new_password(password):
    # The browser measures input maxlength in UTF-16 code units.
    clean = password.strip()
    if re.search(r"[\x00-\x1f\x7f-\x9f\ud800-\udfff]", password):
        raise Problem("제어 문자를 제외하고 입력하세요.")
    if len(clean) < 15 or len(password.encode("utf-16-le")) > 256:
        raise Problem("양 끝 공백을 제외하고 15자 이상, 브라우저 입력 기준 128자 이내로 입력하세요.")
    if (re.fullmatch(r"(.{1,8})\1+", clean)
            or re.fullmatch(r"(?:password|qwerty|administrator|rossi[ ._-]?tools|rossiuk(?:\.xyz)?)[0-9!@#$._-]*", clean, re.I)
            or re.fullmatch(r"(?:1234567890|0123456789){1,2}[0-9]{5,10}", clean)):
        raise Problem("쉽게 추측할 수 있는 비밀번호입니다. 다른 문구를 사용하세요.")


def new_auth(path, password):
    validate_new_password(password)
    # Same format as the project's existing, separate API preview account.
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    check_file(path.parent, True)
    if path.exists() and read_auth(path):
        raise Problem("이미 설정된 API 비밀번호는 변경하지 않았습니다.")
    salt = secrets.token_bytes(16)
    value = f"scrypt:{salt.hex()}:{derive(password, salt).hex()}\n"
    temp = path.with_name("api-" + secrets.token_hex(12))
    with os.fdopen(os.open(temp, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "w") as stream:
        stream.write(value)
    os.replace(temp, path)


def prepare(path):
    if path.exists() and read_auth(path):
        return
    if not sys.stdin.isatty():
        raise Problem("처음에는 터미널에서 실행해 API 도구 전용 비밀번호를 설정하세요.")
    print("이 기기에서만 쓸 API 도구 로그인 비밀번호를 정하세요. 입력한 글자는 표시되지 않습니다.")
    with warnings.catch_warnings():
        warnings.simplefilter("error", getpass.GetPassWarning)
        while True:
            try:
                password = getpass.getpass("새 비밀번호 (15~128자)  ")
                validate_new_password(password)
                if getpass.getpass("비밀번호 확인  ") != password:
                    raise Problem("비밀번호가 일치하지 않습니다.")
            except getpass.GetPassWarning:
                raise Problem("입력을 숨길 수 없습니다. 비공개 터미널에서 다시 실행하세요.") from None
            except Problem as error:
                print(error)
                continue
            new_auth(path, password)
            return


class Editor(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, port=8912, auth=AUTH, ca=None):
        self.auth = auth
        self.record = read_auth(auth)
        if not self.record:
            raise Problem("API 로그인 비밀번호가 필요합니다.")
        self.context = ssl.create_default_context()
        if ca:
            self.context.load_verify_locations(cafile=ca)
        self.sessions = {}
        self.failures = self.retry = 0
        self.lock = threading.RLock()
        self.slots = threading.BoundedSemaphore(8)
        super().__init__(("127.0.0.1", port), Handler)
        self.host = f"127.0.0.1:{self.server_port}"
        self.origin = "http://" + self.host

    def handle_error(self, request, client_address):
        # Never write headers, request URLs, bodies or passwords to a console.
        pass

    def evict(self, token):
        with self.lock:
            state = self.sessions.pop(token, None)
            if state:
                for job in state["jobs"].values():
                    job.cancel()

    def current(self, token):
        with self.lock:
            record = read_auth(self.auth)
            for key, state in list(self.sessions.items()):
                if record != self.record or state["end"] <= time.monotonic():
                    self.evict(key)
            self.record = record
            return self.sessions.get(token)

    def login(self, password, previous):
        with self.lock:
            self.current(previous)
            if not self.record or time.monotonic() < self.retry:
                return None, 429
            _, salt, saved = self.record.split(":")
            if len(password) > 128 or not hmac.compare_digest(derive(password, bytes.fromhex(salt)).hex(), saved):
                self.failures += 1
                if self.failures >= 5:
                    self.failures = 0
                    self.retry = time.monotonic() + 60
                    return None, 429
                return None, 401
            self.failures = self.retry = 0
            self.evict(previous)
            token = secrets.token_urlsafe(32)
            self.sessions[token] = {"end": time.monotonic() + TTL, "origins": set(), "jobs": {}}
            return token, 303

    def server_close(self):
        with self.lock:
            for token in list(self.sessions):
                self.evict(token)
        super().server_close()


class Handler(BaseHTTPRequestHandler):
    server_version = "ROSSI"
    sys_version = ""
    timeout = 12

    def log_message(self, *args):
        pass

    def send(self, code, data=b"", content="text/plain", headers=()):
        if isinstance(data, dict):
            data = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode(errors="backslashreplace")
            content = "application/json"
        if isinstance(data, str):
            data = data.encode()
        self.send_response(code)
        self.send_header("Cache-Control", "no-store, private")
        self.send_header("Content-Type", content + "; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "same-origin")
        self.send_header("Content-Security-Policy",
                         "default-src 'none'; script-src 'self'; style-src 'self'; img-src data:; "
                         "connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
        for name, value in headers:
            self.send_header(name, value)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def token(self):
        jar = SimpleCookie()
        jar.load(self.headers.get("Cookie", ""))
        return jar[COOKIE].value if COOKIE in jar else ""

    def redirect(self, token):
        cookie = f"{COOKIE}={token}; Path=/api/; Max-Age={TTL if token else 0}; HttpOnly; SameSite=Strict"
        self.send(303, headers=[("Location", "/api/"), ("Set-Cookie", cookie)])

    def login_page(self, code=200):
        error = {401: "API 도구 비밀번호를 확인하세요.", 429: "로그인 시도가 많습니다. 1분 후 다시 시도하세요."}
        html = (ROOT / "web/login.html").read_text("utf-8").replace("@@ERROR@@", error.get(code, ""))
        headers = [("Retry-After", str(max(1, math.ceil(self.server.retry - time.monotonic()))))] if code == 429 else []
        self.send(code, html, "text/html", headers)

    def body(self, limit):
        size = self.headers.get("Content-Length", "")
        if self.headers.get("Transfer-Encoding") or not size.isdigit() or len(size) > 8 or int(size) > limit:
            raise Problem("요청 크기 제한을 확인하세요.")
        data = self.rfile.read(int(size))
        if len(data) != int(size):
            raise Problem("요청 본문이 완전하지 않습니다.")
        return data.decode("utf-8")

    def demo(self):
        # Real loopback fixture, no upstream and no durable writes.
        query = parse_qs(urlsplit(self.path).query)
        number = query.get("id", ["QA-1024"])[0]
        data = {"id": number, "status": "PAID", "items": [{"name": "머그컵", "qty": 2}], "total": 24000}
        code = 200
        if self.command == "POST":
            value = json.loads(self.body(65536))
            if not isinstance(value, dict) or not isinstance(value.get("product"), str) or type(value.get("qty")) is not int or value["qty"] < 1:
                return self.send(422, {"error": "product와 양의 정수 qty를 확인하세요."})
            data.update(status="CREATED", items=[{"name": value["product"], "qty": value["qty"]}], total=value["qty"] * 12000)
            code = 201
        elif self.command != "GET":
            return self.send(405)
        elif number != "QA-1024":
            return self.send(404, {"error": "ORDER_NOT_FOUND", "id": number})
        self.send(code, data, headers=[("X-Example", "orders")])

    def exchange(self, token, session, data):
        job_id = data.get("id")
        if not isinstance(job_id, str) or not re.fullmatch("[a-zA-Z0-9-]{8,64}", job_id):
            return self.send(400)
        if self.path == "/api/cancel":
            with self.server.lock:
                job = session["jobs"].get(job_id)
                if job:
                    job.cancel()
            return self.send(200, {"cancelled": bool(job)})
        origin, _, _, path = destination(data.get("url"))
        demo = origin == self.server.origin and path.partition("?")[0] == "/api/demo/orders"
        with self.server.lock:
            if self.server.current(token) is not session:
                return self.send(401)
            if not demo and origin not in session["origins"]:
                if data.get("approve") != origin:
                    return self.send(409, {"confirm": origin})
                session["origins"].add(origin)
            if job_id in session["jobs"]:
                return self.send(409, {"error": "이미 처리 중인 요청입니다."})
            job = Exchange(self.server.context, self.server.server_port)
            session["jobs"][job_id] = job
        try:
            result = job.perform(data, self.server.slots)
            if self.server.current(token) is not session:
                return self.send(401)
            self.send(200, result)
        finally:
            with self.server.lock:
                session["jobs"].pop(job_id, None)

    def handle_api(self):
        if self.headers.get_all("Host") != [self.server.host]:
            return self.send(403)
        if self.path.partition("?")[0] == "/api/demo/orders" and self.headers.get("Origin", self.server.origin) == self.server.origin:
            return self.demo()
        if self.command == "GET" and self.path in {"/", "/api"}:
            return self.send(303, headers=[("Location", "/api/")])
        if not self.path.startswith("/api/"):
            return self.send(404)
        token = self.token()
        if self.command == "POST":
            if self.headers.get_all("Origin") != [self.server.origin] or self.headers.get("Sec-Fetch-Site", "same-origin") != "same-origin":
                return self.send(403)
            if self.headers.get_content_type() == "application/x-www-form-urlencoded":
                if self.path == "/api/logout":
                    self.server.evict(token)
                    return self.redirect("")
                if self.path == "/api/login":
                    values = parse_qs(self.body(2048), keep_blank_values=True, errors="strict", max_num_fields=8)
                    if len(values.get("password", [])) != 1:
                        return self.send(400)
                    new, code = self.server.login(values["password"][0], token)
                    return self.redirect(new) if new else self.login_page(code)
            if self.path not in {"/api/send", "/api/cancel", "/api/curl"}:
                return self.send(404)
            if self.headers.get_content_type() != "application/json" or self.headers.get("X-Rossi-API") != "1":
                return self.send(415)
            session = self.server.current(token)
            if not session:
                return self.send(401)
            data = json.loads(self.body(2 * 1024 * 1024))
            if not isinstance(data, dict):
                return self.send(400)
            if self.path == "/api/curl":
                from curl_import import parse_curl
                return self.send(200, parse_curl(data.get("text")))
            return self.exchange(token, session, data)
        route = self.path[5:]
        if route == "app.css":
            return self.send(200, (ROOT / "web/app.css").read_bytes(), "text/css")
        if route and route not in ASSETS:
            return self.send(404)
        if not self.server.current(token):
            return self.send(401) if route else self.login_page()
        if not route:
            return self.send(200, (ROOT / "web/index.html").read_bytes(), "text/html")
        return self.send(200, (ROOT / "web" / route).read_bytes(), ASSETS[route])

    def dispatch(self):
        try:
            self.handle_api()
        except Problem as error:
            self.send(400, {"error": str(error)})
        except (UnicodeError, ValueError, RecursionError):
            self.send(400, {"error": "본문과 JSON 형식을 확인하세요."})
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception:
            self.send(503, {"error": "로컬 API 도구의 설정을 확인하세요."})

    do_GET = do_POST = dispatch


def open_browser(url):
    try:
        android_open = shutil.which("termux-open-url") if os.environ.get("TERMUX_VERSION") else None
        if android_open:
            subprocess.run([android_open, url], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        elif not webbrowser.open(url):
            print("브라우저에서 위 주소를 여세요.", flush=True)
    except (OSError, subprocess.SubprocessError, webbrowser.Error):
        print("브라우저에서 위 주소를 여세요.", flush=True)


def main():
    parser = argparse.ArgumentParser(description="ROSSI TOOLS 로컬 API 검증")
    parser.add_argument("--port", default=8912, type=int)
    parser.add_argument("--ca", help="추가 신뢰할 사내 CA 인증서 묶음 (PEM)")
    parser.add_argument("--no-open", action="store_true")
    args = parser.parse_args()
    if not 0 <= args.port <= 65535:
        parser.error("포트 범위를 확인하세요.")
    if not hasattr(hashlib, "scrypt"):
        sys.exit("OpenSSL을 지원하는 Python 3.10 이상이 필요합니다.")
    prepare(AUTH)
    with Editor(args.port, ca=args.ca) as server:
        url = server.origin + "/api/"
        print("ROSSI TOOLS  " + url, flush=True)
        print("종료하려면 이 창에서 Ctrl+C를 누르세요.", flush=True)
        if not args.no_open and sys.stdout.isatty():
            threading.Thread(target=open_browser, args=(url,), daemon=True).start()
        server.serve_forever()


if __name__ == "__main__":
    try:
        main()
    except (KeyboardInterrupt, EOFError):
        pass
    except Problem as error:
        sys.exit(str(error))
    except ssl.SSLError:
        sys.exit("PEM 형식 CA 인증서를 확인하세요.")
    except OSError:
        sys.exit("실행 포트, 설정 폴더 권한 또는 CA 파일 경로를 확인하세요.")
