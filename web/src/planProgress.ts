/** How far a plan item has come, from the test cases an agent made for it: none, only drafts, ready, and what the last run of them said. */
export interface PlanCase { status: string; lastStatus: string | null }
export type ProgressState = "none" | "draft" | "ready" | "passed" | "failed";

export function itemProgress(cases: PlanCase[]): { state: ProgressState; label: string } {
  if (cases.length === 0) return { state: "none", label: "No test case" };
  if (cases.some((c) => c.lastStatus === "failed" || c.lastStatus === "blocked")) return { state: "failed", label: "Last run failed" };
  const ready = cases.filter((c) => c.status === "ready");
  if (ready.some((c) => c.lastStatus === "passed")) return { state: "passed", label: "Last run passed" };
  if (ready.length) return { state: "ready", label: `${ready.length} ready, not run` };
  return { state: "draft", label: `${cases.length} draft${cases.length === 1 ? "" : "s"}` };
}

/** The line above the list: how many plan items have a case, a ready case, and what the runs said. */
export function planProgress(items: { cases: PlanCase[] }[]) {
  const states = items.map((x) => itemProgress(x.cases).state);
  const n = (...s: ProgressState[]) => states.filter((x) => s.includes(x)).length;
  return { total: items.length, withCase: n("draft", "ready", "passed", "failed"), ready: n("ready", "passed", "failed"), passed: n("passed"), failed: n("failed") };
}
