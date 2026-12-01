"""The negative API probe (testpilot/tools/apiprobe.py, S5c): what it refuses to touch, and the fixed verdict for each answer. A stub server on 127.0.0.1 stands in for a site.
Run: python3 -m unittest discover -s testpilot/tests
"""
import contextlib
import io
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tools"))
import apiprobe  # noqa: E402


class Stub(BaseHTTPRequestHandler):
    seen = []
    flaky = {"n": 0}

    def do_POST(self):
        Stub.seen.append(self.path)
        self.rfile.read(int(self.headers.get("Content-Length") or 0))
        if self.path == "/api/strict":
            return self.answer(400, b'{"error":"bad json"}')
        if self.path == "/api/broken":
            return self.answer(500, b'Traceback (most recent call last):\n  File "/srv/app.py", line 88, in handle')
        if self.path == "/api/flaky":
            Stub.flaky["n"] += 1
            return self.answer(500 if Stub.flaky["n"] == 1 else 400, b"{}")
        if self.path == "/api/moved":
            self.send_response(302)
            self.send_header("Location", "/elsewhere")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        self.answer(200, b'{"ok":true}')

    def answer(self, code, body):
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *a):
        pass


class ApiProbe(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), Stub)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.url = f"http://127.0.0.1:{cls.server.server_port}/"

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self):
        Stub.seen.clear()
        Stub.flaky["n"] = 0

    def run_it(self, *paths, url=None):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = apiprobe.main(["--url", url or self.url, *[x for p in paths for x in ("--path", p)]], sleep=lambda s: None)
        return code, out.getvalue().splitlines()

    def test_each_answer_gets_its_fixed_verdict(self):
        code, lines = self.run_it("POST:/api/strict", "POST:/api/broken", "GET:/api/products", "POST:/api/flaky", "POST:/api/moved")
        self.assertEqual(code, 0)
        self.assertEqual(lines, [
            "probe /api/strict (malformed JSON) -> 400: right: refused",
            "probe /api/broken (malformed JSON) -> 500, again 500: bug: the server fails on malformed input; security observation (high): the answer shows a stack trace",
            "probe /api/products (POST where the page used GET) -> 200: observation: nonsense was accepted (2xx)",
            "probe /api/flaky (malformed JSON) -> 500, again 400: observation: a 5xx that did not repeat (rule 13)",
            "probe /api/moved (malformed JSON) -> 302: observation: a redirect, not an error (not followed)",
        ])
        self.assertNotIn("/elsewhere", Stub.seen, "a redirect is never followed")

    def test_the_body_of_an_answer_is_never_printed(self):
        code, lines = self.run_it("POST:/api/broken")
        self.assertNotIn("app.py", "\n".join(lines))

    def test_a_path_whose_name_changes_or_ends_something_is_never_sent(self):
        code, lines = self.run_it("POST:/api/reset", "POST:/api/delete-account", "POST:/api/checkout", "GET:/logout", "POST:/api/register")
        self.assertEqual(Stub.seen, [])
        self.assertTrue(all(l.startswith("skipped") for l in lines), lines)

    def test_other_methods_other_origins_queries_and_dot_dot_are_refused(self):
        code, lines = self.run_it("DELETE:/api/x", "PUT:/api/x", "GET:https://evil.example/x", "GET://evil.example/x", "GET:/api/x?id=1")
        code, more = self.run_it("GET:/api/../x")
        self.assertEqual(Stub.seen, [])
        self.assertEqual(len([l for l in lines + more if l.startswith("skipped")]), 6, lines + more)

    def test_at_most_five_paths_and_never_plain_http_to_a_host_that_is_not_local(self):
        self.assertEqual(self.run_it(*["GET:/api/a"] * 6)[0], 1)
        self.assertEqual(self.run_it("GET:/api/a", url="http://example.com/")[0], 1)
        self.assertEqual(self.run_it("GET:/api/a", url="https://user:pw@example.com/")[0], 1)
        self.assertEqual(Stub.seen, [])


if __name__ == "__main__":
    unittest.main()
