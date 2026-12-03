import "./env.ts";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { db } from "../server/db.ts";
import { makeCase, makeProject, undraftManual } from "./helpers.ts";
import { bagFromFiles } from "../server/importers/bag.ts";
import { PackageError } from "../server/importers/auditpackage.ts";
import { deleteAudit, importAuditPackage } from "../server/audits.ts";
import { createRequirement } from "../server/requirements.ts";
import { approveImported, importRequirements } from "../server/reqimport.ts";
import { draftCasesForWaitingSuggestions } from "../server/manualtests.ts";

let n = 0;
const proj = () => makeProject(`MT${++n}`, `Manual tests ${n}`);
const count = (sql: string, ...a: unknown[]) => (db.prepare(sql).get(...a) as { n: number }).n;

const base = (over: Record<string, unknown> = {}) => ({
  sourceId: "focus-order", title: "Focus order follows the visual order", description: "Checkout page", preconditions: "A cart with one item",
  steps: ["Open the checkout", "Tab through every control"], expected: "Focus moves top to bottom, left to right", priority: "high", category: "accessibility",
  wcag: ["2.4.3"], ...over,
});

/** One run of the audit "a1": bugs and (unless `tests` is undefined) a manual-tests.json. `raw` replaces the file's text. */
function files(p: { key: string }, tests: unknown[] | undefined, o: { project?: string; bugs?: unknown[]; raw?: string; audit?: string } = {}) {
  const f = new Map<string, Uint8Array>();
  f.set("manifest.json", Buffer.from(JSON.stringify({
    format: "testbench-audit-package", version: 1, audit: { id: o.audit ?? "a1", title: "Checkout audit", project: o.project ?? p.key, agent: { name: "agent", version: "1" } }, files: [], parts: {},
  })));
  f.set("bugs.json", Buffer.from(JSON.stringify({ version: 1, bugs: o.bugs ?? [] })));
  if (o.raw !== undefined) f.set("manual-tests.json", Buffer.from(o.raw));
  else if (tests) f.set("manual-tests.json", Buffer.from(JSON.stringify({ version: 1, tests })));
  return bagFromFiles(f);
}
const run = (p: { id: number; key: string }, tests: unknown[] | undefined, o: Parameters<typeof files>[2] = {}) => importAuditPackage(files(p, tests, o), { projectId: p.id, source: "upload" });
const idOf = (p: { id: number }, sourceId: string) => (db.prepare("SELECT id FROM manual_tests WHERE project_id = ? AND source_id = ?").get(p.id, sourceId) as { id: number }).id;
/** The record of a manual test as the database holds it (the API that used to read it is gone). */
const getManualTest = (id: number) => {
  const m = db.prepare("SELECT * FROM manual_tests WHERE id = ?").get(id) as Record<string, any>;
  return {
    status: m.review_status as string, reviewedAt: m.reviewed_at as string | null, title: m.title as string, preconditions: m.preconditions as string, category: m.category as string,
    wcag: JSON.parse(m.wcag) as string[], steps: JSON.parse(m.steps) as string[], viewports: JSON.parse(m.viewports), originAuditId: m.origin_audit_id as string, origin: JSON.parse(m.origin),
    priority: m.agent_priority as string, pendingUpdate: m.latest_rev > m.applied_rev && m.latest_rev > m.ignored_rev ? m.latest_rev : null,
    refs: db.prepare("SELECT kind, raw, state, reason FROM manual_test_refs WHERE manual_test_id = ? ORDER BY id").all(id) as { kind: string; raw: string; state: string; reason: string }[],
  };
};
const revs = (id: number) => count("SELECT COUNT(*) AS n FROM manual_test_revisions WHERE manual_test_id = ?", id);

describe("a package with manual tests", () => {
  it("imports them as proposals, apart from bug reports, with everything the agent described", () => {
    const p = proj();
    const s = run(p, [base(), base({ sourceId: "mobile-layout", title: "Layout at phone width", category: "responsive", wcag: [], viewports: [{ device: "iPhone 13", width: 390, height: 844 }, { breakpoint: "md" }], priority: "medium" })], { bugs: [{ sourceId: "b1", title: "A bug" }] });
    assert.equal(s.manualTests.listed, true);
    assert.deepEqual(s.manualTests.counts, { new: 2, unchanged: 0, updated: 0, pending: 0 });
    assert.deepEqual(s.counts, { new: 1, unchanged: 0, updated: 0, pending: 0 }, "bug reports are counted on their own");
    const t = getManualTest(idOf(p, "focus-order"));
    assert.deepEqual([t.title, t.category, t.wcag, t.steps.length, t.priority], ["Focus order follows the visual order", "accessibility", ["2.4.3"], 2, "high"]);
    assert.equal(t.preconditions, "A cart with one item");
    assert.equal(t.originAuditId, "a1");
    assert.equal(t.origin.agent.name, "agent");
    assert.deepEqual(getManualTest(idOf(p, "mobile-layout")).viewports, [{ device: "iPhone 13", width: 390, height: 844 }, { breakpoint: "md" }]);
    assert.equal(count("SELECT COUNT(*) AS n FROM bug_reports WHERE project_id = ?", p.id), 1);
    assert.equal(count("SELECT COUNT(*) AS n FROM cases WHERE project_id = ? AND status = 'draft'", p.id), 2, "each is a draft test case, nothing is ready on its own");
    assert.equal(count("SELECT COUNT(*) AS n FROM results r JOIN runs ru ON ru.id = r.run_id WHERE ru.project_id = ?", p.id), 0, "no result is created, nothing is run");
  });

  it("ignores any status the agent writes, and cannot accept its own test", () => {
    const p = proj();
    run(p, [base({ status: "accepted", reviewStatus: "accepted", result: "passed" })]);
    const t = getManualTest(idOf(p, "focus-order"));
    assert.equal(count("SELECT COUNT(*) AS n FROM cases WHERE project_id = ? AND status != 'draft'", p.id), 0, "the case is a draft whatever the agent wrote");
    assert.equal(t.status, "accepted", "taken in, in the agent's own name");
    assert.equal(t.title, base().title);
  });

  it("a package without manual-tests.json still imports, as before", () => {
    const p = proj();
    const s = run(p, undefined, { bugs: [{ sourceId: "b1", title: "A bug" }] });
    assert.equal(s.manualTests.listed, false);
    assert.deepEqual(s.manualTests.counts, { new: 0, unchanged: 0, updated: 0, pending: 0 });
    assert.equal(s.counts.new, 1);
  });

  it("a dry run reports what would happen and stores nothing", () => {
    const p = proj();
    const s = importAuditPackage(files(p, [base()]), { projectId: p.id, source: "upload" }, { dryRun: true });
    assert.equal(s.manualTests.counts.new, 1);
    assert.equal(count("SELECT COUNT(*) AS n FROM manual_tests WHERE project_id = ?", p.id), 0);
    assert.equal(count("SELECT COUNT(*) AS n FROM audits WHERE project_id = ?", p.id), 0);
  });
});

describe("a suggestion is a draft test case at once", () => {
  it("an import makes a draft case per new test (agent-proposed, category and WCAG tags, steps with the expected result last, linked to the requirement it names) and marks the row taken in", () => {
    const p = proj();
    run(p, undefined); // nothing yet
    importRequirements(p.id, JSON.stringify({ format: "testbench-requirements", version: 1, project: p.key, requirements: [{ id: "CHK-A11Y", title: "Keyboard users can pay", kind: "accessibility", wcag: ["2.4.3"] }] }));
    approveImported(p.id);
    importAuditPackage(files(p, [base({ refs: { requirements: ["CHK-A11Y"] } })]), { projectId: p.id, source: "upload" });
    const m = db.prepare("SELECT * FROM manual_tests WHERE project_id = ? AND source_id = 'focus-order'").get(p.id) as Record<string, any>;
    const c = db.prepare("SELECT * FROM cases WHERE id = ?").get(m.case_id) as Record<string, any>;
    assert.deepEqual([c.status, c.created_by, c.dedupe_key, m.review_status], ["draft", "agent", `manual:${m.origin_audit_id}:focus-order`, "accepted"]);
    assert.ok(JSON.parse(c.tags).includes("agent-proposed"));
    const steps = db.prepare("SELECT expected FROM case_steps WHERE case_id = ? ORDER BY position").all(c.id) as { expected: string }[];
    assert.equal(steps.at(-1)?.expected, base().expected, "the expected result is on the last step");
    assert.equal(count("SELECT COUNT(*) AS n FROM requirement_cases WHERE case_id = ?", c.id), 1, "linked to the requirement it names");
  });

  it("the start-up step turns the suggestions that waited into draft cases, once, and leaves a dismissed one alone", () => {
    const p = proj();
    run(p, [base(), base({ sourceId: "second", title: "Second" }), base({ sourceId: "third", title: "Third" })]);
    undraftManual(p.id); // as they were before suggestions became drafts: waiting, no case
    db.prepare("UPDATE manual_tests SET review_status = 'rejected' WHERE id = ?").run(idOf(p, "third"));
    db.prepare("DELETE FROM app_settings WHERE key = 'manual_suggestions_drafted'").run();
    draftCasesForWaitingSuggestions();
    assert.equal(count("SELECT COUNT(*) AS n FROM cases WHERE project_id = ?", p.id), 2);
    assert.equal(count("SELECT COUNT(*) AS n FROM manual_tests WHERE project_id = ? AND case_id IS NOT NULL", p.id), 2);
    assert.equal((db.prepare("SELECT case_id FROM manual_tests WHERE id = ?").get(idOf(p, "third")) as { case_id: number | null }).case_id, null, "dismissed: no case");
    assert.equal(draftCasesForWaitingSuggestions(), 0, "only once");
    assert.equal(count("SELECT COUNT(*) AS n FROM cases WHERE project_id = ?", p.id), 2);
  });
});

describe("an invalid package", () => {
  const bad: [string, unknown, RegExp][] = [
    ["a test without steps", base({ steps: [] }), /steps/],
    ["an empty step", base({ steps: ["ok", "  "] }), /steps/],
    ["no expected result", base({ expected: "" }), /expected/],
    ["an unknown category", base({ category: "performance" }), /category/],
    ["an unknown priority", base({ priority: "urgent" }), /priority/],
    ["a responsive test without a viewport", base({ category: "responsive", wcag: [] }), /viewport/],
    ["a viewport that names nothing", base({ category: "responsive", wcag: [], viewports: [{}] }), /device, a width or a breakpoint/],
    ["a WCAG criterion that is not one", base({ wcag: ["AA"] }), /WCAG/],
    ["an id with spaces", base({ sourceId: "has space" }), /sourceId/],
  ];
  for (const [name, test, re] of bad) {
    it(`is refused whole for ${name}`, () => {
      const p = proj();
      assert.throws(() => run(p, [test], { bugs: [{ sourceId: "b1", title: "A bug" }] }), (e) => e instanceof PackageError && re.test(e.message));
      assert.equal(count("SELECT COUNT(*) AS n FROM audits WHERE project_id = ?", p.id), 0, "nothing stored, not even the bug reports");
      assert.equal(count("SELECT COUNT(*) AS n FROM bug_reports WHERE project_id = ?", p.id), 0);
    });
  }
  it("is refused for a repeated sourceId, for text that is not JSON and for the wrong version", () => {
    const p = proj();
    assert.throws(() => run(p, [base(), base()]), /appears twice/);
    assert.throws(() => run(p, undefined, { raw: "not json" }), /not valid JSON/);
    assert.throws(() => run(p, undefined, { raw: JSON.stringify({ version: 2, tests: [] }) }), PackageError);
    assert.equal(count("SELECT COUNT(*) AS n FROM manual_tests WHERE project_id = ?", p.id), 0);
  });
  it("is refused whole for the wrong project key, manual tests included", () => {
    const p = proj();
    const other = proj();
    assert.throws(() => run(p, [base()], { project: other.key }), /for project/);
    assert.equal(count("SELECT COUNT(*) AS n FROM manual_tests WHERE project_id IN (?, ?)", p.id, other.id), 0);
  });
});

describe("importing the same audit again", () => {
  it("an unchanged package changes nothing: no new revision, no duplicate", () => {
    const p = proj();
    run(p, [base()]);
    const id = idOf(p, "focus-order");
    const s = run(p, [base()]);
    assert.deepEqual(s.manualTests.counts, { new: 0, unchanged: 1, updated: 0, pending: 0 });
    assert.equal(revs(id), 1);
    assert.equal(count("SELECT COUNT(*) AS n FROM manual_tests WHERE project_id = ?", p.id), 1);
  });

  it("the same test again is the same test, seen again: no new revision, no second case, and a newer text is not kept waiting where nobody looks", () => {
    const p = proj();
    importAuditPackage(files(p, [base()]), { projectId: p.id, source: "upload" });
    const id = idOf(p, "focus-order");
    const s = importAuditPackage(files(p, [base({ title: "Focus order, improved", steps: ["Open", "Tab"] })]), { projectId: p.id, source: "upload" });
    assert.deepEqual(s.manualTests.counts, { new: 0, unchanged: 1, updated: 0, pending: 0 });
    assert.equal(revs(id), 2, "what the run said is kept as a revision (which requirements it named still counts)");
    assert.equal(count("SELECT COUNT(*) AS n FROM cases WHERE project_id = ?", p.id), 1);
    assert.equal(getManualTest(id).pendingUpdate, null, "but nothing waits for a decision");
    assert.equal((db.prepare("SELECT title FROM manual_tests WHERE id = ?").get(id) as { title: string }).title, base().title, "and the copy is not overwritten");
  });

});

describe("a manual test that is missing from the latest run", () => {
});

describe("references stay inside the project", () => {
  it("resolves requirements and cases of this project only, and says why the others do not", () => {
    const p = proj();
    const other = proj();
    const req = createRequirement(p.id, { title: "Keyboard users can pay" });
    const reqNumber = (db.prepare("SELECT number FROM requirements WHERE id = ?").get(req) as { number: number }).number;
    createRequirement(other.id, { title: "Other project's" });
    db.prepare("UPDATE requirements SET external_id = 'CHK-1' WHERE id = ?").run(req);
    const c = makeCase(p.id, "Pay with card");
    makeCase(other.id, "Other project's case");
    run(p, [base({ refs: { requirements: [`REQ-${reqNumber}`, "CHK-1", "REQ-999", "NOPE-1"], cases: [`${p.key}-${c.number}`, `${other.key}-1`, `${p.key}-999`] } })]);
    const t = getManualTest(idOf(p, "focus-order"));
    const byRaw = Object.fromEntries(t.refs.map((r) => [r.raw, r]));
    assert.equal(byRaw[`REQ-${reqNumber}`].state, "resolved");
    assert.equal(byRaw["CHK-1"].state, "resolved", "the stable id of the requirement");
    assert.equal(byRaw["REQ-999"].state, "unresolved");
    assert.match(byRaw["REQ-999"].reason, /no such requirement/);
    assert.equal(byRaw["NOPE-1"].state, "unresolved");
    assert.equal(byRaw[`${p.key}-${c.number}`].state, "resolved");
    assert.equal(byRaw[`${other.key}-1`].state, "wrong_project");
    assert.match(byRaw[`${other.key}-1`].reason, new RegExp(`belongs to project ${other.key}`));
    assert.equal(byRaw[`${p.key}-999`].state, "unresolved");
  });

  it("another project's requirement is not reachable by its number or its stable id", () => {
    const owner = proj();
    const q = proj();
    const r = createRequirement(owner.id, { title: "Exists only in the other project" });
    db.prepare("UPDATE requirements SET external_id = 'ONLY-HERE' WHERE id = ?").run(r);
    const number = (db.prepare("SELECT number FROM requirements WHERE id = ?").get(r) as { number: number }).number;
    run(q, [base({ refs: { requirements: [`REQ-${number}`, "ONLY-HERE"] } })]);
    assert.deepEqual(getManualTest(idOf(q, "focus-order")).refs.map((x) => x.state), ["unresolved", "unresolved"]);
    assert.equal(count("SELECT COUNT(*) AS n FROM manual_test_refs WHERE requirement_id = ?", r), 0);
  });

  it("an unresolved reference resolves later, after the requirement has been created", () => {
    const p = proj();
    run(p, [base({ refs: { requirements: ["REQ-1"] } })]);
    const id = idOf(p, "focus-order");
    assert.equal(getManualTest(id).refs[0].state, "unresolved");
    createRequirement(p.id, { title: "Now it exists" });
    run(p, [base({ refs: { requirements: ["REQ-1"] } })]); // any later import tries again
    assert.equal(getManualTest(id).refs[0].state, "resolved");
  });

});

describe("listing and deleting", () => {
  it("is project scoped: the same ids in two projects are two tests", () => {
    const a = proj();
    const b = proj();
    run(a, [base()]);
    assert.equal(count("SELECT COUNT(*) AS n FROM manual_tests WHERE project_id = ?", b.id), 0);
    run(b, [base()]);
    assert.equal(count("SELECT COUNT(*) AS n FROM manual_tests WHERE project_id = ?", a.id), 1);
    assert.equal(count("SELECT COUNT(*) AS n FROM manual_tests WHERE project_id = ?", b.id), 1);
    assert.notEqual(idOf(a, "focus-order"), idOf(b, "focus-order"));
  });

});
