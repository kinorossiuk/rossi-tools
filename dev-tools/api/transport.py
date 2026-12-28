"""One user-directed HTTP(S) exchange. No proxy, redirect, cookie jar or retry."""
from __future__ import annotations

import http.client
import ipaddress
import re
import socket
import ssl
import threading
import time
import zlib
from urllib.parse import quote, urlsplit

METHODS = {"GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"}
MAX_BODY = 1024 * 1024
MAX_RESPONSE = 3 * 1024 * 1024
RESERVED = {
    "host", "content-length", "transfer-encoding", "connection", "upgrade",
    "proxy-connection", "proxy-authorization", "te", "trailer", "expect", "accept-encoding",
}


class Problem(Exception):
    """Only fixed, locally authored messages can be displayed as errors."""


def destination(url):
    if not isinstance(url, str) or not url or len(url) > 16384 or re.search(r"[\0-\x1f\x7f\\]", url):
        raise Problem("URL 길이나 제어 문자를 확인하세요.")
    try:
        parts = urlsplit(url)
        if parts.scheme not in {"http", "https"} or not parts.hostname or parts.username is not None:
            raise ValueError
        host = parts.hostname.encode("idna").decode("ascii").lower()
        if "%" in host or not re.fullmatch(r"[a-z0-9._:-]+", host) or parts.netloc.endswith(":"):
            raise ValueError
        if ":" in host:
            host = str(ipaddress.IPv6Address(host))
        default = 443 if parts.scheme == "https" else 80
        port = parts.port if parts.port is not None else default
        if not port:
            raise ValueError
        authority = f"[{host}]" if ":" in host else host
        if port != default:
            authority += f":{port}"
        origin = f"{parts.scheme}://{authority}"
        path = quote(parts.path or "/", safe="/%:@!$&'()*+,;=-._~")
        if parts.query:
            path += "?" + quote(parts.query, safe="/%?:@!$&'()*+,;=-._~")
        return origin, host, port, path
    except (ValueError, UnicodeError):
        raise Problem("계정 정보가 없는 HTTP 또는 HTTPS 주소와 올바른 포트를 입력하세요.") from None


def _headers(rows):
    if not isinstance(rows, list) or len(rows) > 100:
        raise Problem("요청 헤더는 100개까지 보낼 수 있습니다.")
    headers = []
    total = 0
    for row in rows:
        if not isinstance(row, list) or len(row) != 2 or not all(isinstance(s, str) for s in row):
            raise Problem("헤더 이름과 값을 확인하세요.")
        key, value = row
        if not re.fullmatch(r"[A-Za-z0-9!#$%&'*+.^_\x60|~-]+", key) or re.search(r"[\x00-\x08\x0a-\x1f\x7f]", value):
            raise Problem("헤더 이름과 값에 줄바꿈이나 제어 문자를 넣을 수 없습니다.")
        if key.lower() in RESERVED:
            raise Problem("Host, Content-Length, Accept-Encoding 등 연결 관리 헤더는 도구가 설정합니다.")
        if key.lower() in {"authorization", "content-type", "cookie"} and any(k.lower() == key.lower() for k, _ in headers):
            raise Problem("인증, Cookie 또는 Content-Type 헤더가 중복되었습니다.")
        try:
            value.encode("latin-1")
        except UnicodeError:
            raise Problem("헤더 값에 지원하지 않는 문자가 있습니다. 필요한 경우 인코딩하세요.") from None
        total += len(key) + len(value)
        if total > 32768:
            raise Problem("요청 헤더는 합계 32KB까지 지원합니다.")
        headers.append((key, value))
    return headers


def _allowed(address):
    ip = ipaddress.ip_address(address)
    if ip.version == 6 and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    # Localhost and the user's private network are valid test targets.
    if ip.is_unspecified or ip.is_multicast or ip.is_link_local or str(ip) in {
        "100.100.100.200", "fd00:ec2::254", "255.255.255.255"
    } or (ip.is_reserved and not ip.is_loopback):
        raise Problem("지원하지 않는 네트워크 주소입니다. 로컬 호스트나 허용된 개발 서버 주소를 확인하세요.")
    return ip


def _decode(data, response):
    coding = (response.getheader("Content-Encoding") or "identity").strip().lower()
    if coding in {"gzip", "deflate"}:
        decoder = zlib.decompressobj(31 if coding == "gzip" else 15)
        data = decoder.decompress(data, MAX_RESPONSE + 1)
        if len(data) > MAX_RESPONSE or decoder.unconsumed_tail:
            raise Problem("압축을 푼 응답이 3MB를 초과했습니다.")
        if not decoder.eof or decoder.unused_data:
            raise Problem("압축된 응답을 읽지 못했습니다.")
    elif coding != "identity":
        raise Problem("지원하지 않는 응답 압축 방식입니다.")
    charset = response.headers.get_content_charset() or "utf-8"
    if charset.lower() not in {"utf8", "utf-8", "ascii", "iso-8859-1", "euc-kr", "cp949", "utf-16"}:
        charset = "utf-8"
    text = data.decode(charset, errors="replace")
    return text, len(data)


class Exchange:
    def __init__(self, context, own_port):
        self.context = context
        self.own_port = own_port
        self.done = threading.Event()
        self.stop = threading.Event()
        self.sock = None
        self.result = None
        self.error = None

    def cancel(self):
        self.stop.set()
        sock = self.sock
        if sock:
            try:
                sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            sock.close()
        self.done.set()

    def _connect(self, host, port, path, tls, timeout):
        if host.rstrip(".") in {"metadata.google.internal", "instance-data.ec2.internal"}:
            raise Problem("지원하지 않는 네트워크 주소입니다.")
        addresses = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
        for index, (family, kind, proto, _, address) in enumerate(addresses):
            ip = _allowed(address[0])
            if ip.is_loopback and port == self.own_port:
                if tls or host != "127.0.0.1" or path.partition("?")[0] != "/api/demo/orders":
                    raise Problem("편집기 자체에는 내장 예제 경로만 요청할 수 있습니다.")
            if self.stop.is_set():
                raise Problem("요청을 취소했습니다.")
            sock = self.sock = socket.socket(family, kind, proto)
            sock.settimeout(timeout)
            try:
                # Connect to the exact checked address. Only try another DNS
                # address before sending any HTTP bytes.
                sock.connect(address)
            except OSError:
                sock.close()
                if index == len(addresses) - 1:
                    raise
                continue
            if tls:
                sock = self.sock = self.context.wrap_socket(sock, server_hostname=host, do_handshake_on_connect=False)
                sock.do_handshake()
            return sock
        raise Problem("주소를 찾지 못했습니다. 사내 DNS와 VPN 연결을 확인하세요.")

    def _send(self, data):
        start = time.monotonic()
        origin, host, port, path = destination(data.get("url"))
        method = data.get("method")
        if not isinstance(method, str) or method not in METHODS:
            raise Problem("지원하는 HTTP 메서드를 선택하세요.")
        body = data.get("body", "")
        if not isinstance(body, str) or (body and method in {"GET", "HEAD"}):
            raise Problem("GET과 HEAD에는 본문을 보낼 수 없습니다.")
        body = body.encode("utf-8")
        if len(body) > MAX_BODY:
            raise Problem("요청 본문은 1MB까지 보낼 수 있습니다.")
        headers = _headers(data.get("headers", []))
        timeout = data["timeout"]
        connection = http.client.HTTPConnection(host, port, timeout=timeout)
        try:
            tls = origin.startswith("https://")
            connection.sock = self._connect(host, port, path, tls, timeout)
            if self.stop.is_set():
                raise Problem("요청을 취소했습니다.")
            connection.putrequest(method, path, skip_host=True, skip_accept_encoding=True)
            connection.putheader("Host", origin.split("://", 1)[1])
            connection.putheader("Connection", "close")
            connection.putheader("Accept-Encoding", "identity")
            if body or method in {"POST", "PUT", "PATCH"}:
                connection.putheader("Content-Length", str(len(body)))
            for key, value in headers:
                connection.putheader(key, value)
            connection.endheaders(body)
            with connection.getresponse() as response:
                raw = response.read(MAX_RESPONSE + 1)
                if len(raw) > MAX_RESPONSE:
                    raise Problem("응답 본문이 3MB를 초과했습니다.")
                if response.length and not response.chunked:
                    raise Problem("응답이 완료되기 전에 연결이 종료되었습니다.")
                text, size = _decode(raw, response) if raw else ("", 0)
                return {
                    "status": response.status, "reason": response.reason,
                    "headers": response.getheaders(), "body": text,
                    "bytes": size, "ms": round((time.monotonic() - start) * 1000, 1),
                }
        finally:
            connection.close()
            if self.sock:
                self.sock.close()

    def run(self, data, slots):
        try:
            self.result = self._send(data)
        except Problem as exc:
            self.error = str(exc)
        except ssl.SSLCertVerificationError:
            self.error = "TLS 인증서 검증 실패. 서버 이름, 만료일, 회사 CA 인증서를 확인하세요."
        except ssl.SSLError:
            self.error = "TLS 연결 실패. HTTPS 주소와 포트, 인증서 설정을 확인하세요."
        except socket.gaierror:
            self.error = "호스트를 찾지 못했습니다. 주소와 사내 DNS 또는 VPN 연결을 확인하세요."
        except TimeoutError:
            self.error = "제한 시간을 초과했습니다. 서버 처리 여부를 확인하세요."
        except ConnectionRefusedError:
            self.error = "연결이 거부되었습니다. 서버 실행 여부와 포트를 확인하세요."
        except (OSError, ValueError, http.client.HTTPException, zlib.error):
            self.error = "응답을 읽지 못했습니다. 네트워크, 포트와 HTTP 응답을 확인하세요."
        except Exception:
            self.error = "요청 처리 중 오류가 발생했습니다."
        finally:
            slots.release()
            self.done.set()

    def perform(self, data, slots):
        timeout = data.get("timeout")
        if type(timeout) is not int or not (1 <= timeout <= 120):
            raise Problem("제한 시간은 1~120초로 설정하세요.")
        if not slots.acquire(blocking=False):
            raise Problem("진행 중인 요청이 많습니다. 잠시 후 다시 시도하세요.")
        threading.Thread(target=self.run, args=(data, slots), daemon=True).start()
        if not self.done.wait(timeout):
            self.cancel()
            raise Problem("제한 시간을 초과했습니다. 서버 처리 여부를 확인하세요.")
        if self.stop.is_set():
            raise Problem("전송을 취소했습니다. 이미 전달된 요청은 서버에서 처리될 수 있습니다.")
        if self.error:
            raise Problem(self.error)
        return self.result
