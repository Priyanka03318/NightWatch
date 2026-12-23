# NightWatch

NightWatch repairs failure-handling bugs overnight and leaves a structured **Morning Repair Report** with the exact evidence behind every result. **Omega** (`@future-agi/omega-core`) coordinates the workflow and saves checkpoints, **Tirion** proposes the fix, and **SonarQube Cloud** verifies the exact Git commit that passed the test suite.

[![SonarQube Cloud — NightWatch](https://img.shields.io/badge/SonarQube_Cloud-Quality_Gate_Passed-4c9a2a?logo=sonarcloud&logoColor=white)](https://sonarcloud.io/project/overview?id=failure-path-repair-nightshift_failure-path-repair)
[![Node](https://img.shields.io/badge/Node.js-22.18%2B-339933?logo=node.js&logoColor=white)](package.json)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

## SonarQube Cloud Quality Gate

**Project:** [NightWatch on SonarQube Cloud](https://sonarcloud.io/project/overview?id=failure-path-repair-nightshift_failure-path-repair) (`failure-path-repair-nightshift_failure-path-repair`)

![NightWatch SonarQube Cloud Quality Gate Passed](docs/assets/sonarcloud-nightwatch-gate.png)

*Quality gate **Passed** (all conditions met) — 75.8% coverage, 1.8% duplications, 1 open issue across 3.9k lines of code.*

## Screenshots

### Live Shift Dashboard

**Live URL (local):** `http://127.0.0.1:4345/?shift=shift-03-live`

![NightWatch v2 Live Shift Dashboard](docs/assets/dashboard-live.png)

### Morning Report — Gift Boxes & Diff Reveal

| Unwrapping Completed Repairs | Inside the Gift — Code Diff |
| --- | --- |
| ![Morning Report Gift Boxes](docs/assets/morning-report-gifts.jpg) | ![Morning Report Gift Diff Reveal](docs/assets/morning-report-gift-diff.png) |

## Key Links & Published Evidence

| Artifact | Link |
| --- | --- |
| **NightWatch SonarQube Cloud (main repo)** | https://sonarcloud.io/project/overview?id=failure-path-repair-nightshift_failure-path-repair |
| **Live Shift Dashboard (local)** | `http://127.0.0.1:4345/?shift=shift-03-live` |
| **Vernacular VNC SonarQube Cloud (repaired example, requires Sonar login)** | https://sonarcloud.io/project/overview?id=failure-path-repair-nightshift_vernacular-vnc |
| **Completed 6-hour shift log (`overnight-01`, 21,696s)** | [morning-report.md](evidence/six-hour-shift-overnight-01/morning-report.md) · [summary.json](evidence/six-hour-shift-overnight-01/summary.json) · [events.ndjson](evidence/six-hour-shift-overnight-01/events.ndjson) |
| **Crash / restart proof (`858ec223`)** | [crash-proof.json](evidence/crash-proof-858ec223/crash-proof.json) · [events.ndjson](evidence/crash-proof-858ec223/events.ndjson) · [repair.json](evidence/crash-proof-858ec223/repair.json) |
| **Verified VNC repair (`2f97a3fa`, 86 tests, Gate OK)** | [repair.json](evidence/verified-vnc-2f97a3fa/repair.json) · [change.patch](evidence/verified-vnc-2f97a3fa/change.patch) · [events.ndjson](evidence/verified-vnc-2f97a3fa/events.ndjson) |
| **Verified VNC repair (`6673ebb9`, 86 tests, Gate OK)** | [repair.json](evidence/verified-vnc-6673ebb9/repair.json) · [change.patch](evidence/verified-vnc-6673ebb9/change.patch) |
| **Verified VNC repair (`0772a693`, from `overnight-01`)** | [repair.json](evidence/verified-vnc-0772a693/repair.json) · [events.ndjson](evidence/verified-vnc-0772a693/events.ndjson) |
| **Blocked run proof (invalid proposals rejected)** | [repair.json](evidence/blocked-run-89732909/repair.json) |
| **Partial 7-hour shift log (`seven-hour-01`)** | [events.ndjson](evidence/seven-hour-01-partial/events.ndjson) |
| **v2 recovery controls rehearsal (`Pause / Unplug / Resume`)** | [events.ndjson](evidence/v2-rehearsal-01/events.ndjson) |
| **License** | [MIT License](LICENSE) |

> Raw `runs/` stays ignored by Git because it contains local checkouts and machine-specific paths. All files under `evidence/` are sanitized exports with local user paths and secrets stripped.

## Architecture

```mermaid
flowchart TB
  subgraph CONTROL["Control Plane & Shift Orchestration"]
    direction LR
    UI["NightWatch v2 Dashboard<br/>Live Shift & Gift-Box Morning Report"]
    SHIFT["Shift Queue & Scheduler<br/>scripts/night-shift.mjs"]
    CTRL["Safe Recovery Controls<br/>pause.flag · runner.pid · 403/409 Guards"]
    UI -->|"Pause / Unplug / Resume"| CTRL
    CTRL --> SHIFT
  end

  subgraph ENGINE["Omega Durable Workflow (src/repair-workflow.mjs)"]
    direction LR
    D["1. Discover<br/>Sonar java:S2142 + Baseline Fail"]
    R["2. Repair<br/>Tirion / Local Ollama<br/>(up to 3 attempts)"]
    G["Safety Guard<br/>Statement & AST Validator"]
    P["3. Replay<br/>Regression + Full Test Suite"]
    V["4. Verify<br/>SonarQube Cloud Gate<br/>on Exact Tested Commit"]

    D --> R --> G --> P --> V
    G -. "Invalid proposal<br/>(retry / reject)" .-> R
  end

  subgraph CHECKPOINT["Durable Checkpointing & Evidence Store"]
    direction LR
    EVT["Append-Only Log<br/>events.ndjson"]
    RCP["Run Receipt<br/>repair.json"]
    PATCH["Saved Diff<br/>change.patch"]
    BIND["Commit-Binding Proof<br/>candidate SHA == tested SHA == Sonar SHA"]
  end

  subgraph OUTPUT["Morning Handover"]
    direction LR
    GIFTS["Gift-Box Morning Report<br/>Unwrap Verified Repairs & Diffs"]
    MD["Sanitized Exports<br/>morning-report.md & evidence/"]
  end

  SHIFT --> D
  ENGINE -. "Write checkpoints<br/>after every stage" .-> CHECKPOINT
  CHECKPOINT -. "Resume without re-running<br/>completed phases (phase_reused)" .-> ENGINE
  V -->|"Gate OK + SHA Match"| OUTPUT
  CHECKPOINT --> UI
```

- **Strict commit binding:** A repair is marked `verified` only when `candidate SHA == tested SHA == Sonar analyzed SHA` and the Sonar quality gate is `OK`.
- **Whole-shift & per-job recovery:** Individual repairs reuse completed Omega phases (`phase_reused`), and `scripts/night-shift.mjs --resume` resumes a stopped queue without duplicating completed jobs. `pause.flag` and `runner.pid` support safe-boundary pause and isolated unplug recovery from the dashboard.
- **Honest morning handover view:** Groups each bug into one Repair Card showing the Sonar finding, baseline assertion (`Bug reproduced`), Tirion attempts, inline diff, passing tests, matching Sonar result, and `Rejected as expected` negative controls.

## Quick Setup & Verification

Requires **Node 22.18+**, **Git**, **Tirion**, **Ollama**, **Maven**, and **JDK 17** (use **JDK 21** if running UNIGE tests).

```powershell
# Install and run the full local test suite (18 tests)
npm ci
npm test

# Run preflight once before queueing live Maven/Sonar jobs
node scripts/preflight-demo.mjs

# Open the Morning Repair Report dashboard (isolated v2 on port 4321)
node scripts/dashboard.mjs v2-rehearsal-01 4321
# View any historical shift read-only:
#   http://127.0.0.1:4321/?shift=overnight-01
#   http://127.0.0.1:4321/?shift=seven-hour-01
#   http://127.0.0.1:4321/?shift=e2e-vnc-20261222
```

To recheck NightWatch's own SonarQube Cloud gate after committing and pushing:

```powershell
npm run test:coverage
# Set $env:SONAR_TOKEN in your terminal (never commit or print it)
npx --yes @sonar/scan@5.1.0 "-Dsonar.qualitygate.wait=true"
```

## Verified Results Summary

- **Six-hour shift (`overnight-01`, 21,696s):** 8 scheduled jobs finished — 1 verified VNC repair (`0772a693`), 1 intentionally reproduced VNC bug, 3 passed checks, 3 historical UNIGE setup errors (JDK 17 vs 21 mismatch, later re-verified separately on Java 21).
- **Crash/restart proof (`858ec223`):** Process stopped mid-`repair`; resumed run reused the `discover` checkpoint (`reusedBaseline: true`) without re-scanning, produced candidate `73b6d0802981ba4bd4c97b9667daaef0f326a0af`, passed all 86 tests, and passed the Sonar gate `OK` on the exact same SHA.
- **Additional verified VNC repairs (`seven-hour-01`):** `2f97a3fa` (`b95a34c4…`, 86 tests, Gate `OK`) and `6673ebb9` (`8261825b…`, 86 tests, Gate `OK`). Note: `seven-hour-01` completed 4 of 8 jobs before the host stopped; its partial log is published honestly under `evidence/seven-hour-01-partial/`.
- **Negative guard proof (`89732909`):** Three invalid Tirion proposals did not preserve caller interruption and were rejected with zero code changes committed.
- **Recovery controls rehearsal (`v2-rehearsal-01`):** Verified `Simulate unplug` mid-job, `Pause shift` at a safe boundary, `Resume shift` reusing completed stages, HTTP `403` read-only protection for historical runs, and HTTP `409` duplicate-start prevention.

## Known Limitations & Disclosure

### Scope limitation (honest)
The automated VNC repair policy currently validates **one exact statement** (`Thread.currentThread().interrupt();`) for the pinned `java:S2142` finding in `ClientEventHandler.stop()`. This provides strong safety against bad model edits, not general autonomous repair across arbitrary repositories. Extending the workflow to a case-driven multi-bug policy on a second controlled repository with independent regression tests is planned next.

### Tool & Manual Intervention Disclosure
- **Tirion (with local Ollama models):** Proposed the candidate fix statement during live repair runs (`qwen3:0.6b` and local Tirion models); every proposal was saved verbatim before validation.
- **Omega (`@future-agi/omega-core`):** Coordinated the 4-step workflow (`discover` → `repair` → `replay` → `verify`) with checkpoint reuse and receipt tracking.
- **AI coding assistants used for scaffolding/iteration:** Used during repository development, dashboard refinement, test authoring, and documentation cleanup (code reviewed and verified via `npm test` and live runs).
- **Manual interventions required:**
  1. During crash/restart run `858ec223`, Tirion returned the right statement wrapped in inline backticks; the response parser (`src/candidate-statement.mjs`) was fixed manually before the second resume succeeded.
  2. UNIGE tests required JDK 21 while VNC Groovy 3 tests required JDK 17; `FPR_JAVA_17_HOME` / `FPR_JAVA_21_HOME` selection was added after `overnight-01` recorded those 3 setup errors.
  3. Live Sonar scans require a user-supplied `SONAR_TOKEN` in the terminal environment; tokens are never stored in the repo or logs.
