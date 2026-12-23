import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { investigateSavedRun } from '../scripts/investigate.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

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
