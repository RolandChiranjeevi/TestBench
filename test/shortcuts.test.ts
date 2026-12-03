import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NAV_GROUPS, NAV_SHORTCUTS, PAGE_SHORTCUTS } from "../web/src/shortcuts.ts";
import { claimKeys, isClaimed } from "../web/src/hotkeys.ts";

// The keys that switch pages and the sections of the sidebar (one list, shortcuts.ts; SidebarNav is built from it, see sidebar.test.ts) and the keys that pages use themselves (hotkeys.ts).

describe("the shortcuts that switch pages", () => {
  it("each key and each page appears once", () => {
    const keys = NAV_SHORTCUTS.map((s) => s.key);
    const pages = NAV_SHORTCUTS.map((s) => s.to);
    assert.equal(new Set(keys).size, keys.length);
    assert.equal(new Set(pages).size, pages.length);
  });

  it("the digits 0 to 8 are all used, in order, and come first; the two pages under More have letters", () => {
    assert.deepEqual(NAV_SHORTCUTS.slice(0, 9).map((s) => s.key), ["0", "1", "2", "3", "4", "5", "6", "7", "8"]);
    assert.deepEqual(NAV_SHORTCUTS.slice(9).map((s) => [s.key, s.to]), [["e", "reports"], ["s", "settings"]], "Import results moved into Settings, Import (2026-12-01): no page and no letter of its own");
  });

  it("the pages sit in sections that follow the work (Dec 2): Dashboard, Plan, Test, Findings, Agent, then More", () => {
    assert.deepEqual(NAV_GROUPS.map((g) => [g.id, g.label]), [["home", ""], ["plan", "Plan"], ["test", "Test"], ["findings", "Findings"], ["agent", "Agent"], ["more", "More"]]);
    // each section is one unbroken run of pages, in the order of the sections
    const runs = NAV_SHORTCUTS.map((s) => s.group as string).filter((g, i, all) => i === 0 || all[i - 1] !== g);
    assert.deepEqual(runs, NAV_GROUPS.map((g) => g.id));
    const keysOf = (group: string) => NAV_SHORTCUTS.filter((s) => s.group === group).map((s) => s.key as string);
    const pagesOf = (group: string) => NAV_SHORTCUTS.filter((s) => s.group === group).map((s) => s.to as string);
    assert.deepEqual(pagesOf("home"), ["dashboard"]);
    assert.deepEqual(pagesOf("plan"), ["requirements", "test-plan"]);
    assert.deepEqual(pagesOf("test"), ["cases", "automated", "runs"]);
    assert.deepEqual(pagesOf("findings"), ["bugs", "observations"]);
    assert.deepEqual(pagesOf("agent"), ["requests"], "Requests has its own place; it was a tab of Automated tests, and the agent proposals are draft test cases now");
    assert.deepEqual(keysOf("more"), ["e", "s"]);
  });

  it("a key that a page also uses is a decision, not an accident: only s (Skipped on a run, Settings elsewhere) is shared", () => {
    const pageKeys = new Set(PAGE_SHORTCUTS.flatMap(([, rows]) => rows.flatMap(([k]) => k.split(" / ").map((x) => x.trim()))));
    const shared = NAV_SHORTCUTS.map((s) => s.key as string).filter((k) => pageKeys.has(k));
    assert.deepEqual(shared, ["s"]);
  });
});

describe("keys that a page has taken", () => {
  it("are claimed while the page is shown and given back when it goes", () => {
    assert.equal(isClaimed("s"), false);
    const release = claimKeys(["s", "p"]);
    assert.deepEqual([isClaimed("s"), isClaimed("p"), isClaimed("i")], [true, true, false]);
    release();
    assert.deepEqual([isClaimed("s"), isClaimed("p")], [false, false]);
  });

  it("two pages can take the same key; it is free only when both have gone, and giving back twice does nothing", () => {
    const a = claimKeys(["c"]);
    const b = claimKeys(["c"]);
    a();
    a();
    assert.equal(isClaimed("c"), true);
    b();
    assert.equal(isClaimed("c"), false);
  });
});
