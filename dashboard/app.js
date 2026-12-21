const byId = id => document.getElementById(id);
const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' });
const labels = { verified: 'Verified', passed: 'Passed', command_failed: 'Test failed', already_verified: 'Already verified',
  blocked: 'Blocked', execution_error: 'Execution error', setup_error: 'Setup error', queued: 'Queued', running: 'Running' };
const tone = state => ['verified', 'passed', 'already_verified'].includes(state) ? 'good' :
  ['blocked', 'command_failed', 'setup_error', 'execution_error'].includes(state) ? 'bad' : state === 'running' ? 'active' : '';
const name = job => job.id.replaceAll('-', ' ').replace(/\bvnc\b/gi, 'VNC').replace(/\bunige\b/gi, 'UNIGE').replace(/^./, letter => letter.toUpperCase());
const phaseLabels = { discover: 'Sonar discovery', repair: 'Tirion repair', replay: 'Regression tests', verify: 'Sonar gate' };
let selectedId;
let latest;
let lastPayload;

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

function updateClock() {
  if (!latest?.startedAt) return;
  const seconds = Math.max(0, Math.floor(((latest.finishedAt ? Date.parse(latest.finishedAt) : Date.now()) - Date.parse(latest.startedAt)) / 1000));
  byId('elapsed').textContent = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(part => String(part).padStart(2, '0')).join(':');
}

function showJob(job) {
  byId('selected-name').textContent = job ? name(job) : 'Job evidence';
  const status = byId('selected-status');
  status.textContent = job ? labels[job.status] ?? job.status : '';
  status.className = `status ${tone(job?.status)}`;
  const phases = byId('phases');
  const timeline = byId('timeline');
  const evidence = byId('evidence');
  phases.replaceChildren(); timeline.replaceChildren(); evidence.replaceChildren();
  byId('timeline-panel').hidden = !job?.trace?.length;
  if (!job?.repair) {
    if (job?.baseline) {
      evidence.append(panel('Test result', el('p', job.baseline.resultLine ?? labels[job.baseline.status]),
        el('p', job.baseline.commit, 'commit')));
    } else evidence.append(panel('Evidence', el('p', job?.status === 'queued' ? 'Results appear when this job runs.' : 'Waiting for a saved result.')));
    return;
  }
  const repair = job.repair;
  for (const [phase, title] of Object.entries(phaseLabels)) {
    const last = job.trace.findLast(event => event.phase === phase);
    const state = last?.type === 'phase_completed' || last?.type === 'phase_reused' ? ['Complete', 'good'] :
      last?.type === 'phase_failed' ? ['Blocked', 'bad'] : last?.type === 'phase_started' ? ['Running', 'active'] : ['Pending', ''];
    phases.append(el('li', `${title} · ${state[0]}`, state[1]));
  }
  const proposal = panel('Tirion proposals', el('p', job.attempts.length ? `${job.attempts.length} saved · ${repair.candidate ? 'Candidate committed' : 'Awaiting candidate'}` : 'Waiting for the first response.'));
  for (const attempt of job.attempts.slice().reverse()) {
    const detail = el('details');
    detail.open = attempt === job.attempts.at(-1);
    detail.append(el('summary', `Attempt ${attempt.number}`), el('pre', attempt.text ?? 'Saving response…'));
    proposal.append(detail);
  }
  const match = repair.sonar && repair.replay?.testedSha === repair.sonar.sha;
  const checks = panel('Tests and SonarQube Cloud',
    el('p', repair.replay ? `${repair.replay.passed} tests passed` : 'Regression tests pending'),
    el('span', repair.sonar ? `Quality gate: ${repair.sonar.gate}${match ? ' · Same tested commit' : ' · Commit mismatch'}` : 'Quality gate pending', `gate ${match && repair.sonar.gate === 'OK' ? 'good' : ''}`),
    el('p', repair.sonar?.sha ?? repair.replay?.testedSha ?? repair.candidate, 'commit'));
  if (repair.project) {
    const link = el('a', 'Open SonarQube Cloud');
    link.href = `https://sonarcloud.io/project/overview?id=${encodeURIComponent(repair.project)}`;
    link.target = '_blank'; link.rel = 'noopener';
    checks.append(link);
  }
  evidence.append(proposal, checks);
  for (const event of job.trace) {
    const row = el('li');
    const label = event.phase ? `${phaseLabels[event.phase] ?? event.phase} · ${event.type.replace('phase_', '')}` : event.type.replaceAll('_', ' ');
    row.append(el('time', clock.format(new Date(event.at))), el('span', label));
    timeline.append(row);
  }
}

function render(data) {
  const rows = byId('jobs');
  const focused = rows.contains(document.activeElement) ? document.activeElement.dataset.job : null;
  byId('shift-name').textContent = data.startedAt ? `${data.shift} · Started ${clock.format(new Date(data.startedAt))}` : `${data.shift} · Waiting for shift log`;
  byId('progress').textContent = `${data.jobs.filter(job => job.finishedAt).length} / ${data.jobs.length}`;
  const next = data.jobs.find(job => job.status === 'queued');
  byId('next').textContent = next ? `Next scheduled: ${name(next)} at ${clock.format(Date.parse(data.startedAt) + next.afterSeconds * 1000)}` : data.finishedAt ? 'Shift complete' : '';
  selectedId ??= data.jobs.find(job => job.kind === 'vnc-repair')?.id ?? data.jobs[0]?.id;
  rows.replaceChildren();
  for (const job of data.jobs) {
    const row = el('li');
    const button = el('button');
    button.type = 'button';
    button.dataset.job = job.id;
    button.setAttribute('aria-pressed', String(selectedId === job.id));
    const meta = el('span', null, 'job-meta');
    const timestamp = job.startedAt ?? (data.startedAt && new Date(Date.parse(data.startedAt) + job.afterSeconds * 1000).toISOString());
    meta.append(el('time', timestamp ? clock.format(new Date(timestamp)) : ''), el('span', labels[job.status] ?? job.status, `status ${tone(job.status)}`));
    button.append(el('span', name(job), 'job-line'), meta);
    button.addEventListener('click', () => { selectedId = job.id; render(data); });
    row.append(button); rows.append(row);
    if (focused === job.id) button.focus({ preventScroll: true });
  }
  showJob(data.jobs.find(job => job.id === selectedId));
}

async function refresh() {
  const status = byId('connection');
  try {
    const response = await fetch('/api/shift');
    if (!response.ok) throw Error('Unable to read shift evidence');
    const { observedAt, ...data } = await response.json();
    latest = data;
    const payload = JSON.stringify(data);
    if (payload !== lastPayload) { render(data); lastPayload = payload; }
    status.removeAttribute('data-error');
    status.textContent = data.finishedAt ? '● Shift complete' : data.startedAt ? '● Live log' : 'Waiting for shift';
    status.title = `Last checked ${clock.format(new Date(observedAt))}`;
    updateClock();
  } catch {
    status.dataset.error = 'true';
    status.textContent = 'Connection lost · retrying';
  } finally {
    setTimeout(refresh, 2500);
  }
}

setInterval(updateClock, 1000);
void refresh();
