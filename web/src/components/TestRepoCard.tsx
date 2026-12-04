import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, FolderGit2, Plus } from "lucide-react";
import { api, type GithubSource } from "../api";
import { AddSourceModal } from "../pages/Import";
import { Button } from "./Button";
import { Card } from "./Card";
import { Modal, useToast } from "./ui";

/**
 * The project's test repository (server/testrepo.ts): one of its connected GitHub repositories, where the project's test cases live as Playwright specs. The agent writes specs there
 * (e2e/tests/discover/ and e2e/tests/code/), and the runs come back through the import of the same repository. Public or private; it may be the repository a code discover reads.
 */
export function TestRepoCard({ pid }: { pid: number }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { data: sources } = useQuery({ queryKey: ["gh-sources", String(pid)], queryFn: () => api.get<GithubSource[]>(`/api/projects/${pid}/github-sources`) });
  const [connecting, setConnecting] = useState(false);
  const [starter, setStarter] = useState(false);
  const current = sources?.find((s) => s.test_repo === 1);
  const [base, setBase] = useState<string | null>(null);
  const mark = useMutation({
    mutationFn: ({ id, on, baseBranch }: { id: number; on: boolean; baseBranch?: string }) => api.patch(`/api/github-sources/${id}/test-repo`, { testRepo: on, baseBranch }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["gh-sources", String(pid)] }); setBase(null); toast("success", "Test repository saved"); },
    onError: (e: Error) => toast("error", e.message),
  });
  const repos = [...new Map((sources ?? []).map((s) => [`${s.owner}/${s.repo}`, s])).values()]; // one row per repository, even when several workflows are connected
  return (
    <Card icon={<FolderGit2 size={15} />} title="Test repository">
      <div className="muted">
        Where this project's test cases live as Playwright specs. An agent writes new specs there on a branch of its own (<code className="inline">e2e/tests/discover/</code> from a discover,{" "}
        <code className="inline">e2e/tests/code/</code> from a code discover), under the rules you commit in <code className="inline">TESTPILOT.md</code>, and the runs come back through the
        import of the same repository. Public or private; it may also be the repository a code discover reads.
      </div>
      {repos.length === 0 ? (
        <div className="faint">No repository is connected yet.</div>
      ) : (
        <fieldset style={{ border: 0, padding: 0, margin: 0, display: "flex", flexDirection: "column", gap: 6 }} data-test-repo-choice>
          <legend className="sr-only">Test repository</legend>
          {repos.map((s) => (
            <label key={s.id} className="row" style={{ gap: 6 }}>
              <input type="radio" name="test-repo" checked={current?.owner === s.owner && current?.repo === s.repo} disabled={mark.isPending} onChange={() => mark.mutate({ id: s.id, on: true })} />
              <span className="mono">{s.owner}/{s.repo}</span>
            </label>
          ))}
          <label className="row" style={{ gap: 6 }}>
            <input type="radio" name="test-repo" checked={!current} disabled={mark.isPending || !current} onChange={() => current && mark.mutate({ id: current.id, on: false })} /> None
          </label>
        </fieldset>
      )}
      {current && (
        <div className="row" style={{ gap: 8, alignItems: "flex-end", flexWrap: "wrap" }}>
          <div className="field" style={{ margin: 0 }}>
            <label htmlFor="test-repo-base">Base branch</label>
            <input id="test-repo-base" className="input mono" style={{ width: 180 }} value={base ?? current.base_branch} maxLength={200} onChange={(e) => setBase(e.target.value)} />
          </div>
          {base !== null && base.trim() !== current.base_branch && (
            <Button needs="admin" size="sm" disabled={mark.isPending || !base.trim()} onClick={() => mark.mutate({ id: current.id, on: true, baseBranch: base.trim() })}>Save branch</Button>
          )}
        </div>
      )}
      <div className="row" style={{ gap: 8 }}>
        <Button needs="admin" onClick={() => setConnecting(true)}><Plus size={14} /> Connect a repository</Button>
        <Button needs="admin" disabled={!current} title={current ? undefined : "Choose the test repository first"} onClick={() => setStarter(true)}>Starter files…</Button>
      </div>
      {connecting && <AddSourceModal onClose={() => setConnecting(false)} onAdded={(id) => mark.mutate({ id, on: true })} />}
      {starter && current && <StarterFiles pid={pid} repo={`${current.owner}/${current.repo}`} onClose={() => setStarter(false)} />}
    </Card>
  );
}

/** The files a person commits once to the test repository. They hold no secret: TestBench fetches the results from the repository itself. */
function StarterFiles({ pid, repo, onClose }: { pid: number; repo: string; onClose: () => void }) {
  const toast = useToast();
  const { data, error } = useQuery({ queryKey: ["test-repo-starter", pid], queryFn: () => api.get<{ files: { path: string; content: string }[] }>(`/api/projects/${pid}/test-repo/starter`) });
  const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); toast("success", "Copied"); } catch { toast("error", "Could not copy. Select the text and copy it by hand."); }
  };
  return (
    <Modal title={`Starter files for ${repo}`} onClose={onClose} width={760} footer={<Button variant="primary" onClick={onClose}>Close</Button>}>
      <div className="muted" style={{ fontSize: "var(--fs-sm)" }}>
        Commit these once to the base branch yourself, then set the repository variable <code className="inline">BASE_URL</code> to where the app runs. The workflow needs no secret:
        it keeps the results as an artifact, and TestBench imports them from this repository (turn on automatic import under Import). The agent never writes these files.
      </div>
      {error && <div role="alert" style={{ color: "var(--failed-fg)" }}>{(error as Error).message}</div>}
      {data?.files.map((f) => (
        <div key={f.path} style={{ display: "flex", flexDirection: "column", gap: 4 }} data-starter-file={f.path}>
          <div className="row" style={{ gap: 8 }}>
            <code className="inline mono">{f.path}</code>
            <span className="spacer" />
            {f.content && <Button size="sm" onClick={() => copy(f.content)} aria-label={`Copy ${f.path}`}><Copy size={13} /> Copy</Button>}
          </div>
          {f.content ? <pre className="mono" style={{ margin: 0, maxHeight: 220, overflow: "auto", fontSize: "var(--fs-sm)", padding: 8, background: "var(--surface-2)", borderRadius: 6 }}>{f.content}</pre> : <span className="faint">an empty file, so the folder exists</span>}
        </div>
      ))}
    </Modal>
  );
}
