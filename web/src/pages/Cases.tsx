import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, BookOpenCheck, ClipboardList, Copy, Folder, FolderOpen, Inbox, Lightbulb, ListChecks, MoreHorizontal, Pencil, Play, Plus, Search, Trash2, X } from "lucide-react";
import { api, orderSuites, parseDate, type AutomatedTest, type BackupInfo, type CaseDetail, type CaseSummary, type Project, type RequirementDetail, type Suite } from "../api";
import { UnlinkedTestsPage } from "./UnlinkedTests";
import { ConfirmModal, Empty, Kbd, Modal, PriorityIcon, StatusIcon, rowActivation, useConfirm, useHotkeys, useToast, ListSkeleton } from "../components/ui";
import { Button } from "../components/Button";
import { useCan } from "../components/Access";
import { AutomationChip, Badge } from "../components/Badge";
import { FilterChip } from "../components/FilterChip";
import { caseCounts, filterCases, type CaseTab } from "../caseFilter";
import { automationOf } from "../automation";
import { casesInFolder, folderScope } from "../folders";
import { CaseEditor } from "./CaseEditor";
import { DetailPane } from "../components/DetailPane";
import { NewRunModal } from "./Runs";
import { FolderToSuiteModal, TemplateModal, useTemplates } from "./Templates";

// Words: the tree on this page is made of FOLDERS (the table and the routes are still called suites). A SUITE is a runnable group of cases: see Runs, Suites.
import { LinkToRequirementModal } from "./Requirements";

type Filter = CaseTab;
const NEW_CASE_WINDOW_DAYS = 7; // the same window as the server (server/newcases.ts)

/** "Created 3 Nov (2 days ago)": says when, so the New chip explains itself. */
function createdText(createdAt: string | undefined): string {
  const d = parseDate(createdAt);
  if (!d) return "New";
  const days = Math.floor((Date.now() - d.getTime()) / 86400000);
  const ago = days <= 0 ? "today" : days === 1 ? "1 day ago" : `${days} days ago`;
  return `Created ${d.toLocaleDateString(undefined, { day: "numeric", month: "short" })} (${ago}). New for ${NEW_CASE_WINDOW_DAYS} days after it is created.`;
}

/** The page of Test cases: the cases, or (?view=tests) the automated tests that no case owns yet. */
export function CasesPage() {
  const [params] = useSearchParams();
  return params.get("view") === "tests" ? <UnlinkedTestsPage /> : <CasesList />;
}

function CasesList() {
  const canEdit = useCan("tester");
  const confirm = useConfirm();
  const { pid } = useParams();
  const projectId = Number(pid);
  const qc = useQueryClient();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const selectedId = params.get("case") ? Number(params.get("case")) : null;
  // With the editor open the list gets narrow, so drop secondary metadata.
  const compact = selectedId != null;
  const suiteParam = params.get("suite");
  const suiteFilter: number | "none" | null = suiteParam === "none" ? "none" : suiteParam ? Number(suiteParam) : null;

  const { data: projects } = useQuery({ queryKey: ["projects"], queryFn: () => api.get<Project[]>("/api/projects") });
  const project = projects?.find((p) => p.id === projectId);
  const { data: suites = [] } = useQuery({ queryKey: ["suites", pid], queryFn: () => api.get<Suite[]>(`/api/projects/${pid}/suites`) });
  const { data: cases, isLoading } = useQuery({ queryKey: ["cases", pid], queryFn: () => api.get<CaseSummary[]>(`/api/projects/${pid}/cases`) });

  const { data: automatedTests } = useQuery({ queryKey: ["automated", pid], queryFn: () => api.get<AutomatedTest[]>(`/api/projects/${pid}/automated`) });
  const testsWithoutCase = automatedTests?.filter((t) => !t.case_id).length ?? 0;
  const { data: templates = [] } = useTemplates();
  const suiteRunId = params.get("suiteRun") ? Number(params.get("suiteRun")) : null;
  const activeSuite = templates.find((t) => t.id === suiteRunId) ?? null; // a suite: a saved list of cases to run (a folder only says where a case lives)
  const [suiteModal2, setSuiteModal2] = useState<"new" | "edit" | null>(null);
  const [suiteRun, setSuiteRun] = useState(false);
  const [search, setSearch] = useState("");
  // The dashboard tiles link here with ?filter=failing, ?filter=manual and so on.
  const [filter, setFilter] = useState<Filter>(() => {
    const f = params.get("filter");
    return f === "manual" || f === "automated" || f === "failing" || f === "unlinked" ? f : "all";
  });
  // Two switches that combine with the tab, with each other and with the search.
  const [onlyNew, setOnlyNew] = useState(false);
  // On when the page was opened from the old Agent proposals address (?drafts=1): the cases an agent made that nobody has marked ready.
  const [onlyAgentDraft, setOnlyAgentDraft] = useState(() => params.get("drafts") === "1");
  const [checked, setChecked] = useState<Set<number>>(new Set());
  const [focus, setFocus] = useState(0);
  const newFor = params.get("newFor") ? Number(params.get("newFor")) : null;
  const [newCase, setNewCase] = useState(newFor != null);
  const [dragId, setDragId] = useState<number | null>(null);
  const [drop, setDrop] = useState<{ id: number | "end" | "none"; zone: "before" | "after" | "into" } | null>(null);
  const [caseDrag, setCaseDrag] = useState<number[] | null>(null);
  const [bulkModal, setBulkModal] = useState(false);
  const [deleteModal, setDeleteModal] = useState(false);
  const { data: backupInfo } = useQuery({ queryKey: ["backup-info"], queryFn: () => api.get<BackupInfo>("/api/backup/info"), staleTime: 60_000 });
  const moveCases = useMutation({
    mutationFn: (v: { ids: number[]; suiteId: number | null }) => api.post<{ updated: number }>(`/api/projects/${pid}/cases/bulk`, v),
    onSuccess: (r, v) => {
      qc.invalidateQueries({ queryKey: ["cases", pid] });
      qc.invalidateQueries({ queryKey: ["suites", pid] });
      qc.invalidateQueries({ queryKey: ["case"] });
      toast("success", `Moved ${r.updated} ${r.updated === 1 ? "case" : "cases"} to ${v.suiteId == null ? "No folder" : suites.find((s) => s.id === v.suiteId)?.name ?? "the folder"}`);
    },
    onError: (e: Error) => toast("error", e.message),
  });
  const dropCases = (suiteId: number | null) => {
    const ids = caseDrag;
    setCaseDrag(null);
    setDrop(null);
    if (ids?.length) moveCases.mutate({ ids, suiteId });
  };
  const duplicate = useMutation({
    mutationFn: async (ids: number[]) => {
      const made: CaseDetail[] = [];
      for (const id of ids) made.push(await api.post<CaseDetail>(`/api/cases/${id}/duplicate`));
      return made;
    },
    onSuccess: (made) => {
      qc.invalidateQueries({ queryKey: ["cases", pid] });
      qc.invalidateQueries({ queryKey: ["suites", pid] });
      qc.invalidateQueries({ queryKey: ["projects"] });
      setChecked(new Set());
      toast("success", made.length === 1 ? `Created ${made[0].project_key}-${made[0].number} as a draft copy` : `Created ${made.length} draft copies`);
      if (made.length === 1) select(made[0].id);
    },
    onError: (e: Error) => toast("error", e.message),
  });
  const moveSuite = useMutation({
    mutationFn: (v: { id: number; parentId: number | null; beforeId: number | null }) => api.post(`/api/suites/${v.id}/move`, { parentId: v.parentId, beforeId: v.beforeId }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["suites", pid] });
      qc.invalidateQueries({ queryKey: ["cases", pid] });
    },
    onError: (e: Error) => toast("error", e.message),
  });
  const [suiteModal, setSuiteModal] = useState<{ suite?: Suite; parentId?: number | null } | null>(null);
  const [runModal, setRunModal] = useState(false);
  const [templateModal, setTemplateModal] = useState(false);
  /** The folder to start a run from, and the folder to save as a suite (both from the folder's menu). */
  const [folderRun, setFolderRun] = useState<Suite | null>(null);
  const [folderToSuite, setFolderToSuite] = useState<Suite | null>(null);
  const [linkModal, setLinkModal] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const setParam = (k: string, v: string | null) =>
    setParams((p) => {
      const n = new URLSearchParams(p);
      if (v == null) n.delete(k);
      else n.set(k, v);
      return n;
    }, { replace: true });
  const select = (id: number | null) => setParam("case", id == null ? null : String(id));

  // Folder ids in the selected subtree.
  const suiteScope = useMemo(() => (typeof suiteFilter === "number" ? folderScope(suites, suiteFilter) : null), [suiteFilter, suites]);

  const visible = useMemo(() => {
    const inSuite = (cases ?? []).filter((c) => {
      if (suiteFilter === "none" && c.suite_id != null) return false;
      if (suiteScope && !suiteScope.has(c.suite_id ?? -1)) return false;
      return true;
    });
    return filterCases(inSuite, { tab: filter, onlyNew, onlyAgentDraft, inSuite: activeSuite ? new Set(activeSuite.caseIds) : null, search, projectKey: project?.key });
  }, [cases, search, filter, onlyNew, onlyAgentDraft, suiteFilter, suiteScope, activeSuite, project?.key]);

  // Group by folder in tree order, with "No folder" last.
  const groups = useMemo(() => {
    const order = new Map(orderSuites(suites).map((s, i) => [s.id, i]));
    const map = new Map<number | null, CaseSummary[]>();
    for (const c of visible) {
      if (!map.has(c.suite_id)) map.set(c.suite_id, []);
      map.get(c.suite_id)!.push(c);
    }
    return [...map.entries()]
      .sort(([a], [b]) => (a == null ? 1 : b == null ? -1 : (order.get(a) ?? 0) - (order.get(b) ?? 0)))
      .map(([id, items]) => ({ id, name: id == null ? "No folder" : suites.find((s) => s.id === id)?.name ?? "Unknown", items }));
  }, [visible, suites]);
  const flat = useMemo(() => groups.flatMap((g) => g.items), [groups]);

  useEffect(() => setFocus((f) => Math.min(f, Math.max(0, flat.length - 1))), [flat.length]);
  // Opened with a case selected (from a proposal, a link or a reload): put the list focus on that row once, so it is scrolled into view next to the open editor.
  const focusedFor = useRef<number | null>(null);
  useEffect(() => {
    if (selectedId == null || focusedFor.current === selectedId) return;
    const idx = flat.findIndex((c) => c.id === selectedId);
    if (idx >= 0) { focusedFor.current = selectedId; setFocus(idx); }
  }, [selectedId, flat]);
  useEffect(() => {
    listRef.current?.querySelector(".list-row.focused")?.scrollIntoView({ block: "nearest" });
  }, [focus]);

  const toggle = (id: number) =>
    setChecked((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  useHotkeys({
    c: () => canEdit && setNewCase(true),
    "/": () => searchRef.current?.focus(),
    j: () => setFocus((f) => Math.min(f + 1, flat.length - 1)),
    k: () => setFocus((f) => Math.max(f - 1, 0)),
    ArrowDown: () => setFocus((f) => Math.min(f + 1, flat.length - 1)),
    ArrowUp: () => setFocus((f) => Math.max(f - 1, 0)),
    Enter: () => flat[focus] && select(flat[focus].id),
    o: () => flat[focus] && select(flat[focus].id),
    x: () => flat[focus] && toggle(flat[focus].id),
    r: () => canEdit && checked.size > 0 && setRunModal(true),
  });

  const deleteSuite = useMutation({
    mutationFn: (id: number) => api.del(`/api/suites/${id}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["suites", pid] });
      qc.invalidateQueries({ queryKey: ["cases", pid] });
      setParam("suite", null);
    },
    onError: (e: Error) => toast("error", e.message),
  });

  const counts = caseCounts(cases ?? []);
  const noSuiteCount = cases?.filter((c) => c.suite_id == null).length ?? 0;

  return (
    <div className="split has-tree">
      {/* Folder tree */}
      <div className="pane suite-pane" style={{ width: 220, flexShrink: 0, borderRight: "1px solid var(--border)", background: "var(--bg-panel)", position: "relative" }}>
        <div className="topbar" style={{ padding: "0 8px 0 16px" }}>
          <h2 style={{ fontSize: "var(--fs-md)", color: "var(--text-3)", fontWeight: 500 }}>Folders</h2>
          <span className="spacer" />
          <Button needs="tester" variant="ghost" size="sm" icon onClick={() => setSuiteModal({ parentId: null })} title="New folder" aria-label="New folder">
            <Plus size={14} />
          </Button>
        </div>
        <div className="tree">
          <button className={`tree-item${suiteFilter == null ? " active" : ""}`} onClick={() => setParam("suite", null)}>
            <ListChecks size={14} /> All cases <span className="count">{cases?.length ?? 0}</span>
          </button>
          <SuiteTree
            suites={suites}
            parentId={null}
            depth={0}
            active={suiteFilter}
            onSelect={(id) => setParam("suite", String(id))}
            onAdd={(parentId) => setSuiteModal({ parentId })}
            onEdit={(suite) => setSuiteModal({ suite })}
            onDelete={async (s) => (await confirm({ title: `Delete folder "${s.name}"?`, body: <p style={{ margin: 0 }}>Its subfolders go too. Cases are kept and moved to “No folder”. Suites are not affected.</p>, confirmLabel: "Delete folder" })) && deleteSuite.mutate(s.id)}
            onRun={setFolderRun}
            onSaveAsSuite={setFolderToSuite}
            dragId={dragId}
            setDragId={setDragId}
            drop={drop}
            setDrop={setDrop}
            onMove={(id, parentId, beforeId) => moveSuite.mutate({ id, parentId, beforeId })}
            caseDrag={caseDrag}
            onDropCases={dropCases}
          />
          {/* Dropping below the last folder moves it to the end of the top level. */}
          {dragId != null && (
            <div
              style={{ height: 24, borderRadius: 4, ...(drop?.id === "end" ? { boxShadow: "inset 0 2px 0 var(--accent)" } : {}) }}
              onDragOver={(e) => { e.preventDefault(); setDrop({ id: "end", zone: "after" }); }}
              onDrop={(e) => { e.preventDefault(); const id = dragId; setDragId(null); setDrop(null); if (canEdit && id != null) moveSuite.mutate({ id, parentId: null, beforeId: null }); }}
            />
          )}
          {(noSuiteCount > 0 || caseDrag != null) && (
            <button
              className={`tree-item${suiteFilter === "none" ? " active" : ""}${drop?.id === "none" ? " drop-into" : ""}`}
              onClick={() => setParam("suite", "none")}
              onDragOver={(e) => { if (caseDrag == null) return; e.preventDefault(); if (drop?.id !== "none") setDrop({ id: "none", zone: "into" }); }}
              onDrop={(e) => { if (!canEdit || caseDrag == null) return; e.preventDefault(); dropCases(null); }}
            >
              <Inbox size={14} /> No folder <span className="count">{noSuiteCount}</span>
            </button>
          )}
          <div className="row" style={{ margin: "14px 0 4px", padding: "0 8px 0 8px" }}>
            <span className="section-label" style={{ margin: 0 }} title="A suite is a saved list of cases that you run. A case can be in several suites, and in one folder.">Suites</span>
            <span className="spacer" />
            <Button needs="tester" variant="ghost" size="sm" icon onClick={() => setSuiteModal2("new")} title="New suite" aria-label="New suite" style={{ width: 20, height: 20 }}><Plus size={13} /></Button>
          </div>
          {templates.length === 0 && <div className="faint" style={{ padding: "0 8px", fontSize: "var(--fs-sm)" }}>No suites yet. Tick cases and choose Save as suite.</div>}
          {templates.map((t) => (
            <button key={t.id} className={`tree-item${activeSuite?.id === t.id ? " active" : ""}`} data-suite-list={t.name} onClick={() => setParam("suiteRun", activeSuite?.id === t.id ? null : String(t.id))}>
              <ClipboardList size={14} /> <span className="truncate">{t.name}</span> <span className="count">{t.case_count}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Case list */}
      <div className="pane grow" style={{ display: "flex", flexDirection: "column" }}>
        <div className="topbar">
          <h1>Test cases</h1>
          {/* On narrow screens the folder tree is hidden and this takes its place. */}
          <select className="select suite-select" aria-label="Folder" value={suiteParam ?? ""} onChange={(e) => setParam("suite", e.target.value || null)}>
            <option value="">All cases ({cases?.length ?? 0})</option>
            {orderSuites(suites).map((s) => {
              let depth = 0;
              for (let p = s.parent_id; p != null; p = suites.find((x) => x.id === p)?.parent_id ?? null) depth++;
              return <option key={s.id} value={s.id}>{"\u00a0\u00a0".repeat(depth)}{s.name} ({s.case_count})</option>;
            })}
            {noSuiteCount > 0 && <option value="none">No folder ({noSuiteCount})</option>}
          </select>
          <span className="spacer" />
          <div className="search">
            <Search size={13} />
            <input
              ref={searchRef}
              className="input"
              placeholder="Search cases"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setSearch("");
                  e.currentTarget.blur();
                }
              }}
              aria-label="Search cases"
            />
          </div>
          <Button needs="tester" variant="primary" onClick={() => setNewCase(true)}>
            <Plus size={14} /> New case <Kbd>C</Kbd>
          </Button>
        </div>
        <div className="toolbar">
          {/* Select everything that is shown (after the search and filter). Ticks all, partly ticked when some are selected. */}
          <input
            type="checkbox"
            className="checkbox"
            aria-label="Select all shown cases"
            title="Select all shown cases"
            disabled={visible.length === 0}
            checked={visible.length > 0 && visible.every((c) => checked.has(c.id))}
            ref={(el) => { if (el) el.indeterminate = checked.size > 0 && !visible.every((c) => checked.has(c.id)); }}
            onChange={(e) => setChecked(e.target.checked ? new Set(visible.map((c) => c.id)) : new Set())}
            style={{ marginRight: 6 }}
          />
          {checked.size > 0 ? (
            <>
              <span style={{ fontWeight: 500 }}>{checked.size} selected</span>
              <Button needs="tester" size="sm" onClick={() => setRunModal(true)}>
                <Play size={12} /> Start run <Kbd>R</Kbd>
              </Button>
              <Button needs="tester" size="sm" onClick={() => setBulkModal(true)}>
                <Pencil size={12} /> Edit…
              </Button>
              <Button needs="tester" size="sm" onClick={() => duplicate.mutate([...checked])} disabled={duplicate.isPending}>
                <Copy size={12} /> Duplicate
              </Button>
              <Button needs="tester" size="sm" onClick={() => setLinkModal(true)}>
                <BookOpenCheck size={12} /> Link to requirement
              </Button>
              <Button needs="tester" size="sm" onClick={() => setTemplateModal(true)}>
                <ClipboardList size={12} /> Save as suite
              </Button>
              <Button needs="tester" variant="danger" size="sm" onClick={() => setDeleteModal(true)}>
                <Trash2 size={12} /> Delete
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setChecked(new Set(visible.map((c) => c.id)))}>Select all {visible.length}</Button>
              <Button variant="ghost" size="sm" onClick={() => setChecked(new Set())}>
                <X size={12} /> Clear
              </Button>
            </>
          ) : (
            <div className="tabs" role="tablist">
              {(["all", "manual", "automated", "failing", "unlinked"] as const).map((f) => (
                <button key={f} role="tab" aria-selected={filter === f} className={`tab${filter === f ? " active" : ""}`} onClick={() => setFilter(f)}>
                  {{ all: "All", manual: "Manual only", automated: "Automated", failing: "Failing", unlinked: "No requirement" }[f]}
                  <span className="count">{counts[f]}</span>
                </button>
              ))}
              <Link role="tab" aria-selected={false} className="tab" to={`/p/${pid}/cases?view=tests`} title="Automated tests that no test case owns yet">
                Tests without a case<span className="count">{testsWithoutCase}</span>
              </Link>
            </div>
          )}
          <span className="spacer" />
          {!compact && (
            <span className="faint kbd-hints" style={{ fontSize: "var(--fs-sm)", whiteSpace: "nowrap" }}>
              <Kbd>J</Kbd> <Kbd>K</Kbd> move · <Kbd>X</Kbd> select · <Kbd>↵</Kbd> open
            </span>
          )}
        </div>
        {activeSuite && (
          <section aria-label="Suite filter" className="row" style={{ flexShrink: 0, gap: 8, flexWrap: "wrap", minHeight: 24, padding: "6px 16px 6px 20px", borderBottom: "1px solid var(--border)", fontSize: "var(--fs-md)" }}>
            <ClipboardList size={13} aria-hidden="true" />
            <span>Suite <strong>{activeSuite.name}</strong> · {activeSuite.case_count} {activeSuite.case_count === 1 ? "case" : "cases"}. A suite is a list you run; a case can be in several.</span>
            <span className="row" style={{ gap: 6, marginLeft: "auto" }}>
              <Button needs="tester" size="sm" onClick={() => setSuiteRun(true)}><Play size={12} /> Run</Button>
              <Button needs="tester" size="sm" onClick={() => setSuiteModal2("edit")}><Pencil size={12} /> Edit</Button>
              <Button variant="ghost" size="sm" onClick={() => setParam("suiteRun", null)}><X size={12} /> Clear</Button>
            </span>
          </section>
        )}
        {cases && cases.length > 0 && (
          <section aria-label="New test cases" className="row" style={{ flexShrink: 0, gap: 8, flexWrap: "wrap", minHeight: 24, padding: "6px 16px 6px 20px", borderBottom: "1px solid var(--border)", fontSize: "var(--fs-md)" }}>
            {counts.new > 0
              ? <Button size="sm" onClick={() => { setFilter("all"); setOnlyAgentDraft(false); setSearch(""); setOnlyNew(true); }} aria-label={`${counts.new} new test ${counts.new === 1 ? "case" : "cases"} in the last ${NEW_CASE_WINDOW_DAYS} days: show ${counts.new === 1 ? "it" : "them"}`} title="Show the test cases created in this period">{counts.new} new</Button>
              : <span className="faint">0 new</span>}
            <span>test {counts.new === 1 ? "case" : "cases"} in the last {NEW_CASE_WINDOW_DAYS} days</span>
            <span className="row" style={{ gap: 6, flexWrap: "wrap", marginLeft: "auto" }}>
              <FilterChip pressed={onlyNew} count={counts.new} onClick={() => setOnlyNew(!onlyNew)} title={`Only cases created in the last ${NEW_CASE_WINDOW_DAYS} days`}>New</FilterChip>
              <FilterChip pressed={onlyAgentDraft} count={counts.agentDraft} onClick={() => setOnlyAgentDraft(!onlyAgentDraft)} title="Only cases an agent made that nobody has marked ready: read one, change it, and mark it ready">Agent drafts</FilterChip>
            </span>
          </section>
        )}
        <div className="content" ref={listRef}>
          {isLoading ? <ListSkeleton /> : flat.length === 0 ? (
            cases?.length ? (
              <Empty icon={<Search size={20} />} title="No matching cases">Try a different search or filter.</Empty>
            ) : (
              <Empty
                icon={<ListChecks size={20} />}
                title="No test cases yet"
                action={<Button needs="tester" variant="primary" onClick={() => setNewCase(true)}><Plus size={14} /> New case</Button>}
              >
                Write your first manual test case. Group cases in folders, then start a run to execute them, or save a group of cases as a suite to run again.
              </Empty>
            )
          ) : (
            groups.map((g) => (
              <div key={g.id ?? "none"}>
                <div className="group-header">
                  {g.id == null ? <Inbox size={13} /> : <Folder size={13} />}
                  {g.name}
                  <span className="count">{g.items.length}</span>
                </div>
                {g.items.map((c) => {
                  const idx = flat.indexOf(c);
                  return (
                    <div
                      key={c.id}
                      className={`list-row${selectedId === c.id ? " selected" : ""}${focus === idx ? " focused" : ""}${caseDrag?.includes(c.id) ? " dragging" : ""}`}
                      draggable={canEdit}
                      onDragStart={(e) => {
                        // Dragging a ticked case takes every ticked case with it.
                        const ids = checked.has(c.id) ? [...checked] : [c.id];
                        e.dataTransfer.effectAllowed = "move";
                        e.dataTransfer.setData("text/plain", ids.length === 1 ? c.title : `${ids.length} cases`);
                        setCaseDrag(ids);
                      }}
                      onDragEnd={() => { setCaseDrag(null); setDrop(null); }}
                      {...rowActivation(() => { setFocus(idx); select(c.id); }, selectedId === c.id)}
                      onFocus={(e) => { if (e.target === e.currentTarget) setFocus(idx); }}
                    >
                      <input
                        type="checkbox"
                        className="checkbox"
                        checked={checked.has(c.id)}
                        onClick={(e) => e.stopPropagation()}
                        onChange={() => toggle(c.id)}
                        aria-label={`Select ${project?.key}-${c.number}`}
                        style={{ opacity: checked.size || checked.has(c.id) ? 1 : 0.35 }}
                      />
                      <PriorityIcon priority={c.priority} />
                      <span className="id mono">{project?.key}-{c.number}</span>
                      <span className="title" title={c.tags.length ? `Tags: ${c.tags.join(", ")}` : undefined} style={c.status === "deprecated" ? { textDecoration: "line-through", color: "var(--text-3)" } : undefined}>
                        {c.title}
                      </span>
                      <span className="meta">
                        {c.is_new && <Badge tone="accent" title={createdText(c.created_at)}>New</Badge>}
                        {c.from_proposal && <span className="chip" title="Made from an AI suggestion by a test agent"><Lightbulb size={11} />{!compact && ` AI suggestion${c.status === "draft" ? " · Draft" : ""}`}</span>}
                        {!compact && c.status === "draft" && !c.from_proposal && <span className="chip">Draft</span>}
                        {!!c.requirement_count && (
                          <span className="chip" title={`${c.requirement_count} linked requirement(s)`}><BookOpenCheck size={11} /> {c.requirement_count}{!compact && " req"}</span>
                        )}
                        <AutomationChip automation={automationOf(c)} tests={c.automated_count} compact={compact} />
                        {!compact && (
                          <span className="faint tabular" style={{ width: 52, textAlign: "right" }} title="Steps">
                            {c.step_count} {c.step_count === 1 ? "step" : "steps"}
                          </span>
                        )}
                        <StatusIcon status={c.last_status} />
                      </span>
                    </div>
                  );
                })}
              </div>
            ))
          )}
        </div>
      </div>

      {/* Editor */}
      {selectedId != null && (
        <DetailPane label="Test case" onClose={() => select(null)}>
          <CaseEditor key={selectedId} caseId={selectedId} suites={suites} onClose={() => select(null)} onDeleted={() => select(null)} onDuplicated={(id) => select(id)} />
        </DetailPane>
      )}

      {newCase && (
        <NewCaseModal
          projectId={projectId}
          suites={suites}
          defaultSuite={typeof suiteFilter === "number" ? suiteFilter : null}
          requirementId={newFor}
          onClose={() => { setNewCase(false); setParam("newFor", null); }}
          onCreated={(id) => select(id)}
        />
      )}
      {suiteModal && <SuiteModal projectId={projectId} suites={suites} {...suiteModal} onClose={() => setSuiteModal(null)} />}
      {runModal && <NewRunModal initialCaseIds={[...checked]} onClose={() => setRunModal(false)} onCreated={() => setChecked(new Set())} />}
      {deleteModal && (
        <DeleteCasesModal
          cases={(cases ?? []).filter((c) => checked.has(c.id))}
          projectKey={project?.key ?? ""}
          backupOn={!!backupInfo?.auto.enabled}
          onClose={() => setDeleteModal(false)}
          onDone={(ids) => { setChecked(new Set()); if (selectedId != null && ids.includes(selectedId)) select(null); }}
        />
      )}
      {bulkModal && <BulkEditModal caseIds={[...checked]} suites={suites} allTags={[...new Set((cases ?? []).flatMap((c) => c.tags))].sort()} onClose={() => setBulkModal(false)} onDone={() => setChecked(new Set())} />}
      {linkModal && <LinkToRequirementModal caseIds={[...checked]} onClose={() => setLinkModal(false)} onDone={() => setChecked(new Set())} />}
      {templateModal && <TemplateModal initialCaseIds={[...checked]} onClose={() => setTemplateModal(false)} />}
      {folderRun && (
        <NewRunModal
          initialCaseIds={casesInFolder(cases ?? [], suites, folderRun.id).map((c) => c.id)}
          initialTitle={`${folderRun.name} · ${new Date().toLocaleDateString(undefined, { month: "short", day: "numeric" })}`}
          onClose={() => setFolderRun(null)}
        />
      )}
      {folderToSuite && <FolderToSuiteModal folder={folderToSuite} onClose={() => setFolderToSuite(null)} />}
      {suiteModal2 === "new" && <TemplateModal onClose={() => setSuiteModal2(null)} />}
      {suiteModal2 === "edit" && activeSuite && <TemplateModal template={activeSuite} onClose={() => setSuiteModal2(null)} />}
      {suiteRun && activeSuite && (
        <NewRunModal template={activeSuite} onClose={() => setSuiteRun(false)} />
      )}
    </div>
  );
}

function SuiteTree(props: {
  suites: Suite[];
  parentId: number | null;
  depth: number;
  active: number | "none" | null;
  onSelect: (id: number) => void;
  onAdd: (parentId: number) => void;
  onEdit: (s: Suite) => void;
  onDelete: (s: Suite) => void;
  dragId: number | null;
  setDragId: (id: number | null) => void;
  drop: { id: number | "end" | "none"; zone: "before" | "after" | "into" } | null;
  setDrop: (d: { id: number | "end" | "none"; zone: "before" | "after" | "into" } | null) => void;
  onMove: (id: number, parentId: number | null, beforeId: number | null) => void;
  /** Cases being dragged from the list, if any: folders then accept them as a drop. */
  caseDrag: number[] | null;
  onDropCases: (suiteId: number) => void;
  /** Start a run of the cases in this folder and its subfolders. */
  onRun: (s: Suite) => void;
  /** Save the cases in this folder as a suite (a runnable group of cases). */
  onSaveAsSuite: (s: Suite) => void;
}) {
  const canEdit = useCan("tester");
  const canAdmin = useCan("admin");
  const children = props.suites.filter((s) => s.parent_id === props.parentId);
  const { dragId, setDragId, drop, setDrop, onMove, suites } = props;

  // A suite can't be dropped on itself or anything inside it.
  const insideDragged = (id: number) => {
    for (let a: number | null = id; a != null; a = suites.find((x) => x.id === a)?.parent_id ?? null) if (a === dragId) return true;
    return false;
  };
  const zoneFor = (e: React.DragEvent<HTMLElement>): "before" | "after" | "into" => {
    const r = e.currentTarget.getBoundingClientRect();
    const y = (e.clientY - r.top) / r.height;
    return y < 0.28 ? "before" : y > 0.72 ? "after" : "into";
  };
  const dropOn = (target: Suite, zone: "before" | "after" | "into") => {
    if (dragId == null) return;
    if (zone === "into") return onMove(dragId, target.id, null);
    const sibs = suites.filter((x) => x.parent_id === target.parent_id && x.id !== dragId);
    const i = sibs.findIndex((x) => x.id === target.id);
    onMove(dragId, target.parent_id, zone === "before" ? target.id : sibs[i + 1]?.id ?? null);
  };
  // Menu alternative to dragging: swap places with the neighbouring suite.
  const nudge = (s: Suite, dir: -1 | 1) => {
    const sibs = suites.filter((x) => x.parent_id === s.parent_id);
    const i = sibs.findIndex((x) => x.id === s.id);
    if (dir === -1) onMove(s.id, s.parent_id, sibs[i - 1]?.id ?? null);
    else onMove(s.id, s.parent_id, sibs[i + 2]?.id ?? null);
  };
  const [menu, setMenu] = useState<number | null>(null);
  return (
    <>
      {children.map((s) => (
        <div key={s.id} style={{ position: "relative" }}>
          <div
            role="button"
            tabIndex={0}
            className={`tree-item${props.active === s.id ? " active" : ""}${dragId === s.id ? " dragging" : ""}${drop?.id === s.id ? ` drop-${drop.zone}` : ""}`}
            style={{ paddingLeft: 8 + props.depth * 14 }}
            draggable={canEdit}
            onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", s.name); setDragId(s.id); }}
            onDragEnd={() => { setDragId(null); setDrop(null); }}
            onDragOver={(e) => {
              if (props.caseDrag != null) {
                e.preventDefault();
                e.stopPropagation();
                if (drop?.id !== s.id || drop.zone !== "into") setDrop({ id: s.id, zone: "into" });
                return;
              }
              if (dragId == null || insideDragged(s.id)) return;
              e.preventDefault();
              e.stopPropagation();
              const zone = zoneFor(e);
              if (drop?.id !== s.id || drop.zone !== zone) setDrop({ id: s.id, zone });
            }}
            onDrop={(e) => {
              if (props.caseDrag != null) {
                e.preventDefault();
                e.stopPropagation();
                props.onDropCases(s.id);
                return;
              }
              if (dragId == null || insideDragged(s.id)) return;
              e.preventDefault();
              e.stopPropagation();
              const zone = zoneFor(e);
              setDrop(null);
              dropOn(s, zone);
              setDragId(null);
            }}
            onClick={() => props.onSelect(s.id)}
            onKeyDown={(e) => e.key === "Enter" && props.onSelect(s.id)}
          >
            {props.active === s.id ? <FolderOpen size={14} /> : <Folder size={14} />}
            <span className="truncate">{s.name}</span>
            <span className="count">{s.case_count}</span>
            <span className="actions">
              <Button needs="tester" variant="ghost" size="sm" icon
                style={{ width: 20, height: 20 }}
                onClick={(e) => { e.stopPropagation(); setMenu(menu === s.id ? null : s.id); }}
                aria-label={`Folder actions for ${s.name}`}
              >
                <MoreHorizontal size={13} />
              </Button>
            </span>
          </div>
          {menu === s.id && (
            <>
              <div style={{ position: "fixed", inset: 0, zIndex: 9 }} onClick={() => setMenu(null)} />
              <div className="card" style={{ position: "absolute", right: 0, top: 28, zIndex: 10, padding: 4, boxShadow: "var(--shadow)", background: "var(--bg-elev)", width: 196 }}>
                <button className="nav-item" disabled={!canEdit} onClick={() => { setMenu(null); props.onRun(s); }}><Play size={13} /> Run this folder</button>
                <button className="nav-item" disabled={!canEdit} onClick={() => { setMenu(null); props.onSaveAsSuite(s); }}><ClipboardList size={13} /> Save folder as suite</button>
                <button className="nav-item" disabled={!canEdit} onClick={() => { setMenu(null); props.onAdd(s.id); }}><Plus size={13} /> Add subfolder</button>
                <button className="nav-item" disabled={!canEdit} onClick={() => { setMenu(null); props.onEdit(s); }}><Pencil size={13} /> Rename</button>
                <button className="nav-item" disabled={!canEdit || children[0] === s} onClick={() => { setMenu(null); nudge(s, -1); }}><ArrowUp size={13} /> Move up</button>
                <button className="nav-item" disabled={!canEdit || children.at(-1) === s} onClick={() => { setMenu(null); nudge(s, 1); }}><ArrowDown size={13} /> Move down</button>
                <button className="nav-item" disabled={!canAdmin} title={canAdmin ? undefined : "Needs the admin role in this project"} onClick={() => { setMenu(null); props.onDelete(s); }} style={{ color: "var(--failed-fg)" }}><Trash2 size={13} /> Delete</button>
              </div>
            </>
          )}
          <SuiteTree {...props} parentId={s.id} depth={props.depth + 1} />
        </div>
      ))}
    </>
  );
}

function NewCaseModal({ projectId, suites, defaultSuite, requirementId, onClose, onCreated }: {
  projectId: number; suites: Suite[]; defaultSuite: number | null; requirementId?: number | null; onClose: () => void; onCreated: (id: number) => void;
}) {
  const [title, setTitle] = useState("");
  const [suiteId, setSuiteId] = useState<number | null>(defaultSuite ?? suites[0]?.id ?? null);
  const [another, setAnother] = useState(false);
  const qc = useQueryClient();
  const toast = useToast();
  const create = useMutation({
    mutationFn: async () => {
      const created = await api.post<CaseDetail>(`/api/projects/${projectId}/cases`, { title, suiteId });
      // Started from a requirement: link the new case to it straight away.
      if (requirementId) {
        const req = await api.get<RequirementDetail>(`/api/requirements/${requirementId}`);
        await api.patch(`/api/requirements/${requirementId}`, { caseIds: [...req.cases.map((x) => x.id), created.id] });
        qc.invalidateQueries({ queryKey: ["requirements"] });
        qc.invalidateQueries({ queryKey: ["requirement"] });
      }
      return created;
    },
    onSuccess: (c) => {
      qc.invalidateQueries({ queryKey: ["cases", String(projectId)] });
      qc.invalidateQueries({ queryKey: ["suites", String(projectId)] });
      qc.invalidateQueries({ queryKey: ["projects"] });
      toast("success", `Created ${c.project_key}-${c.number}`);
      if (another) setTitle("");
      else {
        onClose();
        onCreated(c.id);
      }
    },
    onError: (e: Error) => toast("error", e.message),
  });
  const submit = () => title.trim() && !create.isPending && create.mutate();
  return (
    <Modal
      title={<span className="chip">New case</span>}
      onClose={onClose}
      footer={
        <>
          <label className="row muted" style={{ marginRight: "auto", fontSize: "var(--fs-md)", cursor: "pointer" }}>
            <input type="checkbox" className="checkbox" checked={another} onChange={(e) => setAnother(e.target.checked)} /> Create more
          </label>
          <Button needs="tester" variant="primary" onClick={submit} disabled={!title.trim() || create.isPending}>
            Create case <Kbd>↵</Kbd>
          </Button>
        </>
      }
    >
      <input
        className="bare title-input"
        autoFocus
        placeholder="Case title, e.g. Log in with valid credentials"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && submit()}
        aria-label="Case title"
      />
      <div className="row">
        <label className="pill">
          <Folder size={13} />
          {suites.find((s) => s.id === suiteId)?.name ?? "No folder"}
          <select value={suiteId ?? ""} onChange={(e) => setSuiteId(e.target.value ? Number(e.target.value) : null)} aria-label="Folder">
            <option value="">No folder</option>
            {suites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
        <span className="faint" style={{ fontSize: "var(--fs-sm)" }}>Add steps, priority and tags after creating.</span>
      </div>
    </Modal>
  );
}

function SuiteModal({ projectId, suites, suite, parentId, onClose }: { projectId: number; suites: Suite[]; suite?: Suite; parentId?: number | null; onClose: () => void }) {
  const [name, setName] = useState(suite?.name ?? "");
  const qc = useQueryClient();
  const toast = useToast();
  const save = useMutation({
    mutationFn: () =>
      suite ? api.patch(`/api/suites/${suite.id}`, { name }) : api.post(`/api/projects/${projectId}/suites`, { name, parentId: parentId ?? null }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["suites", String(projectId)] });
      qc.invalidateQueries({ queryKey: ["cases", String(projectId)] });
      onClose();
    },
    onError: (e: Error) => toast("error", e.message),
  });
  const parent = suites.find((s) => s.id === parentId);
  return (
    <Modal
      title={suite ? "Rename folder" : parent ? `New folder in ${parent.name}` : "New folder"}
      onClose={onClose}
      width={420}
      footer={<Button needs="tester" variant="primary" disabled={!name.trim()} onClick={() => save.mutate()}>{suite ? "Save" : "Create folder"}</Button>}
    >
      <input
        className="input"
        autoFocus
        placeholder="e.g. Checkout"
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && name.trim() && save.mutate()}
        aria-label="Folder name"
      />
    </Modal>
  );
}

/** Change several cases at once. Anything left on "Keep" is untouched; tags are added or removed, never replaced. */
function BulkEditModal({ caseIds, suites, allTags, onClose, onDone }: { caseIds: number[]; suites: Suite[]; allTags: string[]; onClose: () => void; onDone: () => void }) {
  const { pid } = useParams();
  const qc = useQueryClient();
  const toast = useToast();
  const [suite, setSuite] = useState("keep");
  const [priority, setPriority] = useState("keep");
  const [status, setStatus] = useState("keep");
  const [addTags, setAddTags] = useState("");
  const [removeTags, setRemoveTags] = useState("");
  const tags = (v: string) => v.split(",").map((t) => t.trim()).filter(Boolean);
  const depth = (s: Suite) => { let d = 0; for (let p = s.parent_id; p != null; p = suites.find((x) => x.id === p)?.parent_id ?? null) d++; return d; };

  const body = {
    ids: caseIds,
    ...(suite !== "keep" ? { suiteId: suite === "none" ? null : Number(suite) } : {}),
    ...(priority !== "keep" ? { priority } : {}),
    ...(status !== "keep" ? { status } : {}),
    ...(tags(addTags).length ? { addTags: tags(addTags) } : {}),
    ...(tags(removeTags).length ? { removeTags: tags(removeTags) } : {}),
  };
  const changes = Object.keys(body).length - 1;
  const save = useMutation({
    mutationFn: () => api.post<{ updated: number }>(`/api/projects/${pid}/cases/bulk`, body),
    onSuccess: (r) => {
      for (const k of ["cases", "suites", "case"]) qc.invalidateQueries({ queryKey: [k] });
      toast("success", `Updated ${r.updated} ${r.updated === 1 ? "case" : "cases"}`);
      onDone();
      onClose();
    },
    onError: (e: Error) => toast("error", e.message),
  });

  return (
    <Modal
      title={`Edit ${caseIds.length} ${caseIds.length === 1 ? "case" : "cases"}`}
      onClose={onClose}
      width={480}
      footer={<Button needs="tester" variant="primary" disabled={changes === 0 || save.isPending} onClick={() => save.mutate()}>Apply to {caseIds.length}</Button>}
    >
      <div className="col" style={{ gap: 12 }}>
        <div className="field">
          <label htmlFor="be-suite">Folder</label>
          <select id="be-suite" className="select" value={suite} onChange={(e) => setSuite(e.target.value)}>
            <option value="keep">Keep</option>
            <option value="none">No folder</option>
            {orderSuites(suites).map((s) => <option key={s.id} value={s.id}>{"\u00a0\u00a0".repeat(depth(s))}{s.name}</option>)}
          </select>
        </div>
        <div className="row" style={{ gap: 12 }}>
          <div className="field grow">
            <label htmlFor="be-priority">Priority</label>
            <select id="be-priority" className="select" value={priority} onChange={(e) => setPriority(e.target.value)}>
              <option value="keep">Keep</option>
              {["critical", "high", "medium", "low"].map((p) => <option key={p} value={p}>{p[0].toUpperCase() + p.slice(1)}</option>)}
            </select>
          </div>
          <div className="field grow">
            <label htmlFor="be-status">Status</label>
            <select id="be-status" className="select" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="keep">Keep</option>
              {["draft", "ready", "deprecated"].map((p) => <option key={p} value={p}>{p[0].toUpperCase() + p.slice(1)}</option>)}
            </select>
          </div>
        </div>
        <div className="field">
          <label htmlFor="be-add">Add tags</label>
          <input id="be-add" className="input" list="be-tags" placeholder="smoke, regression" value={addTags} onChange={(e) => setAddTags(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="be-remove">Remove tags</label>
          <input id="be-remove" className="input" list="be-tags" placeholder="old-tag" value={removeTags} onChange={(e) => setRemoveTags(e.target.value)} />
          <datalist id="be-tags">{allTags.map((t) => <option key={t} value={t} />)}</datalist>
          <span className="muted" style={{ fontSize: "var(--fs-sm)" }}>Separate several with commas. Existing tags on each case are kept.</span>
        </div>
      </div>
    </Modal>
  );
}

/** Confirms and performs a bulk delete. Five or more cases are saved to a backup first (the server does that when backups are on). */
function DeleteCasesModal({ cases, projectKey, backupOn, onClose, onDone }: {
  cases: CaseSummary[]; projectKey: string; backupOn: boolean; onClose: () => void; onDone: (ids: number[]) => void;
}) {
  const { pid } = useParams();
  const qc = useQueryClient();
  const toast = useToast();
  const ids = cases.map((c) => c.id);
  const del = useMutation({
    mutationFn: () => api.post<{ deleted: number; backup: string | null; backupDir: string }>(`/api/projects/${pid}/cases/delete`, { ids }),
    onSuccess: (r) => {
      for (const k of ["cases", "suites", "projects", "requirements", "requirement", "automated", "dashboard", "case"]) qc.invalidateQueries({ queryKey: [k] });
      toast("success", `Deleted ${r.deleted} ${r.deleted === 1 ? "case" : "cases"}${r.backup ? `. A backup was saved first (${r.backup}).` : ""}`);
      onDone(ids);
      onClose();
    },
    onError: (e: Error) => toast("error", e.message),
  });
  const n = cases.length;
  return (
    <ConfirmModal title={`Delete ${n} ${n === 1 ? "case" : "cases"}?`} confirmLabel={`Delete ${n} ${n === 1 ? "case" : "cases"}`} busy={del.isPending} onConfirm={() => del.mutate()} onClose={onClose}>
      <ul style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 2 }}>
        {cases.slice(0, 5).map((c) => <li key={c.id}><span className="mono muted">{projectKey}-{c.number}</span> {c.title}</li>)}
        {n > 5 && <li className="muted">and {n - 5} more</li>}
      </ul>
      <ul className="muted" style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 4 }}>
        <li>Steps and links to requirements and run templates are removed.</li>
        <li>Results already recorded in past runs are kept, but lose their link to the case.</li>
        <li>Automated tests linked to them become unlinked.</li>
        <li><strong>This cannot be undone.</strong> {n >= 5 ? (backupOn ? "A backup is saved first, so you can restore it from Settings, Data." : "Automatic backups are off, so nothing is saved first.") : ""}</li>
      </ul>
    </ConfirmModal>
  );
}
