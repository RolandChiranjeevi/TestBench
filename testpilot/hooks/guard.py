#!/usr/bin/env python3
"""The TestPilot plugin's PreToolUse hook (P4, plan 10b): the boundary of a session while it works on a request.

Without a marker it does nothing, so other sessions with the plugin are not touched. `request_call.py claim` writes the marker `active.json` in the configuration folder
(`<cwd>/.testpilot/` or `~/.testpilot/`), and `complete` and `release` take it away. While it is there, and only for the session that ran `claim`:
- deny: git, gh, cat, grep, head, sed, find and ls, inline python, reading .env or .mcp.json, the browser tools the mode forbids, `filename` except for a bug's two pictures,
  and in read mode a second `browser_type` before the request list was read (lock 2, counted here instead of trusted to the text);
- allow (no prompt): the helpers' own commands, the browser tools the mode allows, and writing in the claim folder;
- anything else: no decision, so the usual permission rules ask as before. A deny in the user's settings still wins over an allow here.
A marker that cannot be read is fail-closed (deny); one older than MARK_MAX_AGE counts as left behind.
Run: python3 -I testpilot/hooks/guard.py < hook-input.json   (tests: testpilot/tests/test_guard.py)
"""
import json
import os
import re
import sys
import time

MARK_MAX_AGE = 6 * 3600  # the same number as request_call.py
ROOT = os.environ.get("CLAUDE_PLUGIN_ROOT") or os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DENIED_COMMANDS = {"git", "gh", "cat", "grep", "head", "tail", "sed", "find", "ls"}
TOOL_ACTIONS = {
    "request_call": {"list", "claim", "release", "result", "case-results", "findings", "load-result", "known", "precheck", "complete"},
    "spec_git": {"check", "write", "push"},
    "loadtest": {"plan", "run"},
    "cookies": None,  # takes flags only
    "apiprobe": None,  # flags only, and only in write mode (it sends)
    "login": None,  # the request number only: it fetches the test account itself and never prints it
    "code_read": {"check", "list", "read", "search", "scan"},  # a code-discover reads the repository only through this (it reads the repository of the taken request, nothing else)
}
READ_TOOLS = {"navigate", "snapshot", "resize", "console_messages", "network_requests", "network_request", "find", "take_screenshot", "type", "handle_dialog", "wait_for"}
ACT_TOOLS = {"click", "fill_form", "select_option", "press_key", "hover", "navigate_back"}
NEVER_TOOLS = {"evaluate", "run_code_unsafe", "file_upload", "drag", "drop"}
BUG_PICTURE = re.compile(r"(^|/)audits/request-\d+/\d{8}-\d{6}/bug-\d+-(before|bug)\.png$")
SHELL_SIGNS = re.compile(r"[;&|`$<>(){}\\\n*?!~]")


def decide(decision, reason):
    return {"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": decision, "permissionDecisionReason": reason}}


def config_dirs(cwd):
    """The configuration folder the helper would use from this folder: `.testpilot/` here, else `~/.testpilot/`."""
    here = os.path.join(cwd or ".", ".testpilot")
    return [here] if os.path.exists(os.path.join(here, "testbench.json")) else [os.path.join(os.path.expanduser("~"), ".testpilot")]


def tool_call(command):
    """(tool, action) if the command is one of the helpers, with nothing but plain words after it, else None. The note of complete and release comes in a quoted heredoc."""
    m = re.fullmatch(r"(python3 -I (?:\S+/)?testpilot/tools/([a-z_]+)\.py(?: [^\n]*)?) <<'NOTE_END'\n(?:(?!NOTE_END\n)[^\n]*\n)*NOTE_END\n?", command)
    line = m.group(1) if m else command.strip()
    m2 = re.fullmatch(r"python3 -I (\S+/)?testpilot/tools/([a-z_]+)\.py((?: \S+)*)", line)
    if not m2 or SHELL_SIGNS.search(line):
        return None
    prefix, tool, args = m2.group(1) or "", m2.group(2), m2.group(3).split()
    if prefix and os.path.realpath(prefix.rstrip("/")) != os.path.realpath(ROOT):
        return None  # a helper of another checkout is not this plugin's
    if tool not in TOOL_ACTIONS:
        return None
    action = args[0] if args else ""
    if TOOL_ACTIONS[tool] is not None and action not in TOOL_ACTIONS[tool]:
        return None
    if m and not (tool == "request_call" and action in ("complete", "release")):
        return None
    return tool, action


def denied_command(command):
    """The first word of any part of a Bash command that this boundary refuses, or inline python."""
    if re.search(r"\bpython3?\s+(-I\s+)?(-c\b|-\s|-$)", command):
        return "inline python"
    for part in re.split(r"&&|\|\||[;|\n]", command):
        words = part.strip().split()
        if words and os.path.basename(words[0]) in DENIED_COMMANDS:
            return words[0]
    if re.search(r"(^|[\s/'\"])\.(env|mcp\.json)\b", command):
        return ".env or .mcp.json"
    return None


def guard(call, now=None):
    """The decision for one hook call (a dict, or None for no decision)."""
    now = time.time() if now is None else now
    cwd = call.get("cwd") or os.getcwd()
    if call.get("tool_name") == "Bash" and tool_call(str((call.get("tool_input") or {}).get("command", ""))) == ("request_call", "claim") and call.get("session_id"):
        for d in config_dirs(cwd):  # the claim's marker is for this session only: request_call.py reads this note when it writes active.json
            if os.path.isdir(d):
                with open(os.path.join(d, "claiming.json"), "w") as f:
                    json.dump({"session": call["session_id"], "at": now}, f)
    for d in config_dirs(cwd):
        path = os.path.join(d, "active.json")
        if not os.path.exists(path):
            return None
        try:
            mark = json.load(open(path))
            age = now - float(mark["markedAt"])
            mode, folder, session = mark["mode"], mark.get("folder"), mark.get("session")
        except (OSError, ValueError, KeyError, TypeError):
            return decide("deny", f"TestPilot: the marker {path} cannot be read, so this session is held. If no request is being worked on, delete that file.")
        if age > MARK_MAX_AGE:
            return None
        if session and call.get("session_id") != session:
            return None  # another session: the request is not its business
        state_path = os.path.join(d, "active-lock2.json")
        return guard_marked(call, mode, folder, state_path, mark.get("request"))
    return None


def inside(path, roots):
    p = os.path.realpath(path)
    return any(r and (p == os.path.realpath(r) or p.startswith(os.path.realpath(r) + os.sep)) for r in roots)


def own_tool_output(path, session):
    """True for a file where Claude Code keeps a long output of this session's own tool calls (live run #50: the list `known` printed was saved there, and the agent could not read it)."""
    real = os.path.realpath(path)
    return bool(session) and inside(real, [os.path.join(os.path.expanduser("~"), ".claude", "projects")]) and f"{os.sep}{session}{os.sep}tool-results{os.sep}" in real


def guard_marked(call, mode, folder, state_path, request):
    name, args = call.get("tool_name", ""), call.get("tool_input") or {}
    held = f"TestPilot request {request} is being worked on"
    if mode == "code-discover":
        # The repository is read through code_read.py only (masked, the deny list, one branch): never with Read, Grep or Glob, and no browser at all.
        if name.startswith("mcp__") and "browser_" in name:
            return decide("deny", f"{held}: a code-discover uses no browser.")
        if name in ("Read", "Grep", "Glob"):
            where = os.path.join(str(call.get("cwd") or os.getcwd()), str(args.get("file_path") or args.get("path") or ""))  # a relative path is the session's, an absolute one stays as it is
            if not inside(where, [ROOT, folder, os.path.join(os.path.expanduser("~"), ".testpilot")]) and not own_tool_output(where, call.get("session_id")):
                return decide("deny", f"{held}: a code-discover reads the repository only with testpilot/tools/code_read.py (list, read, search, scan). {name} is for the skill files and the claim folder.")
    if name == "Bash":
        command = str(args.get("command", ""))
        bad = denied_command(command)
        if bad:
            return decide("deny", f"{held}: {bad} is not used while a request is taken. Use the helper (testpilot/tools/) or the Read tool.")
        called = tool_call(command)
        if called and called[0] == "apiprobe" and mode != "write":
            return decide("deny", f"{held}: read-only, so apiprobe.py (which sends) is not used.")
        if called:
            return decide("allow", f"{held}: a helper command")
        if folder and re.fullmatch(r"mkdir -p " + re.escape(folder) + r"(/[A-Za-z0-9._-]+)*", command.strip()):
            return decide("allow", f"{held}: the claim folder")
        return None
    if name == "Read":
        if os.path.basename(str(args.get("file_path", ""))) in (".env", ".mcp.json"):
            return decide("deny", f"{held}: .env and .mcp.json are never read.")
        return None
    if name in ("Write", "Edit"):
        target = os.path.realpath(str(args.get("file_path", "")))
        if folder and target.startswith(os.path.realpath(folder) + os.sep):
            return decide("allow", f"{held}: the claim folder")
        return None
    m = re.fullmatch(r"mcp__(?:playwright|plugin_testpilot_browser)__browser_([a-z_]+)", name)
    if not m:
        return None
    tool = m.group(1)
    if args.get("filename") and not (tool == "take_screenshot" and ".." not in str(args["filename"]) and BUG_PICTURE.search(str(args["filename"]))):
        return decide("deny", f"{held}: no browser tool writes a file, except take_screenshot for a bug's two pictures (<claim folder>/bug-<n>-before.png and bug-<n>-bug.png). Call it again without filename.")
    if tool in NEVER_TOOLS:
        return decide("deny", f"{held}: browser_{tool} is never used by a discover.")
    if mode == "read" and tool in ACT_TOOLS:
        return decide("deny", f"{held}: read-only, so browser_{tool} is not used.")
    if mode == "read" and tool == "type" and args.get("submit"):
        return decide("deny", f"{held}: read-only, so a value is never submitted.")
    if mode == "read" and tool == "network_request" and args.get("part") not in ("response-headers", "response-body"):
        return decide("deny", f"{held}: in read mode browser_network_request is used only with part response-headers or response-body.")
    if mode == "read" and tool in ("type", "network_requests"):  # lock 2: after each value, the request list is read before the next value
        try:
            pending = json.load(open(state_path)).get("pending", False)
        except (OSError, ValueError, AttributeError):
            pending = False
        if tool == "type" and pending:
            return decide("deny", f"{held}: lock 2. Read the list of requests (browser_network_requests) after the last value before you type the next one.")
        with open(state_path, "w") as f:
            json.dump({"pending": tool == "type"}, f)
    if tool in READ_TOOLS or (mode != "read" and tool in ACT_TOOLS):
        return decide("allow", f"{held}: an allowed browser tool")
    return None


if __name__ == "__main__":
    try:
        out = guard(json.load(sys.stdin))
    except Exception as e:  # a hook that crashes must not open the boundary: with a marker it held, without one it did nothing
        out = decide("deny", f"TestPilot hook failed ({type(e).__name__}); the call was held.") if any(os.path.exists(os.path.join(d, "active.json")) for d in config_dirs(os.getcwd())) else None
    if out:
        print(json.dumps(out))
