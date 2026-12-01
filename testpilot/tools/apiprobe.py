#!/usr/bin/env python3
"""Negative API probes for the write-mode discover (S5c, scope id api.negative): one malformed call to each of up to 5 same-origin API paths the page itself called in this run.

    python3 -I testpilot/tools/apiprobe.py --url <the confirmed address> --path POST:/api/draft --path GET:/api/products

What decides safety is the address, not the body: a demo server reset itself on a POST with a nonsense body. So it probes only what the page already called (the agent passes it in
from browser_network_requests), never another origin, never a path whose name says reset, delete, checkout, pay, register, order or logout, and never PUT, PATCH or DELETE:
- a path the page called with POST gets POST with malformed JSON (`{`);
- a path the page called with GET gets POST with an empty body (an unexpected method).
Anonymous (no cookie, no login, no redirect followed), one second apart, 10 s timeout. It reads at most 4 KB of the answer to its own probe and prints only a verdict, never the body:
4xx is right; 5xx is a bug if it repeats (it asks once more by itself, rule 13); 2xx on nonsense is an observation; a stack trace in the answer is a security observation (high).
The plugin's hook allows it only in write mode. Tests: testpilot/tests/test_apiprobe.py
"""
import argparse
import re
import sys
import time
import urllib.error
import urllib.request
from urllib.parse import urlsplit

MAX_PATHS = 5
FORBIDDEN = re.compile(r"reset|delete|remove|checkout|pay|purchase|order|register|signup|sign-up|logout|log-out|unsubscribe|invite|password", re.I)
STACK = re.compile(r"Traceback \(most recent call last\)|File \"[^\"]+\.py\", line \d+|\bat [\w$.<>]+ \([^)]*:\d+:\d+\)|\.java:\d+\)|Exception in thread|stack ?trace", re.I)
PAUSE = 1.0


def is_local_host(hostname):
    """The same list as loadtest.py (tools run with -I and cannot import each other)."""
    h = (hostname or "").lower().strip("[]")
    if h == "localhost" or h.endswith(".localhost") or h.endswith(".local") or h == "::1":
        return True
    m = re.fullmatch(r"(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})", h)
    if not m:
        return False
    a, b, c, d = (int(x) for x in m.groups())
    return max(a, b, c, d) <= 255 and (a == 127 or a == 10 or (a == 172 and 16 <= b <= 31) or (a == 192 and b == 168))


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def parse_path(spec):
    """(method, path) from METHOD:/path, or a reason (str) it is refused."""
    m = re.fullmatch(r"(GET|POST):(/[A-Za-z0-9._~/%-]*)", spec or "")
    if not m:
        return "give each path as GET:/path or POST:/path (same origin, no query, no other method)"
    if m.group(2).startswith("//") or ".." in m.group(2).split("/"):
        return "not a path of this origin"
    if FORBIDDEN.search(m.group(2)):
        return "its name says it changes or ends something (step 3 never presses that), so it is never probed"
    return m.group(1), m.group(2)


def probe(origin, method, path, opener):
    """(status or None, stack trace seen) of one malformed call: always a POST, malformed JSON where the page posted, an empty body where it only read."""
    req = urllib.request.Request(origin + path, data=b"{" if method == "POST" else b"", headers={"Content-Type": "application/json"}, method="POST")
    try:
        with opener.open(req, timeout=10) as r:
            return r.status, bool(STACK.search(r.read(4096).decode("utf-8", "replace")))
    except urllib.error.HTTPError as e:
        return e.code, bool(STACK.search(e.read(4096).decode("utf-8", "replace")))
    except (urllib.error.URLError, OSError):
        return None, False


def verdict(status, again, stack):
    if status is None:
        return "no answer (not counted)"
    if 500 <= status:
        word = "bug: the server fails on malformed input" if again is not None and again >= 500 else "observation: a 5xx that did not repeat (rule 13)"
    elif 200 <= status < 300:
        word = "observation: nonsense was accepted (2xx)"
    elif 300 <= status < 400:
        word = "observation: a redirect, not an error (not followed)"
    else:
        word = "right: refused"
    return word + ("; security observation (high): the answer shows a stack trace" if stack else "")


def main(argv=None, sleep=time.sleep):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--url", required=True, help="the confirmed address")
    ap.add_argument("--path", action="append", default=[], help="METHOD:/path the page called, at most 5")
    a = ap.parse_args(argv)
    u = urlsplit(a.url)
    if u.scheme not in ("http", "https") or not u.hostname or u.username or u.password or (u.scheme == "http" and not is_local_host(u.hostname)):
        print("refused: the address must be https, or http to a local host, with no credentials in it")
        return 1
    if not a.path or len(a.path) > MAX_PATHS:
        print(f"refused: give 1 to {MAX_PATHS} paths with --path")
        return 1
    origin, opener, out = f"{u.scheme}://{u.netloc}", urllib.request.build_opener(NoRedirect()), []
    for i, spec in enumerate(a.path):
        got = parse_path(spec)
        if isinstance(got, str):
            out.append(f"skipped {spec[:60]}: {got}")
            continue
        method, path = got
        if i:
            sleep(PAUSE)
        status, stack = probe(origin, method, path, opener)
        again = None
        if status is not None and status >= 500:
            sleep(PAUSE)
            again, stack2 = probe(origin, method, path, opener)
            stack = stack or stack2
        what = "malformed JSON" if method == "POST" else "POST where the page used GET"
        shown = f"{status}" + (f", again {again}" if again is not None else "")
        out.append(f"probe {path} ({what}) -> {shown}: {verdict(status, again, stack)}")
    for line in out:
        print(line)
    return 0


if __name__ == "__main__":
    sys.exit(main())
