import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { itemProgress, planProgress } from "../web/src/planProgress.ts";

const c = (status: string, lastStatus: string | null = null) => ({ status, lastStatus });

describe("how far a plan item has come", () => {
  it("none, drafts, ready and not run, passed, failed: a failure outranks a pass, and a pass counts only for a ready case", () => {
    assert.deepEqual(itemProgress([]), { state: "none", label: "No test case" });
    assert.deepEqual(itemProgress([c("draft")]), { state: "draft", label: "1 draft" });
    assert.equal(itemProgress([c("draft"), c("draft")]).label, "2 drafts");
    assert.deepEqual(itemProgress([c("ready")]), { state: "ready", label: "1 ready, not run" });
    assert.equal(itemProgress([c("ready", "passed")]).state, "passed");
    assert.equal(itemProgress([c("ready", "passed"), c("ready", "failed")]).state, "failed");
    assert.equal(itemProgress([c("draft", "passed")]).state, "draft", "a draft that passed is still a draft");
    assert.equal(itemProgress([c("ready", "blocked")]).state, "failed");
  });

  it("counts the plan items by their furthest step", () => {
    const items = [{ cases: [] }, { cases: [c("draft")] }, { cases: [c("ready")] }, { cases: [c("ready", "passed")] }, { cases: [c("ready", "failed")] }];
    assert.deepEqual(planProgress(items), { total: 5, withCase: 4, ready: 3, passed: 1, failed: 1 });
    assert.deepEqual(planProgress([]), { total: 0, withCase: 0, ready: 0, passed: 0, failed: 0 });
  });
});
