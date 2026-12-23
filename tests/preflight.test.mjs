import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { runPreflight } from '../src/preflight.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const exec = promisify(execFile);

test('runPreflight reports missing env blockers without throwing', async () => {
  const result = await runPreflight({});
  assert.equal(result.passed, false);
  assert.ok(result.checkedAt);
  const targets = result.blockers.map(b => b.target);
  assert.ok(targets.includes('vnc'));
  assert.ok(targets.includes('jdk17'));
  assert.ok(targets.includes('maven'));
  assert.ok(targets.includes('sonar'));
});

test('runPreflight includes UNIGE and JDK 21 checks when requested', async () => {
  const result = await runPreflight({
    FPR_UNIGE_REPO: join(root, 'does-not-exist-unige'),
    FPR_JAVA_21_HOME: join(root, 'does-not-exist-jdk21'),
    FPR_JAVA_17_HOME: join(root, 'does-not-exist-jdk17'),
    FPR_VNC_REPO: join(root, 'does-not-exist-vnc'),
    FPR_MAVEN_CMD: 'missing-mvn-cmd',
  }, { includeUnige: true });
  assert.equal(result.passed, false);
  const targets = result.blockers.map(b => b.target);
  assert.ok(targets.includes('unige'));
  assert.ok(targets.includes('jdk21'));
  assert.ok(targets.includes('jdk17'));
});

test('runPreflight validates a clean local git repo commit and flags mismatch', async t => {
  const dir = join(root, 'runs', `tmp-preflight-${randomUUID().slice(0, 8)}`);
  await mkdir(dir, { recursive: true });
  t.after(() => rm(dir, { recursive: true, force: true }));
  await exec('git', ['-C', dir, 'init']);
  await writeFile(join(dir, 'a.txt'), 'hello\n');
  await exec('git', ['-C', dir, 'add', 'a.txt']);
  await exec('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'init']);
  const sha = (await exec('git', ['-C', dir, 'rev-parse', 'HEAD'])).stdout.trim();

  const okRes = await runPreflight({ FPR_VNC_REPO: dir, FPR_VNC_BASE_SHA: sha });
  assert.ok(okRes.checks.some(c => c.target === 'vnc' && c.commit === sha));

  const badRes = await runPreflight({ FPR_VNC_REPO: dir, FPR_VNC_BASE_SHA: '0'.repeat(40) });
  assert.ok(badRes.blockers.some(b => b.target === 'vnc' && b.error.includes('expected pinned commit')));

  // Dirty checkout blocker
  await writeFile(join(dir, 'dirty.txt'), 'uncommitted\n');
  const dirtyRes = await runPreflight({ FPR_VNC_REPO: dir, FPR_VNC_BASE_SHA: sha });
  assert.ok(dirtyRes.blockers.some(b => b.target === 'vnc' && b.error.includes('uncommitted changes')));
});

test('runPreflight validates JDK release files, Maven output, Ollama, and Sonar API', async t => {
  const tmpDir = join(root, 'runs', `tmp-pf-env-${randomUUID().slice(0, 8)}`);
  const jdk17Dir = join(tmpDir, 'jdk17');
  const jdk11Dir = join(tmpDir, 'jdk11');
  await mkdir(jdk17Dir, { recursive: true });
  await mkdir(jdk11Dir, { recursive: true });
  t.after(() => rm(tmpDir, { recursive: true, force: true }));
  await writeFile(jdk17Dir, 'not-used').catch(() => {});
  await writeFile(join(jdk17Dir, 'release'), 'JAVA_VERSION="17.0.10"\n');
  await writeFile(join(jdk11Dir, 'release'), 'JAVA_VERSION="11.0.22"\n');

  const origFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = origFetch; });

  globalThis.fetch = async url => {
    const u = String(url);
    if (u.includes('11434/api/tags')) {
      return new Response(JSON.stringify({ models: [{ name: 'qwen3:0.6b' }] }), { status: 200 });
    }
    if (u.includes('sonarcloud.io')) {
      return new Response(JSON.stringify({ analyses: [{ revision: 'deadbeef' }] }), { status: 200 });
    }
    return new Response('not found', { status: 404 });
  };

  const okRes = await runPreflight({
    FPR_JAVA_17_HOME: jdk17Dir,
    SONAR_TOKEN: 'fake-token-for-unit-test',
    FPR_SONAR_ORG: 'test-org',
    FPR_SONAR_PROJECT: 'test-project',
    TIRION_BUILD_BASE_MODEL: 'qwen3:0.6b',
  });
  assert.ok(okRes.checks.some(c => c.target === 'jdk17' && c.version === '17.0.10'), JSON.stringify(okRes));
  assert.ok(okRes.checks.some(c => c.target === 'ollama' && c.model === 'qwen3:0.6b'), JSON.stringify(okRes.blockers));
  assert.ok(okRes.checks.some(c => c.target === 'sonar' && c.latestRevision === 'deadbeef'), JSON.stringify(okRes.blockers));

  globalThis.fetch = async url => {
    const u = String(url);
    if (u.includes('11434/api/tags')) {
      return new Response(JSON.stringify({ models: [] }), { status: 200 });
    }
    return new Response('unauthorized', { status: 401 });
  };
  const failRes = await runPreflight({
    FPR_JAVA_17_HOME: jdk11Dir,
    SONAR_TOKEN: 'fake-token-for-unit-test',
    FPR_SONAR_ORG: 'test-org',
    TIRION_BUILD_BASE_MODEL: 'qwen3:0.6b',
  });
  assert.ok(failRes.blockers.some(b => b.target === 'jdk17' && b.error.includes('found 11.0.22')));
  assert.ok(failRes.blockers.some(b => b.target === 'ollama' && b.error.includes('missing')));
  assert.ok(failRes.blockers.some(b => b.target === 'sonar' && b.error.includes('HTTP 401')));
});

test('rebuild-morning-report writes sanitized json and markdown from saved shift data', async t => {
  const shiftId = `tmp-rpt-${randomUUID().slice(0, 8)}`;
  const shiftDir = join(root, 'runs', `shift-${shiftId}`);
  const baselineId = `${shiftId}-base`;
  const baselineDir = join(root, 'runs', baselineId);
  const repairId = randomUUID();
  const repairDir = join(root, 'runs', repairId);
  await mkdir(shiftDir, { recursive: true });
  await mkdir(baselineDir, { recursive: true });
  await mkdir(repairDir, { recursive: true });
  t.after(() => Promise.all([shiftDir, baselineDir, repairDir].map(p => rm(p, { recursive: true, force: true }))));

  const sha = 'a'.repeat(40);
  const summary = {
    shiftId,
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    elapsedSeconds: 12,
    jobs: [
      { job: 'base-check', kind: 'baseline', runId: baselineId, status: 'command_failed' },
      { job: 'vnc-fix', kind: 'vnc-repair', runId: repairId, status: 'verified' },
    ],
  };
  await writeFile(join(shiftDir, 'summary.json'), JSON.stringify(summary));
  await writeFile(join(baselineDir, 'baseline.json'), JSON.stringify({
    runId: baselineId, status: 'command_failed', exitCode: 1, commit: 'b'.repeat(40),
    stdout: 'Tests run: 1, Failures: 1, Errors: 0, Skipped: 0',
  }));
  await writeFile(join(repairDir, 'repair.json'), JSON.stringify({
    runId: repairId, status: 'verified',
    steps: {
      discover: { sha: 'b'.repeat(40), issueKey: 'KEY1' },
      repair: { candidate: sha, changedFiles: ['File.java'] },
      replay: { testedSha: sha, passed: 86 },
      verify: { sha, gate: 'OK' },
    },
  }));

  await exec(process.execPath, ['scripts/rebuild-morning-report.mjs', shiftId], { cwd: root });
  const jsonOut = JSON.parse(await readFile(join(shiftDir, 'morning-report.json'), 'utf8'));
  const mdOut = await readFile(join(shiftDir, 'morning-report.md'), 'utf8');
  assert.equal(jsonOut.shiftId, shiftId);
  assert.equal(jsonOut.totals.repairsVerified, 1);
  assert.match(mdOut, /# NightWatch morning report:/);
});
