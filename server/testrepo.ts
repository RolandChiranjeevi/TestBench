import { db } from "./db.ts";
import { AuditError } from "./auditcommon.ts";

/**
 * The test repository of a project: one of its connected GitHub repositories (github_sources), marked as the one where the project's test cases live as Playwright specs.
 * The agent writes specs there (testpilot/tools/spec_git.py, under the person's TESTPILOT.md), and the runs come back through the import of the same repository. It may be public or
 * private, and it may be the same repository a code discover reads. TestBench keeps only owner/name and the base branch: never a path, a token or a file.
 */
export interface TestRepo { repo: string; base: string; sourceId: number }

const BRANCH = /^(?!.*\.\.)(?!.*\/\/)(?!.*@\{)(?!.*\.lock$)(?!.*[/.]$)[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/; // the same as BRANCH_RX in server/agentrequests.ts

export function testRepoOf(projectId: number): TestRepo | null {
  const r = db.prepare("SELECT id, owner, repo, base_branch FROM github_sources WHERE project_id = ? AND test_repo = 1").get(projectId) as { id: number; owner: string; repo: string; base_branch: string } | undefined;
  return r ? { repo: `${r.owner}/${r.repo}`, base: r.base_branch || "main", sourceId: r.id } : null;
}

/** Marks a connected repository as the project's test repository (and unmarks any other), or unmarks it. */
export function setTestRepo(sourceId: number, on: boolean, base?: string) {
  const src = db.prepare("SELECT id, project_id, base_branch FROM github_sources WHERE id = ?").get(sourceId) as { id: number; project_id: number; base_branch: string } | undefined;
  if (!src) throw new AuditError(404, "Source not found");
  const branch = (base ?? src.base_branch ?? "main").trim() || "main";
  if (!BRANCH.test(branch)) throw new AuditError(400, "The base branch must be a plain branch name, for example main");
  db.transaction(() => {
    if (on) db.prepare("UPDATE github_sources SET test_repo = 0 WHERE project_id = ? AND id != ?").run(src.project_id, src.id);
    db.prepare("UPDATE github_sources SET test_repo = ?, base_branch = ? WHERE id = ?").run(on ? 1 : 0, branch, src.id);
  })();
  return testRepoOf(src.project_id);
}

/** The artifact the starter workflow uploads; the import of the test repository picks it up (an empty artifact pattern takes every artifact, so this name only has to be stable). */
export const STARTER_ARTIFACT = "testbench-results";
const PLAYWRIGHT_VERSION = "1.65.1"; // the same as playwright-core in TestBench's own package.json

/**
 * The files a person commits once to the test repository, made from the project's values. No secret is in any of them: the workflow needs none, because TestBench fetches the
 * results from the repository it is connected to. The agent never writes these files (spec_git.py never touches .github, package.json or playwright.config.ts).
 */
export function starterFiles(projectId: number): { path: string; content: string }[] {
  const project = db.prepare("SELECT key FROM projects WHERE id = ?").get(projectId) as { key: string } | undefined;
  if (!project) throw new AuditError(404, "Project not found");
  const t = testRepoOf(projectId);
  if (!t) throw new AuditError(409, "Mark one of the project's repositories as its test repository first");
  const workflow = `# Runs the project's Playwright specs and keeps the results as an artifact. TestBench fetches it from this repository (no secret is needed here).
# Where the app runs: set the repository variable BASE_URL (Settings > Secrets and variables > Actions > Variables).
name: TestBench e2e

on:
  pull_request:
  push:
    branches: [${t.base}]

permissions:
  contents: read

jobs:
  e2e:
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - run: npm install --no-audit --no-fund
      - run: npx playwright install --with-deps chromium
      - name: Run Playwright tests
        run: npx playwright test
        env:
          BASE_URL: \${{ vars.BASE_URL }}
      - name: Keep the results for TestBench
        if: always()
        uses: actions/upload-artifact@v4
        with:
          name: ${STARTER_ARTIFACT}
          path: test-results/
          retention-days: 14
`;
  const config = `import { defineConfig, devices } from "@playwright/test";

// Specs from a discover (the app's pages, as the agent saw them) and from a code discover (paths and the app's API, as the code shows them) are kept apart.
// The address comes from BASE_URL, so the same specs run against any environment.
export default defineConfig({
  testDir: "e2e/tests",
  reporter: [["list"], ["json", { outputFile: "test-results/results.json" }]], // one report: TestBench reads it, with each test's file
  use: { baseURL: process.env.BASE_URL || "http://localhost:3000", trace: "retain-on-failure" },
  projects: [
    { name: "discover", testDir: "e2e/tests/discover", use: { ...devices["Desktop Chrome"] } },
    { name: "code", testDir: "e2e/tests/code", use: { ...devices["Desktop Chrome"] } },
  ],
});
`;
  const rules = `# Rules for the TestPilot agent in this repository. You own this file: commit it to ${t.base} yourself. The agent reads it from origin/${t.base} and never edits it.
# Keeping the repository protected (a protected ${t.base}, a narrow token, CI without secrets) is your job. The agent assumes it is and never checks.

repo: ${t.repo}
base: ${t.base}
mode-max: local               # off | local | pr (pr also pushes the branch and opens a pull request: it needs protection-confirmed below)
branch-prefix: testpilot/
tests-dir: e2e/tests          # specs go to e2e/tests/discover/<area>/ (a discover) or e2e/tests/code/<area>/ (a code discover), as new files only
allowed-new-paths: [e2e/tests/]
max-files: 40
max-lines: 3000
logged-in: no
# protection-confirmed: YYYY-MM-DD   # remove the # when ${t.base} is protected (a pull request is required before anything reaches it): your word, with the date
`;
  const pkg = `${JSON.stringify({ name: `${project.key.toLowerCase()}-e2e`, private: true, scripts: { test: "playwright test" }, devDependencies: { "@playwright/test": PLAYWRIGHT_VERSION } }, null, 2)}\n`;
  const ignore = "node_modules/\ntest-results/\nplaywright-report/\n";
  return [
    { path: ".github/workflows/testbench-e2e.yml", content: workflow },
    { path: "playwright.config.ts", content: config },
    { path: "TESTPILOT.md", content: rules },
    { path: "package.json", content: pkg },
    { path: ".gitignore", content: ignore },
    { path: "e2e/tests/discover/.gitkeep", content: "" },
    { path: "e2e/tests/code/.gitkeep", content: "" },
  ];
}
