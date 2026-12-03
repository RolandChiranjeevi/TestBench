import { db, getSetting, parseJson, setSetting } from "./db.ts";
import { AuditError, hashOf, resolveOne, resolveRefs, type RefNames, type ResolvedRef } from "./auditcommon.ts";
import type { ManualCategory, ManualTestItem, ParsedPackage } from "./importers/auditpackage.ts";
import { PRIORITIES, type Viewport } from "./shapes.ts";
import { addRequirementCases } from "./requirements.ts";

/**
 * Manual test cases from an audit package (manual-tests.json) and from the agent's findings. The agent suggests them and each becomes a draft test case at once (draftCaseFromManual);
 * the case is what a person reviews, edits and runs, in Cases and Runs. The manual_tests row stays as the record of where the case came from.
 *  - Identity is (project, the agent's audit id, the test's sourceId). The same id again is the same test seen again: no second case, and a newer text is kept as a revision only
 *    (which requirements a run named still counts), it never changes the case.
 *  - Nothing in the file can set a status, and the agent never gives a result.
 */

type Priority = (typeof PRIORITIES)[number];

export interface ManualPayload {
  title: string; description: string; preconditions: string; steps: string[]; expected: string;
  priority: Priority; category: ManualCategory; wcag: string[]; viewports: Viewport[]; refs: RefNames;
}

export interface PlannedManual {
  sourceId: string; payload: ManualPayload; hash: string; refs: ResolvedRef[];
  action: "new" | "unchanged";
  existing: { id: number; latest_rev: number } | null;
  /** The same test with a different text: what the run said is kept as a revision (which requirements the run named still counts), but nothing waits for a person. */
  record?: true;
}

const payloadOf = (t: ManualTestItem): ManualPayload => ({
  title: t.title, description: t.description, preconditions: t.preconditions, steps: t.steps, expected: t.expected,
  priority: t.priority, category: t.category, wcag: t.wcag, viewports: t.viewports,
  refs: { requirements: [...new Set(t.refs.requirements)], cases: [...new Set(t.refs.cases)], tests: [...new Set(t.refs.tests)] },
});

// ---------- References ----------

function replaceRefs(id: number, refs: ResolvedRef[]) {
  db.prepare("DELETE FROM manual_test_refs WHERE manual_test_id = ?").run(id);
  const ins = db.prepare("INSERT INTO manual_test_refs (manual_test_id, kind, raw, case_id, requirement_id, automated_test_id, state, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
  for (const r of refs) ins.run(id, r.kind, r.raw, r.caseId, r.requirementId, r.automatedTestId, r.state, r.reason);
}

/** Tries again to resolve references that were unresolved when the test was imported. */
function relinkManualRefs(projectId: number): number {
  const project = db.prepare("SELECT key FROM projects WHERE id = ?").get(projectId) as { key: string } | undefined;
  if (!project) return 0;
  const rows = db
    .prepare(`SELECT r.id, r.kind, r.raw FROM manual_test_refs r JOIN manual_tests m ON m.id = r.manual_test_id
              WHERE m.project_id = ? AND r.state != 'resolved'`)
    .all(projectId) as { id: number; kind: ResolvedRef["kind"]; raw: string }[];
  let fixed = 0;
  const upd = db.prepare("UPDATE manual_test_refs SET case_id = ?, requirement_id = ?, automated_test_id = ?, state = ?, reason = ? WHERE id = ?");
  for (const r of rows) {
    const n = resolveOne(projectId, project.key, r.kind, r.raw);
    upd.run(n.caseId, n.requirementId, n.automatedTestId, n.state, n.reason, r.id);
    if (n.state === "resolved") fixed++;
  }
  return fixed;
}

// ---------- Import ----------

/** What an import would do with each manual test of the package. Reads only. */
export function planManualTests(pkg: ParsedPackage, project: { id: number; key: string }): PlannedManual[] {
  return (pkg.manualTests ?? []).map((item) => {
    const payload = payloadOf(item);
    const hash = hashOf(payload);
    const existing = db.prepare("SELECT id, review_status, edited_at, latest_rev FROM manual_tests WHERE project_id = ? AND origin_audit_id = ? AND source_id = ?")
      .get(project.id, pkg.manifest.audit.id, item.sourceId) as { id: number; review_status: string; edited_at: string | null; latest_rev: number } | undefined;
    const action: PlannedManual["action"] = existing ? "unchanged" : "new";
    const latest = existing ? db.prepare("SELECT content_hash FROM manual_test_revisions WHERE manual_test_id = ? AND rev = ?").get(existing.id, existing.latest_rev) as { content_hash: string } | undefined : undefined;
    const record = !!existing && latest?.content_hash !== hash;
    return { sourceId: item.sourceId, payload, hash, refs: resolveRefs(project.id, project.key, payload.refs), action, existing: existing ? { id: existing.id, latest_rev: existing.latest_rev } : null, ...(record ? { record: true as const } : {}) };
  });
}

/** Writes the plan. Must run inside the import's transaction, so a failed import leaves no manual tests behind. */
export function writeManualTests(plan: PlannedManual[], ctx: { projectId: number; auditId: number; agentAuditId: string; origin: string; importId: number }) {
  const addRevision = (id: number, rev: number, p: PlannedManual) =>
    db.prepare("INSERT INTO manual_test_revisions (manual_test_id, rev, payload, content_hash, audit_import_id) VALUES (?, ?, ?, ?, ?)").run(id, rev, JSON.stringify(p.payload), p.hash, ctx.importId);
  const sighted = db.prepare("INSERT OR IGNORE INTO manual_test_sightings (manual_test_id, audit_import_id) VALUES (?, ?)");
  for (const p of plan) {
    let id: number;
    if (p.action === "new") {
      const x = p.payload;
      id = (db.prepare(`INSERT INTO manual_tests (project_id, audit_id, origin_audit_id, origin, source_id, title, description, preconditions, steps, expected, category, wcag, viewports, agent_priority)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`)
        .get(ctx.projectId, ctx.auditId, ctx.agentAuditId, ctx.origin, p.sourceId, x.title, x.description, x.preconditions, JSON.stringify(x.steps), x.expected, x.category,
          JSON.stringify(x.wcag), JSON.stringify(x.viewports), x.priority) as { id: number }).id;
      addRevision(id, 1, p);
      replaceRefs(id, p.refs);
      draftCaseFromManual(id, { createdBy: "agent" }); // a draft test case at once, linked to the requirements the test names
    } else {
      id = p.existing!.id;
      db.prepare("UPDATE manual_tests SET audit_id = ? WHERE id = ? AND audit_id IS NULL").run(ctx.auditId, id); // the audit was deleted earlier and is back
      if (p.record) {
        // Kept as a revision, and marked as seen so that it does not wait for a decision: the draft case is the person's.
        const rev = p.existing!.latest_rev + 1;
        addRevision(id, rev, p);
        db.prepare("UPDATE manual_tests SET latest_rev = ?, ignored_rev = ? WHERE id = ?").run(rev, rev, id);
      }
    }
    sighted.run(id, ctx.importId);
  }
  relinkManualRefs(ctx.projectId);
}

// ---------- From proposal to test case ----------

const json = <T>(s: string | null, fallback: T): T => parseJson<T>(s, fallback);
const effective = (r: Record<string, any>) => (r.human_priority ?? r.agent_priority) as Priority;
const caseKey = (projectId: number, number: number) => `${(db.prepare("SELECT key FROM projects WHERE id = ?").get(projectId) as { key: string }).key}-${number}`;

/** The test case's steps: the agent's actions, with the expected result on the last one (the case format has one per step). */
const caseSteps = (p: ManualPayload) => p.steps.map((action, i) => ({ action, expected: i === p.steps.length - 1 ? p.expected : "" }));
const caseTags = (p: ManualPayload) => ["agent-proposed", p.category, ...p.wcag.map((c) => `wcag-${c}`)];

/** Makes the case's steps match, keeping the rows (and so the step results of earlier runs) where they already exist. */
function writeCaseSteps(caseId: number, steps: { action: string; expected: string }[]) {
  const have = (db.prepare("SELECT id FROM case_steps WHERE case_id = ? ORDER BY position").all(caseId) as { id: number }[]).map((r) => r.id);
  steps.forEach((s, i) => {
    if (have[i]) db.prepare("UPDATE case_steps SET position = ?, action = ?, expected = ? WHERE id = ?").run(i, s.action, s.expected, have[i]);
    else db.prepare("INSERT INTO case_steps (case_id, position, action, expected) VALUES (?, ?, ?, ?)").run(caseId, i, s.action, s.expected);
  });
  for (const id of have.slice(steps.length)) db.prepare("DELETE FROM case_steps WHERE id = ?").run(id);
}

/** Makes the draft test case of a manual test row and links the two. The one place a case is made from a manual test. Runs inside a transaction of the caller. */
function insertDraftCase(m: Record<string, any>, who: { createdBy: string; createdByUserId: number | null; tokenId?: number; requestId?: number; dedupeKey?: string }) {
  const id = m.id as number;
  const payload: ManualPayload = {
    title: m.title, description: m.description, preconditions: m.preconditions, steps: json<string[]>(m.steps, []), expected: m.expected,
    priority: effective(m), category: m.category, wcag: json<string[]>(m.wcag, []), viewports: json<Viewport[]>(m.viewports, []), refs: { requirements: [], cases: [], tests: [] },
  };
  const n = db.prepare("UPDATE projects SET next_case_number = next_case_number + 1 WHERE id = ? RETURNING next_case_number - 1 AS n").get(m.project_id) as { n: number };
  const pos = (db.prepare("SELECT COALESCE(MAX(position), -1) + 1 AS p FROM cases WHERE project_id = ?").get(m.project_id) as { p: number }).p;
  const caseId = (db.prepare(`INSERT INTO cases (project_id, suite_id, number, title, description, preconditions, priority, status, tags, position, created_by, created_by_user_id, created_by_agent_token_id, agent_request_id, dedupe_key)
      VALUES (?, NULL, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?) RETURNING id`)
    .get(m.project_id, n.n, payload.title, payload.description, payload.preconditions, payload.priority, JSON.stringify(caseTags(payload)), pos, who.createdBy, who.createdByUserId, who.tokenId ?? null, who.requestId ?? null, who.dedupeKey ?? "") as { id: number }).id;
  writeCaseSteps(caseId, caseSteps(payload));
  for (const r of db.prepare("SELECT DISTINCT requirement_id AS rid FROM manual_test_refs WHERE manual_test_id = ? AND requirement_id IS NOT NULL").all(id) as { rid: number }[]) {
    addRequirementCases(r.rid, m.project_id, [caseId]);
  }
  db.prepare("UPDATE manual_tests SET case_id = ? WHERE id = ?").run(caseId, id);
  return { caseId, number: n.n, key: caseKey(m.project_id, n.n) };
}

/**
 * A suggestion from a test agent (an import or a finding) is a draft test case at once: the Test cases page, filtered to agent drafts, is where it waits for a person. The manual
 * test row stays as the record of where it came from; it is marked as taken in (accepted by nobody: the draft is not a decision, a person still marks the case ready).
 */
export function draftCaseFromManual(id: number, who: { createdBy: string; tokenId?: number; requestId?: number } = { createdBy: "agent" }) {
  const m = db.prepare("SELECT * FROM manual_tests WHERE id = ?").get(id) as Record<string, any> | undefined;
  if (!m) throw new AuditError(404, "Manual test not found");
  if (m.case_id && db.prepare("SELECT 1 FROM cases WHERE id = ?").get(m.case_id)) return null;
  const made = insertDraftCase(m, { createdBy: who.createdBy, createdByUserId: null, tokenId: who.tokenId, requestId: who.requestId, dedupeKey: `manual:${m.origin_audit_id}:${m.source_id}` });
  // The status goes in as a value, not as a literal in the statement: nothing that an agent triggers writes "accepted" for a bug or a test (test/bug-confirm.test.ts checks the source),
  // and this is the manual test row's own "taken in" mark, in the agent's name, not a person's decision.
  db.prepare("UPDATE manual_tests SET review_status = ?, reviewed_at = datetime('now'), review_note = 'Made a draft test case when it arrived', reviewed_by = ? WHERE id = ?").run("accepted", who.createdBy, id);
  return made;
}

/** A start-up step, once: the suggestions that were waiting on the old page become draft test cases, so that nothing is left behind a page that is gone. */
export function draftCasesForWaitingSuggestions(): number {
  if (getSetting("manual_suggestions_drafted") === "1") return 0;
  const ids = (db.prepare("SELECT id FROM manual_tests WHERE case_id IS NULL AND review_status IN ('proposed', 'accepted') ORDER BY id").all() as { id: number }[]).map((r) => r.id);
  db.transaction(() => { for (const id of ids) draftCaseFromManual(id, { createdBy: "agent (moved from Agent proposals)" }); })();
  setSetting("manual_suggestions_drafted", "1");
  return ids.length;
}

/** Which manual tests an audit deletion would remove: only untouched proposals. Reviewed or edited ones stay as standalone tests. */
export function manualTestsOfAudit(auditId: number) {
  const rows = db.prepare("SELECT id, review_status, edited_at FROM manual_tests WHERE audit_id = ?").all(auditId) as { id: number; review_status: string; edited_at: string | null }[];
  const removable = rows.filter((r) => r.review_status === "proposed" && !r.edited_at).map((r) => r.id);
  return { removable, deleted: removable.length, kept: rows.length - removable.length };
}
