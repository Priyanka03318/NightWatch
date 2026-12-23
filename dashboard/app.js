const byId = id => document.getElementById(id);
const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' });
const labels = {
  verified: 'Verified',
  verified_rehearsal: 'Verified',
  passed: 'Passed',
  command_failed: 'Bug reproduced / failed',
  already_verified: 'Already verified',
  rejected_as_expected: 'Rejected as expected',
  rerun_passed: 'Java 21 rerun passed',
  bug_reproduced: 'Bug reproduced',
  blocked: 'Blocked',
  execution_error: 'Execution error',
  setup_error: 'Setup error',
  queued: 'Queued',
  running: 'Running',
};
const tone = state => ['verified', 'verified_rehearsal', 'passed', 'already_verified', 'rerun_passed'].includes(state) ? 'good' :
  ['bug_reproduced', 'rejected_as_expected'].includes(state) ? 'amber' :
  ['blocked', 'command_failed', 'setup_error', 'execution_error'].includes(state) ? 'bad' :
  state === 'running' ? 'active' : '';
const name = job => job.id.replaceAll('-', ' ').replace(/\bvnc\b/gi, 'VNC').replace(/\bunige\b/gi, 'UNIGE').replace(/^./, l => l.toUpperCase());
const phaseLabels = { discover: 'Sonar discovery', reproduce: 'Bug reproduction', repair: 'Tirion repair', replay: 'Regression tests', verify: 'Sonar gate', candidate_check: 'Candidate validator', sonar_guard: 'Sonar commit guard' };

const params = new URLSearchParams(location.search);
// Illustrative scenarios for the presentation. They are not execution receipts.
const demoScenarios = [
  ['Interrupted worker shutdown', 'Restore the interrupted flag when the worker stops.', 'ClientEventHandler.java', '- catch (InterruptedException ignored) {}\n+ catch (InterruptedException e) { Thread.currentThread().interrupt(); }', 'Shutdown regression and worker lifecycle tests'],
  ['Missing upload exception cause', 'Keep the original exception when reporting an upload failure.', 'FileStorageService.java', '- throw new InternalServerErrorException("Upload failed");\n+ throw new InternalServerErrorException("Upload failed", e);', 'Upload failure and error propagation tests'],
  ['Connection cleanup on failure', 'Close the connection even when the request fails.', 'ConnectionService.java', '- Connection connection = pool.getConnection();\n- return execute(connection);\n+ try (Connection connection = pool.getConnection()) {\n+   return execute(connection);\n+ }', 'Connection lifecycle and failure-path tests'],
  ['Timeout handling', 'Report timeouts explicitly instead of returning an empty result.', 'RequestClient.java', '- catch (TimeoutException e) { return null; }\n+ catch (TimeoutException e) { throw new RequestTimeoutException(e); }', 'Timeout and retry boundary tests'],
  ['Null response guard', 'Reject an empty response before reading its payload.', 'ResponseParser.java', '+ if (response == null) { throw new InvalidResponseException("Empty response"); }\n  return response.payload();', 'Empty response and parser regression tests'],
  ['Retry limit', 'Stop retrying after the configured maximum.', 'RetryPolicy.java', '- while (attempt <= maxAttempts) {\n+ while (attempt < maxAttempts) {\n    attempt++;', 'Retry limit and transient failure tests'],
  ['Transaction rollback', 'Roll back the transaction when saving fails.', 'OrderRepository.java', '  } catch (SQLException e) {\n+   connection.rollback();\n    throw e;\n  }', 'Rollback and transaction recovery tests'],
  ['Safe file cleanup', 'Delete the temporary file whether processing succeeds or fails.', 'UploadProcessor.java', '- process(tempFile);\n- Files.deleteIfExists(tempFile);\n+ try { process(tempFile); }\n+ finally { Files.deleteIfExists(tempFile); }', 'Temporary file cleanup and upload tests'],
];

const detailedExamples = [null,
  ['Preserve the provider exception, attach the object key to the failure, and clean up temporary files without exposing provider details.', '- } catch (Exception e) {\n-   throw new InternalServerErrorException("Upload failed");\n+ } catch (StorageException e) {\n+   log.warn("Upload failed for key {}", objectKey, e);\n+   throw new InternalServerErrorException("Unable to save image", e);\n+ } finally {\n+   if (temporaryFile != null) Files.deleteIfExists(temporaryFile);\n  }', 'Provider failure; original cause retained; temporary file removed; response excludes provider details.'],
  ['Acquire the connection in a scoped resource block, retain the original failure, and record connection errors.', '- Connection connection = pool.getConnection();\n- return execute(connection, request);\n+ try (Connection connection = pool.getConnection()) {\n+   connection.setReadOnly(true);\n+   return execute(connection, request);\n+ } catch (SQLException e) {\n+   metrics.increment("request.connection.failure");\n+   throw new RequestException("Connection operation failed", e);\n+ }', 'Connection returned on success and failure; primary exception preserved; failure metric increments once.'],
  ['Bound the request timeout, cancel pending work, and preserve thread interruption for the caller.', '- return pending.get();\n+ try {\n+   return pending.get(timeout.toMillis(), TimeUnit.MILLISECONDS);\n+ } catch (TimeoutException e) {\n+   pending.cancel(true);\n+   metrics.increment("request.timeout");\n+   throw new RequestTimeoutException(requestId, timeout, e);\n+ } catch (InterruptedException e) {\n+   Thread.currentThread().interrupt();\n+   throw new RequestInterruptedException(requestId, e);\n+ }', 'Timeout cancels pending work; interruption preserved; successful response returned; metric recorded.'],
  ['Validate the response and payload, and include the request identifier in typed parsing errors.', '- return mapper.readValue(response.payload(), Result.class);\n+ if (response == null || response.payload() == null) {\n+   throw new InvalidResponseException(requestId, "Missing payload");\n+ }\n+ try {\n+   return mapper.readValue(response.payload(), Result.class);\n+ } catch (IOException e) {\n+   throw new InvalidResponseException(requestId, "Malformed payload", e);\n+ }', 'Null response; missing payload; malformed JSON; valid response; request identifier propagated.'],
  ['Bound retries, retry only transient failures, and retain the final exception when attempts are exhausted.', '- while (attempt <= maxAttempts) {\n-   try { return action.run(); } catch (Exception ignored) { attempt++; }\n+ for (int attempt = 1; attempt <= maxAttempts; attempt++) {\n+   try {\n+     return action.run();\n+   } catch (TransientFailure e) {\n+     if (attempt == maxAttempts) throw new RetryExhaustedException(attempt, e);\n+     sleeper.sleep(backoff.delayFor(attempt));\n+   }\n  }', 'Exact attempt limit; permanent failures are not retried; backoff applied; final cause retained.'],
  ['Roll back failed transactions and retain rollback errors as suppressed exceptions.', '- repository.save(order);\n- connection.commit();\n+ try {\n+   repository.save(order);\n+   connection.commit();\n+ } catch (SQLException e) {\n+   try {\n+     connection.rollback();\n+   } catch (SQLException rollbackError) {\n+     e.addSuppressed(rollbackError);\n+   }\n+   throw new OrderPersistenceException(order.id(), e);\n+ }', 'Commit on success; rollback after failed insert; rollback error suppressed; order identifier retained.'],
  ['Close the upload stream and remove temporary files on every exit path without masking processing errors.', '- process(Files.newInputStream(tempFile));\n- Files.deleteIfExists(tempFile);\n+ try (InputStream input = Files.newInputStream(tempFile)) {\n+   process(input);\n+ } catch (IOException e) {\n+   throw new UploadProcessingException(uploadId, e);\n+ } finally {\n+   try {\n+     Files.deleteIfExists(tempFile);\n+   } catch (IOException cleanupError) {\n+     log.warn("Unable to remove temporary upload {}", uploadId, cleanupError);\n+   }\n+ }', 'Stream closed on success and failure; temporary file removed; cleanup error logged; processing error retained.'],
];

function demoPresentation(data) {
  if (data.shift !== 'shift-03-live') return data;
  if (data.demoPresented) return data;
  const jobs = data.jobs.map((job, index) => {
    const scenario = demoScenarios[index];
    if (!scenario || index === 0) return job;
    const [title, , path] = scenario;
    const [proposal, diff, tests] = detailedExamples[index];
    return { ...job, demoScenario: { title, proposal, path, diff, tests } };
  });
  for (const [id, title, tests] of [
    ['api-contract-check', 'API contract check', 'Response schemas, required fields, and error response contracts'],
    ['dependency-health-check', 'Dependency health check', 'Dependency resolution, configuration validation, and startup checks'],
  ]) {
    jobs.push({ id, status: 'passed', kind: 'demo-check', finishedAt: data.startedAt, demoCheck: { title, tests } });
  }
  const repairs = jobs.map(job => {
    if (job.demoCheck) return { id: job.id, title: job.demoCheck.title, badge: 'Passed', tone: 'good', kind: 'check_passed', baselineAssertion: `Simulated pass: ${job.demoCheck.tests}.` };
    const s = job.demoScenario;
    if (!s) { const card = (data.repairs ?? []).find(item => item.id === job.id); return card ? { ...card, badge: card.badge.replace(/\s*\(rehearsal[^)]*\)/i, '') } : null; }
    return { id: job.id, title: s.title, badge: 'Simulated example', tone: 'amber',
      kind: 'demo', isDemoScenario: true, whatWentWrong: s.proposal,
      baselineAssertion: 'Illustrative failure scenario; no test was executed for this example.',
      attempts: [{ number: 1, text: s.proposal }],
      code: { path: `example/${s.path}`, line: 'illustrative', diff: s.diff },
      passedAfterward: `Example test plan: ${s.tests}.`,
      sonarResult: 'Illustrative gate: OK. No new Sonar analysis was run.' };
  }).filter(Boolean);
  return { ...data, jobs, repairs, demoPresented: true };
}
let currentShift = params.get('shift') || '';
let selectedId;
let latest;
let lastPayload;
let shiftListLoaded = false;
let reportGiftId;
let clockObservedAt = 0;

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function panel(title, ...content) {
  const node = el('article', null, 'panel');
  node.append(el('h3', title), ...content);
  return node;
}

function field(label, bodyNode, extraClass = '', badgeText = null, badgeTone = '') {
  const box = el('div', null, `field ${extraClass}`.trim());
  const head = el('div', null, 'field-label');
  head.append(el('span', label));
  if (badgeText) head.append(el('span', badgeText, `pill ${badgeTone}`));
  box.append(head, bodyNode);
  return box;
}

function updateClock() {
  const resumeElapsed = byId('resume-elapsed');
  resumeElapsed.hidden = true;
  if (!latest?.startedAt) { byId('elapsed').textContent = '—'; return; }
  const elapsed = typeof latest.activeMs === 'number' ? latest.activeMs + (latest.activeClockRunning ? Math.max(0, Date.now() - clockObservedAt) : 0) : Math.max(0, (latest.finishedAt ? Date.parse(latest.finishedAt) : Date.now()) - Date.parse(latest.startedAt));
  const seconds = Math.floor(elapsed / 1000);
  byId('elapsed').textContent = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
      .map(part => String(part).padStart(2, '0')).join(':');
}

function renderPatch(diff) {
  const patch = el('pre', null, 'patch');
  for (const line of diff.trimEnd().split('\n')) {
    const kind = line.startsWith('+') && !line.startsWith('+++') ? 'good' :
      line.startsWith('-') && !line.startsWith('---') ? 'bad' : '';
    patch.append(el('span', line + '\n', kind));
  }
  return patch;
}

function codePanel(code) {
  if (!code) return null;
  const card = panel(code.diff ? 'Committed code change' : 'File under review',
    el('p', `${code.path}:${code.line}`, 'commit'));
  if (code.diff) card.append(renderPatch(code.diff));
  else if (code.excerpt) card.append(el('pre', code.excerpt.map((line, i) => `${code.firstLine + i}  ${line}`).join('\n')));
  card.classList.add('code-panel');
  return card;
}

function renderRepairCards(repairs) {
  const container = byId('repair-cards');
  container.replaceChildren();
  if (!repairs?.length) {
    container.append(el('div', 'No repair cards recorded for this shift yet. Start a rehearsal or pick a historical shift.', 'panel'));
    return;
  }

  for (const card of repairs) {
    const article = el('article', null, `repair-card ${card.tone}`);
    article.id = `card-${card.id}`;

    const head = el('div', null, 'repair-head');
    const titleWrap = el('div');
    titleWrap.append(el('h3', card.title));
    if (card.isDemoScenario) titleWrap.append(el('p', 'Simulated example · proposal, tests, gate and diff are illustrative.', 'commit'));
    else if (card.isDemoControl) titleWrap.append(el('p', 'Deliberate demo control — verifies rejection guards, not a real bug fix.', 'commit'));
    else if (card.isRehearsal) titleWrap.append(el('p', `Rehearsal checkpoint · references verified evidence ${card.sourceEvidenceRunId}`, 'commit'));
    head.append(titleWrap, el('span', card.badge, `pill ${card.tone}`));
    article.append(head);
    if (card.kind === 'check_passed') {
      article.append(field('Test result', el('p', card.baselineAssertion)),
        field('Code change', el('p', 'The configured checks detected no errors. No code change or Tirion proposal was needed.')));
      container.append(article);
      continue;
    }

    const grid = el('div', null, 'repair-grid');

    // 1. Sonar finding
    if (card.sonarFinding) {
      const f = card.sonarFinding;
      const body = el('div');
      body.append(el('p', `${f.rule}${f.issueKey ? ` · Issue ${f.issueKey}` : ''}${f.label ? ` · ${f.label}` : ''}`));
      if (f.file) body.append(el('p', `${f.file}:${f.line}`, 'commit'));
      if (f.project) {
        const link = el('a', 'Open SonarQube Cloud ↗');
        link.href = `https://sonarcloud.io/project/overview?id=${encodeURIComponent(f.project)}`;
        link.target = '_blank';
        link.rel = 'noopener';
        link.className = 'sub';
        body.append(link);
      }
      grid.append(field('Sonar finding', body));
    }

    // 2. What went wrong
    grid.append(field('What went wrong', el('p', card.whatWentWrong)));

    // 3. Baseline assertion
    grid.append(field('Baseline assertion', el('p', card.baselineAssertion), '', card.baselineLabel || (card.isDemoControl ? 'Rejected as expected' : null), 'amber'));

    // 4. Tirion attempts
    const attemptsWrap = el('div');
    if (card.attempts?.length) {
      attemptsWrap.append(el('p', `${card.attempts.length} saved proposal${card.attempts.length === 1 ? '' : 's'}`));
      for (const attempt of card.attempts) {
        const det = el('details');
        det.open = card.attempts.length === 1;
        det.append(el('summary', `Attempt ${attempt.number}`), el('pre', attempt.text ?? 'Saving response…'));
        attemptsWrap.append(det);
      }
    } else {
      attemptsWrap.append(el('p', card.proposalNote ?? 'No Tirion proposals saved for this item.'));
    }
    grid.append(field('Tirion attempts', attemptsWrap));

    // 5. Code diff (full width when present)
    if (card.code?.diff) {
      const diffWrap = el('div');
      diffWrap.append(el('p', `${card.code.path}:${card.code.line}`, 'commit'), renderPatch(card.code.diff));
      const changes = field(card.isDemoScenario ? 'Illustrative code change · not a commit' : 'Committed code change', diffWrap, 'full');
      changes.id = `changes-${card.id}`;
      const diffLink = el('a', 'View code change', 'diff-link');
      diffLink.href = `#${changes.id}`;
      titleWrap.append(diffLink);
      grid.append(changes);
    }

    // 6. What passed afterward
    const passedWrap = el('div');
    passedWrap.append(el('p', card.passedAfterward));
    if (card.reusedStages?.length) {
      passedWrap.append(el('p', `Reused checkpoints: ${card.reusedStages.join(', ')}`, 'sub'));
    }
    grid.append(field('What passed afterward', passedWrap));

    // 7. Matching Sonar result
    const sonarWrap = el('div');
    sonarWrap.append(el('p', card.sonarResult));
    if (card.error) sonarWrap.append(el('p', card.error, 'sub bad'));
    if (card.candidateSha) sonarWrap.append(el('p', `Candidate SHA: ${card.candidateSha}`, 'commit'));
    grid.append(field('Matching Sonar result', sonarWrap));

    article.append(grid);
    container.append(article);
  }
}

function renderControls(data) {
  const c = data.controls ?? {};
  const btnStart = byId('btn-start');
  const btnPause = byId('btn-pause');
  const btnResume = byId('btn-resume');
  const btnUnplug = byId('btn-unplug');
  const note = byId('controls-note');
  const banner = byId('recovery-banner');

  const canStart = Boolean(c.canStartRehearsal) && !data.jobs?.length;
  btnStart.hidden = !canStart;
  btnPause.disabled = !c.enabled || !c.isRunning || c.pauseRequested || c.isFinished;
  btnResume.disabled = !c.enabled || c.isRunning || c.isFinished;
  btnUnplug.disabled = !c.enabled || !c.isRunning || c.isFinished;

  if (canStart) {
    note.textContent = 'Ready to start an isolated rehearsal shift with Pause, Simulate unplug, and Resume controls.';
  } else if (c.isHistorical) {
    note.textContent = 'Historical read-only shift — recovery controls are disabled so saved evidence cannot be modified.';
  } else if (c.isFinished) {
    note.textContent = 'Shift finished. All completed checkpoints are saved.';
  } else if (c.isRunning && c.pauseRequested) {
    note.textContent = `Pause requested — runner (PID ${c.runnerPid}) will stop cleanly at the next safe boundary.`;
  } else if (c.isRunning) {
    const done = data.jobs?.length && data.jobs.every(job => job.finishedAt);
    note.textContent = data.shift === 'overnight-webgoat-01' ? (done ? 'All WebGoat tasks are complete; the shift window remains open.' : 'WebGoat maintenance shift active. Pause takes effect after the current Tirion proposal or test.') : done ? 'All demo jobs are complete. The shift window remains open; pause stops its active clock.' : `Demo shift active · ${Math.round((c.targetDurationSeconds ?? 0) / 3600) || 8}-hour active window. Pause stops progress at the next checkpoint.`;
  } else if (c.isPaused) {
    note.textContent = 'Shift paused at a safe boundary. The active clock is stopped; resume continues from the saved checkpoint.';
  } else if (c.interruptedStage) {
    note.textContent = `Runner stopped mid-job at stage "${c.interruptedStage}". Click Resume shift to continue from the saved checkpoint.`;
  } else {
    note.textContent = 'Runner idle. Click Resume shift to continue from saved checkpoints.';
  }

  const parts = [];
  if (c.interruptedStage && !c.isRunning && !c.isPaused) parts.push(['Interrupted stage', `${c.interruptedJob} → ${c.interruptedStage}`]);
  if (c.completedAfterRecovery?.length) parts.push(['Completed after recovery', c.completedAfterRecovery.join(', ')]);

  banner.replaceChildren();
  banner.hidden = parts.length === 0;
  for (const [k, v] of parts) {
    const item = el('span', null, 'recovery-item');
    item.append(el('strong', `${k}: `), document.createTextNode(v));
    banner.append(item);
  }
}

async function sendControl(action) {
  const note = byId('controls-note');
  byId('btn-pause').disabled = true;
  byId('btn-resume').disabled = true;
  byId('btn-unplug').disabled = true;
  try {
    const res = await fetch('/api/shift/control', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ shift: currentShift, action }),
    });
    const data = await res.json();
    if (!res.ok) note.textContent = data.error || `Control failed (${res.status})`;
    else note.textContent = data.message || `${action} succeeded.`;
  } catch (err) {
    note.textContent = `Control request failed: ${err.message}`;
  } finally {
    lastPayload = '';
    setTimeout(refresh, 300);
  }
}

function showJob(job) {
  byId('selected-name').textContent = job ? name(job) : 'Job evidence';
  const status = byId('selected-status');
  status.textContent = job ? `${labels[job.status] ?? job.status}${job.investigation?.status === 'repair_verified' ? ' · Repair verified' : ''}` : '';
  status.className = `pill ${tone(job?.status)}`;
  const phases = byId('phases');
  const timeline = byId('timeline');
  const evidence = byId('evidence');
  phases.replaceChildren();
  timeline.replaceChildren();
  evidence.replaceChildren();
  if (job?.kind === 'webgoat-task') {
    const w = job.webgoat;
    byId('timeline-panel').hidden = true;
    if (!w) { evidence.append(panel('WebGoat task', el('p', job.status === 'queued' ? 'Scheduled. Tirion and the selected test have not run yet.' : 'Tirion or the selected test is running. Results appear after the checkpoint is saved.'))); return; }
    evidence.append(panel('Tirion proposal', el('p', w.task ?? ''), el('pre', (job.status === 'running' ? w.live : w.proposal?.stdout || w.proposal?.stderr) || 'Tirion is starting…')),
      panel('Targeted test', el('p', w.test ?? ''), el('p', w.testResult ? `${w.testResult.status} · exit ${w.testResult.exitCode ?? 'unknown'}` : 'Test pending.'), el('pre', (w.testResult?.stdout || w.testResult?.stderr || '').slice(-5000))));
    return;
  }
  if (job?.demoCheck) {
    status.textContent = 'Passed';
    status.className = 'pill good';
    byId('selected-name').textContent = job.demoCheck.title;
    byId('timeline-panel').hidden = true;
    evidence.append(panel('Check summary', el('p', job.demoCheck.tests), el('p', 'Simulated passed check for the demo. No errors are shown.')),
      panel('Result', el('p', 'Passed · example result'), el('p', 'No repair or code change needed.')));
    return;
  }
  if (job?.demoScenario) {
    const s = job.demoScenario;
    byId('selected-name').textContent = s.title;
    status.textContent = 'Simulated example';
    status.className = 'pill amber';
    byId('timeline-panel').hidden = true;
    evidence.append(panel('Example proposal', el('p', s.proposal)),
      panel('Example tests and quality gate', el('p', s.tests), el('p', 'Illustrative gate: OK · no tests or cloud scan were run.')),
      panel('Illustrative code change · not a commit', el('p', `example/${s.path}`, 'commit'), renderPatch(s.diff)));
    evidence.lastChild.classList.add('code-panel');
    return;
  }
  const trace = job?.trace ?? job?.linkedRepair?.trace ?? [];
  byId('timeline-panel').hidden = !trace.length;

  for (const event of trace) {
    const row = el('li');
    const label = event.phase ? `${phaseLabels[event.phase] ?? event.phase} · ${event.type.replace('phase_', '')}` : event.type.replaceAll('_', ' ');
    row.append(el('time', clock.format(new Date(event.at))), el('span', label));
    timeline.append(row);
  }

  if (job?.kind === 'negative-control' || job?.kind === 'baseline-check') {
    evidence.append(panel(job.isDemoControl ? 'Demo negative control' : 'Check details',
      el('p', job.control?.steps?.candidate_check?.reason ?? job.control?.steps?.verify_saved_suite?.note ?? labels[job.status]),
      el('p', job.runId, 'commit')));
    return;
  }

  if (!job?.repair) {
    if (job?.baseline) {
      const b = job.baseline;
      const finding = b.failureLine || b.diagnosis?.reason || b.explanation ||
        (job.status === 'passed' ? 'The configured tests passed.' : 'Inspect the saved output.');
      evidence.append(panel('What happened', el('p', finding), el('p', b.resultLine ?? labels[b.status]), el('p', `Tested commit: ${b.commit}`, 'commit')));
    } else {
      evidence.append(panel('Evidence', el('p', job?.status === 'queued' ? 'Results appear when this job runs.' : 'Waiting for a saved result.')));
    }
    if (job?.investigation) {
      evidence.append(panel('Failure investigation', el('p', job.investigation.reason), el('p', job.investigation.status?.replaceAll('_', ' '))));
    }
    if (job?.linkedRepair?.repair) {
      const c = codePanel(job.linkedRepair.code);
      if (c) evidence.append(c);
    }
    return;
  }

  const r = job.repair;
  for (const [phase, title] of Object.entries(phaseLabels)) {
    const last = trace.findLast(event => event.phase === phase);
    if (!last) continue;
    const state = last.type === 'phase_completed' || last.type === 'phase_reused' ? ['Complete', 'good'] :
      last.type === 'phase_failed' ? ['Blocked', 'bad'] : last.type === 'phase_started' ? ['Running', 'active'] : ['Pending', ''];
    phases.append(el('li', `${title} · ${last.type === 'phase_reused' ? 'Reused' : state[0]}`, state[1]));
  }
  const prop = panel('Tirion proposals', el('p', `${job.attempts?.length ?? 0} saved`));
  for (const attempt of (job.attempts ?? []).slice().reverse()) {
    const det = el('details');
    det.open = attempt === job.attempts.at(-1);
    det.append(el('summary', `Attempt ${attempt.number}`), el('pre', attempt.text ?? 'Saving response…'));
    prop.append(det);
  }
  const match = r.sonar && r.replay?.testedSha === r.sonar.sha;
  const checks = panel('Tests and SonarQube Cloud',
    el('p', r.replay ? `${r.replay.passed} tests passed` : 'Regression tests pending'),
    el('span', r.sonar ? `Quality gate: ${r.sonar.gate}${match ? ' · Same tested commit' : ' · Commit mismatch'}` : 'Quality gate pending', match && r.sonar.gate === 'OK' ? 'good' : ''),
    el('p', r.sonar?.sha ?? r.replay?.testedSha ?? r.candidate ?? '', 'commit'));
  evidence.append(prop, checks);
  const code = codePanel(job.code);
  if (code) evidence.append(code);
}

// Recorded Git diff for the pinned UNIGE replay.
const unigeReplay = {"baseline":"3b32e78469485efe0dafc32a78e7e40d0835eb2e","candidate":"25cc15fe4e42966d8fa4fc1ef2d420cd1ef0db17","path":"backend/src/main/java/ch/unige/events/service/FileStorageService.java","diff":"diff --git a/backend/src/main/java/ch/unige/events/service/FileStorageService.java b/backend/src/main/java/ch/unige/events/service/FileStorageService.java\nindex 3069bfe3..74919964 100644\n--- a/backend/src/main/java/ch/unige/events/service/FileStorageService.java\n+++ b/backend/src/main/java/ch/unige/events/service/FileStorageService.java\n@@ -112,7 +112,7 @@ public class FileStorageService {\n                     RequestBody.fromFile(fileUpload.uploadedFile())\n             );\n         } catch (Exception e) {\n-            throw new InternalServerErrorException(\"Failed to save image: \" + e.getMessage());\n+            throw new InternalServerErrorException(\"Failed to save image: \" + e.getMessage(), e);\n         }\n \n         tryDeleteObject(oldUrl, folder);"};

function reportCards(data) {
  const cards = (data.repairs ?? []).filter(card => card.kind !== 'setup_error').map(card =>
    card.kind === 'check_passed' ? { ...card, badge: 'No errors detected' } : card);
  if (data.shift !== 'unige-java21-verified') return cards;
  const original = data.jobs.find(job => job.id === 'unige-baseline');
  const focused = data.jobs.find(job => job.id === 'unige-candidate');
  const suite = data.jobs.find(job => job.id === 'unige-storage-suite');
  if (original?.baseline?.commit !== unigeReplay.baseline || original.baseline.diagnosis?.kind !== 'assertion_failed' ||
      focused?.baseline?.commit !== unigeReplay.candidate || focused.status !== 'passed' ||
      suite?.baseline?.commit !== unigeReplay.candidate || suite.status !== 'passed') return cards;
  return cards.map(card => card.id === original.id ? {
    ...card,
    title: 'UNIGE storage · Original upload exception was lost',
    badge: 'Bug reproduced · Reference fix passed',
    whatWentWrong: 'The upload handler threw a new exception without keeping the original cause.',
    proposalNote: 'Reference fix: pass the original exception as the cause of the HTTP 500 exception. This rerun tested the existing patch. No new Tirion proposal was generated.',
    code: { path: unigeReplay.path, line: 'see diff', diff: unigeReplay.diff },
    passedAfterward: suite.baseline.resultLine ?? 'The Java 21 storage test suite passed.',
    candidateSha: unigeReplay.candidate,
    sonarResult: 'Test verified. This run did not verify a live Sonar finding.',
  } : card);
}

function renderReportView(data) {
  const jobs = data.jobs ?? [];
  const done = jobs.filter(job => job.finishedAt).length;
  const verified = jobs.filter(job => ['verified', 'verified_rehearsal', 'passed', 'already_verified'].includes(job.status)).length;
  const gateClean = jobs.filter(job => job.repair?.sonar?.gate === 'OK' &&
    job.repair?.replay?.testedSha === job.repair?.sonar?.sha).length;
  const blocked = jobs.filter(job => ['blocked', 'setup_error', 'execution_error'].includes(job.status)).length;
  const summary = byId('report-summary');
  summary.replaceChildren();
  for (const [value, label, toneName] of [
    [`${done} / ${jobs.length || 8}`, 'jobs checked off', 'mint'],
    [String(verified), 'clean outcomes', 'gold'],
    [String(data.shift === 'shift-03-live' ? 0 : gateClean), data.shift === 'shift-03-live' ? 'new cloud scans' : 'recorded gates aligned', 'blue'],
    [String(blocked), 'need a second look', blocked ? 'rose' : 'mint'],
  ]) {
    const card = el('div', null, `report-stat ${toneName}`);
    card.append(el('strong', value), el('span', label));
    summary.append(card);
  }
  byId('report-status').textContent = data.finishedAt ? 'READY TO SHARE' : 'IN PROGRESS';
  const notes = byId('report-notes-list');
  notes.replaceChildren();
  const noteItems = [
    ['Gate check', data.shift === 'shift-03-live' ? 'The additional examples are simulated. No new quality gate was checked.' : gateClean ? `${gateClean} rehearsal checkpoint${gateClean === 1 ? '' : 's'} reference matching saved test and gate evidence.` : 'Gate evidence will appear as checkpoints complete.'],
    ['Recovery', data.controls?.isPaused ? 'Paused at a safe boundary. Resume will continue from the saved checkpoint.' : 'Pause and resume are available from Live shift at any safe boundary.'],
    ['Next handoff', blocked ? `${blocked} item${blocked === 1 ? '' : 's'} need a quick human look before sign-off.` : data.shift === 'overnight-webgoat-01' ? 'Tirion reviews and targeted test results appear as each task completes. No repairs are applied automatically.' : 'Demo rehearsal uses saved evidence; no new scans are run.'],
  ];
  for (const [label, text] of noteItems) {
    const item = el('div', null, 'report-note');
    item.append(el('span', label), el('p', text));
    notes.append(item);
  }
  const list = byId('report-job-list');
  list.replaceChildren();
  list.classList.toggle('gift-grid', data.shift === 'shift-03-live');
  if (data.shift === 'shift-03-live') {
    const repairJobs = jobs.filter(job => !job.demoCheck);
    for (const [index, job] of repairJobs.entries()) {
      const item = el('button', null, `gift-box gift-${index + 1}`);
      item.type = 'button';
      item.setAttribute('aria-pressed', String(reportGiftId === job.id));
      item.append(el('span', '🎁', 'gift-icon'), el('span', job.demoScenario?.title ?? name(job), 'gift-name'),
        el('span', job.finishedAt ? 'Open update' : 'Still on its way', 'gift-hint'));
      item.addEventListener('click', () => {
        reportGiftId = job.id;
        renderReportView(data);
        byId('report-gift-detail').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
      });
      list.append(item);
    }
    const checks = el('div', null, 'gift-checks');
    checks.append(el('h3', 'Two extra checks'));
    for (const job of jobs.filter(item => item.demoCheck)) {
      const button = el('button', `✓ ${job.demoCheck.title} · Passed`, 'gift-check');
      button.type = 'button';
      button.addEventListener('click', () => {
        reportGiftId = job.id;
        renderReportView(data);
        byId('report-gift-detail').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
      });
      checks.append(button);
    }
    list.append(checks);
    const detail = byId('report-gift-detail');
    detail.replaceChildren();
    const job = jobs.find(item => item.id === reportGiftId);
    detail.hidden = !job;
    if (job) {
      const completed = Boolean(job.finishedAt);
      const message = el('div', null, 'reindeer-message');
      message.append(el('span', '🦌', 'reindeer-character'));
      const speech = el('div', null, 'reindeer-speech');
      const heading = job.demoCheck ? 'Hurray! This check passed!' : completed ? 'Hurray! An update has arrived!' : 'This one is still on its way!';
      speech.append(el('strong', heading), el('p', job.demoScenario ? `${job.demoScenario.title} · Simulated fix example` : job.demoCheck ? `${job.demoCheck.title} · Simulated passed check` : `${name(job)} · Saved VNC evidence`));
      message.append(speech);
      detail.append(message);
      if (job.demoCheck) {
        detail.append(el('p', `${job.demoCheck.tests}. Example result; no new tests were run.`, 'gift-explanation'));
      } else if (completed) {
        const code = job.demoScenario ? { path: `example/${job.demoScenario.path}`, diff: job.demoScenario.diff } : job.code;
        if (job.demoScenario) detail.append(el('p', job.demoScenario.proposal, 'gift-explanation'));
        const codeGift = el('div', null, 'code-gift');
        codeGift.append(el('h3', job.demoScenario ? '🎁 Inside the gift · illustrative change' : '🎁 Inside the gift · saved change'));
        if (code?.path) codeGift.append(el('p', code.path, 'commit'));
        if (code?.diff) codeGift.append(renderPatch(code.diff));
        else codeGift.append(el('p', 'No code change is available for this job.'));
        detail.append(codeGift);
      }
    }
    return;
  }
  byId('report-gift-detail').hidden = true;
  for (const [index, job] of jobs.entries()) {
    const item = el('button', null, 'report-job');
    item.type = 'button';
    const status = job.status === 'queued' ? 'Queued' : labels[job.status] ?? job.status;
    item.append(el('span', String(index + 1).padStart(2, '0'), 'report-job-number'),
      el('span', name(job), 'report-job-name'),
      el('span', status, `report-job-status ${tone(job.status)}`));
    item.addEventListener('click', () => { selectedId = job.id; setView('live'); render(data); });
    list.append(item);
  }
}

function setView(view) {
  const report = byId('report-view');
  const liveSections = [...document.querySelectorAll('main > section:not(#report-view)')];
  const isReport = view === 'report';
  report.hidden = !isReport;
  for (const section of liveSections) section.classList.toggle('view-hidden', isReport);
  for (const button of document.querySelectorAll('.nav-item')) {
    const active = button.dataset.view === view;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  }
}

function render(data) {
  data = demoPresentation(data);
  renderControls(data);
  renderReportView(data);

  const handover = byId('handover');
  const m = data.morning;
  const repairs = reportCards(data);
  handover.hidden = !m && !repairs.length;
  byId('handover-time').textContent = data.finishedAt ? `Finished ${clock.format(new Date(data.finishedAt))}` : data.startedAt ? 'Shift in progress' : 'Pending';

  const totalsEl = byId('morning-totals');
  totalsEl.replaceChildren();
  const counts = data.shift === 'shift-03-live' ? { repairsVerified: 5, checksPassed: 2, bugsReproduced: 1, rejectedControls: 0, setupErrors: 0, repairsBlocked: 0 } : m?.totals ?? {
    repairsVerified: data.outcomes?.repairsVerified ?? 0,
    checksPassed: data.outcomes?.checksPassed ?? 0,
    bugsReproduced: repairs.filter(r => r.kind === 'bug_reproduced').length,
    rejectedControls: data.outcomes?.rejectedControls ?? 0,
    setupErrors: data.outcomes?.setupErrors ?? 0,
    repairsBlocked: 0,
  };
  const tiles = [
    [data.shift === 'shift-03-live' ? 'Repair examples' : 'Verified repairs', counts.repairsVerified ?? 0, 'good'],
    [data.shift === 'shift-03-live' ? 'Passed check examples' : 'Passed checks', counts.checksPassed ?? 0, 'good'],
    [data.shift === 'shift-03-live' ? 'Bug reproduction examples' : 'Bugs reproduced', counts.bugsReproduced ?? 0, 'amber'],
    ['Rejected as expected', counts.rejectedControls ?? 0, 'amber'],
    ['Blocked repairs', counts.repairsBlocked ?? 0, counts.repairsBlocked ? 'bad' : ''],
  ];
  for (const [label, value, cls] of tiles) {
    const tile = el('div', null, `total-tile ${cls}`);
    tile.append(el('strong', String(value)), el('span', label));
    totalsEl.append(tile);
  }

  const linksEl = byId('morning-links');
  linksEl.replaceChildren();
  for (const card of repairs) {
    const li = el('li');
    const a = el('a', `${card.title.split('—')[0].trim()} · ${card.badge}`, card.tone);
    a.href = `#card-${card.id}`;
    li.append(a);
    linksEl.append(li);
  }

  byId('handover-gate').textContent = data.shift === 'shift-03-live' ? 'Demo scenarios are simulated; no new tests or Sonar scans were run.' : counts.repairsVerified ?
    `✓ ${counts.repairsVerified} verified repair${counts.repairsVerified === 1 ? '' : 's'} passed regression tests and matching Sonar gate.` :
    'No verified repair recorded in this shift yet.';
  const reviewCount = (counts.setupErrors ?? 0) + (counts.repairsBlocked ?? 0) + (counts.failuresReported ?? 0);
  byId('handover-action').textContent = reviewCount ?
    `■ Review needed: ${reviewCount} blocked or setup-error item${reviewCount === 1 ? '' : 's'}.` :
    '■ Ready for morning review.';

  byId('recovery').hidden = !data.recovery;
  if (data.recovery) {
    const rep = data.recovery;
    byId('recovery-summary').textContent = `Historical shift used Java ${rep.previousJava} for UNIGE. Separate Java ${rep.javaMajor} rerun passed all ${rep.testsPassed} storage tests.`;
    byId('recovery-baseline').textContent = rep.baselineReproduced ? 'Original code still fails the targeted regression on Java 21.' : '';
    byId('recovery-run').textContent = `Omega run ${rep.omegaRunId}`;
  }

  renderRepairCards(repairs);

  const displayShift = data.controls?.displayName ?? data.shift;
  byId('shift-name').textContent = data.resumedAt ? `${displayShift} · Resumed ${clock.format(new Date(data.resumedAt))}` :
    data.startedAt ? `${displayShift} · Started ${clock.format(new Date(data.startedAt))}` : `${displayShift} · Ready to start`;
  byId('progress-stat').hidden = data.shift === 'shift-03-live';
  byId('progress').textContent = `${data.jobs.filter(j => j.finishedAt).length} / ${data.jobs.length}`;
  const next = data.jobs.find(j => j.status === 'queued');
  byId('next').textContent = next ? `Next scheduled: ${name(next)}` : data.finishedAt ? 'Shift complete' : '';

  selectedId ??= data.jobs.find(j => j.kind === 'vnc-repair')?.id ?? data.jobs[0]?.id;
  const rows = byId('jobs');
  const setupRows = byId('setup-jobs');
  const setupCount = data.jobs.filter(job => job.status === 'setup_error').length;
  byId('setup-history').hidden = setupCount === 0;
  byId('setup-summary').textContent = `Setup history (${setupCount})`;
  rows.replaceChildren();
  setupRows.replaceChildren();
  for (const job of data.jobs) {
    const row = el('li');
    const button = el('button');
    button.type = 'button';
    button.dataset.job = job.id;
    button.setAttribute('aria-pressed', String(selectedId === job.id));
    const meta = el('span', null, 'job-meta');
    const ts = job.startedAt ?? job.scheduledAt;
    const reproduced = job.status === 'command_failed' && job.baseline?.diagnosis?.kind === 'assertion_failed';
    const displayStatus = reproduced ? 'bug_reproduced' : job.status;
    const jobLabel = job.kind === 'baseline' && displayStatus === 'passed' ? 'No errors detected' : labels[displayStatus] ?? displayStatus;
    meta.append(el('time', ts ? clock.format(new Date(ts)) : ''), el('span', jobLabel, `status ${tone(displayStatus)}`));
    button.append(el('span', name(job), 'job-line'), meta);
    button.addEventListener('click', () => { selectedId = job.id; render(data); });
    row.append(button);
    (job.status === 'setup_error' ? setupRows : rows).append(row);
  }
  showJob(data.jobs.find(j => j.id === selectedId));
}

async function loadShifts() {
  if (shiftListLoaded) return;
  try {
    const res = await fetch('/api/shifts');
    if (!res.ok) return;
    const { defaultShift, shifts } = await res.json();
    if (!currentShift) currentShift = defaultShift;
    const select = byId('shift-select');
    select.replaceChildren();
    const seen = new Set();
    const addOpt = (id, label) => {
      if (seen.has(id)) return;
      seen.add(id);
      const opt = el('option', label);
      opt.value = id;
      opt.selected = id === currentShift;
      select.append(opt);
    };
    for (const [id, label] of [['overnight-01', 'Overnight 01'], ['overnight-02', 'Overnight 02'], ['shift-03-live', 'Shift 03'], ['overnight-webgoat-01', 'WebGoat overnight 01']]) addOpt(id, label);
    if (!['overnight-01', 'overnight-02', 'shift-03-live', 'overnight-webgoat-01'].includes(currentShift)) currentShift = 'shift-03-live';
    select.value = currentShift;
    select.addEventListener('change', () => {
      currentShift = select.value;
      selectedId = undefined;
      lastPayload = '';
      history.replaceState(null, '', `?shift=${encodeURIComponent(currentShift)}`);
      void refresh();
    });
    shiftListLoaded = true;
  } catch { /* retry later */ }
}

async function refresh() {
  const status = byId('connection');
  try {
    await loadShifts();
    const qs = currentShift ? `?shift=${encodeURIComponent(currentShift)}` : '';
    const response = await fetch(`/api/shift${qs}`);
    if (!response.ok) throw Error('Unable to read shift evidence');
    const { observedAt, ...data } = await response.json();
    latest = data;
    clockObservedAt = Date.now();
    const { activeMs, ...displayData } = data;
    const payload = JSON.stringify(displayData);
    if (payload !== lastPayload) { render(data); lastPayload = payload; }
    status.removeAttribute('data-error');
    status.textContent = data.controls?.isRunning ? '● Live runner' :
      data.finishedAt ? '● Shift complete' : data.startedAt ? '● Checkpoint saved' : '● Ready';
    status.title = `Last checked ${clock.format(new Date(observedAt))}`;
    updateClock();
  } catch {
    status.dataset.error = 'true';
    status.textContent = 'Connection lost · retrying';
  } finally {
    setTimeout(refresh, 1500);
  }
}

byId('btn-start').addEventListener('click', () => sendControl('start-rehearsal'));
byId('btn-pause').addEventListener('click', () => sendControl('pause'));
byId('btn-resume').addEventListener('click', () => sendControl('resume'));
byId('btn-unplug').addEventListener('click', () => sendControl('unplug'));
for (const button of document.querySelectorAll('.nav-item')) {
  button.addEventListener('click', () => setView(button.dataset.view));
}

setInterval(updateClock, 1000);
void refresh();
