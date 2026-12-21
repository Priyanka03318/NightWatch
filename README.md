# Failure Path Repair

The first milestone uses Omega to run one baseline test command on a pinned Git revision and save the evidence. The runner accepts a local repository and command through configuration.

## Run a baseline

Install Node 22.18 or later and Git, then run `npm ci`. Use a clean, separate checkout at the required commit and install its build tools. Only use commands and checkouts you trust. Run IDs must be unique because the runner preserves existing evidence.

For the first case, use a separate checkout of [UNIGE Events](https://github.com/unige-pinfo6-2026/unige-events) at commit `ec2ca986f11b14d7211511ac13af21c4bbee9e67`. The example uses Windows PowerShell and UNIGE's Maven wrapper. Set `JAVA_HOME` to your JDK 21 installation.

Copy `examples/unige-windows.json` to `unige.local.json` and fill in `repoPath`. A relative `repoPath` is resolved from the configuration file. The `cwd` field is relative to the target checkout. Use a separate run ID each time:

```powershell
npm run baseline -- unige.local.json unige-001
```

Open `runs/unige-001/baseline.json` for the Git revision, command, start and finish times, exit status, Omega run ID, and stdout and stderr. The runner exits with `0` when the command passes, `1` when the command returns nonzero, and `2` for a setup, execution, or workflow error. A command that returns nonzero can indicate a failed test or a build failure. Read the saved output to tell them apart.

The UNIGE example exercises two existing service tests. One verifies that a mocked upload failure raises an internal server error. The other verifies that a mocked deletion failure still allows an upload.

### UNIGE exception-cause regression

The [test-only patch](examples/unige-exception-cause.patch) strengthens the upload failure test. It asserts that the internal server error retains the original exception thrown by the mocked S3 client.

Apply the patch with `git am` in a separate UNIGE checkout at the revision above. In a copy of the example configuration, use that checkout and its new `git rev-parse HEAD` value. Replace the `-Dtest` selector with `FileStorageServiceTest#saveImage_s3PutFails_preservesCause`, then run the baseline with a new ID. On the broken source, Maven should report one test, one assertion failure, and zero errors. The assertion expects the original exception instance and observes `null`.

### UNIGE repair candidate

Apply the [repair patch](examples/unige-exception-cause-repair.patch) after the test-only patch in a separate candidate checkout. Set the candidate configuration to that checkout and its latest commit. Use the same regression test selector and a new run ID for the candidate. Then use `FileStorageServiceTest` as the selector in a second run to cover the storage service, including the control that verifies an upload still succeeds if old-file cleanup fails.

### SonarQube Cloud repair workflow

On Windows, use JDK 21, Node, Git, Tirion, and Ollama with the local model. The upstream Maven wrapper builds and scans the Java project. Create a dedicated **EU Cloud** project owned by your team for sequential baseline and candidate scans on its default branch. Select scanner-based analysis. Use a token with Execute Analysis and access to read the project's issues, task status, analysis history and gate. Keep the token in the process environment.

Set `FPR_SONAR_ORG`, `FPR_SONAR_PROJECT`, `SONAR_TOKEN`, and `FPR_UNIGE_REPO` (the separate checkout containing the test commit `3b32e78469485efe0dafc32a78e7e40d0835eb2e`). Run `npm run repair:unige`. It clones that revision into its run directory, scans it, and requires an active S1166 issue at the upload catch. Omega asks Tirion for a one-line repair, rejects changes outside the approved message-and-cause contract, commits the accepted edit locally, and runs the 22 storage tests. It scans the tested commit and checks the scanner task, server-reported Git revision, issue disposition, and gate by analysis ID. Reserve this project for one run at a time.

Each run writes `runs/<run-id>/repair.json`. Exit 0 means verified. Exit 2 means blocked; inspect the receipt before retrying. Run `npm run test:sonar` for local checks of the revision and gate decisions.

The first live UNIGE scan did not report S1166: that rule is inactive in the available SonarQube Cloud Free profiles. Keep UNIGE as the first reproducible regression case. The VNC case below is the first complete Sonar-led repair on a real issue.

### Verified Sonar-led case: Vernacular VNC interruption

The public [Vernacular VNC](https://github.com/shinyhut/vernacular-vnc) library has a real `java:S2142` issue in `ClientEventHandler.stop()`: when `join()` is interrupted, the catch block discards the caller's interrupt status. The project uses JDK 17 for its Groovy 3 test suite. Its upstream commit is `50a812c00aaab6f91923b93b0c6802206d5023f2`.

Use a separate checkout. Apply [the regression patch](examples/vernacular-interrupt-regression.patch) with `git am` on the upstream commit. It adds a deterministic test that holds the worker alive while the caller is interrupted. Run `mvn -B -Dtest=ClientEventHandlerTest test`: the unmodified production code fails one assertion because the interrupt flag is cleared. Save the resulting test-only `git rev-parse HEAD` as `FPR_VNC_BASE_SHA`. [The repair patch](examples/vernacular-interrupt-repair.patch) is a reference output and applies after the regression patch. The workflow creates its own isolated candidate; do not apply the repair patch to its input checkout.

Create a separate SonarQube Cloud project for this case. Set `FPR_SONAR_ORG`, `FPR_SONAR_PROJECT`, `SONAR_TOKEN`, `FPR_VNC_REPO`, `FPR_VNC_BASE_SHA`, and `FPR_MAVEN_CMD`. The last variable is the absolute path to `mvn.cmd` on Windows. The VNC workflow currently requires the dedicated project key `failure-path-repair-nightshift_vernacular-vnc`. Run `npm run repair:vnc` from this project folder with Ollama and Tirion available. The local model is used only to propose a statement; the workflow rejects every candidate except the exact interrupt-restoring call, records attempts, and stops after three invalid proposals.

Omega scans the pinned failing commit and requires one active S2142 finding at the shutdown catch. Tirion proposes a change, Omega commits it in the isolated checkout, runs all 86 tests, scans the tested commit, verifies the issue is gone, and requires an `OK` quality gate on the same SHA. It saves scanner logs, the Tirion attempts, the test replay, and `runs/<run-id>/repair.json`. A blocked run can resume from a saved checkpoint with `npm run repair:vnc -- <run-id>`; it checks the checkout and current Sonar analysis before skipping discovery.

The verified local run is `runs/09fb3f5d-2b73-4da6-9a99-078a2d7b2dce/repair.json`. Its baseline SHA is `71bf1b2e06b1e2d2f22e2291f1601795e7078f10`; Tirion's accepted candidate SHA is `ce14a39b06ec5deb67abff78133d3cc865598a7f`. The regression and all 85 existing tests pass. The candidate Sonar analysis reports no active S2142 issue at the catch and a passing gate. The associated project is [Vernacular VNC — Failure Path Repair](https://sonarcloud.io/project/overview?id=failure-path-repair-nightshift_vernacular-vnc).
