import "./env.ts";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import Database from "better-sqlite3";
import { ACCESS } from "../server/access.ts";

// The real server, started as a separate process with a password set. A project's test account (server/testaccounts.ts): an admin stores it, the password is sealed and never comes back,
// and only the request token that took a discover of the project gets it, for the login script, never for a production target or a login address on another site.

const ROOT = join(import.meta.dirname, "..");
const PORT = 60000 + Math.floor(Math.random() * 1000); // its own range: the other server tests use 41000 to 59000
const BASE = `http://127.0.0.1:${PORT}`;
const PASSWORD = "a long test passphrase";
const SECRET = "Sup3r-secret-test-pw"; // the test account's password: it must never be seen again outside the hand-out to the token
const JSON_H = { "Content-Type": "application/json" };
const DATA = mkdtempSync(join(tmpdir(), "tb-test-account-"));
let server: ChildProcess;
let output = "";
let cookie = "";

const call = (path: string, init: RequestInit = {}) => fetch(`${BASE}${path}`, init);
const person = (path: string, body?: unknown, method = "POST") =>
  call(path, { method, headers: { ...JSON_H, "X-Testbench": "1", Cookie: cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
const agent = (token: string | undefined, path: string, method = "GET") => call(path, { method, headers: token === undefined ? {} : { Authorization: `Bearer ${token}` } });
const ok = async <T>(res: Response) => { const raw = await res.text(); assert.ok(res.ok, raw); return JSON.parse(raw) as T; };
const rows = <T>(sql: string, ...args: unknown[]) => { const d = new Database(join(DATA, "testbench.db"), { readonly: true }); try { return d.prepare(sql).all(...args) as T[]; } finally { d.close(); } };

let p = 0;
let other = 0;
let token = "";
let token2 = "";
const account = (projectId = p) => `/api/projects/${projectId}/test-account`;
const handOut = (t: string | undefined, rid: number, projectId = p) => agent(t, `/api/agent/projects/${projectId}/requests/${rid}/test-account`);
const cancel = (rid: number) => person(`/api/agent-requests/${rid}/cancel`, {});
/** A discover that `t` has taken, at `targetUrl`. */
async function taken(t: string, targetUrl = "http://localhost:3000/", options?: unknown) {
  const r = await ok<{ id: number }>(await person(`/api/projects/${p}/agent-requests`, { kind: "discover", targetUrl, ...(options ? { options } : {}) }));
  await ok(await agent(t, `/api/agent/projects/${p}/requests/${r.id}/claim`, "POST"));
  return r.id;
}

before(async () => {
  server = spawn(process.execPath, ["--import", "tsx", join(ROOT, "server", "index.ts")], {
    cwd: ROOT, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, TESTBENCH_DATA: DATA, TESTBENCH_PORT: String(PORT), TESTBENCH_PASSWORD: PASSWORD, NODE_ENV: "production", TESTBENCH_AUTO_BACKUP: "0" },
  });
  server.stdout?.on("data", (d) => (output += d));
  server.stderr?.on("data", (d) => (output += d));
  for (let i = 0; i < 100; i++) {
    try {
      if ((await call("/api/auth/status")).ok) break;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  const login = await call("/api/login", { method: "POST", headers: { ...JSON_H, "X-Testbench": "1" }, body: JSON.stringify({ password: PASSWORD }) });
  assert.equal(login.status, 200, output);
  cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
  p = (await ok<{ id: number }>(await person("/api/projects", { name: "Account A", key: "ACA" }))).id;
  other = (await ok<{ id: number }>(await person("/api/projects", { name: "Account B", key: "ACB" }))).id;
  token = (await ok<{ token: string }>(await person(`/api/projects/${p}/request-tokens`, { name: "agent" }))).token;
  token2 = (await ok<{ token: string }>(await person(`/api/projects/${p}/request-tokens`, { name: "second" }))).token;
});
after(() => server?.kill());
// One request runs at a time in a project: every test starts with nothing waiting or taken, and with the account stored.
beforeEach(async () => {
  for (const r of await ok<{ id: number; status: string }[]>(await person(`/api/projects/${p}/agent-requests`, undefined, "GET")))
    if (r.status === "pending" || r.status === "claimed") await cancel(r.id);
  await ok(await person(account(), { loginUrl: "http://localhost:3000/login", username: "demo_user", password: SECRET }, "PUT"));
});

describe("storing the test account", () => {
  it("seals the password at rest and never returns it: the web sees only the last four characters", async () => {
    const saved = await ok<{ testAccount: Record<string, unknown> }>(await person(account(), undefined, "GET"));
    assert.deepEqual(Object.keys(saved.testAccount).sort(), ["loginUrl", "passwordHint", "updatedAt", "username"]);
    assert.equal(saved.testAccount.passwordHint, `…${SECRET.slice(-4)}`);
    assert.ok(!JSON.stringify(saved).includes(SECRET));
    const [stored] = rows<{ password_enc: string }>("SELECT password_enc FROM project_test_accounts WHERE project_id = ?", p);
    assert.match(stored.password_enc, /^v1:/);
    assert.ok(!stored.password_enc.includes(SECRET));
  });

  it("needs a password the first time, keeps the stored one when it is left out later, and refuses an address with a login in it", async () => {
    assert.equal((await person(account(other), { loginUrl: "http://localhost:3000/login", username: "x" }, "PUT")).status, 400);
    await ok(await person(account(), { loginUrl: "http://localhost:3000/signin", username: "demo_user" }, "PUT"));
    const rid = await taken(token);
    assert.equal((await ok<{ password: string }>(await handOut(token, rid))).password, SECRET);
    assert.equal((await person(account(), { loginUrl: "http://user:pw@localhost:3000/login", username: "x", password: "y" }, "PUT")).status, 400);
  });

  it("is for admins only, and the audit log never holds the password", async () => {
    for (const route of ["GET /api/projects/:id/test-account", "PUT /api/projects/:id/test-account", "DELETE /api/projects/:id/test-account"])
      assert.deepEqual(ACCESS[route], { level: "admin", kind: "project" }, route);
    assert.equal(ACCESS["GET /api/agent/projects/:id/requests/:rid/test-account"], "token");
    const rid = await taken(token);
    await ok(await handOut(token, rid));
    const log = rows<{ action: string; detail: string }>("SELECT action, detail FROM audit_log WHERE action LIKE 'test_account.%'");
    assert.ok(log.some((l) => l.action === "test_account.saved") && log.some((l) => l.action === "test_account.handed_out"), JSON.stringify(log));
    assert.ok(log.every((l) => !l.detail.includes(SECRET)));
  });
});

describe("handing it to the login script", () => {
  it("gives the login address, user name and password to the token that took a discover on the same site", async () => {
    const rid = await taken(token, "http://www.localhost:3000/shop");
    const res = await handOut(token, rid);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.deepEqual(await ok(res), { loginUrl: "http://localhost:3000/login", username: "demo_user", password: SECRET });
  });

  it("refuses without a token, to a token that did not take the request, and for another project", async () => {
    const rid = await taken(token);
    assert.equal((await handOut(undefined, rid)).status, 401);
    assert.equal((await handOut(token2, rid)).status, 409);
    assert.ok([403, 404].includes((await handOut(token, rid, other)).status));
  });

  it("never for a production target: chosen in the request, or a host name that says prod", async () => {
    for (const [url, options, want] of [["http://localhost:3000/", { production: true }, 404], ["http://shop-prod.example.com/", undefined, 404], ["http://localhost:3000/", undefined, 200]] as const) {
      const rid = await taken(token, url, options);
      assert.equal((await handOut(token, rid)).status, want, `${url} ${JSON.stringify(options)}`);
      await cancel(rid);
    }
  });

  it("refuses a login address on another site, and says so when no account is stored", async () => {
    const rid = await taken(token, "http://127.0.0.1:3000/");
    const res = await handOut(token, rid);
    assert.equal(res.status, 404);
    assert.match(await res.text(), /another site/);
    await cancel(rid);
    await ok(await person(account(), {}, "DELETE"));
    const rid2 = await taken(token);
    const none = await handOut(token, rid2);
    assert.equal(none.status, 404);
    assert.match(await none.text(), /No test account is stored/);
  });
});
