import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { Button } from "./Button";

/**
 * The steps of a bug, in the same table as the steps of a test case (the `.steps` styles), with a column for what actually happened. A test case needs only what is expected,
 * because that is what it is tested against; a bug says, per step, what was expected and what happened.
 */
export interface StepRow { action: string; expected: string; actual: string }

const HEAD = ["Action", "Expected", "Actual"];

/** Read only. A column nobody wrote anything in is left out, so an old bug with plain steps shows just its actions. */
export function StepsTable({ rows }: { rows: StepRow[] }) {
  const cols = [true, rows.some((r) => r.expected), rows.some((r) => r.actual)];
  const shown = cols.flatMap((on, i) => (on ? [i] : []));
  const key = (r: StepRow, i: number) => [r.action, r.expected, r.actual][i];
  return (
    <div className={`steps cols-${shown.length}`}>
      <div className="steps-head">
        <div />
        {shown.map((i) => <div key={i}>{HEAD[i]}</div>)}
      </div>
      {rows.map((r, n) => (
        <div className="step" key={n}>
          <div className="step-num">{n + 1}</div>
          {shown.map((i) => <div className="cell" key={i}>{key(r, i)}</div>)}
        </div>
      ))}
    </div>
  );
}

let seq = 0;
/** A row with an id of its own, so that a list that changes keeps the right text in the right row. */
export type EditRow = StepRow & { uid: string };
export const editRows = (rows: StepRow[]): EditRow[] => rows.map((r) => ({ ...r, uid: `s${++seq}` }));
export const newEditRow = (): EditRow => ({ action: "", expected: "", actual: "", uid: `s${++seq}` });

/** What to send: the rows that have an action, as steps. A step with no expected or actual text goes as a plain action. */
export const stepsBody = (rows: StepRow[]) =>
  rows.filter((r) => r.action.trim()).map((r) => (r.expected.trim() || r.actual.trim() ? { action: r.action.trim(), expected: r.expected.trim(), actual: r.actual.trim() } : r.action.trim()));

/** Edit: one row per step with three text fields, and the same move and delete buttons a test case has. */
export function StepsEditor({ rows, onChange }: { rows: EditRow[]; onChange: (rows: EditRow[]) => void }) {
  const set = (i: number, patch: Partial<StepRow>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const move = (i: number, d: number) => { const next = [...rows]; [next[i], next[i + d]] = [next[i + d], next[i]]; onChange(next); };
  return (
    <div>
      {rows.length > 0 && (
        <div className="steps cols-3">
          <div className="steps-head">
            <div />
            {HEAD.map((h) => <div key={h}>{h}</div>)}
          </div>
          {rows.map((r, i) => (
            <div className="step" key={r.uid}>
              <div className="step-num">{i + 1}</div>
              <textarea rows={1} value={r.action} placeholder="Do something…" onChange={(e) => set(i, { action: e.target.value })} aria-label={`Step ${i + 1} action`} />
              <textarea rows={1} value={r.expected} placeholder="Expect…" onChange={(e) => set(i, { expected: e.target.value })} aria-label={`Step ${i + 1} expected result`} />
              <textarea rows={1} value={r.actual} placeholder="What happened…" onChange={(e) => set(i, { actual: e.target.value })} aria-label={`Step ${i + 1} actual result`} />
              <div className="step-actions">
                <Button needs="tester" variant="ghost" size="sm" icon onClick={() => move(i, -1)} disabled={i === 0} aria-label="Move up"><ArrowUp size={12} /></Button>
                <Button needs="tester" variant="ghost" size="sm" icon onClick={() => move(i, 1)} disabled={i === rows.length - 1} aria-label="Move down"><ArrowDown size={12} /></Button>
                <Button needs="tester" variant="danger" size="sm" icon onClick={() => onChange(rows.filter((_, j) => j !== i))} aria-label="Delete step"><Trash2 size={12} /></Button>
              </div>
            </div>
          ))}
        </div>
      )}
      <Button needs="tester" variant="ghost" size="sm" style={{ marginTop: 8 }} onClick={() => onChange([...rows, newEditRow()])}><Plus size={13} /> Add step</Button>
    </div>
  );
}
