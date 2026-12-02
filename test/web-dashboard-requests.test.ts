import "./env.ts";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { dashboardRequests } from "../web/src/dashboardRequests.ts";

const row = (id: number, status: string, queuePosition: number | null = null, finishedAt: string | null = null) => ({ id, status, queuePosition, finishedAt });

describe("the rows of the Dashboard's Requests card", () => {
  it("shows what is open first, in the order an agent gets it, then the latest finished one", () => {
    const list = [row(1, "done", null, "2026-12-01 10:00:00"), row(2, "pending", 2), row(3, "claimed"), row(4, "cancelled", null, "2026-12-02 09:00:00"), row(5, "pending", 1)];
    assert.deepEqual(dashboardRequests(list).map((r) => r.id), [3, 5, 2, 4]);
  });

  it("keeps at most five rows, open ones before the finished one", () => {
    const list = [row(9, "done", null, "2026-12-02 09:00:00"), ...[1, 2, 3, 4, 5, 6].map((n) => row(n, "pending", n))];
    assert.deepEqual(dashboardRequests(list).map((r) => r.id), [1, 2, 3, 4, 5]);
  });

  it("with nothing open shows what finished last, and nothing for no requests", () => {
    assert.deepEqual(dashboardRequests([row(1, "done", null, "2026-12-01 10:00:00"), row(2, "done", null, "2026-12-02 10:00:00")]).map((r) => r.id), [2]);
    assert.deepEqual(dashboardRequests([]), []);
  });
});
