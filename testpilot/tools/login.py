#!/usr/bin/env python3
"""Logs the agent's browser in with the project's test account, so that the agent never sees the password: everything the agent reads lands in its session log.

    python3 -I testpilot/tools/login.py <request number> [--project NAME]

Run it before the first browser call of a discover: once the agent's browser has started, it holds its profile open. It fetches the test account that TestBench hands to the request
token that took this discover (never for a production target, and only for a login address on the request's own site; server/testaccounts.ts), and gives it on standard input, never
on a command line, to login_browser.mjs, which logs in in the agent's own browser profile and checks that the login is still there after a restart of the browser.

It prints one line, and never a user name or a password:
  login: done (...)      the browser is logged in: go on
  login: none (<why>)    nothing to log in with (no account stored, a production target, another site): stop once and ask the person to log in themselves (exit 2)
  login: failed (<why>)  it was tried and did not work, or could not be tried: stop once and ask the person to log in themselves (exit 1)
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import urllib.error
import urllib.request
from urllib.parse import urlsplit

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cookies  # noqa: E402  the profile of the agent's browser, found the same way as for the cookie check
import request_call  # noqa: E402  the configuration and the token, found the same way as for every other call

HERE = os.path.dirname(os.path.abspath(__file__))


def say(kind, why, status):
    print(f"login: {kind} ({why})")
    return status


def main(argv=None):
    ap = argparse.ArgumentParser(prog="login.py", add_help=False)
    ap.add_argument("rid", nargs="?", default="")
    ap.add_argument("--project", default="")
    a, extra = ap.parse_known_args(argv)
    if extra or not re.fullmatch(r"[0-9]{1,9}", a.rid):
        return say("failed", "usage: login.py <request number> [--project NAME]", 1)
    if a.project and not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}", a.project):
        return say("failed", "--project is the name of a profile in projects/", 1)
    try:
        profile = cookies.browser_profile(".mcp.json")  # before the configuration may move into ~/.testpilot/
    except cookies.Blocked as e:
        return say("failed", f"the browser profile: {e}", 1)
    config = request_call.find_config()
    if not config:
        return say("failed", "there is no TestPilot configuration here or in ~/.testpilot/", 1)
    try:
        g = json.load(open(os.path.join(config, "testbench.json")))
        p = json.load(open(os.path.join(config, "projects", f"{a.project or g['activeProject']}.json")))
        base, pid, var = g["baseUrl"].rstrip("/"), str(p["projectId"]), p.get("requestTokenEnvVar")
    except (OSError, ValueError, KeyError, AttributeError, TypeError) as e:
        return say("failed", f"the TestPilot configuration could not be read ({type(e).__name__})", 1)
    u = urlsplit(base)
    if u.scheme not in ("http", "https") or not u.hostname or (u.scheme == "http" and u.hostname not in request_call.LOCAL_HOSTS):
        return say("failed", "baseUrl must be https, or http to this computer", 1)
    token = request_call.read_token(var) if var else None
    if not token or not pid.isdigit():
        return say("failed", "no request token, or no project number, in the configuration", 1)
    req = urllib.request.Request(f"{base}/api/agent/projects/{pid}/requests/{a.rid}/test-account", headers={"Authorization": "Bearer " + token, "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            account = json.loads(r.read(20000))
    except urllib.error.HTTPError as e:
        try:
            why = str(json.loads(e.read(2000) or b"{}").get("error", ""))[:200]
        except ValueError:
            why = ""
        return say("none", why or "HTTP 404", 2) if e.code == 404 else say("failed", why or f"HTTP {e.code}", 1)
    except (OSError, ValueError) as e:  # the reason, never the header with the token
        return say("failed", f"TestBench could not be reached ({type(e).__name__})", 1)
    if not isinstance(account, dict) or not all(isinstance(account.get(k), str) and account[k] for k in ("loginUrl", "username", "password")):
        return say("failed", "TestBench's answer is not a test account", 1)
    node = shutil.which("node")
    if not node:
        return say("failed", "node is not installed", 1)
    try:
        out = subprocess.run([node, os.path.join(HERE, "login_browser.mjs"), profile], input=json.dumps(account), capture_output=True, text=True, timeout=180, cwd=HERE)
    except subprocess.TimeoutExpired:
        return say("failed", "the browser took more than 3 minutes", 1)
    line = next((x for x in reversed(out.stdout.splitlines()) if x.startswith("login: ")), "")
    for secret in (account["password"], account["username"]):  # the browser script never prints them; this is the second lock
        if len(secret) >= 3:
            line = line.replace(secret, "[redacted]")
    if not line:
        return say("failed", "the browser script said nothing (is playwright-core installed? run npm ci in the plugin folder)", 1)
    print(line[:300])
    return 0 if line.startswith("login: done") else 1


if __name__ == "__main__":
    sys.exit(main())
