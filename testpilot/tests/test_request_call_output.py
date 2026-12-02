"""What `testpilot/tools/request_call.py` prints: terminal-safe, and the contract in docs/agent-requests.md ("What the helper prints, and its exit codes").

Two things are tested here, and both are about the lines the helper prints, never about what the skills do with them:
  1. A property: whatever text a server (or a library) puts in an answer, everything the helper prints is printable ASCII and line breaks. Strings are made up by a seeded random generator from
     the characters that can steer a terminal (escape sequences, C1 controls, right-to-left and invisible characters, line separators, a BOM, emoji), so the test is the same on every run.
  2. A contract: each row of the table in the docs is run, and its exit code and the shape of its first line must be what the docs say.
Run: python3 -m unittest discover -s testpilot/tests
"""
import contextlib
import io
import json
import os
import random
import re
import shutil
import sys
import tempfile
import unittest
import urllib.error
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent.parent
DOCS = (ROOT / "docs" / "agent-requests.md").read_text()
sys.path.insert(0, str(ROOT / "testpilot" / "tools"))
import request_call  # noqa: E402

TOKEN = "tbrq_" + "a" * 24
VAR = "TB_TOK_CONTRACT"

# Everything that can steer a terminal or hide what a line says, and a few plain characters to mix with it.
PIECES = ["\x1b", "\x1b[31m", "\x1b]0;owned\x07", "\x9b", "\x85", "\x00", "\r", "\n", "\t", "\x7f", "\x08", "‮", "‪", "⁦", "⁩", "​", "‏", "⁠", "﻿",
          " ", " ", "\U000e0041", "\U0001f600", "́", "é", "ö", "a", "Z", "7", " ", "<script>", "'", '"', "\\", "`", "$("]


def nasty(rng, longest=14):
    return "".join(rng.choice(PIECES) for _ in range(rng.randint(1, longest)))


def printable_only(text):
    return all(c == "\n" or 0x20 <= ord(c) <= 0x7E for c in text)


def shown(data, code="200", action="list", rid=""):
    """What `show` prints for an answer (data, as JSON) and its exit status."""
    out = io.StringIO()
    with contextlib.redirect_stdout(out), mock.patch.object(request_call, "CONFIG", None):  # never a marker in a real .testpilot/
        status = request_call.show(json.dumps(data).encode(), code, action, rid)
    return status, out.getvalue()


class PrintableTests(unittest.TestCase):
    def test_every_character_that_can_steer_a_terminal_becomes_a_visible_escape(self):
        for ch, shown_as in (("\x1b", "\\x1b"), ("\x9b", "\\x9b"), ("\x00", "\\x00"), ("\x7f", "\\x7f"), ("\r", "\\r"), ("\n", "\\n"), ("\t", "\\t"), ("‮", "\\u202e"), ("⁦", "\\u2066"),
                             ("​", "\\u200b"), ("﻿", "\\ufeff"), (" ", "\\u2028"), ("\U0001f600", "\\U0001f600"), ("\U000e0041", "\\U000e0041")):
            with self.subTest(char=shown_as):
                self.assertEqual(request_call.printable("a" + ch + "b"), "a" + shown_as + "b")

    def test_plain_ascii_is_left_exactly_as_it_is(self):
        text = "The request number must be the number of a request (1-9): `x` \"y\" 'z' \\ <>&$"
        self.assertEqual(request_call.printable(text), text)

    def test_what_it_makes_is_always_printable_ascii_without_line_breaks(self):
        rng = random.Random(20261124)
        for _ in range(300):
            out = request_call.printable(nasty(rng, 40))
            self.assertTrue(all(0x20 <= ord(c) <= 0x7E for c in out), repr(out))


class NothingFromAServerSteersATerminal(unittest.TestCase):
    """Property: the same seeded random strings in every text field of every kind of answer, and the output is printable ASCII and line breaks, and nothing else."""

    ROUNDS = 150

    def request(self, rng, kind):
        s = lambda: nasty(rng)
        base = {"id": rng.randint(1, 99), "kind": kind, "status": s(), "environment": s(), "targetUrl": s(), "name": s(), "note": s(), "createdBy": s(), "createdAt": s(), "runId": s(),
                "tests": [{"id": 1, "framework": s(), "file": s(), "title": s(), "fullName": s()}] * 2, "resultNote": s(), "releaseNote": s(), "resultRunId": s(), "finishedAt": s(),
                "claimedAt": s(), "caseCount": s(), "progress": s(), "warning": s(), "resultAuditId": s()}
        if kind == "discover":
            base["options"] = {"targetMode": s(), "gitMode": s(), "deliverables": [s(), "plan"], "viewports": [s()], "checks": [s()], "depth": s(), "production": s()}
        if kind == "loadtest":
            base["loadOptions"] = {"vus": s(), "durationSeconds": s(), "paths": [s(), s()], "maxErrorRatePercent": s()}
        if kind == "run":
            base["cases"] = [{"caseId": s(), "key": s(), "title": s(), "priority": s(), "description": s(), "preconditions": s(),
                              "steps": [{"id": s(), "action": s(), "expected": s()}], "automatedTests": [{"fullName": s()}], "specFiles": [s()]}]
        return base

    def test_listing_and_claiming_every_kind_of_request(self):
        rng = random.Random(7)
        for i in range(self.ROUNDS):
            for kind in ("discover", "rerun", "run", "loadtest"):
                for action, rid, wrap in (("list", "", lambda q: [q]), ("list", "12", lambda q: [dict(q, id=12)]), ("claim", "12", lambda q: dict(q, id=12))):
                    status, out = shown(wrap(self.request(rng, kind)), "200", action, rid)
                    self.assertTrue(printable_only(out), f"{kind} {action} round {i}: {out!r}")

    def test_release_and_complete_with_notes_and_warnings_from_the_server(self):
        rng = random.Random(8)
        for i in range(self.ROUNDS):
            for action in ("release", "complete"):
                status, out = shown(self.request(rng, "run"), "200", action, "12")
                self.assertTrue(printable_only(out), f"{action} round {i}: {out!r}")

    def test_results_and_a_refused_answer_with_text_where_a_number_should_be(self):
        rng = random.Random(9)
        for i in range(self.ROUNDS):
            s = lambda: nasty(rng)
            for action, data in (("result", {"runId": s(), "total": s(), "linked": s()}),
                                 ("case-results", {"reported": s(), "counts": {"passed": s(), "failed": s()}, "progress": {"total": s(), "reported": s()}}),
                                 ("load-result", {"verdict": s(), "outcome": s()})):
                status, out = shown(data, "200", action, "12")
                self.assertTrue(printable_only(out), f"{action} round {i}: {out!r}")
            for data in ({"error": s()}, {"error": {"a": s()}}, [s()], s(), {"other": s()}):
                status, out = shown(data, "409", "complete", "12")
                self.assertEqual(status, 1)
                self.assertTrue(printable_only(out), f"refused round {i}: {out!r}")

    def test_an_answer_that_is_not_json_prints_a_fixed_line(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            status = request_call.show(b"\x1b[31m not json \xe2\x80\xae", "200", "list", "")
        self.assertEqual((status, out.getvalue()), (1, "the answer was not JSON\n"))


@contextlib.contextmanager
def agent_folder(profile=True, var=VAR):
    """A temporary agent folder (the helper reads `.testpilot/` and `audits/` from the folder it is run in), with a profile unless told not to."""
    old, d = os.getcwd(), tempfile.mkdtemp()
    try:
        os.chdir(d)
        if profile:
            Path(".testpilot/projects").mkdir(parents=True)
            Path(".testpilot/testbench.json").write_text(json.dumps({"baseUrl": "http://127.0.0.1:1", "activeProject": "p"}))
            Path(".testpilot/projects/p.json").write_text(json.dumps({"projectId": 7, **({"requestTokenEnvVar": var} if var else {})}))
        yield Path(d)
    finally:
        os.chdir(old)
        shutil.rmtree(d, ignore_errors=True)


def run_main(args, *, send=None, token=TOKEN):
    """Runs the helper in the current folder with the call to TestBench replaced by `send` (a function, or an exception to raise). Returns (exit status, stdout, stderr)."""
    out, err = io.StringIO(), io.StringIO()
    env = {"PATH": os.environ.get("PATH", ""), "HOME": os.path.join(os.getcwd(), "_home")}  # never the developer's own ~/.testpilot/
    if token is not None:
        env[VAR] = token
    with mock.patch.dict(os.environ, env, clear=True), mock.patch.object(request_call, "send", side_effect=send), contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        status = request_call.main(args)
    return status, out.getvalue(), err.getvalue()


def answer(code, data):
    return lambda *a, **k: (code, json.dumps(data).encode() if not isinstance(data, bytes) else data)


FOLDER = "audits/request-12/20261123-194213"
FINDINGS = {"findings": [{"kind": "observation", "title": "One", "severity": "info"}]}


def put(path, content):
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    Path(path).write_text(content if isinstance(content, str) else json.dumps(content))


DOT = "\u00b7"


def rows(*lines):
    return "\n".join(l.replace(" | ", f" {DOT} ") for l in lines) + "\n"


FORM_ALL = rows(
    "## /form.html",
    "Name | empty | tried | actions 1 | required message seen",
    "Name | wrong-kind | tried | actions 2, 3 | spaces, emoji, <> and a line break refused",
    "Name | too-long | tried | actions 4 | 300 letters accepted",
    "Name | boundary | tried | actions 5 | one letter accepted",
    "Email | format | tried | actions 6 | no @ refused",
    "Form | enter | tried | actions 7 | Enter sent it",
    "## /about.html",
    "Page | links | tried | actions 8 | same origin links open",
)
COVERAGE = f"{FOLDER}/coverage.md"
ACTIONS_LOG = "1. /form.html: x\n2. /form.html: y\n8. /about.html: z\n"


class PrecheckSeesWhatIsMissingBeforeLogout(unittest.TestCase):
    def check(self, coverage, log=ACTIONS_LOG, args=None):
        with agent_folder():
            put(COVERAGE, coverage)
            put(f"{FOLDER}/actions.md", log)
            status, out, err = run_main(args or ["precheck", "12", f"--coverage={COVERAGE}"])
        return status, out.splitlines()

    def test_a_form_with_every_input_class_and_a_page_with_only_links_is_ok(self):
        status, lines = self.check(FORM_ALL)
        self.assertEqual(status, 0, lines)
        self.assertRegex(lines[0], r"^precheck: 2 pages, 7 rows \(tried 7, issue 0, not tried 0\), 0 gaps$")

    def test_a_form_page_without_too_long_boundary_format_and_enter_is_a_gap_that_names_them(self):
        short = rows("## /form.html", "Name | empty | tried | actions 1 | x", "Name | wrong-kind | tried | actions 2 | x", "## /about.html", "Page | links | tried | actions 8 | x")
        status, lines = self.check(short)
        self.assertEqual(status, 1)
        self.assertIn("GAP /form.html: takes input, but no row for: too-long, boundary, format, enter", lines)

    def test_a_row_can_name_several_classes_at_once(self):
        both = FORM_ALL.replace(f"Name {DOT} too-long {DOT} tried {DOT} actions 4", f"Name {DOT} too-long/boundary {DOT} tried {DOT} actions 4").replace(f"Name {DOT} boundary {DOT} tried {DOT} actions 5 {DOT} one letter accepted\n", "")
        status, lines = self.check(both)
        self.assertEqual(status, 0, lines)

    def test_a_page_acted_on_in_the_log_with_no_rows_is_a_gap(self):
        status, lines = self.check(FORM_ALL, log=ACTIONS_LOG + "9. /cart.html?id=4: pressed\n")
        self.assertEqual(status, 1)
        self.assertIn("GAP /cart.html: acted on in actions.md but no coverage rows", lines)

    def test_a_row_that_says_tried_without_action_numbers_counts_as_not_tried_and_is_a_gap(self):
        bad = FORM_ALL.replace(f"Form {DOT} enter {DOT} tried {DOT} actions 7 {DOT} Enter sent it", f"Form {DOT} enter {DOT} tried {DOT} it worked")
        status, lines = self.check(bad)
        self.assertEqual(status, 1)
        self.assertRegex(lines[0], r"\(tried 6, issue 0, not tried 1\), 1 gaps$")
        self.assertTrue(any(l.startswith("GAP /form.html | Form | enter: says tried but names no action numbers") for l in lines), lines)

    def test_a_not_tried_row_with_a_reason_is_listed_as_left_and_is_not_a_gap(self):
        left = FORM_ALL.replace(f"Form {DOT} enter {DOT} tried {DOT} actions 7 {DOT} Enter sent it", f"Form {DOT} enter {DOT} not tried {DOT} a CAPTCHA")
        status, lines = self.check(left)
        self.assertEqual(status, 0, lines)
        self.assertIn("LEFT /form.html | Form | enter | a CAPTCHA", lines)

    def test_a_not_tried_row_with_a_soft_reason_is_a_gap_because_that_is_how_deep_run_3_left_the_checkout_form(self):
        soft = FORM_ALL.replace(f"Form {DOT} enter {DOT} tried {DOT} actions 7 {DOT} Enter sent it", f"Form {DOT} enter {DOT} not tried {DOT} not reached in this run")
        status, lines = self.check(soft)
        self.assertEqual(status, 1)
        self.assertTrue(any(l.startswith("GAP /form.html | Form | enter: not tried, and \"not reached in this run\" is not a hard reason") for l in lines), lines)

    def test_the_reasons_that_only_say_it_was_not_done_are_gaps_too_as_not_looked_at_was_for_three_pages_in_deep_key1(self):
        for why in ("not looked at in another size", "did not look at it", "didn't look at it", "never looked at at tablet size", "not checked", "not examined", "not covered", "not tried yet"):
            with self.subTest(why=why):
                soft = FORM_ALL.replace(f"Form {DOT} enter {DOT} tried {DOT} actions 7 {DOT} Enter sent it", f"Form {DOT} enter {DOT} not tried {DOT} {why}")
                status, lines = self.check(soft)
                self.assertEqual(status, 1, lines)
                self.assertTrue(any(l.startswith("GAP /form.html | Form | enter: not tried") for l in lines), lines)

    def test_a_reason_that_says_why_it_could_not_be_done_is_still_not_a_gap(self):
        for why in ("a CAPTCHA", "another origin (x.com): not followed", "a tool is missing: no PDF renderer here", "the session had ended on its own"):
            with self.subTest(why=why):
                left = FORM_ALL.replace(f"Form {DOT} enter {DOT} tried {DOT} actions 7 {DOT} Enter sent it", f"Form {DOT} enter {DOT} not tried {DOT} {why}")
                status, lines = self.check(left)
                self.assertEqual(status, 0, lines)

    def test_a_file_outside_the_request_folder_or_not_markdown_is_refused(self):
        for path in ("elsewhere.md", f"{FOLDER}/coverage.txt"):
            with self.subTest(path=path):
                with agent_folder():
                    put(path, FORM_ALL)
                    status, out, err = run_main(["precheck", "12", f"--coverage={path}"])
                self.assertEqual((status, out.strip()), (1, "the file must be a .md file inside audits/request-12/"))

    def test_a_file_that_is_not_there_says_so_and_not_that_the_path_is_wrong(self):
        # sauce #37: a refused Write left no coverage.md, and "must be a .md file inside" sent the agent trying `cd ... &&` instead of writing it again
        with agent_folder():
            put(f"{FOLDER}/actions.md", ACTIONS_LOG)
            status, out, err = run_main(["precheck", "12", f"--coverage={COVERAGE}"])
            put("elsewhere/x.md", FORM_ALL)
            status2, out2, err2 = run_main(["precheck", "12", "--coverage=elsewhere/missing.md"])
        self.assertEqual((status, out.strip()), (1, f"there is no file at {COVERAGE}: write it (if the write was refused, write it again), then run precheck again"))
        self.assertEqual((status2, out2.strip()), (1, "the file must be a .md file inside audits/request-12/"), "a path outside the folder keeps its own message")

    def test_it_needs_no_token_and_makes_no_call(self):
        with agent_folder():
            put(COVERAGE, FORM_ALL)
            status, out, err = run_main(["precheck", "12", f"--coverage={COVERAGE}"], token=None, send=AssertionError("a call was made"))
        self.assertEqual(status, 0, out)


class KnownAndKeysInFindings(unittest.TestCase):
    """`known` lists what earlier requests already made and keyed; a finding can carry a `key`, and the helper says when TestBench saw a thing again."""
    KNOWN = {"test_cases": [{"id": 3, "number": 12, "key": "case:cart:empty-checkout", "title": "Checkout with an empty cart", "seen": 2}],
             "bug_reports": [{"id": 9, "key": "cart:float-total", "title": "Item total shows a float\x1b[31m error", "seen": 0}], "observations": []}

    def test_known_prints_one_cleaned_line_per_post_and_a_fixed_line_when_there_is_nothing(self):
        with agent_folder():
            status, out, _ = run_main(["known", "12"], send=answer(200, self.KNOWN))
        self.assertEqual(status, 0)
        lines = [json.loads(x) for x in out.splitlines() if x.startswith("{")]
        self.assertEqual([x["kind"] for x in lines], ["test_case", "bug_report"])
        self.assertEqual(lines[0]["number"], 12)
        self.assertEqual(lines[0]["seen_again"], 2)
        self.assertTrue(printable_only(out), out)
        with agent_folder():
            status, out, _ = run_main(["known", "12"], send=answer(200, {"test_cases": [], "bug_reports": [], "observations": []}))
        self.assertIn("nothing earlier is known", out)

    def test_known_prints_the_requirements_and_rejected_proposals_cleaned_and_they_count_as_something_known(self):
        body = {"test_cases": [], "bug_reports": [], "observations": [],
                "requirements": [{"ref": "REQ-3", "title": "A visitor can log in\x1b[31m now", "kind": "functional", "cases": 0}],
                "rejected_requirements": [{"title": "Rejected\x07 idea"}]}
        with agent_folder():
            status, out, _ = run_main(["known", "12"], send=answer(200, body))
        self.assertEqual(status, 0)
        lines = [json.loads(x) for x in out.splitlines() if x.startswith("{")]
        self.assertEqual([(x["kind"], x.get("ref"), x.get("test_cases")) for x in lines], [("requirement", "REQ-3", 0), ("rejected_requirement", None, None)])
        self.assertTrue(printable_only(out), out)
        self.assertNotIn("nothing earlier is known", out)

    def test_known_needs_a_request_number_and_is_a_get(self):
        with agent_folder():
            self.assertEqual(run_main(["known"], send=answer(200, self.KNOWN))[0], 1)
            calls = []
            run_main(["known", "12"], send=lambda m, u, h, b, t: (calls.append((m, u, b)) or (200, json.dumps(self.KNOWN).encode())))
        self.assertEqual(calls[0][0], "GET")
        self.assertTrue(calls[0][1].endswith("/api/agent/projects/7/requests/12/known"), calls[0][1])
        self.assertIsNone(calls[0][2])

    def test_a_key_is_checked_before_anything_is_sent(self):
        bad = [({"kind": "plan_item", "title": "x", "key": "cart:total"}, "key is for a test_case"), ({"kind": "bug_report", "title": "x", "key": "Cart Total"}, "lower case words"),
               ({"kind": "bug_report", "title": "x", "key": "cart"}, "lower case words"), ({"kind": "observation", "title": "x", "key": 5}, "lower case words")]
        for f, why in bad:
            with self.subTest(f=f):
                with agent_folder():
                    put(f"{FOLDER}/findings-1.json", {"findings": [f]})
                    calls = []
                    status, out, _ = run_main(["findings", "12", f"--findings={FOLDER}/findings-1.json"], send=lambda *a, **k: calls.append(a))
                self.assertEqual(status, 1)
                self.assertIn(why, out)
                self.assertEqual(calls, [], "nothing was sent")

    def test_a_good_key_is_sent_and_a_sighting_or_a_possible_duplicate_is_shown(self):
        f = {"kind": "test_case", "title": "x", "key": "case:cart:empty-checkout"}
        with agent_folder():
            put(f"{FOLDER}/findings-1.json", {"findings": [f, {**f, "key": "case:cart:other"}]})
            sent = []
            replies = iter([(201, json.dumps({"kind": "test_case", "id": 3, "number": 12, "seenAgain": True, "findingsOnRequest": 1}).encode()),
                            (201, json.dumps({"kind": "test_case", "id": 4, "number": 13, "possibleDuplicateOf": 3, "sourceId": "$agent-12-2", "findingsOnRequest": 2}).encode())])
            status, out, _ = run_main(["findings", "12", f"--findings={FOLDER}/findings-1.json"], send=lambda m, u, h, b, t: (sent.append(json.loads(b)) or next(replies)))
        self.assertEqual(status, 0, out)
        self.assertEqual(sent[0]["key"], "case:cart:empty-checkout")
        lines = [json.loads(x) for x in out.splitlines() if x.startswith("{")]
        self.assertTrue(lines[0]["seenAgain"])
        self.assertEqual(lines[0]["number"], 12)
        self.assertEqual(lines[1]["possibleDuplicateOf"], 3)
        self.assertNotIn("seenAgain", lines[1])


class TheHelperIsTerminalSafeOnItsOwnLines(unittest.TestCase):
    def test_a_failed_call_whose_reason_comes_from_a_library_or_a_certificate_prints_ascii_only(self):
        rng = random.Random(10)
        for i in range(60):
            reason = nasty(rng, 40)
            with agent_folder():
                status, out, err = run_main(["list"], send=urllib.error.URLError(reason))
            self.assertEqual(status, 1)
            self.assertTrue(printable_only(out + err), f"round {i}: {out!r}")
            self.assertIn("the call failed (network or timeout", out)

    def test_a_refused_finding_with_text_from_the_server_prints_ascii_only(self):
        rng = random.Random(11)
        for i in range(60):
            with agent_folder():
                put(f"{FOLDER}/findings-1.json", FINDINGS)
                status, out, err = run_main(["findings", "12", f"--findings={FOLDER}/findings-1.json"], send=answer(409, {"error": nasty(rng, 40)}))
            self.assertEqual(status, 1)
            self.assertTrue(printable_only(out + err), f"round {i}: {out!r}")


class PrecheckGuardsOfTheWriteMode(unittest.TestCase):
    """S5b: what sauce #35 (2026-12-01) got past precheck is now a GAP: a wrong-kind row that never tried only spaces, `<` accepted as an observation, three carts, a soft not-tried reason."""

    def check(self, coverage, log=ACTIONS_LOG):
        return PrecheckSeesWhatIsMissingBeforeLogout.check(self, coverage, log=log)

    def swap(self, old, new):
        assert FORM_ALL.count(old.replace(" | ", f" {DOT} ")) == 1, old
        return FORM_ALL.replace(old.replace(" | ", f" {DOT} "), new.replace(" | ", f" {DOT} "))

    def gaps(self, coverage, log=ACTIONS_LOG):
        status, lines = self.check(coverage, log=log)
        return status, [l for l in lines if l.startswith("GAP")]

    def test_a_wrong_kind_row_names_spaces_emoji_angle_brackets_and_a_line_break(self):
        status, gaps = self.gaps(self.swap("spaces, emoji, <> and a line break refused", "emoji and <> refused"))
        self.assertEqual(status, 1)
        self.assertEqual(gaps, ["GAP /form.html | Name | wrong-kind: does not say what happened with: spaces, line break (every wrong-kind row names spaces, emoji, <>, line break)"])

    def test_only_spaces_an_emoji_angle_brackets_or_a_line_break_accepted_is_a_bug_and_never_an_observation(self):
        for text in ("spaces, <> and a line break refused, an emoji accepted (observation)", "spaces, emoji and a line break refused; HTML-like text accepted"):
            with self.subTest(text=text):
                status, gaps = self.gaps(self.swap("tried | actions 2, 3 | spaces, emoji, <> and a line break refused", "issue | actions 2, 3 | " + text))
                self.assertEqual(status, 1)
                self.assertTrue(any("is a bug, never an observation" in g for g in gaps), gaps)
        status, gaps = self.gaps(self.swap("tried | actions 2, 3 | spaces, emoji, <> and a line break refused", "issue | actions 2, 3 | spaces, <> and a line break refused, an emoji accepted (bug)"))
        self.assertEqual((status, gaps), (0, []))
        status, gaps = self.gaps(self.swap("spaces, emoji, <> and a line break refused", "spaces, emoji, <> and a line break not accepted"))
        self.assertEqual((status, gaps), (0, []), "not accepted is refused")

    def test_a_free_text_field_may_take_any_text(self):
        # demo #38: the Contact page's Message box took <>, an emoji and a line break, which is right for a message, and the guard asked for a bug
        row = "Message | wrong-kind | tried | actions 2, 3 | spaces, emoji, <> and a line break accepted"
        status, gaps = self.gaps(self.swap("Name | wrong-kind | tried | actions 2, 3 | spaces, emoji, <> and a line break refused", row))
        self.assertTrue(any("is a bug, never an observation" in g for g in gaps), gaps)
        status, gaps = self.gaps(self.swap("Name | wrong-kind | tried | actions 2, 3 | spaces, emoji, <> and a line break refused", row + " (free text)"))
        self.assertEqual((status, gaps), (0, []))

    def test_amounts_count_their_carts_and_five_are_asked_for(self):
        log = ACTIONS_LOG + "9. /checkout.html: read the total\n"
        for text, gap in (("every cart added up", "does not say how many carts"), ("carts: 3, all exact", "3 carts, and step 3 asks for five"), ("carts: 5, all exact", None), ("carts: 3 of 3, the shop has three items", None)):
            with self.subTest(text=text):
                status, gaps = self.gaps(FORM_ALL + rows("## /checkout.html", f"Overview | amounts | tried | actions 9 | {text}"), log=log)
                self.assertEqual(bool(gaps), bool(gap), gaps)
                if gap:
                    self.assertIn(gap, gaps[0])

    def test_a_not_tried_row_needs_one_of_the_hard_reasons_and_a_limit_only_once_it_is_reached(self):
        for why, ok in (("not tried", False), ("no format rule is visible for a name", False), ("before the session limit of this run", False), ("action limit: 73 of 250", False),
                        ("does not apply: a name has no format", True), ("a password field: only the one made-up wrong password is typed", True), ("action limit: 250 of 250", True)):
            with self.subTest(why=why):
                status, gaps = self.gaps(self.swap("Email | format | tried | actions 6 | no @ refused", "Email | format | not tried | " + why))
                self.assertEqual(status == 0, ok, gaps)

    def test_the_guards_are_for_the_write_mode_only(self):
        with agent_folder():
            put(COVERAGE, rows("## /form.html", *(f"Name | {c} | not tried | not tried" for c in request_call.READ_FIELD_CLASSES)))
            status, out, err = run_main(["precheck", "12", f"--coverage={COVERAGE}", "--read"])
        self.assertNotIn("hard reasons", out)

    def test_sauce_35_would_have_been_told_about_the_spaces_the_carts_and_the_bracket(self):
        status, gaps = self.gaps((Path(__file__).parent / "fixtures" / "sauce-35-coverage.md").read_text())
        self.assertEqual(status, 1)
        joined = "\n".join(gaps)
        self.assertIn("First Name | wrong-kind: does not say what happened with: spaces, emoji, line break", joined)
        self.assertIn("First Name | wrong-kind: only spaces, an emoji, < or > or a line break accepted is a bug", joined)
        self.assertIn("Overview | amounts: does not say how many carts", joined)
        self.assertIn("Last Name | boundary: not tried, and \"not tried\" is not one of the hard reasons", joined)
        self.assertFalse(any("Menu About" in g or "Password" in g for g in gaps), "another origin and a password field stay hard reasons")


class TheContractInTheDocs(unittest.TestCase):
    """Each row of the table in docs/agent-requests.md is run here. The test fails when a row is not run, when the docs say another exit code than the code gives, or when the first line is not the one written."""

    def rows(self):
        part = DOCS.split("## What the helper prints, and its exit codes", 1)[1].split("\n## ", 1)[0]
        rows = {}
        for line in part.splitlines():
            m = re.match(r"\| `([a-z0-9-]+)` \|(.*)\|\s*(\d)\s*\|\s*$", line)
            if m:
                rows[m.group(1)] = int(m.group(3))
        return rows

    def scenarios(self):
        """id -> (exit status, stdout lines, stderr) for the row, by running the helper."""
        out = {}

        def go(name, args, folder=None, **kw):
            with agent_folder(**(folder or {})) as d:
                for path, content in (kw.pop("files", {}) or {}).items():
                    put(path, content)
                status, so, se = run_main(args, **kw)
            out[name] = (status, so.splitlines(), se)

        go("bad-arguments", ["bogus"])
        go("config-unreadable", ["list"], folder={"profile": False}, files={".testpilot/testbench.json": "{not json"})
        go("no-token-variable", ["list"], folder={"var": None})
        go("no-token", ["list"], token=None)
        go("file-refused", ["findings", "12", "--findings=elsewhere.json"], files={"elsewhere.json": FINDINGS})
        go("call-failed", ["list"], send=urllib.error.URLError("refused"))
        go("answered-200", ["list"], send=answer(200, []))
        go("answered-other", ["list"], send=answer(404, {"error": "not found"}))
        go("not-json", ["list"], send=answer(200, b"<html>no</html>"))
        go("findings-made", ["findings", "12", f"--findings={FOLDER}/findings-1.json"], files={f"{FOLDER}/findings-1.json": FINDINGS}, send=answer(201, {"id": 5, "sourceId": "$agent-12-1"}))
        go("precheck-ok", ["precheck", "12", f"--coverage={COVERAGE}"], files={COVERAGE: FORM_ALL, f"{FOLDER}/actions.md": ACTIONS_LOG})
        go("precheck-gaps", ["precheck", "12", f"--coverage={COVERAGE}"], files={COVERAGE: rows("## /form.html", "Name | empty | tried | actions 1 | x"), f"{FOLDER}/actions.md": ACTIONS_LOG})
        go("precheck-refused", ["precheck", "12", "--coverage=elsewhere.md"], files={"elsewhere.md": FORM_ALL})
        go("findings-stopped", ["findings", "12", f"--findings={FOLDER}/findings-1.json"], files={f"{FOLDER}/findings-1.json": FINDINGS}, send=answer(409, {"error": "full"}))
        return out

    SHAPE = {
        "bad-arguments": r"^The action must be list, claim",
        "config-unreadable": r"^The TestPilot configuration could not be read",
        "no-token-variable": r"^requestTokenEnvVar is not set",
        "no-token": r"^no usable request token$",
        "file-refused": r"^the file must be a \.json file inside audits/request-12/$",
        "call-failed": r"^the call failed \(network or timeout.*\): not retried here$",
        "answered-200": r"^list HTTP 200$",
        "answered-other": r"^list HTTP 404$",
        "not-json": r"^list HTTP 200$",
        "findings-made": r"^\{\"n\": 1, \"kind\": \"observation\"",
        "precheck-ok": r"^precheck: \d+ pages, \d+ rows \(tried \d+, issue \d+, not tried \d+\), 0 gaps$",
        "precheck-gaps": r"^precheck: \d+ pages, \d+ rows \(tried \d+, issue \d+, not tried \d+\), [1-9]\d* gaps$",
        "precheck-refused": r"^the file must be a \.md file inside audits/request-12/$",
        "findings-stopped": r"^\{\"stopped_at\": 1, ",
    }

    def test_every_row_of_the_table_is_run_and_nothing_is_run_that_the_table_does_not_name(self):
        self.assertEqual(sorted(self.rows()), sorted(self.SHAPE), "the ids of the table in the docs and the rows run here")

    def test_the_exit_code_of_each_row_is_the_one_in_the_docs_and_its_first_line_has_the_documented_shape(self):
        docs, ran = self.rows(), self.scenarios()
        for name, (status, lines, err) in ran.items():
            with self.subTest(row=name):
                self.assertEqual(status, docs[name], f"{name}: the docs say exit {docs[name]}")
                self.assertTrue(lines, f"{name} printed nothing")
                self.assertRegex(lines[0], self.SHAPE[name])

    def test_the_second_line_of_an_answer_is_the_one_the_docs_name(self):
        ran = self.scenarios()
        self.assertTrue(ran["answered-other"][1][1].startswith("ERROR: "))
        self.assertEqual(ran["not-json"][1][1], "the answer was not JSON")
        self.assertIn('"made"', ran["findings-made"][1][-1])
        self.assertEqual(len(ran["findings-made"][1]), 2, "one line per finding, then the summary")
        self.assertIn('"stopped_at"', ran["findings-stopped"][1][-1])

    def test_nothing_it_prints_in_any_row_holds_the_token_or_anything_but_ascii(self):
        for name, (status, lines, err) in self.scenarios().items():
            with self.subTest(row=name):
                text = "\n".join(lines) + err
                self.assertNotIn(TOKEN, text)
                self.assertTrue(printable_only(text), repr(text))

    def test_the_docs_make_the_promises_the_tests_hold_it_to(self):
        part = DOCS.split("## What the helper prints, and its exit codes", 1)[1].split("\n## ", 1)[0]
        for must in ("**Everything it prints is printable ASCII** (and line breaks).", "**It never prints the token**", "Existing lines do not change; a new line or key may be added."):
            with self.subTest(must=must):
                self.assertIn(must, part)


if __name__ == "__main__":
    unittest.main()


PNG = b"\x89PNG\r\n\x1a\n" + b"\x01" * 32


def put_bytes(path, data):
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    Path(path).write_bytes(data)


class ScreenshotsOfABug(unittest.TestCase):
    """Plan step 3b: a bug_report may name a `before` and a `bug` picture in the folder of the claim. The helper reads them all before anything is sent, sends the bug, and then each
    picture to the bug TestBench made. A bug that was seen again gets none. A refused picture leaves the bug made, and the line says so."""

    BUG = {"kind": "bug_report", "title": "Cart: total wrong", "actual": "0", "url": "http://localhost/cart", "screenshots": {"before": f"{FOLDER}/b1-before.png", "bug": f"{FOLDER}/b1-bug.png"}}

    def run_with(self, finding, answers, pictures=(("b1-before.png", PNG), ("b1-bug.png", PNG))):
        calls = []

        def send(method, url, headers, body, timeout):
            calls.append((url, headers.get("Content-Type", ""), body))
            return answers(url)
        with agent_folder():
            for name, data in pictures:
                put_bytes(f"{FOLDER}/{name}", data)
            put(f"{FOLDER}/findings-1.json", {"findings": [finding]})
            status, out, _ = run_main(["findings", "12", f"--findings={FOLDER}/findings-1.json"], send=send)
        return status, out.splitlines(), calls

    def test_the_bug_is_sent_without_the_screenshots_field_and_each_picture_goes_to_the_bug_it_became(self):
        made = lambda url: (201, json.dumps({"id": 44, "sourceId": "$agent-12-1"} if url.endswith("/findings") else {"id": 1}).encode())
        status, lines, calls = self.run_with(self.BUG, made)
        self.assertEqual(status, 0, lines)
        self.assertNotIn(b"screenshots", calls[0][2], "the field is the helper's own")
        self.assertEqual([c[0].split("/requests/")[1] for c in calls], ["12/findings", "12/bugs/44/screenshots", "12/bugs/44/screenshots"])
        self.assertTrue(calls[1][1].startswith("multipart/form-data; boundary="))
        self.assertIn(b'name="label"\r\n\r\nbefore', calls[1][2])
        self.assertIn(PNG, calls[1][2])
        self.assertEqual(json.loads(lines[0])["screenshots"], {"before": "added", "bug": "added"})

    def test_a_bug_seen_again_gets_no_picture(self):
        seen = lambda url: (201, json.dumps({"id": 9, "seenAgain": True}).encode())
        status, lines, calls = self.run_with(self.BUG, seen)
        self.assertEqual(status, 0, lines)
        self.assertEqual(len(calls), 1)
        self.assertTrue(json.loads(lines[0])["screenshots"]["before"].startswith("not sent"))

    def test_a_refused_picture_leaves_the_bug_and_says_so(self):
        def answers(url):
            if url.endswith("/findings"):
                return 201, json.dumps({"id": 44}).encode()
            return 400, json.dumps({"error": "The screenshot must be a png"}).encode()
        status, lines, _ = self.run_with(self.BUG, answers)
        self.assertEqual(status, 0, lines)
        self.assertTrue(json.loads(lines[0])["screenshots"]["bug"].startswith("not added (HTTP 400"))

    def test_a_wrong_picture_stops_the_call_before_anything_is_sent(self):
        never = lambda url: self.fail("nothing may be sent")
        for name, case in (("a real picture outside the folder of the request", dict(self.BUG, screenshots={"before": "audits/elsewhere.png"})),
                           ("not a picture", None),
                           ("a label that is not before or bug", dict(self.BUG, screenshots={"after": f"{FOLDER}/b1-before.png"})),
                           ("on an observation", {"kind": "observation", "title": "x", "severity": "info", "screenshots": {"before": f"{FOLDER}/b1-before.png"}})):
            with self.subTest(case=name):
                pictures = (("b1-before.png", b"<html>"), ("b1-bug.png", PNG)) if case is None else (("b1-before.png", PNG), ("b1-bug.png", PNG), ("../../elsewhere.png", PNG))
                status, lines, calls = self.run_with(case or self.BUG, never, pictures)
                self.assertNotEqual(status, 0)
                self.assertEqual(calls, [])



READ_ROWS = rows(
    "## /contact.html",
    "Name | empty | tried | values 2 | no message",
    "Name | wrong-kind/too-long/boundary/format | tried | values 2 | accepted everything",
    "Name | emoji | issue | values 2 | emoji accepted in a name",
    "Phone | empty | issue | values 1 | lock 2: the field sent data on its first value",
    "Phone | wrong-kind/too-long/boundary/format/emoji | not tried | lock 2: the field sent data",
    "## /login.html",
    "Upload | all | not tried | a file field",
)


class PrecheckOfTheReadOnlyDiscover(unittest.TestCase):
    """Körning 5: `--read` checks the rows of the read-only discover: its own six classes (emoji, no Enter), "values N" as the proof, and every class for every field."""

    def check(self, coverage, values="2"):
        with agent_folder():
            put(COVERAGE, coverage)
            status, out, err = run_main(["precheck", "12", f"--coverage={COVERAGE}", "--read", f"--values={values}"])
        return status, out.splitlines()

    def test_every_class_for_every_field_with_enough_values_is_ok_and_a_field_never_typed_in_is_left_with_its_reason(self):
        status, lines = self.check(READ_ROWS)
        self.assertEqual(status, 0, lines)
        self.assertFalse([l for l in lines if l.startswith("GAP")], lines)
        self.assertEqual(sorted(l.split(" | ")[1] for l in lines if l.startswith("LEFT")), ["Phone", "Upload"])
        self.assertTrue(lines[-1].endswith("before you hand in the findings."), lines[-1])

    def test_a_field_without_a_class_is_a_gap_that_names_the_field_and_the_class(self):
        status, lines = self.check(READ_ROWS + rows("## /register.html", "Email | empty | tried | values 2 | nothing"))
        self.assertEqual(status, 1)
        self.assertIn("GAP /register.html | Email: no row for: wrong-kind, too-long, boundary, format, emoji", lines)
        self.assertTrue(lines[-1].endswith("and only then hand in the findings."), lines[-1])

    def test_fewer_values_than_the_depth_asks_is_a_gap_and_a_row_without_values_counts_as_not_tried(self):
        status, lines = self.check(READ_ROWS.replace(f"emoji {DOT} issue {DOT} values 2", f"emoji {DOT} issue {DOT} values 1"))
        self.assertEqual(status, 1)
        self.assertTrue(any("emoji: 1 value(s), and this depth asks for 2" in l for l in lines), lines)
        status, lines = self.check(READ_ROWS.replace(f"emoji {DOT} issue {DOT} values 2 {DOT}", f"emoji {DOT} issue {DOT} looked {DOT}"))
        self.assertTrue(any("but not how many values were tried" in l for l in lines), lines)

    def test_enter_is_not_a_class_of_the_read_only_discover_and_a_soft_reason_is_a_gap(self):
        status, lines = self.check(READ_ROWS)
        self.assertFalse(any("enter" in l for l in lines if l.startswith("GAP")))
        status, lines = self.check(READ_ROWS + rows("## /index.html", "Search | all | not tried | no time"))
        self.assertEqual(status, 1)
        self.assertTrue(any(l.startswith("GAP /index.html | Search") and "is not a hard reason" in l for l in lines), lines)

    def test_values_must_be_a_small_number(self):
        status, lines = self.check(READ_ROWS, values="x")
        self.assertNotEqual(status, 0)


    def test_wrong_kind_and_too_long_may_be_written_with_a_space(self):
        # körning 6: the agent wrote "wrong kind" and "too long" and had to rename 14 rows to get past precheck
        status, lines = self.check(READ_ROWS.replace("wrong-kind/too-long", "wrong kind/too long"))
        self.assertEqual(status, 0, lines)

    def test_a_class_with_one_value_is_a_gap_unless_lock_2_stopped_the_field(self):
        status, lines = self.check(READ_ROWS.replace(f"values 1 {DOT} lock 2: the field sent data on its first value", f"values 1 {DOT} it showed no message"))
        self.assertEqual(status, 1)
        self.assertTrue(any("Phone | empty: 1 value(s), and this depth asks for 2" in l for l in lines), lines)

    def test_fewer_values_are_left_not_a_gap_when_the_limit_was_reached_and_a_gap_before_it(self):
        # körning 6b (#27): the budget ran out between the first and second value of the search fields, and precheck made the agent stop and ask
        half = lambda why: READ_ROWS.replace(f"emoji {DOT} issue {DOT} values 2 {DOT} emoji accepted in a name", f"emoji {DOT} issue {DOT} values 1 {DOT} {why}")
        status, lines = self.check(half("emoji accepted in a name; browser call limit: 400 of 400"))
        self.assertEqual(status, 0, lines)
        self.assertTrue(any(l.startswith("LEFT /contact.html | Name | emoji | 1 of 2 values") for l in lines), lines)
        status, lines = self.check(half("emoji accepted in a name; browser call limit: 212 of 400"))
        self.assertEqual(status, 1)
        self.assertTrue(any("Name | emoji: 1 value(s), and this depth asks for 2" in l for l in lines), lines)
        status, lines = self.check(half("emoji accepted in a name"))
        self.assertEqual(status, 1)

    def test_the_limit_is_a_reason_only_with_a_count_that_reached_it(self):
        # körning 8: "browser call limit of 300 reached" after 222 calls
        extra = rows("## /contact.html", "Message | all | not tried | browser call limit of 300 reached")
        status, lines = self.check(READ_ROWS + extra)
        self.assertEqual(status, 1)
        self.assertTrue(any("gives the browser call limit as the reason but not the count" in l for l in lines), lines)
        status, lines = self.check(READ_ROWS + rows("## /contact.html", "Message | all | not tried | browser call limit: 222 of 300"))
        self.assertTrue(any("222 of 300 browser calls is not the limit: go on" in l for l in lines), lines)
        status, lines = self.check(READ_ROWS + rows("## /contact.html", "Message | all | not tried | browser call limit: 400 of 400"))
        self.assertEqual(status, 0, lines)

    def test_an_estimated_count_is_never_the_limit(self):
        # Facit 1e (#30): "400 of 400" by estimate, 337 browser calls in the log
        about = "Browser calls: about 400 of 400\n\n"
        status, lines = self.check(about + READ_ROWS + rows("## /contact.html", "Message | all | not tried | browser call limit: 400 of 400"))
        self.assertEqual(status, 1)
        self.assertTrue(any("Message | all: the count of browser calls is an estimate" in l for l in lines), lines)
        half = READ_ROWS.replace(f"emoji {DOT} issue {DOT} values 2 {DOT} emoji accepted in a name", f"emoji {DOT} issue {DOT} values 1 {DOT} accepted; browser call limit: 400 of 400")
        status, lines = self.check(about + half)
        self.assertTrue(any("Name | emoji: 1 value(s), and this depth asks for 2" in l for l in lines), lines)
        self.assertEqual(self.check("Browser calls: 400 of 400\n\n" + half)[0], 0, "an exact count still makes it left")


def scope_rows(read=True, chosen=("visual",), override=None, drop=(), extra=()):
    """A `## Scope` section that fits checks/scope.md for this mode and these checks, with rows changed, left out or added."""
    out = ["## Scope"]
    for cid, (check, r, w) in request_call.scope_table().items():
        if cid in drop:
            continue
        cell = r if read else w
        status = "not possible" if cell == "never" else "not in this mode" if cell == "no" else "not chosen" if check not in ("core", "limits") and check not in chosen else "done"
        status, why = (override or {}).get(cid, (status, "looked at 5 pages" if status == "done" else "as the table says"))
        out.append(f"{cid} | {status} | {why}")
    return rows(*out, *extra)


class PrecheckOfTheScope(unittest.TestCase):
    """Step 5, S3: every check id of checks/scope.md gets a row, with a status that fits the mode and the request's checks, so the report always says what was not looked at."""

    def check(self, coverage, checks="visual", read=True):
        with agent_folder():
            put(COVERAGE, coverage)
            args = ["precheck", "12", f"--coverage={COVERAGE}", f"--checks={checks}"] + (["--read", "--values=2"] if read else [])
            status, out, err = run_main(args)
        return status, out.splitlines()

    def gaps(self, lines):
        return [l for l in lines if l.startswith("GAP")]

    def test_a_row_for_every_id_that_fits_the_table_is_ok_and_the_scope_is_not_a_page(self):
        status, lines = self.check(scope_rows())
        self.assertEqual((status, self.gaps(lines)), (0, []), lines)
        self.assertTrue(lines[0].startswith("precheck: 0 pages"), lines[0])
        self.assertTrue(any(l.startswith("  Scope: done") and f"({len(request_call.scope_table())} of" in l for l in lines), lines)

    def test_an_id_without_a_row_or_no_scope_section_is_a_gap(self):
        self.assertIn("GAP Scope | security.headers: no row (every id of checks/scope.md gets one)", self.check(scope_rows(drop=("security.headers",)))[1])
        status, lines = self.check(rows("## /contact.html", "Name | all | not tried | a file field"))
        self.assertEqual(status, 1)
        self.assertIn("GAP Scope: no `## Scope` section with a row per check id (checks/scope.md)", lines)

    def test_a_status_that_does_not_fit_the_mode_or_the_request_is_a_gap(self):
        for cid, status, want in (("forms.sent", "done", "not in this mode"), ("limits.email", "done", "not possible"), ("api.calls", "done", "not chosen"), ("a11y.scan", "not chosen", "not possible")):
            with self.subTest(cid=cid):
                lines = self.check(scope_rows(override={cid: (status, "looked")}))[1]
                self.assertIn(f"GAP Scope | {cid}: says {status}, but it is {want} here", lines)
        lines = self.check(scope_rows(override={"visual.layout": ("not chosen", "the request did not")}))[1]
        self.assertTrue(any(l.startswith("GAP Scope | visual.layout: says not chosen, but this mode can do it and the request chose visual") for l in lines), lines)

    def test_page_content_has_its_own_id_apart_from_page_coverage(self):
        # Facit 1b-1f: four content faults had only core.pages, which is coverage, so it said done
        self.assertIn("core.content", request_call.scope_table())
        self.assertIn("GAP Scope | core.content: no row (every id of checks/scope.md gets one)", self.check(scope_rows(drop=("core.content",)))[1])

    def test_a_scope_row_cannot_rest_on_an_estimated_count(self):
        row = {"visual.layout": ("not run", "browser call limit: 400 of 400")}
        self.assertEqual(self.check("Browser calls: 400 of 400\n\n" + scope_rows(override=row))[0], 0)
        lines = self.check("Browser calls: about 400 of 400\n\n" + scope_rows(override=row))[1]
        self.assertTrue(any(l.startswith("GAP Scope | visual.layout: the count of browser calls is an estimate") for l in lines), lines)

    def test_the_mode_decides_and_none_means_nothing_was_chosen(self):
        self.assertEqual(self.check(scope_rows(read=False), read=False)[0], 0, "write mode: forms.sent is done there")
        self.assertIn("GAP Scope | forms.sent: says not in this mode, but this mode can do it and the request chose core: done, issue, not run or blocked",
                      self.check(scope_rows(read=True), read=False)[1])
        self.assertEqual(self.check(scope_rows(chosen=()), checks="none")[0], 0)

    def test_not_run_needs_a_hard_reason_and_a_limit_needs_its_count(self):
        soft = self.check(scope_rows(override={"visual.layout": ("not run", "no time left")}))[1]
        self.assertTrue(any(l.startswith('GAP Scope | visual.layout: not run, and "no time left" is not a hard reason') for l in soft), soft)
        early = self.check(scope_rows(override={"visual.layout": ("not run", "browser call limit: 300 of 400")}))[1]
        self.assertTrue(any("a limit is a reason only with its count" in l for l in early), early)
        status, lines = self.check(scope_rows(override={"visual.layout": ("not run", "browser call limit: 400 of 400")}))
        self.assertEqual((status, self.gaps(lines)), (0, []), lines)
        self.assertIn("LEFT Scope | visual.layout | not run | browser call limit: 400 of 400", lines)

    def test_a_row_without_its_text_or_an_unknown_id_is_a_gap(self):
        lines = self.check(scope_rows(override={"core.pages": ("done", "")}))[1]
        self.assertIn("GAP Scope | core.pages: says done but not what was looked at, or why not", lines)
        lines = self.check(scope_rows(extra=("visual.colours | done | looked",)))[1]
        self.assertIn("GAP Scope | visual.colours: not an id of checks/scope.md", lines)

    def test_checks_must_be_names_of_the_table_and_without_it_the_scope_is_not_checked(self):
        with agent_folder():
            put(COVERAGE, scope_rows())
            status, out, _ = run_main(["precheck", "12", f"--coverage={COVERAGE}", "--checks=visual,everything"])
            self.assertEqual(status, 1)
            self.assertTrue(out.startswith("--checks is the request's checks joined by commas (accessibility, api, privacy, security, visual), or none"), out)
            status, out, _ = run_main(["precheck", "12", f"--coverage={COVERAGE}", "--read", "--values=2"])
        self.assertEqual(status, 0, out)
        self.assertNotIn("Scope", out)


class DiscoverNoteTests(unittest.TestCase):
    """Körning 6b-6d (#27-#29): every run added words of its own to the done-note. `complete` now refuses a discover note that is not the template, before anything is sent."""

    SKILL = ROOT / ".claude" / "skills" / "testpilot-request-discover" / "modes"

    def complete(self, note):
        calls = []
        def send(*a, **k):
            calls.append(a)
            return 200, json.dumps({"id": 12, "status": "done", "resultNote": note, "resultRunId": None, "finishedAt": "x"}).encode()
        with agent_folder(), mock.patch.object(sys, "stdin", io.StringIO(note)):
            status, out, _ = run_main(["complete", "12"], send=send)
        return status, out, calls

    def test_the_skills_own_example_notes_are_sent(self):
        for mode in ("read.md", "write.md"):
            note = re.search(r"NOTE_END'\n(Discover done:.*)\nNOTE_END", (self.SKILL / mode).read_text()).group(1)
            with self.subTest(mode=mode):
                status, out, calls = self.complete(note)
                self.assertEqual((status, len(calls)), (0, 1), out)

    def test_the_notes_of_runs_27_to_29_are_refused_and_nothing_is_sent(self):
        for note in ("Discover done, read-only, against the test address (no environment given): 8 plan items, 12 coverage gaps, 12 test cases, 55 observations, 3 bug reports, 0 screenshots added. 7 pages looked at. 66 seen again, 0 possible duplicates.",
                     "Discover done: 11 plan items, 10 coverage gaps, 11 test cases, 60 observations, 3 bug reports, 0 screenshots added. 8 pages looked at. 69 seen again, 0 possible duplicates. Environment: local test address, not production.",
                     "Discover done (read-only): 7 plan items, 8 coverage gaps, 11 test cases, 54 observations, 3 bug reports, 0 screenshots added. 8 pages looked at, 242 browser calls, no spec files. 64 seen again, 0 possible duplicates."):
            with self.subTest(note=note[:40]):
                status, out, calls = self.complete(note)
                self.assertEqual((status, calls), (1, []))
                self.assertTrue(out.startswith("refused, nothing sent"), out)

    def test_a_note_of_another_kind_is_not_checked(self):
        status, out, calls = self.complete("Load test done: verdict fail (stopped: error rate), 1770 requests, 100 % errors, p95 1 ms, 25 users for 11 s.")
        self.assertEqual((status, len(calls)), (0, 1), out)
