import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { investigateSavedRun } from '../scripts/investigate.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const exec = promisify(execFile);

test('saved investigations validate inputs and preserve a report for non-repairable results', async t => {
  const id = `investigate-test-${randomUUID().slice(0, 8)}`;
  const dir = join(root, 'runs', id);
  await mkdir(dir, { recursive: true });
  t.after(() => rm(dir, { recursive: true, force: true }));
  await assert.rejects(investigateSavedRun('../invalid'), /Invalid baseline run ID/);
  await assert.rejects(investigateSavedRun(id, false, 'bad-id'), /Invalid repair checkpoint ID/);
  await writeFile(join(dir, 'baseline.json'), JSON.stringify({ runId: id, commit: 'bad', repoPath: dir }));
  await assert.rejects(investigateSavedRun(id), /missing pinned checkout evidence/);
  await writeFile(join(dir, 'baseline.json'), JSON.stringify({ runId: id, commit: 'a'.repeat(40), repoPath: dir,
    status: 'command_failed', exitCode: 1, stderr: 'UnsupportedClassVersionError' }));
  const result = await investigateSavedRun(id, false);
  t.after(() => rm(dirname(result.reportPath), { recursive: true, force: true }));
  assert.equal(result.status, 'reported');
  assert.equal(result.diagnosis.kind, 'setup_error');
  const saved = JSON.parse(await readFile(result.reportPath, 'utf8'));
  assert.equal(saved.status, 'reported');
  assert.ok(saved.startedAt && saved.finishedAt);
});

test('investigate CLI rejects invalid arguments and reports saved runs', async t => {
  const cli = join(root, 'scripts', 'investigate.mjs');
  await assert.rejects(exec(process.execPath, [cli], { cwd: root }), err => err.code === 2 && /Usage: npm run investigate/.test(err.stderr));
  await assert.rejects(exec(process.execPath, [cli, 'some-id', '--bad'], { cwd: root }), err => err.code === 2 && /Usage: npm run investigate/.test(err.stderr));

  const id = `investigate-cli-${randomUUID().slice(0, 8)}`;
  const dir = join(root, 'runs', id);
  await mkdir(dir, { recursive: true });
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'baseline.json'), JSON.stringify({
    runId: id, commit: 'b'.repeat(40), repoPath: dir,
    status: 'command_failed', exitCode: 1, stderr: 'UnsupportedClassVersionError',
  }));
  const { stdout } = await exec(process.execPath, [cli, id], { cwd: root });
  const [status, reportPath] = stdout.trim().split(/\s+/);
  t.after(() => rm(dirname(reportPath), { recursive: true, force: true }));
  assert.equal(status, 'reported');
});

test('investigate --repair validates resume receipt and blocks cleanly when repair cannot run', async t => {
  const id = `investigate-rep-${randomUUID().slice(0, 8)}`;
  const dir = join(root, 'runs', id);
  const resumeId = randomUUID();
  const resumeDir = join(root, 'runs', resumeId);
  await mkdir(dir, { recursive: true });
  await mkdir(resumeDir, { recursive: true });
  t.after(() => Promise.all([dir, resumeDir].map(p => rm(p, { recursive: true, force: true }))));

  const commit = '71bf1b2e06b1e2d2f22e2291f1601795e7078f10';
  await writeFile(join(dir, 'baseline.json'), JSON.stringify({
    runId: id, commit, repoPath: dir,
    status: 'command_failed', exitCode: 1,
    stdout: 'ClientEventHandlerTest.stop preserves caller interruption while stopping the worker\nTests run: 2, Failures: 1, Errors: 0, Skipped: 0',
  }));
  await writeFile(join(resumeDir, 'repair.json'), JSON.stringify({
    runId: resumeId, status: 'verified', steps: { discover: { sha: commit } },
  }));
  await assert.rejects(
    investigateSavedRun(id, true, resumeId),
    /not blocked at the pinned baseline/,
  );

  // When resume receipt IS blocked at the pinned baseline, worker runs and returns repair_blocked without Sonar creds
  await writeFile(join(resumeDir, 'repair.json'), JSON.stringify({
    runId: resumeId, status: 'blocked', steps: { discover: { sha: commit } },
  }));
  const prev = { ...process.env };
  delete process.env.SONAR_TOKEN;
  delete process.env.FPR_SONAR_ORG;
  delete process.env.FPR_SONAR_PROJECT;
  t.after(() => { process.env = prev; });
  const result = await investigateSavedRun(id, true, resumeId);
  t.after(() => rm(dirname(result.reportPath), { recursive: true, force: true }));
  assert.equal(result.status, 'repair_blocked');
  assert.equal(result.repairRunId, resumeId);
});
