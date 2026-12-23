"""Publish two reviewed Git archives through the production GitHub Actions job."""

import base64
import hashlib
import http.client
import json
import logging
import os
import re
import socket
import stat
import sys
import time
import zipfile
from pathlib import Path, PurePosixPath

PUBLIC = PurePosixPath("/public_html")
PRIVATE = PUBLIC / ".rossi-tools"
IP = "115.68.168.181"
HOST_KEY = "SHA256:hPXQVVS6Meof+nlXugPV0Lzm4BdEIVe6yRJT0fZtux4"
SITE = "rossiuk.xyz"

# These tools belong under dev-tools/, outside the iwinv web archive.
# Check the archive itself, including assets that could be served without PHP.
DEV_TOOL_FILE = re.compile(r"(?:^|/)(?:api|automation)(?:[._/-]|$)", re.I)
DEV_TOOL_ROUTE = re.compile(
    rb"(?:\b(?:dev-)?tools/|[?#&]tool=|\btool:)(?:api|automation)(?![a-z0-9])", re.I)
DEV_TOOL_KEY = re.compile(rb"""['"](?:api|automation)(?:[-_][\w-]+)?['"]\s*=>""", re.I)


class StopDeployment(Exception):
    """Safe to report in a public workflow annotation."""


def check(ok, message):
    if not ok:
        raise StopDeployment(message)


def package(path, commit):
    files = {}
    with zipfile.ZipFile(path) as archive:
        check(archive.comment == commit.encode(), "패키지 커밋 불일치")
        for entry in archive.infolist():
            if entry.is_dir():
                continue
            name = entry.filename.removeprefix("public_html/")
            allowed = re.fullmatch(
                r"\.htaccess|(?:index|guard|short|short-links|cron)\.php|"
                r"(?:app|tools)/[\w-]+\.php|"
                r"static/(?:vendor/|portraits/)?[\w-][\w.-]*\.(?:js|css|png|ppt|mp4)", name)
            check(allowed, "패키지 경로 확인 필요")
            check(entry.filename == "public_html/" + name and name not in files
                  and not stat.S_ISLNK(entry.external_attr >> 16), "패키지 항목 확인 필요")
            check(not DEV_TOOL_FILE.search(name), f"운영 제외 도구 파일 발견 {name}")
            data = archive.read(entry)
            if name.endswith((".php", ".js", ".css")) or name == ".htaccess":
                check(not DEV_TOOL_ROUTE.search(data), f"운영 제외 도구 경로 발견 {name}")
            if name == "app/tools.php":
                check(not DEV_TOOL_KEY.search(data), "운영 제외 도구 등록 발견")
            files[name] = data
    check({"index.php", "app/auth.php", ".htaccess"} <= files.keys(), "필수 파일 누락")
    check(b"RewriteRule ^\\.rossi-tools(?:/|$) - [F,L,NC]" in files[".htaccess"],
          "보호 폴더 접근 차단 규칙 누락")
    return files


def directory(sftp, path, mode=None):
    actual = sftp.lstat(str(path)).st_mode
    check(stat.S_ISDIR(actual) and (mode is None or stat.S_IMODE(actual) == mode),
          f"디렉터리 또는 권한 불일치 {path.name}")


def read_file(sftp, path, limit, mode=0o644):
    try:
        info = sftp.lstat(str(path))
    except FileNotFoundError:
        return None
    check(stat.S_ISREG(info.st_mode) and stat.S_IMODE(info.st_mode) == mode
          and info.st_size <= limit, f"파일 형식, 권한 또는 크기 불일치 {path.name}")
    with sftp.open(str(path), "rb") as stream:
        # Keep one read in flight. Older Paramiko versions cannot bound
        # prefetch concurrency, even for a full audit over a slow connection.
        data = stream.read(info.st_size)
    check(len(data) == info.st_size, f"파일 읽기 실패 {path.name}")
    return data


def put(sftp, path, data, mode):
    with sftp.open(str(path), "wx") as stream:
        stream.write(data)
    sftp.chmod(str(path), mode)
    check(read_file(sftp, path, len(data), mode) == data, f"업로드 대조 실패 {path.name}")


def audit(sftp, old, new):
    check(old.keys() <= new.keys(), "공개 파일 삭제는 별도 검토가 필요합니다.")
    directory(sftp, PUBLIC)
    for folder in sorted({p for name in new for p in PurePosixPath(name).parents}):
        if folder != PurePosixPath("."):
            directory(sftp, PUBLIC / folder)
    directory(sftp, PRIVATE, 0o700)
    guard = Path("bin/protected-storage.htaccess").read_bytes()
    check(read_file(sftp, PRIVATE / ".htaccess", len(guard), 0o600) == guard,
          "보호 폴더 차단 규칙 확인 필요")
    previous = current = True
    for name, data in new.items():
        original = old.get(name)
        actual = read_file(sftp, PUBLIC / name, max(len(original or b""), len(data)))
        check(actual in (original, data), f"예상과 다른 운영 파일 {name}")
        previous &= actual == original
        current &= actual == data
    check(previous or current, "두 버전의 파일이 섞여 있어 배포를 중단합니다.")
    return current


def fetch(path, limit):
    conn = http.client.HTTPSConnection(SITE, timeout=20)
    try:
        conn.request("GET", path, headers={"Cache-Control": "no-cache"})
        result = conn.getresponse()
        check(result.status == 200, f"HTTPS {path} 응답 {result.status}")
        return result.headers, result.read(limit + 1)
    finally:
        conn.close()


def check_login(path, after=True):
    headers, body = fetch(path, 65536)
    policy = headers.get("Content-Security-Policy", "")
    check(b"ROSSI TOOLS / PRIVATE ACCESS" in body and b'type="password"' in body
          and headers.get_all("X-Frame-Options") == ["DENY"]
          and "frame-ancestors 'none'" in policy and "no-store" in headers.get("Cache-Control", "")
          and (not after or "frame-src 'none'" in policy), f"로그인 보호 확인 실패 {path}")


def verify_site(changes):
    for attempt in range(3):
        try:
            for path in ("/", "/tools/split/", "/tools/json/?panel=1"):
                check_login(path)
            for name, data in changes.items():
                if name.endswith((".css", ".js")):
                    _, content = fetch(f"/{name}?v={hashlib.sha256(data).hexdigest()[:12]}", len(data))
                    check(content == data, f"HTTPS 파일 불일치 {name}")
            return
        except (OSError, http.client.HTTPException, StopDeployment):
            if attempt == 2:
                raise
            time.sleep(4)


def rollback(sftp, stage, attempted, old, new):
    failed = []
    for index in reversed(range(len(attempted))):
        name = attempted[index]
        dest = PUBLIC / name
        try:
            original = old.get(name)
            size = max(len(original or b""), len(new[name]))
            current = read_file(sftp, dest, size)
            if current == original:
                continue
            check(current == new[name], "별도 변경 발견")
            if original is None:
                sftp.rename(str(dest), str(stage / f"{index}.withdrawn"))
            else:
                restore = stage / f"{index}.restore"
                put(sftp, restore, original, 0o644)
                sftp.posix_rename(str(restore), str(dest))
            check(read_file(sftp, dest, size) == original, "복구 결과 불일치")
        except Exception:
            failed.append(name)
    return failed


def publish(sftp, old, new, stage, versions):
    # Dependencies precede the controller. Replace the dashboard script just before it.
    priority = {".htaccess": 1, "static/work-links.js": 2, "index.php": 3}
    order = sorted(new, key=lambda name: (priority.get(name, 0), name))
    changes = {name: new[name] for name in order if new[name] != old.get(name)}
    print("공개 파일과 보호 폴더 대조 중")
    if audit(sftp, old, new):
        verify_site(changes)
        return f"이미 반영된 공개 파일 {len(new)}개와 HTTPS 확인 완료. 변경 없음."

    sftp.mkdir(str(stage), 0o700)
    directory(sftp, stage, 0o700)
    manifest = {"commits": versions, "files": {}}
    for index, (name, data) in enumerate(changes.items()):
        backup = f"{index}.bak" if name in old else None
        if backup:
            put(sftp, stage / backup, old[name], 0o600)
        manifest["files"][name] = {
            "backup": backup,
            "previous": hashlib.sha256(old[name]).hexdigest() if backup else None,
            "target": hashlib.sha256(data).hexdigest(),
        }
    put(sftp, stage / "manifest.json", json.dumps(manifest, indent=2).encode(), 0o600)
    backups = len(changes.keys() & old.keys())
    print(f"백업 {backups}개 및 복구 목록 대조 완료. {stage.name}")

    for index, data in enumerate(changes.values()):
        put(sftp, stage / f"{index}.next", data, 0o644)
    print(f"공개 파일 {len(changes)}개 교체 준비 완료")
    attempted = []
    phase = "SFTP 파일 교체"
    try:
        for index, name in enumerate(changes):
            src, dest = str(stage / f"{index}.next"), str(PUBLIC / name)
            original = old.get(name)
            check(read_file(sftp, PUBLIC / name, len(original or b"")) == original,
                  f"교체 직전 운영 파일 변경 감지 {name}")
            attempted.append(name)
            if name in old:
                sftp.posix_rename(src, dest)
            else:
                sftp.rename(src, dest)  # Standard SFTP rename never replaces an existing file.
        phase = "SFTP 교체 후 대조"
        check(audit(sftp, old, new), "배포 후 파일 대조 실패")
        phase = "HTTPS 검증"
        verify_site(changes)
    except Exception as error:
        failed = rollback(sftp, stage, attempted, old, new)
        result = "복구 필요 " + ", ".join(failed) if failed else "원본 복구 및 대조 완료"
        reason = str(error) if isinstance(error, StopDeployment) else type(error).__name__
        raise StopDeployment(f"배포 중단 ({phase}, {reason}). {result}. 백업 {stage.name}") from None
    return (f"백업 {backups}개 ({stage.name}), 교체 {len(changes)}개, "
            f"공개 파일 {len(new)}개 및 HTTPS 대조 완료.")


def run():
    import paramiko

    logging.getLogger("paramiko").setLevel(logging.CRITICAL)
    password = os.environ.pop("IWINV_SFTP_PASSWORD", "")
    check(password and password == password.strip() and password.isprintable(),
          "production 환경의 IWINV_SFTP_PASSWORD 확인 필요")
    versions = [os.environ["BASE_SHA"], os.environ["RELEASE_SHA"]]
    previous = package(os.environ["PREVIOUS_ZIP"], versions[0])
    release = package(os.environ["RELEASE_ZIP"], versions[1])
    run_id = os.environ["GITHUB_RUN_ID"] + "-" + os.environ["GITHUB_RUN_ATTEMPT"]
    check(re.fullmatch(r"[0-9]+-[0-9]+", run_id), "실행 번호 불일치")
    stage = PRIVATE / ("backup-" + run_id)

    for host in ("rossiweb.iwinv.net", SITE):
        addresses = socket.getaddrinfo(host, 22, socket.AF_INET, socket.SOCK_STREAM)
        check({a[4][0] for a in addresses} == {IP}, f"서버 IP 불일치 {host}")
    check_login("/", after=False)
    print("DNS 및 운영 로그인 화면 확인 완료")
    with socket.create_connection((IP, 22), timeout=10) as sock, paramiko.Transport(sock) as ssh:
        ssh.get_security_options().key_types = ("ssh-ed25519",)
        ssh.auth_timeout = 15
        ssh.start_client(timeout=15)
        key = ssh.get_remote_server_key()
        digest = base64.b64encode(hashlib.sha256(key.asbytes()).digest()).decode().rstrip("=")
        check(key.get_name() == "ssh-ed25519" and "SHA256:" + digest == HOST_KEY, "호스트 키 불일치")
        ssh.auth_password("rossiweb", password, fallback=False)
        check(ssh.is_authenticated(), "SFTP 인증 실패. 재시도하지 않습니다.")
        ssh.set_keepalive(15)
        with paramiko.SFTPClient.from_transport(ssh) as sftp:
            sftp.get_channel().settimeout(25)
            check(sftp.normalize(".") in ("/", "/public_html"), "SFTP 루트 경로 불일치")
            return publish(sftp, previous, release, stage, versions)


if __name__ == "__main__":
    if len(sys.argv) > 1:
        # Archive construction runs before the deployment secret is available.
        # Never fall through to a real deployment on an invalid argument.
        if len(sys.argv) != 4 or sys.argv[1] != "--check-package":
            raise SystemExit("검사에는 --check-package ZIP COMMIT 인수가 필요합니다.")
        try:
            package(sys.argv[2], sys.argv[3])
        except StopDeployment as exc:
            raise SystemExit(f"운영 패키지 검사 실패 ({exc})") from None
        raise SystemExit(0)

    try:
        report = run()
    except Exception as exc:
        reason = str(exc) if isinstance(exc, StopDeployment) else type(exc).__name__
        raise SystemExit(f"::error::iwinv 운영 배포 실패 ({reason})") from None
    print(report)
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as summary:
        print(report, file=summary)
