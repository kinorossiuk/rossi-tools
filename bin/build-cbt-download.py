"""Assemble the two private API CBT files without running any feature-branch code."""
import hashlib
from io import BytesIO
from pathlib import Path
import subprocess
import zipfile

SOURCE = "ce06147aa9b7e1d7c86e99289dc79d933494b2ca"
FILES = (
    "README.md", "Start-DeX.sh", "Start.command", "Start-Windows.cmd",
    "server.py", "transport.py", "curl_import.py",
    "web/login.html", "web/index.html", "web/app.css", "web/app.js", "web/model.js",
    "web/transfer.js", "web/library.js", "web/ui.js",
)


def source(name):
    return subprocess.check_output(["git", "show", f"{SOURCE}:dev-tools/api/{name}"]).decode("utf-8")


def build():
    stream = BytesIO()
    with zipfile.ZipFile(stream, "w") as archive:
        for name in FILES:
            body = source(name)
            if name.endswith(".cmd"):
                body = body.replace("\n", "\r\n")
            entry = zipfile.ZipInfo("Rossi-API/" + name)
            entry.create_system = 3
            entry.external_attr = (0o100755 if name.endswith((".sh", ".command")) else 0o100644) << 16
            archive.writestr(entry, body.encode(), compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
    data = stream.getvalue()
    page = source("cbt.html")
    expected = {"NONCE": 2, "CSRF": 2, "TTL": 1, "SIZE": 1, "SHA256": 1}
    if any(page.count("@@" + k + "@@") != n for k, n in expected.items()):
        raise ValueError("Review API download template")
    page = page.replace("@@SIZE@@", str((len(data) + 1023) // 1024))
    page = page.replace("@@SHA256@@", hashlib.sha256(data).hexdigest())
    return page.encode(), data


if __name__ == "__main__":
    html, package = build()
    controller = Path("app/cbt.php").read_text(encoding="utf-8")
    for kind, data in (("PAGE", html), ("ZIP", package)):
        digest = hashlib.sha256(data).hexdigest()
        if f"const ROSSI_CBT_API_{kind} = '{digest}';" not in controller:
            raise SystemExit("Check API CBT " + kind + " SHA-256 in app/cbt.php: " + digest)
    output = Path("tmp")
    output.mkdir(exist_ok=True)
    (output / "cbt-api.html").write_bytes(html)
    (output / "Rossi-API.zip").write_bytes(package)
    print("API CBT 비공개 안내와 로컬 ZIP 검증 완료", SOURCE[:7], digest[:12])
