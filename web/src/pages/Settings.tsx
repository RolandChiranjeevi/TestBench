import { useEffect, useState, type ReactNode } from "react";
import { CiTokens } from "../components/CiTokens";
import { Link, Navigate, NavLink, useLocation, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, KeyRound, LogIn, LogOut, Pencil, ShieldAlert, Trash2, Upload } from "lucide-react";
import { api, timeAgo, type DisplayName, type Project } from "../api";
import { ConfirmModal, Empty, Kbd, useToast } from "../components/ui";
import { DeleteProjectModal, RenameProjectModal } from "../components/ProjectModals";
import { BackupPage } from "./Backup";
import { ImportModal } from "./BugReports";
import { ImportResults } from "./Import";
import { ImportRequirementsModal } from "./Requirements";
import { NAV_SHORTCUTS, PAGE_SHORTCUTS } from "../shortcuts";
import { getTheme, setTheme, type Theme } from "../theme";
import { Button } from "../components/Button";
import { Card } from "../components/Card";
import { MembersSection } from "./Members";
import { TestRepoCard } from "../components/TestRepoCard";
import { useAccess } from "../components/Access";
import { can, needsText, SETTINGS_NEEDS, visibleSettings } from "../access";

interface AgentToken { id: number; name: string; prefix: string; createdAt: string; lastUsedAt: string | null; revokedAt: string | null }
/** The answer to creating a token. `token` is in it this once and is never stored by the server (only its hash) or by this page. */
interface NewAgentToken { id: number; name: string; prefix: string; createdAt: string; token: string }

export const SETTINGS_SECTIONS = [
  ["agent", "Agent access"],
  ["project", "Project"],
  ["import", "Import"],
  ["members", "Members"],
  ["data", "Data"],
  ["shortcuts", "Keyboard shortcuts"],
  ["account", "Account"],
] as const;
type Section = (typeof SETTINGS_SECTIONS)[number][0];

export function SettingsPage() {
  const { pid, section } = useParams();
  const access = useAccess();
  // Tabs the person can make no use of are left out. The first one that is left is where Settings opens.
  const tabs = visibleSettings(SETTINGS_SECTIONS, access);
  const known = SETTINGS_SECTIONS.find(([id]) => id === section);
  if (!known) return <Navigate to={`/p/${pid}/settings/${tabs[0][0]}`} replace />;
  const id = known[0] as Section;
  const allowed = can(access, SETTINGS_NEEDS[id]);
  return (
    <>
      <div className="topbar">
        <h1>Settings</h1>
      </div>
      <nav className="tabs" aria-label="Settings sections" style={{ padding: "8px 20px 0", flexWrap: "wrap" }}>
        {tabs.map(([s, label]) => (
          <NavLink key={s} to={`/p/${pid}/settings/${s}`} className={({ isActive }) => `tab${isActive ? " active" : ""}`}>{label}</NavLink>
        ))}
      </nav>
      <div className="content">
        {!allowed ? (
          <Empty icon={<ShieldAlert size={20} />} title="You cannot use this page">{needsText(SETTINGS_NEEDS[id])}. Ask an admin of the project, or the owner of this Testbench.</Empty>
        ) : id === "data" ? (
          <BackupPage embedded />
        ) : id === "import" ? (
          <ImportSection pid={Number(pid)} />
        ) : (
          <div style={{ padding: 20, display: "flex", flexDirection: "column", gap: 16, maxWidth: 760 }}>
            {id === "agent" && <><AgentAccess pid={Number(pid)} /><CiTokens pid={String(pid)} /><ProposalAccess pid={Number(pid)} /><RequestAccess pid={Number(pid)} /><TestAccount pid={Number(pid)} /></>}
            {id === "project" && <ProjectSection pid={Number(pid)} />}
            {id === "members" && <MembersSection pid={Number(pid)} />}
            {id === "shortcuts" && <Shortcuts />}
            {id === "account" && <><YourName /><Appearance /><Account /></>}
          </div>
        )}
      </div>
    </>
  );
}

// ---------- Import ----------

/**
 * Every import of the project in one place (UI round 2026-12-01): an audit package, requirements, and automated results. No other page has an import button; they link
 * here (web/src/importLink.tsx), and /settings/import#<section> scrolls to that section. Restoring a backup is not an import: it replaces everything, and is under Data.
 */
function ImportSection({ pid }: { pid: number }) {
  const { hash } = useLocation();
  const [audit, setAudit] = useState(false);
  const [requirements, setRequirements] = useState(false);
  useEffect(() => { if (hash) document.getElementById(hash.slice(1))?.scrollIntoView(); }, [hash]);
  return (
    <div style={{ padding: 20, display: "flex", flexDirection: "column", gap: 16, maxWidth: 1400 }}>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(420px, 100%), 1fr))", gap: 16, alignItems: "start" }}>
        <section id="audit" aria-label="Audit package">
          <Card icon={<Upload size={15} />} title="Audit package">
            <span className="muted">A package from a test agent or an audit: bug reports, observations, a test plan and manual tests. Everything comes in as a proposal for you to review.</span>
            <div><Button needs="tester" variant="primary" onClick={() => setAudit(true)}><Upload size={14} /> Import audit package</Button></div>
          </Card>
        </section>
        <section id="requirements" aria-label="Requirements">
          <Card icon={<Upload size={15} />} title="Requirements">
            <span className="muted">Requirements from a JSON file. You see what would change before anything is written, and new requirements come in as drafts for you to approve.</span>
            <div><Button needs="tester" onClick={() => setRequirements(true)}><Upload size={14} /> Import requirements</Button></div>
          </Card>
        </section>
      </div>
      <section id="results" aria-label="Automated results" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <ImportResults />
      </section>
      {audit && <ImportModal pid={String(pid)} onClose={() => setAudit(false)} />}
      {requirements && <ImportRequirementsModal pid={String(pid)} onClose={() => setRequirements(false)} />}
    </div>
  );
}

// ---------- Agent access ----------

function AgentAccess({ pid }: { pid: number }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState("");
  // The new token lives in this state only: not in the query cache, not in storage, not in the URL.
  const [fresh, setFresh] = useState<NewAgentToken | null>(null);
  const [copied, setCopied] = useState(false);
  const [revoking, setRevoking] = useState<AgentToken | null>(null);
  const key = ["agent-tokens", pid];
  // Refetched every 15 seconds while the page is open, so "Last used" follows an agent that is working.
  const { data: tokens, isLoading } = useQuery({ queryKey: key, queryFn: () => api.get<AgentToken[]>(`/api/projects/${pid}/agent/tokens`), refetchInterval: 15_000 });
  const create = useMutation({ mutationFn: (n: string) => api.post<NewAgentToken>(`/api/projects/${pid}/agent/tokens`, { name: n }) });
  const revoke = useMutation({
    mutationFn: (id: number) => api.post(`/api/agent-tokens/${id}/revoke`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: key }); setRevoking(null); toast("success", "Token revoked"); },
    onError: (e: Error) => toast("error", e.message),
  });

  const submit = async () => {
    if (!name.trim()) return;
    try {
      const t = await create.mutateAsync(name.trim());
      create.reset(); // drop the answer, which holds the token, from the mutation cache
      setFresh(t);
      setCopied(false);
      setName("");
      qc.invalidateQueries({ queryKey: key });
    } catch (e) {
      toast("error", (e as Error).message);
    }
  };
  const copy = async () => {
    if (!fresh) return;
    try {
      await navigator.clipboard.writeText(fresh.token);
      setCopied(true);
    } catch {
      toast("error", "Could not copy. Select the token and copy it by hand.");
    }
  };

  const active = tokens?.filter((t) => !t.revokedAt) ?? [];
  return (
    <>
      <Card icon={<KeyRound size={15} />} title="Agent tokens">
        <div className="muted">
          A test agent reads this project's active requirements with a token. The token opens that one read-only route and nothing else: no other route,
          no write, no other project. It is shown once, when you create it. Testbench keeps only a hash, so a lost token cannot be shown again: revoke it and make a new one.
        </div>
        <form className="row" style={{ gap: 8, flexWrap: "wrap" }} onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <input id="token-name" aria-label="Token name" className="input" style={{ flex: "1 1 220px", maxWidth: 320 }} value={name} maxLength={200} onChange={(e) => setName(e.target.value)} placeholder="Name, for example qa-agent" />
          <Button variant="primary" type="submit" disabled={!name.trim() || create.isPending}><KeyRound size={14} /> Create token</Button>
        </form>

        {fresh && (
          <div role="status" className="card" style={{ padding: 12, background: "var(--bg)", borderColor: "var(--blocked-fg)" }}>
            <div className="row" style={{ gap: 8, alignItems: "flex-start", color: "var(--blocked-fg)" }}>
              <ShieldAlert size={16} style={{ flexShrink: 0, marginTop: 2 }} />
              <span style={{ color: "var(--text-2)" }}>
                Copy <strong>{fresh.name}</strong> now. It is not shown again. Keep it in an environment variable or a secret, never in a file in a repository.
              </span>
            </div>
            <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: "wrap" }}>
              <code className="inline mono" style={{ wordBreak: "break-all", userSelect: "all" }}>{fresh.token}</code>
              <Button size="sm" onClick={copy}>{copied ? <Check size={13} /> : <Copy size={13} />} {copied ? "Copied" : "Copy"}</Button>
              <Button variant="ghost" size="sm" onClick={() => setFresh(null)}>I have saved it</Button>
            </div>
          </div>
        )}
      </Card>

      <Card title={`Tokens for this project${tokens ? ` (${active.length} active)` : ""}`}>
        {isLoading ? null : !tokens?.length ? (
          <Empty icon={<KeyRound size={20} />} title="No tokens yet">Create one above, then give it to your agent as an environment variable.</Empty>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table className="table" style={{ width: "100%" }}>
              <thead>
                <tr><th style={{ textAlign: "left" }}>Name</th><th style={{ textAlign: "left" }}>Token</th><th style={{ textAlign: "left" }}>Created</th><th style={{ textAlign: "left" }}>Last used</th><th style={{ textAlign: "left" }}>Status</th><th><span className="sr-only" style={{ position: "absolute", left: -9999 }}>Actions</span></th></tr>
              </thead>
              <tbody>
                {tokens.map((t) => (
                  <tr key={t.id} style={t.revokedAt ? { color: "var(--text-3)" } : undefined}>
                    <td>{t.name}</td>
                    <td><code className="inline">{t.prefix}…</code></td>
                    <td>{timeAgo(t.createdAt)}</td>
                    <td>{t.lastUsedAt ? timeAgo(t.lastUsedAt) : "never"}</td>
                    <td>{t.revokedAt ? `Revoked ${timeAgo(t.revokedAt)}` : "Active"}</td>
                    <td style={{ textAlign: "right" }}>
                      {!t.revokedAt && <Button size="sm" aria-label={`Revoke ${t.name}`} onClick={() => setRevoking(t)}><Trash2 size={13} /> Revoke</Button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="faint" style={{ fontSize: "var(--fs-md)" }}>A project can have five active tokens. Revoking is the only way to end one; there is no expiry yet.</div>
      </Card>

      <Card title="Using a token">
        <div className="muted">The agent sends it as a Bearer token. Read it from an environment variable, and put only the variable's name in the agent's configuration.</div>
        <pre className="mono" style={{ margin: 0, padding: 10, background: "var(--bg)", border: "1px solid var(--border)", borderRadius: "var(--radius)", overflowX: "auto" }}>
{`GET ${window.location.origin}/api/agent/projects/${pid}/requirements
Authorization: Bearer $TESTBENCH_API_TOKEN`}
        </pre>
      </Card>

      {revoking && (
        <ConfirmModal
          title={`Revoke "${revoking.name}"?`}
          confirmLabel="Revoke token"
          busy={revoke.isPending}
          onConfirm={() => revoke.mutate(revoking.id)}
          onClose={() => setRevoking(null)}
        >
          <p style={{ margin: 0 }}>An agent using <code className="inline">{revoking.prefix}…</code> gets an error from the next request. This cannot be undone; make a new token if it is still needed.</p>
        </ConfirmModal>
      )}
    </>
  );
}

// ---------- Requirement proposals ----------

interface ProposeToken { id: number; name: string; prefix: string; createdAt: string; lastUsedAt: string | null; revokedAt: string | null }
interface NewProposeToken extends ProposeToken { token: string }

/**
 * Lets a test agent suggest requirements. Off until you switch it on, here, for the whole installation. A proposal token can create proposals and nothing else:
 * it cannot read requirements, and only a person approves, edits or rejects a proposal. Like the read token it is shown once and only its hash is kept.
 */
interface TestAccountView { loginUrl: string; username: string; passwordHint: string; updatedAt: string }

/** The project's test account (server/testaccounts.ts): the login a discover's login script uses, so the agent never sees the password. The password goes in and never comes back. */
function TestAccount({ pid }: { pid: number }) {
  const qc = useQueryClient();
  const toast = useToast();
  const key = ["test-account", pid];
  const { data } = useQuery({ queryKey: key, queryFn: () => api.get<{ testAccount: TestAccountView | null }>(`/api/projects/${pid}/test-account`) });
  const stored = data?.testAccount ?? null;
  const [loginUrl, setLoginUrl] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [removing, setRemoving] = useState(false);
  useEffect(() => { setLoginUrl(stored?.loginUrl ?? ""); setUsername(stored?.username ?? ""); }, [stored?.loginUrl, stored?.username]);
  const save = useMutation({
    mutationFn: () => api.put(`/api/projects/${pid}/test-account`, { loginUrl, username, ...(password ? { password } : {}) }),
    onSuccess: () => { setPassword(""); save.reset(); qc.invalidateQueries({ queryKey: key }); toast("success", "Test account saved"); },
    onError: (e: Error) => toast("error", e.message),
  });
  const remove = useMutation({
    mutationFn: () => api.del(`/api/projects/${pid}/test-account`),
    onSuccess: () => { setRemoving(false); qc.invalidateQueries({ queryKey: key }); toast("success", "Test account removed"); },
    onError: (e: Error) => toast("error", e.message),
  });
  return (
    <Card icon={<LogIn size={15} />} title="Test account for the agent">
      <div className="muted">
        With a test account here, a discover logs in by itself: a fixed script fetches it and logs in, and the agent never sees the password. Without one, or on a production address, the
        agent stops once and asks you to log in yourself. Use an account that can be lost or reset: anyone with a request token and a shell could fetch it.
      </div>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} style={{ display: "grid", gap: 8, maxWidth: 420 }}>
        <label htmlFor="ta-url">Login address</label>
        <input id="ta-url" className="input" type="url" value={loginUrl} maxLength={2000} onChange={(e) => setLoginUrl(e.target.value)} placeholder="https://staging.example.com/login" required />
        <label htmlFor="ta-user">User name</label>
        <input id="ta-user" className="input" value={username} maxLength={200} autoComplete="off" onChange={(e) => setUsername(e.target.value)} required />
        <label htmlFor="ta-pass">Password</label>
        <input id="ta-pass" className="input" type="password" value={password} maxLength={500} autoComplete="new-password" onChange={(e) => setPassword(e.target.value)}
          placeholder={stored ? `Stored (${stored.passwordHint}). Leave empty to keep it.` : ""} required={!stored} />
        <div style={{ display: "flex", gap: 8 }}>
          <Button variant="primary" type="submit" disabled={save.isPending || !loginUrl.trim() || !username.trim() || (!stored && !password)}>{stored ? "Save changes" : "Save test account"}</Button>
          {stored && <Button type="button" onClick={() => setRemoving(true)}><Trash2 size={13} /> Remove</Button>}
        </div>
        {stored && <div className="muted">Saved {timeAgo(stored.updatedAt)}.</div>}
      </form>
      {removing && (
        <ConfirmModal title="Remove the test account?" confirmLabel="Remove" busy={remove.isPending} onConfirm={() => remove.mutate()} onClose={() => setRemoving(false)}>
          The agent will stop and ask you to log in yourself.
        </ConfirmModal>
      )}
    </Card>
  );
}

function ProposalAccess({ pid }: { pid: number }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState("");
  const [fresh, setFresh] = useState<NewProposeToken | null>(null);
  const [copied, setCopied] = useState(false);
  const [revoking, setRevoking] = useState<ProposeToken | null>(null);
  const key = ["propose-tokens", pid];
  const { data: setting } = useQuery({ queryKey: ["agent-proposals"], queryFn: () => api.get<{ enabled: boolean }>("/api/settings/agent-proposals") });
  const enabled = !!setting?.enabled;
  const { data: tokens } = useQuery({ queryKey: key, queryFn: () => api.get<ProposeToken[]>(`/api/projects/${pid}/propose-tokens`), refetchInterval: 15_000 });
  const toggle = useMutation({
    mutationFn: (on: boolean) => api.put<{ enabled: boolean }>("/api/settings/agent-proposals", { enabled: on }),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ["agent-proposals"] }); toast("success", r.enabled ? "Agent proposals are on" : "Agent proposals are off"); },
    onError: (e: Error) => toast("error", e.message),
  });
  const create = useMutation({ mutationFn: (n: string) => api.post<NewProposeToken>(`/api/projects/${pid}/propose-tokens`, { name: n }) });
  const revoke = useMutation({
    mutationFn: (id: number) => api.post(`/api/propose-tokens/${id}/revoke`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: key }); setRevoking(null); toast("success", "Token revoked"); },
    onError: (e: Error) => toast("error", e.message),
  });
  const submit = async () => {
    if (!name.trim()) return;
    try {
      const t = await create.mutateAsync(name.trim());
      create.reset(); // drop the answer, which holds the token, from the mutation cache
      setFresh(t); setCopied(false); setName("");
      qc.invalidateQueries({ queryKey: key });
    } catch (e) {
      toast("error", (e as Error).message);
    }
  };
  const copy = async () => {
    if (!fresh) return;
    try { await navigator.clipboard.writeText(fresh.token); setCopied(true); } catch { toast("error", "Could not copy. Select the token and copy it by hand."); }
  };
  const active = tokens?.filter((t) => !t.revokedAt) ?? [];
  return (
    <>
      <Card icon={<KeyRound size={15} />} title="Requirement proposals">
        <div className="muted">
          A test agent can suggest new requirements. They are <strong>proposals</strong>, kept apart from your requirements: nothing changes until a person approves one under Requirements, Proposals.
          A proposal token can create proposals and nothing else. It cannot read requirements, and it cannot approve, edit or reject anything.
        </div>
        <div className="row" style={{ gap: 12, flexWrap: "wrap" }}>
          <span role="status">Agent proposals are <strong>{enabled ? "on" : "off"}</strong> for this installation.</span>
          <Button variant={enabled ? "secondary" : "primary"} needs="owner" disabled={toggle.isPending || !setting} onClick={() => toggle.mutate(!enabled)}>{enabled ? "Switch off" : "Switch on"}</Button>
        </div>
        {enabled && (
          <>
            <form className="row" style={{ gap: 8, flexWrap: "wrap" }} onSubmit={(e) => { e.preventDefault(); submit(); }}>
              <input aria-label="Proposal token name" className="input" style={{ flex: "1 1 220px", maxWidth: 320 }} value={name} maxLength={200} onChange={(e) => setName(e.target.value)} placeholder="Name, for example qa-agent" />
              <Button variant="primary" type="submit" disabled={!name.trim() || create.isPending}><KeyRound size={14} /> Create proposal token</Button>
            </form>
            {fresh && (
              <div role="status" className="card" style={{ padding: 12, background: "var(--bg)", borderColor: "var(--blocked-fg)" }}>
                <div className="row" style={{ gap: 8, alignItems: "flex-start", color: "var(--blocked-fg)" }}>
                  <ShieldAlert size={16} style={{ flexShrink: 0, marginTop: 2 }} />
                  <span style={{ color: "var(--text-2)" }}>Copy <strong>{fresh.name}</strong> now. It is not shown again. Keep it in an environment variable or a secret, never in a file in a repository.</span>
                </div>
                <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: "wrap" }}>
                  <code className="inline mono" style={{ wordBreak: "break-all", userSelect: "all" }}>{fresh.token}</code>
                  <Button size="sm" onClick={copy}>{copied ? <Check size={13} /> : <Copy size={13} />} {copied ? "Copied" : "Copy"}</Button>
                  <Button variant="ghost" size="sm" onClick={() => setFresh(null)}>I have saved it</Button>
                </div>
              </div>
            )}
          </>
        )}
      </Card>

      {enabled && (
        <Card title={`Proposal tokens for this project${tokens ? ` (${active.length} active)` : ""}`}>
          {!tokens?.length ? (
            <Empty icon={<KeyRound size={20} />} title="No proposal tokens yet">Create one above, then give it to your agent as an environment variable.</Empty>
          ) : (
            <div style={{ overflowX: "auto" }}>
              <table className="table" style={{ width: "100%" }}>
                <thead><tr><th style={{ textAlign: "left" }}>Name</th><th style={{ textAlign: "left" }}>Token</th><th style={{ textAlign: "left" }}>Created</th><th style={{ textAlign: "left" }}>Last used</th><th style={{ textAlign: "left" }}>Status</th><th><span className="sr-only" style={{ position: "absolute", left: -9999 }}>Actions</span></th></tr></thead>
                <tbody>
                  {tokens.map((t) => (
                    <tr key={t.id} style={t.revokedAt ? { color: "var(--text-3)" } : undefined}>
                      <td>{t.name}</td><td><code className="inline">{t.prefix}…</code></td><td>{timeAgo(t.createdAt)}</td><td>{t.lastUsedAt ? timeAgo(t.lastUsedAt) : "never"}</td>
                      <td>{t.revokedAt ? `Revoked ${timeAgo(t.revokedAt)}` : "Active"}</td>
                      <td style={{ textAlign: "right" }}>{!t.revokedAt && <Button size="sm" aria-label={`Revoke ${t.name}`} onClick={() => setRevoking(t)}><Trash2 size={13} /> Revoke</Button>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="faint" style={{ fontSize: "var(--fs-md)" }}>A project can have three active proposal tokens. Revoking is the only way to end one.</div>
          <pre className="mono" style={{ margin: 0, padding: 10, background: "var(--bg)", border: "1px solid var(--border)", borderRadius: "var(--radius)", overflowX: "auto" }}>
{`POST ${window.location.origin}/api/agent/projects/${pid}/requirement-proposals
Authorization: Bearer $TESTBENCH_PROPOSE_TOKEN
Content-Type: application/json

[{ "title": "...", "rationale": "...", "suggestedPriority": "high", "observations": ["OBS-3"] }]`}
          </pre>
        </Card>
      )}

      {revoking && (
        <ConfirmModal title={`Revoke "${revoking.name}"?`} confirmLabel="Revoke token" busy={revoke.isPending} onConfirm={() => revoke.mutate(revoking.id)} onClose={() => setRevoking(null)}>
          <p style={{ margin: 0 }}>An agent using <code className="inline">{revoking.prefix}…</code> gets an error from the next request. This cannot be undone; make a new token if it is still needed.</p>
        </ConfirmModal>
      )}
    </>
  );
}

/**
 * Lets a test agent work through the requests people make of it (Requests): fetch the waiting ones, take one, say it is done. A request token opens
 * those three routes of this project and nothing else: it cannot make or cancel a request, read requirements, or decide anything. Like the other tokens it is shown once
 * and only its hash is kept.
 */
function RequestAccess({ pid }: { pid: number }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState("");
  const [fresh, setFresh] = useState<NewProposeToken | null>(null);
  const [copied, setCopied] = useState(false);
  const [revoking, setRevoking] = useState<ProposeToken | null>(null);
  const key = ["request-tokens", pid];
  const { data: tokens } = useQuery({ queryKey: key, queryFn: () => api.get<ProposeToken[]>(`/api/projects/${pid}/request-tokens`), refetchInterval: 15_000 });
  const create = useMutation({ mutationFn: (n: string) => api.post<NewProposeToken>(`/api/projects/${pid}/request-tokens`, { name: n }) });
  const revoke = useMutation({
    mutationFn: (id: number) => api.post(`/api/request-tokens/${id}/revoke`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: key }); setRevoking(null); toast("success", "Token revoked"); },
    onError: (e: Error) => toast("error", e.message),
  });
  const submit = async () => {
    if (!name.trim()) return;
    try {
      const t = await create.mutateAsync(name.trim());
      create.reset(); // drop the answer, which holds the token, from the mutation cache
      setFresh(t); setCopied(false); setName("");
      qc.invalidateQueries({ queryKey: key });
    } catch (e) {
      toast("error", (e as Error).message);
    }
  };
  const copy = async () => {
    if (!fresh) return;
    try { await navigator.clipboard.writeText(fresh.token); setCopied(true); } catch { toast("error", "Could not copy. Select the token and copy it by hand."); }
  };
  const active = tokens?.filter((t) => !t.revokedAt) ?? [];
  const { data: results } = useQuery({ queryKey: ["agent-results"], queryFn: () => api.get<{ enabled: boolean }>("/api/settings/agent-results") });
  const resultsOn = !!results?.enabled;
  const switchResults = useMutation({
    mutationFn: (on: boolean) => api.put<{ enabled: boolean }>("/api/settings/agent-results", { enabled: on }),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ["agent-results"] }); toast("success", r.enabled ? "Agent results are on" : "Agent results are off"); },
    onError: (e: Error) => toast("error", e.message),
  });
  return (
    <>
      <Card icon={<KeyRound size={15} />} title="Requests to a test agent">
        <div className="muted">
          People can ask a test agent to look at a web address, or to run the failed tests of a run again (Requests). <strong>Testbench starts nothing.</strong> An agent with a
          request token fetches the waiting requests, takes one and says when it is done. The token cannot make or cancel a request, read requirements, or decide anything.
        </div>
        <div className="muted">
          <strong>Agent results.</strong> An agent that ran the failed tests of a re-run can hand in the report. It becomes a <strong>run marked as the agent's</strong>, linked to the request, and its results count like any
          others. It takes only the report of a re-run that its own token took, once, and only with tests the request named. An agent that was asked to run chosen test cases can report a result for each one
          (each test case once, never over a result a person has set or changed); those results are marked with the agent's name, and a person reviews them and finishes the run.
          It can also hand in the <strong>Playwright report</strong> of the automated tests of those test cases, once per request. It becomes a separate run marked as the agent's: it reaches a spec by its file name and a test
          case by the link TestBench already has (a test in a spec file of the request gets the case of that spec); tags and titles in the report link nothing, and the results of the manual run are not touched.
          They count at once for the status of a test case, for coverage and for requirements. <strong>Agent results must be enabled before an agent can report results for a run.</strong> It is off until the owner switches it on.
        </div>
        <div className="row" style={{ gap: 12, flexWrap: "wrap" }}>
          <span role="status">Agent results are <strong>{resultsOn ? "on" : "off"}</strong> for this installation.</span>
          <Button variant={resultsOn ? "secondary" : "primary"} needs="owner" disabled={switchResults.isPending || !results} onClick={() => switchResults.mutate(!resultsOn)}>{resultsOn ? "Switch off" : "Switch on"}</Button>
        </div>
        <form className="row" style={{ gap: 8, flexWrap: "wrap" }} onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <input aria-label="Request token name" className="input" style={{ flex: "1 1 220px", maxWidth: 320 }} value={name} maxLength={200} onChange={(e) => setName(e.target.value)} placeholder="Name, for example qa-agent" />
          <Button variant="primary" type="submit" disabled={!name.trim() || create.isPending}><KeyRound size={14} /> Create request token</Button>
        </form>
        {fresh && (
          <div role="status" className="card" style={{ padding: 12, background: "var(--bg)", borderColor: "var(--blocked-fg)" }}>
            <div className="row" style={{ gap: 8, alignItems: "flex-start", color: "var(--blocked-fg)" }}>
              <ShieldAlert size={16} style={{ flexShrink: 0, marginTop: 2 }} />
              <span style={{ color: "var(--text-2)" }}>Copy <strong>{fresh.name}</strong> now. It is not shown again. Keep it in an environment variable or a secret, never in a file in a repository.</span>
            </div>
            <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: "wrap" }}>
              <code className="inline mono" style={{ wordBreak: "break-all", userSelect: "all" }}>{fresh.token}</code>
              <Button size="sm" onClick={copy}>{copied ? <Check size={13} /> : <Copy size={13} />} {copied ? "Copied" : "Copy"}</Button>
              <Button variant="ghost" size="sm" onClick={() => setFresh(null)}>I have saved it</Button>
            </div>
          </div>
        )}
      </Card>

      <Card title={`Request tokens for this project${tokens ? ` (${active.length} active)` : ""}`}>
        {!tokens?.length ? (
          <Empty icon={<KeyRound size={20} />} title="No request tokens yet">Create one above, then give it to your agent as an environment variable.</Empty>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table className="table" style={{ width: "100%" }}>
              <thead><tr><th style={{ textAlign: "left" }}>Name</th><th style={{ textAlign: "left" }}>Token</th><th style={{ textAlign: "left" }}>Created</th><th style={{ textAlign: "left" }}>Last used</th><th style={{ textAlign: "left" }}>Status</th><th /></tr></thead>
              <tbody>
                {tokens.map((t) => (
                  <tr key={t.id} style={t.revokedAt ? { color: "var(--text-3)" } : undefined}>
                    <td>{t.name}</td><td><code className="inline">{t.prefix}…</code></td><td>{timeAgo(t.createdAt)}</td><td>{t.lastUsedAt ? timeAgo(t.lastUsedAt) : "never"}</td>
                    <td>{t.revokedAt ? `Revoked ${timeAgo(t.revokedAt)}` : "Active"}</td>
                    <td style={{ textAlign: "right" }}>{!t.revokedAt && <Button size="sm" aria-label={`Revoke ${t.name}`} onClick={() => setRevoking(t)}><Trash2 size={13} /> Revoke</Button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="faint" style={{ fontSize: "var(--fs-md)" }}>A project can have three active request tokens. Revoking is the only way to end one.</div>
        <pre className="mono" style={{ margin: 0, padding: 10, background: "var(--bg)", border: "1px solid var(--border)", borderRadius: "var(--radius)", overflowX: "auto" }}>
{`GET  ${window.location.origin}/api/agent/projects/${pid}/requests
POST ${window.location.origin}/api/agent/projects/${pid}/requests/<id>/claim
POST ${window.location.origin}/api/agent/projects/${pid}/requests/<id>/result     the Playwright JSON report of a re-run (when switched on)
POST ${window.location.origin}/api/agent/projects/${pid}/requests/<id>/complete   {"note": "...", "resultRunId": 12}
Authorization: Bearer $TESTBENCH_REQUEST_TOKEN`}
        </pre>
      </Card>

      {revoking && (
        <ConfirmModal title={`Revoke "${revoking.name}"?`} confirmLabel="Revoke token" busy={revoke.isPending} onConfirm={() => revoke.mutate(revoking.id)} onClose={() => setRevoking(null)}>
          <p style={{ margin: 0 }}>An agent using <code className="inline">{revoking.prefix}…</code> gets an error from the next request. This cannot be undone; make a new token if it is still needed.</p>
        </ConfirmModal>
      )}
    </>
  );
}

// ---------- Project ----------

function ProjectSection({ pid }: { pid: number }) {
  const { data: projects } = useQuery({ queryKey: ["projects"], queryFn: () => api.get<Project[]>("/api/projects") });
  const project = projects?.find((p) => p.id === pid);
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  if (!project) return null;
  return (
    <>
      <Card title="This project">
        <div className="row" style={{ gap: 28, flexWrap: "wrap" }}>
          <div className="stat"><span className="value">{project.name}</span><span className="label">name</span></div>
          <div className="stat"><span className="value mono">{project.key}</span><span className="label">key</span></div>
          <div className="stat"><span className="value mono">{project.id}</span><span className="label">id</span></div>
          <div className="stat"><span className="value">{project.case_count}</span><span className="label">cases</span></div>
          <div className="stat"><span className="value">{project.run_count}</span><span className="label">runs</span></div>
        </div>
        <div className="faint" style={{ fontSize: "var(--fs-md)" }}>
          The id is what an agent's configuration calls <code className="inline">projectId</code>, and what the API addresses contain (<code className="inline">/api/projects/{project.id}/…</code>).
          The key is what case IDs use. The id never changes, even when the project is renamed.
        </div>
        <div className="row"><Button onClick={() => setRenaming(true)}><Pencil size={14} /> Rename</Button></div>
      </Card>
      <TestRepoCard pid={pid} />
      <Card title="Delete this project">
        <div className="muted">Permanently deletes the project and everything in it. You are asked to type the key first, and a backup is saved before when automatic backups are on.</div>
        <div className="row"><Button style={{ color: "var(--failed-fg)" }} onClick={() => setDeleting(true)}><Trash2 size={14} /> Delete this project…</Button></div>
      </Card>
      {renaming && <RenameProjectModal project={project} onClose={() => setRenaming(false)} />}
      {deleting && <DeleteProjectModal project={project} onClose={() => setDeleting(false)} />}
    </>
  );
}

// ---------- Keyboard shortcuts ----------

const SHORTCUTS: [string, [string, string][]][] = [
  ["Go to (anywhere in a project)", NAV_SHORTCUTS.map((s) => [s.key, s.label] as [string, string])],
  ...PAGE_SHORTCUTS,
];

function Shortcuts() {
  return (
    <Card title="Keyboard shortcuts">
      <div className="muted">Single keys. They are ignored while you type in a field, with Ctrl, Cmd or Alt held, or while a dialog is open. When a page uses the same key itself (S marks a result as skipped on a run), the page wins.</div>
      {SHORTCUTS.map(([group, rows]) => (
        <div key={group}>
          <div style={{ fontWeight: 500, marginBottom: 4 }}>{group}</div>
          <div style={{ display: "grid", gridTemplateColumns: "110px 1fr", gap: "4px 12px" }}>
            {rows.map(([k, what]) => (
              <div key={k} style={{ display: "contents" }}><span><Kbd>{k}</Kbd></span><span className="muted">{what}</span></div>
            ))}
          </div>
        </div>
      ))}
    </Card>
  );
}

// ---------- Account ----------

const THEMES: [Theme, string][] = [["system", "System"], ["light", "Light"], ["dark", "Dark"]];

function Appearance() {
  const [theme, setChoice] = useState<Theme>(getTheme());
  return (
    <Card title="Appearance">
      <div className="muted">System follows your operating system. The choice is kept in this browser only.</div>
      <div className="tabs" role="radiogroup" aria-label="Colour theme">
        {THEMES.map(([value, label]) => (
          <button key={value} type="button" role="radio" aria-checked={theme === value} className={`tab${theme === value ? " active" : ""}`} onClick={() => { setTheme(value); setChoice(value); }}>{label}</button>
        ))}
      </div>
    </Card>
  );
}

/**
 * The name Testbench records on what you do: created by, approved by and the change log of a requirement. With an account it is the name of that account; without,
 * what you type here. Neither is verified: the name is not checked against a real person, and one account can be shared.
 */
function YourName() {
  const qc = useQueryClient();
  const toast = useToast();
  const { data } = useQuery({ queryKey: ["display-name"], queryFn: () => api.get<DisplayName>("/api/settings/display-name") });
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? data?.name ?? "";
  const dirty = draft !== null && draft.trim() !== (data?.name ?? "");
  const save = useMutation({
    mutationFn: (n: string) => api.put<DisplayName>("/api/settings/display-name", { name: n }),
    onSuccess: (r) => { qc.setQueryData(["display-name"], r); setDraft(null); toast("success", r.name ? `Saved. Changes are recorded as ${r.name}.` : "Name cleared"); },
    onError: (e: Error) => toast("error", e.message),
  });
  return (
    <Card icon={<Pencil size={15} />} title="Your name">
      <div className="muted">
        {data?.source === "account"
          ? <>Recorded on what you do: who created or approved a requirement, and the change log. It is recorded using your account, as the name you gave it. Testbench does not check that it is your real name.</>
          : <>Recorded on what you do: who created or approved a requirement, and the change log. There are no accounts here, so this is the name you type, and nothing checks it.</>}
      </div>
      <form className="row" style={{ gap: 8, flexWrap: "wrap" }} onSubmit={(e) => { e.preventDefault(); if (dirty) save.mutate(value.trim()); }}>
        <label className="sr-only" style={{ position: "absolute", left: -9999 }} htmlFor="display-name">Your name</label>
        <input id="display-name" className="input" style={{ flex: "1 1 220px", maxWidth: 320 }} value={value} maxLength={80} placeholder="For example Anna Berg" onChange={(e) => setDraft(e.target.value)} />
        <Button variant="primary" type="submit" disabled={!dirty || save.isPending}>Save</Button>
      </form>
      <div className="faint" style={{ fontSize: "var(--fs-md)" }} role="status">
        {data ? (data.name ? <>Changes are recorded as <strong>{data.recordedAs}</strong>.</> : <>No name is set, so changes are recorded as “{data.recordedAs}”.</>) : null}
      </div>
    </Card>
  );
}

function Account() {
  const { data: auth } = useQuery({ queryKey: ["auth"], queryFn: () => api.get<{ enabled: boolean; authenticated: boolean; mode?: string; user?: { name: string; email: string; isOwner: boolean } }>("/api/auth/status"), staleTime: 60_000 });
  return (
    <Card icon={<LogOut size={15} />} title="Account">
      {auth?.enabled ? (
        <>
          <div className="muted">
            {auth.mode === "accounts" && auth.user
              ? <>You are signed in as <strong>{auth.user.name}</strong> ({auth.user.email}){auth.user.isOwner ? ", the owner of this Testbench" : ""}.</>
              : "This Testbench is protected with a password, and you are signed in."}
          </div>
          {auth.mode === "accounts" && <div className="muted"><Link to="/account">Your account</Link>: change your email or password, and see where you are signed in.</div>}
          {auth.mode === "accounts" && auth.user?.isOwner && <div className="muted"><Link to="/admin/accounts">Administration</Link>: everyone's accounts, invitations, password reset links, and the audit log.</div>}
          <div className="row">
            <Button onClick={async () => { await api.post("/api/logout"); window.location.href = "/login"; }}><LogOut size={14} /> Sign out</Button>
          </div>
        </>
      ) : (
        <div className="muted">Password protection is off, so there is nothing to sign in to. Set <code className="inline">TESTBENCH_PASSWORD</code> to turn it on.</div>
      )}
    </Card>
  );
}
