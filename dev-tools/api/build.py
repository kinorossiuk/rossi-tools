"""Build the separate, local-only API client. No repository or user settings."""
from pathlib import Path
import zipfile

ROOT = Path(__file__).resolve().parent
FILES = (
    "README.md", "Start-DeX.sh", "Start.command", "Start-Windows.cmd",
    "server.py", "transport.py", "curl_import.py",
    "web/login.html", "web/index.html", "web/app.css", "web/app.js", "web/model.js",
    "web/transfer.js", "web/library.js", "web/ui.js", "web/local.js",
)


def build(output):
    output.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(output, "w") as package:
        for name in FILES:
            path = ROOT / ("tests/loopback.md" if name == "README.md" else name)
            if path.is_symlink() or not path.resolve().is_relative_to(ROOT):
                raise ValueError("예상하지 않은 파일입니다.")
            body = path.read_text("utf-8")
            if name.endswith(".cmd"):
                body = body.replace("\n", "\r\n")
            entry = zipfile.ZipInfo("Rossi-API/" + name)
            entry.create_system = 3
            entry.external_attr = (0o100755 if name.endswith((".sh", ".command")) else 0o100644) << 16
            package.writestr(entry, body.encode(), compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)


if __name__ == "__main__":
    file = ROOT.parents[1] / "tmp" / "Rossi-API.zip"
    build(file)
    print(file)
