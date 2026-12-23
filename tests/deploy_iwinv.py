"""Offline tests for the deploy workflow. No production credentials or SSH required."""

import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile

spec = importlib.util.spec_from_file_location("deploy", "bin/deploy_iwinv.py")
deploy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(deploy)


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

        def concurrent_change(_):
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
            ("index.php", b'<a href="/?tool=automation">test</a>'),
            ("app/tools.php", b"require '../dev-tools/api/index.php';"),
            ("tools/split.php", b'data-source="tool:api"'),
            ("static/split.js", b'"/tools/split/#tool=automation"'),
            ("static/split.js", b'"/tools/automation/?panel=1"'),
        ]:
            with self.subTest(name=name), self.assertRaisesRegex(deploy.StopDeployment, "운영 제외 도구"):
                deploy.package(self.web_archive({name: data}), "expected")

    def test_public_tools_and_solapi_allowed(self):
        entries = {path: Path(path).read_bytes() for path in ("app/tools.php", "app/sms.php", "static/split.js")}
        files = deploy.package(self.web_archive(entries), "expected")
        for name, data in entries.items():
            self.assertEqual(files[name], data)


if __name__ == "__main__":
    unittest.main()
