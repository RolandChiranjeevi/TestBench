import "./env.ts";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { db } from "../server/db.ts";
import { makeCase, makeProject } from "./helpers.ts";
import { bagFromFiles } from "../server/importers/bag.ts";
import { importAuditPackage } from "../server/audits.ts";
import { listCases } from "../server/newcases.ts";
import { caseCounts, filterCases, type CaseFilters } from "../web/src/caseFilter.ts";
import type { CaseSummary } from "../web/src/api.ts";

let n = 0;
const proj = () => makeProject(`CF${++n}`, `Case filter ${n}`);
const DAY = 24 * 60 * 60 * 1000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString().slice(0, 19).replace("T", " ");

/** Imports one audit with the given proposals, which become a draft test case each. Returns the case ids by source id. */
function fromProposals(p: { id: number; key: string }, sourceIds: string[]) {
  const f = new Map<string, Uint8Array>();
  f.set("manifest.json", Buffer.from(JSON.stringify({ format: "testbench-audit-package", version: 1, audit: { id: `a-${p.key}`, title: "A", project: p.key, agent: { name: "a", version: "1" } }, files: [], parts: {} })));
  f.set("bugs.json", Buffer.from(JSON.stringify({ version: 1, bugs: [] })));
  f.set("manual-tests.json", Buffer.from(JSON.stringify({ version: 1, tests: sourceIds.map((s) => ({ sourceId: s, title: `Proposal ${s}`, description: "d", preconditions: "", steps: ["Do"], expected: "Ok", priority: "high", category: "functional" })) })));
  importAuditPackage(bagFromFiles(f), { projectId: p.id, source: "upload" });
  const out: Record<string, number> = {};
  for (const m of db.prepare("SELECT case_id, source_id FROM manual_tests WHERE project_id = ?").all(p.id) as { case_id: number; source_id: string }[]) out[m.source_id] = m.case_id; // a draft case at once
  return out;
}
const setAge = (id: number, ms: number) => db.prepare("UPDATE cases SET created_at = ? WHERE id = ?").run(ago(ms), id);
const rows = (p: { id: number }) => listCases(p.id) as unknown as CaseSummary[];
const base: CaseFilters = { tab: "all", onlyNew: false, onlyAgentDraft: false, search: "" };
const titles = (list: CaseSummary[]) => list.map((c) => c.title);

describe("the From agent proposal filter", () => {
  it("a case linked from manual_tests.case_id is under it, one without a link is not", () => {
    const p = proj();
    const made = fromProposals(p, ["P1"]);
    const hand = makeCase(p.id, "By hand");
    const list = rows(p);
    assert.deepEqual(titles(filterCases(list, { ...base, onlyAgentDraft: true })), ["Proposal P1"]);
    assert.equal(list.find((c) => c.id === made.P1)!.from_proposal, true);
    assert.equal(list.find((c) => c.id === hand.id)!.from_proposal, false);
  });

  it("a deleted case is no longer listed under it", () => {
    const p = proj();
    const made = fromProposals(p, ["P1"]);
    db.prepare("DELETE FROM cases WHERE id = ?").run(made.P1);
    assert.deepEqual(filterCases(rows(p), { ...base, onlyAgentDraft: true }), []);
  });

  it("combines with New: only cases that are both", () => {
    const p = proj();
    const made = fromProposals(p, ["NEWP", "OLDP"]);
    setAge(made.OLDP, 30 * DAY);
    makeCase(p.id, "New by hand");
    const old = makeCase(p.id, "Old by hand");
    setAge(old.id, 30 * DAY);
    const list = rows(p);
    assert.deepEqual(titles(filterCases(list, { ...base, onlyNew: true })).sort(), ["New by hand", "Proposal NEWP"]);
    assert.deepEqual(titles(filterCases(list, { ...base, onlyAgentDraft: true })).sort(), ["Proposal NEWP", "Proposal OLDP"]);
    assert.deepEqual(titles(filterCases(list, { ...base, onlyNew: true, onlyAgentDraft: true })), ["Proposal NEWP"]);
  });

  it("combines with the tabs and the search", () => {
    const p = proj();
    const made = fromProposals(p, ["LOGIN", "CART"]);
    const req = db.prepare("INSERT INTO requirements (project_id, number, title) VALUES (?, 1, 'R') RETURNING id").get(p.id) as { id: number };
    db.prepare("INSERT INTO requirement_cases (requirement_id, case_id) VALUES (?, ?)").run(req.id, made.CART);
    const hand = makeCase(p.id, "Login by hand");
    const list = rows(p);
    // tab "No requirement": CART is linked to one, LOGIN is not, and the hand-made case is not from a proposal
    assert.deepEqual(titles(filterCases(list, { ...base, tab: "unlinked", onlyAgentDraft: true })), ["Proposal LOGIN"]);
    assert.deepEqual(titles(filterCases(list, { ...base, tab: "manual", onlyAgentDraft: true })).sort(), ["Proposal CART", "Proposal LOGIN"]);
    assert.deepEqual(titles(filterCases(list, { ...base, tab: "automated", onlyAgentDraft: true })), []);
    assert.deepEqual(titles(filterCases(list, { ...base, search: "login" })).sort(), ["Login by hand", "Proposal LOGIN"]);
    assert.deepEqual(titles(filterCases(list, { ...base, search: "login", onlyAgentDraft: true })), ["Proposal LOGIN"]);
    assert.deepEqual(titles(filterCases(list, { ...base, search: `${p.key}-${(db.prepare("SELECT number FROM cases WHERE id = ?").get(hand.id) as { number: number }).number}`, onlyAgentDraft: true })), []);
  });

  it("the count and the filter are the same condition", () => {
    const p = proj();
    const made = fromProposals(p, ["A", "B", "C"]);
    setAge(made.C, 40 * DAY);
    makeCase(p.id, "hand");
    const list = rows(p);
    const counts = caseCounts(list);
    assert.equal(counts.agentDraft, filterCases(list, { ...base, onlyAgentDraft: true }).length);
    assert.equal(counts.new, filterCases(list, { ...base, onlyNew: true }).length);
    assert.deepEqual([counts.agentDraft, counts.new, counts.all], [3, 3, 4]);
  });

  it("another project is not affected", () => {
    const a = proj();
    const b = proj();
    fromProposals(a, ["A1", "A2"]);
    makeCase(b.id, "B hand");
    assert.deepEqual(filterCases(rows(b), { ...base, onlyAgentDraft: true }), []);
    assert.equal(caseCounts(rows(b)).agentDraft, 0);
    assert.equal(caseCounts(rows(a)).agentDraft, 2);
  });

  it("without the switches the list, its order and the tab counts are what they were", () => {
    const p = proj();
    const made = fromProposals(p, ["X"]);
    const c1 = makeCase(p.id, "c1");
    db.prepare("UPDATE cases SET position = 9 WHERE id = ?").run(made.X);
    db.prepare("UPDATE cases SET position = 2, status = 'deprecated' WHERE id = ?").run(c1.id);
    const list = rows(p);
    const expected = (db.prepare("SELECT id FROM cases WHERE project_id = ? ORDER BY position, number").all(p.id) as { id: number }[]).map((r) => r.id);
    assert.deepEqual(filterCases(list, base).map((c) => c.id), expected, "order unchanged");
    assert.deepEqual(filterCases(list, { ...base, onlyAgentDraft: true }).map((c) => c.id), [made.X], "filtering keeps the order and drops only");
    const counts = caseCounts(list);
    assert.deepEqual([counts.all, counts.manual, counts.unlinked], [2, 2, 1], "a deprecated case is not 'No requirement'");
  });
});

describe("the suite filter", () => {
  it("keeps only the cases of the suite, in the list's order, and combines with a tab and the search", () => {
    const p = proj();
    const a = makeCase(p.id, "Login works");
    const b = makeCase(p.id, "Logout works");
    const c = makeCase(p.id, "Checkout");
    const list = rows(p);
    const suite = new Set([c.id, a.id]);
    assert.deepEqual(titles(filterCases(list, { ...base, inSuite: suite })), ["Login works", "Checkout"], "the list's order, not the order of the suite");
    assert.deepEqual(titles(filterCases(list, { ...base, inSuite: suite, search: "login" })), ["Login works"]);
    assert.deepEqual(titles(filterCases(list, { ...base, inSuite: new Set() })), [], "an empty suite shows nothing, not everything");
    assert.deepEqual(titles(filterCases(list, { ...base, inSuite: null })), ["Login works", "Logout works", "Checkout"], "no suite chosen shows all");
    assert.equal(b.id > 0, true);
  });
});
