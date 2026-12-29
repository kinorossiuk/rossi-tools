"""Assemble the three private CBT pages from fixed Git objects, never feature scripts."""
import hashlib
import importlib.util
from pathlib import Path
import re
import subprocess

SOURCES = {
    "ai-tc": "4c4d31b8d19ba89f900b6547af72ca2af64401c3",
    "ai-api": "9ad4bfcda89194edcbe0679b09370a8cb4851a28",
    "ai-automation": "fb9d8fe79068a4b024371eb054d69c0e341b9641",
}


def once(text, old, new):
    if text.count(old) != 1:
        raise ValueError("Review AI CBT integration point: " + old)
    return text.replace(old, new)


def tc_page(commit):
    def read(name):
        return subprocess.check_output(["git", "show", f"{commit}:dev-tools/ai-tc/{name}"]).decode()

    page, css, script = read("index.html"), read("tc.css"), read("tc.js")
    session = Path("bin/cbt-session.js").read_text(encoding="utf-8")
    if "</script" in script.lower() or "</style" in css.lower():
        raise ValueError("Unexpected TC inline content")
    page = once(page, '<link rel="stylesheet" href="tc.css">', '<style nonce="@@NONCE@@">' + css + '</style>')
    return once(page, '<script src="tc.js"></script>',
                '<script nonce="@@NONCE@@">' + script + '\n' + session + '</script>')


def build(name):
    commit = SOURCES[name]
    route = f"/cbt/{name}/"
    if name == "ai-tc":
        page = tc_page(commit)
    else:
        # Reuse the reviewed builders from main. Only their data source changes.
        api = name == "ai-api"
        spec = importlib.util.spec_from_file_location("editor", "bin/build-cbt-api.py" if api else "bin/build-cbt.py")
        builder = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(builder)
        builder.SOURCE = commit
        page = builder.build().decode()
        original = "/cbt/api/" if api else "/cbt/automation/"
        page = once(page, f'action="{original}"', f'action="{route}"')
    if name != "ai-api":
        page = once(page, "const home = '/cbt/automation/';", f"const home = '{route}';")
        page = once(page, "new BroadcastChannel('rossi-cbt')", f"new BroadcastChannel('rossi-{name}-cbt')")
    if (page.count(f'action="{route}"') != 1 or page.count(f"new BroadcastChannel('rossi-{name}-cbt')") != 1
            or page.count('@@CSRF@@') != 1 or page.count('@@TTL@@') != 1
            or page.count('@@NONCE@@') != page.count('<script nonce="@@NONCE@@">') + 1
            or re.search(r'<script\b(?! nonce="@@NONCE@@">)|<link\b(?! rel="icon" href="data:,">)', page, re.I)
            or 'id="ai-' not in page or 'assets/' in page or len(page.encode()) > 512 * 1024):
        raise ValueError("Review private page and session integration for " + name)
    return page.encode()


if __name__ == "__main__":
    controller = Path("app/cbt.php").read_text(encoding="utf-8")
    Path("tmp").mkdir(exist_ok=True)
    for name, commit in SOURCES.items():
        data = build(name)
        digest = hashlib.sha256(data).hexdigest()
        kind = name.upper().replace("-", "_")
        if f"const ROSSI_CBT_{kind} = '{digest}';" not in controller:
            raise SystemExit(f"Check private {name} SHA-256 in app/cbt.php: {digest}")
        Path(f"tmp/cbt-{name}.html").write_bytes(data)
        print("비공개 CBT 검증 완료", name, commit[:7], digest[:12])
