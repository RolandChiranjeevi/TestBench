#!/usr/bin/env python3
"""The one way discover sees cookies: the names and flags of the cookies the browser holds for the confirmed host, never a value.

    python3 -I testpilot/tools/cookies.py --url URL --folder audits/request-N/YYYYMMDD-HHMMSS

The browser tools cannot show cookies: Playwright leaves `Set-Cookie` out of the response headers it gives (run 6, 2026-11-29). So this reads the
browser's own cookie store instead, which also holds the cookies a script sets. It finds the store from `--user-data-dir` in the Playwright server of
`.mcp.json` in this folder, or else the TestPilot plugin's own browser profile (~/.testpilot/browser-profile), copies it (the browser holds it open) and reads only the columns below. `value` and `encrypted_value` are never read.

Only cookies whose domain is the confirmed host, or a parent of it, that were set or updated at or after the claim time (the folder's name, UTC).
Chromium writes the store to disk some seconds after a page sets a cookie, so run this at the end of exploring, not right after a page.
Prints one line per cookie. Exit 0 with the list (possibly empty), 2 with `blocked: <reason>` when there is no store to read, 1 on wrong arguments.

Python standard library only. Tests: testpilot/tests/test_cookies.py
"""
import argparse
import json
import os
import re
import shutil
import sqlite3
import sys
import time
import tempfile
from datetime import datetime, timedelta, timezone
from urllib.parse import urlsplit

CHROME_EPOCH = datetime(1601, 1, 1, tzinfo=timezone.utc)
SAMESITE = {-1: "unspecified", 0: "None", 1: "Lax", 2: "Strict"}
STORES = (os.path.join("Default", "Network", "Cookies"), os.path.join("Default", "Cookies"))  # newer Chromium first
FOLDER = re.compile(r"(?:/[^\n]*/)?audits/request-\d+/(\d{8}-\d{6})/?")  # relative in an agent folder, absolute from ~/.testpilot/ (P5)
PLUGIN_PROFILE = os.path.join(os.path.expanduser("~"), ".testpilot", "browser-profile")  # the plugin's own browser (testpilot/tools/browser.py, PROFILE)


class Blocked(Exception):
    pass


def chrome_time(us):
    return CHROME_EPOCH + timedelta(microseconds=int(us or 0))


def profile_dir(mcp_json):
    """The --user-data-dir of the Playwright server in .mcp.json, or Blocked."""
    try:
        servers = json.load(open(mcp_json, encoding="utf-8")).get("mcpServers", {})
    except (OSError, ValueError) as e:
        raise Blocked(f"cannot read {mcp_json} ({type(e).__name__})")
    for name, s in servers.items():
        if "playwright" not in (name + " " + " ".join(map(str, s.get("args", [])))).lower():
            continue
        args = [str(a) for a in s.get("args", [])]
        for i, a in enumerate(args):
            if a == "--user-data-dir" and i + 1 < len(args):
                return args[i + 1]
            if a.startswith("--user-data-dir="):
                return a.split("=", 1)[1]
        raise Blocked("the Playwright server has no --user-data-dir (an isolated profile keeps no cookie store on disk)")
    raise Blocked("no Playwright server in .mcp.json")


def browser_profile(mcp_json):
    """The profile folder of the browser the agent uses: the Playwright server of this folder's .mcp.json, or else the TestPilot plugin's own (~/.testpilot/browser-profile). Blocked if neither."""
    try:
        return os.path.expanduser(profile_dir(mcp_json))
    except Blocked as e:
        folder_has_its_own = os.path.exists(mcp_json) and "no Playwright server" not in str(e)
        if folder_has_its_own or not os.path.isdir(PLUGIN_PROFILE):
            raise  # an .mcp.json with its own Playwright (isolated or broken) says which browser was used
        return PLUGIN_PROFILE  # no Playwright of the folder: the TestPilot plugin's browser


def host_matches(host_key, host):
    d = host_key.lstrip(".").lower()
    return host == d or (host_key.startswith(".") and host.endswith("." + d))


def read_cookies(store, host, since):
    """Rows (name, host_key, path, secure, httponly, samesite, set_at) for the host, set or updated at or after `since`. Never a value column."""
    with tempfile.TemporaryDirectory() as tmp:
        copy = os.path.join(tmp, "Cookies")
        shutil.copyfile(store, copy)
        if os.path.exists(store + "-journal"):  # a hot journal is rolled back on open, so the copy is consistent
            shutil.copyfile(store + "-journal", copy + "-journal")
        con = sqlite3.connect(copy)
        try:
            cols = {r[1] for r in con.execute("PRAGMA table_info(cookies)")}
            when = "max(creation_utc, last_update_utc)" if "last_update_utc" in cols else "creation_utc"
            rows = con.execute(f"SELECT name, host_key, path, is_secure, is_httponly, samesite, {when} FROM cookies").fetchall()
        finally:
            con.close()
    out = [(n, hk, p, bool(s), bool(h), SAMESITE.get(ss, str(ss)), chrome_time(t)) for n, hk, p, s, h, ss, t in rows
           if host_matches(hk, host) and chrome_time(t) >= since]
    return sorted(out, key=lambda r: (r[6], r[0]))


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--url", required=True, help="the confirmed address")
    ap.add_argument("--folder", required=True, help="the claim's folder, audits/request-N/YYYYMMDD-HHMMSS")
    ap.add_argument("--mcp", default=".mcp.json", help=argparse.SUPPRESS)
    a = ap.parse_args(argv)
    host = (urlsplit(a.url).hostname or "").lower()
    m = FOLDER.fullmatch(a.folder.replace(os.sep, "/"))
    if not host or not m or ".." in a.folder.replace(os.sep, "/").split("/"):
        print("give --url as the confirmed address and --folder as audits/request-N/YYYYMMDD-HHMMSS", file=sys.stderr)
        return 1
    since = datetime.strptime(m.group(1), "%Y%m%d-%H%M%S").replace(tzinfo=timezone.utc)
    try:
        prof = browser_profile(a.mcp)
        store = next((os.path.join(prof, s) for s in STORES if os.path.isfile(os.path.join(prof, s))), None)
        if not store:
            raise Blocked("no cookie store in the browser profile (not Chromium, or no page opened yet)")
        rows = read_cookies(store, host, since)
    except Blocked as e:
        print(f"blocked: {e}")
        return 2
    except (OSError, sqlite3.Error) as e:
        print(f"blocked: the cookie store could not be read ({type(e).__name__})")
        return 2
    written = datetime.fromtimestamp(os.path.getmtime(store), timezone.utc).strftime("%H:%M:%S")
    print(f"Cookies for {host} set or updated since {since:%H:%M:%S} UTC (store last written {written} UTC): {len(rows)}")
    for n, hk, p, s, h, ss, t in rows:
        print(f"{n} · domain {hk} · path {p} · Secure {'yes' if s else 'no'} · HttpOnly {'yes' if h else 'no'} · SameSite {ss} · set {t:%H:%M:%S} UTC")
    return 0


if __name__ == "__main__":
    time.sleep(5)  # the browser writes its cookie store to disk some seconds after a page sets a cookie; waiting here keeps the command plain (no `sleep 5;` the hook would not allow)
    sys.exit(main())
