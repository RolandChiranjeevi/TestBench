import "./env.ts";
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { db } from "../server/db.ts";
import { importReport } from "../server/importers/import.ts";
import { parseReport } from "../server/importers/parse.ts";
import { makeCase, makeProject } from "./helpers.ts";

// The Playwright JSON report holds only the steps a test names itself with test.step (a real run showed no clicks, fills or expects). Those are kept per attempt,
// shown for the automated test, and a test without any shows the steps of the case it is linked to.
process.env.TESTBENCH_NO_LISTEN = "1";
const { app } = await import("../server/index.ts");
await app.ready();
after(() => app.close());

const result = (title: string, steps?: unknown[]) => ({ status: "passed", duration: 10, retry: 0, ...(steps ? { steps } : {}) });
const report = (specs: { title: string; steps?: unknown[] }[]) => JSON.stringify({
  config: { rootDir: "/x" }, stats: { startTime: "2026-12-03T10:00:00Z" },
  suites: [{ title: "demo.spec.ts", file: "demo.spec.ts", specs: specs.map((s) => ({ title: s.title, file: "demo.spec.ts", tests: [{ status: "expected", results: [result(s.title, s.steps)] }] })) }],
});
const get = (url: string) => app.inject({ method: "GET", url, remoteAddress: "127.0.0.1", headers: { "x-testbench": "1" } });
const testId = (pid: number, title: string) => (db.prepare("SELECT id FROM automated_tests WHERE project_id = ? AND title LIKE ?").get(pid, `${title}%`) as { id: number }).id;

describe("steps of an automated test", () => {
  it("keeps the test.step titles, nested, per attempt, and cuts a report to the limits", () => {
    const deep = { title: "a", steps: [{ title: "b", steps: [{ title: "c", steps: [{ title: "too deep" }] }] }] };
    const many = Array.from({ length: 80 }, (_, i) => ({ title: `Step ${i}` }));
    const p = parseReport(report([{ title: "login", steps: [{ title: "Open the login page", duration: 5 }, { title: "Submit \u001b[31mthe form\u001b[0m", duration: 77, error: { message: "x" } }] }, { title: "deep", steps: [deep] }, { title: "many", steps: many }, { title: "none" }]));
    const by = (t: string) => p.tests.find((x) => x.title === t)!.detail!.attempts[0].steps;
    assert.deepEqual(by("login"), [{ title: "Open the login page", durationMs: 5 }, { title: "Submit the form", durationMs: 77, failed: true }]);
    assert.equal(by("deep")![0].steps![0].steps![0].steps, undefined, "nested only three deep");
    assert.equal(by("many")!.length, 60);
    assert.equal(by("none"), undefined, "a test without steps has no steps key at all");
  });

  it("is served for the latest result that had steps, and the case's steps stand in for a test with none", async () => {
    const p = makeProject("STP");
    const c = makeCase(p.id, "Login works");
    db.prepare("INSERT INTO case_steps (case_id, position, action, expected) VALUES (?, 0, 'Open the login page', 'The form shows')").run(c.id);
    importReport(parseReport(report([{ title: "with steps @STP-1", steps: [{ title: "Open the login page", duration: 1 }] }, { title: "bare" }])), { projectId: p.id, source: "upload", title: "run 1" });
    importReport(parseReport(report([{ title: "with steps @STP-1" }, { title: "bare" }])), { projectId: p.id, source: "upload", title: "run 2" });
    const withSteps = (await get(`/api/automated/${testId(p.id, "with steps")}/steps`)).json();
    assert.deepEqual(withSteps.steps.map((s: { title: string }) => s.title), ["Open the login page"], "the newer run had none, so the one before is used");
    assert.ok(withSteps.runId > 0);
    const bare = (await get(`/api/automated/${testId(p.id, "bare")}/steps`)).json();
    assert.deepEqual([bare.steps, bare.caseSteps], [[], []], "no steps and no case: nothing");
    db.prepare("UPDATE automated_tests SET case_id = ? WHERE id = ?").run(c.id, testId(p.id, "bare"));
    assert.deepEqual((await get(`/api/automated/${testId(p.id, "bare")}/steps`)).json().caseSteps, [{ action: "Open the login page", expected: "The form shows" }]);
    assert.equal((await get("/api/automated/99999999/steps")).statusCode, 404);
  });
});
