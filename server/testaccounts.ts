import { db } from "./db.ts";
import { AuditError } from "./auditcommon.ts";
import { seal, tokenHint, unseal } from "./secrets.ts";

/**
 * A project's test account (one per project): the login that a discover's login script (testpilot/tools/login.mjs) uses, so that the agent never sees the password. Everything the
 * agent reads lands in its session log, so the script fetches the account and logs in on its own, and prints only whether it worked.
 *
 * The password is sealed at rest (secrets.ts) and never returned to the web: a person sees whether one is set and its last four characters. It is handed out only to the request token
 * that took a discover request of this project, never for a production target, and only for a login address on the request's own site. That is a rule and a seal, not a vault: whoever
 * holds the request token and a shell could fetch it, so use an account that can be lost or reset.
 */
export interface TestAccountView { loginUrl: string; username: string; passwordHint: string; updatedAt: string }
interface Row { login_url: string; username: string; password_enc: string; password_hint: string; updated_at: string }

const bad = (msg: string) => new AuditError(400, msg);
const row = (projectId: number) =>
  db.prepare("SELECT login_url, username, password_enc, password_hint, updated_at FROM project_test_accounts WHERE project_id = ?").get(projectId) as Row | undefined;

/** The same site: the same host with or without `www.`, on http or https (as a discover counts one origin). */
const site = (u: URL) => u.hostname.replace(/^www\./, "");
/** A host name that says production, the same rule the discover skill uses for its production question. */
export const looksProduction = (host: string) => /(^|[.-])prod(uction)?([.-]|$)/i.test(host);

function loginUrlOf(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw bad("The login address must be a full http or https address");
  }
  if (!["http:", "https:"].includes(u.protocol)) throw bad("The login address must be a full http or https address");
  if (u.username || u.password) throw bad("Leave the user name and password out of the address: give them in their own fields");
  return u;
}

export function getTestAccount(projectId: number): TestAccountView | null {
  const r = row(projectId);
  return r ? { loginUrl: r.login_url, username: r.username, passwordHint: r.password_hint, updatedAt: r.updated_at } : null;
}

/** Saves the account. A password is needed the first time; left out later, the stored one is kept. Returns what may be shown, and whether the password changed. */
export function saveTestAccount(projectId: number, input: { loginUrl: string; username: string; password?: string }) {
  const url = loginUrlOf(input.loginUrl);
  const username = input.username.trim();
  if (!username) throw bad("Give the user name of the test account");
  const before = row(projectId);
  const password = input.password ?? "";
  if (!password && !before) throw bad("Give the password of the test account");
  const enc = password ? seal(password) : before!.password_enc;
  const hint = password ? tokenHint(password) : before!.password_hint;
  db.prepare(`INSERT INTO project_test_accounts (project_id, login_url, username, password_enc, password_hint) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(project_id) DO UPDATE SET login_url = excluded.login_url, username = excluded.username, password_enc = excluded.password_enc,
      password_hint = excluded.password_hint, updated_at = datetime('now')`).run(projectId, url.href, username, enc, hint);
  return { account: getTestAccount(projectId)!, valueChanged: !!password, host: url.host };
}

export const removeTestAccount = (projectId: number) => db.prepare("DELETE FROM project_test_accounts WHERE project_id = ?").run(projectId).changes > 0;

/** The account for the login script of a discover that this token took. 404 with the reason when there is none to hand out, so the script falls back to asking the person. */
export function testAccountFor(projectId: number, requestId: number, token: { id: number }) {
  const r = db.prepare("SELECT kind, status, claimed_token_id, target_url, payload FROM agent_requests WHERE id = ? AND project_id = ?").get(requestId, projectId) as
    { kind: string; status: string; claimed_token_id: number | null; target_url: string; payload: string } | undefined;
  if (!r) throw new AuditError(404, "Request not found");
  if (r.kind !== "discover") throw new AuditError(409, "Only a discover request logs in with the test account");
  if (r.status !== "claimed" || r.claimed_token_id !== token.id) throw new AuditError(409, "The request is not taken by this token");
  let production = false;
  try {
    production = (JSON.parse(r.payload) as { options?: { production?: unknown } }).options?.production === true;
  } catch { /* a payload that is not JSON says nothing about production */ }
  const target = new URL(r.target_url);
  if (production || looksProduction(target.hostname)) throw new AuditError(404, "Not for a production target: the person logs in themselves");
  const a = row(projectId);
  if (!a) throw new AuditError(404, "No test account is stored for this project");
  if (site(new URL(a.login_url)) !== site(target)) throw new AuditError(404, "The stored login address is on another site than the request's address");
  const password = unseal(a.password_enc);
  if (password === null) throw new AuditError(404, "The stored password cannot be opened here (another key): enter it again in Settings");
  return { loginUrl: a.login_url, username: a.username, password };
}
