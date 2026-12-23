import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';

const root = fileURLToPath(new URL('../', import.meta.url));
const exec = promisify(execFile);

test('baseline saves reproducible passing, failing, and timed-out test results', async t => {
  const repo = await mkdtemp(join(tmpdir(), 'nightwatch-baseline-'));
  const runIds = [];
  t.after(async () => {
    await rm(repo, { recursive: true, force: true });
    await Promise.all(runIds.map(id => rm(join(root, 'runs', id), { recursive: true, force: true })));
  });
  await exec('git', ['-C', repo, 'init']);
  await writeFile(join(repo, 'tracked.txt'), 'baseline fixture\n');
  await exec('git', ['-C', repo, 'add', 'tracked.txt']);
  await exec('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'fixture']);
  const commit = (await exec('git', ['-C', repo, 'rev-parse', 'HEAD'])).stdout.trim();
  const scenarios = [
    { id: 'pass', program: 'console.log("fixture passed")', timeoutMs: 20000, expected: 'passed', exit: 0 },
    { id: 'fail', program: 'console.error("fixture failed"); process.exit(1)', timeoutMs: 20000, expected: 'command_failed', exit: 1 },
    { id: 'timeout', program: 'setInterval(() => {}, 1000)', timeoutMs: 300, expected: 'execution_error', exit: 2 },
  ];
  for (const scenario of scenarios) {
    const runId = `baseline-test-${scenario.id}-${randomUUID().slice(0, 8)}`;
    runIds.push(runId);
    const configPath = join(repo, '..', `nightwatch-${randomUUID()}.json`);
    t.after(() => rm(configPath, { force: true }));
    await writeFile(configPath, JSON.stringify({ repoPath: repo, commit, cwd: '.', command: process.execPath, args: ['-e', scenario.program], timeoutMs: scenario.timeoutMs }));
    let code = 0;
    try { await exec(process.execPath, [join(root, 'src', 'baseline.ts'), configPath, runId], { cwd: root, timeout: 90000 }); }
    catch (error) { code = error.code; }
    assert.equal(code, scenario.exit, `${scenario.id} exit`);
    const result = JSON.parse(await readFile(join(root, 'runs', runId, 'baseline.json'), 'utf8'));
    assert.equal(result.status, scenario.expected);
    assert.equal(result.commit, commit);
    assert.equal(result.omega.status, 'succeeded');
    if (scenario.id === 'timeout') assert.equal(result.timedOut, true);
  }
});
