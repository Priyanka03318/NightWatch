const byId = id => document.getElementById(id);
const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' });
const labels = {
  verified: 'Verified',
  verified_rehearsal: 'Verified (rehearsal)',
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
let currentShift = params.get('shift') || '';
let selectedId;
let latest;
let lastPayload;
let shiftListLoaded = false;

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
  resumeElapsed.hidden = !latest?.resumedAt;
  if (!latest?.startedAt) { byId('elapsed').textContent = '—'; return; }
  const endTs = latest.finishedAt ? Date.parse(latest.finishedAt) : Date.now();
  const formatElapsed = from => {
    const seconds = Math.max(0, Math.floor((endTs - Date.parse(from)) / 1000));
    return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
      .map(part => String(part).padStart(2, '0')).join(':');
  };
  byId('elapsed').textContent = formatElapsed(latest.startedAt);
  if (latest.resumedAt) resumeElapsed.textContent = 'Since resume: ' + formatElapsed(latest.resumedAt);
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
    if (card.isDemoControl) titleWrap.append(el('p', 'Deliberate demo control — verifies rejection guards, not a real bug fix.', 'commit'));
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
      const changes = field('Committed code change', diffWrap, 'full');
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
    note.textContent = `Isolated v2 runner active (PID ${c.runnerPid}). Use Pause or Simulate unplug to test recovery.`;
  } else if (c.interruptedStage) {
    note.textContent = `Runner stopped mid-job at stage "${c.interruptedStage}". Click Resume shift to continue from the saved checkpoint.`;
  } else if (c.isPaused) {
    note.textContent = 'Shift paused at a safe boundary. Click Resume shift to continue without duplicating work.';
  } else {
    note.textContent = 'Runner idle. Click Resume shift to continue from saved checkpoints.';
  }

  const parts = [];
  if (c.interruptedStage) parts.push(['Interrupted stage', `${c.interruptedJob} → ${c.interruptedStage}`]);
  if (c.reusedJobs?.length) parts.push(['Reused jobs', c.reusedJobs.join(', ')]);
  if (c.reusedStages?.length) parts.push(['Reused stages', c.reusedStages.join(', ')]);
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

function render(data) {
  renderControls(data);

  const handover = byId('handover');
  const m = data.morning;
  const repairs = reportCards(data);
  handover.hidden = !m && !repairs.length;
  byId('handover-time').textContent = data.finishedAt ? `Finished ${clock.format(new Date(data.finishedAt))}` : data.startedAt ? 'Shift in progress' : 'Pending';

  const totalsEl = byId('morning-totals');
  totalsEl.replaceChildren();
  const counts = m?.totals ?? {
    repairsVerified: data.outcomes?.repairsVerified ?? 0,
    checksPassed: data.outcomes?.checksPassed ?? 0,
    bugsReproduced: repairs.filter(r => r.kind === 'bug_reproduced').length,
    rejectedControls: data.outcomes?.rejectedControls ?? 0,
    setupErrors: data.outcomes?.setupErrors ?? 0,
    repairsBlocked: 0,
  };
  const tiles = [
    ['Verified repairs', counts.repairsVerified ?? 0, 'good'],
    ['Passed checks', counts.checksPassed ?? 0, 'good'],
    ['Bugs reproduced', counts.bugsReproduced ?? 0, 'amber'],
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

  byId('handover-gate').textContent = counts.repairsVerified ?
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

  byId('shift-name').textContent = data.resumedAt ? `${data.shift} · Resumed ${clock.format(new Date(data.resumedAt))}` :
    data.startedAt ? `${data.shift} · Started ${clock.format(new Date(data.startedAt))}` : `${data.shift} · Ready to start`;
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
    addOpt(defaultShift, `${defaultShift} (v2 rehearsal)`);
    for (const s of shifts) {
      addOpt(s.id, `${s.id}${s.controllable ? ' (controllable)' : ' (historical)'}`);
    }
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
    const payload = JSON.stringify(data);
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

setInterval(updateClock, 1000);
void refresh();
