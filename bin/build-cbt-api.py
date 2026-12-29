"""Assemble the private API browser editor from approved static sources only."""
import hashlib
from pathlib import Path
import re
import subprocess

SOURCE = "1e031064e7693b212798281518b959e0f018a53c"
SCRIPTS = ("model", "transfer", "library", "ui", "browser", "share", "portable", "app")


def source(name):
    return subprocess.check_output(["git", "show", f"{SOURCE}:dev-tools/api/web/{name}"]).decode()


def build():
    page = source("index.html")
    css = source("app.css")
    scripts = "\n".join(source(name + ".js") for name in SCRIPTS)
    if "</script" in scripts.lower() or "</style" in css.lower():
        raise ValueError("Unexpected closing tag in API editor source")
    page = re.sub(r'  <script src="[a-z]+\.js" defer></script>\n', "", page)
    replacements = {
        '<link rel="stylesheet" href="app.css">': '<style nonce="@@NONCE@@">\n' + css + '</style>',
        '<body>': '<body data-mode="browser" data-ttl="@@TTL@@">',
        '>로컬 연결<': '>API CBT<',
        '<form action="logout" method="post">': (
            '<form action="/cbt/api/" method="post"><input type="hidden" name="action" value="logout">'
            '<input type="hidden" name="csrf" value="@@CSRF@@">'),
        '</body>': '<script nonce="@@NONCE@@">\n' + scripts + '</script>\n</body>',
    }
    for marker, replacement in replacements.items():
        if page.count(marker) != 1:
            raise ValueError("Review API editor layout")
        page = page.replace(marker, replacement)
    expected = {"NONCE": 2, "CSRF": 1, "TTL": 1}
    if (any(page.count("@@" + k + "@@") != n for k, n in expected.items())
            or re.search(r'<script\b(?! nonce="@@NONCE@@">)|<link\b(?! rel="icon" href="data:,">)', page, re.I)
            or any(value in page for value in ("Rossi-API.zip", 'value="download"', "const ApiLocal =", "/api/demo/"))
            or len(page.encode()) > 512 * 1024):
        raise ValueError("Review private API editor assets")
    return page.encode()


if __name__ == "__main__":
    data = build()
    controller = Path("app/cbt.php").read_text(encoding="utf-8")
    digest = hashlib.sha256(data).hexdigest()
    if f"const ROSSI_CBT_API_PAGE = '{digest}';" not in controller:
        raise SystemExit("Check API CBT SHA-256 in app/cbt.php: " + digest)
    output = Path("tmp/cbt-api.html")
    output.parent.mkdir(exist_ok=True)
    output.write_bytes(data)
    print("API CBT 비공개 웹 편집기 검증 완료", SOURCE[:7], digest[:12])
