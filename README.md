# Failure Path Repair

Failure Path Repair is an overnight developer agent that finds a real failure-handling issue, produces a guarded repair, replays a regression test, and verifies the exact tested commit in SonarQube Cloud. Omega runs the steps and keeps their evidence; Tirion proposes the code change. A candidate is accepted only after the test suite and Sonar quality gate pass.

## Project structure

- `src/baseline.ts` is a reusable Omega runner for a test command on a pinned Git commit.
- `src/sonar-evidence.mjs` checks scanner task, analysis revision, and quality gate evidence.
- `src/checkpoint.mjs` saves atomic receipts and an append-only timestamped event log.
- `src/repair-workflow.mjs` runs discovery, repair, test replay, and Sonar verification in that order on Omega. Each case supplies the four actions and validates its saved checkpoints. The runner requires the repair, test, and Sonar commit SHAs to agree and requires an `OK` gate.
- `src/candidate-statement.mjs` extracts a single Tirion statement from plain, inline, or fenced replies for case validation.
- `cases/vernacular-vnc/` is the first verified Sonar-led repair case. Its adapter and patches are case-specific.
- `cases/unige/` is an earlier test fixture for exception-cause behavior. UNIGE is not the product or the required target repository. SonarQube Cloud Free did not report its `java:S1166` issue, so that adapter remains experimental.

Run artifacts are saved under `runs/` and excluded from Git. The repository contains no Sonar token.

Run `npm run test:repair` to exercise the shared workflow with local fixtures. The tests cover reusing a discovery checkpoint and blocking a failed replay, a stale scan, and a failing quality gate.

Run `npm test` for the full local suite. `npm run test:coverage` also writes `coverage/lcov.info` for the [Failure Path Repair SonarQube project](https://sonarcloud.io/project/overview?id=failure-path-repair-nightshift_failure-path-repair). With the project token set in `SONAR_TOKEN`, run `npx --yes @sonar/scan@5.1.0 "-Dsonar.qualitygate.wait=true"` from the repository root to analyze the project. The VNC example uses its own separate SonarQube project.

GitHub Actions runs the tests on pull requests and pushes to `main`. Add `SONAR_TOKEN` as a GitHub Actions repository secret to enable the Sonar quality gate step on `main`.

## Verified VNC case

The public [Vernacular VNC](https://github.com/shinyhut/vernacular-vnc) library has a `java:S2142` finding in `ClientEventHandler.stop()`: an interrupted `join()` clears the caller's interrupt flag, and the catch block fails to restore it. The upstream commit is `50a812c00aaab6f91923b93b0c6802206d5023f2`. Use JDK 17 for this repo's Groovy 3 tests.

Apply [the regression patch](cases/vernacular-vnc/interrupt-regression.patch) in a separate checkout at that upstream commit with `git am`. The focused `ClientEventHandlerTest` then fails one assertion on the unchanged production code. The [repair patch](cases/vernacular-vnc/interrupt-repair.patch) is a reference output; the workflow makes its own candidate in an isolated checkout.

For the verified run, the test-only commit was `71bf1b2e06b1e2d2f22e2291f1601795e7078f10`. Omega found the active Sonar issue, Tirion proposed the accepted statement, and Omega committed candidate `ce14a39b06ec5deb67abff78133d3cc865598a7f`. The regression and all 85 existing tests passed. Sonar scanned that same candidate SHA, found no active issue at the repaired catch, and returned an `OK` gate. See `runs/09fb3f5d-2b73-4da6-9a99-078a2d7b2dce/repair.json` and the [Sonar project](https://sonarcloud.io/project/overview?id=failure-path-repair-nightshift_vernacular-vnc).

## Running it

Install Node 22.18+, Git, Tirion, Ollama, Maven, and JDK 17. Run `npm ci`. Keep the test repo in a separate checkout and its working tree clean. Set these environment variables for the VNC case:

| Variable | Value |
| --- | --- |
| `FPR_VNC_REPO` | Absolute path to the test-only VNC checkout |
| `FPR_VNC_BASE_SHA` | Full SHA returned by `git rev-parse HEAD` after applying the regression patch |
| `FPR_MAVEN_CMD` | Absolute path to `mvn.cmd` on Windows |
| `FPR_SONAR_ORG` | `failure-path-repair-nightshift` |
| `FPR_SONAR_PROJECT` | `failure-path-repair-nightshift_vernacular-vnc` |
| `SONAR_TOKEN` | A Sonar token with analysis and project-read access; keep it out of Git and chat |

Run `npm run repair:vnc`. The workflow scans the failing commit and requires one active S2142 finding at the pinned catch. Tirion may propose up to three statements. Every response is recorded; only the exact interruption-restoring statement may change code. Omega then commits the candidate, runs all 86 tests, scans the same commit, checks the issue disposition, and requires an `OK` gate.

Each run writes `runs/<run-id>/repair.json` and `events.ndjson`. To continue a stopped or blocked run, use `npm run repair:vnc -- <run-id>`. Completed steps are reused after checking the checkout and Sonar analysis. A scanner task file is reused if an upload finished before the process stopped. A candidate commit is reconciled only when its diff contains the one approved source-line addition. A test replay may run again after a crash; no pull request is created by this milestone.

With the same environment variables set, `npm run verify:restart:vnc` starts a fresh VNC run, stops it during repair, and restarts that run ID. It saves `crash-proof.json` beside the receipt. If a model response blocks the repair, the same run can be resumed after addressing the issue; `npm run verify:crash-proof -- <run-id>` checks the completed receipt and event trace against the crash evidence.

The recorded restart run is `858ec223-df2d-4a13-ae4a-d0cee5d5d95c`. The process was stopped in repair, and the resumed workflow reused its Sonar discovery. One Tirion response had the right statement inside inline code; after the response parser was corrected, the same run completed. Candidate `73b6d0802981ba4bd4c97b9667daaef0f326a0af` passed all 86 tests, cleared the S2142 issue, and passed Sonar's gate on that SHA. The local `repair.json`, `events.ndjson`, and `crash-proof.json` retain the evidence; they are excluded from Git because they contain machine-specific run data. This is a verified crash/restart case, not yet a six-hour unattended run.

## Unattended shifts

Run `npm run night-shift -- <plan.json> <shift-id>`. A plan lists when each job becomes eligible, in seconds from the start of the shift. Jobs run one at a time, and failed tests and blocked repairs are recorded before the queue continues. The shift ends when all scheduled jobs finish.

```json
{
  "jobs": [
    { "id": "uncaught-interrupt", "kind": "baseline", "afterSeconds": 0, "config": "interrupt.json" },
    { "id": "repair-interrupt", "kind": "vnc-repair", "afterSeconds": 300 }
  ]
}
```

Baseline configurations are resolved relative to the plan. Use configurations you control because they specify commands to run. A `vnc-repair` job uses the VNC environment variables above. Add `runId` to that job to continue an existing VNC repair. Already verified repairs are recorded as such without rerunning them.

The scheduler saves timestamps and run IDs to `runs/shift-<shift-id>/events.ndjson` and writes `summary.json` when the queue finishes. Follow the run IDs to each job’s test or repair evidence. Start each shift with a new name. If the scheduler stops, its event log shows which work finished, and a VNC repair can be resumed using its recorded run ID. The scheduler does not automatically restart the whole queue. For a six-hour demonstration, use a plan with meaningful work scheduled across the full window and keep the runner and required services available.

### Local dashboard

In a second terminal, run `npm run dashboard -- overnight-01` with the shift ID you want to watch. Open [the local dashboard](http://127.0.0.1:4317) to see the queue, select a job, and inspect its Omega events, Tirion proposals, test results, and Sonar gate. The page refreshes from the saved run files every few seconds. You can open it during a shift or revisit a completed run for recording.

## Baseline runner and earlier fixture

The generic baseline runner accepts a JSON configuration with `repoPath`, a full `commit`, relative `cwd`, `command`, `args`, and `timeoutMs`. Run `npm run baseline -- <config.json> <run-id>`. It saves the Omega run ID, Git SHA, exit code, timing, stdout, and stderr in `runs/<run-id>/baseline.json`. Exit `0` means the command passed; exit `1` means the command returned nonzero; exit `2` means setup or execution failed. Inspect the saved output to distinguish a test failure from a build failure.

The UNIGE example and its patches are retained only under `cases/unige/`. It demonstrates a separate exception-cause regression, not the Sonar-led VNC repair or the target product architecture.
