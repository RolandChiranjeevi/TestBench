#!/usr/bin/env python3
"""The TestPilot plugin's own browser (P5, plan 10b): starts Playwright MCP with a profile of its own, ~/.testpilot/browser-profile, so it never touches the user's browser
and its cookie store is on disk for testpilot/tools/cookies.py.

Before each start it turns off Chrome's password manager and leak check in that profile: a site whose demo password is known to be leaked (saucedemo) got a
"change your password" window that Playwright cannot see, and clicks did nothing (live runs, 2026-11-23). Only those four settings are written; the rest of the profile is Chrome's.
Run by the plugin (.claude-plugin/plugin.json, mcpServers.browser). Self-check: python3 -I testpilot/tools/browser.py --test
"""
import json
import os
import sys
import tempfile

PLAYWRIGHT_MCP = "@playwright/mcp@0.0.86"  # pinned: a new version is a change to review, not something that arrives on its own
PROFILE = os.path.join(os.path.expanduser("~"), ".testpilot", "browser-profile")
QUIET = {("credentials_enable_service",): False, ("profile", "password_manager_enabled"): False,
         ("profile", "password_manager_leak_detection"): False, ("safebrowsing", "enabled"): False}


def quiet_profile(profile):
    """Writes the four settings into <profile>/Default/Preferences, keeping everything else in it. A file that cannot be read is left as it is."""
    path = os.path.join(profile, "Default", "Preferences")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    try:
        prefs = json.load(open(path, encoding="utf-8")) if os.path.exists(path) else {}
    except (OSError, ValueError):
        return False
    for keys, value in QUIET.items():
        node = prefs
        for k in keys[:-1]:
            if not isinstance(node.get(k), dict):
                node[k] = {}
            node = node[k]
        node[keys[-1]] = value
    tmp = path + ".testpilot"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(prefs, f)
    os.replace(tmp, path)
    return True


def command(profile):
    return ["npx", "-y", PLAYWRIGHT_MCP, "--browser", "chromium", "--user-data-dir", profile]


if __name__ == "__main__":
    if sys.argv[1:] == ["--test"]:
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "Default", "Preferences")
            os.makedirs(os.path.dirname(p))
            json.dump({"profile": {"name": "x", "password_manager_enabled": True}, "other": 1}, open(p, "w"))
            assert quiet_profile(d)
            prefs = json.load(open(p))
            assert prefs["profile"] == {"name": "x", "password_manager_enabled": False, "password_manager_leak_detection": False}, prefs
            assert prefs["other"] == 1 and prefs["credentials_enable_service"] is False and prefs["safebrowsing"] == {"enabled": False}
            assert quiet_profile(os.path.join(d, "new")) and json.load(open(os.path.join(d, "new", "Default", "Preferences")))["safebrowsing"]["enabled"] is False
            open(p, "w").write("{broken")
            assert not quiet_profile(d) and open(p).read() == "{broken"
        assert command("/p")[-2:] == ["--user-data-dir", "/p"] and "@latest" not in " ".join(command("/p"))
        print("ok")
        sys.exit(0)
    quiet_profile(PROFILE)
    os.execvp("npx", command(PROFILE))
