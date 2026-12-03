import type { ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Bot, FlaskConical, Gauge, Play, Sparkles } from "lucide-react";
import { api, formatDuration, passRate, timeAgo, type AgentRequest, type Dashboard, type LoadTrendPoint, type TestStat } from "../api";
import { Empty, FrameworkBadge, PriorityIcon, ProgressBar, StatusIcon, ListSkeleton } from "../components/ui";
import { CoverageBar, LoadTrendChart, TrendChart } from "../components/charts";
import { useObservationSummary } from "../observations";
import { Button } from "../components/Button";
import { Badge } from "../components/Badge";
import { dashboardRequests } from "../dashboardRequests";
import { statusOf } from "../requestStatus";
import { useAgentRequests } from "../useAgentRequests";
import { KIND_LABEL, RequestButtons } from "./AgentRequests";

const cardHeader = { fontSize: "var(--fs-md)" } as const;
const allLink = { margin: "-4px -6px -4px auto", padding: "4px 6px", color: "var(--accent-text)", fontSize: "var(--fs-sm)", fontWeight: 400 } as const;

/** What has been asked of a test agent: what is open, and what finished last. A row opens the Requests tab, or a finished load test's report. */
function RequestsCard({ requests }: { requests: AgentRequest[] }) {
  const { pid } = useParams();
  const rows = dashboardRequests(requests);
  return (
    <div className="card" data-dashboard-requests>
      <div className="card-header" role="heading" aria-level={2} style={cardHeader}>
        <Bot size={14} /> Requests to a test agent
        <Link to={`/p/${pid}/requests`} style={allLink}>All {requests.length}</Link>
      </div>
      {rows.map((r) => {
        const s = statusOf(r);
        const to = r.kind === "loadtest" && r.loadVerdict ? `/p/${pid}/requests/${r.id}/load` : `/p/${pid}/requests`;
        return (
          <Link key={r.id} to={to} className="row" style={{ padding: "6px 16px", minHeight: 38, borderBottom: "1px solid var(--border)", gap: 8, flexWrap: "wrap" }} data-request={r.id}>
            <Badge tone={s.tone} title={s.title}>{s.label}</Badge>
            <span className="muted mono">#{r.id}</span>
            {r.name && <span style={{ fontWeight: 600, overflowWrap: "anywhere", minWidth: 0 }}>{r.name}</span>}
            <span>{KIND_LABEL[r.kind]}</span>
            <span className="faint truncate grow" style={{ minWidth: 0 }}>{r.kind === "code-discover" && r.code ? `${r.code.repo} @ ${r.code.branch}` : r.kind === "discover" || r.kind === "loadtest" || r.kind === "run" ? r.targetUrl : r.runId ? `Run #${r.runId}` : ""}</span>
            <span className="faint" style={{ fontSize: "var(--fs-sm)" }}>{timeAgo(r.finishedAt ?? r.claimedAt ?? r.createdAt)}</span>
          </Link>
        );
      })}
    </div>
  );
}

/** The last load tests with a result: p95 per test, coloured by verdict. A bar opens that test's report. */
function LoadTestsCard({ tests }: { tests: LoadTrendPoint[] }) {
  const { pid } = useParams();
  const navigate = useNavigate();
  return (
    <div className="card" data-dashboard-load>
      <div className="card-header" role="heading" aria-level={2} style={cardHeader}>
        <Gauge size={14} /> Load tests <span className="faint" style={{ fontWeight: 400 }}>p95 of the last {tests.length}</span>
      </div>
      <div className="card-body" style={{ maxWidth: 760 }}>
        <LoadTrendChart
          bars={tests.map((x) => ({ id: x.id, label: x.name || `#${x.id}`, target: x.targetUrl, date: x.finishedAt, verdict: x.verdict, p95Ms: x.p95Ms, errorRate: x.errorRate, rps: x.rps, vus: x.vus }))}
          onOpen={(id) => navigate(`/p/${pid}/requests/${id}/load`)}
        />
      </div>
    </div>
  );
}

function Delta({ cur, prev }: { cur: number | null; prev: number | null }) {
  if (cur == null || prev == null) return null;
  const d = Math.round((cur - prev) * 10) / 10;
  if (d === 0) return <span className="faint" style={{ fontSize: "var(--fs-sm)" }}>no change</span>;
  return (
    <span style={{ fontSize: "var(--fs-sm)", fontWeight: 500, color: d > 0 ? "var(--passed-fg)" : "var(--failed-fg)" }}>
      {d > 0 ? "▲" : "▼"} {Math.abs(d)} pts vs previous run
    </span>
  );
}

/** A figure tile. With `to` the whole tile is a link to the list the number counts. */
function Stat({ label, value, sub, color, to }: { label: string; value: ReactNode; sub?: ReactNode; color?: string; to?: string }) {
  const body = (
    <div className="stat">
      <span className="label">{label}</span>
      <span className="value" style={{ color }}>{value}</span>
      <span style={{ minHeight: 18, fontSize: "var(--fs-sm)" }} className="muted">{sub}</span>
    </div>
  );
  return to ? (
    <Link to={to} className="card tile-link" style={{ padding: "16px 16px" }}>{body}</Link>
  ) : (
    <div className="card" style={{ padding: "16px 16px" }}>{body}</div>
  );
}

function TestTable({ title, rows, metric, empty, limit }: { title: string; rows: TestStat[]; metric: (t: TestStat) => ReactNode; empty: string; limit?: number }) {
  const { pid } = useParams();
  const shown = limit ? rows.slice(0, limit) : rows;
  return (
    <div className="card" style={{ minWidth: 0 }}>
      <div className="card-header" role="heading" aria-level={2} style={{ fontSize: "var(--fs-md)" }}>
        {title}
        {shown.length < rows.length && (
          <Link to={`/p/${pid}/cases?view=tests&filter=all`} style={{ margin: "-4px -6px -4px auto", padding: "4px 6px", color: "var(--accent-text)", fontSize: "var(--fs-sm)", fontWeight: 400 }}>All {rows.length}</Link>
        )}
      </div>
      {rows.length === 0 ? (
        <div className="muted" style={{ padding: 16 }}>{empty}</div>
      ) : (
        shown.map((t) => (
          <Link key={t.id} to={`/p/${pid}/cases?view=tests&filter=all&q=${encodeURIComponent(t.title)}`} className="row" style={{ padding: "8px 16px", borderBottom: "1px solid var(--border)", minHeight: 42 }}>
            <StatusIcon status={t.last_status} />
            <div className="grow col" style={{ gap: 0 }}>
              <span className="truncate" title={t.title}>{t.title}</span>
              <span className="faint truncate mono" style={{ fontSize: "var(--fs-sm)" }}>{t.file}</span>
            </div>
            <span className="tabular" style={{ fontSize: "var(--fs-md)", whiteSpace: "nowrap" }}>{metric(t)}</span>
          </Link>
        ))
      )}
    </div>
  );
}

export function DashboardPage() {
  const { pid } = useParams();
  const navigate = useNavigate();
  const { data: d, isLoading } = useQuery({ queryKey: ["dashboard", pid], queryFn: () => api.get<Dashboard>(`/api/projects/${pid}/dashboard`) });
  const { data: obs } = useObservationSummary(pid); // the same figure as the badge in the sidebar
  const { data: requests } = useAgentRequests();

  if (isLoading || !d) return <div className="content"><ListSkeleton rows={8} /></div>;
  const s = d.summary;
  const key = d.project.key;
  const hasRuns = d.automatedRuns.length + d.manualRuns.length > 0;
  const hasTests = hasRuns || s.cases > 0;
  // The agent's part shows even before there is a test case or a run: a discover is often the first thing done in a project.
  const requestsCard = requests && requests.length > 0 ? <RequestsCard requests={requests} /> : null;
  const loadCard = d.loadTests.length > 0 ? <LoadTestsCard tests={d.loadTests} /> : null;

  return (
    <>
      <div className="topbar">
        <h1>Dashboard</h1>
        <span className="spacer" />
        <RequestButtons />
        <Button onClick={() => navigate(`/p/${pid}/reports`)}>Sprint reports</Button>
      </div>
      <div className="content">
        {!hasTests && !requestsCard && !loadCard ? (
          <Empty icon={<FlaskConical size={20} />} title="Nothing to show yet">Ask a test agent for a discover, write some test cases and run them, or import automated results, and the dashboard fills in.</Empty>
        ) : !hasTests ? (
          <div style={{ padding: 20, display: "flex", flexDirection: "column", gap: 16, maxWidth: 1400 }}>
            {requestsCard}
            {loadCard}
          </div>
        ) : (
          <div style={{ padding: 20, display: "flex", flexDirection: "column", gap: 16, maxWidth: 1400 }}>
            {requestsCard}
            <div className="dash-tiles">
              <Stat
                label="Automated pass rate"
                value={s.latestRate == null ? "—" : `${s.latestRate}%`}
                // Red only when it got worse than the previous run: a low but steady number is not news.
                color={s.latestRate != null && s.previousRate != null && s.latestRate < s.previousRate ? "var(--failed-fg)" : undefined}
                sub={<Delta cur={s.latestRate} prev={s.previousRate} />}
                to={`/p/${pid}/runs`}
              />
              <Stat label="Automation coverage" value={`${s.coverage}%`} sub={`${s.automatedCases} of ${s.cases} cases have an automated test`} to={`/p/${pid}/cases?filter=manual`} />
              {d.requirements.total > 0 && (
                <Stat
                  label="Requirement coverage"
                  value={`${Math.round((d.requirements.covered / d.requirements.total) * 100)}%`}
                  to={`/p/${pid}/requirements`}
                  sub={
                    <>
                      {d.requirements.covered} of {d.requirements.total} have test cases
                      {d.requirements.failing ? <span style={{ color: "var(--failed-fg)" }}>, {d.requirements.failing} failing</span> : ""}
                    </>
                  }
                />
              )}
              {obs && obs.total > 0 && (
                <Stat
                  label="Observations"
                  value={obs.active}
                  to={`/p/${pid}/observations`}
                  sub={obs.needsReview ? `${obs.needsReview} need review` : obs.active ? "None need review" : `${obs.total} closed`}
                />
              )}
              <Stat label="Failing cases" value={s.failingCases} color={s.failingCases ? "var(--failed-fg)" : undefined} sub="Latest result failed or blocked" to={`/p/${pid}/cases?filter=failing`} />
              <Stat label="Flaky tests" value={s.flakyTests} color={s.flakyTests ? "var(--flaky-fg)" : undefined} sub="In the last 10 automated runs" to={`/p/${pid}/cases?view=tests&filter=flaky`} />
              <Stat
                label="Unlinked tests"
                value={s.unlinkedTests}
                sub={s.unlinkedTests ? "Link them to cases" : "All linked"}
                to={`/p/${pid}/cases?view=tests`}
              />
            </div>

            <div className="two-col two-col-2-1">
              <div className="card">
                <div className="card-header" role="heading" aria-level={2} style={{ fontSize: "var(--fs-md)" }}>
                  Automated pass rate <span className="faint" style={{ fontWeight: 400 }}>last {d.automatedRuns.length} runs</span>
                </div>
                <div className="card-body">
                  <TrendChart
                    points={d.automatedRuns.map((r) => ({ id: r.id, label: r.title, date: r.started_at, rate: r.rate, detail: `${r.passed} passed, ${r.failed} failed` }))}
                    onOpen={(id) => navigate(`/p/${pid}/runs/${id}`)}
                  />
                </div>
              </div>
              <div className="card">
                <div className="card-header" role="heading" aria-level={2} style={{ fontSize: "var(--fs-md)" }}>Manual runs</div>
                {d.manualRuns.length === 0 ? (
                  <div className="muted" style={{ padding: 16 }}>No manual runs yet.</div>
                ) : (
                  [...d.manualRuns].reverse().slice(0, 6).map((r) => (
                    <Link key={r.id} to={`/p/${pid}/runs/${r.id}`} className="col" style={{ padding: "12px 16px", borderBottom: "1px solid var(--border)", gap: 6 }}>
                      <div className="row">
                        <Play size={12} className="faint" />
                        <span className="truncate grow">{r.title}</span>
                        {r.run_status === "in_progress" && <Badge tone="accent" icon="eye">In progress</Badge>}
                        <span className="tabular muted" style={{ fontSize: "var(--fs-sm)" }}>{passRate(r) == null ? "—" : `${passRate(r)}%`}</span>
                      </div>
                      <ProgressBar counts={r} />
                      <span className="faint" style={{ fontSize: "var(--fs-sm)" }}>
                        {r.total - r.untested}/{r.total} executed · {timeAgo(r.started_at)}{r.milestone && ` · ${r.milestone}`}
                      </span>
                    </Link>
                  ))
                )}
              </div>
            </div>

            {loadCard}

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(320px, 100%), 1fr))", gap: 16, alignItems: "start" }}>
              <TestTable title="Most failing" rows={d.mostFailing} empty="No failing tests in the last 10 runs." metric={(t) => <>{t.failures}/{t.runs} failed</>} />
              <TestTable title="Flaky" rows={d.flaky} empty="No flaky tests. Playwright's JSON report is needed to detect them." metric={(t) => <>{t.flaky}× flaky</>} />
              <TestTable title="Slowest" rows={d.slowest} empty="No timing data yet." limit={5} metric={(t) => formatDuration(t.avg_ms)} />
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(380px, 100%), 1fr))", gap: 16 }}>
              <div className="card">
                <div className="card-header" role="heading" aria-level={2} style={{ fontSize: "var(--fs-md)" }}>Failing cases</div>
                {d.failingCases.length === 0 ? (
                  <div className="muted" style={{ padding: 16 }}>Every case's latest result is passing.</div>
                ) : (
                  d.failingCases.map((c) => (
                    <Link key={c.id} to={`/p/${pid}/cases?case=${c.id}`} className="row" style={{ padding: "0 16px", height: 38, borderBottom: "1px solid var(--border)" }}>
                      <StatusIcon status={c.status} />
                      <PriorityIcon priority={c.priority} />
                      <span className="mono muted key-col">{key}-{c.number}</span>
                      <span className="truncate grow">{c.title}</span>
                      <span className="faint" style={{ fontSize: "var(--fs-sm)" }}>{timeAgo(c.executed_at)}</span>
                    </Link>
                  ))
                )}
              </div>
              <div className="card">
                <div className="card-header" role="heading" aria-level={2} style={{ fontSize: "var(--fs-md)" }}><Bot size={14} /> Automation coverage by folder</div>
                <div className="card-body">
                  {d.bySuite.length === 0 ? <span className="muted">No folders yet.</span> : d.bySuite.map((x) => <CoverageBar key={x.name} label={x.name} value={x.automated} total={x.cases} />)}
                </div>
              </div>
            </div>

            <div className="card">
              <div className="card-header" role="heading" aria-level={2} style={{ fontSize: "var(--fs-md)" }}>
                <Sparkles size={14} /> Automate next
                <Link to={`/p/${pid}/cases?filter=manual`} style={{ margin: "-4px -6px -4px auto", padding: "4px 6px", color: "var(--accent-text)", fontSize: "var(--fs-sm)", fontWeight: 400 }}>
                  {d.candidatesTotal > d.candidates.length ? `All ${d.candidatesTotal}` : "Test cases"}
                </Link>
              </div>
              {d.candidates.length === 0 ? (
                <div className="muted" style={{ padding: 16 }}>Every active case has an automated test.</div>
              ) : (
                d.candidates.map((c) => (
                  <Link key={c.id} to={`/p/${pid}/cases?case=${c.id}`} className="row" style={{ padding: "0 16px", height: 38, borderBottom: "1px solid var(--border)" }}>
                    <PriorityIcon priority={c.priority} />
                    <span className="mono muted key-col">{key}-{c.number}</span>
                    <span className="truncate grow">{c.title}</span>
                    <span className="faint truncate" style={{ fontSize: "var(--fs-sm)", maxWidth: 220 }}>{c.reasons.join(" · ")}</span>
                  </Link>
                ))
              )}
            </div>

            {d.automatedRuns.length > 0 && (
              <div className="faint row" style={{ fontSize: "var(--fs-sm)", gap: 6 }}>
                Frameworks: {[...new Set(d.automatedRuns.map((r) => r.framework))].map((f) => <FrameworkBadge key={f} framework={f} />)}
              </div>
            )}
          </div>
        )}
      </div>
    </>
  );
}
