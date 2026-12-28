"""Recognise a single cURL request as data. Never invoke a shell or open a file."""
import shlex
from transport import METHODS, Problem


def parse_curl(text):
    if not isinstance(text, str) or len(text) > 256 * 1024:
        raise Problem("cURL 한 개를 256KB 이내로 붙여넣으세요.")
    text = text.strip().replace("\\\r\n", " ").replace("\\\n", " ")
    if "\0" in text or "$(" in text or chr(96) in text:
        raise Problem("셸 확장과 명령 치환은 지원하지 않습니다.")
    try:
        tokens = shlex.split(text)
    except ValueError:
        raise Problem("cURL의 따옴표를 확인하세요.") from None
    if not tokens or tokens[0] != "curl":
        raise Problem("curl로 시작하는 명령 하나를 붙여넣으세요.")
    method = url = notice = ""
    body, headers, auth = [], [], {}
    mode = "none"
    index = 1
    while index < len(tokens):
        flag = tokens[index]
        index += 1
        if flag in ("--location", "-L"):
            notice = "리디렉션 옵션은 제외했습니다. 첫 응답을 확인하세요."
            continue
        if flag in ("-s", "--silent", "--show-error", "-sS", "--globoff", "--compressed", "-i", "--include"):
            continue
        if not flag.startswith("-"):
            value, flag = flag, "--url"
        elif flag.startswith("--") and "=" in flag:
            flag, value = flag.split("=", 1)
        elif flag[:2] in ("-H", "-X", "-d", "-u", "-b") and len(flag) > 2:
            flag, value = flag[:2], flag[2:]
        elif index < len(tokens):
            value = tokens[index]
            index += 1
        else:
            raise Problem("지원하지 않는 옵션이 있거나 값이 누락됐습니다.")
        if flag == "--url" and not url:
            url = value
        elif flag in ("-X", "--request"):
            method = value.upper()
        elif flag in ("-H", "--header") and ":" in value and not value.startswith("@"):
            key, content = value.split(":", 1)
            headers.append([key.strip(), content.strip()])
        elif flag in ("-b", "--cookie") and "=" in value:
            headers.append(["Cookie", value])
        elif flag in ("-u", "--user") and ":" in value:
            user, password = value.split(":", 1)
            auth = {"type": "basic", "user": user, "password": password}
        elif flag in ("-d", "--data", "--data-raw", "--data-binary", "--json"):
            if value.startswith("@") and flag != "--data-raw":
                raise Problem("파일 참조는 불러올 수 없습니다. 본문을 직접 입력하세요.")
            mode = "json" if flag == "--json" else "raw"
            body.append(value)
        else:
            raise Problem("한 URL의 기본 cURL 옵션만 지원합니다. 파일, 인증서 검증 해제 등은 제외하세요.")
    if not url or method and method not in METHODS:
        raise Problem("URL과 HTTP 메서드를 확인하세요.")
    if method in {"GET", "HEAD"} and body:
        raise Problem("GET과 HEAD에는 본문을 보낼 수 없습니다.")
    if len(headers) > 100:
        raise Problem("헤더는 최대 100개까지 가져올 수 있습니다.")
    fields = {key.lower(): value for key, value in headers}
    if mode == "json" and "accept" not in fields:
        headers.append(["Accept", "application/json"])
    if body and "json" in fields.get("content-type", "").lower():
        mode = "json"
    if body and mode == "raw" and "content-type" not in fields:
        headers.append(["Content-Type", "application/x-www-form-urlencoded"])
    return {"name": "cURL 요청", "url": url, "method": method or ("POST" if body else "GET"), "notice": notice,
            "headers": headers, "auth": auth, "mode": mode, "body": "&".join(body)}
