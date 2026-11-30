"""The cookie helper (testpilot/tools/cookies.py): names and flags from the browser's cookie store, never a value, only the host and only since the claim.

Each test builds a small Chromium-like store in a temporary folder. Nothing here opens a browser or a network connection.
Run: python3 -m unittest discover -s testpilot/tests
"""
import contextlib
import io
import json
import os
import sqlite3
import sys
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(ROOT / "testpilot" / "tools"))
import cookies  # noqa: E402

SECRET = "s3cr3t-value-never-shown"
FOLDER = "audits/request-7/20261129-180000"


def chrome_us(y, mo, d, h, mi):
    return int((datetime(y, mo, d, h, mi, tzinfo=timezone.utc) - cookies.CHROME_EPOCH).total_seconds() * 1_000_000)


class CookieStore(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        base = Path(self.tmp.name)
        prof = base / "profile"
        (prof / "Default").mkdir(parents=True)
        con = sqlite3.connect(prof / "Default" / "Cookies")
        con.execute("CREATE TABLE cookies (creation_utc INTEGER, host_key TEXT, name TEXT, value TEXT, encrypted_value BLOB, path TEXT,"
                    " is_secure INTEGER, is_httponly INTEGER, samesite INTEGER, last_update_utc INTEGER)")
        after, before = chrome_us(2026, 11, 29, 18, 5), chrome_us(2026, 11, 28, 9, 0)
        rows = [
            (after, "shop.example.test", "_ga", SECRET, SECRET.encode(), "/", 0, 0, -1, after),
            (after, ".example.test", "session", SECRET, SECRET.encode(), "/", 1, 1, 2, after),
            (before, "shop.example.test", "old", SECRET, b"", "/", 0, 0, 1, before),  # from an earlier run
            (before, "shop.example.test", "renewed", SECRET, b"", "/", 0, 0, 1, after),  # set earlier, updated in this run
            (after, "other.test", "_fbp", SECRET, b"", "/", 0, 0, 0, after),  # another host
            (after, "evilexample.test", "x", SECRET, b"", "/", 0, 0, 0, after),  # not a parent domain, only a suffix
        ]
        con.executemany("INSERT INTO cookies VALUES (?,?,?,?,?,?,?,?,?,?)", rows)
        con.commit()
        con.close()
        self.prof = prof
        cookies.PLUGIN_PROFILE = str(base / "no-plugin-profile")  # never the real ~/.testpilot
        self.mcp = base / ".mcp.json"
        self.mcp.write_text(json.dumps({"mcpServers": {"playwright": {"command": "npx", "args": ["@playwright/mcp@latest", "--user-data-dir", str(prof)]}}}))

    def tearDown(self):
        self.tmp.cleanup()

    def run_tool(self, *extra, mcp=None, url="https://shop.example.test/start", folder=FOLDER):
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
            code = cookies.main(["--url", url, "--folder", folder, "--mcp", str(mcp or self.mcp), *extra])
        return code, out.getvalue()

    def test_names_and_flags_never_a_value(self):
        code, out = self.run_tool()
        self.assertEqual(code, 0)
        self.assertNotIn(SECRET, out)
        self.assertIn("_ga · domain shop.example.test · path / · Secure no · HttpOnly no · SameSite unspecified", out)
        self.assertIn("session · domain .example.test · path / · Secure yes · HttpOnly yes · SameSite Strict", out)

    def test_only_the_host_and_only_since_the_claim(self):
        _, out = self.run_tool()
        names = [line.split(" · ")[0] for line in out.splitlines()[1:]]
        self.assertEqual(sorted(names), ["_ga", "renewed", "session"])
        self.assertIn(": 3", out.splitlines()[0])

    def test_blocked_without_a_store(self):
        isolated = Path(self.tmp.name) / "isolated.json"
        isolated.write_text(json.dumps({"mcpServers": {"playwright": {"command": "npx", "args": ["@playwright/mcp@latest", "--isolated"]}}}))
        code, out = self.run_tool(mcp=isolated)
        self.assertEqual(code, 2)
        self.assertTrue(out.startswith("blocked: "))
        code, out = self.run_tool(mcp=Path(self.tmp.name) / "missing.json")
        self.assertEqual((code, out.startswith("blocked: ")), (2, True))

    def test_wrong_arguments(self):
        self.assertEqual(self.run_tool(folder="audits/../etc")[0], 1)
        self.assertEqual(self.run_tool(url="not an address")[0], 1)

    def test_without_a_playwright_of_the_folder_the_plugin_profile_is_read(self):
        # P5: claude started outside an agent folder has no .mcp.json; the plugin's browser keeps its profile in ~/.testpilot/browser-profile
        missing = Path(self.tmp.name) / "missing.json"
        self.assertEqual(self.run_tool(mcp=missing)[0], 2, "no plugin profile either: blocked")
        cookies.PLUGIN_PROFILE = str(self.prof)
        code, out = self.run_tool(mcp=missing)
        self.assertEqual(code, 0)
        self.assertIn("_ga · domain shop.example.test", out)
        isolated = Path(self.tmp.name) / "isolated.json"
        isolated.write_text(json.dumps({"mcpServers": {"playwright": {"command": "npx", "args": ["@playwright/mcp@latest", "--isolated"]}}}))
        self.assertEqual(self.run_tool(mcp=isolated)[0], 2, "the folder's own isolated Playwright was the browser used: never another store")

    def test_an_absolute_claim_folder_is_taken_and_dots_are_not(self):
        self.assertEqual(self.run_tool(folder="/Users/x/.testpilot/audits/request-7/20261129-180000")[0], 0)
        self.assertEqual(self.run_tool(folder="/Users/x/../audits/request-7/20261129-180000")[0], 1)

    def test_store_is_not_changed(self):
        store = Path(self.tmp.name) / "profile" / "Default" / "Cookies"
        before = store.read_bytes()
        self.run_tool()
        self.assertEqual(store.read_bytes(), before)


if __name__ == "__main__":
    unittest.main()
