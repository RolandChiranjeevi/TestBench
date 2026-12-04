import "./env.ts";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AuditError } from "../server/auditcommon.ts";
import { createRequest } from "../server/agentrequests.ts";
import { db } from "../server/db.ts";
import { setTestRepo, STARTER_ARTIFACT, starterFiles, testRepoOf } from "../server/testrepo.ts";
import { makeProject } from "./helpers.ts";
import { dedupeReports } from "../server/importers/bag.ts";
import type { ParsedReport, ParsedTest } from "../server/importers/parse.ts";

// The project's test repository (server/testrepo.ts): one connected repository marked as the place its specs live, the files a person commits to it once, and the agent's view of it.

const key = () => `T${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
const refused = (fn: () => unknown, status: number, text: RegExp) => assert.throws(fn, (e: unknown) => e instanceof AuditError && e.status === status && text.test(e.message), `${status} ${text}`);
const connect = (projectId: number, repo: string, workflow = "") => {
  const [owner, name] = repo.split("/");
  return (db.prepare("INSERT INTO github_sources (project_id, owner, repo, workflow) VALUES (?, ?, ?, ?) RETURNING id").get(projectId, owner, name, workflow) as { id: number }).id;
};

describe("the test repository of a project", () => {
  it("is one connected repository at a time, with its base branch, and can be unmarked", () => {
    const p = makeProject(key());
    const a = connect(p.id, "acme/shop-e2e");
    const b = connect(p.id, "acme/shop");
    assert.equal(testRepoOf(p.id), null);
    assert.deepEqual(setTestRepo(a, true), { repo: "acme/shop-e2e", base: "main", sourceId: a });
    assert.deepEqual(setTestRepo(b, true, "develop"), { repo: "acme/shop", base: "develop", sourceId: b }, "marking another unmarks the first");
    assert.equal((db.prepare("SELECT COUNT(*) FROM github_sources WHERE project_id = ? AND test_repo = 1").pluck().get(p.id)), 1);
    assert.throws(() => db.prepare("UPDATE github_sources SET test_repo = 1 WHERE id = ?").run(a), "the database allows only one");
    assert.equal(setTestRepo(b, false), null);
    refused(() => setTestRepo(a, true, "a..b"), 400, /plain branch name/);
    refused(() => setTestRepo(999999, true), 404, /Source not found/);
  });

  it("is the agent's to know: every request of the project carries it, and none when there is none", () => {
    const p = makeProject(key());
    const admin = { name: "Ada", userId: null, mayWiden: true };
    const ask = () => createRequest(p.id, { kind: "code-discover", repo: "https://github.com/acme/shop", branch: "main", gitMode: "local" }, admin);
    assert.equal(ask().testRepo, null);
    setTestRepo(connect(p.id, "acme/shop-e2e"), true, "main");
    assert.deepEqual(ask().testRepo, { repo: "acme/shop-e2e", base: "main" });
  });
});

describe("a run that brings the same tests in two reports", () => {
  const t = (title: string, file: string, suitePath = ""): ParsedTest => ({ file, suitePath, title, fullName: title, status: "passed", flaky: false, durationMs: 1, error: "", tags: [] });
  const report = (format: ParsedReport["format"], framework: ParsedReport["framework"], tests: ParsedTest[]): ParsedReport => ({ format, framework, startedAt: null, tests });

  it("keeps only the Playwright JSON when a JUnit report holds the same tests, even when that JUnit is not recognised as Playwright's", () => {
    // The shape the parser gives for the real artifact of live run #51: the JSON title ends with the project, the JUnit has the file as its suite and no " › ".
    const json = report("playwright-json", "playwright", [t("/calc adds two numbers @SD-188 [code]", "code/calc/calc.spec.ts"), t("A wrong password is refused @SD-194 [code]", "code/access/login.spec.ts")]);
    const junit = report("junit", "junit", [t("/calc adds two numbers @SD-188", "", "code/calc/calc.spec.ts"), t("A wrong password is refused @SD-194", "", "code/access/login.spec.ts")]);
    assert.deepEqual(dedupeReports([json, junit]), [json]);
    const elsewhere = report("junit", "junit", [t("/calc adds two numbers @SD-188", "", "other/calc.spec.ts")]);
    assert.deepEqual(dedupeReports([json, elsewhere]), [json, elsewhere], "the same title in another file is another test");
  });

  it("keeps a JUnit report of other tests, and every report when there is no JSON", () => {
    const json = report("playwright-json", "playwright", [t("cart @SD-1", "shop/cart.spec.ts")]);
    const other = report("junit", "junit", [t("an API contract", "")]);
    assert.deepEqual(dedupeReports([json, other]), [json, other]);
    assert.deepEqual(dedupeReports([other]), [other]);
  });
});

describe("the starter files of the test repository", () => {
  it("are made from the project's values, hold no secret, and keep the results as the artifact TestBench imports", () => {
    const p = makeProject(key());
    refused(() => starterFiles(p.id), 409, /test repository first/);
    setTestRepo(connect(p.id, "acme/shop-e2e"), true, "trunk");
    const files = Object.fromEntries(starterFiles(p.id).map((f) => [f.path, f.content]));
    assert.deepEqual(Object.keys(files).sort(), [".github/workflows/testbench-e2e.yml", ".gitignore", "TESTPILOT.md", "e2e/tests/code/.gitkeep", "e2e/tests/discover/.gitkeep", "package.json", "playwright.config.ts"]);
    const wf = files[".github/workflows/testbench-e2e.yml"];
    assert.match(wf, /branches: \[trunk\]/);
    assert.match(wf, new RegExp(`name: ${STARTER_ARTIFACT}`));
    assert.match(wf, /permissions:\n  contents: read/);
    assert.doesNotMatch(wf, /secrets\./, "the workflow needs no secret");
    assert.match(files["TESTPILOT.md"], /^repo: acme\/shop-e2e$/m);
    assert.match(files["TESTPILOT.md"], /^base: trunk$/m);
    assert.match(files["TESTPILOT.md"], /^mode-max: local/m);
    assert.match(files["playwright.config.ts"], /testDir: "e2e\/tests\/discover"[\s\S]*testDir: "e2e\/tests\/code"/);
    assert.match(files["playwright.config.ts"], /outputFile: "test-results\/results\.json"/);
    assert.doesNotMatch(files["playwright.config.ts"], /junit/, "one report, so a run is never imported twice (live run #51)");
    assert.equal(JSON.parse(files["package.json"]).name, `${p.key.toLowerCase()}-e2e`);
  });
});
