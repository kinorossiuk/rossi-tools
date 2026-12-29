"""Read-only connector tests with synthetic screens and an ephemeral local port."""
import http.client
import importlib.util
import json
from pathlib import Path
import threading
import unittest
from unittest.mock import patch, call

module = importlib.util.spec_from_file_location("bridge", Path(__file__).parents[1] / "connector/bridge.py")
bridge = importlib.util.module_from_spec(module)
module.loader.exec_module(bridge)
DEVICES = b"""List of devices attached
emulator-5554 device product:test model:Test_Phone
127.0.0.1:38385 device model:This_Phone
unapproved unauthorized
disconnected offline
"""
ACTIVITIES = b"""
Display #2
 topResumedActivity=ActivityRecord{a u0 com.desktop/.Main t3}
Display #0 (activities from top to bottom):
 topResumedActivity=ActivityRecord{b u0 com.example/.Home t10}
"""
PNG = b"\x89PNG\r\n\x1a\n"
TREE = b"<?xml version=\"1.0\"?><hierarchy></hierarchy>UI hierchary dumped to: /dev/tty"


class Screens(unittest.TestCase):
    @patch.object(bridge, "adb", return_value=DEVICES)
    def test_same_phone_only_and_never_a_supplied_command(self, run):
        self.assertEqual([d["serial"] for d in bridge.android_devices(False)], ["emulator-5554", "127.0.0.1:38385"])
        self.assertEqual([d["serial"] for d in bridge.android_devices(True)], ["127.0.0.1:38385"])
        for serial in ["unapproved", "disconnected", "emulator-5554", "no-device", None]:
            with self.assertRaises(bridge.ScreenError):
                bridge.android_screen(serial, True)
        self.assertEqual(run.call_args_list, [call("devices", "-l")] * 7)

    @patch.object(bridge, "adb")
    def test_default_display_and_read_only_commands(self, run):
        run.side_effect = [DEVICES, ACTIVITIES, TREE, PNG, ACTIVITIES]
        result = bridge.android_screen("127.0.0.1:38385", True)
        self.assertEqual(result["appPackage"], "com.example")
        self.assertEqual(result["appActivity"], ".Home")
        self.assertEqual(result["xml"], "<hierarchy></hierarchy>")
        read = ["-s", "127.0.0.1:38385", "exec-out"]
        foreground = call(*read, "dumpsys", "activity", "activities")
        self.assertEqual(run.call_args_list, [call("devices", "-l"), foreground,
            call(*read, "uiautomator", "dump", "/dev/tty"), call(*read, "screencap", "-p"), foreground])

    @patch.object(bridge, "adb")
    def test_switching_app_or_blocked_capture(self, run):
        for image, after in [(PNG, ACTIVITIES.replace(b"Home", b"Other")), (b"", ACTIVITIES)]:
            run.side_effect = [DEVICES, ACTIVITIES, TREE, image, after]
            with self.assertRaises(bridge.ScreenError):
                bridge.android_screen("emulator-5554", False)

    @patch.object(bridge.http.client, "HTTPConnection")
    def test_ios_only_selected_session_and_read_only_routes(self, connection):
        response = connection.return_value.getresponse.return_value
        response.status = 200
        response.read.side_effect = [b'{"value":"<AppiumAUT/>"}', b'{"value":"iVBORw0KGgo="}']
        for bad in ["", None, "../", "other/session", "a?b", "https://example.test", "x" * 129]:
            with self.assertRaises(bridge.ScreenError):
                bridge.ios_screen(bad)
        connection.assert_not_called()
        data = bridge.ios_screen("session-1")
        self.assertEqual(data["xml"], "<AppiumAUT/>")
        self.assertEqual(connection.call_args_list, [call("127.0.0.1", 4723, timeout=12)] * 2)
        self.assertEqual(connection.return_value.request.call_args_list, [
            call("GET", "/session/session-1/source", headers={"Accept": "application/json"}),
            call("GET", "/session/session-1/screenshot", headers={"Accept": "application/json"})])
        response.status = 302
        with self.assertRaises(bridge.ScreenError):
            bridge.ios_screen("session-2")
        self.assertEqual(connection.call_count, 3)

    def test_web_targets_and_read_only_scope(self):
        for address in [None, "", "file:///example", "javascript:void(0)", "https://user@example.test",
                        "http://127.0.0.1:8914/", "https://example.test:99999/", "http://example.test/\n"]:
            with self.assertRaises(bridge.ScreenError):
                bridge.http_address(address)
        for address in ["https://example.test/", "http://localhost:3000/"]:
            self.assertEqual(bridge.http_address(address), address)
        reader = bridge.Reader("ios")
        _, session = reader.handle(reader.pin, {"op": "pair", "target": "ios"})
        for op in ("open", "web", "devices", "android", "create", "tap", "input"):
            self.assertEqual(reader.handle(session["token"], {"op": op})[0], 400)

    def test_reader_expires_and_code_cannot_be_reused(self):
        reader = bridge.Reader("dex")
        pin = reader.pin
        self.assertEqual(reader.handle(pin, {"op": "pair", "target": "android"})[0], 409)
        _, pair = reader.handle(pin, {"op": "pair", "target": "dex"})
        self.assertEqual(reader.handle(pin, {"op": "pair", "target": "dex"})[0], 401)
        self.assertEqual(reader.handle(pin, {"op": "devices"})[0], 401)
        reader.deadline = 0
        self.assertEqual(reader.handle(pair["token"], {"op": "devices"})[0], 410)
        again = bridge.Reader("dex")
        for _ in range(5):
            self.assertEqual(again.handle("", {"op": "pair", "target": "dex"})[0], 401)
        self.assertTrue(again.expired())

    def test_loopback_transport(self):
        server = bridge.LocalServer(("127.0.0.1", 0), bridge.Request)
        server.reader = bridge.Reader("android")
        worker = threading.Thread(target=server.serve_forever, args=(0.01,), daemon=True)
        worker.start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)

        def send(body=None, path=bridge.ROUTE, method="POST", **changes):
            headers = {"Host": "127.0.0.1:8914", "Origin": bridge.ORIGIN, "Content-Type": "application/json",
                       "X-Rossi-Screen": server.reader.pin or ""}
            headers.update(changes)
            client = http.client.HTTPConnection(*server.server_address, timeout=3)
            try:
                client.request(method, path, json.dumps(body) if body else None, headers)
                response = client.getresponse()
                reply = response.read()
                return response.status, response.headers, json.loads(reply) if reply else {}
            finally:
                client.close()

        for change in [{"Origin": "null"}, {"Origin": "https://other.test"}, {"Host": "example.test:8914"},
                       {"Content-Type": "text/plain"}, {"path": "/"}]:
            status, headers, _ = send({"op": "devices"}, **change)
            self.assertEqual(status, 403)
            if "Content-Type" not in change:
                self.assertIsNone(headers.get("Access-Control-Allow-Origin"))
        status, headers, _ = send(method="OPTIONS", **{"Access-Control-Request-Method": "POST"})
        self.assertEqual(status, 204)
        self.assertEqual(headers["Access-Control-Allow-Origin"], bridge.ORIGIN)
        self.assertIsNone(headers.get("Access-Control-Allow-Credentials"))
        self.assertEqual(send({"op": "devices"})[0], 401)
        self.assertEqual(send({"op": "pair", "padding": "x" * 9000})[0], 413)
        status, headers, auth = send({"op": "pair", "target": "android"})
        self.assertEqual(status, 200)
        self.assertEqual(headers["Cache-Control"], "no-store")
        with patch.object(bridge, "adb", return_value=DEVICES):
            status, _, data = send({"op": "devices"}, **{"X-Rossi-Screen": auth["token"]})
            self.assertEqual(status, 200)
            self.assertEqual(len(data["devices"]), 2)
        self.assertEqual(send({"op": "stop"}, **{"X-Rossi-Screen": auth["token"]})[0], 200)
        self.assertTrue(server.reader.expired())


if __name__ == "__main__":
    unittest.main()
