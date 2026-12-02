/**
 * The steps of a bug report, with what was expected and what happened at each step.
 *
 * Storage keeps the old shape so that nothing that reads or compares it changes: `steps` stays a list of strings (the action of each step), and `step_notes` is a
 * second list with the same length, `[{ expected, actual }]`, empty when no step has either. A revision's payload gets `stepNotes` only when there is something in it,
 * so the content hash of every report without per-step text is the one it always had, and importing the same file again is still "unchanged".
 */
export interface StepNote { expected: string; actual: string }
export interface StepRow extends StepNote { action: string }
export type StepInput = string | { action: string; expected?: string; actual?: string };

export const STEP_LIMITS = { count: 50, text: 1000 };

const clip = (s: unknown, n: number) => (typeof s === "string" ? s.trim().slice(0, n) : "");

/** What a person or an agent sends (a string, or an object per step) in the two stored lists. Blank steps are dropped, and notes are [] when no step has any text. */
export function splitSteps(input: readonly StepInput[] | undefined): { steps: string[]; notes: StepNote[] } {
  const steps: string[] = [];
  const notes: StepNote[] = [];
  for (const s of input ?? []) {
    const action = typeof s === "string" ? clip(s, STEP_LIMITS.text) : clip(s.action, STEP_LIMITS.text);
    if (!action) continue;
    steps.push(action);
    notes.push(typeof s === "string" ? { expected: "", actual: "" } : { expected: clip(s.expected, STEP_LIMITS.text), actual: clip(s.actual, STEP_LIMITS.text) });
  }
  return { steps: steps.slice(0, STEP_LIMITS.count), notes: notes.some((n) => n.expected || n.actual) ? notes.slice(0, STEP_LIMITS.count) : [] };
}

/** The stored notes as a list: what is not an object with two strings is dropped, so a damaged value reads as "no notes". */
export function parseNotes(raw: unknown): StepNote[] {
  let v: unknown = raw;
  if (typeof raw === "string") { try { v = JSON.parse(raw); } catch { return []; } }
  if (!Array.isArray(v)) return [];
  return v.map((n) => ({ expected: typeof n?.expected === "string" ? n.expected : "", actual: typeof n?.actual === "string" ? n.actual : "" }));
}

/** One row per step for a screen: the notes are lined up by position, and a step without a note has empty ones. */
export function stepRows(steps: readonly string[], notes: readonly StepNote[] | undefined): StepRow[] {
  return steps.map((action, i) => ({ action, expected: notes?.[i]?.expected ?? "", actual: notes?.[i]?.actual ?? "" }));
}

/** The steps as the text a person compares in a diff ("what changed"). */
export function stepsText(steps: readonly string[], notes: readonly StepNote[] | undefined): string {
  return stepRows(steps, notes).map((r) => [r.action, r.expected && `expected: ${r.expected}`, r.actual && `actual: ${r.actual}`].filter(Boolean).join(" | ")).join("\n");
}

/** What a payload (a revision) holds: the field is left out when there is nothing in it, so the hash of a report without per-step text does not change. */
export const notesField = (notes: readonly StepNote[]): { stepNotes?: StepNote[] } => (notes.length ? { stepNotes: [...notes] } : {});
