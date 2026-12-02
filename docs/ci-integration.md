# CI results as bugs

Testbench can receive the test results of your CI. A test that fails becomes one bug, keyed by the test's stable key. The same test failing
again, on any branch, is added to that bug instead of making a new one. Agent audits, manual findings and CI results then land in the same place.

```
git push → CI runs the tests → CI sends the results → Testbench makes or updates one bug per failing test → a person reviews, prioritises, assigns and closes it
```

## Set up

1. In Testbench open **Bug reports → CI** and **Create token**. The token is shown once; only a hash is kept. A token works for one project and can be revoked. Making and revoking a token is written to the audit log (who, and the token's name and prefix, never the token).
2. Store it as a secret in your CI. Never put it in code or logs.
3. Send the results. For GitHub Actions and Playwright see [the example](../examples/github-actions/testbench-report.yml) and
   [`scripts/ci-report.mjs`](../scripts/ci-report.mjs): one file without dependencies that reads `test-results/results.json` (Playwright's JSON reporter).

The CI route makes **bugs**, not a run. For a run in the Runs list (and so for **Ask agent to re-run**, see [agent-requests.md](agent-requests.md)), import the results under **Settings, Import**, or use the GitHub Actions import.

The script reads its settings from the environment: `TESTBENCH_URL` and `TESTBENCH_API_TOKEN` (both as GitHub secrets), `TESTBENCH_PROJECT_ID` (a variable),
and optionally `TESTBENCH_STRICT=1` (reporting problems fail the build), `TESTBENCH_RUN_SUFFIX`, `TESTBENCH_ARTIFACT_URL` and `TESTBENCH_TAGS`. It always
runs with `if: always()` so that failed tests are reported too. It handles problems like this, and never prints the token:

| Situation | What the script does |
| --- | --- |
| Report missing, empty or not JSON | A warning with a hint to add Playwright's JSON reporter; nothing is sent; the build is not failed (unless strict). |
| Report without any tests | A notice; nothing is sent. |
| No token (a pull request from a fork gets no secrets) | A notice; nothing is sent. |
| Report larger than 5 MB | Passed and skipped results are left out first, as many as fit are kept, and a warning says how many were left out. |
| Failed and flaky results alone larger than 5 MB | Nothing is sent. A warning says how large they are; shorten the error output or split the run. |
| Testbench answers 401, 413 or 5xx, or cannot be reached | A warning with the reason (401 and 413 are not retried; network errors and 5xx are tried three times). |

If your Testbench is behind a domain, add it to `TESTBENCH_ALLOWED_HOSTS` (see the README). If it has a password (`TESTBENCH_PASSWORD`), the CI route still
works without it: it never uses the login, it always requires the token.

## Reaching Testbench from GitHub Actions over the internet

GitHub's runners are not on your computer, so Testbench has to be reachable from outside, or the runner has to join your network. If you use a public
address (Tailscale Funnel, Cloudflare Tunnel, a reverse proxy):

1. **Set `TESTBENCH_PASSWORD` first.** Without one, a public address gives everyone the whole app.
2. **Add the exact host name** of the address to `TESTBENCH_ALLOWED_HOSTS` (for example `my-machine.tailnet.ts.net`) and restart. Until you do, every request,
   including the CI route, is answered `403 {"error":"Forbidden host"}`: the host check runs before the token check. Other names stay refused.
3. **Publish only the CI route** if your tunnel can do it, and check from outside that `/`, `/login` and `/api/projects` do not answer. `tailscale funnel status`
   shows what is published; a mount on `/` is the whole app.
4. Use `https://<that name>` as `TESTBENCH_URL`, and a project token as `TESTBENCH_API_TOKEN`.

Testbench and the tunnel only work while your computer is on; a report sent while it sleeps is lost (the script warns and the build is not failed).

## The request

```
POST /api/projects/{projectId}/ci/test-results
Authorization: Bearer <token>
Content-Type: application/json
```

```json
{
  "runId": "github-actions-12345-1",
  "commitSha": "abc123",
  "branch": "feature/checkout",
  "repository": "org/repo",
  "pipelineUrl": "https://github.com/org/repo/actions/runs/12345",
  "startedAt": "2026-11-04T07:00:00Z",
  "finishedAt": "2026-11-04T07:04:00Z",
  "results": [
    {
      "testKey": "e2e-checkout-empty-cart",
      "title": "Empty cart checkout fails",
      "status": "failed",
      "durationMs": 4210,
      "error": "Expected checkout button to be enabled",
      "steps": ["Add product to cart", "Remove product", "Open checkout"],
      "attachments": [{ "name": "trace.zip", "url": "https://github.com/org/repo/actions/runs/12345", "type": "trace" }],
      "tags": ["checkout", "e2e"]
    }
  ]
}
```

| Field | Notes |
| --- | --- |
| `runId` | The CI's own id for this run. Use a new one for every run and every re-run (GitHub: run id plus attempt). Required. |
| `commitSha`, `branch`, `repository`, `pipelineUrl`, `startedAt`, `finishedAt` | Shown on the bug and kept in the history. `pipelineUrl` must be an http(s) link. |
| `results[].testKey` | **Stable and deterministic** for the test, up to 300 characters, no control characters. The script uses file, titles and Playwright project. One result per key in a run. |
| `results[].status` | `passed`, `failed`, `skipped` or `flaky` (failed, then passed on retry). |
| `results[].attachments` | **Links** (`name`, `url`, optional `type`: trace, screenshot, log, video). Files are not uploaded in this version. Query strings and credentials are removed from links. |

The answer says what happened:

```json
{ "runId": "…", "replayed": false, "counts": { "passed": 1, "failed": 1, "flaky": 0, "skipped": 0 },
  "bugsCreated": 1, "bugsUpdated": 0, "reopened": 0, "resolvedSuspected": 0, "bugs": [{ "testKey": "…", "bugId": 7, "action": "created" }] }
```

### What the counters mean

Each bug that a run touches is counted under **exactly one** counter, so the counters never overlap:

| Counter | The bug… | `action` in `bugs` |
| --- | --- | --- |
| `bugsCreated` | was created by this run (its test key had no bug) | `created` |
| `bugsUpdated` | already existed and got a new failed or flaky result, **without a change of workflow status** | `updated` |
| `reopened` | already existed and went back to *open* from *may be resolved* or *closed* because of this run | `reopened` |
| `resolvedSuspected` | was *open* and was marked *may be resolved* because its test passed and no branch is failing any more | `resolved_suspected` |

A reopened bug is therefore counted as `reopened` and **not** as `bugsUpdated`, even though it also got a new occurrence. The four counters add up to the
number of bugs that had an event in this run. Two cases are in `bugs` but in none of the counters: a passing test that changed nothing (`recorded`, for
example when another branch is still failing or the bug was already *may be resolved* or *closed*) and a replay (`already_processed`, below).
`counts` is separate: it counts the *tests* of the run by status, not bugs.

If the same `runId` with the same content is sent again, nothing is changed and the answer says so: `replayed: true`, `bugsCreated`, `bugsUpdated`,
`reopened` and `resolvedSuspected` are all `0`, and each bug has `"action": "already_processed"`. `counts` still describes what the run contained.

Errors: `401` without a valid token for that project, `400` for an invalid payload (the message names the field), `409` when the `runId` was received before with
other content, `413` above 5 MB, `429` after repeated wrong tokens.

## What Testbench does with a result

| Result | What happens |
| --- | --- |
| `failed`, no bug for the key yet | A bug is created: source **CI**, review status *proposed*, workflow *open*, severity *medium*. |
| `failed`, bug exists | The failure is added to the bug (an *occurrence* with branch, commit, pipeline link, error and attachments). If the bug was *may be resolved* or *closed*, it goes back to *open*. Text you have edited is kept. |
| `flaky` | Marked **flaky**. A new flaky bug starts at *low* severity. CI never raises severity. A flaky result puts a *may be resolved* bug back to *open*, but does not reopen a closed one. |
| `passed`, bug exists | The bug's latest CI status becomes passed. When **no branch is failing any more** the bug is marked *may be resolved*. It is **never closed by CI**. |
| `passed` or `skipped`, no bug | Counted in the run, not stored. |
| bug is *rejected* or *duplicate* | Occurrences are still recorded, but its workflow is not changed. |

Several tests failing in one run make one bug each. Failures on several branches share one bug; the bug shows the latest result of each branch. The same
`runId` sent again changes nothing (the answer has `replayed: true`).

## Workflow and review are separate

Every bug, whatever its source, has a **workflow status** (*open*, *may be resolved*, *closed*) and an **assignee**. They are not the same as the review status
(*proposed*, *accepted*, *rejected*, *duplicate*), which is still your decision about whether it is a real bug. Changing workflow or assignee is not an edit of
the report's text, so it does not stop later imports from updating it. The bug lists what changed it and who (you or CI).

## What the bug shows

Source (CI, Agent audit or Manual), the latest CI status, the number of failed runs, branch and commit, a link to the CI run, the error, attachment links, the
latest result per branch and the history of runs. The list filters on source, workflow, severity, tag and exact test key.

### What is new since the latest run

The top of the bug list shows the latest CI run and the latest audit import of the project (and the latest manual bug, if there is one), with how many bugs
came with each. A bug is marked **New** when it first appeared in that latest run or import:

- **CI:** its first occurrence came with the project's latest CI run. A bug that fails again, or is reopened, in a later run is not new.
- **Agent audit:** its first version came with the project's latest audit import (the latest one of any audit in the project, so a small import after a large
  one makes the large one's bugs old).
- A newer run or import makes the earlier ones' bugs old, also one that only has passing tests ("0 new"). A bug stays new whatever its review status.
- **Agent proposals (manual tests):** a proposal is **New** when its first version came with the project's latest audit import *that carried a
  `manual-tests.json`*. An import without that file (for example a bugs-only smoke test) says nothing about manual tests, so it does not make earlier
  proposals old. The Agent proposals page shows the same kind of line at the top and a **New** filter. A test case made from a proposal follows the rule for test cases below, not the proposal's.
- **Test cases:** different on purpose. A case is made by a person (by hand, as a copy, or from an accepted agent proposal), never by a CI run or an
  import, so there is no run it first appeared in. A case is **New** for 7 days after `created_at` (a copy counts, since it gets a new `created_at`;
  editing a case does not). The Test cases page has the same kind of line, a **New** switch and a **From agent proposal** switch that combine with the tabs
  and the search. See "What is new" in the README.
- Hover the **New** marker to see which run or import it refers to.

The "N new" in the top is a button that shows exactly those bugs (all statuses); the **New** filter does the same for the CI run, the audit import or either.
Nothing is stored for this: it is worked out from the runs and imports that are already recorded.

## Safety and limits

- The route is authenticated by the token on every call. It is the only route that skips the browser guards (login cookie and `X-Testbench` header); a token opens nothing else.
- Tokens are stored as hashes, shown once, never logged, and the list of tokens never contains them.
- A request above 5 MB is answered `413` with `Connection: close`, after the server has read and discarded the body, so the client gets the 413 and not a reset connection. A request that declares more than 64 MB is disconnected at once. `scripts/ci-report.mjs` keeps its request under the limit by leaving out passed and skipped results first (and says so); if the failed and flaky results alone are too large it sends nothing and tells you.
- At most 5 MB per request and 5000 results, 100 steps, 20 attachments and 20 tags per result. Errors are cut at 8000 characters.
- Error text, steps and attachment names are scanned for things that look like credentials (bearer tokens, GitHub, AWS and Slack keys, `password=` and similar,
  `user:password@` in URLs) and those parts are replaced with `[redacted]`. This is a safety net, not a guarantee: do not let tests print secrets or production data.

## Things to know

- A feature branch that failed and never ran again keeps counting as failing, so the bug will not become *may be resolved* until that branch passes. Close the bug yourself if the branch is gone.
- Closing is yours. A closed bug opens again by itself when its test fails again.
- If one workflow run reports from several jobs, give each job its own `TESTBENCH_RUN_SUFFIX`, since a `runId` can be used once.
- A test whose key changes (renamed file or title) is a new test and gets a new bug. Keep keys stable if you rename tests.
