import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import test from 'node:test';
import { parseConfig, runTest } from '../src/baseline.ts';

const valid = {
  repoPath: resolve('checkout'),
  commit: 'a'.repeat(40),
  cwd: '.',
  command: process.execPath,
  args: ['-e', 'process.stdout.write("ok")'],
  timeoutMs: 10000,
};

test('baseline parser accepts a pinned, bounded configuration', () => {
  assert.deepEqual(parseConfig(JSON.stringify(valid)), valid);
  assert.equal(parseConfig(JSON.stringify({ ...valid, javaMajor: 17 })).javaMajor, 17);
  assert.equal(parseConfig(JSON.stringify({ ...valid, javaMajor: 21 })).javaMajor, 21);
});

test('baseline parser rejects unsafe or incomplete configurations', () => {
  for (const bad of [
    {},
    { ...valid, commit: 'short' },
    { ...valid, cwd: resolve('absolute') },
    { ...valid, command: '' },
    { ...valid, args: ['-e', 1] },
    { ...valid, timeoutMs: 0 },
    { ...valid, timeoutMs: 30 * 60 * 1000 + 1 },
    { ...valid, javaMajor: 25 },
  ]) assert.throws(() => parseConfig(JSON.stringify(bad)), /Expected repoPath/);
});

test('baseline runner classifies pass, command failure, timeout, and Java setup failure', async () => {
  const result = await runTest(valid, process.cwd());
  assert.equal(result.status, 'passed');
  assert.equal(result.attempts?.[0]?.status, 'passed');

  const failed = await runTest({ ...valid, args: ['-e', 'process.stderr.write("bad"); process.exit(3)'] }, process.cwd());
  assert.equal(failed.status, 'command_failed');
  assert.equal(failed.exitCode, 3);
  assert.equal(failed.attempts?.[0]?.status, 'command_failed');

  const timedOut = await runTest({ ...valid, timeoutMs: 50, args: ['-e', 'setInterval(() => {}, 1000)'] }, process.cwd());
  assert.equal(timedOut.status, 'execution_error');
  assert.equal(timedOut.timedOut, true);

  const previous17 = process.env.FPR_JAVA_17_HOME;
  const previous21 = process.env.FPR_JAVA_21_HOME;
  process.env.FPR_JAVA_17_HOME = join(tmpdir(), 'missing-jdk-17');
  process.env.FPR_JAVA_21_HOME = join(tmpdir(), 'missing-jdk-21');
  try {
    const setup = await runTest({ ...valid, javaMajor: 17 }, process.cwd());
    assert.equal(setup.status, 'command_failed');
    assert.equal(setup.errorCode, 'JAVA_SETUP');
  } finally {
    if (previous17 === undefined) delete process.env.FPR_JAVA_17_HOME;
    else process.env.FPR_JAVA_17_HOME = previous17;
    if (previous21 === undefined) delete process.env.FPR_JAVA_21_HOME;
    else process.env.FPR_JAVA_21_HOME = previous21;
  }
});

test('baseline runner retries with alternate Java major on mismatch and preflight fallback', async t => {
  const base = join(tmpdir(), `nw-jdk-test-${Date.now()}`);
  const jdk17 = join(base, 'jdk17');
  const jdk21 = join(base, 'jdk21');
  await mkdir(join(jdk17, 'bin'), { recursive: true });
  await mkdir(join(jdk21, 'bin'), { recursive: true });
  await writeFile(join(jdk17, 'release'), 'JAVA_VERSION="17.0.10"\n');
  await writeFile(join(jdk21, 'release'), 'JAVA_VERSION="21.0.4"\n');
  t.after(() => rm(base, { recursive: true, force: true }));

  const prev17 = process.env.FPR_JAVA_17_HOME;
  const prev21 = process.env.FPR_JAVA_21_HOME;
  t.after(() => {
    if (prev17 === undefined) delete process.env.FPR_JAVA_17_HOME;
    else process.env.FPR_JAVA_17_HOME = prev17;
    if (prev21 === undefined) delete process.env.FPR_JAVA_21_HOME;
    else process.env.FPR_JAVA_21_HOME = prev21;
  });

  // Preflight fallback: jdk17 missing, jdk21 present
  process.env.FPR_JAVA_17_HOME = join(tmpdir(), 'missing-jdk-17');
  process.env.FPR_JAVA_21_HOME = jdk21;
  const fallback = await runTest({ ...valid, javaMajor: 17 }, process.cwd());
  assert.equal(fallback.status, 'passed');
  assert.equal(fallback.attempts?.[0]?.javaMajor, 21);

  // Runtime retry pass: fails on JAVA_HOME=jdk17 with UnsupportedClassVersionError, passes on jdk21
  process.env.FPR_JAVA_17_HOME = jdk17;
  process.env.FPR_JAVA_21_HOME = jdk21;
  const script = 'if (process.env.JAVA_HOME?.includes("jdk17")) { console.error("UnsupportedClassVersionError"); process.exit(1); } console.log("retried-ok");';
  const retriedPass = await runTest({ ...valid, javaMajor: 17, args: ['-e', script] }, process.cwd());
  assert.equal(retriedPass.status, 'passed');
  assert.equal(retriedPass.attempts?.length, 2);
  assert.equal(retriedPass.attempts?.[1]?.javaMajor, 21);

  // Runtime retry fail: fails on both with exit code 2
  const failScript = 'console.error("UnsupportedClassVersionError"); process.exit(2);';
  const retriedFail = await runTest({ ...valid, javaMajor: 17, args: ['-e', failScript] }, process.cwd());
  assert.equal(retriedFail.status, 'command_failed');
  assert.equal(retriedFail.exitCode, 2);
  assert.equal(retriedFail.attempts?.length, 2);
});
