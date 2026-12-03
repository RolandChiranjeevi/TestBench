import "./env.ts";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import Database from "better-sqlite3";
import { claimRequest, completeRequest, createRequest, listRequests } from "../server/agentrequests.ts";
import { AuditError } from "../server/auditcommon.ts";
import { createFinding, findingBody } from "../server/agentfindings.ts";
import { db, migrate } from "../server/db.ts";
import { createRequestToken } from "../server/requesttokens.ts";
import { maskText, SECRET_RULES } from "../server/secretmask.ts";
// @ts-expect-error a plain .mjs script without types
import { RULES } from "../scripts/secret-scan.mjs";
import { makeProject } from "./helpers.ts";

// A code-discover (kind code-discover): who may ask, the repository name and branch it carries, that findings are taken and masked, and the table rebuilt for the kind.

const admin = { name: "Ada Admin", userId: null, mayWiden: true };
const tester = { name: "Tess Tester", userId: null, mayWiden: false };
const key = () => `C${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
const refused = (fn: () => unknown, status: number, text: RegExp) => assert.throws(fn, (e: unknown) => e instanceof AuditError && e.status === status && text.test(e.message), `${status} ${text}`);
const ask = (projectId: number, repo: unknown = "https://github.com/acme/shop-web.git", branch: unknown = "feature/login") => createRequest(projectId, { kind: "code-discover", repo, branch, name: "Login code" }, admin);
const n = (sql: string, ...args: unknown[]) => db.prepare(sql).pluck().get(...args) as number;
// Built in pieces, so that this file never holds a whole token in a row (the secret scan reads it too).
const FAKE = ["gh", "p_", "Kq8rT1vXw3Lm9KpB4nYd6HsGc2Jf5RtYu7Io"].join("");

describe("asking for a code-discover", () => {
  it("is for an admin of the project, with a repository address and a branch, and no web address", () => {
    const p = makeProject(key());
    const r = ask(p.id);
    assert.equal(r.kind, "code-discover");
    assert.deepEqual(r.code, { repo: "github.com/acme/shop-web", branch: "feature/login", gitMode: "off" });
    assert.equal(r.targetUrl, "");
    assert.deepEqual(listRequests(p.id).find((x) => x.id === r.id)?.code, { repo: "github.com/acme/shop-web", branch: "feature/login", gitMode: "off" });
    refused(() => createRequest(p.id, { kind: "code-discover", repo: "https://github.com/acme/shop-web", branch: "main" }, tester), 403, /Only an admin/);
  });

  it("takes a repository address in its usual forms, and keeps it as host/owner/name", () => {
    const p = makeProject(key());
    for (const repo of ["https://github.com/acme/shop-web", "https://GitHub.com/acme/shop-web/", "github.com/acme/shop-web.git", "git@github.com:acme/shop-web.git", "ssh://git@github.com/acme/shop-web.git"]) {
      assert.equal(ask(p.id, repo).code?.repo, "github.com/acme/shop-web", repo);
    }
    assert.equal(ask(p.id, "https://gitlab.example.com/group/sub/app.git").code?.repo, "gitlab.example.com/group/sub/app", "a group in a group, on another host");
  });

  it("refuses an address with a password in it, and anything that is not a repository address", () => {
    const p = makeProject(key());
    refused(() => ask(p.id, ["https://x-access-token:", "abc123@github.com/acme/shop-web.git"].join("")), 400, /user name or password/);
    for (const repo of ["", "shop-web", "http://github.com/acme/shop-web", "https://github.com/acme", "https://github.com/acme/shop-web/tree/main", "https://github.com/../shop", "https://github.com/-a/b", "https://github.com/a/b c", "https://localhost/a/b", "file:///tmp/repo", "x".repeat(301), 7]) {
      refused(() => ask(p.id, repo), 400, /repository address/);
    }
    for (const branch of ["", "-x", "/main", "a..b", "a//b", "a.lock", "a/", "a.", "a b", "a;rm", "a@{1}", "x".repeat(201), null]) refused(() => ask(p.id, undefined, branch), 400, /branch name/);
    for (const branch of ["main", "feature/login", "release-1.2", "user_x/fix.3"]) assert.equal(ask(p.id, undefined, branch).code?.branch, branch);
  });

  it("carries the git mode the person chose for spec files, off unless chosen, and only one of off, local and pr", () => {
    const p = makeProject(key());
    for (const gitMode of ["off", "local", "pr"]) {
      const r = createRequest(p.id, { kind: "code-discover", repo: "https://github.com/acme/shop-web", branch: "main", gitMode }, admin);
      assert.equal(r.code?.gitMode, gitMode);
      assert.equal(listRequests(p.id).find((x) => x.id === r.id)?.code?.gitMode, gitMode);
    }
    for (const gitMode of ["push", "", 1, "PR"]) refused(() => createRequest(p.id, { kind: "code-discover", repo: "https://github.com/acme/shop-web", branch: "main", gitMode }, admin), 400, /gitMode must be one of/);
    refused(() => createRequest(p.id, { kind: "discover", targetUrl: "http://localhost:3000/", gitMode: "local" }, admin), 400, /only for a code-discover/);
    const old = createRequest(p.id, { kind: "code-discover", repo: "https://github.com/acme/shop-web", branch: "main" }, admin);
    db.prepare("UPDATE agent_requests SET payload = ? WHERE id = ?").run(JSON.stringify({ tests: [], code: { repo: "github.com/acme/shop-web", branch: "main" } }), old.id);
    assert.equal(listRequests(p.id).find((x) => x.id === old.id)?.code?.gitMode, "off", "one made before the choice existed reads as off");
  });

  it("keeps a repository and branch to a code-discover", () => {
    const p = makeProject(key());
    refused(() => createRequest(p.id, { kind: "discover", targetUrl: "http://localhost:3000/", repo: "https://github.com/acme/shop-web" }, admin), 400, /only for a code-discover/);
  });
});

describe("what a code-discover hands in", () => {
  const taken = () => {
    const p = makeProject(key());
    const tok = createRequestToken(p.id, "qa-agent");
    const t = { id: tok.id, name: "qa-agent" };
    const r = ask(p.id);
    claimRequest(p.id, r.id, t);
    return { p, t, r };
  };

  it("takes findings, and masks a secret before it is stored anywhere, the audit log included", () => {
    const { p, t, r } = taken();
    const f = findingBody.parse({ kind: "observation", title: "A GitHub token in config.js", evidence: `config.js:12 token = "${FAKE}"`, source: "config.js:12", recommendation: "Rotate it" });
    const made = createFinding(p.id, r.id, t, "127.0.0.1", f) as { id: number };
    const stored = db.prepare("SELECT * FROM observations WHERE id = ?").get(made.id);
    assert.ok(!JSON.stringify(stored).includes(FAKE), "not in the observation");
    assert.match(JSON.stringify(stored), /\[masked github-token, 40 chars\]/);
    assert.equal(n("SELECT COUNT(*) FROM audit_log WHERE detail LIKE ?", `%${FAKE}%`), 0, "not in the audit log");
    assert.equal(n("SELECT COUNT(*) FROM agent_sightings WHERE payload LIKE ?", `%${FAKE}%`), 0, "not in a sighting");
  });

  it("names its plan's audit after the repository and branch, and has no run to finish with", () => {
    const { p, t, r } = taken();
    const made = createFinding(p.id, r.id, t, "127.0.0.1", findingBody.parse({ kind: "plan_item", title: "Log in with a locked account" })) as { auditId: number };
    assert.equal(n("SELECT title FROM audits WHERE id = ?", made.auditId) as unknown, "Code discover github.com/acme/shop-web @ feature/login");
    refused(() => completeRequest(p.id, r.id, t, { resultRunId: 1 }), 400, /has no run/);
    assert.equal(completeRequest(p.id, r.id, t, { note: "3 observations" }).status, "done");
  });
});

describe("the server's secret rules", () => {
  it("are the rules of scripts/secret-scan.mjs", () => {
    assert.deepEqual(SECRET_RULES.map((r) => [r.id, r.re.source, r.re.flags]), (RULES as { id: string; re: RegExp }[]).map((r) => [r.id, r.re.source, r.re.flags]));
  });

  it("mask every match and leave the rest of the text", () => {
    assert.equal(maskText(`a ${FAKE} b`), "a [masked github-token, 40 chars] b");
    assert.equal(maskText("nothing here"), "nothing here");
  });
});

describe("the table of requests after the code-discover kind was added", () => {
  /** A database as it was before: the same table, with a CHECK that refuses `code-discover`. */
  function oldDatabase() {
    const d = new Database(":memory:");
    migrate(d);
    const ddl = d.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'agent_requests'").pluck().get() as string;
    d.pragma("foreign_keys = OFF");
    d.exec(ddl.replace(/^CREATE TABLE\s+"?agent_requests"?/i, "CREATE TABLE agent_requests_old").replace(", 'code-discover'", ""));
    d.exec("DROP TABLE agent_requests; ALTER TABLE agent_requests_old RENAME TO agent_requests; CREATE INDEX agent_requests_project ON agent_requests(project_id, status)");
    d.pragma("foreign_keys = ON");
    return d;
  }

  it("is rebuilt without losing a row, and then takes the kind", () => {
    const d = oldDatabase();
    assert.throws(() => d.prepare("INSERT INTO agent_requests (project_id, kind) VALUES (1, 'code-discover')").run());
    const proj = d.prepare("INSERT INTO projects (name, key) VALUES ('Old', 'OLD') RETURNING id").pluck().get() as number;
    const req = d.prepare("INSERT INTO agent_requests (project_id, kind, target_url, name, payload) VALUES (?, 'loadtest', 'http://localhost/', 'Load', '{\"tests\":[]}') RETURNING id").pluck().get(proj) as number;
    migrate(d);
    assert.deepEqual(d.prepare("SELECT kind, target_url, name FROM agent_requests WHERE id = ?").get(req), { kind: "loadtest", target_url: "http://localhost/", name: "Load" });
    assert.ok(d.prepare("INSERT INTO agent_requests (project_id, kind) VALUES (?, 'code-discover') RETURNING id").pluck().get(proj), "the new kind is accepted");
    assert.ok(d.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'agent_requests_project'").get(), "the index is back");
    assert.deepEqual(d.pragma("foreign_key_check"), []);
  });
});
