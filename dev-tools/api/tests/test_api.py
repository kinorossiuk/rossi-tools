"""Run with python3 -IB dev-tools/api/tests/test_api.py. No public hosts needed."""
from contextlib import ExitStack
from http.client import HTTPConnection
import json
from pathlib import Path
import secrets
import shutil
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from urllib.parse import urlencode

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fixture import running, target_server
from curl_import import parse_curl
from server import Editor, TTL, derive, new_auth, validate_new_password
from transport import Exchange, MAX_BODY, Problem, _allowed, destination


class FixtureCase(unittest.TestCase):
    def running(self, server):
        stack = ExitStack()
        self.addCleanup(stack.close)
        return stack.enter_context(running(server))


class Transport(FixtureCase):
    def setUp(self):
        self.target = self.running(target_server())
        self.context = ssl.create_default_context()
        self.slots = threading.BoundedSemaphore(1)

    def request(self, path="/", method="GET", **data):
        return Exchange(self.context, 0).perform({
            "url": self.target.origin + path, "method": method, "timeout": 4, **data,
        }, self.slots)

    def test_methods_query_headers_and_utf8(self):
        for method in ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]:
            with self.subTest(method=method):
                body = "" if method in {"GET", "HEAD"} else "한글"
                r = self.request("/p?a=1&a=2", method, body=body, headers=[["X-Tag", "1"], ["X-Tag", "2"]])
                self.assertEqual(r["status"], 201 if method == "POST" else 200)
                self.assertEqual(r["bytes"], len(r["body"].encode()))
                if method == "HEAD":
                    self.assertEqual(r["body"], "")
                else:
                    parsed = json.loads(r["body"])
                    self.assertEqual((parsed["method"], parsed["body"]), (method, body))
                    self.assertEqual(parsed["tags"], ["1", "2"])
                    self.assertEqual(parsed["path"], "/p?a=1&a=2")
                self.assertGreaterEqual(r["ms"], 0)

    def test_redirect_and_cookie_do_not_propagate(self):
        count = self.target.count
        self.assertEqual(self.request("/redirect")["status"], 302)
        self.assertEqual(self.target.count - count, 1)
        self.assertIsNone(json.loads(self.request()["body"])["cookie"])

    def test_decoding_and_incomplete_responses(self):
        self.assertEqual(json.loads(self.request("/gzip")["body"])["message"], "검증 완료")
        korean = self.request("/korean")
        self.assertEqual((korean["body"], korean["bytes"]), ("안녕하세요", 10))
        for path in ["/size", "/compressed-size", "/short"]:
            with self.subTest(path=path), self.assertRaises(Problem):
                self.request(path)

    def test_bad_request_before_contact(self):
        invalid = [
            {"method": "OTHER"}, {"timeout": 0}, {"timeout": True}, {"timeout": 121},
            {"body": "body"}, {"method": "POST", "body": "a" * (MAX_BODY + 1)},
            {"headers": [["X-Test", "a\nb"]]}, {"headers": [["", "test"]]},
            {"headers": [["Host", "example.test"]]}, {"headers": [["X-Test", "a" * 33000]]},
            {"headers": [["Content-Length", "9"]]}, {"headers": [["Proxy-Authorization", "test"]]},
            {"headers": [["Authorization", "first"], ["authorization", "second"]]},
        ]
        for index, item in enumerate(invalid):
            with self.subTest(index=index), self.assertRaises(Problem):
                self.request(**item)
        self.assertEqual(self.target.count, 0)

    def test_deadline(self):
        start = time.monotonic()
        with self.assertRaisesRegex(Problem, "제한 시간"):
            self.request("/slow", timeout=1)
        self.assertLess(time.monotonic() - start, 1.9)

    def test_destination_and_scope(self):
        self.assertEqual(destination("https://QA.Example:443/상태?q=1#test"),
                         ("https://qa.example", "qa.example", 443, "/%EC%83%81%ED%83%9C?q=1"))
        self.assertEqual(destination("http://[::1]:8181")[0], "http://[::1]:8181")
        for url in ["", "ftp://localhost/", "http://a:b@localhost", "http://localhost:0", "http://host:65536", "https://a\\b/"]:
            with self.assertRaises(Problem):
                destination(url)
        for address in ["127.0.0.1", "::1", "10.0.0.3", "192.168.1.1", "172.17.0.5", "fd01::1"]:
            self.assertEqual(str(_allowed(address)), address)
        for address in ["0.0.0.0", "::", "169.254.169.254", "::ffff:169.254.169.254", "fd00:ec2::254", "ff02::1"]:
            with self.assertRaises(Problem):
                _allowed(address)

    @unittest.skipUnless(shutil.which("openssl"), "openssl not installed")
    def test_extra_ca_and_hostname_verification(self):
        with tempfile.TemporaryDirectory() as directory:
            cert = Path(directory) / "test.crt"
            key = Path(directory) / "test.key"
            subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes",
                            "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost",
                            "-days", "1", "-keyout", str(key), "-out", str(cert)], check=True,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            context.load_cert_chain(cert, key)
            tls = target_server()
            tls.socket = context.wrap_socket(tls.socket, server_side=True)
            url = f"https://localhost:{tls.server_port}/"
            with running(tls):
                with self.assertRaisesRegex(Problem, "인증서 검증"):
                    self.request(url=url)
                self.context.load_verify_locations(cafile=str(cert))
                self.assertEqual(self.request(url=url)["status"], 200)
                with self.assertRaisesRegex(Problem, "인증서 검증"):
                    self.request(url=url.replace("localhost", "127.0.0.1"))


class Curl(unittest.TestCase):
    def test_import(self):
        value = parse_curl("curl --request PATCH 'http://localhost:8000/qa' \\\n -H 'X-Foo: bar' --json '{\"n\":2}'")
        self.assertEqual((value["method"], value["mode"], value["body"]), ("PATCH", "json", '{"n":2}'))
        self.assertIn(["Accept", "application/json"], value["headers"])
        self.assertEqual(parse_curl("curl -d'a=1' -d 'b=2' localhost")["body"], "a=1&b=2")
        self.assertEqual(parse_curl("curl -u user:example localhost")["auth"]["type"], "basic")
        imported = parse_curl("curl --location --cookie 'id=1' localhost")
        self.assertTrue(imported["notice"])
        self.assertIn(["Cookie", "id=1"], imported["headers"])

    def test_not_executed(self):
        for invalid in ["", "curl localhost -d @file", "curl -k localhost", "curl -X GET -d value localhost",
                        "curl --config file", "curl 'localhost' | something", "curl $(value)", "curl localhost other"]:
            with self.assertRaises(Problem):
                parse_curl(invalid)

class LocalEditor(FixtureCase):
    @classmethod
    def setUpClass(cls):
        cls.temporary = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.temporary.cleanup)
        cls.path = Path(cls.temporary.name) / "api.auth"
        cls.password = secrets.token_hex(18)
        new_auth(cls.path, cls.password)

    def setUp(self):
        self.editor = self.running(Editor(0, self.path))
        self.target = self.running(target_server())
        self.cookie = ""
        self.headers = {"Content-Type": "application/json", "Origin": self.editor.origin, "X-Rossi-API": "1"}
        self.form = {"Content-Type": "application/x-www-form-urlencoded", "Origin": self.editor.origin}

    def request(self, path, method="GET", body="", headers=None):
        conn = HTTPConnection("127.0.0.1", self.editor.server_port, timeout=6)
        try:
            conn.request(method, "/api/" + path, body, {"Cookie": self.cookie, **(headers or {})})
            with conn.getresponse() as res:
                raw = res.read()
                return res.status, dict(res.getheaders()), json.loads(raw) if raw and res.headers.get_content_type() == "application/json" else raw
        finally:
            conn.close()

    def login(self):
        code, headers, _ = self.request("login", "POST", urlencode({"password": self.password}), self.form)
        self.assertEqual(code, 303)
        self.assertIn("HttpOnly", headers["Set-Cookie"])
        self.assertIn("SameSite=Strict", headers["Set-Cookie"])
        self.assertIn("Max-Age=86400", headers["Set-Cookie"])
        self.cookie = headers["Set-Cookie"].split(";", 1)[0]
        self.assertEqual(TTL, 86400)

    def execute(self, path="send", **value):
        data = {"id": secrets.token_hex(12), "url": self.target.origin, "timeout": 4, "method": "GET", **value}
        code, _, response = self.request(path, "POST", json.dumps(data), self.headers)
        return code, response

    def test_new_password_policy_and_existing_login(self):
        for value in ("가" * 14, " " * 12 + "short", "abcd" * 5, "rossi-tools" + "1" * 5,
                      "x" * 15 + "\x00", "🌱" * 64 + "x", secrets.token_hex(65)):
            with self.assertRaises(Problem):
                validate_new_password(value)
        validate_new_password("사용할 새로운 예시 문구입니다.")
        validate_new_password(secrets.token_hex(64))
        legacy = secrets.token_hex(6)
        salt = secrets.token_bytes(16)
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "api.auth"
            path.write_text(f"scrypt:{salt.hex()}:{derive(legacy, salt).hex()}\n")
            path.chmod(0o600)
            with Editor(0, path) as app:
                self.assertEqual(app.login(legacy, "")[1], 303)

    def test_local_pause_does_not_lock_out_device_permanently(self):
        self.assertEqual(self.request("login", "POST", "password=x&password=y", self.form)[0], 400)
        for expected in [401, 401, 401, 401, 429]:
            code, headers, _ = self.request("login", "POST", "password=incorrect", self.form)
            self.assertEqual(code, expected)
        self.assertTrue(1 <= int(headers["Retry-After"]) <= 60)
        self.assertEqual(self.editor.login(self.password, "")[1], 429)
        self.editor.retry = time.monotonic() - 1
        self.login()

    def test_pages_login_expiry_logout(self):
        self.assertEqual(self.editor.server_address[0], "127.0.0.1")
        self.assertIn(b'name="password"', self.request("")[2])
        self.assertEqual(self.request("app.js")[0], 401)
        self.assertEqual(self.execute()[0], 401)
        self.assertEqual(self.request("login", "POST", "password=invalid", self.form)[0], 401)
        self.login()
        code, headers, page = self.request("")
        self.assertEqual(code, 200)
        self.assertIn(b'id="send"', page)
        self.assertIn("no-store", headers["Cache-Control"])
        self.assertIn("connect-src 'self'", headers["Content-Security-Policy"])
        self.assertEqual(self.request("app.js")[0], 200)
        self.assertEqual(self.request("server.py")[0], 404)
        with self.editor.lock:
            next(iter(self.editor.sessions.values()))["end"] = 0
        self.assertEqual(self.execute()[0], 401)
        self.login()
        self.assertEqual(self.request("logout", "POST", "", self.form)[0], 303)
        self.assertEqual(self.execute()[0], 401)

    def test_browser_boundary(self):
        self.login()
        self.assertEqual(self.request("", headers={"Host": "other.example"})[0], 403)
        for extra, status in [({"Origin": "https://other.example"}, 403), ({"Sec-Fetch-Site": "cross-site"}, 403),
                              ({"X-Rossi-API": ""}, 415), ({"Content-Type": "text/plain"}, 415)]:
            self.assertEqual(self.request("send", "POST", "{}", {**self.headers, **extra})[0], status)
        self.assertEqual(self.request("send", "POST", "{", self.headers)[0], 400)
        self.assertEqual(self.target.count, 0)

    def test_per_origin_trust_and_session(self):
        self.login()
        origin = self.target.origin
        self.assertEqual(self.execute(), (409, {"confirm": origin}))
        self.assertEqual(self.execute(approve=origin + "/path")[0], 409)
        self.assertEqual(self.target.count, 0)
        status, result = self.execute(approve=origin)
        self.assertEqual(status, 200)
        self.assertIsNone(json.loads(result["body"])["cookie"])
        self.assertEqual(self.execute(url=origin + "/other")[0], 200)
        self.assertEqual(self.execute(url=origin.replace("127.0.0.1", "localhost"))[0], 409)
        self.assertEqual(self.target.count, 2)
        self.login()
        self.assertEqual(self.execute()[0], 409)

    def test_demo_and_self_guard(self):
        self.login()
        demo = self.editor.origin + "/api/demo/orders"
        self.assertEqual(self.execute(url=demo + "?id=QA-0000")[1]["status"], 404)
        data = self.execute(url=demo, method="POST", body=json.dumps({"product": "컵", "qty": 2}))[1]
        self.assertEqual(data["status"], 201)
        self.assertEqual(json.loads(data["body"])["total"], 24000)
        status, result = self.execute(url=self.editor.origin + "/api/", approve=self.editor.origin)
        self.assertEqual(status, 400)
        self.assertIn("예제 경로", result["error"])

    def test_cancellation(self):
        self.login()
        origin = self.target.origin
        ident = secrets.token_hex(12)
        result = []
        worker = threading.Thread(target=lambda: result.append(self.execute(id=ident, approve=origin, url=origin + "/slow")))
        worker.start()
        self.assertTrue(self.target.received.wait(1))
        self.assertEqual(self.execute("cancel", id=ident), (200, {"cancelled": True}))
        worker.join(timeout=1)
        self.assertFalse(worker.is_alive())
        self.assertIn("취소", result[0][1]["error"])

    def test_curl_parse_never_sends(self):
        self.login()
        self.assertEqual(self.execute("curl", text=f"curl {self.target.origin}")[1]["method"], "GET")
        self.assertEqual(self.target.count, 0)


if __name__ == "__main__":
    unittest.main()
