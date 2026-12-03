#!/usr/bin/env python3
"""The only way a code-discover reads a repository: one branch, as origin/<branch> was last fetched, through fixed read-only git calls. Nothing is fetched, run or written.

    python3 -I testpilot/tools/code_read.py check
    python3 -I testpilot/tools/code_read.py list [<folder>]
    python3 -I testpilot/tools/code_read.py read <file> [--start N]
    python3 -I testpilot/tools/code_read.py search <word> [--in <folder>]
    python3 -I testpilot/tools/code_read.py scan

Which repository and branch is not an argument: they come from the marker `active.json` that `request_call.py claim` wrote for a taken code-discover, so a session can only read the
repository of the request it took. The project profile maps the repository (`host/owner/name`) to a local clone under `repos`, and the clone's `origin` must be that same repository.
- `list`, `read` and `search` mask every secret the rules know before anything is printed, refuse the files on the deny list (`.env*`, keys, certificates, credential files) and binary
  files, and stop at fixed limits (512 KB a file, 400 lines a read, 200 hits a search, 3000 files a list).
- `scan` looks for secrets in every file of the branch (the deny list included: their content is never printed) and in what every commit of the branch added, as whole blocks so that a
  key over several lines is found too; and for a few known flaws in the files of the branch. A secret is printed as its rule, file:line (and commit), and length, never its value.
  A value that is obviously made up (scripts/secret-scan.mjs: fewer than 6 different characters, a word such as example or fake, a run like abcdef) is not a finding.
  The rules only see known patterns: no findings does not mean the code is clean.
The git calls ignore the repository's own hooks, fsmonitor, external diff and textconv, so nothing in the repository can make them run a program.
"""
import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import time

MARK_MAX_AGE = 6 * 3600  # the same number as request_call.py and guard.py
LIMITS = {"file_bytes": 512 * 1024, "read_lines": 400, "search_hits": 200, "list_files": 3000, "scan_files": 5000, "scan_commits": 2000, "findings": 300}

# The rules of scripts/secret-scan.mjs (RULES), in Python. testpilot/tests/test_code_read.py keeps the two lists the same.
SECRET_RULES = [
    ("request-token", r"tbrq_[A-Za-z0-9_-]{20,200}", "tbrq_"),
    ("agent-token", r"tbag_[A-Za-z0-9_-]{20,200}", "tbag_"),
    ("github-token", r"\b(?:gh[pousr]_[A-Za-z0-9]{30,255}|github_pat_[A-Za-z0-9_]{30,255})\b", None),
    ("aws-access-key-id", r"\bAKIA[0-9A-Z]{16}\b", "AKIA"),
    ("anthropic-key", r"\bsk-ant-[A-Za-z0-9_-]{20,}", "sk-ant-"),
    ("openai-style-key", r"\bsk-[A-Za-z0-9]{32,}\b", "sk-"),
    ("slack-token", r"\bxox[abprs]-[A-Za-z0-9-]{20,}", None),
    ("google-api-key", r"\bAIza[0-9A-Za-z_-]{35}\b", "AIza"),
    ("private-key", r"-----BEGIN [A-Z ]*PRIVATE KEY-----[ \t]*\r?\n?[A-Za-z0-9+/=\r\n \t]{40,}", None),
]
COMPILED = [(i, re.compile(p), pre) for i, p, pre in SECRET_RULES]
PLACEHOLDER_WORDS = re.compile(r"secret|example|fake|dummy|test|sample|placeholder|redacted|your[-_]?token|xxxx|0000", re.I)

# Known flaws, one line at a time, in the files of the branch. A hit is a lead for the agent to read, not a verdict.
FLAW_RULES = [
    ("eval", re.compile(r"(?<![\w.])(?:eval|exec)\s*\(|\bnew\s+Function\s*\(")),
    ("debug-on", re.compile(r"\bdebug\s*[=:]\s*(?:True|true|1)\b|\bDEBUG\s*=\s*(?:True|true|1|[\"']true[\"'])")),
    ("cors-any-origin", re.compile(r"Access-Control-Allow-Origin[\"'\]]*\s*[:=,]?\s*[\"']?\*(?=[\"';\s)]|$)|\borigin\s*:\s*[\"']\*[\"']|CORS_(?:ALLOWED_)?ORIGINS?\s*=\s*[\[\"']*\*", re.I)),
    ("tls-check-off", re.compile(r"\bverify\s*=\s*False\b|rejectUnauthorized\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*[\"']?0|InsecureSkipVerify\s*:\s*true|CURLOPT_SSL_VERIFYPEER\s*,\s*(?:false|0)")),
    ("plain-http", re.compile(r"[\"']http://(?!localhost\b|127\.|0\.0\.0\.0|\[::1\]|10\.|192\.168\.|(?:www\.)?example\.(?:com|org|net)\b|www\.w3\.org|schemas\.)[A-Za-z0-9.-]+\.[A-Za-z]{2,}")),
    ("hardcoded-password", re.compile(r"(?i)(?:passw(?:or)?d|pwd|secret_?key)[\"'\])]{0,3}\s*(?:==|=|:)\s*[\"'][^\"'\s]{3,}[\"']")),
]

DENIED_NAME = re.compile(r"(^|/)(\.env(\..*)?|.*\.(pem|key|p12|pfx|jks|keystore|kdbx|ppk)|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|\.npmrc|\.pypirc|\.netrc|\.git-credentials|credentials(\.json)?)$", re.I)
SAFE_PATH = re.compile(r"[A-Za-z0-9_@+.,=-][A-Za-z0-9_@+.,= /-]{0,499}")
WORD = re.compile(r"[A-Za-z0-9_.:=/@-]{2,100}")
BRANCH = re.compile(r"^(?!.*\.\.)(?!.*//)(?!.*@\{)(?!.*\.lock$)(?!.*[/.]$)[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$")  # the same as server/agentrequests.ts


def fail(message, status=2):
    print("REFUSED:", message)
    return status


def find_config():
    """The same as in request_call.py (`python3 -I` does not let one tool import another): `.testpilot/` here, else `~/.testpilot/`. Returns the folder, or None."""
    home = os.path.join(os.path.expanduser("~"), ".testpilot")
    if os.path.exists(".testpilot/testbench.json") and os.path.realpath(".testpilot") != os.path.realpath(home):
        return ".testpilot"
    if os.path.exists(os.path.join(home, "testbench.json")):
        return home
    return None


def repo_key(url):
    """`host/owner/name` from a repository address, as server/agentrequests.ts (repoKey) makes it, or None."""
    t = (url or "").strip()
    m = (re.fullmatch(r"https://([^/@\s]+)/(.+?)(?:\.git)?/?", t, re.I) or re.fullmatch(r"(?:ssh://)?git@([^/:@\s]+)[:/](.+?)(?:\.git)?/?", t, re.I)
         or re.fullmatch(r"([^/:@\s]+\.[^/:@\s]+)/(.+?)(?:\.git)?/?", t, re.I))
    if not m:
        return None
    key = f"{m[1].lower()}/{m[2]}"
    parts = key.split("/")
    if parts[0] == "github.com" and len(parts) != 3:
        return None
    seg = r"[A-Za-z0-9_][A-Za-z0-9._-]{0,99}"
    host = r"[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+"
    return key if re.fullmatch(rf"{host}(/{seg}){{2,5}}", key) and not any(x in (".", "..") for x in parts) else None


class Stop(Exception):
    pass


PROJECT = ""  # --project, when given, must be the profile the request was taken with


def target():
    """(clone path, ref, repo key, branch) of the code-discover this session took, or Stop with why not."""
    cfg = find_config()
    if not cfg:
        raise Stop("there is no TestPilot configuration (.testpilot/testbench.json here or in ~/.testpilot/), so there is no taken request")
    try:
        mark = json.load(open(os.path.join(cfg, "active.json")))
    except (OSError, ValueError):
        raise Stop("no request is taken: take a code-discover with request_call.py claim first")
    code = mark.get("code") if isinstance(mark, dict) else None
    if mark.get("kind") != "code-discover" or not isinstance(code, dict):
        raise Stop("the taken request is not a code-discover")
    if PROJECT and PROJECT != mark.get("project"):
        raise Stop(f"the taken request is of the profile {mark.get('project')}, not {PROJECT}. Leave --project out: the request you took decides")
    if time.time() - float(mark.get("markedAt", 0)) > MARK_MAX_AGE:
        raise Stop("the request was taken more than 6 hours ago: give it back and take it again")
    key, branch = code.get("repo"), code.get("branch")
    if not isinstance(key, str) or repo_key("https://" + key) != key:
        raise Stop("the request does not name a repository address (host/owner/name). Ask the person to make the request again with the repository's address")
    if not isinstance(branch, str) or not BRANCH.fullmatch(branch):
        raise Stop("the request's branch is not a plain branch name")
    try:
        g = json.load(open(os.path.join(cfg, "testbench.json")))
        p = json.load(open(os.path.join(cfg, "projects", f"{mark.get('project') or g['activeProject']}.json")))
        repos = p.get("repos") or {}
    except (OSError, ValueError, KeyError, AttributeError, TypeError) as e:
        raise Stop(f"the project profile could not be read ({type(e).__name__})")
    path = repos.get(key) if isinstance(repos, dict) else None
    if not isinstance(path, str) or not path:
        raise Stop(f'the project profile has no local clone for {key}: add "repos": {{"{key}": "<path to the clone>"}} to it. Nothing was read')
    path = os.path.realpath(os.path.expanduser(path))
    if not os.path.isdir(os.path.join(path, ".git")) and not os.path.isfile(os.path.join(path, ".git")):
        raise Stop(f"{path} is not a git clone. Nothing was read")
    origin = git(path, "config", "--get", "remote.origin.url", check=False).strip()
    if repo_key(origin) != key:
        raise Stop(f"the clone at {path} has origin {repo_key(origin) or 'that is not a repository address'}, not {key}. Nothing was read")
    ref = f"refs/remotes/origin/{branch}"
    if not git(path, "rev-parse", "--verify", "--quiet", ref + "^{commit}", check=False).strip():
        raise Stop(f"origin/{branch} is not in the clone. Run git fetch in {path} yourself, then try again. Nothing was read")
    return path, ref, key, branch


GIT_SAFE = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "diff.external=", "-c", "core.pager=cat", "-c", "protocol.allow=never", "--no-pager"]


def git(path, *args, check=True, data=None, raw=False):
    env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "HOME": os.environ.get("HOME", ""), "GIT_CONFIG_NOSYSTEM": "1", "GIT_TERMINAL_PROMPT": "0", "GIT_OPTIONAL_LOCKS": "0", "LC_ALL": "C"}
    r = subprocess.run(["git", *GIT_SAFE, "-C", path, *args], input=data, capture_output=True, env=env, timeout=120)
    if check and r.returncode != 0:
        raise Stop(f"git {args[0]} failed: {r.stderr.decode('utf-8', 'replace').strip()[:300]}")
    return r.stdout if raw else r.stdout.decode("utf-8", "replace")


def mask(text):
    for rule, rx, _ in COMPILED:
        text = rx.sub(lambda m, r=rule: f"[masked {r}, {len(m[0])} chars]", text)
    return text


def has_run(body, n=6):
    run = 1
    for i in range(1, len(body)):
        run = run + 1 if ord(body[i]) == ord(body[i - 1]) + 1 and body[i].isalnum() else 1
        if run >= n:
            return True
    return False


def placeholder(match, rule, prefix):
    if rule == "private-key":
        content = re.sub(r"\s+", "", re.sub(r"-----BEGIN [A-Z ]*PRIVATE KEY-----", "", match))
    else:
        content = match[len(prefix):] if prefix and match.startswith(prefix) else re.sub(r"^[^A-Za-z0-9]*", "", match)
    return len(set(content)) < 6 or bool(PLACEHOLDER_WORDS.search(content)) or has_run(content)


def secrets_in(text):
    """[(rule, offset, length, value hash)] of the secrets in `text`, made-up values and lines with `secret-scan: ignore` left out."""
    ignored = {i for i, l in enumerate(text.split("\n")) if "secret-scan: ignore" in l}
    out = []
    for rule, rx, prefix in COMPILED:
        for m in rx.finditer(text):
            if text.count("\n", 0, m.start()) in ignored or placeholder(m[0], rule, prefix):
                continue
            out.append((rule, m.start(), len(m[0]), hashlib.sha256(m[0].encode()).hexdigest()[:16]))
    return out


def files(path, ref):
    """[(file, size)] of the branch: blobs only, sorted."""
    out = []
    for line in git(path, "ls-tree", "-r", "-l", "-z", "--full-tree", ref, raw=True).split(b"\0"):
        if not line:
            continue
        meta, name = line.split(b"\t", 1)
        parts = meta.split()
        if parts[1] == b"blob":
            out.append((name.decode("utf-8", "replace"), int(parts[3]) if parts[3].isdigit() else 0))
    return out


def blobs(path, ref, names):
    """{file: bytes} for the files, in one git cat-file call."""
    data = "".join(f"{ref}:{n}\n" for n in names).encode()
    raw, out, i = git(path, "cat-file", "--batch", data=data, raw=True), {}, 0
    for n in names:
        nl = raw.index(b"\n", i)
        header = raw[i:nl].split()
        if len(header) < 3 or header[1] != b"blob":
            i = nl + 1
            continue
        size = int(header[2])
        out[n] = raw[nl + 1:nl + 1 + size]
        i = nl + 1 + size + 1
    return out


def text_of(content):
    return None if b"\0" in content[:8000] else content.decode("utf-8", "replace")


def checked_path(name):
    if not isinstance(name, str) or not SAFE_PATH.fullmatch(name) or any(p in ("", ".", "..") for p in name.rstrip("/").split("/")):
        raise Stop("give a path inside the repository, as list prints it (no leading /, no ..)")
    return name.rstrip("/")


def do_check():
    path, ref, key, branch = target()
    commit = git(path, "rev-parse", "--short", ref).strip()
    when = git(path, "log", "-1", "--format=%cI", ref).strip()
    fs = files(path, ref)
    print(json.dumps({"repo": key, "branch": branch, "clone": path, "commit": commit, "committed": when, "files": len(fs), "denied_files": sum(1 for f, _ in fs if DENIED_NAME.search(f))}))
    return 0


def do_list(folder):
    path, ref, _, _ = target()
    prefix = checked_path(folder) + "/" if folder else ""
    fs = [(f, s) for f, s in files(path, ref) if f.startswith(prefix)]
    for f, s in fs[:LIMITS["list_files"]]:
        print(json.dumps({"file": f, "bytes": s, **({"denied": True} if DENIED_NAME.search(f) else {})}))
    if len(fs) > LIMITS["list_files"]:
        print(json.dumps({"more_files_not_shown": len(fs) - LIMITS["list_files"]}))
    return 0


def do_read(name, start):
    path, ref, _, _ = target()
    name = checked_path(name)
    if DENIED_NAME.search(name):
        raise Stop(f"{name} is on the deny list (secrets, keys, credentials): it is never read. scan reports what is in it")
    size = dict(files(path, ref)).get(name)
    if size is None:
        raise Stop(f"{name} is not a file of the branch")
    if size > LIMITS["file_bytes"]:
        raise Stop(f"{name} is {size} bytes, more than {LIMITS['file_bytes']}: search in it instead")
    text = text_of(blobs(path, ref, [name]).get(name, b""))
    if text is None:
        raise Stop(f"{name} is a binary file")
    lines = text.split("\n")
    first = max(1, start)
    shown = lines[first - 1:first - 1 + LIMITS["read_lines"]]
    print(json.dumps({"file": name, "lines": len(lines), "from": first, "to": first + len(shown) - 1}))
    for n, line in enumerate(shown, first):
        print(f"{n:>5}  {mask(line)[:400]}")
    if first - 1 + len(shown) < len(lines):
        print(json.dumps({"more": f"read {name} --start {first + len(shown)}"}))
    return 0


def do_search(word, folder):
    path, ref, _, _ = target()
    if not WORD.fullmatch(word or ""):
        raise Stop("search takes one word: letters, digits and . _ : = / @ -, 2 to 100 characters")
    spec = [checked_path(folder)] if folder else []
    out = git(path, "grep", "-n", "-I", "-F", "-i", "--no-color", "--no-textconv", "-e", word, ref, "--", *spec, check=False)
    hits = 0
    for line in out.split("\n"):
        m = re.match(r"[^:]+:(.+?):(\d+):(.*)", line)
        if not m or DENIED_NAME.search(m[1]):
            continue
        hits += 1
        if hits <= LIMITS["search_hits"]:
            print(json.dumps({"file": m[1], "line": int(m[2]), "text": mask(m[3])[:300]}))
    if hits > LIMITS["search_hits"]:
        print(json.dumps({"more_hits_not_shown": hits - LIMITS["search_hits"]}))
    if not hits:
        print("no hits")
    return 0


def history_blocks(path, ref):
    """Yields (commit, file, first line, text) for each block of lines a commit of the branch added: consecutive added lines together, so a key over several lines is one block."""
    out = git(path, "log", "-p", "--no-color", "--no-ext-diff", "--no-textconv", "--unified=0", "--format=%x00COMMIT %h", f"--max-count={LIMITS['scan_commits']}", ref)
    commit = file = None
    block, start, line = [], 0, 0
    for row in out.split("\n") + ["\0END"]:
        added = row.startswith("+") and not row.startswith("+++")
        if block and not added:
            yield commit, file, start, "\n".join(block)
            block = []
        if row.startswith("\0COMMIT "):
            commit, file = row[8:].strip(), None
        elif row.startswith("+++ "):
            file = row[6:] if row.startswith("+++ b/") else None
        elif row.startswith("@@"):
            m = re.search(r"\+(\d+)", row)
            line = int(m[1]) if m else 0
        elif added and file:
            if not block:
                start = line
            block.append(row[1:])
            line += 1


def do_scan():
    path, ref, key, branch = target()
    fs = [(f, s) for f, s in files(path, ref) if s <= LIMITS["file_bytes"]][:LIMITS["scan_files"]]
    found, current = [], set()
    contents = blobs(path, ref, [f for f, _ in fs])
    for f, _ in fs:
        text = text_of(contents.get(f, b""))
        if text is None:
            continue
        for rule, off, length, h in secrets_in(text):
            current.add(h)
            found.append({"kind": "secret", "rule": rule, "file": f, "line": text.count("\n", 0, off) + 1, "length": length, "in": "branch", **({"denied_file": True} if DENIED_NAME.search(f) else {})})
        if DENIED_NAME.search(f):
            continue
        for n, row in enumerate(text.split("\n"), 1):
            for rule, rx in FLAW_RULES:
                if rx.search(row):
                    found.append({"kind": "flaw", "rule": rule, "file": f, "line": n, "text": mask(row.strip())[:200]})
    seen = set()
    for commit, f, start, text in history_blocks(path, ref):
        for rule, off, length, h in secrets_in(text):
            if h in current or h in seen:
                continue  # still in the branch (reported above), or reported for an earlier commit
            seen.add(h)
            found.append({"kind": "secret", "rule": rule, "file": f, "line": start + text.count("\n", 0, off), "length": length, "in": "history only", "commit": commit})
    for item in found[:LIMITS["findings"]]:
        print(json.dumps(item))
    print(json.dumps({"repo": key, "branch": branch, "files_scanned": len(fs), "secrets": sum(1 for x in found if x["kind"] == "secret"),
                      "secrets_history_only": sum(1 for x in found if x.get("in") == "history only"), "flaws": sum(1 for x in found if x["kind"] == "flaw"),
                      **({"more_not_shown": len(found) - LIMITS["findings"]} if len(found) > LIMITS["findings"] else {}),
                      "note": "only known patterns: no findings does not mean the code is clean"}))
    return 0


def main(argv):
    ap = argparse.ArgumentParser(prog="code_read.py", add_help=False)
    ap.add_argument("action", choices=["check", "list", "read", "search", "scan"])
    ap.add_argument("arg", nargs="?", default="")
    ap.add_argument("--start", type=int, default=1)
    ap.add_argument("--in", dest="folder", default="")
    ap.add_argument("--project", default="")  # taken, so that a --project added out of habit does no harm; the marker decides which repository is read
    try:
        a = ap.parse_args(argv)
    except SystemExit:
        return 2
    global PROJECT
    PROJECT = a.project
    try:
        if a.action == "check":
            return do_check()
        if a.action == "list":
            return do_list(a.arg)
        if a.action == "read":
            return do_read(a.arg, a.start)
        if a.action == "search":
            return do_search(a.arg, a.folder)
        return do_scan()
    except Stop as e:
        return fail(str(e))
    except subprocess.TimeoutExpired:
        return fail("git took more than 120 seconds")


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
