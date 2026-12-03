import { useQuery } from "@tanstack/react-query";
import { Check, X } from "lucide-react";
import { api, formatDuration, type AutomatedSteps, type TestStep } from "../api";
import { StepsTable } from "./StepsTable";

/** The steps a test named itself with test.step, as a numbered list, nested steps indented. */
export function TestStepList({ steps, depth = 0 }: { steps: TestStep[]; depth?: number }) {
  return (
    <ol className="col" style={{ gap: 4, margin: 0, padding: 0, listStyle: "none", paddingLeft: depth ? 18 : 0 }}>
      {steps.map((s, i) => (
        <li key={i}>
          <div className="row" style={{ gap: 8 }}>
            {s.failed ? <X size={13} style={{ color: "var(--failed-fg)", flexShrink: 0 }} aria-label="failed" /> : <Check size={13} style={{ color: "var(--passed-fg)", flexShrink: 0 }} aria-label="passed" />}
            <span className="grow">{depth === 0 ? `${i + 1}. ` : ""}{s.title}</span>
            <span className="faint tabular" style={{ fontSize: "var(--fs-sm)" }}>{formatDuration(s.durationMs)}</span>
          </div>
          {s.steps?.length ? <TestStepList steps={s.steps} depth={depth + 1} /> : null}
        </li>
      ))}
    </ol>
  );
}

/** What an automated test does: its own steps from the latest result that had any, else the steps of the case it is linked to. */
export function AutomatedTestSteps({ testId }: { testId: number }) {
  const { data } = useQuery({ queryKey: ["automated-steps", testId], queryFn: () => api.get<AutomatedSteps>(`/api/automated/${testId}/steps`) });
  if (!data) return <span className="muted">Loading…</span>;
  if (data.steps.length) return <TestStepList steps={data.steps} />;
  if (data.caseSteps.length) {
    return (
      <div className="col" style={{ gap: 6 }}>
        <span className="faint">The test names no steps itself. These are the steps of the case it is linked to.</span>
        <StepsTable rows={data.caseSteps.map((c) => ({ ...c, actual: "" }))} />
      </div>
    );
  }
  return <span className="muted">No steps. The test does not use <code className="inline">test.step</code> and is not linked to a case.</span>;
}
