"""testpilot/tools/login.py: it fetches the project's test account for a discover and hands it to the browser script on standard input, never on a command line, and it never prints the
user name or the password. A 404 from TestBench (no account, production, another site) is `none`, so the agent asks the person; anything else that goes wrong is `failed`.

The network goes to a small local server; the browser script is replaced by a stand-in, so the test needs no browser.
Run: python3 -m unittest discover -s testpilot/tests
"""
import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(ROOT / "testpilot" / "tools"))
import login  # noqa: E402

TOKEN = "tbrq_" + "Abc123_-" * 6
ACCOUNT = {"loginUrl": "http://127.0.0.1:4310/login", "username": "demo_user", "password": "Sup3r-secret-pw"}


class LoginTool(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = Path(self.tmp.name)
        old = os.getcwd()
        os.chdir(self.dir)
        self.addCleanup(os.chdir, old)
        env = mock.patch.dict(os.environ, {"TB_TOKEN": TOKEN})
        env.start()
        self.addCleanup(env.stop)
        self.seen = []
        self.reply = (200, ACCOUNT)
        test = self

        class H(BaseHTTPRequestHandler):
            def do_GET(self):
                test.seen.append((self.path, self.headers.get("Authorization")))
                code, body = test.reply
                raw = json.dumps(body).encode()
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def log_message(self, *a):
                pass

        srv = HTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.addCleanup(srv.shutdown)
        (self.dir / ".testpilot" / "projects").mkdir(parents=True)
        (self.dir / ".testpilot" / "testbench.json").write_text(json.dumps({"baseUrl": f"http://127.0.0.1:{srv.server_port}", "activeProject": "p"}))
        (self.dir / ".testpilot" / "projects" / "p.json").write_text(json.dumps({"projectId": 7, "requestTokenEnvVar": "TB_TOKEN"}))
        self.profile = self.dir / "profile"
        (self.dir / ".mcp.json").write_text(json.dumps({"mcpServers": {"playwright": {"command": "npx", "args": ["@playwright/mcp", "--user-data-dir", str(self.profile)]}}}))
        self.browser = []

    def run_tool(self, argv, said="login: done (logged in at 127.0.0.1:4310; the login is still there after a restart of the browser)"):
        def fake(cmd, **kw):
            self.browser.append((cmd, kw.get("input")))
            return subprocess.CompletedProcess(cmd, 0, stdout=said + "\n", stderr="")
        out = io.StringIO()
        with mock.patch.object(login.subprocess, "run", side_effect=fake), mock.patch.object(login.shutil, "which", return_value="/usr/bin/node"), contextlib.redirect_stdout(out):
            code = login.main(argv)
        return code, out.getvalue()

    def test_it_fetches_the_account_and_gives_it_on_standard_input_never_on_the_command_line(self):
        code, out = self.run_tool(["12"])
        self.assertEqual(code, 0, out)
        self.assertEqual(self.seen, [("/api/agent/projects/7/requests/12/test-account", "Bearer " + TOKEN)])
        (cmd, given), = self.browser
        self.assertEqual(cmd, ["/usr/bin/node", str(ROOT / "testpilot" / "tools" / "login_browser.mjs"), str(self.profile)])
        self.assertEqual(json.loads(given), ACCOUNT)
        self.assertTrue(out.startswith("login: done ("), out)
        for secret in (ACCOUNT["password"], ACCOUNT["username"], TOKEN):
            self.assertNotIn(secret, out)
            self.assertNotIn(secret, " ".join(cmd))

    def test_what_the_browser_script_says_is_cleaned_of_the_values_before_it_is_shown(self):
        code, out = self.run_tool(["12"], said=f"login: failed (could not log in as {ACCOUNT['username']} with {ACCOUNT['password']})")
        self.assertEqual(code, 1)
        self.assertEqual(out.strip(), "login: failed (could not log in as [redacted] with [redacted])")

    def test_a_404_is_none_with_the_reason_and_the_browser_is_not_started(self):
        self.reply = (404, {"error": "No test account is stored for this project"})
        code, out = self.run_tool(["12"])
        self.assertEqual((code, out.strip()), (2, "login: none (No test account is stored for this project)"))
        self.assertEqual(self.browser, [])

    def test_another_refusal_is_failed(self):
        self.reply = (409, {"error": "The request is not taken by this token"})
        code, out = self.run_tool(["12"])
        self.assertEqual((code, out.strip()), (1, "login: failed (The request is not taken by this token)"))
        self.assertEqual(self.browser, [])

    def test_only_a_request_number_and_a_profile_name_are_taken(self):
        for argv in ([], ["x"], ["12", "--password", "y"], ["12", "--project", "../etc"]):
            with self.subTest(argv=argv):
                code, out = self.run_tool(argv)
                self.assertEqual(code, 1)
                self.assertTrue(out.startswith("login: failed ("), out)
        self.assertEqual(self.seen, [])



class BrowserScript(unittest.TestCase):
    """Live run 8: a login made in Playwright's headless shell was not seen by the agent's visible Chrome. The script must open the profile with the full browser, every time."""

    def test_every_launch_uses_the_full_browser_not_the_headless_shell(self):
        text = (ROOT / "testpilot" / "tools" / "login_browser.mjs").read_text()
        self.assertIn('const BROWSER = { headless: true, channel: "chromium" };', text)
        launches = text.count("launchPersistentContext(")
        self.assertEqual(launches, 2)
        self.assertEqual(text.count("launchPersistentContext(profile, BROWSER)"), launches)


if __name__ == "__main__":
    unittest.main()
