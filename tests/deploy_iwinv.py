"""Offline tests for the deploy workflow. No production credentials or SSH required."""

import hashlib
from http.client import HTTPMessage
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch
import zipfile

spec = importlib.util.spec_from_file_location("deploy", "bin/deploy_iwinv.py")
deploy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(deploy)


def page(body):
    response = Mock(status=200, headers=HTTPMessage())
    response.headers["Content-Security-Policy"] = "frame-ancestors 'none'; frame-src 'none'; connect-src 'none'"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Cache-Control"] = "no-store"
    response.read.return_value = body
    return response


class HttpsTests(unittest.TestCase):
    def test_production_tools_must_show_dashboard_gate_before_tool_login(self):
        login = b'ROSSI TOOLS / PRIVATE ACCESS <input type="password">'
        form = login + b'<form data-tool-login="site">'
        with patch.object(deploy.http.client, "HTTPSConnection") as create:
            conn = create.return_value
            conn.getresponse.side_effect = [page(login)] * 3 + [page(form), page(form)]
            deploy.verify_https({}, cbt=False, locked=True)
            self.assertEqual([call.args[1] for call in conn.request.call_args_list][-2:],
                             ["/tools/automation/", "/tools/api/"])
        for body in [login, form + b' data-salt="unexpected"', form + b'<button id="send">',
                     form + b'id="composer"', form + b'class="tool-menu"']:
            conn = Mock()
            conn.getresponse.return_value = page(body)
            with self.assertRaisesRegex(deploy.StopDeployment, "운영 로그인"):
                deploy.check_login(conn, "/tools/api/", True)

    def test_preflight_and_release_reuse_tls_and_retry_the_interrupted_path(self):
        login = page(b'ROSSI TOOLS / PRIVATE ACCESS <input type="password">')
        gate = page(b'<form id="cbt-login"><input type="password"></form>')
        for after in (False, True):
            with patch.object(deploy.http.client, "HTTPSConnection") as create, patch.object(deploy.time, "sleep"):
                conn = create.return_value
                conn.getresponse.side_effect = [login, TimeoutError(), login, login, gate]
                deploy.verify_https({}, cbt=True, after=after)
            create.assert_called_once_with(deploy.SITE, timeout=20)
            self.assertEqual([call.args[1] for call in conn.request.call_args_list],
                             ["/", "/tools/split/", "/tools/split/", "/tools/json/?panel=1", "/cbt/automation/"])
            self.assertEqual(conn.close.call_count, 2)

    def test_login_protection_and_file_integrity_still_required(self):
        login = page(b'ROSSI TOOLS / PRIVATE ACCESS <input type="password">')
        conn = Mock()
        conn.getresponse.side_effect = [login, login, login, page(b"mismatch")]
        with self.assertRaisesRegex(deploy.StopDeployment, "파일 불일치"):
            deploy.verify_site(conn, {"static/app.js": b"original"}, True)
        conn.getresponse.side_effect = [page(b'<form id="cbt-login"><input type="password"><form id="composer">')]
        with self.assertRaisesRegex(deploy.StopDeployment, "로그인 보호"):
            deploy.check_cbt_login(conn)


class LocalSFTP:
    def __init__(self, root):
        self.root = root
        self.moved = []

    def path(self, path):
        return self.root / str(path).removeprefix("/")

    def lstat(self, path):
        return self.path(path).lstat()

    def open(self, path, mode):
        return self.path(path).open("xb" if mode == "wx" else mode)

    def remove(self, path):
        self.path(path).unlink()

    def mkdir(self, path, mode):
        self.path(path).mkdir(mode=mode)

    def chmod(self, path, mode):
        self.path(path).chmod(mode)

    def rename(self, source, dest):
        if self.path(dest).exists():
            raise FileExistsError
        self.posix_rename(source, dest)

    def posix_rename(self, source, dest):
        self.path(source).replace(self.path(dest))
        self.moved.append(dest)


class DeployTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.sftp = LocalSFTP(Path(temp.name))
        self.stage = deploy.PRIVATE / "backup-test"
        self.old = {"index.php": b"old", "app/auth.php": b"auth", "static/keep.js": b"keep"}
        self.new = {**self.old, "index.php": b"new", "app/auth.php": b"auth2", "static/add.js": b"add"}
        for name, data in self.old.items():
            path = self.sftp.path(deploy.PUBLIC / name)
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
            path.chmod(0o644)
        private = self.sftp.path(deploy.PRIVATE)
        private.mkdir(mode=0o700)
        (private / ".htaccess").write_bytes(Path("bin/protected-storage.htaccess").read_bytes())
        (private / ".htaccess").chmod(0o600)
        (private / "security.php").write_bytes(b"untouched")
        verify = patch.object(deploy, "verify_site")
        self.verify = verify.start()
        self.addCleanup(verify.stop)

    def publish(self):
        return deploy.publish(self.sftp, self.old, self.new, self.stage, ["old", "new"])

    def assert_original(self):
        for name, data in self.old.items():
            self.assertEqual(self.sftp.path(deploy.PUBLIC / name).read_bytes(), data)
        self.assertFalse(self.sftp.path(deploy.PUBLIC / "static/add.js").exists())

    def test_publish_backups_and_idempotent_retry(self):
        self.publish()
        self.assertTrue(deploy.audit(self.sftp, self.old, self.new))
        self.assertEqual(self.sftp.moved[-1], "/public_html/index.php")
        self.assertEqual(len(self.sftp.moved), 3)
        stage = self.sftp.path(self.stage)
        manifest = json.loads((stage / "manifest.json").read_text())
        for name in ("index.php", "app/auth.php"):
            backup = stage / manifest["files"][name]["backup"]
            self.assertEqual(backup.read_bytes(), self.old[name])
            self.assertEqual(backup.stat().st_mode & 0o777, 0o600)
        self.assertIsNone(manifest["files"]["static/add.js"]["backup"])
        self.assertEqual((stage.parent / "security.php").read_bytes(), b"untouched")
        self.publish()
        self.assertEqual(len(self.sftp.moved), 3)
        self.assertEqual(self.verify.call_count, 2)

    def test_failed_https_rolls_back_changed_and_added_files(self):
        self.verify.side_effect = TimeoutError("non-public detail")
        with self.assertRaisesRegex(deploy.StopDeployment, "HTTPS 검증, TimeoutError.*원본 복구") as error:
            self.publish()
        self.assertNotIn("non-public detail", str(error.exception))
        self.assert_original()

    def test_sftp_verification_timeout_restores_without_repeating_writes(self):
        with patch.object(deploy, "audit", side_effect=[False, TimeoutError("non-public detail")]):
            with self.assertRaisesRegex(deploy.StopDeployment, "SFTP 교체 후 대조, TimeoutError.*원본 복구") as error:
                self.publish()
        self.assertNotIn("non-public detail", str(error.exception))
        self.verify.assert_not_called()
        self.assertEqual(self.sftp.moved.count("/public_html/static/add.js"), 1)
        self.assert_original()

    def test_large_file_without_prefetch_is_compared_to_the_last_byte(self):
        name = "static/keep.js"
        path = self.sftp.path(deploy.PUBLIC / name)
        # Larger than 64 SFTP requests, with a change in the final block.
        content = b"X" * (65 * 32768)
        self.old[name] = content + b"1"
        self.new[name] = content + b"2"
        path.write_bytes(self.old[name])
        self.publish()
        self.assertEqual(path.read_bytes(), self.new[name])
        path.write_bytes(content + b"3")
        with self.assertRaisesRegex(deploy.StopDeployment, "예상과 다른 운영 파일"):
            deploy.audit(self.sftp, self.old, self.new)

    def test_interrupted_swap_rolls_back_before_entrypoint(self):
        rename = self.sftp.posix_rename

        def interrupt(source, dest):
            rename(source, dest)
            if dest.endswith("/static/add.js"):
                raise OSError

        self.sftp.posix_rename = interrupt
        with self.assertRaisesRegex(deploy.StopDeployment, "원본 복구"):
            self.publish()
        self.assertNotIn("/public_html/index.php", self.sftp.moved)
        self.assert_original()

    def test_unexpected_file_during_rollback_is_preserved(self):
        index = self.sftp.path(deploy.PUBLIC / "index.php")

        def concurrent_change(*_):
            index.write_bytes(b"xxx")
            raise TimeoutError

        self.verify.side_effect = concurrent_change
        with self.assertRaisesRegex(deploy.StopDeployment, "복구 필요 index.php"):
            self.publish()
        self.assertEqual(index.read_bytes(), b"xxx")

    def test_edit_before_last_swap_is_preserved(self):
        index = self.sftp.path(deploy.PUBLIC / "index.php")
        rename = self.sftp.rename

        def edit_index(source, dest):
            rename(source, dest)
            if dest.endswith("/static/add.js"):
                index.write_bytes(b"xxx")

        self.sftp.rename = edit_index
        with self.assertRaisesRegex(deploy.StopDeployment, "교체 직전 운영 파일 변경 감지"):
            self.publish()
        self.assertEqual(index.read_bytes(), b"xxx")
        self.assertFalse(self.sftp.path(deploy.PUBLIC / "static/add.js").exists())
        self.assertEqual(self.sftp.path(deploy.PUBLIC / "app/auth.php").read_bytes(), b"auth")

    def test_drift_partial_deploy_and_invalid_storage_refuse_writes(self):
        index = self.sftp.path(deploy.PUBLIC / "index.php")
        for value in (b"xxx", b"new"):
            index.write_bytes(value)
            with self.assertRaises(deploy.StopDeployment):
                self.publish()
        index.write_bytes(b"old")
        self.sftp.path(deploy.PRIVATE).chmod(0o755)
        with self.assertRaises(deploy.StopDeployment):
            self.publish()
        self.sftp.path(deploy.PRIVATE).chmod(0o700)
        self.sftp.path(deploy.PRIVATE / ".htaccess").write_bytes(b"invalid")
        with self.assertRaises(deploy.StopDeployment):
            self.publish()
        self.assertFalse(self.sftp.path(self.stage).exists())
        self.assert_original()

    def test_refuse_symlink_or_removal(self):
        del self.new["static/keep.js"]
        with self.assertRaises(deploy.StopDeployment):
            self.publish()
        self.new["static/keep.js"] = self.old["static/keep.js"]
        self.sftp.path(deploy.PUBLIC / "static/add.js").symlink_to("keep.js")
        with self.assertRaises(deploy.StopDeployment):
            self.publish()
        self.assertFalse(self.sftp.path(self.stage).exists())

    def cbt(self, enrollment="1" * 64):
        editor = b'<html data-mode="offline">@@CSRF@@</html>'
        digest = hashlib.sha256(editor).hexdigest()
        self.new["app/cbt.php"] = f"const ROSSI_CBT_EDITOR = '{digest}';".encode()
        return deploy.CbtRelease(self.new, editor, enrollment)

    def cbt_record(self, digit):
        return (digit * 64 + ":" + "a" * 32 + ":$2y$11$" + "b" * 53).encode()

    def test_api_first_release_and_restoration_are_isolated_from_automation(self):
        cbt = self.cbt("")
        deploy.put(self.sftp, cbt.login, self.cbt_record("2"), 0o600)
        deploy.put(self.sftp, cbt.path, cbt.editor, 0o600)
        page = b'@@CSRF@@ data-mode="browser" id="send" id="share" action="/cbt/api/"'
        sha = hashlib.sha256(page).hexdigest()
        self.new["app/cbt.php"] += f"const ROSSI_CBT_API_PAGE = '{sha}';".encode()
        ticket = "3" * 64
        with self.assertRaises(deploy.StopDeployment):
            deploy.CbtRelease(self.new, page[:-1], ticket, api=True)
        api = deploy.CbtRelease(self.new, page, ticket, api=True)

        def submit(_):
            token = self.sftp.path(deploy.PRIVATE / ("cbt-api-allow-" + ticket))
            self.assertEqual(token.read_bytes(), ticket.encode())
            token.unlink()
            deploy.put(self.sftp, deploy.PRIVATE / ("cbt-api-request-" + ticket), self.cbt_record("3"), 0o600)

        def verify(_, *, cbt, api, ai, locked):
            self.assertFalse(ai or locked)
            self.assertTrue(cbt and api)
            self.assertEqual(self.sftp.path(deploy.PRIVATE / "cbt-api-login").read_bytes(), self.cbt_record("3"))
            self.assertEqual(self.sftp.path(deploy.PRIVATE / f"cbt-api-{sha}.html").read_bytes(), page)
            self.assertFalse(list(self.sftp.path(deploy.PRIVATE).glob("*.zip")))
            raise deploy.StopDeployment("API 확인 실패")

        with patch.object(deploy.time, "sleep", side_effect=submit), patch.object(deploy, "verify_https", side_effect=verify):
            with self.assertRaisesRegex(deploy.StopDeployment, "API 확인 실패.*원본 복구"):
                deploy.publish(self.sftp, self.old, self.new, self.stage, ["old", "new"], cbt, api)
        self.assert_original()
        self.assertFalse(list(self.sftp.path(deploy.PRIVATE).glob("cbt-api-*")))
        self.assertEqual(self.sftp.path(cbt.login).read_bytes(), self.cbt_record("2"))
        self.assertEqual(self.sftp.path(cbt.path).read_bytes(), cbt.editor)

    def cbt_publish(self, cbt, stage=None):
        return deploy.publish(self.sftp, self.old, self.new, stage or self.stage, ["old", "new"], cbt)

    def submit(self, digit="1"):
        approval = self.sftp.path(deploy.PRIVATE / ("cbt-allow-" + "1" * 64))
        self.assertEqual(approval.read_bytes(), b"1" * 64)
        self.assertEqual(approval.stat().st_mode & 0o777, 0o600)
        approval.unlink()
        candidate = self.sftp.path(deploy.PRIVATE / ("cbt-request-" + "1" * 64))
        candidate.write_bytes(self.cbt_record(digit))
        candidate.chmod(0o600)

    def test_cbt_first_release_is_private_and_rerun_does_not_enroll_again(self):
        cbt = self.cbt()
        with patch.object(deploy.time, "sleep", side_effect=lambda _: self.submit()) as wait, \
                patch.object(deploy, "check_cbt_login") as verify:
            self.cbt_publish(cbt)
            self.assertEqual(self.sftp.path(cbt.login).read_bytes(), self.cbt_record("1"))
            self.assertEqual(self.sftp.path(cbt.path).read_bytes(), cbt.editor)
            self.assertEqual(self.sftp.path(cbt.path).stat().st_mode & 0o777, 0o600)
            moved = self.sftp.moved.copy()
            self.cbt_publish(self.cbt(), deploy.PRIVATE / "backup-retry")
            self.assertEqual(verify.call_count, 2)
            self.assertEqual(wait.call_count, 1)
            self.assertEqual(moved, self.sftp.moved)
            self.assertFalse(any(self.sftp.path(deploy.PRIVATE).glob("cbt-allow-*")))
            self.assertFalse(any(self.sftp.path(deploy.PRIVATE).glob("cbt-request-*")))

    def test_cbt_timeout_disables_enrollment_and_rolls_back_public_and_private(self):
        cbt = self.cbt()
        with patch.object(deploy.time, "sleep"), self.assertRaisesRegex(deploy.StopDeployment, "시간 초과.*원본 복구"):
            self.cbt_publish(cbt)
        self.assert_original()
        self.assertFalse(self.sftp.path(deploy.PUBLIC / "app/cbt.php").exists())
        self.assertFalse(self.sftp.path(cbt.login).exists())
        self.assertFalse(self.sftp.path(cbt.path).exists())
        self.assertFalse(any(self.sftp.path(deploy.PRIVATE).glob("cbt-allow-*")))

    def test_cbt_mismatched_approval_cannot_replace_existing_credentials(self):
        cbt = self.cbt()
        deploy.put(self.sftp, cbt.login, self.cbt_record("2"), 0o600)
        with patch.object(deploy.time, "sleep", side_effect=lambda _: self.submit("3")), \
                self.assertRaisesRegex(deploy.StopDeployment, "불일치.*원본 복구"):
            self.cbt_publish(cbt)
        self.assertEqual(self.sftp.path(cbt.login).read_bytes(), self.cbt_record("2"))
        self.assert_original()

    def test_cbt_failed_https_check_restores_existing_login_and_public_site(self):
        cbt = self.cbt()
        deploy.put(self.sftp, cbt.login, self.cbt_record("2"), 0o600)
        deploy.put(self.sftp, cbt.path, cbt.editor, 0o600)
        with patch.object(deploy.time, "sleep", side_effect=lambda _: self.submit()), \
                patch.object(deploy, "check_cbt_login", side_effect=TimeoutError("private")), \
                self.assertRaisesRegex(deploy.StopDeployment, "HTTPS 검증.*원본 복구"):
            self.cbt_publish(cbt)
        self.assert_original()
        self.assertEqual(self.sftp.path(cbt.login).read_bytes(), self.cbt_record("2"))
        self.assertEqual(self.sftp.path(self.stage / "cbt-login.bak").read_bytes(), self.cbt_record("2"))
        self.assertEqual(self.sftp.path(cbt.path).read_bytes(), cbt.editor)

    def test_cbt_unapproved_initial_setup_or_editor_mismatch_fails_closed(self):
        cbt = self.cbt("")
        with self.assertRaisesRegex(deploy.StopDeployment, "첫 등록 필요"):
            self.cbt_publish(cbt)
        self.assert_original()
        with self.assertRaises(deploy.StopDeployment):
            deploy.CbtRelease(self.new, cbt.editor + b"unreviewed", "")
        with self.assertRaises(deploy.StopDeployment):
            self.cbt("invalid")

    def test_cbt_regular_release_preserves_login_and_checks_private_editor(self):
        cbt = self.cbt("")
        deploy.put(self.sftp, cbt.login, self.cbt_record("2"), 0o600)
        with patch.object(deploy, "check_cbt_login") as verify:
            self.cbt_publish(cbt)
        verify.assert_called_once()
        self.assertEqual(self.sftp.path(cbt.login).read_bytes(), self.cbt_record("2"))
        self.assertEqual(self.sftp.path(cbt.path).read_bytes(), cbt.editor)

    def test_ai_pages_share_no_public_files_or_new_enrollment_and_roll_back_together(self):
        cbt = self.cbt("")
        editor = b'@@CSRF@@ data-mode="browser" id="send" id="share" action="/cbt/api/"'
        sha = hashlib.sha256(editor).hexdigest()
        self.new["app/cbt.php"] += f"const ROSSI_CBT_API_PAGE = '{sha}';".encode()
        api = deploy.CbtRelease(self.new, editor, "", api=True)
        for profile in (cbt, api):
            deploy.put(self.sftp, profile.login, self.cbt_record("2"), 0o600)
            deploy.put(self.sftp, profile.path, profile.editor, 0o600)
        expected = {}
        for name, profile, mode in [("ai-api", api, "browser"), ("ai-tc", cbt, "ai-tc"),
                                    ("ai-automation", cbt, "offline")]:
            page = (f'@@CSRF@@ @@TTL@@ @@NONCE@@ id="ai-draft" action="/cbt/{name}/" data-mode="{mode}"').encode()
            sha = hashlib.sha256(page).hexdigest()
            kind = name.upper().replace("-", "_")
            self.new["app/cbt.php"] += f"const ROSSI_CBT_{kind} = '{sha}';".encode()
            with self.assertRaises(deploy.StopDeployment):
                profile.add_ai_page(self.new, name, page + b"changed")
            with self.assertRaises(deploy.StopDeployment):
                (api if profile is cbt else cbt).add_ai_page(self.new, name, page)
            profile.add_ai_page(self.new, name, page)
            expected[self.sftp.path(deploy.PRIVATE / f"cbt-{name}-{sha}.html")] = page

        checked = []

        def verify(conn, route="/cbt/automation/"):
            checked.append(route)
            for path, data in expected.items():
                self.assertEqual(path.read_bytes(), data)
                self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            if route == "/cbt/ai-automation/":
                raise TimeoutError()

        with patch.object(deploy, "check_cbt_login", side_effect=verify), \
                self.assertRaisesRegex(deploy.StopDeployment, "HTTPS 검증, TimeoutError.*원본 복구"):
            deploy.publish(self.sftp, self.old, self.new, self.stage, ["old", "new"], cbt, api)
        self.assertCountEqual(checked, ["/cbt/automation/", "/cbt/api/", "/cbt/ai-tc/", "/cbt/ai-api/",
                                        "/cbt/ai-automation/"])
        self.assert_original()
        self.assertFalse(any(path.exists() for path in expected))
        for profile in (cbt, api):
            self.assertEqual(self.sftp.path(profile.login).read_bytes(), self.cbt_record("2"))
            self.assertEqual(self.sftp.path(profile.path).read_bytes(), profile.editor)

    def test_cbt_retries_only_transient_login_page_reads(self):
        conn = Mock()
        gate = page(b'<form id="cbt-login"><input type="password"></form>')
        conn.getresponse.side_effect = [TimeoutError(), ConnectionResetError(), gate]
        with patch.object(deploy.time, "sleep") as wait:
            deploy.check_cbt_login(conn)
        self.assertEqual([call.args for call in conn.request.call_args_list], [("GET", "/cbt/automation/")] * 3)
        self.assertEqual(wait.call_count, 2)

    def test_promoted_pages_are_private_and_withdrawn_on_a_failed_check(self):
        cbt = self.cbt("")
        editor = b'@@CSRF@@ data-mode="browser" id="send" id="share" action="/cbt/api/"'
        sha = hashlib.sha256(editor).hexdigest()
        self.new["app/cbt.php"] += f"const ROSSI_CBT_API_PAGE = '{sha}';".encode()
        self.new["app/auth.php"] += b"\nconst ROSSI_LOCKED_TOOLS = [];"
        api = deploy.CbtRelease(self.new, editor, "", api=True)
        for profile, slug, markers in (
                (cbt, "automation", 'data-mode="offline" id="composer" id="pick-device"'),
                (api, "api", 'data-mode="browser" id="send" id="share"')):
            deploy.put(self.sftp, profile.login, self.cbt_record("2"), 0o600)
            deploy.put(self.sftp, profile.path, profile.editor, 0o600)
            data = (f'@@CSRF@@ @@NONCE@@ @@TTL@@ {markers} action="/tools/{slug}/" '
                    'name="action" value="tool-logout"').encode()
            digest = hashlib.sha256(data).hexdigest()
            self.new["app/cbt.php"] += f"const ROSSI_TOOL_{slug.upper()}_PAGE = '{digest}';".encode()
            with self.assertRaises(deploy.StopDeployment):
                profile.add_tool_page(self.new, slug, data + b"changed")
            with self.assertRaises(deploy.StopDeployment):
                (api if profile is cbt else cbt).add_tool_page(self.new, slug, data)
            profile.add_tool_page(self.new, slug, data)

        def failed_check(conn, path, after):
            self.assertEqual(path, "/tools/automation/")
            for profile in (cbt, api):
                target, content, _ = profile.files[1]
                self.assertEqual(target.parent, deploy.PRIVATE)
                self.assertEqual(deploy.read_file(self.sftp, target, len(content), 0o600), content)
            raise TimeoutError()

        with patch.object(deploy, "check_login", side_effect=failed_check), \
                self.assertRaisesRegex(deploy.StopDeployment, "HTTPS 검증, TimeoutError.*원본 복구"):
            deploy.publish(self.sftp, self.old, self.new, self.stage, ["old", "new"], cbt, api)
        self.assert_original()
        for profile in (cbt, api):
            self.assertFalse(self.sftp.path(profile.files[1][0]).exists())
            self.assertEqual(self.sftp.path(profile.path).read_bytes(), profile.editor)
            self.assertEqual(self.sftp.path(profile.login).read_bytes(), self.cbt_record("2"))

    def test_repeated_cbt_timeouts_restore_previous_release(self):
        cbt = self.cbt("")
        deploy.put(self.sftp, cbt.login, self.cbt_record("2"), 0o600)
        conn = Mock(sock=None)
        conn.connect.side_effect = TimeoutError("private")
        with patch.object(deploy.http.client, "HTTPSConnection", return_value=conn), \
                patch.object(deploy.time, "sleep"), \
                self.assertRaisesRegex(deploy.StopDeployment, "HTTPS 검증.* /cbt/automation/ 연결.*원본 복구") as error:
            self.cbt_publish(cbt)
        self.assertNotIn("private", str(error.exception))
        self.assertEqual(conn.connect.call_count, 3)
        self.verify.assert_called_once()
        self.assert_original()
        self.assertFalse(self.sftp.path(cbt.path).exists())
        self.assertEqual(self.sftp.path(cbt.login).read_bytes(), self.cbt_record("2"))

    def web_archive(self, extra):
        path = self.sftp.root / "test.zip"
        entries = {name: Path(name).read_bytes() for name in ("index.php", "app/auth.php", ".htaccess")}
        with zipfile.ZipFile(path, "w") as archive:
            archive.comment = b"expected"
            for name, data in {**entries, **extra}.items():
                archive.writestr("public_html/" + name, data)
        return path

    def test_refuse_unsafe_archive(self):
        for name in (".rossi-tools/security.php", "../security.php", "static/../config.js"):
            with self.assertRaises(deploy.StopDeployment):
                deploy.package(self.web_archive({name: b"forbidden"}), "expected")

    def test_refuse_development_tools_before_connecting(self):
        for name, data in [
            ("tools/api.php", b""),
            ("tools/automation-tool.php", b""),
            ("app/api_client.php", b""),
            ("static/automation.min.js", b""),
            ("static/API.css", b""),
            ("static/vendor/automation.js", b""),
            ("app/tools.php", b"return ['api' => []];"),
            ("app/tools.php", b'return ["automation" => []];'),
            ("index.php", b'<a href="/tools/api/">API</a>'),
            ("index.php", b'<a href="/cbt/api/">API</a>'),
            ("app/auth.php", b'<?php return "/tools/api/";'),
            ("app/tools.php", b'<?php return [ROSSI_TOOL_API_PATH];'),
            ("tools/split.php", b'<?php echo ROSSI_TOOL_AUTOMATION_PATH;'),
            ("index.php", b'<a href="/?tool=automation">test</a>'),
            ("app/tools.php", b"require '../dev-tools/api/index.php';"),
            ("tools/split.php", b'data-source="tool:api"'),
            ("static/split.js", b'"/tools/split/#tool=automation"'),
            ("static/split.js", b'"/tools/automation/?panel=1"'),
            ("static/split.js", b'"/cbt/automation/"'),
            ("app/tools.php", b'"/cbt/automation/"'),
            ("static/split.js", b'"/cbt/api/"'),
            ("app/tools.php", b'"/cbt/api/"'),
            ("app/tools.php", b"'ai-tc' => []"),
            ("static/split.js", b'"/cbt/ai-automation/"'),
            ("app/tools.php", b'"/cbt/ai-api/"'),
            ("static/split.js", b'"tool:ai-tc"'),
            ("static/ai-tc.js", b""),
            ("tools/ai-automation.php", b""),
            ("tools/split.php", b'"/tools/ai-api/?panel=1"'),
        ]:
            with self.subTest(name=name), self.assertRaisesRegex(deploy.StopDeployment, "운영 제외 도구"):
                deploy.package(self.web_archive({name: data}), "expected")

    def test_private_editor_cannot_be_bundled_as_a_public_asset(self):
        for name, data in [("static/editor.js", b"const x = RossiScenario;"),
                           ("static/client.js", b"const ApiModel = {};"),
                           ("static/browser.js", b"const ApiBrowser = {};"),
                           ("static/portable.js", b"const ApiPortable = {};"),
                           ("static/share.js", b"const ApiShare = {};"),
                           ("app/cbt.php", b'<body data-mode="browser">'),
                           ("app/cbt.php", b'<body data-mode="ai-tc">'),
                           ("static/draft.js", b"document.getElementById('ai-prompt')"),
                           ("app/download.php", b"<code>@@SHA256@@</code>"),
                           ("app/cbt.php", b'<html data-mode="offline">')]:
            with self.assertRaisesRegex(deploy.StopDeployment, "CBT"):
                deploy.package(self.web_archive({name: data}), "expected")

    def test_public_tools_and_solapi_allowed(self):
        entries = {path: Path(path).read_bytes() for path in (
            "app/tools.php", "app/sms.php", "static/split.js", "app/cbt.php", "app/cbt-login.php", "static/tool-menu.js")}
        files = deploy.package(self.web_archive(entries), "expected")
        for name, data in entries.items():
            self.assertEqual(files[name], data)


if __name__ == "__main__":
    unittest.main()
