import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound } from "lucide-react";
import { api, timeAgo } from "../api";
import { ConfirmModal, useToast } from "./ui";
import { Button } from "./Button";

interface CiToken { id: number; name: string; prefix: string; createdAt: string; lastUsedAt: string | null; revokedAt: string | null }

/** API tokens for CI, in Settings under Agent access. A token is shown once, when it is made; only a hash is kept. */
export function CiTokens({ pid }: { pid: string }) {
  const toast = useToast();
  const qc = useQueryClient();
  const { data: tokens } = useQuery({ queryKey: ["ci-tokens", pid], queryFn: () => api.get<CiToken[]>(`/api/projects/${pid}/ci/tokens`) });
  const [name, setName] = useState("GitHub Actions");
  const [made, setMade] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<CiToken | null>(null);
  const reload = () => qc.invalidateQueries({ queryKey: ["ci-tokens", pid] });
  const create = () => api.post<{ token: string }>(`/api/projects/${pid}/ci/tokens`, { name }).then((r) => { setMade(r.token); reload(); }).catch((e: Error) => toast("error", e.message));
  const copy = (text: string) => { try { void navigator.clipboard.writeText(text).then(() => toast("success", "Copied"), () => toast("error", "Could not copy")); } catch { toast("error", "Could not copy"); } };
  const active = (tokens ?? []).filter((t) => !t.revokedAt);
  return (
    <section className="card" style={{ padding: 16 }} aria-label="CI tokens">
      <div className="col" style={{ gap: 14 }}>
        <h3 style={{ margin: 0 }}>CI: send test results here</h3>
        <div className="faint" style={{ fontSize: "var(--fs-md)" }}>
          Your CI posts test results to <span className="mono">/api/projects/{pid}/ci/test-results</span> with <span className="mono">Authorization: Bearer &lt;token&gt;</span>.
          A failed test becomes one bug, keyed by its test key; later failures are added to it. A test that turns green is only marked "may be resolved". A token works for this project only.
        </div>
        {made && (
          <div className="card" style={{ padding: 12, borderColor: "var(--accent)", display: "grid", gap: 8 }}>
            <strong>Copy the token now. It is not shown again.</strong>
            <div className="row" style={{ gap: 8 }}>
              <input className="input grow mono" readOnly aria-label="New token" value={made} onFocus={(e) => e.currentTarget.select()} />
              <Button onClick={() => copy(made)}>Copy</Button>
            </div>
            <div className="faint" style={{ fontSize: "var(--fs-sm)" }}>Store it as a secret in your CI (for GitHub Actions: <span className="mono">TESTBENCH_API_TOKEN</span>, with the address in <span className="mono">TESTBENCH_URL</span>), never in the code. Project number for <span className="mono">TESTBENCH_PROJECT_ID</span>: <span className="mono">{pid}</span>.</div>
          </div>
        )}
        <div className="row" style={{ gap: 8 }}>
          <input className="input grow" aria-label="Token name" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="Name, for example GitHub Actions" />
          <Button needs="admin" variant="primary" disabled={!name.trim()} onClick={create}><KeyRound size={14} /> Create token</Button>
        </div>
        <div className="field">
          <div className="section-label">Tokens</div>
          {!tokens?.length && <span className="faint">No tokens yet.</span>}
          {tokens?.map((t) => (
            <div key={t.id} className="row" style={{ gap: 8, padding: "3px 0", flexWrap: "wrap", opacity: t.revokedAt ? 0.6 : 1 }}>
              <strong>{t.name}</strong>
              <span className="mono faint">{t.prefix}…</span>
              <span className="faint">created {timeAgo(t.createdAt)}</span>
              <span className="faint">{t.lastUsedAt ? `last used ${timeAgo(t.lastUsedAt)}` : "never used"}</span>
              <span className="spacer" />
              {t.revokedAt ? <span className="chip">Revoked</span> : <Button needs="admin" size="sm" onClick={() => setRevoking(t)}>Revoke</Button>}
            </div>
          ))}
          {tokens && active.length === 0 && tokens.length > 0 && <div className="faint">No active tokens: CI cannot send results.</div>}
        </div>
      </div>
      {revoking && (
        <ConfirmModal title="Revoke this token?" confirmLabel="Revoke token" onClose={() => setRevoking(null)}
          onConfirm={() => api.post(`/api/ci-tokens/${revoking.id}/revoke`, {}).then(() => { reload(); setRevoking(null); }).catch((e: Error) => toast("error", e.message))}>
          <p style={{ margin: 0 }}>CI that uses “{revoking.name}” stops working at once and has to be given a new token. Bugs already created stay.</p>
        </ConfirmModal>
      )}
    </section>
  );
}
