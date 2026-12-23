import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const root = fileURLToPath(new URL('../', import.meta.url));
const exec = promisify(execFile);

test('resuming a shift keeps the completed job and resumes only the remaining queue', async t => {
  const shiftId = `test-${randomUUID().slice(0, 8)}`;
  const runId = randomUUID();
  const dir = join(root, 'runs', `shift-${shiftId}`);
  const repairDir = join(root, 'runs', runId);
  await mkdir(dir, { recursive: true });
  await mkdir(repairDir);
  t.after(() => Promise.all([dir, repairDir].map(path => rm(path, { recursive: true, force: true }))));
  const jobs = [{ id: 'baseline', kind: 'baseline', config: 'unused.json', afterSeconds: 0 },
    { id: 'repair', kind: 'vnc-repair', runId, afterSeconds: 1 }];
  const at = new Date(Date.now() - 120000).toISOString();
  const log = [{ type: 'shift_started', at, shiftId, jobs: [{ ...jobs[0], runId: `${shiftId}-baseline` }, jobs[1]] },
    { type: 'job_started', at, job: 'baseline' }, { type: 'job_finished', at, job: 'baseline', status: 'passed' }];
  await writeFile(join(dir, 'events.ndjson'), log.map(entry => JSON.stringify(entry)).join('\n') + '\n');
  await writeFile(join(dir, 'plan.json'), JSON.stringify({ jobs }));
  await writeFile(join(repairDir, 'repair.json'), JSON.stringify({ status: 'verified' }));
  await exec(process.execPath, ['scripts/night-shift.mjs', join(dir, 'plan.json'), shiftId, '--resume'], { cwd: root });
  const summary = JSON.parse(await readFile(join(dir, 'summary.json'), 'utf8'));
  const morning = JSON.parse(await readFile(join(dir, 'morning-report.json'), 'utf8'));
  const trace = (await readFile(join(dir, 'events.ndjson'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(summary.jobs.map(job => job.status), ['passed', 'already_verified']);
  assert.equal(morning.shiftId, shiftId);
  assert.equal(morning.totals.jobs, 2);
  assert.equal(summary.startedAt, at);
  assert.ok(Date.parse(summary.segmentStartedAt) > Date.parse(at));
  assert.deepEqual(trace.filter(event => event.type === 'job_started').map(event => event.job), ['baseline', 'repair']);
  assert.equal(trace.find(event => event.type === 'shift_resumed').completedJobsReused, 1);
});

test('night-shift validates CLI args, plans, and checkpoints and honors pause.flag', async t => {
  const cli = join(root, 'scripts', 'night-shift.mjs');
  await assert.rejects(exec(process.execPath, [cli], { cwd: root }), err => err.code === 2 && /Usage: npm run night-shift/.test(err.stderr));

  const shiftId = `pause-${randomUUID().slice(0, 8)}`;
  const dir = join(root, 'runs', `shift-${shiftId}`);
  await mkdir(dir, { recursive: true });
  t.after(() => rm(dir, { recursive: true, force: true }));

  const emptyPlan = join(dir, 'empty.json');
  await writeFile(emptyPlan, JSON.stringify({ jobs: [] }));
  await assert.rejects(exec(process.execPath, [cli, emptyPlan, shiftId], { cwd: root }), err => err.code === 2 && /at least one job/.test(err.stderr));

  const dupPlan = join(dir, 'dup.json');
  const dupJob = { id: 'same', kind: 'baseline', config: 'a.json', afterSeconds: 0 };
  await writeFile(dupPlan, JSON.stringify({ jobs: [dupJob, dupJob] }));
  await assert.rejects(exec(process.execPath, [cli, dupPlan, shiftId], { cwd: root }), err => err.code === 2 && /Duplicate job/.test(err.stderr));

  const badKindPlan = join(dir, 'badkind.json');
  await writeFile(badKindPlan, JSON.stringify({ jobs: [{ id: 'j1', kind: 'unknown', afterSeconds: 0 }] }));
  await assert.rejects(exec(process.execPath, [cli, badKindPlan, shiftId], { cwd: root }), err => err.code === 2 && /Invalid configuration/.test(err.stderr));

  // Resume checkpoint errors
  const planPath = join(dir, 'plan.json');
  const jobs = [{ id: 'baseline', kind: 'baseline', config: 'unused.json', afterSeconds: 0 }];
  await writeFile(planPath, JSON.stringify({ jobs }));
  await writeFile(join(dir, 'events.ndjson'), '{"type":"shift_started"}');
  await assert.rejects(exec(process.execPath, [cli, planPath, shiftId, '--resume'], { cwd: root }), err => err.code === 2 && /incomplete entry/.test(err.stderr));

  const at = new Date().toISOString();
  const startEv = { type: 'shift_started', at, shiftId, jobs: [{ ...jobs[0], runId: `${shiftId}-baseline` }] };
  await writeFile(join(dir, 'events.ndjson'), JSON.stringify(startEv) + '\n' + JSON.stringify({ type: 'shift_finished', at }) + '\n');
  await assert.rejects(exec(process.execPath, [cli, planPath, shiftId, '--resume'], { cwd: root }), err => err.code === 2 && /already finished/.test(err.stderr));

  // Pause at safe boundary before starting the pending job
  await writeFile(join(dir, 'events.ndjson'), JSON.stringify(startEv) + '\n');
  await writeFile(join(dir, 'pause.flag'), 'pause\n');
  const { stdout } = await exec(process.execPath, [cli, planPath, shiftId, '--resume'], { cwd: root });
  assert.match(stdout, /Shift paused before baseline/);
  const events = (await readFile(join(dir, 'events.ndjson'), 'utf8')).trim().split('\n').map(l => JSON.parse(l));
  assert.ok(events.some(e => e.type === 'shift_paused' && e.nextJob === 'baseline'));
});
