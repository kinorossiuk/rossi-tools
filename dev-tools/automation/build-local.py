"""Build the private offline editor and local preview ZIP outside public_html."""

import argparse
import base64
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import zipfile

source = Path(__file__).resolve().parent
output = source.parents[1] / "tmp" / "rossi-automation-local"
runtime = (
    "android.cjs", "capture.cjs", "public-page.cjs", "ios.cjs", "start.cjs",
    "editor.html", "editor.css", "editor.js", "scenario.js", "demo.js", "screen.js",
    "ios-targets.js", "android-targets.js", "web-targets.js",
    "package.json", "package-lock.json",
)
shared = ("credentials.cjs", "login.css", "pages.cjs", "service.cjs", "setup.cjs")


def integrity(text):
    digest = hashlib.sha256(text.encode()).digest()
    return "'sha256-" + base64.b64encode(digest).decode() + "'"


def offline():
    html = (source / "editor.html").read_text(encoding="utf-8")
    html = html.replace('data-mode="preview"', 'data-mode="offline"')
    html = re.sub(r'<form class="logout".*?</form>', "", html)
    css = (source / "editor.css").read_text(encoding="utf-8")
    html = html.replace('<link rel="stylesheet" href="assets/editor.css">', "<style>" + css + "</style>")
    scripts = []

    def inline(match):
        name = match.group(1)
        if name not in runtime:
            raise ValueError(name)
        scripts.append((source / name).read_text(encoding="utf-8"))
        return ""

    html = re.sub(r'<script defer src="assets/([\w.-]+)"></script>', inline, html)
    if not scripts or any("</script" in js.lower() for js in scripts):
        raise ValueError("Check inline scripts")
    html = html.replace("</body>", "".join("<script>" + js + "</script>" for js in scripts) + "</body>")
    # No network access or external scripts in the file edition.
    html = html.replace("script-src 'self'", "script-src " + " ".join(map(integrity, scripts)))
    html = html.replace("style-src 'self'", "style-src " + integrity(css))
    html = html.replace("connect-src 'self'", "connect-src 'none'").replace("form-action 'self'", "form-action 'none'")
    if "assets/" in html or "connect-src 'none'" not in html:
        raise ValueError("Check offline resources")
    return html.encode()


def build(html_only=False):
    output.mkdir(parents=True, exist_ok=True)
    name = "Rossi-Automation"
    with tempfile.TemporaryDirectory(dir=output) as work:
        root = Path(work) / name
        folder = root / "automation"
        folder.mkdir(parents=True)
        (root / "preview").mkdir()
        html = root / (name + ".html")
        html.write_bytes(offline())
        if html_only:
            print(html.replace(output / html.name))
            return
        for file in runtime:
            shutil.copy(source / file, folder / file)
        for file in shared:
            shutil.copy(source.parent / "preview" / file, root / "preview" / file)
        shutil.copy(source / "Start.command", root)
        shutil.copy(source / "LOCAL.md", root / "README.md")
        shutil.copy(source.parents[1] / "LICENSE", root)
        # The clean install only contains packages verified against the lock.
        subprocess.run(["npm", "ci", "--ignore-scripts", "--no-fund", "--no-audit", "--prefer-offline"],
                       cwd=folder, check=True)
        archive = Path(work) / (name + ".zip")
        allowed = json.loads((folder / "package-lock.json").read_text())["packages"]
        with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as out:
            for file in sorted(root.rglob("*")):
                rel = file.relative_to(root)
                if file.is_symlink() or not file.is_file():
                    continue
                if rel.parts[:2] == ("automation", "node_modules") and "node_modules/" + rel.parts[2] not in allowed:
                    continue
                out.write(file, name + "/" + rel.as_posix())
        for file in [html, archive]:
            target = output / file.name
            file.replace(target)
            print(target)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--html-only", action="store_true", help="Build just the offline HTML without Node.js or npm.")
    build(parser.parse_args().html_only)
