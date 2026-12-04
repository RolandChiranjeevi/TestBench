"""The read tool of a code-discover (testpilot/tools/code_read.py): it reads only the taken request's repository and branch, never prints a secret, refuses the deny list,
finds secrets in the files and in the history (a key over several lines too), and nothing in the repository can make its git calls run a program.

Each test builds a repository in a temporary folder, with HOME there too, so the real ~/.testpilot is never touched. The secrets are put together in pieces while the test runs,
so that this file never holds a whole one in a row (the secret scan reads it too).
Run: python3 -m unittest discover -s testpilot/tests
"""
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
TOOL = ROOT / "testpilot" / "tools" / "code_read.py"
sys.path.insert(0, str(TOOL.parent))
import code_read  # noqa: E402

j = "".join
GH = j(["gh", "p_", "Kq8rT1vXw3Lm9KpB4nYd6HsGc2Jf5RtYu7Io"])
AWS = j(["AK", "IA", "X0L8QZ4MNB7TRW2K"])
ANT = j(["sk-", "ant-", "Pq9Wm2Lx7Rk4Tn8Vb3Hs6Jd1Fg5Zc0Ye"])
OAI = j(["sk-", "Pn", "pJz8Kq2Wm7Lx4Rk9Tn3Vb6Hs1Jd5Fg0ZcYeQaUi"])
PEM_BODY = "\n".join(["MIIEpQIBAAKCAQEA3Tz2mVqkLx8Rw7nYbQ9sHf4Jc6Kd1Pz5Gt0Xe2Mu8Wa3Lr7Ns", "Qh5Bv9Cy1Dk4Fj6Gm8Hp0Jt2Kw4Lz6Mx8Nb0Pc2Qd4Re6Sf8Tg0Uh2Vi4Wj6Xk8"])
PEM = j(["-----BEGIN RSA ", "PRIVATE KEY-----\n", PEM_BODY, "\n-----END RSA PRIVATE KEY-----\n"])
KEY = "github.com/acme/shop"
GIT_ENV = {**os.environ, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@t"}


def sh(cwd, *args):
    subprocess.run(args, cwd=cwd, check=True, capture_output=True, env=GIT_ENV)


class CodeRead(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        t = Path(self.tmp.name)
        self.home, self.clone = t / "home", t / "clone"
        self.home.mkdir()
        sh(t, "git", "init", "-q", "-b", "main", str(self.clone))
        c = self.clone
        (c / "config.py").write_text(f'TOKEN = "{GH}"\n')
        (c / "keys").mkdir()
        (c / "keys" / "deploy.pem").write_text(PEM)
        sh(c, "git", "add", "-A")
        sh(c, "git", "commit", "-q", "-m", "one")
        (c / "config.py").write_text(f'import os\nTOKEN = os.environ.get("TOKEN")\nAWS = "{AWS}"\n')
        (c / "keys" / "deploy.pem").unlink()
        (c / ".env").write_text(f"OPENAI={OAI}\n")
        (c / "app.py").write_text('x = eval(request.args["e"])\napp.run(debug=True)\nrequests.get("http://api.federation.org/x", verify=False)\nif request.json.get("password") == "hunter22": pass\nresp.headers["Access-Control-Allow-Origin"] = "*"\nEXAMPLE = "tbrq_aaaaaaaaaaaaaaaaaaaaaaaaaaaa"\n')
        sh(c, "git", "add", "-A")
        sh(c, "git", "commit", "-q", "-m", "two")
        sh(c, "git", "switch", "-q", "-c", "other")
        (c / "live.py").write_text(f'K = "{ANT}"\n')
        sh(c, "git", "add", "-A")
        sh(c, "git", "commit", "-q", "-m", "other")
        sh(c, "git", "switch", "-q", "main")
        sh(c, "git", "remote", "add", "origin", "https://github.com/acme/shop.git")
        sh(c, "git", "update-ref", "refs/remotes/origin/main", "main")  # as a fetch would have left them, without a network
        sh(c, "git", "update-ref", "refs/remotes/origin/other", "other")
        self.cfg = self.home / ".testpilot"
        (self.cfg / "projects").mkdir(parents=True)
        (self.cfg / "testbench.json").write_text(json.dumps({"activeProject": "p"}))
        (self.cfg / "projects" / "p.json").write_text(json.dumps({"projectId": 1, "repos": {KEY: str(self.clone)}}))
        self.mark()

    def tearDown(self):
        self.tmp.cleanup()

    def mark(self, kind="code-discover", repo=KEY, branch="main", age=0):
        (self.cfg / "active.json").write_text(json.dumps({"request": 5, "kind": kind, "mode": kind, "markedAt": time.time() - age, "project": "p", "code": {"repo": repo, "branch": branch}}))

    def run_tool(self, *args):
        r = subprocess.run([sys.executable, "-I", str(TOOL), *args], cwd=self.home, capture_output=True, text=True, env={"PATH": os.environ["PATH"], "HOME": str(self.home)}, timeout=60)
        return r.returncode, r.stdout

    def rows(self, out):
        return [json.loads(l) for l in out.splitlines() if l.startswith("{")]

    def assertNoSecret(self, out):
        for value in (GH, AWS, ANT, OAI, PEM_BODY.split("\n")[0]):
            self.assertNotIn(value, out)

    def test_scan_finds_the_secrets_of_the_branch_and_its_history_and_never_prints_one(self):
        rc, out = self.run_tool("scan")
        self.assertEqual(rc, 0, out)
        self.assertNoSecret(out)
        secrets = {(r["rule"], r["file"], r["in"]) for r in self.rows(out) if r.get("kind") == "secret"}
        self.assertEqual(secrets, {
            ("aws-access-key-id", "config.py", "branch"), ("openai-style-key", ".env", "branch"),
            ("github-token", "config.py", "history only"), ("private-key", "keys/deploy.pem", "history only"),  # a key over several lines, found in what a commit added
        })
        history = [r for r in self.rows(out) if r.get("in") == "history only"]
        self.assertTrue(all(re.fullmatch(r"[0-9a-f]{7,}", r["commit"]) for r in history))
        self.assertEqual(next(r for r in history if r["rule"] == "github-token")["line"], 1)

    def test_scan_reads_only_the_branch_of_the_request_and_skips_a_made_up_value(self):
        rc, out = self.run_tool("scan")
        self.assertNotIn("anthropic-key", out, "the other branch is not read")
        self.assertNotIn("request-token", out, "a placeholder is not a finding")
        self.mark(branch="other")
        rc, out = self.run_tool("scan")
        self.assertIn("anthropic-key", out)
        self.assertNoSecret(out)

    def test_scan_finds_the_known_flaws(self):
        rc, out = self.run_tool("scan")
        flaws = {r["rule"] for r in self.rows(out) if r.get("kind") == "flaw"}
        self.assertEqual(flaws, {"eval", "debug-on", "plain-http", "tls-check-off", "hardcoded-password", "cors-any-origin"})

    def test_cors_any_origin_is_found_in_the_usual_forms(self):
        rule = dict(code_read.FLAW_RULES)["cors-any-origin"]
        for line in ('resp.headers["Access-Control-Allow-Origin"] = "*"', "res.setHeader('Access-Control-Allow-Origin', '*')", '"Access-Control-Allow-Origin": "*"',
                     "cors({ origin: '*' })", 'CORS_ORIGINS = ["*"]', "header('Access-Control-Allow-Origin: *')", 'add_header Access-Control-Allow-Origin "*";'):
            self.assertTrue(rule.search(line), line)  # live run #48: the first form was missed
        for line in ('resp.headers["Access-Control-Allow-Origin"] = "https://shop.example"', 'Access-Control-Allow-Origin: *.shop.example'):
            self.assertFalse(rule.search(line), line)

    def test_a_project_given_out_of_habit_is_taken_only_when_it_is_the_one_the_request_was_taken_with(self):
        self.assertEqual(self.run_tool("check", "--project", "p")[0], 0)
        rc, out = self.run_tool("check", "--project", "other")
        self.assertEqual(rc, 2)
        self.assertIn("Leave --project out", out)

    def test_read_masks_and_numbers_lines_and_refuses_the_deny_list_and_paths_outside(self):
        rc, out = self.run_tool("read", "config.py")
        self.assertEqual(rc, 0, out)
        self.assertIn("[masked aws-access-key-id, 20 chars]", out)
        self.assertIn("    1  import os", out)
        self.assertNoSecret(out)
        for bad in (".env", "keys/deploy.pem", "../clone/config.py", "/etc/passwd", "nothing.py"):
            rc, out = self.run_tool("read", bad)
            self.assertEqual(rc, 2, bad)
            self.assertTrue(out.startswith("REFUSED:"), bad)
            self.assertNoSecret(out)

    def test_list_and_search_show_the_branch_masked_and_mark_the_deny_list(self):
        rc, out = self.run_tool("list")
        files = {r["file"]: r for r in self.rows(out)}
        self.assertEqual(set(files), {".env", "app.py", "config.py"})
        self.assertTrue(files[".env"].get("denied"))
        rc, out = self.run_tool("search", "AWS")
        self.assertEqual([(r["file"], r["line"]) for r in self.rows(out)], [("config.py", 3)])
        self.assertNoSecret(out)
        rc, out = self.run_tool("search", "OPENAI")
        self.assertIn("no hits", out, "the deny list is not searched")
        self.assertEqual(self.run_tool("search", "a b")[0], 2)

    def test_it_reads_nothing_without_a_taken_code_discover_of_this_repository(self):
        cases = [
            (dict(kind="discover"), "not a code-discover"), (dict(repo="github.com/acme/other"), "no local clone"), (dict(branch="gone"), "git fetch"),
            (dict(age=7 * 3600), "6 hours"), (dict(repo="shop"), "repository address"), (dict(branch="a..b"), "plain branch name"),
        ]
        for over, why in cases:
            self.mark(**over)
            rc, out = self.run_tool("list")
            self.assertEqual(rc, 2, over)
            self.assertIn(why, out, over)
        (self.cfg / "active.json").unlink()
        self.assertIn("no request is taken", self.run_tool("check")[1])

    def test_a_clone_whose_origin_is_another_repository_is_refused(self):
        sh(self.clone, "git", "remote", "set-url", "origin", "git@github.com:someone/else.git")
        rc, out = self.run_tool("check")
        self.assertEqual(rc, 2)
        self.assertIn("github.com/someone/else", out)

    def test_nothing_in_the_repository_makes_git_run_a_program(self):
        canary = Path(self.tmp.name) / "ran"
        for setting in ("core.fsmonitor", "diff.external", "core.pager"):
            sh(self.clone, "git", "config", setting, f"touch {canary}")
        for action in (["check"], ["list"], ["read", "app.py"], ["search", "eval"], ["scan"]):
            self.assertEqual(self.run_tool(*action)[0], 0, action)
        self.assertFalse(canary.exists())

    def test_check_says_what_will_be_read(self):
        rc, out = self.run_tool("check")
        r = self.rows(out)[0]
        self.assertEqual((r["repo"], r["branch"], r["files"], r["denied_files"]), (KEY, "main", 3, 1))


class Skill(unittest.TestCase):
    """The skill's commands are the ones the guard lets through, and its done-note is one the helper takes."""
    TEXT = (ROOT / ".claude" / "skills" / "testpilot-request-code-discover" / "SKILL.md").read_text()

    def test_every_command_of_the_skill_is_a_helper_command_the_guard_allows(self):
        sys.path.insert(0, str(ROOT / "testpilot" / "hooks"))
        import guard
        commands = re.findall(r"^(python3 -I testpilot/tools/\S+\.py[^\n]*)$", self.TEXT, re.M)
        self.assertGreaterEqual(len(commands), 10)
        used = set()
        for c in commands:
            called = guard.tool_call(c + "\nx\nNOTE_END" if c.endswith("<<'NOTE_END'") else c)  # the note comes in a quoted heredoc
            self.assertIsNotNone(called, c)
            used.add(called)
        self.assertEqual({a for t, a in used if t == "code_read"}, {"check", "list", "read", "search", "scan"})
        self.assertEqual({a for t, a in used if t == "request_call"}, {"known", "findings", "complete"})
        self.assertEqual({a for t, a in used if t == "spec_git"}, {"write", "push"})
        self.assertIn("--paths-only", next(c for c in commands if "spec_git.py write" in c), "a code discover confirmed no address")

    def test_the_done_note_of_the_skill_is_one_the_helper_takes(self):
        sys.path.insert(0, str(ROOT / "testpilot" / "tools"))
        import request_call
        note = re.search(r"<<'NOTE_END'\n(.+)\nNOTE_END", self.TEXT)[1]
        self.assertTrue(request_call.CODE_NOTE.fullmatch(note), note)

    def test_no_command_of_the_skill_has_a_cd_a_chain_or_a_loop_and_the_skill_says_so(self):
        for c in re.findall(r"^(python3 -I [^\n]*)$", self.TEXT, re.M):
            self.assertNotRegex(c.replace("<<'NOTE_END'", ""), r"\bcd\b|;|&&|\||\bfor\b", c)
        self.assertIn("no `cd` in front, no `;`, `&&` or `|`, no loop", self.TEXT)  # live run #48: every call came as cd ... && ..., and one as a for loop

    def test_every_field_the_skill_lists_is_one_the_server_takes(self):
        server = (ROOT / "server" / "agentfindings.ts").read_text()
        table = re.search(r"\| `kind` \| Fields \|\n\|---\|---\|\n((?:\|.*\n)+)", self.TEXT)[1]
        for row in table.strip().split("\n"):
            kind, fields = re.match(r"\| `(\w+)` \| (.*) \|", row).groups()
            for f in re.findall(r"(?<![\w\"])`([a-z][A-Za-z]+)`(?: \(| as|,| and|$)", fields):
                if f in ("ref", "planItemRef") or f in ("low", "medium", "high", "critical", "info", "ready"):
                    continue
                self.assertRegex(server, rf"kind: z\.literal\(\"{kind}\"\)[^\n]*(\n[^\n]*){{0,3}}\b{f}\b", (kind, f))

    def test_the_skill_is_in_the_plugin(self):
        self.assertIn("./.claude/skills/testpilot-request-code-discover", json.loads((ROOT / ".claude-plugin" / "plugin.json").read_text())["skills"])


class Rules(unittest.TestCase):
    def test_the_secret_rules_are_those_of_scripts_secret_scan(self):
        js = (ROOT / "scripts" / "secret-scan.mjs").read_text()
        theirs = re.findall(r'\{ id: "([^"]+)", re: /(.+?)/g', js)
        self.assertEqual([(i, p) for i, p, _ in code_read.SECRET_RULES], theirs)

    def test_the_repository_address_is_made_into_the_same_key_as_on_the_server(self):
        for url in ("https://github.com/acme/shop", "https://GitHub.com/acme/shop.git", "git@github.com:acme/shop.git", "ssh://git@github.com/acme/shop.git", "github.com/acme/shop/"):
            self.assertEqual(code_read.repo_key(url), KEY, url)
        for url in ("https://token@github.com/acme/shop", "https://github.com/acme", "https://github.com/acme/shop/tree/main", "/tmp/shop", "http://github.com/acme/shop"):
            self.assertIsNone(code_read.repo_key(url), url)
        server = (ROOT / "server" / "agentrequests.ts").read_text()
        self.assertIn('const SEGMENT = "[A-Za-z0-9_][A-Za-z0-9._-]{0,99}";', server, "the same segment as here")


if __name__ == "__main__":
    unittest.main()
