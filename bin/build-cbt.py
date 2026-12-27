"""Build only the reviewed browser editor. Never execute scripts from a feature branch."""
import hashlib
from pathlib import Path
import re
import subprocess

SOURCE = "7ebab1b3b911bfeeec7078c0865a9361a6e9cf71"
SCRIPTS = ("scenario.js", "demo.js", "ios-targets.js", "android-targets.js",
           "screen.js", "editor.js")


def source(name):
    return subprocess.check_output(
        ["git", "show", f"{SOURCE}:dev-tools/automation/{name}"]
    ).decode("utf-8")


def build():
    page = source("editor.html")
    page = page.replace('data-mode="preview"', 'data-mode="offline"')
    # The authenticated response sets a stricter CSP with fresh per-request nonces.
    page = re.sub(r'  <meta http-equiv="Content-Security-Policy".*?>\n', "", page)
    page = page.replace('<link rel="stylesheet" href="assets/editor.css">',
                        '<style nonce="@@NONCE@@">' + source("editor.css") + '</style>')
    if tuple(re.findall(r'<script defer src="assets/([\w.-]+)"></script>', page)) != SCRIPTS:
        raise ValueError("Review the editor script list before changing the source revision")
    page = re.sub(r'  <script defer src="assets/[\w.-]+"></script>\n', "", page)
    page = page.replace('action="logout"><button>로그아웃</button>',
                        'action="/cbt/automation/"><input type="hidden" name="action" value="logout">'
                        '<input type="hidden" name="csrf" value="@@CSRF@@"><button>CBT 종료</button>')
    scripts = [source(name) for name in SCRIPTS] + [Path("bin/cbt-session.js").read_text(encoding="utf-8")]
    if any("</script" in js.lower() for js in scripts):
        raise ValueError("Unsafe inline script")
    inline = "".join('<script nonce="@@NONCE@@">' + js + '</script>' for js in scripts)
    page = page.replace("</body>", inline + "</body>")
    if ("assets/" in page or 'data-mode="offline"' not in page or page.count("@@CSRF@@") != 1
            or page.count("@@NONCE@@") != len(scripts) + 1 or page.count("@@TTL@@") != 1):
        raise ValueError("Unexpected CBT template")
    return page.encode()


if __name__ == "__main__":
    data = build()
    digest = hashlib.sha256(data).hexdigest()
    if f"const ROSSI_CBT_EDITOR = '{digest}';" not in Path("app/cbt.php").read_text(encoding="utf-8"):
        raise SystemExit("Check the private editor SHA-256 in app/cbt.php: " + digest)
    output = Path("tmp/cbt-editor.html")
    output.parent.mkdir(exist_ok=True)
    output.write_bytes(data)
    print("CBT 편집기 검증 완료", SOURCE[:7], digest[:12])
