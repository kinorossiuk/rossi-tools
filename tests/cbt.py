"""Local HTTP integration. Only synthetic credentials and a temporary data directory."""
import hashlib
import hmac
import http.client
import importlib.util
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import tempfile
import time
import unittest
from unittest.mock import patch
from urllib.parse import urlencode

spec = importlib.util.spec_from_file_location("access", "bin/cbt-access.py")
access = importlib.util.module_from_spec(spec)
spec.loader.exec_module(access)
ROUTE = access.ROUTE


class EditorBuildTests(unittest.TestCase):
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
        self.main_password = secrets.token_hex(16)
        (self.root / "security.php").write_text(
            "<?php return ['password_hash'=>password_hash('" + self.main_password + "', PASSWORD_BCRYPT, ['cost'=>4])];")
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
        self.assertNotIn(b"@@", page)
        self.assertNotIn(self.key.encode(), page)
        self.assertIn("connect-src 'none'", headers["Content-Security-Policy"])
        return active, access.csrf(page)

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
        fields["cbt_key"] = self.key
        self.assertEqual(self.fetch("POST", fields, cookies)[0], 429)
        self.assertEqual(self.fetch(route="/")[0], 200)
        self.assertEqual(list((self.root / "attempts").glob("*.json")), [])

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
