import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Link, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, BookOpenCheck, Bot, ClipboardList, Copy, Link2, Check, ChevronsUpDown, CircleDot, Folder, Lightbulb, ListChecks, Loader2, Plus, Trash2, X, TriangleAlert } from "lucide-react";
import { api, timeAgo, type CaseDetail, type Priority, type Requirement, type Suite } from "../api";
import { ConfirmModal, FrameworkBadge, Modal, PriorityIcon, PRIORITY_LABEL, StatusIcon, useToast } from "../components/ui";
import { Button } from "../components/Button";
import { DetailBody, DetailHeader } from "../components/DetailPane";
import { EditScope, useCan } from "../components/Access";
import { AGENT_PROPOSED_TAG, isUnreviewedAgentDraft } from "../casePick";
import { AutomationSuggestions } from "./AutomationSuggestions";
import { AutomatedTestSteps } from "../components/TestSteps";
import { useTemplates } from "./Templates";

interface DraftStep { uid: string; id?: number; action: string; expected: string }
interface Draft {
  title: string;
  description: string;
  preconditions: string;
  priority: Priority;
  status: CaseDetail["status"];
  suiteId: number | null;
  tags: string[];
  steps: DraftStep[];
}

let uidSeq = 0;
const uid = () => `s${++uidSeq}`;
const autoSize = { fieldSizing: "content" } as CSSProperties;

const toDraft = (c: CaseDetail): Draft => ({
  title: c.title,
  description: c.description,
  preconditions: c.preconditions,
  priority: c.priority,
  status: c.status,
  suiteId: c.suite_id,
  tags: c.tags,
  steps: c.steps.map((s) => ({ uid: uid(), id: s.id, action: s.action, expected: s.expected })),
});

/** Autosaving case editor. Saves are serialised so newly created steps get their ids before the next save. */
export function CaseEditor({ caseId, suites, onClose, onDeleted, onDuplicated }: { caseId: number; suites: Suite[]; onClose: () => void; onDeleted: () => void; onDuplicated?: (id: number) => void }) {
  const { pid } = useParams();
  const qc = useQueryClient();
  const toast = useToast();
  const { data } = useQuery({ queryKey: ["case", caseId], queryFn: () => api.get<CaseDetail>(`/api/cases/${caseId}`) });

  const [linkingReqs, setLinkingReqs] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [draft, setDraftState] = useState<Draft | null>(null);
  const draftRef = useRef<Draft | null>(null);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const dirty = useRef(false);
  const focusStep = useRef<string | null>(null);

  const setDraft = (d: Draft) => {
    draftRef.current = d;
    setDraftState(d);
  };

  useEffect(() => {
    if (data && !draftRef.current) setDraft(toDraft(data));
  }, [data]);

  const doSave = async () => {
    const snapshot = draftRef.current;
    if (!snapshot || !dirty.current) return;
    dirty.current = false;
    setSaveState("saving");
    try {
      const saved = await api.patch<CaseDetail>(`/api/cases/${caseId}`, {
        title: snapshot.title.trim() || "Untitled case",
        description: snapshot.description,
        preconditions: snapshot.preconditions,
        priority: snapshot.priority,
        status: snapshot.status,
        suiteId: snapshot.suiteId,
        tags: snapshot.tags,
        steps: snapshot.steps.map(({ id, action, expected }) => ({ id, action, expected })),
      });
      // Give newly inserted steps their server ids (matched by position in the snapshot).
      const idByUid = new Map(snapshot.steps.map((s, i) => [s.uid, saved.steps[i]?.id]));
      const cur = draftRef.current!;
      setDraft({ ...cur, steps: cur.steps.map((s) => (s.id ? s : { ...s, id: idByUid.get(s.uid) })) });
      qc.setQueryData(["case", caseId], saved);
      qc.invalidateQueries({ queryKey: ["cases", pid] });
      qc.invalidateQueries({ queryKey: ["suites", pid] });
      setSaveState(dirty.current ? "saving" : "saved");
    } catch (e) {
      dirty.current = true;
      setSaveState("error");
      toast("error", `Couldn't save: ${(e as Error).message}`);
    }
  };

  const flushRef = useRef(() => {});
  flushRef.current = () => {
    clearTimeout(timer.current);
    queue.current = queue.current.then(doSave);
  };

  const update = (patch: Partial<Draft>, immediate = false) => {
    if (!draftRef.current) return;
    setDraft({ ...draftRef.current, ...patch });
    dirty.current = true;
    setSaveState("saving");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => flushRef.current(), immediate ? 0 : 600);
  };

  // Save whatever is pending when the panel closes or switches case.
  useEffect(() => () => flushRef.current(), []);

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector(".overlay")) {
        (document.activeElement as HTMLElement | null)?.blur();
        onCloseRef.current();
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "s") {
        e.preventDefault();
        flushRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Focus a newly added step once it has rendered.
  useEffect(() => {
    if (!focusStep.current) return;
    document.querySelector<HTMLTextAreaElement>(`[data-step="${focusStep.current}"]`)?.focus();
    focusStep.current = null;
  }, [draft?.steps.length]);

  if (!data || !draft) {
    return (
      <div className="row muted" style={{ padding: 24 }}>
        <Loader2 size={14} className="spin" /> Loading…
      </div>
    );
  }

  const setStep = (i: number, patch: Partial<DraftStep>) => update({ steps: draft.steps.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  const moveStep = (i: number, dir: -1 | 1) => {
    const steps = [...draft.steps];
    const j = i + dir;
    if (j < 0 || j >= steps.length) return;
    [steps[i], steps[j]] = [steps[j], steps[i]];
    update({ steps }, true);
  };
  const addStep = () => {
    const step = { uid: uid(), action: "", expected: "" };
    focusStep.current = step.uid;
    update({ steps: [...draft.steps, step] }, true);
  };

  const remove = async () => {
    clearTimeout(timer.current);
    dirty.current = false;
    try {
      await api.post(`/api/projects/${pid}/cases/delete`, { ids: [caseId] });
    } catch (e) {
      toast("error", (e as Error).message);
      setConfirming(false);
      return;
    }
    for (const k of ["cases", "suites", "projects", "requirements", "automated", "dashboard"]) qc.invalidateQueries({ queryKey: [k] });
    toast("success", `Deleted ${data.project_key}-${data.number}`);
    onDeleted();
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", minHeight: "100%" }}>
      <DetailHeader
        id={<span className="mono muted">{data.project_key}-{data.number}</span>}
        status={<span className="faint" style={{ fontSize: "var(--fs-sm)", display: "inline-flex", alignItems: "center", gap: 4 }}>
          {saveState === "saving" && <><Loader2 size={12} className="spin" /> Saving</>}
          {saveState === "saved" && <><Check size={12} /> Saved</>}
          {saveState === "error" && <span style={{ color: "var(--failed-fg)" }}>Not saved</span>}
        </span>}
        actions={<>
        <Button needs="tester" variant="ghost" size="sm" icon
          title="Duplicate as a draft"
          aria-label="Duplicate case"
          onClick={async () => {
            try {
              const copy = await api.post<CaseDetail>(`/api/cases/${caseId}/duplicate`);
              for (const k of ["cases", "suites", "projects"]) qc.invalidateQueries({ queryKey: [k] });
              toast("success", `Created ${copy.project_key}-${copy.number} as a draft copy`);
              onDuplicated?.(copy.id);
            } catch (e) {
              toast("error", (e as Error).message);
            }
          }}
        >
          <Copy size={14} />
        </Button>
        <Button needs="tester" variant="danger" size="sm" icon onClick={() => setConfirming(true)} title="Delete case" aria-label="Delete case">
          <Trash2 size={14} />
        </Button>
        </>}
        onClose={onClose}
      />

      <DetailBody>
        <EditScope>
        <textarea
          className="bare title-input"
          rows={1}
          value={draft.title}
          placeholder="Case title"
          onChange={(e) => update({ title: e.target.value.replace(/\n/g, " ") })}
          aria-label="Title"
        />

        <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
          <label className="pill" title="Folder">
            <Folder size={13} />
            {suites.find((s) => s.id === draft.suiteId)?.name ?? "No folder"}
            <select value={draft.suiteId ?? ""} onChange={(e) => update({ suiteId: e.target.value ? Number(e.target.value) : null }, true)} aria-label="Folder">
              <option value="">No folder</option>
              {suites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
          <label className="pill" title="Priority">
            <PriorityIcon priority={draft.priority} />
            {PRIORITY_LABEL[draft.priority]}
            <select value={draft.priority} onChange={(e) => update({ priority: e.target.value as Priority }, true)} aria-label="Priority">
              {(["critical", "high", "medium", "low"] as const).map((p) => <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>)}
            </select>
          </label>
          {!isUnreviewedAgentDraft(draft) && <label className="pill" title="Status">
            <CircleDot size={13} style={{ color: draft.status === "ready" ? "var(--passed-fg)" : draft.status === "draft" ? "var(--text-3)" : "var(--failed-fg)" }} />
            {draft.status[0].toUpperCase() + draft.status.slice(1)}
            <ChevronsUpDown size={11} className="faint" />
            <select value={draft.status} onChange={(e) => update({ status: e.target.value as Draft["status"] }, true)} aria-label="Status">
              <option value="draft">Draft</option>
              <option value="ready">Ready</option>
              <option value="deprecated">Deprecated</option>
            </select>
          </label>}
          {data.proposal && <span className="chip" title="Made from an AI suggestion by a test agent"><Lightbulb size={11} aria-hidden="true" /> AI suggestion</span>}
          <TagInput tags={draft.tags} onChange={(tags) => update({ tags }, true)} />
        </div>

        {(data.planItem || data.proposal) && (
          <div className="origin" role="status">
            {data.planItem && (
              <div className="origin-row" data-plan-item={data.planItem.sourceId}>
                <ListChecks size={13} aria-hidden="true" />
                <span>Planned in <Link to={`/p/${pid}/test-plan?audit=${data.planItem.auditId}`} title={data.planItem.auditTitle}><span className="mono">{data.planItem.sourceId}</span> · {data.planItem.title}</Link> <span className="faint">({data.planItem.status === "proposed" ? "not reviewed yet" : data.planItem.status})</span></span>
              </div>
            )}
            {data.proposal && (
              <div className="origin-row">
                <Lightbulb size={13} aria-hidden="true" />
                <span className="grow">
                  Made from an agent suggestion{data.created_by ? ` by ${data.created_by}` : ""}.
                  {draft.status === "draft" && " This is a draft until you mark it ready."}
                </span>
                {draft.status === "draft" && <Button needs="tester" variant="primary" size="sm" onClick={() => update({ status: "ready" }, true)}>Mark ready</Button>}
              </div>
            )}
          </div>
        )}

        <section>
          <div className="section-label">Description</div>
          <textarea
            className="bare"
            style={{ minHeight: 44, ...autoSize }}
            value={draft.description}
            placeholder="What does this case verify?"
            onChange={(e) => update({ description: e.target.value })}
            aria-label="Description"
          />
        </section>

        <section>
          <div className="section-label">Preconditions</div>
          <textarea
            className="bare"
            style={{ minHeight: 22, ...autoSize }}
            value={draft.preconditions}
            placeholder="Setup or data needed before step 1"
            onChange={(e) => update({ preconditions: e.target.value })}
            aria-label="Preconditions"
          />
        </section>

        <section>
          <div className="section-label">
            Steps <span className="faint">{draft.steps.length}</span>
          </div>
          {draft.steps.length > 0 && (
            <div className="steps">
              <div className="steps-head">
                <div />
                <div>Action</div>
                <div style={{ borderLeft: "1px solid var(--border)" }}>Expected result</div>
              </div>
              {draft.steps.map((s, i) => (
                <div className="step" key={s.uid}>
                  <div className="step-num">{i + 1}</div>
                  <textarea
                    data-step={s.uid}
                    rows={1}
                    value={s.action}
                    placeholder="Do something…"
                    onChange={(e) => setStep(i, { action: e.target.value })}
                    aria-label={`Step ${i + 1} action`}
                  />
                  <textarea
                    rows={1}
                    value={s.expected}
                    placeholder="Expect…"
                    onChange={(e) => setStep(i, { expected: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                        e.preventDefault();
                        addStep();
                      }
                    }}
                    aria-label={`Step ${i + 1} expected result`}
                  />
                  <div className="step-actions">
                    <Button needs="tester" variant="ghost" size="sm" icon onClick={() => moveStep(i, -1)} disabled={i === 0} aria-label="Move up"><ArrowUp size={12} /></Button>
                    <Button needs="tester" variant="ghost" size="sm" icon onClick={() => moveStep(i, 1)} disabled={i === draft.steps.length - 1} aria-label="Move down"><ArrowDown size={12} /></Button>
                    <Button needs="tester" variant="danger" size="sm" icon onClick={() => update({ steps: draft.steps.filter((_, j) => j !== i) }, true)} aria-label="Delete step"><Trash2 size={12} /></Button>
                  </div>
                </div>
              ))}
            </div>
          )}
          <Button needs="tester" variant="ghost" size="sm" style={{ marginTop: 8 }} onClick={addStep}>
            <Plus size={13} /> Add step {draft.steps.length > 0 && <span className="kbd">⌘↵</span>}
          </Button>
        </section>

        <section>
          <div className="section-label">
            <BookOpenCheck size={13} /> Requirements <span className="faint">{data.requirements.length}</span>
          </div>
          <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
            {data.requirements.length === 0 && <span className="muted" style={{ fontSize: "var(--fs-md)" }}>Not linked to a requirement.</span>}
            {data.requirements.map((r) => (
              <Link key={r.id} to={`/p/${pid}/requirements?req=${r.id}`} className="chip" title={r.review_needed ? `${r.title} (reworded, review needed)` : r.title} style={{ textDecoration: r.status === "deprecated" ? "line-through" : undefined, borderColor: r.review_needed ? "var(--blocked)" : undefined }}>
                {r.review_needed && <TriangleAlert size={11} aria-hidden="true" style={{ color: "var(--blocked-fg)" }} />}REQ-{r.number} <span className="truncate" style={{ maxWidth: 200 }}>{r.title}</span>
              </Link>
            ))}
            <Button needs="tester" variant="ghost" size="sm" onClick={() => setLinkingReqs(true)}><Link2 size={13} /> Link</Button>
          </div>
          {data.requirements.filter((r) => r.review_needed).map((r) => (
            <div key={r.id} className="row" style={{ marginTop: 8, fontSize: "var(--fs-md)", color: "var(--blocked-fg)" }}>
              <span className="grow">REQ-{r.number} was reworded after this case was linked. Check the case still fits.</span>
              <Button needs="tester" size="sm" onClick={async () => {
                await api.post(`/api/requirements/${r.id}/review`, { caseIds: [caseId] });
                for (const k of ["case", "requirements", "requirement"]) qc.invalidateQueries({ queryKey: [k] });
              }}>Still correct</Button>
            </div>
          ))}
        </section>

        <InSuites caseId={caseId} />

        <section>
          <div className="section-label">
            <Bot size={13} /> Automation <span className="faint">{data.automated.length}</span>
          </div>
          {data.automated.length === 0 ? (
            <div className="muted" style={{ fontSize: "var(--fs-md)" }}>
              Not automated. Put <code className="inline">@{data.project_key}-{data.number}</code> in a test title, or link a test from{" "}
              <Link to={`/p/${pid}/cases?view=tests`} style={{ color: "var(--accent-text)" }}>Tests without a case</Link>.
            </div>
          ) : (
            <div className="card">
              {data.automated.map((a) => (
                <div key={a.id} style={{ borderBottom: "1px solid var(--border)" }}>
                  <div className="row" style={{ padding: "8px 12px" }}>
                    <StatusIcon status={a.last_status} />
                    <span className="truncate grow" title={a.full_name}>{a.title}</span>
                    <span className="faint truncate mono" style={{ maxWidth: 220 }} title="The spec file">{a.file}</span>
                  </div>
                  <details style={{ padding: "0 12px 8px 36px" }}>
                    <summary className="muted" style={{ cursor: "pointer", fontSize: "var(--fs-md)" }}>Steps</summary>
                    <div style={{ marginTop: 6 }}><AutomatedTestSteps testId={a.id} /></div>
                  </details>
                </div>
              ))}
            </div>
          )}
        </section>

        {data.automated.length === 0 && <AutomationSuggestions pid={pid ?? ""} scope={{ kind: "case", caseId }} itemStatus={data.status} />}

        <section>
          <div className="section-label">History</div>
          {data.history.length === 0 ? (
            <div className="muted" style={{ fontSize: "var(--fs-md)" }}>Not executed yet.</div>
          ) : (
            <div className="col" style={{ gap: 0 }}>
              {data.history.map((h) => (
                <Link key={h.id} to={`/p/${pid}/runs/${h.run_id}`} className="row" style={{ height: 30, color: "var(--text-2)" }}>
                  <StatusIcon status={h.status} flaky={!!h.flaky} />
                  {h.kind === "automated" ? <Bot size={13} className="faint" /> : null}
                  <span className="truncate grow">{h.run_title}</span>
                  <span className="faint" style={{ fontSize: "var(--fs-sm)" }}>{timeAgo(h.executed_at ?? h.started_at)}</span>
                </Link>
              ))}
            </div>
          )}
        </section>
        </EditScope>
      </DetailBody>
      {confirming && (
        <ConfirmModal title={`Delete ${data.project_key}-${data.number}?`} confirmLabel="Delete case" onConfirm={remove} onClose={() => setConfirming(false)}>
          <p style={{ margin: 0 }}><strong>{data.title}</strong></p>
          <ul className="muted" style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 4 }}>
            <li>Its steps and links to requirements and run templates are removed.</li>
            <li>Results already recorded in past runs are kept, but lose their link to this case.</li>
            <li>Automated tests linked to it become unlinked.</li>
            <li>This cannot be undone.</li>
          </ul>
        </ConfirmModal>
      )}
      {linkingReqs && <LinkRequirementsModal caseId={caseId} projectId={Number(pid)} current={data.requirements.map((r) => r.id)} onClose={() => setLinkingReqs(false)} />}
    </div>
  );
}

/** Pick the requirements a case covers. Saved as a whole list, like the link editor on the requirement side. */
function LinkRequirementsModal({ caseId, projectId, current, onClose }: { caseId: number; projectId: number; current: number[]; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { data: reqs = [] } = useQuery({ queryKey: ["requirements", String(projectId)], queryFn: () => api.get<Requirement[]>(`/api/projects/${projectId}/requirements`) });
  const [selected, setSelected] = useState(new Set(current));
  const [saving, setSaving] = useState(false);
  const toggle = (id: number) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const save = async () => {
    setSaving(true);
    try {
      await api.put(`/api/cases/${caseId}/requirements`, { requirementIds: [...selected] });
      for (const k of ["case", "cases", "requirements", "requirement", "dashboard"]) qc.invalidateQueries({ queryKey: [k] });
      onClose();
    } catch (e) {
      toast("error", (e as Error).message);
      setSaving(false);
    }
  };
  return (
    <Modal title="Link requirements" onClose={onClose} width={520} footer={<Button needs="tester" variant="primary" disabled={saving} onClick={save}>Save {selected.size} linked</Button>}>
      {reqs.length === 0 ? (
        <div className="muted">No requirements yet. Add some on the Requirements page first.</div>
      ) : (
        <div className="card" style={{ maxHeight: 340, overflow: "auto" }}>
          {reqs.filter((r) => r.status !== "deprecated" || selected.has(r.id)).map((r) => (
            <label key={r.id} className="list-row" style={{ height: 32, padding: "0 12px" }}>
              <input type="checkbox" className="checkbox" checked={selected.has(r.id)} onChange={() => toggle(r.id)} />
              <PriorityIcon priority={r.priority} />
              <span className="mono muted key-col">REQ-{r.number}</span>
              <span className="title">{r.title}</span>
            </label>
          ))}
        </div>
      )}
    </Modal>
  );
}

function TagInput({ tags, onChange }: { tags: string[]; onChange: (t: string[]) => void }) {
  const [value, setValue] = useState("");
  const add = () => {
    const t = value.trim().replace(/,$/, "");
    if (t && !tags.includes(t)) onChange([...tags, t]);
    setValue("");
  };
  return (
    <div className="row" style={{ gap: 4, flexWrap: "wrap" }}>
      {tags.map((t) => (
        <span key={t} className="chip">
          {t}
          {t !== AGENT_PROPOSED_TAG && ( // it is a mark the agent sets, not a label a person can take off
            <button className="bare" style={{ width: "auto", cursor: "pointer", display: "grid" }} onClick={() => onChange(tags.filter((x) => x !== t))} aria-label={`Remove tag ${t}`}>
              <X size={10} />
            </button>
          )}
        </span>
      ))}
      <input
        className="bare"
        style={{ width: 90, height: 26, fontSize: "var(--fs-md)" }}
        value={value}
        placeholder="+ Add tag"
        onChange={(e) => setValue(e.target.value)}
        onBlur={add}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === ",") {
            e.preventDefault();
            add();
          } else if (e.key === "Backspace" && !value && tags.length) {
            onChange(tags.slice(0, -1));
          }
        }}
        aria-label="Add tag"
      />
    </div>
  );
}

/** The suites (saved lists to run) this case is in. A case is in one folder but can be in any number of suites. */
function InSuites({ caseId }: { caseId: number }) {
  const { pid } = useParams();
  const qc = useQueryClient();
  const toast = useToast();
  const { data: templates = [] } = useTemplates();
  const mine = templates.filter((t) => t.caseIds.includes(caseId));
  const others = templates.filter((t) => !t.caseIds.includes(caseId));
  const done = () => { for (const k of ["templates", "runs"]) qc.invalidateQueries({ queryKey: [k] }); };
  const add = useMutation({ mutationFn: (id: number) => api.post(`/api/templates/${id}/cases`, { caseIds: [caseId] }), onSuccess: done, onError: (e: Error) => toast("error", e.message) });
  const remove = useMutation({ mutationFn: (id: number) => api.del(`/api/templates/${id}/cases/${caseId}`), onSuccess: done, onError: (e: Error) => toast("error", e.message) });
  if (templates.length === 0) return null;
  return (
    <section>
      <div className="section-label"><ClipboardList size={13} /> In suites <span className="faint">{mine.length}</span></div>
      <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
        {mine.length === 0 && <span className="muted">Not in a suite.</span>}
        {mine.map((t) => (
          <span key={t.id} className="chip">
            <Link to={`/p/${pid}/cases?suiteRun=${t.id}`} title="Show the cases of this suite">{t.name}</Link>
            <EditScope>
              <button className="btn ghost icon" style={{ width: 16, height: 16 }} aria-label={`Take this case out of ${t.name}`} title="Take it out of this suite" onClick={() => remove.mutate(t.id)}><X size={11} /></button>
            </EditScope>
          </span>
        ))}
        {others.length > 0 && (
          <EditScope>
            <select className="select" style={{ width: 150, height: 26 }} value="" aria-label="Add to suite" onChange={(e) => e.target.value && add.mutate(Number(e.target.value))}>
              <option value="">Add to suite…</option>
              {others.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </EditScope>
        )}
      </div>
    </section>
  );
}
