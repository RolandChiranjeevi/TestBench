"""The plugin's hook (testpilot/hooks/guard.py, P4): nothing without a marker, and while a request is taken a boundary that denies, allows or leaves the decision to the usual rules.

Each test works in a temporary folder with its own `.testpilot/`, so the real ~/.testpilot is never touched.
Run: python3 -m unittest discover -s testpilot/tests
"""
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(ROOT / "testpilot" / "hooks"))
import guard  # noqa: E402

SESSION = "s-1"
TOOL = f"python3 -I {ROOT}/testpilot/tools/request_call.py"


class Guard(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.cwd = Path(self.tmp.name)
        self.cfg = self.cwd / ".testpilot"
        self.cfg.mkdir()
        (self.cfg / "testbench.json").write_text("{}")
        self.folder = self.cwd / "audits" / "request-30" / "20261130-093256"

    def tearDown(self):
        self.tmp.cleanup()

    def mark(self, mode="read", session=SESSION, age=0, raw=None):
        (self.cfg / "active.json").write_text(raw if raw is not None else json.dumps(
            {"request": 30, "kind": "discover", "mode": mode, "folder": str(self.folder), "markedAt": time.time() - age, "session": session}))

    def call(self, tool, session=SESSION, **inp):
        out = guard.guard({"tool_name": tool, "tool_input": inp, "cwd": str(self.cwd), "session_id": session})
        return out and out["hookSpecificOutput"]["permissionDecision"]

    def test_without_a_marker_nothing_is_decided(self):
        self.assertIsNone(self.call("Bash", command="git status"))
        self.assertIsNone(self.call("mcp__playwright__browser_click"))

    def test_the_marker_holds_only_its_own_session_and_only_while_fresh(self):
        self.mark()
        self.assertEqual(self.call("Bash", command="git status"), "deny")
        self.assertIsNone(self.call("Bash", session="other", command="git status"), "another session is not held")
        self.mark(age=guard.MARK_MAX_AGE + 60)
        self.assertIsNone(self.call("Bash", command="git status"), "a marker left behind counts no longer")
        self.mark(session=None)
        self.assertEqual(self.call("Bash", session="any", command="git status"), "deny", "without a session in it, every session is held")

    def test_a_marker_that_cannot_be_read_holds_everything(self):
        self.mark(raw="{not json")
        self.assertEqual(self.call("Bash", command=f"{TOOL} list"), "deny")

    def test_a_code_discover_reads_the_repository_only_with_code_read_and_uses_no_browser(self):
        self.mark(mode="code-discover")
        tool = f"python3 -I {ROOT}/testpilot/tools/code_read.py"
        for command in (f"{tool} check", f"{tool} list src", f"{tool} read app.py --start 40", f"{tool} search eval", f"{tool} scan"):
            self.assertEqual(self.call("Bash", command=command), "allow", command)
        for command in (f"{tool} write x", f"{tool} read a; cat b", "git log -p", "cat ~/repo/app.py"):
            self.assertNotEqual(self.call("Bash", command=command), "allow", command)
        for tool_name in ("mcp__playwright__browser_navigate", "mcp__playwright__browser_snapshot", "mcp__plugin_testpilot_browser__browser_take_screenshot"):
            self.assertEqual(self.call(tool_name), "deny", tool_name)
        for name, inp in (("Read", {"file_path": "/elsewhere/repo/app.py"}), ("Grep", {"pattern": "x", "path": "/elsewhere/repo"}), ("Glob", {"pattern": "**/*.py", "path": "/elsewhere"}), ("Read", {"file_path": "../repo/app.py"})):
            self.assertEqual(self.call(name, **inp), "deny", (name, inp))
        self.assertIsNone(self.call("Read", file_path=str(ROOT / ".claude/skills/testpilot-requests/SKILL.md")), "the skill files are read as usual")
        projects = Path.home() / ".claude" / "projects" / "-Users-x"
        self.assertIsNone(self.call("Read", file_path=str(projects / SESSION / "tool-results" / "b5q8.txt")), "a long output of this session's own tool calls (live run #50)")
        for other in (projects / "s-2" / "tool-results" / "b.txt", projects / SESSION / "tool-results" / ".." / ".." / "s-2.jsonl", Path("/tmp") / SESSION / "tool-results" / "b.txt"):
            self.assertEqual(self.call("Read", file_path=str(other)), "deny", other)
        self.assertEqual(self.call("Write", file_path=str(self.folder / "findings.json")), "allow", "the claim folder")
        self.mark(mode="read")
        self.assertIsNone(self.call("Read", file_path="/elsewhere/repo/app.py"), "only a code-discover is held to code_read")

    def test_shell_tools_inline_python_and_secret_files_are_denied(self):
        self.mark()
        for command in ("git log", "gh pr list", "cat x", "ls", "cd a && grep x y", "find . -name a", "sed -n 1p f", "python3 -c 'print(1)'", "python3 -I - <<EOF", "echo $(cat .env)"):
            with self.subTest(command=command):
                self.assertEqual(self.call("Bash", command=command), "deny")
        self.assertEqual(self.call("Read", file_path=str(self.cwd / ".env")), "deny")
        self.assertEqual(self.call("Read", file_path="/x/.mcp.json"), "deny")
        self.assertIsNone(self.call("Read", file_path=str(ROOT / ".claude/skills/testpilot-requests/SKILL.md")))

    def test_the_helpers_are_allowed_and_only_as_plain_commands(self):
        self.mark()
        for command in (f"{TOOL} list", f"{TOOL} findings 30 --findings {self.folder}/findings-1.json", "python3 -I testpilot/tools/request_call.py known 30",
                        f"python3 -I {ROOT}/testpilot/tools/cookies.py --url http://127.0.0.1:4310/ --folder audits/request-30/20261130-093256",
                        f"{TOOL} complete 30 <<'NOTE_END'\nDiscover done: 1 plan item.\nNOTE_END", f"mkdir -p {self.folder}",
                        "python3 -I testpilot/tools/login.py 30", "python3 -I testpilot/tools/login.py 30 --project live"):
            with self.subTest(command=command[:60]):
                self.assertEqual(self.call("Bash", command=command), "allow")
        for command in (f"{TOOL} list; rm -rf x", f"{TOOL} list > out.txt", f"{TOOL} delete 30", f"{TOOL} list <<'NOTE_END'\nx\nNOTE_END",
                        "python3 -I /elsewhere/testpilot/tools/request_call.py list", "python3 -I testpilot/tools/login.py 30; echo x", "python3 -I testpilot/tools/login.py 30 > out.txt", f"{TOOL} complete 30 <<'NOTE_END'\nx\nNOTE_END\nrm -rf y", "npx playwright test"):
            with self.subTest(command=command[:60]):
                self.assertIsNone(self.call("Bash", command=command), "not allowed here: the usual rules ask")

    def test_writing_is_allowed_only_in_the_claim_folder(self):
        self.mark()
        self.assertEqual(self.call("Write", file_path=str(self.folder / "coverage.md")), "allow")
        self.assertIsNone(self.call("Write", file_path=str(self.cwd / "coverage.md")))
        self.assertIsNone(self.call("Edit", file_path=str(self.folder / ".." / ".." / "x.md")))

    def test_read_mode_allows_looking_and_denies_acting_and_files(self):
        self.mark("read")
        P = "mcp__playwright__browser_"
        self.assertEqual(self.call(P + "navigate", url="http://127.0.0.1:4310/"), "allow")
        self.assertEqual(self.call("mcp__plugin_testpilot_browser__browser_snapshot"), "allow", "the plugin's own browser has the same rules")
        for tool, inp in (("click", {}), ("fill_form", {}), ("press_key", {}), ("evaluate", {}), ("type", {"submit": True}), ("network_request", {"part": "request-body"}),
                          ("snapshot", {"filename": "audits/request-30/20261130-093256/x.yml"}), ("network_request", {"part": "response-body", "filename": "h.txt"}),
                          ("take_screenshot", {"filename": "mobile-products.png"}), ("take_screenshot", {"filename": "audits/request-30/../../bug-1-bug.png"})):
            with self.subTest(tool=tool, inp=inp):
                self.assertEqual(self.call(P + tool, **inp), "deny")
        self.assertEqual(self.call(P + "take_screenshot", filename=str(self.folder / "bug-1-before.png")), "allow")
        self.assertIsNone(self.call("mcp__other__thing"), "not a browser of this plugin")

    def test_write_mode_allows_acting_but_never_the_tools_that_run_code(self):
        self.mark("write")
        P = "mcp__playwright__browser_"
        self.assertEqual(self.call(P + "click"), "allow")
        self.assertEqual(self.call(P + "type", submit=True), "allow")
        self.assertEqual(self.call(P + "run_code_unsafe"), "deny")
        self.assertEqual(self.call(P + "file_upload"), "deny")

    def test_the_api_probe_sends_so_it_is_for_the_write_mode_only(self):
        command = f"python3 -I {ROOT}/testpilot/tools/apiprobe.py --url http://127.0.0.1:4310/ --path POST:/api/draft"
        self.mark("read")
        self.assertEqual(self.call("Bash", command=command), "deny")
        self.mark("write")
        self.assertEqual(self.call("Bash", command=command), "allow")

    def test_lock_2_a_second_value_waits_for_the_request_list(self):
        self.mark("read")
        P = "mcp__playwright__browser_"
        self.assertEqual(self.call(P + "type", text="a"), "allow")
        self.assertEqual(self.call(P + "type", text="b"), "deny")
        self.assertEqual(self.call(P + "network_requests"), "allow")
        self.assertEqual(self.call(P + "type", text="b"), "allow")
        self.mark("write")
        self.assertEqual(self.call(P + "type", text="c"), "allow", "write mode may send, so lock 2 is not its rule")

    def test_the_claim_command_notes_the_session_for_the_marker(self):
        self.assertIsNone(self.call("Bash", command=f"{TOOL} claim 30"))
        note = json.loads((self.cfg / "claiming.json").read_text())
        self.assertEqual(note["session"], SESSION)

    def test_run_as_a_hook_it_prints_the_decision_and_nothing_without_a_marker(self):
        def run(call):
            return subprocess.run([sys.executable, "-I", str(ROOT / "testpilot/hooks/guard.py")], input=json.dumps(call), capture_output=True, text=True, cwd=self.cwd, timeout=30)
        call = {"tool_name": "Bash", "tool_input": {"command": "git status"}, "cwd": str(self.cwd), "session_id": SESSION}
        self.assertEqual(run(call).stdout, "")
        self.mark()
        out = json.loads(run(call).stdout)
        self.assertEqual(out["hookSpecificOutput"]["permissionDecision"], "deny")
        self.assertEqual(out["hookSpecificOutput"]["hookEventName"], "PreToolUse")


class HelperMarks(unittest.TestCase):
    """request_call.py writes the marker on claim (with the session the hook noted) and takes it away on complete and release, and only its own."""

    def setUp(self):
        sys.path.insert(0, str(ROOT / "testpilot" / "tools"))
        import request_call
        self.rc = request_call
        self.tmp = tempfile.TemporaryDirectory()
        self.old = (os.getcwd(), request_call.CONFIG)
        os.chdir(self.tmp.name)
        os.mkdir(".testpilot")
        request_call.CONFIG = ".testpilot"

    def tearDown(self):
        os.chdir(self.old[0])
        self.rc.CONFIG = self.old[1]
        self.tmp.cleanup()

    def test_claim_marks_with_the_mode_and_session_and_complete_unmarks(self):
        Path(".testpilot/claiming.json").write_text(json.dumps({"session": SESSION, "at": time.time()}))
        Path(".testpilot/active-lock2.json").write_text('{"pending": true}')
        q = {"id": 30, "kind": "discover", "claimedAt": "2026-11-30T09:32:56Z", "options": {"targetMode": "full", "production": False}}
        self.rc.mark(q, "full")
        m = json.loads(Path(".testpilot/active.json").read_text())
        self.assertEqual((m["request"], m["mode"], m["session"]), (30, "write", SESSION))
        self.assertTrue(m["folder"].endswith("audits/request-30/20261130-093256"))
        self.assertFalse(Path(".testpilot/active-lock2.json").exists(), "lock 2 starts again with each claim")
        for perm, opts in (("observe", {"targetMode": "full"}), ("full", {"targetMode": "observe_only"}), ("full", {"targetMode": "full", "production": True})):
            self.rc.mark({**q, "options": opts}, perm)
            self.assertEqual(json.loads(Path(".testpilot/active.json").read_text())["mode"], "read", (perm, opts))
        self.rc.unmark(31)
        self.assertTrue(Path(".testpilot/active.json").exists(), "another request's marker stays")
        self.rc.unmark(30)
        self.assertFalse(Path(".testpilot/active.json").exists())

    def test_the_browsers_own_files_go_when_the_request_ends_and_only_then(self):
        # sauce #39: 990 snapshots stayed in ~/.playwright-mcp/, 54 with a demo password or key
        out = Path(self.tmp.name) / "browser-output"
        (out / "sub").mkdir(parents=True)
        (out / "page-1.yml").write_text("password: x")
        old = self.rc.BROWSER_OUTPUT
        self.rc.BROWSER_OUTPUT = str(out)
        try:
            self.rc.mark({"id": 30, "kind": "discover", "claimedAt": "2026-11-30T09:32:56Z", "options": {}}, "full")
            self.rc.unmark(31)
            self.assertTrue((out / "page-1.yml").exists(), "another request's end leaves them")
            self.rc.unmark(30)
            self.assertEqual(sorted(p.name for p in out.iterdir()), ["sub"], "files go, a folder stays")
        finally:
            self.rc.BROWSER_OUTPUT = old

    def test_a_code_discover_marks_its_repository_branch_and_profile_and_its_note_is_only_counts(self):
        q = {"id": 31, "kind": "code-discover", "claimedAt": "2026-12-03T16:00:00Z", "code": {"repo": "github.com/acme/shop", "branch": "feature/x", "gitMode": "pr"}}
        self.rc.mark(q, "observe", "live")
        m = json.loads(Path(".testpilot/active.json").read_text())
        self.assertEqual((m["mode"], m["code"], m["project"]), ("code-discover", {"repo": "github.com/acme/shop", "branch": "feature/x", "gitMode": "pr"}, "live"))
        self.assertEqual(self.rc.code_of({"repo": "github.com/a/b", "branch": "main", "gitMode": "push"})["gitMode"], "off", "only off, local or pr is passed on")
        self.assertEqual(self.rc.code_of({"repo": "github.com/a/b", "branch": "main"})["gitMode"], "off")
        self.assertEqual(self.rc.marked_kind(31), "code-discover")
        self.assertIsNone(self.rc.marked_kind(32))
        self.rc.mark({"id": 30, "kind": "loadtest", "claimedAt": "2026-11-30T09:32:56Z"}, "full", "live")
        self.assertNotIn("code", json.loads(Path(".testpilot/active.json").read_text()), "only a code-discover carries a repository")
        ok = "Code discover done: 3 secrets (1 only in history), 4 flaws, 7 observations, 5 test cases, 2 plan items, 1 coverage gap. 12 files read."
        self.assertTrue(self.rc.CODE_NOTE.fullmatch(ok))
        for good in (ok.replace("read.", "read, 3 spec files on a local branch, not pushed."), ok.replace("read.", "read, 0 spec files on a local branch, pushed.")):
            self.assertTrue(self.rc.CODE_NOTE.fullmatch(good), good)
        for bad in (ok.replace("12 files", "app.py and 11 files"), ok + " Rotate the AWS key.", "Code discover done.", ok.replace("read.", "read, 3 spec files on testpilot/discover-31.")):
            self.assertIsNone(self.rc.CODE_NOTE.fullmatch(bad), bad)

    def test_the_projects_test_repository_goes_in_the_marker_of_a_discover_and_a_code_discover_only(self):
        t = {"repo": "acme/shop-e2e", "base": "main"}
        for kind in ("discover", "code-discover"):
            self.rc.mark({"id": 30, "kind": kind, "claimedAt": "2026-11-30T09:32:56Z", "options": {}, "code": {"repo": "github.com/acme/shop", "branch": "main"}, "testRepo": t}, "observe", "live")
            self.assertEqual(json.loads(Path(".testpilot/active.json").read_text()).get("testRepo"), t, kind)
        self.rc.mark({"id": 30, "kind": "loadtest", "claimedAt": "2026-11-30T09:32:56Z", "testRepo": t}, "full")
        self.assertNotIn("testRepo", json.loads(Path(".testpilot/active.json").read_text()))
        for bad in ({"repo": "acme/shop e2e"}, {"repo": "../x/y"}, {"repo": "acme/shop", "base": "a..b"}, "acme/shop", None):
            self.assertIsNone(self.rc.test_repo_of(bad), bad)
        self.assertEqual(self.rc.test_repo_of({"repo": "acme/shop"}), {"repo": "acme/shop", "base": "main"})

    def test_an_old_session_note_is_not_used(self):
        Path(".testpilot/claiming.json").write_text(json.dumps({"session": SESSION, "at": time.time() - 3600}))
        self.rc.mark({"id": 30, "kind": "loadtest", "claimedAt": "2026-11-30T09:32:56Z"}, "full")
        m = json.loads(Path(".testpilot/active.json").read_text())
        self.assertEqual((m["mode"], m["session"]), ("loadtest", None))


if __name__ == "__main__":
    unittest.main()
