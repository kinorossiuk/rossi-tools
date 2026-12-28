"""Local-only fixtures shared by browser and transport tests."""
from contextlib import contextmanager
import gzip
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import sys
import tempfile
import threading
import time

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from server import Editor, new_auth
from transport import MAX_RESPONSE


class Target(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def serve(self):
        self.server.received.set()
        self.server.count += 1
        path = self.path.partition("?")[0]
        if path == "/slow":
            time.sleep(2)
        body = self.rfile.read(int(self.headers.get("Content-Length", 0))).decode()
        output = json.dumps({
            "path": self.path, "method": self.command, "body": body,
            "auth": self.headers.get("Authorization"), "key": self.headers.get("X-API-Key"),
            "cookie": self.headers.get("Cookie"), "type": self.headers.get("Content-Type"),
            "tags": self.headers.get_all("X-Tag"), "message": "검증 완료",
            "unsafe": '<img src="/unused" onerror="document.body.remove()">',
        }, ensure_ascii=False).encode()
        self.send_response(302 if path == "/redirect" else (201 if self.command == "POST" else 200))
        if path == "/redirect":
            self.send_header("Location", "/other")
        if path in ("/gzip", "/compressed-size"):
            output = gzip.compress(output if path == "/gzip" else b"a" * (MAX_RESPONSE + 1))
            self.send_header("Content-Encoding", "gzip")
        elif path == "/size":
            output = b"x" * (MAX_RESPONSE + 1)
        if path == "/korean":
            output = "안녕하세요".encode("euc-kr")
            self.send_header("Content-Type", "text/plain; charset=euc-kr")
        else:
            self.send_header("Content-Type", "application/json")
        self.send_header("X-QA", "local")
        self.send_header("Set-Cookie", "dummy=example")
        self.send_header("Content-Length", str(len(output) + (5 if path == "/short" else 0)))
        self.end_headers()
        if self.command != "HEAD":
            try:
                self.wfile.write(output)
            except (BrokenPipeError, ConnectionResetError):
                pass

    do_GET = do_HEAD = do_POST = do_PUT = do_PATCH = do_DELETE = do_OPTIONS = serve


def target_server():
    server = ThreadingHTTPServer(("127.0.0.1", 0), Target)
    server.received = threading.Event()
    server.count = 0
    server.origin = f"http://127.0.0.1:{server.server_port}"
    return server


@contextmanager
def running(server):
    with server:
        worker = threading.Thread(target=server.serve_forever, args=(0.05,), daemon=True)
        worker.start()
        try:
            yield server
        finally:
            server.shutdown()
            worker.join()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "api.auth"
        new_auth(path, sys.stdin.readline().strip())
        with running(Editor(0, path)) as editor, running(target_server()) as target:
            print(json.dumps({"url": editor.origin + "/api/", "target": target.origin}), flush=True)
            sys.stdin.read()
