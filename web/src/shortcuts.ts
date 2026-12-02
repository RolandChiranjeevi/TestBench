/** The sections of the sidebar, in order: they follow the work (Dec 2). The Dashboard and the last two pages have no heading of their own. */
export const NAV_GROUPS = [
  { id: "home", label: "" },
  { id: "plan", label: "Plan" },
  { id: "test", label: "Test" },
  { id: "findings", label: "Findings" },
  { id: "agent", label: "Agent" },
  { id: "more", label: "More" },
] as const;
export type NavGroupId = (typeof NAV_GROUPS)[number]["id"];

/** Which icon a page has in the sidebar (SidebarNav maps the name to the drawing). */
export type NavIcon = "dashboard" | "test-plan" | "requirements" | "proposals" | "cases" | "automated" | "observations" | "bugs" | "runs" | "requests" | "reports" | "settings" | "import";

/**
 * The pages of a project, in the order of the sidebar. One list feeds the sidebar itself (SidebarNav), the hotkeys in the project layout, the key shown next
 * to each item, the browser tab title and the list in Settings, so they cannot drift apart. `to` is the path under /p/:pid/.
 */
export const NAV_SHORTCUTS = [
  // The digits follow the sidebar from the top, 0 to 9; the two pages under More have letters. test/shortcuts.test.ts checks it.
  { key: "0", to: "dashboard", label: "Dashboard", group: "home", icon: "dashboard" },
  { key: "1", to: "requirements", label: "Requirements", group: "plan", icon: "requirements" },
  { key: "2", to: "test-plan", label: "Test plan", group: "plan", icon: "test-plan" },
  { key: "3", to: "cases", label: "Test cases", group: "test", icon: "cases" },
  { key: "4", to: "automated", label: "Automated tests", group: "test", icon: "automated" },
  { key: "5", to: "runs", label: "Runs", group: "test", icon: "runs" },
  { key: "6", to: "bugs", label: "Bug reports", group: "findings", icon: "bugs" },
  { key: "7", to: "observations", label: "Observations", group: "findings", icon: "observations" },
  { key: "8", to: "requests", label: "Requests", group: "agent", icon: "requests" },
  { key: "9", to: "manual-tests", label: "Agent proposals", group: "agent", icon: "proposals" },
  // Letters. A page that uses the same letter itself wins (`s` is "Skipped" on a run), see hotkeys.ts.
  { key: "e", to: "reports", label: "Sprint reports", group: "more", icon: "reports" },
  { key: "s", to: "settings", label: "Settings", group: "more", icon: "settings" },
] as const satisfies readonly { key: string; to: string; label: string; group: NavGroupId; icon: NavIcon }[];

export const navShortcut = (to: string) => NAV_SHORTCUTS.find((s) => s.to === to)!;

/** The shortcuts of single pages, for the list in Settings. They are registered by `useHotkeys` in each page (Cases, Requirements, Runs, RunDetail); keep the two in step. */
export const PAGE_SHORTCUTS: [string, [string, string][]][] = [
  ["Test cases", [["c", "New case"], ["/", "Search"], ["j / ↓", "Next"], ["k / ↑", "Previous"], ["Enter / o", "Open"], ["x", "Select"], ["r", "Run the selected cases"]]],
  ["Requirements", [["c", "New requirement"], ["/", "Search"]]],
  ["Runs", [["c", "New run"]]],
  ["Run detail", [["j / ↓", "Next result"], ["k / ↑", "Previous result"], ["p", "Passed, then next"], ["f", "Failed"], ["b", "Blocked"], ["s", "Skipped, then next"]]],
];
