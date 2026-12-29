"""Build the two password-protected tools separately from the evolving CBT pins."""
import hashlib
import importlib.util
from pathlib import Path

SOURCES = {
    "automation": "4e940af80c3239b2a0350ebda6321f8bfb645d9a",
    "api": "1e031064e7693b212798281518b959e0f018a53c",
}


def build(name):
    api = name == "api"
    route = f"/tools/{name}/"
    spec = importlib.util.spec_from_file_location("editor", "bin/build-cbt-api.py" if api else "bin/build-cbt.py")
    builder = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(builder)
    builder.SOURCE = SOURCES[name]
    # Use only reviewed static inputs. In particular, update the pairing
    # instructions before the reader is embedded into DeX and desktop downloads.
    page = (builder.build() if api else builder.build(reader_route=route)).decode()
    changes = [
        (f'action="/cbt/{name}/"', f'action="{route}"'),
        ('name="action" value="logout"', 'name="action" value="tool-logout"'),
        ("'CBT · '", "'세션 · '"),
    ]
    if api:
        changes.extend([
            ("new BroadcastChannel('rossi-api-cbt')", "new BroadcastChannel('rossi-tool-api')"),
            ("title=\"로그아웃\" aria-label=\"로그아웃\"", "title=\"API 도구 잠금\" aria-label=\"API 도구 잠금\""),
            (">API CBT<", ">API 검증<"),
            ("CBT 로그인이", "도구 사용 시간이"),
            ("CBT 연결을", "운영 사이트 연결을"),
            ("CBT 접근이", "도구 접근이"),
            ("CBT 로그인을", "도구 로그인을"),
            ("편집기 열기는 CBT 로그인 필요", "운영 로그인과 API 비밀번호 필요"),
        ])
    else:
        changes.extend([
            ("new BroadcastChannel('rossi-cbt')", "new BroadcastChannel('rossi-tool-automation')"),
            ("const home = '/cbt/automation/';", f"const home = '{route}';"),
            (">CBT 종료<", ">도구 잠금<"),
            ("곧 CBT가 종료됩니다.", "곧 도구가 잠깁니다."),
            ("CBT 로그인은 24시간 유지됩니다.", "운영 로그아웃 시 도구도 잠깁니다."),
            ("See the CBT guide", "See the automation guide"),
        ])
        page = page.replace("CBT 가이드의", "자동화 가이드의")
    for old, new in changes:
        if page.count(old) != 1:
            raise ValueError(f"Review {name} integration point: {old}")
        page = page.replace(old, new)
    if "/cbt/" in page or page.count(f'action="{route}"') != 1 or len(page.encode()) > 512 * 1024:
        raise ValueError("Unexpected production tool content")
    return page.encode()


if __name__ == "__main__":
    controller = Path("app/cbt.php").read_text(encoding="utf-8")
    Path("tmp").mkdir(exist_ok=True)
    for name, commit in SOURCES.items():
        data = build(name)
        digest = hashlib.sha256(data).hexdigest()
        if f"const ROSSI_TOOL_{name.upper()}_PAGE = '{digest}';" not in controller:
            raise SystemExit(f"Check {name} SHA-256 in app/cbt.php: {digest}")
        Path(f"tmp/tool-{name}.html").write_bytes(data)
        print("운영 도구 검증 완료", name, commit[:7], digest[:12])
