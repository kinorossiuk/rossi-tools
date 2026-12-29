"""Build only the reviewed browser editor. Never execute scripts from a feature branch."""
import base64
import hashlib
import io
import json
from pathlib import Path
import re
import subprocess
import zipfile

SOURCE = "4e940af80c3239b2a0350ebda6321f8bfb645d9a"
SCRIPTS = ("scenario.js", "demo.js", "ios-targets.js", "android-targets.js",
           "screen.js", "editor.js")
CBT = Path(__file__).parent / "cbt"
INSTALLERS = {"dex": "dex.sh", "mac": "macos.command", "win": "windows.cmd"}


def source(name):
    return subprocess.check_output(
        ["git", "show", f"{SOURCE}:dev-tools/automation/{name}"]
    ).decode("utf-8")


def fragment(name):
    return (CBT / name).read_text(encoding="utf-8")


def once(text, marker, replacement):
    if text.count(marker) != 1:
        raise ValueError("Review CBT integration point: " + marker)
    return text.replace(marker, replacement)


def section(text, start, stop, replacement):
    if text.count(start) != 1 or text.count(stop) != 1:
        raise ValueError("Review CBT section: " + start)
    return text[:text.index(start)] + replacement + text[text.index(stop, text.index(start)):]


def cbt_page(page):
    page = once(page, '<noscript>', source("picker.html") + '<noscript>')
    page = section(page, '<div id="online-guide">', '<h3>시나리오 작성</h3>', source("picker-guide.html"))
    # The source button lives inside the empty list and disappears after step one.
    start = '<button id="example">예시로 시작</button>'
    run = '<button id="try-demo" hidden aria-haspopup="dialog" title="이 브라우저에서 내장 주문 조회 단계를 시험합니다">예시 실행</button>'
    page = once(once(page, start, ''), run, '')
    tools = '<div class="tools" role="group" aria-label="자동화 도구 선택">'
    page = once(page, tools, '<div class="practice" role="group" aria-label="예시 연습">'
                + start + run + '</div>\n        ' + tools)
    page = once(page, 'PC 웹에서 <b>예시로 시작 → 예시 실행</b>을 누르면',
                '상단에서 PC 웹을 고르고 <b>예시로 시작 → 예시 실행</b>을 누르면')
    page = once(page, '다른 주소를 입력하면 예시 실행이 사라집니다.',
                '다른 주소를 입력하면 예시 실행이 사라집니다. <b>내 작업으로</b>를 누르면 작성하던 내용이 돌아옵니다. '
                '예시에서 바꾼 내용은 이 탭의 예시에만 남습니다.')
    settings = '<div class="fields" id="settings">'
    page = once(page, settings, settings + "\n" + fragment("environment.html"))
    page = section(page, '<label class="wide">시작 URL', '<div class="wide screen-start" id="screen-start"',
                   fragment("url.html"))
    page = once(page, '<div class="instructions">', fragment("guide.html")
                + '<div class="instructions" id="writing-guide" hidden>'
                + '<h3>시작 URL</h3><p>주소만 입력하면 HTTPS로 시작합니다. HTTP가 필요하면 왼쪽에서 고르세요. '
                  '전체 주소를 붙여넣으면 프로토콜도 함께 바뀝니다.</p>')
    # Replace the generic machine-wide install instructions with the selected OS guide.
    page = section(page, '<p>Node.js가 설치된 컴퓨터에서', '<p>각 단계의 전체 화면을',
                   '<p>실행할 때는 저장 형식을 JavaScript로 선택하세요. .txt는 코드 열람용입니다.</p>')
    page = section(page, '<p>Python과 Node.js가 설치된 컴퓨터에서', '<p id="android-guide">', '')
    return section(page, '<p>다른 터미널에서 다운로드 폴더로', '<p>요소는 최대 10초', '')


def cbt_scripts(editor):
    # The pinned editor owns draft changes, validation, code generation and file downloads.
    editor = section(editor, "  function activate(config, replacement) {",
                     "    const current = draft.config;", fragment("examples.js")
                     + "\n  function activate(config, replacement, store = drafts) {\n"
                     + "    draft = selectDraft(config, replacement, store);\n")
    editor = once(editor, "if (!canReplace(config, '예시로 바꿀까요?')) return;",
                  "if (switchExample(config)) return;")
    editor = once(editor, "activate(config, example);", "activate(config, example, examples);")
    editor = once(editor, "if (canReplace(config, '초기화할까요?')) {",
                  "if (resetExample(config)) return;\n    if (canReplace(config, '초기화할까요?')) {")
    hook = "    setOptions(byId('action'), actionTypes(current)"
    editor = once(editor, hook, "    RossiCBT.activate(draft);\n" + hook)
    editor = once(editor, "draft.config[target.name] = target.value;",
                  "draft.config[target.name] = target.name === 'url' ? RossiCBT.readUrl(draft) : target.value;")
    editor = section(editor, "  byId('help').addEventListener(", "  activate(defaults('playwright'));",
                     "  RossiCBT.bind(() => draft.config, download);\n\n")
    files = {host: fragment("setup/" + name) for host, name in INSTALLERS.items()}
    if any(script.count("@TARGET@") != 1 for script in files.values()):
        raise ValueError("Unexpected installer template")
    encoded = json.dumps(files, ensure_ascii=False).replace("<", r"\u003c")
    return [once(fragment("settings.js"), "/* INSTALLERS */ null", encoded), editor]


def screen_picker(reader_route=None):
    # No user input or build-machine metadata in the private downloads. Keep the
    # bytes reproducible across Python/zlib versions for editor digest checks.
    reader = source("connector/bridge.py")
    if reader_route:
        reader = once(reader, "https://rossiuk.xyz/cbt/automation/", "https://rossiuk.xyz" + reader_route)
    dex = once(source("connector/dex.sh"), "# ROSSI_READER\n", reader)
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w") as package:
        def add(name, text):
            info = zipfile.ZipInfo("Rossi-Screen/" + name)
            info.create_system = 3
            info.external_attr = (0o100755 if name.endswith(".command") else 0o100644) << 16
            package.writestr(info, text.encode("utf-8"))

        add("bridge.py", reader)
        add("web-targets.js", source("web-targets.js"))
        mac, win = source("connector/macos.command"), source("connector/windows.cmd")
        for name in ("Android", "iOS", "Chromium", "Firefox", "WebKit"):
            add("macOS/" + name + ".command", once(mac, "@TARGET@", name.lower()))
            add("Windows/" + name + ".cmd", once(win, "@TARGET@", name.lower()).replace("\n", "\r\n"))
    files = dict(dex=base64.b64encode(dex.encode()).decode(),
                 desktop=base64.b64encode(output.getvalue()).decode())
    return once(source("picker.js"), "/* READERS */ null", json.dumps(files))


def build(reader_route=None):
    page = cbt_page(source("editor.html"))
    page = page.replace('data-mode="preview"', 'data-mode="offline"')
    # The authenticated response sets a stricter CSP with fresh per-request nonces.
    page = re.sub(r'  <meta http-equiv="Content-Security-Policy".*?>\n', "", page)
    page = page.replace('<link rel="stylesheet" href="assets/editor.css">',
                        '<style nonce="@@NONCE@@">' + source("editor.css") + '\n' + fragment("settings.css")
                        + '\n' + source("picker.css") + '</style>')
    if tuple(re.findall(r'<script defer src="assets/([\w.-]+)"></script>', page)) != SCRIPTS:
        raise ValueError("Review the editor script list before changing the source revision")
    page = re.sub(r'  <script defer src="assets/[\w.-]+"></script>\n', "", page)
    page = page.replace('action="logout"><button>로그아웃</button>',
                        'action="/cbt/automation/"><input type="hidden" name="action" value="logout">'
                        '<input type="hidden" name="csrf" value="@@CSRF@@"><button>CBT 종료</button>')
    scripts = [source(name) for name in SCRIPTS[:-1]] + [screen_picker(reader_route)] + cbt_scripts(source("editor.js"))
    scripts[0] = once(scripts[0], "|| url.username || url.password)",
                      "|| url.username || url.password || (key === 'url' && !RossiCBT.validStart(config[key])))")
    scripts.append(Path("bin/cbt-session.js").read_text(encoding="utf-8"))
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
