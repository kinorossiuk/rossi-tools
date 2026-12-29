"""Publish two reviewed Git archives through the production GitHub Actions job."""

import base64
from contextlib import closing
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

# The editors and DEV servers stay outside the archive. Only the two fixed
# production routes below may be declared by the dashboard login controller.
LOCKED_TOOLS = ("automation", "api")
AI_PAGES = ("ai-tc", "ai-api", "ai-automation")
DEV_TOOL_FILE = re.compile(r"(?:^|/)(?:api|automation|ai-(?:tc|api|automation))(?:[._/-]|$)", re.I)
DEV_TOOL_ROUTE = re.compile(
    rb"(?:\b(?:dev-)?tools/|[?#&]tool=|\btool:)(?:api|automation|ai-(?:tc|api|automation))(?![a-z0-9])", re.I)
DEV_TOOL_KEY = re.compile(rb"""['"](?:api|automation|ai-(?:tc|api|automation))(?:[-_][\w-]+)?['"]\s*=>""", re.I)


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
                routes = data
                if name == "app/auth.php":
                    for slug in LOCKED_TOOLS:
                        declaration = f"const ROSSI_TOOL_{slug.upper()}_PATH = '/tools/{slug}/';".encode()
                        routes = routes.replace(b"\n" + declaration + b"\n", b"\n", 1)
                if name not in {"app/auth.php", "index.php", "app/cbt.php"}:
                    check(not re.search(rb"ROSSI_(?:LOCKED_TOOLS|TOOL_(?:API|AUTOMATION)_PATH)\b", data),
                          f"운영 제외 도구 연결 발견 {name}")
                check(not DEV_TOOL_ROUTE.search(routes), f"운영 제외 도구 경로 발견 {name}")
                check(not any(marker in data for marker in (
                    b"RossiScenario", b'data-mode="offline"', b"const ApiModel =", b"const ApiLibrary =",
                    b'id="respondent"', b'Rossi-API.zip \xc2\xb7 ', b"@@SHA256@@", b'data-mode="browser"',
                    b"const ApiBrowser =", b"const ApiPortable =", b"const ApiShare =",
                    b'data-mode="ai-tc"', b'ai-draft', b'ai-needs', b'ai-prompt')),
                      "공개 패키지에 CBT 편집기 포함")
                if name not in {".htaccess", "app/cbt.php", "app/cbt-login.php"}:
                    check(not re.search(rb"cbt/(?:automation|api|ai-(?:tc|api|automation))\b", data, re.I),
                          "운영 제외 도구 바로가기 발견")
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


def fetch(conn, path, limit):
    # Reuse TLS for each group of public checks. Retry only the interrupted GET.
    for attempt in range(3):
        phase = "연결"
        try:
            if conn.sock is None:
                conn.connect()
            phase = "요청 전송"
            conn.request("GET", path, headers={"Cache-Control": "no-cache", "User-Agent": "ROSSI-Tools-Deployment/1.0"})
            phase = "응답 헤더"
            result = conn.getresponse()
            check(result.status == 200, f"HTTPS {path} 응답 {result.status}")
            phase = "응답 본문"
            body = result.read(limit + 1)
            check(len(body) <= limit, f"HTTPS {path} 응답 크기 초과")
            return result.headers, body
        except (TimeoutError, ConnectionError, http.client.IncompleteRead) as error:
            conn.close()
            if attempt == 2:
                raise StopDeployment(f"HTTPS {path} {phase} 실패 ({type(error).__name__})") from None
            time.sleep(4)


def check_login(conn, path, after):
    headers, body = fetch(conn, path, 65536)
    policy = headers.get("Content-Security-Policy", "")
    check(b"ROSSI TOOLS / PRIVATE ACCESS" in body and b'type="password"' in body
          and headers.get_all("X-Frame-Options") == ["DENY"]
          and "frame-ancestors 'none'" in policy and "no-store" in headers.get("Cache-Control", "")
          and (not after or "frame-src 'none'" in policy), f"로그인 보호 확인 실패 {path}")
    if path in ("/tools/api/", "/tools/automation/"):
        check(b'data-tool-login="site"' in body and b'cbt_key' not in body and b'data-salt=' not in body
              and b'id="composer"' not in body and b'id="send"' not in body
              and b'class="tool-menu"' not in body and headers.get("X-Rossi-Workspace") is None,
              f"운영 로그인 우선 확인 실패 {path}")


def verify_site(conn, changes, after):
    for path in ("/", "/tools/split/", "/tools/json/?panel=1"):
        check_login(conn, path, after)
    for name, data in changes.items():
        if name.endswith((".css", ".js")):
            _, content = fetch(conn, f"/{name}?v={hashlib.sha256(data).hexdigest()[:12]}", len(data))
            check(content == data, f"HTTPS 파일 불일치 {name}")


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


class CbtRelease:
    """One isolated CBT profile, with content-addressed private files and optional enrollment."""

    def __init__(self, release, editor, enrollment, *, api=False):
        self.prefix = "cbt-api" if api else "cbt"
        self.login = PRIVATE / f"{self.prefix}-login"
        digest = hashlib.sha256(editor).hexdigest()
        controller = release.get("app/cbt.php", b"")
        kind = "API_PAGE" if api else "EDITOR"
        check(f"const ROSSI_CBT_{kind} = '{digest}';".encode() in controller
              and b'@@CSRF@@' in editor
              and b'assets/' not in editor and 0 < len(editor) <= 512 * 1024,
              "CBT 편집기 버전 확인 필요")
        check(not enrollment or re.fullmatch("[a-f0-9]{64}", enrollment), "CBT 등록 지문 형식 오류")
        self.enrollment = enrollment
        self.editor = editor
        self.path = PRIVATE / f"{self.prefix}-{digest}.html"
        self.files = [(self.path, editor, f"{self.prefix}-editor")]
        if api:
            check(all(marker in editor for marker in (b'data-mode="browser"', b'id="send"', b'id="share"',
                  b'action="/cbt/api/"')) and b'value="download"' not in editor and b'Rossi-API.zip' not in editor,
                  "API CBT 웹 편집기 버전 확인 필요")
        else:
            check(b'data-mode="offline"' in editor, "CBT 편집기 버전 확인 필요")
        self.previous = self.replacement = None
        self.added = []

    def add_ai_page(self, release, name, data):
        """Stage and roll back a private page with its existing credential profile."""
        check(name in AI_PAGES and (self.prefix == "cbt-api") == (name == "ai-api"),
              "AI CBT 인증 연결 확인 필요")
        digest = hashlib.sha256(data).hexdigest()
        kind = name.upper().replace("-", "_")
        mode = {"ai-tc": b"ai-tc", "ai-automation": b"offline", "ai-api": b"browser"}[name]
        check(f"const ROSSI_CBT_{kind} = '{digest}';".encode() in release.get("app/cbt.php", b"")
              and data.count(f'action="/cbt/{name}/"'.encode()) == 1
              and b'data-mode="' + mode + b'"' in data and b'id="ai-' in data
              and all(marker in data for marker in (b'@@NONCE@@', b'@@CSRF@@', b'@@TTL@@'))
              and b'assets/' not in data and 0 < len(data) <= 512 * 1024,
              "AI CBT 화면 버전 확인 필요")
        self.files.append((PRIVATE / f"cbt-{name}-{digest}.html", data, f"cbt-{name}"))

    def add_tool_page(self, release, name, data):
        """Keep the promoted build independent of the matching CBT editor."""
        check(name in LOCKED_TOOLS and (self.prefix == "cbt-api") == (name == "api"),
              "운영 도구 인증 연결 확인 필요")
        sha = hashlib.sha256(data).hexdigest()
        markers = (b'data-mode="browser"', b'id="send"', b'id="share"') if name == "api" else (
            b'data-mode="offline"', b'id="composer"', b'id="pick-device"')
        check(f"const ROSSI_TOOL_{name.upper()}_PAGE = '{sha}';".encode() in release.get("app/cbt.php", b"")
              and data.count(f'action="/tools/{name}/"'.encode()) == 1
              and data.count(b'name="action" value="tool-logout"') == 1
              and all(marker in data for marker in (*markers, b'@@NONCE@@', b'@@CSRF@@', b'@@TTL@@'))
              and not any(marker in data for marker in (b'/cbt/', b'assets/', b'id="ai-', b'value="download"'))
              and 0 < len(data) <= 512 * 1024, "운영 도구 화면 버전 확인 필요")
        self.files.append((PRIVATE / f"tool-{name}-{sha}.html", data, f"tool-{name}"))

    @staticmethod
    def record(sftp, path):
        data = read_file(sftp, path, 192, 0o600)
        check(data is None or re.fullmatch(rb"[a-f0-9]{64}:[a-f0-9]{32}:\$2y\$11\$[./A-Za-z0-9]{53}", data),
              "CBT 인증 설정 형식 확인 필요")
        return data

    def prepare(self, sftp, stage):
        self.previous = self.record(sftp, self.login)
        check(self.previous or self.enrollment, "CBT 첫 등록 필요")
        if self.previous and self.previous.split(b":", 1)[0] == self.enrollment.encode():
            self.enrollment = ""  # An already completed release may be verified again.
        for path, data, label in self.files:
            actual = read_file(sftp, path, len(data), 0o600)
            check(actual in (None, data), "CBT 편집기 원본 불일치")
            if actual is None:
                source = stage / (label + ".next")
                put(sftp, source, data, 0o600)
                self.added.append((path, data, label))
                sftp.rename(str(source), str(path))
        if self.previous and self.enrollment:
            put(sftp, stage / f"{self.prefix}-login.bak", self.previous, 0o600)

    def activate(self, sftp, stage):
        if self.enrollment:
            ticket = PRIVATE / f"{self.prefix}-allow-{self.enrollment}"
            candidate = PRIVATE / f"{self.prefix}-request-{self.enrollment}"
            check(self.record(sftp, candidate) is None, "기존 CBT 등록 요청 확인 필요")
            # Check the staged file before making it visible to a polling client.
            source = stage / f"{self.prefix}-approval.next"
            put(sftp, source, self.enrollment.encode(), 0o600)
            sftp.rename(str(source), str(ticket))
            print("CBT 등록 요청 대기 중")
            try:
                for _ in range(90):
                    data = self.record(sftp, candidate)
                    if data:
                        break
                    time.sleep(2)
                check(data and data.startswith(self.enrollment.encode() + b":"),
                      "CBT 등록 확인 시간 초과 또는 불일치")
                check(self.record(sftp, self.login) == self.previous, "CBT 인증 설정 변경 감지")
                self.replacement = data
                if self.previous:
                    sftp.posix_rename(str(candidate), str(self.login))
                else:
                    sftp.rename(str(candidate), str(self.login))
            finally:
                try:
                    sftp.remove(str(ticket))
                except FileNotFoundError:
                    pass
        check(self.record(sftp, self.login) == (self.replacement or self.previous),
              "CBT 인증 설정 대조 실패")
        for path, data, _ in self.files:
            check(read_file(sftp, path, len(data), 0o600) == data, "CBT 편집기 대조 실패")

    def restore(self, sftp, stage):
        if self.replacement:
            current = self.record(sftp, self.login)
            if current != self.previous:
                check(current == self.replacement, "CBT 인증 설정 변경 감지")
                if self.previous:
                    restore = stage / f"{self.prefix}-login.restore"
                    put(sftp, restore, self.previous, 0o600)
                    sftp.posix_rename(str(restore), str(self.login))
                else:
                    sftp.rename(str(self.login), str(stage / f"{self.prefix}-login.withdrawn"))
                check(self.record(sftp, self.login) == self.previous, "CBT 인증 설정 복구 확인 필요")
        for path, data, label in reversed(self.added):
            actual = read_file(sftp, path, len(data), 0o600)
            if actual is not None:
                check(actual == data, "CBT 편집기 변경 감지")
                sftp.rename(str(path), str(stage / (label + ".withdrawn")))


def check_cbt_login(conn, route="/cbt/automation/"):
    headers, body = fetch(conn, route, 32768)
    policy = headers.get("Content-Security-Policy", "")
    check(b'id="cbt-login"' in body and b'type="password"' in body and b'id="composer"' not in body
          and b'name="action" value="download"' not in body and b'data-mode="browser"' not in body
          and headers.get("X-Rossi-Workspace") is None
          and b'id="ai-' not in body and b'data-mode="ai-tc"' not in body
          and (route == "/cbt/automation/" or f'action="{route}"'.encode() in body)
          and headers.get_all("X-Frame-Options") == ["DENY"] and "frame-ancestors 'none'" in policy
          and "connect-src 'none'" in policy and "no-store" in headers.get("Cache-Control", ""),
          "CBT 전용 로그인 보호 확인 실패")


def verify_https(changes, *, cbt, api=False, ai=False, locked=False, after=True):
    with closing(http.client.HTTPSConnection(SITE, timeout=20)) as conn:
        verify_site(conn, changes, after)
        if locked:
            for slug in LOCKED_TOOLS:
                check_login(conn, f"/tools/{slug}/", after)
        if cbt:
            check_cbt_login(conn)
        if api:
            check_cbt_login(conn, "/cbt/api/")
        if ai:
            for name in AI_PAGES:
                check_cbt_login(conn, f"/cbt/{name}/")


def publish(sftp, old, new, stage, versions, cbt=None, api=None):
    # Dependencies precede the controller. Replace the dashboard script just before it.
    priority = {".htaccess": 1, "static/work-links.js": 2, "index.php": 3}
    order = sorted(new, key=lambda name: (priority.get(name, 0), name))
    changes = {name: new[name] for name in order if new[name] != old.get(name)}
    print("공개 파일과 보호 폴더 대조 중")
    already = audit(sftp, old, new)
    profiles = [profile for profile in (cbt, api) if profile is not None]
    if already and not profiles:
        verify_https(changes, cbt=False)
        return f"이미 반영된 공개 파일 {len(new)}개와 HTTPS 확인 완료. 변경 없음."

    verify_changes = changes
    if already:
        changes = {}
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
    phase = "CBT 보호 파일 준비"
    try:
        for profile in profiles:
            profile.prepare(sftp, stage)
        phase = "SFTP 파일 교체"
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
        for profile in profiles:
            phase = "CBT 등록 및 보호 파일 대조"
            profile.activate(sftp, stage)
        phase = "HTTPS 검증"
        verify_https(verify_changes, cbt=cbt is not None, api=api is not None,
                     locked=b"const ROSSI_LOCKED_TOOLS" in new.get("app/auth.php", b""),
                     ai=b"const ROSSI_CBT_AI_TC" in new.get("app/cbt.php", b""))
    except Exception as error:
        failed = rollback(sftp, stage, attempted, old, new)
        for profile in reversed(profiles):
            try:
                profile.restore(sftp, stage)
            except Exception:
                failed.append(profile.prefix + " 보호 파일")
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
    cbt = CbtRelease(release, Path("tmp/cbt-editor.html").read_bytes(), os.environ.get("CBT_ENROLLMENT", ""))
    api = CbtRelease(release, Path("tmp/cbt-api.html").read_bytes(), os.environ.get("CBT_API_ENROLLMENT", ""), api=True)
    for name in AI_PAGES:
        profile = api if name == "ai-api" else cbt
        profile.add_ai_page(release, name, Path(f"tmp/cbt-{name}.html").read_bytes())
    for name in LOCKED_TOOLS:
        profile = api if name == "api" else cbt
        profile.add_tool_page(release, name, Path(f"tmp/tool-{name}.html").read_bytes())
    run_id = os.environ["GITHUB_RUN_ID"] + "-" + os.environ["GITHUB_RUN_ATTEMPT"]
    check(re.fullmatch(r"[0-9]+-[0-9]+", run_id), "실행 번호 불일치")
    stage = PRIVATE / ("backup-" + run_id)

    for host in ("rossiweb.iwinv.net", SITE):
        addresses = socket.getaddrinfo(host, 22, socket.AF_INET, socket.SOCK_STREAM)
        check({a[4][0] for a in addresses} == {IP}, f"서버 IP 불일치 {host}")
    verify_https({}, cbt="app/cbt.php" in previous and not cbt.enrollment,
                 locked=b"const ROSSI_LOCKED_TOOLS" in previous.get("app/auth.php", b""),
                 api=b"const ROSSI_CBT_API_PAGE" in previous.get("app/cbt.php", b"") and not api.enrollment,
                 ai=b"const ROSSI_CBT_AI_TC" in previous.get("app/cbt.php", b"") and not (api.enrollment or cbt.enrollment),
                 after=False)
    print("DNS 및 기존 운영 경로 HTTPS 확인 완료")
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
            return publish(sftp, previous, release, stage, versions, cbt, api)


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
