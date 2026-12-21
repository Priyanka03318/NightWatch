import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { get } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

test('dashboard reads a queued shift and a verified repair from saved evidence', async t => {
  const shift = `test-${randomUUID().slice(0, 8)}`;
  const runId = randomUUID();
  const shiftDir = join(root, 'runs', `shift-${shift}`);
  const runDir = join(root, 'runs', runId);
  await mkdir(runDir, { recursive: true });
  t.after(() => Promise.all([shiftDir, runDir].map(path => rm(path, { recursive: true, force: true }))));

  const child = fork('scripts/dashboard.mjs', [shift, '0'], { cwd: root, silent: true, execArgv: [] });
  const exited = once(child, 'exit');
  t.after(async () => { if (child.connected) child.disconnect(); await exited; });
  const [stdout] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(10000) });
  const url = stdout.toString().trim().split('Dashboard: ')[1];
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
  const snapshot = async () => (await fetch(`${url}/api/shift`)).json();

  assert.deepEqual((await snapshot()).jobs, []);
  await mkdir(shiftDir);
  const at = new Date().toISOString();
  const sha = 'a'.repeat(40);
  const log = [
    { type: 'shift_started', at, jobs: [{ id: 'repair', kind: 'vnc-repair', runId }, { id: 'next', kind: 'baseline' }] },
    { type: 'job_started', at, job: 'repair', runId },
    { type: 'job_finished', at, job: 'repair', status: 'verified' },
  ];
  await writeFile(join(shiftDir, 'events.ndjson'), log.map(entry => JSON.stringify(entry)).join('\n') + '\n');
  await writeFile(join(runDir, 'repair.json'), JSON.stringify({ status: 'verified', steps: {
    repair: { candidate: sha }, replay: { passed: 86, testedSha: sha }, verify: { gate: 'OK', sha },
  } }));
  await writeFile(join(runDir, 'tirion-attempt-1.json'), JSON.stringify({ draft: 'Thread.currentThread().interrupt();' }));
  const state = await snapshot();
  assert.equal(state.jobs[1].status, 'queued');
  assert.equal(state.jobs[0].repair.sonar.gate, 'OK');
  assert.equal(state.jobs[0].repair.sonar.sha, state.jobs[0].repair.replay.testedSha);
  assert.equal(state.jobs[0].attempts[0].text, 'Thread.currentThread().interrupt();');
  assert.equal((await fetch(url)).status, 200);
  assert.equal((await fetch(`${url}/package.json`)).status, 404);
  assert.equal((await fetch(`${url}/api/shift`, { method: 'POST' })).status, 405);
  const hostStatus = await new Promise((resolve, reject) => {
    get(`${url}/api/shift`, { headers: { host: 'example.test' } }, response => {
      response.resume();
      resolve(response.statusCode);
    }).on('error', reject);
  });
  assert.equal(hostStatus, 403);
});
