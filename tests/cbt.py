"""Local HTTP integration. Only synthetic credentials and a temporary data directory."""
import base64
import hashlib
import hmac
import http.client
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import tempfile
import time
import unittest
import zipfile
from unittest.mock import patch
from urllib.parse import urlencode

spec = importlib.util.spec_from_file_location("access", "bin/cbt-access.py")
access = importlib.util.module_from_spec(spec)
spec.loader.exec_module(access)
ROUTE = access.ROUTE


class EditorBuildTests(unittest.TestCase):
    def test_dashboard_password_policy_and_legacy_config(self):
        code = r"""
            require 'bin/password-input.php';
            require 'app/auth.php';
            $value = bin2hex(random_bytes(8));
            $unicode = '한글과 공백을 함께 쓰는 테스트 문구';
            foreach ([str_repeat('한', 6), str_repeat('abcd', 5), $value . "\0"] as $bad) {
                if (rossi_new_password_error($bad) === null) exit(1);
            }
            if (rossi_new_password_error($value) || rossi_new_password_error($unicode)) exit(2);
            $legacy = bin2hex(random_bytes(6));
            $long = bin2hex(random_bytes(36));
            $hashes = rossi_password_hashes([
                'password_hash' => password_hash($legacy, PASSWORD_BCRYPT, ['cost'=>4]),
                'password_hashes' => [null, 'invalid', password_hash($long, PASSWORD_BCRYPT, ['cost'=>4])],
            ]);
            if (count($hashes) !== 2 || !rossi_password_matches($legacy, $hashes)
                || !rossi_password_matches($long, $hashes) || rossi_password_matches($long . 'x', $hashes)) exit(3);
            if (PASSWORD_DEFAULT === PASSWORD_BCRYPT && !rossi_new_password_error($long . 'x')) exit(4);
        """
        result = subprocess.run([os.environ.get("PHP_BIN", "php"), "-r", code], capture_output=True)
        self.assertEqual(result.returncode, 0)

    def test_simultaneous_requests_share_check_and_update(self):
        # Multiple independent PHP workers, a synthetic check and one local store.
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / "fixture.json"
            path.write_text(json.dumps({"failures": [int(time.time()) - 20] * 3}))
            code = """
                require 'app/attempts.php';
                $result = rossi_check_login($argv[1], true, static function () {
                    usleep(50000);
                    return false;
                });
                echo $result['status'];
            """
            workers = [subprocess.Popen([os.environ.get("PHP_BIN", "php"), "-r", code, str(path)],
                       stdout=subprocess.PIPE, stderr=subprocess.PIPE) for _ in range(8)]
            outcomes = [worker.communicate(timeout=10)[0] for worker in workers]
            self.assertTrue(all(worker.returncode == 0 for worker in workers))
            self.assertCountEqual(outcomes, [b"wrong"] + [b"blocked"] * 7)
            state = json.loads(path.read_text())
            self.assertEqual((state["count"], state["lockout_count"]), (5, 1))
            self.assertEqual(list(Path(root).glob("*.tmp")), [])

    def test_api_private_browser_editor(self):
        page = Path("tmp/cbt-api.html").read_text(encoding="utf-8")
        self.assertEqual(page.count('action="/cbt/api/"'), 1)
        self.assertEqual(page.count('name="csrf" value="@@CSRF@@"'), 1)
        for marker in ['data-mode="browser"', 'id="send"', 'id="share"', 'id="save"', 'id="bindings"',
                       'const ApiBrowser =', 'const ApiShare =', 'const ApiPortable =']:
            self.assertIn(marker, page)
        for marker in ['action="/cbt/automation/"', 'Rossi-API.zip', 'value="download"', 'const ApiLocal =',
                       '/api/demo/', 'X-Rossi-API', '<script src=', 'href="app.css"', '설치 안내']:
            self.assertNotIn(marker, page)
        scripts = re.findall(r'<script nonce="@@NONCE@@">(.*?)</script>', page, re.S)
        self.assertEqual(len(scripts), 1)
        for script in scripts:
            subprocess.run(["node", "--check", "-"], input=script, text=True, check=True)

    def test_inline_scripts_and_installer_syntax(self):
        page = Path("tmp/cbt-editor.html").read_text(encoding="utf-8")
        scripts = re.findall(r'<script nonce="@@NONCE@@">(.*?)</script>', page, re.S)
        self.assertTrue(any("RossiCBT.activate" in js for js in scripts))
        for script in scripts:
            subprocess.run(["node", "--check", "-"], input=script, text=True, check=True)
        for filename in ("dex.sh", "macos.command"):
            subprocess.run(["bash", "-n", "bin/cbt/setup/" + filename], check=True)
        # cmd.exe reads the downloaded batch file using the local code page.
        Path("bin/cbt/setup/windows.cmd").read_text(encoding="ascii")

    def test_private_screen_readers(self):
        page = Path("tmp/cbt-editor.html").read_text(encoding="utf-8")
        downloads = json.loads(re.search(r"const downloads = (\{.*?\});", page)[1])
        dex = base64.b64decode(downloads["dex"], validate=True)
        subprocess.run(["bash", "-n"], input=dex, check=True)
        self.assertIn(b"adb pair", dex)
        self.assertNotIn(b"nodejs", dex)
        with zipfile.ZipFile(io.BytesIO(base64.b64decode(downloads["desktop"], validate=True))) as archive:
            self.assertEqual(len(archive.namelist()), 12)
            reader = archive.read("Rossi-Screen/bridge.py")
            compile(reader, "bridge.py", "exec")
            self.assertIn(reader, dex)
            self.assertIn(b"function inspect", archive.read("Rossi-Screen/web-targets.js"))
            for target in ("Android", "iOS", "Chromium", "Firefox", "WebKit"):
                mac = archive.read("Rossi-Screen/macOS/" + target + ".command")
                win = archive.read("Rossi-Screen/Windows/" + target + ".cmd").decode("ascii")
                subprocess.run(["bash", "-n"], input=mac, check=True)
                self.assertIn("target='" + target.lower() + "'", mac.decode())
                self.assertIn('set "TARGET=' + target.lower() + '"\r\n', win)


class CbtTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        editor = Path("tmp/cbt-editor.html").read_bytes()
        cls.editor = editor
        cls.name = "cbt-" + hashlib.sha256(editor).hexdigest() + ".html"
        cls.secret = secrets.token_hex(24)
        cls.salt = secrets.token_hex(16)
        raw = hashlib.scrypt(cls.secret.encode(), salt=bytes.fromhex(cls.salt),
                             n=2**15, r=8, p=3, dklen=32, maxmem=67108864)
        cls.synthetic_dev = f"scrypt:{cls.salt}:{raw.hex()}".encode()
        cls.key = hmac.digest(raw, b"rossiuk.xyz/cbt/automation/v1", "sha256").hex()
        cls.registration = f"{secrets.token_hex(32)}:{cls.salt}:{cls.key}"
        cls.ticket = hashlib.sha256(cls.registration.encode()).hexdigest()
        cls.enroll_headers = {"X-Rossi-CBT-Enroll": cls.ticket}

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.web = self.root / "web"
        self.web.mkdir()
        shutil.copy("index.php", self.web)
        shutil.copytree("app", self.web / "app")
        (self.web / "static").mkdir()
        for name in ("tool-menu.js", "work-link-store.js", "work-links.js"):
            shutil.copy(Path("static") / name, self.web / "static")
        self.main_password = secrets.token_hex(16)
        self.set_dashboard_password(self.main_password)
        self.ticket_path = self.root / ("cbt-allow-" + self.ticket)
        self.candidate = self.root / ("cbt-request-" + self.ticket)
        self.live = self.root / "cbt-login"
        self.private(self.root / self.name, self.editor)
        php = os.environ.get("PHP_BIN", "php")
        self.process = subprocess.Popen(
            [php, "-S", "127.0.0.1:0", "-t", str(self.web), str(self.web / "index.php")],
            env={**os.environ, "ROSSI_TOOLS_SECURITY_DIR": str(self.root)}, stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE)
        self.addCleanup(self.stop)
        match = re.search(rb"127\.0\.0\.1:(\d+)", self.process.stderr.readline())
        self.assertIsNotNone(match)
        self.port = int(match[1])

    def stop(self):
        self.process.terminate()
        self.process.communicate(timeout=5)

    def private(self, file, data):
        file.write_bytes(data)
        file.chmod(0o600)

    def set_dashboard_password(self, password):
        # Persist a single hash just like the deployment. A new hash revokes old sessions.
        encoded = subprocess.run([os.environ.get("PHP_BIN", "php"), "-r",
            'echo password_hash(stream_get_contents(STDIN), PASSWORD_BCRYPT, ["cost"=>4]);'],
            input=password.encode(), capture_output=True, check=True).stdout
        self.private(self.root / "security.php", b"<?php return ['password_hash'=>'" + encoded + b"'];")

    def attempts(self, directory="attempts"):
        return self.root / directory / (hashlib.sha256(b"127.0.0.1").hexdigest() + ".json")

    def space_failures(self, directory="attempts"):
        # Simulate human pace without wall-clock sleeps or a test clock in production.
        path = self.attempts(directory)
        state = json.loads(path.read_text())
        state["failures"] = [at - 10 for at in state["failures"]]
        self.private(path, json.dumps(state).encode())

    def fetch(self, method="GET", body=None, headers=None, route=ROUTE):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=6)
        try:
            conn.request(method, route, None if body is None else urlencode(body),
                         {"Content-Type": "application/x-www-form-urlencoded", **(headers or {})})
            res = conn.getresponse()
            return res.status, res.headers, res.read()
        finally:
            conn.close()

    def setup_access(self):
        self.private(self.ticket_path, self.ticket.encode())
        self.assertEqual(self.fetch("HEAD", headers=self.enroll_headers)[0], 204)
        self.assertEqual(self.fetch("POST", {"registration": self.registration}, self.enroll_headers)[0], 204)
        self.assertFalse(self.ticket_path.exists())
        self.assertFalse(self.live.exists())
        self.assertEqual(self.candidate.stat().st_mode & 0o777, 0o600)
        self.assertNotIn(self.key.encode(), self.candidate.read_bytes())
        self.candidate.rename(self.live)

    def cookies(self, headers):
        return {"Cookie": headers["Set-Cookie"].split(";")[0]}

    def open_login(self):
        status, headers, page = self.fetch()
        self.assertEqual(status, 200)
        self.assertIn(b'id="cbt-login"', page)
        self.assertIn("로그인 후 24시간".encode(), page)
        self.assertNotIn(b'id="composer"', page)
        self.assertNotIn(b'id="setup-download"', page)
        self.assertNotIn(b'id="pick-device"', page)
        self.assertNotIn(b"Rossi-Screen", page)
        self.assertIn("connect-src 'none'", headers["Content-Security-Policy"])
        self.assertNotIn(b'winget install', page)
        self.assertNotIn(self.key.encode(), page)
        self.assertNotIn(b"@@", page)
        self.assertIn("frame-ancestors 'none'", headers["Content-Security-Policy"])
        self.assertIn("no-store", headers["Cache-Control"])
        self.assertIn("path=" + ROUTE, headers["Set-Cookie"])
        self.assertNotIn("max-age=", headers["Set-Cookie"].lower())
        return self.cookies(headers), access.csrf(page)

    def login(self):
        before, csrf = self.open_login()
        status, headers, _ = self.fetch("POST", {"action": "login", "csrf": csrf, "cbt_key": self.key}, before)
        self.assertEqual(status, 303)
        self.assertEqual(headers["Location"], ROUTE)
        self.assertIn("max-age=86400", headers["Set-Cookie"].lower())
        active = self.cookies(headers)
        self.assertNotEqual(before, active)
        self.assertIn(b'id="cbt-login"', self.fetch(headers=before)[2])
        status, headers, page = self.fetch(headers=active)
        self.assertEqual(status, 200)
        self.assertIn(b'id="composer"', page)
        self.assertIn(b'id="url-protocol"', page)
        self.assertIn(b'id="setup-download"', page)
        self.assertIn(b'id="pick-device"', page)
        self.assertIn(b'id="pick-web"', page)
        self.assertNotIn(b"@@", page)
        self.assertNotIn(self.key.encode(), page)
        self.assertEqual(headers["Content-Security-Policy"].split("connect-src ")[1],
                         "http://127.0.0.1:8914/rossi-screen/v1")
        access.check_automation_editor(page, headers)
        return active, access.csrf(page)

    def api(self, *args, **kwargs):
        return self.fetch(*args, route=access.API_ROUTE, **kwargs)

    def setup_api(self):
        page = Path("tmp/cbt-api.html").read_bytes()
        self.api_page = page
        self.api_path = self.root / ("cbt-api-" + hashlib.sha256(page).hexdigest() + ".html")
        self.private(self.api_path, page)
        folder = self.root / ".local/state/rossi-preview"
        folder.mkdir(mode=0o700, parents=True)
        self.private(folder / "api.auth", self.synthetic_dev)
        with patch.object(Path, "home", return_value=self.root), patch.object(access, "ROUTE", access.API_ROUTE):
            salt, self.api_key = access.dev_credential()
        self.assertFalse(self.key == self.api_key)
        registration = f"{secrets.token_hex(32)}:{salt}:{self.api_key}"
        ticket = hashlib.sha256(registration.encode()).hexdigest()
        headers = {"X-Rossi-CBT-Enroll": ticket}
        self.private(self.root / ("cbt-api-allow-" + ticket), ticket.encode())
        self.assertEqual(self.fetch("HEAD", headers=headers)[0], 404)
        self.assertEqual(self.api("HEAD", headers=headers)[0], 204)
        self.assertEqual(self.api("POST", {"registration": registration}, headers)[0], 204)
        self.assertEqual(self.api("HEAD", headers=headers)[0], 404)
        (self.root / ("cbt-api-request-" + ticket)).rename(self.root / "cbt-api-login")

    def api_login(self):
        status, headers, page = self.api()
        self.assertEqual(status, 200)
        self.assertIn(b'action="/cbt/api/"', page)
        self.assertNotIn(b'Rossi-API.zip', page)
        self.assertNotIn(b'data-mode="browser"', page)
        self.assertNotIn('실행판'.encode(), page)
        self.assertIn("connect-src 'none'", headers["Content-Security-Policy"])
        self.assertNotIn("X-Rossi-Workspace", headers)
        self.assertIn(b'rossiuk.xyz/cbt/api/v1', page)
        before = self.cookies(headers)
        status, headers, _ = self.api("POST", {"action": "login", "csrf": access.csrf(page),
                                           "cbt_key": self.api_key}, before)
        self.assertEqual(status, 303)
        self.assertEqual(headers["Location"], access.API_ROUTE)
        self.assertIn("path=/cbt/api/", headers["Set-Cookie"])
        self.assertIn("max-age=86400", headers["Set-Cookie"].lower())
        active = self.cookies(headers)
        self.assertNotEqual(before, active)
        self.assertTrue(active["Cookie"].startswith("ROSSIAPICBTSESSID="))
        status, headers, page = self.api(headers=active)
        self.assertEqual(status, 200)
        self.assertIn(b'data-mode="browser"', page)
        self.assertNotIn(b'@@NONCE@@', page)
        self.assertNotIn(b'id="composer"', page)
        access.check_api_editor(page, headers)
        return active, access.csrf(page)

    def test_ai_pages_require_independent_sessions_and_their_pinned_document(self):
        self.setup_api()
        self.setup_access()
        auto, _ = self.login()
        api, _ = self.api_login()
        self.assertEqual(self.fetch(route="/cbt/ai-other/")[0], 404)
        self.assertEqual(self.fetch(route="/cbt/ai-tc//")[0], 404)
        for name, parent, credential, cookie, marker, connect in [
                ("ai-tc", ROUTE, self.key, auto, b'id="ai-needs"', "'none'"),
                ("ai-api", access.API_ROUTE, self.api_key, api, b'id="send"', "'self' https: http:"),
                ("ai-automation", ROUTE, self.key, auto, b'id="composer"', "http://127.0.0.1:8914/rossi-screen/v1")]:
            route = f"/cbt/{name}/"
            gate = self.fetch(route=route[:-1])
            self.assertEqual((gate[0], gate[1]["Location"]), (303, route))
            self.assertEqual(self.fetch("HEAD", headers=self.enroll_headers, route=route)[0], 404)
            status, headers, page = self.fetch(headers=cookie, route=route)
            self.assertEqual(status, 200)
            self.assertIn(f'action="{route}"'.encode(), page)
            self.assertIn(f'rossiuk.xyz{parent}v1'.encode(), page)
            self.assertIn(f"rossi-{name}-cbt".encode(), page)
            self.assertIn("connect-src 'none'", headers["Content-Security-Policy"])
            self.assertNotIn(marker, page)
            # Renaming a sibling session cookie cannot authorize this route.
            before = self.cookies(headers)
            sibling = before["Cookie"].split("=")[0] + "=" + cookie["Cookie"].split("=")[1]
            self.assertIn(b'id="cbt-login"', self.fetch(headers={"Cookie": sibling}, route=route)[2])
            form = {"action": "login", "csrf": access.csrf(page), "cbt_key": credential}
            status, headers, _ = self.fetch("POST", form, before, route)
            self.assertEqual((status, headers["Location"]), (303, route))
            self.assertIn("path=" + route, headers["Set-Cookie"])
            self.assertIn("max-age=86400", headers["Set-Cookie"].lower())
            active = self.cookies(headers)
            self.assertNotEqual(before, active)
            self.assertEqual(self.fetch(headers=active, route=route)[0], 503)
            data = Path(f"tmp/cbt-{name}.html").read_bytes()
            path = self.root / f"cbt-{name}-{hashlib.sha256(data).hexdigest()}.html"
            self.private(path, data)
            status, headers, page = self.fetch(headers=active, route=route)
            self.assertEqual(status, 200)
            self.assertIn(marker, page)
            self.assertIn(f'action="{route}"'.encode(), page)
            self.assertNotIn(b"@@", page)
            self.assertEqual(headers["Content-Security-Policy"].split("connect-src ")[1], connect)
            self.assertEqual(headers.get("X-Rossi-Workspace"), "api" if name == "ai-api" else None)
            with patch.object(access, "ROUTE", route):
                self.assertEqual(access.credential_route(), parent)
                self.assertTrue(active["Cookie"].startswith(access.AI_COOKIES[route] + "="))
                if name == "ai-api":
                    access.check_api_editor(page, headers)
                else:
                    access.check_automation_editor(page, headers)
            self.assertEqual(self.fetch("POST", {"action": "logout"}, active, route)[0], 403)
            self.private(path, data[:-1])
            self.assertEqual(self.fetch("HEAD", headers=active, route=route)[0], 503)
            self.assertEqual(self.fetch("POST", {"action": "logout", "csrf": access.csrf(page)}, active, route)[0], 303)
            self.assertIn(b'id="cbt-login"', self.fetch(headers=active, route=route)[2])
            self.assertNotIn(b'id="cbt-login"', self.fetch(headers=cookie, route=parent)[2])

    def test_ai_pages_share_attempts_and_ip_bans_with_their_password_only(self):
        self.setup_api()
        self.setup_access()
        for routes, directory, other in [
                ([ROUTE, "/cbt/ai-tc/", "/cbt/ai-automation/"], "cbt-attempts", "/cbt/ai-api/"),
                ([access.API_ROUTE, "/cbt/ai-api/"], "cbt-api-attempts", "/")]:
            for i in range(4):
                route = routes[i % len(routes)]
                _, headers, page = self.fetch(route=route)
                if i == 3:
                    path = self.attempts(directory)
                    state = json.loads(path.read_text())
                    self.assertEqual(len(state["failures"]), 3)
                    state["failures"] = [int(time.time())] * 3
                    self.private(path, json.dumps(state).encode())
                form = {"action": "login", "csrf": access.csrf(page), "cbt_key": "0" * 64}
                status = self.fetch("POST", form, self.cookies(headers), route)[0]
                self.assertEqual(status, 401 if i < 3 else 403)
            for route in routes:
                self.assertEqual(self.fetch(route=route)[0], 403)
            self.assertEqual(self.fetch(route=other)[0], 200)

    def test_api_authentication_browser_only_and_logout(self):
        self.assertEqual(self.api()[0], 503)
        self.setup_api()
        self.assertEqual(self.fetch(route="/cbt/api")[1]["Location"], access.API_ROUTE)
        _, headers, page = self.api()
        form = {"action": "download", "csrf": access.csrf(page)}
        self.assertEqual(self.api("POST", form, self.cookies(headers))[0], 403)
        active, csrf = self.api_login()
        self.assertEqual(self.api("POST", form, active)[0], 403)
        form["csrf"] = csrf
        self.assertEqual(self.api("POST", form, {**active, "Origin": "https://other.test"})[0], 403)
        self.assertEqual(self.api("POST", form, active)[0], 403)
        status, headers, data = self.api("HEAD", headers=active)
        self.assertEqual(status, 200)
        self.assertEqual(headers["X-Rossi-Workspace"], "api")
        self.assertIn("no-store", headers["Cache-Control"])
        self.assertEqual(data, b"")
        self.assertNotIn("Set-Cookie", headers)
        self.assertEqual(self.api("POST", {"action": "logout", "csrf": csrf}, active)[0], 303)
        self.assertEqual(self.api("POST", form, active)[0], 403)
        self.assertNotIn("X-Rossi-Workspace", self.api("HEAD", headers=active)[1])
        self.assertIn(b'id="cbt-login"', self.api(headers=active)[2])

    def test_api_does_not_share_password_attempts_or_sessions_with_automation(self):
        self.setup_access()
        self.setup_api()
        auto, auto_csrf = self.login()
        _, headers, page = self.api(headers=auto)
        self.assertIn(b'id="cbt-login"', page)
        self.assertEqual(self.api("POST", {"action": "login", "csrf": access.csrf(page),
                                           "cbt_key": self.key}, self.cookies(headers))[0], 401)
        self.assertFalse(list((self.root / "cbt-attempts").glob("*.json")))
        api, _ = self.api_login()
        self.assertIn(b'id="cbt-login"', self.fetch(headers=api)[2])
        self.assertIn(b'PRIVATE ACCESS', self.fetch(headers=api, route="/")[2])
        self.assertEqual(self.fetch("POST", {"action": "download", "csrf": auto_csrf}, auto)[0], 403)
        self.assertIn(b'id="composer"', self.fetch(headers=auto)[2])

    def test_api_expiry_and_tampered_artifacts_fail_closed(self):
        self.setup_api()
        active, _ = self.api_login()
        self.api_path.chmod(0o644)
        self.assertEqual(self.api(headers=active)[0], 503)
        self.private(self.api_path, self.api_page[:-1])
        status, headers, _ = self.api("HEAD", headers=active)
        self.assertEqual(status, 503)
        self.assertNotIn("X-Rossi-Workspace", headers)
        self.assertIn("connect-src 'none'", headers["Content-Security-Policy"])
        self.private(self.api_path, self.api_page)
        path = self.root / "cbt-api-sessions" / ("sess_" + active["Cookie"].split("=")[1])
        path.write_bytes(re.sub(rb"expires\|i:\d+;", b"expires|i:1;", path.read_bytes()))
        self.assertEqual(self.api("HEAD", headers=active)[0], 303)
        self.assertIn(b'id="cbt-login"', self.api(headers=active)[2])

    def test_one_day_absolute_expiry_survives_reopening_without_extension(self):
        self.setup_access()
        started = int(time.time())
        active, _ = self.login()
        path = self.root / "cbt-sessions" / ("sess_" + active["Cookie"].split("=")[1])
        record = path.read_bytes()
        deadline = int(re.search(rb"expires\|i:(\d+);", record)[1])
        self.assertGreaterEqual(deadline, started + 86400)
        self.assertLessEqual(deadline, int(time.time()) + 86400)
        # Model a return visit in the last ten minutes without waiting a day.
        near_end = int(time.time()) + 600
        path.write_bytes(re.sub(rb"expires\|i:\d+;", f"expires|i:{near_end};".encode(), record))
        status, headers, page = self.fetch(headers=active)
        self.assertEqual(status, 200)
        self.assertIsNone(headers.get("Set-Cookie"))
        ttl = int(re.search(rb"Number\('(\d+)'\) \* 1000", page)[1])
        self.assertTrue(590 <= ttl <= 600)
        self.assertIn(f"expires|i:{near_end};".encode(), path.read_bytes())
        path.write_bytes(re.sub(rb"expires\|i:\d+;", f"expires|i:{int(time.time())};".encode(), record))
        self.assertEqual(self.fetch(headers=active)[0], 303)
        self.assertIn(b'id="cbt-login"', self.fetch(headers=active)[2])

    def test_credential_helper_uses_only_initialized_private_dev_state(self):
        folder = self.root / ".local/state/rossi-preview"
        folder.mkdir(mode=0o700, parents=True)
        file = folder / "automation.auth"
        with patch.object(Path, "home", return_value=self.root):
            self.private(file, self.synthetic_dev)
            self.assertEqual(access.dev_credential(), (self.salt, self.key))
            file.chmod(0o644)
            with self.assertRaises(SystemExit):
                access.dev_credential()
            self.private(file, secrets.token_urlsafe(18).encode())
            with self.assertRaises(SystemExit):
                access.dev_credential()

    def test_no_provisioning_without_live_approval_or_on_replay(self):
        self.assertEqual(self.fetch()[0], 503)
        status, headers, _ = self.fetch(route=ROUTE.rstrip("/"))
        self.assertEqual(status, 303)
        self.assertEqual(headers["Location"], ROUTE)
        post = lambda: self.fetch("POST", {"registration": self.registration}, self.enroll_headers)[0]
        self.assertEqual(post(), 404)
        self.private(self.ticket_path, self.ticket.encode())
        old = time.time() - 360
        os.utime(self.ticket_path, (old, old))
        self.assertEqual(post(), 404)
        self.private(self.ticket_path, self.ticket.encode())
        self.assertEqual(self.fetch("POST", {"registration": self.registration[:-1] + "x"}, self.enroll_headers)[0], 403)
        self.assertFalse(self.candidate.exists())
        self.setup_access()
        self.assertEqual(post(), 404)
        self.assertFalse(self.candidate.exists())

    def test_wrong_password_csrf_lockout_and_dashboard_isolation(self):
        self.setup_access()
        cookies, csrf = self.open_login()
        fields = {"action": "login", "csrf": "stale", "cbt_key": self.key}
        self.assertEqual(self.fetch("POST", fields, cookies)[0], 403)
        fields["csrf"] = csrf
        self.assertEqual(self.fetch("POST", fields, {**cookies, "Origin": "https://other.test"})[0], 403)
        self.assertEqual(self.fetch("POST", fields, {**cookies, "Origin": "null",
                         "Sec-Fetch-Site": "cross-site"})[0], 403)
        fields["cbt_key"] = "0" * 64
        for status in [401, 401, 401, 401, 429]:
            self.assertEqual(self.fetch("POST", fields, cookies)[0], status)
            self.space_failures("cbt-attempts")
        fields["cbt_key"] = self.key
        self.assertEqual(self.fetch("POST", fields, cookies)[0], 429)
        self.assertEqual(self.fetch(route="/")[0], 200)
        self.assertEqual(list((self.root / "attempts").glob("*.json")), [])

    def dashboard_form(self):
        code, headers, page = self.fetch(route="/")
        self.assertEqual(code, 200)
        return self.cookies(headers), {"action": "login", "csrf": access.csrf(page), "password": self.main_password}

    def tool_setup(self):
        self.setup_access()
        self.setup_api()
        self.tool_files = {}
        for slug in ("api", "automation"):
            data = Path(f"tmp/tool-{slug}.html").read_bytes()
            path = self.root / f"tool-{slug}-{hashlib.sha256(data).hexdigest()}.html"
            self.private(path, data)
            self.tool_files[slug] = path
            self.assertNotIn(b"/cbt/", data)
            self.assertIn(f'action="/tools/{slug}/"'.encode(), data)
            self.assertIn(b'name="action" value="tool-logout"', data)
            self.assertIn(f"rossi-tool-{slug}".encode(), data)
        data = self.tool_files["automation"].read_text()
        downloads = json.loads(re.search(r"const downloads = (\{.*?\});", data)[1])
        dex = base64.b64decode(downloads["dex"])
        with zipfile.ZipFile(io.BytesIO(base64.b64decode(downloads["desktop"]))) as archive:
            reader = archive.read("Rossi-Screen/bridge.py")
            self.assertIn(b"https://rossiuk.xyz/tools/automation/", reader)
            self.assertIn(reader, dex)
            self.assertNotIn(b"/cbt/", dex)

    def site_login(self, route):
        status, headers, page = self.fetch(route=route)
        self.assertEqual(status, 200)
        self.assertIn(b'PRIVATE ACCESS', page)
        self.assertIn(b'data-tool-login="site"', page)
        self.assertNotIn(b'data-salt=', page)
        self.assertNotIn(b'tool-options', page.split(b'</head>')[-1])
        self.assertNotIn("X-Rossi-Workspace", headers)
        fields = {"action": "login", "csrf": access.csrf(page), "password": self.main_password}
        code, headers, _ = self.fetch("POST", fields, self.cookies(headers), route)
        self.assertEqual((code, headers["Location"]), (303, route))
        return self.cookies(headers)

    def tool_login(self, site, slug):
        route = f"/tools/{slug}/"
        status, headers, page = self.fetch(headers=site, route=route)
        self.assertEqual(status, 200)
        self.assertIn(b'connect-src \'none\'', headers["Content-Security-Policy"].encode())
        self.assertIn(b'name="action" value="tool-login"', page)
        self.assertIn(f"rossiuk.xyz/cbt/{slug}/v1".encode(), page)
        self.assertNotIn(b'id="composer"', page)
        self.assertNotIn(b'id="send"', page)
        self.assertNotIn("X-Rossi-Workspace", headers)
        fields = {"action": "tool-login", "csrf": access.csrf(page),
                  "cbt_key": self.api_key if slug == "api" else self.key}
        status, headers, _ = self.fetch("POST", fields, site, route)
        self.assertEqual((status, headers["Location"]), (303, route))
        active = self.cookies(headers)
        self.assertNotEqual(site, active)
        self.assertIn(b"PRIVATE ACCESS", self.fetch(headers=site, route=route)[2])
        status, headers, editor = self.fetch(headers=active, route=route)
        self.assertEqual(status, 200)
        self.assertIn(b'id="send"' if slug == 'api' else b'id="composer"', editor)
        self.assertNotIn(b'@@', editor)
        self.assertEqual(headers["X-Frame-Options"], "DENY")
        self.assertIn('no-store', headers["Cache-Control"])
        self.assertEqual(headers["Content-Security-Policy"].split("connect-src ")[1],
                         "'self' https: http:" if slug == "api" else "http://127.0.0.1:8914/rossi-screen/v1")
        return active, access.csrf(editor)

    def test_production_site_then_per_tool_password_and_revocation(self):
        self.tool_setup()
        auto, api = "/tools/automation/", "/tools/api/"
        cbt, _ = self.api_login()
        self.assertIn(b'PRIVATE ACCESS', self.fetch(headers=cbt, route=api)[2])
        self.assertEqual(self.fetch(route=api[:-1])[1]["Location"], api)
        site = self.site_login(api)
        home = self.fetch(headers=site, route="/")[2]
        menu = home.split(b'<details class="tool-menu">')[1].split(b'</details>')[0]
        self.assertEqual(menu.count(b'<a '), 2)
        self.assertIn(b'href="/tools/api/"', menu)
        self.assertIn(b'href="/tools/automation/"', menu)
        self.assertNotIn(b'/cbt/', home)
        self.assertIn(b'tool-login', self.fetch(headers={"Cookie": site["Cookie"] + "; " + cbt["Cookie"]}, route=api)[2])
        self.assertEqual(self.fetch(headers=site, route="/?tool=api")[0], 404)
        self.assertEqual(self.fetch(headers=site, route=auto + "?panel=1")[0], 404)
        self.assertEqual(self.fetch("HEAD", headers={**site, **self.enroll_headers}, route=api)[0], 404)
        # Dashboard and tool CSRF tokens are independent.
        bad = {"action": "tool-login", "csrf": access.csrf(home), "cbt_key": self.api_key}
        self.assertEqual(self.fetch("POST", bad, site, api)[0], 403)
        site, api_token = self.tool_login(site, "api")
        self.assertEqual(self.fetch("HEAD", headers=site, route=api)[1]["X-Rossi-Workspace"], "api")
        self.assertIn(b'tool-login', self.fetch(headers=site, route=auto)[2])
        site, auto_token = self.tool_login(site, "automation")
        self.assertIn(b'id="send"', self.fetch(headers=site, route=api)[2])
        self.assertEqual(self.fetch("POST", {"action": "tool-logout", "csrf": api_token}, site, auto)[0], 403)
        self.assertEqual(self.fetch("POST", {"action": "tool-logout", "csrf": auto_token}, site, auto)[0], 303)
        self.assertIn(b'tool-login', self.fetch(headers=site, route=auto)[2])
        self.assertIn(b'id="send"', self.fetch(headers=site, route=api)[2])
        self.assertEqual(self.fetch("POST", {"action": "logout", "csrf": access.csrf(home)}, site, "/")[0], 303)
        for route in (auto, api):
            self.assertIn(b'PRIVATE ACCESS', self.fetch(headers=site, route=route)[2])
        fresh = self.site_login(api)
        self.assertIn(b'tool-login', self.fetch(headers=fresh, route=api)[2])
        self.assertIn(b'id="send"', self.api(headers=cbt)[2])

    def test_production_shares_only_its_cbt_counter_and_rechecks_files_and_password(self):
        self.tool_setup()
        route = "/tools/automation/"
        site = self.site_login(route)
        token = access.csrf(self.fetch(headers=site, route=route)[2])
        wrong = {"action": "tool-login", "csrf": token, "cbt_key": self.api_key}
        self.assertEqual(self.fetch("POST", wrong, site, route)[0], 401)
        self.assertEqual(json.loads(self.attempts("cbt-attempts").read_text())["count"], 1)
        self.assertFalse(self.attempts("cbt-api-attempts").exists())
        site, _ = self.tool_login(site, "automation")
        private = self.tool_files["automation"]
        private.chmod(0o644)
        self.assertEqual(self.fetch(headers=site, route=route)[0], 503)
        private.chmod(0o600)
        self.private(self.live, b"e" * 64 + self.live.read_bytes()[64:])
        self.assertEqual(self.fetch(headers=site, route=route)[0], 303)
        self.assertIn(b'tool-login', self.fetch(headers=site, route=route)[2])
        self.assertIn(b'PRIVATE UTILITY DASHBOARD', self.fetch(headers=site, route="/")[2])
        self.set_dashboard_password(secrets.token_hex(18))
        self.assertIn(b'PRIVATE ACCESS', self.fetch(headers=site, route=route)[2])

    def test_dashboard_human_threshold_retry_and_success_keeps_strikes(self):
        cookies, form = self.dashboard_form()
        path = self.attempts()
        for attempt in range(1, 6):
            code, headers, _ = self.fetch("POST", {**form, "password": "incorrect"}, cookies, "/")
            self.assertEqual(code, 401 if attempt < 5 else 429)
            self.space_failures()
        self.assertEqual(int(headers["Retry-After"]), 1800)
        before = json.loads(path.read_text())
        self.assertEqual((before["reason"], before["lockout_count"]), ("password", 1))
        self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.fetch("POST", form, {**cookies, "X-Forwarded-For": "192.0.2.7"}, "/")[0], 429)
        self.assertEqual(json.loads(path.read_text()), before)
        # Model the end of the pause, preserving the previous lockout.
        before["blocked_until"] = int(time.time()) - 1
        before["lockouts"][0] -= 1801
        before["failures"] = [t - 1801 for t in before["failures"]]
        self.private(path, json.dumps(before).encode())
        self.assertIn(b"5 / 5", self.fetch(headers=cookies, route="/")[2])
        self.assertEqual(self.fetch("POST", form, cookies, "/")[0], 303)
        state = json.loads(path.read_text())
        self.assertEqual((state["count"], state["lockout_count"]), (0, 1))

    def test_burst_lockout_is_separate_and_admin_unblocks_only_selected_profile(self):
        self.setup_api()
        self.setup_access()
        active, download_token = self.api_login()
        dashboard, form = self.dashboard_form()
        _, headers, page = self.api()
        api = self.cookies(headers)
        keyform = {"action": "login", "csrf": access.csrf(page), "cbt_key": self.api_key}
        for route, directory, cookies, body in (
            ("/", "attempts", dashboard, {**form, "password": "incorrect"}),
            (access.API_ROUTE, "cbt-api-attempts", api, {**keyform, "cbt_key": "0" * 64}),
        ):
            path = self.attempts(directory)
            for _ in range(3):
                self.assertEqual(self.fetch("POST", body, cookies, route)[0], 401)
            # Make the clock deterministic even on slow test runners.
            state = json.loads(path.read_text())
            state["failures"] = [int(time.time())] * 3
            self.private(path, json.dumps(state).encode())
            status, headers, _ = self.fetch("POST", body, cookies, route)
            self.assertEqual((status, headers.get("Retry-After")), (403, None))
            state = json.loads(path.read_text())
            self.assertEqual(state["reason"], "burst")
            self.assertTrue(state["permanently_blocked"])
            # Even after the 7-day strike window expires, a permanent ban must survive.
            state["failures"] = []
            state["lockouts"] = [int(time.time()) - 8 * 86400]
            state["updated_at"] = state["lockouts"][0]
            self.private(path, json.dumps(state).encode())
            status, headers, page = self.fetch(route=route)
            self.assertEqual(status, 403)
            self.assertIsNone(headers.get("Set-Cookie"))
            self.assertIn("영구 차단".encode(), page)
            self.assertNotIn(b'type="password"', page)
        self.assertEqual(self.api("POST", keyform, api)[0], 403)
        self.assertEqual(self.api(headers=active)[0], 403)
        self.assertEqual(self.api("POST", {"action": "download", "csrf": download_token}, active)[0], 403)
        self.assertEqual(self.fetch()[0], 200)
        self.assertEqual(self.fetch(route="/")[0], 403)
        subprocess.run([os.environ.get("PHP_BIN", "php"), "bin/unblock-ip.php", "127.0.0.1", "api"],
                       env={**os.environ, "ROSSI_TOOLS_SECURITY_DIR": str(self.root)}, check=True,
                       capture_output=True)
        self.assertEqual(self.api("POST", keyform, api)[0], 303)
        self.assertEqual(self.fetch(route="/")[0], 403)

    def test_invalid_login_requests_limited_without_charging_password_errors(self):
        self.setup_api()
        for route, directory in (("/", "attempts"), (access.API_ROUTE, "cbt-api-attempts")):
            path = self.attempts(directory)
            invalid = {"action": "login", "csrf": "expired"}
            # Another website cannot create a lockout using the user's browser.
            for headers in ({"Origin": "https://other.test"}, {"Sec-Fetch-Site": "cross-site"}):
                self.assertEqual(self.fetch("POST", invalid, headers, route)[0], 403)
            self.assertFalse(path.exists())
            for _ in range(9):
                self.assertEqual(self.fetch("POST", invalid, route=route)[0], 403)
            self.assertEqual(json.loads(path.read_text())["count"], 0)
            self.assertEqual(self.fetch("POST", invalid, route=route)[0], 403)
            self.assertEqual(json.loads(path.read_text())["reason"], "invalid")
            self.assertTrue(json.loads(path.read_text())["permanently_blocked"])
            self.assertEqual(self.fetch(route=route)[0], 403)
            self.assertNotIn(b"expired", path.read_bytes())

    def test_legacy_record_rolling_week_and_expired_strike(self):
        cookies, form = self.dashboard_form()
        path = self.attempts()
        now = int(time.time())
        previous = {"count": 4, "window_started": now - 30, "lockout_count": 2,
                    "lockout_window_started": now - 10000}
        self.private(path, json.dumps(previous).encode())
        wrong = {**form, "password": "incorrect"}
        self.assertEqual(self.fetch("POST", wrong, cookies, "/")[0], 403)
        self.assertTrue(json.loads(path.read_text())["permanently_blocked"])
        self.assertEqual(self.fetch("POST", form, cookies, "/")[0], 403)
        previous["lockouts"] = [now - 604801, now - 5000]
        self.private(path, json.dumps(previous).encode())
        self.assertEqual(self.fetch("POST", wrong, cookies, "/")[0], 429)
        self.assertEqual(json.loads(path.read_text())["lockout_count"], 2)

    def test_dashboard_password_change_revokes_old_session_and_ignores_invalid_input(self):
        cookies, form = self.dashboard_form()
        for key, val in (("password[]", "bad"), ("password", self.main_password + "\x00")):
            body = {"action": "login", "csrf": form["csrf"], key: val}
            self.assertEqual(self.fetch("POST", body, cookies, "/")[0], 403)
        status, headers, _ = self.fetch("POST", form, cookies, "/")
        self.assertEqual(status, 303)
        active = self.cookies(headers)
        self.assertTrue(active != cookies)
        self.assertIn(b"PRIVATE UTILITY DASHBOARD", self.fetch(headers=active, route="/")[2])
        self.set_dashboard_password(secrets.token_hex(16))
        self.assertIn(b"PRIVATE ACCESS", self.fetch(headers=active, route="/")[2])
        self.assertIn(b"PRIVATE ACCESS", self.fetch(headers=cookies, route="/")[2])

    def test_corrupted_state_cannot_disable_login_limits(self):
        cookies, form = self.dashboard_form()
        path = self.attempts()
        self.private(path, b"{")
        self.assertEqual(self.fetch("POST", form, cookies, "/")[0], 503)
        self.assertEqual(path.read_bytes(), b"{")

    def test_dashboard_permanent_block_protects_active_session_and_retains_probe_count(self):
        cookies, form = self.dashboard_form()
        path = self.attempts()
        self.private(path, json.dumps({"probe_count": 1, "probe_window_started": int(time.time())}).encode())
        code, headers, _ = self.fetch("POST", form, cookies, "/")
        self.assertEqual(code, 303)
        self.assertEqual(json.loads(path.read_text())["probe_count"], 1)
        code = """require 'app/attempts.php'; rossi_record_probe($argv[1], time());"""
        subprocess.run([os.environ.get("PHP_BIN", "php"), "-r", code, str(path)], check=True)
        self.assertTrue(json.loads(path.read_text())["permanently_blocked"])
        self.assertEqual(self.fetch(headers=self.cookies(headers), route="/")[0], 403)
        self.assertEqual(self.fetch(route="/?tool=split")[0], 403)

    def test_sessions_never_grant_the_other_role_and_logout_invalidates(self):
        self.setup_access()
        active, token = self.login()
        status, headers, page = self.fetch(headers=active, route="/")
        self.assertEqual(status, 200)
        self.assertIn(b"PRIVATE ACCESS", page)
        # Even re-labelling a valid cookie cannot cross the session storage boundary.
        forged = {"Cookie": active["Cookie"].replace("ROSSICBT", "ROSSITOOLS")}
        self.assertIn(b"PRIVATE ACCESS", self.fetch(headers=forged, route="/")[2])
        fields = {"action": "login", "csrf": access.csrf(page), "password": self.main_password}
        status, headers, _ = self.fetch("POST", fields, self.cookies(headers), "/")
        self.assertEqual(status, 303)
        main = self.cookies(headers)
        self.assertIn(b"PRIVATE UTILITY DASHBOARD", self.fetch(headers=main, route="/")[2])
        for suffix in ["", "?panel=1", "?tool=split"]:
            self.assertIn(b'id="cbt-login"', self.fetch(headers=main, route=ROUTE + suffix)[2])
        self.assertEqual(self.fetch(headers=main, route="/?tool=automation")[0], 404)
        self.assertEqual(self.fetch("POST", {"action": "logout", "csrf": "expired"}, active)[0], 403)
        self.assertEqual(self.fetch("POST", {"action": "logout", "csrf": token}, active)[0], 303)
        self.assertIn(b'id="cbt-login"', self.fetch(headers=active)[2])
        self.assertIn(b"PRIVATE UTILITY DASHBOARD", self.fetch(headers=main, route="/")[2])

    def test_private_permissions_digest_rotation_and_expiry_fail_closed(self):
        self.setup_access()
        active, _ = self.login()
        editor = self.root / self.name
        editor.chmod(0o644)
        self.assertEqual(self.fetch(headers=active)[0], 503)
        self.private(editor, self.editor + b"tampered")
        self.assertEqual(self.fetch(headers=active)[0], 503)
        self.private(editor, self.editor)
        self.live.chmod(0o640)
        self.assertEqual(self.fetch(headers=active)[0], 503)
        self.private(self.live, b"f" * 64 + self.live.read_bytes()[64:])
        self.assertEqual(self.fetch(headers=active)[0], 303)
        self.assertIn(b'id="cbt-login"', self.fetch(headers=active)[2])
        active, _ = self.login()
        path = self.root / "cbt-sessions" / ("sess_" + active["Cookie"].split("=")[1])
        path.write_bytes(re.sub(rb"expires\|i:\d+;", b"expires|i:1;", path.read_bytes()))
        self.assertEqual(self.fetch(headers=active)[0], 303)
        self.assertIn(b'id="cbt-login"', self.fetch(headers=active)[2])


if __name__ == "__main__":
    unittest.main()
