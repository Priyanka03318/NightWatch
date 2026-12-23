import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile, appendFile, rm, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { appendEvent } from '../src/checkpoint.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const testMode = process.env.NW_WEBGOAT_CHECKPOINT_TEST === '1';
const shift = testMode ? 'webgoat-checkpoint-test' : 'overnight-webgoat-01';
const dir = join(root, 'runs', `shift-${shift}`);
const repo = join(root, 'runs', 'webgoat-source');
const java = 'C:\\Program Files\\Eclipse Adoptium\\jdk-25.0.5.10002-hotspot';
const resume = process.argv.includes('--resume');
const jobs = [
  ['label-placeholders', 'LabelPlaceholdersTest', 'Review the label placeholder formatting behavior and propose a small test coverage improvement.'],
  ['lesson-tags', 'LessonTagsTest', 'Review lesson tag handling and propose a maintainability improvement and a regression test.'],
  ['lesson-menu', 'LessonMenuServiceTest', 'Review the lesson menu service tests and identify an untested ordinary edge case.'],
  ['lesson-progress', 'LessonProgressServiceTest', 'Review lesson progress service test coverage and suggest a reliability improvement.'],
  ['hint-service', 'HintServiceTest', 'Review hint service behavior and suggest a small testable improvement.'],
  ['lesson-tracker', 'LessonTrackerTest', 'Review lesson tracking tests and suggest an ordinary state handling regression test.'],
  ['label-service', 'LabelServiceTest', 'Review label service tests and propose a maintainable edge-case test.'],
  ['report-card', 'ReportCardControllerTest', 'Review report card controller tests and propose an ordinary response handling test.'],
].map(([id, test, prompt], i) => ({ id, test, prompt, kind: 'webgoat-task', runId: `${shift}-${id}`, afterSeconds: i * (testMode ? 15 : 3600) }));

async function events() {
  try { return (await readFile(join(dir, 'events.ndjson'), 'utf8')).split('\n').filter(Boolean).map(JSON.parse); }
  catch (e) { if (e.code === 'ENOENT') return []; throw e; }
}
async function command(exe, args, cwd, env, logPath) {
  if (testMode) { await delay(1000); return { status: 'passed', exitCode: 0, stdout: 'Checkpoint test fixture', stderr: '' }; }
  return new Promise(resolve => {
    const child = spawn(exe, args, { cwd, env, windowsHide: true, shell: false });
    let stdout = '', stderr = '';
    let writes = Promise.resolve();
    const log = b => { if (logPath) writes = writes.then(() => appendFile(logPath, b)).catch(() => {}); };
    child.stdout.on('data', b => { stdout = (stdout + b).slice(-500000); log(b); });
    child.stderr.on('data', b => { stderr = (stderr + b).slice(-500000); log(b); });
    child.on('error', e => resolve({ status: 'execution_error', error: e.message, stdout, stderr }));
    child.on('close', async code => { await writes; resolve({ status: code === 0 ? 'passed' : 'command_failed', exitCode: code, stdout, stderr }); });
  });
}
async function findTest(dirPath, filename) {
  for (const entry of await readdir(dirPath, { withFileTypes: true })) {
    const path = join(dirPath, entry.name);
    if (entry.isDirectory()) { const found = await findTest(path, filename); if (found) return found; }
    else if (entry.name === filename) return path;
  }
  return null;
}
async function main() {
  if (!existsSync(join(repo, '.git')) || !existsSync(join(java, 'bin', 'java.exe'))) throw Error('WebGoat checkout or Java 25 not found.');
  const previous = await events();
  if (!resume && previous.length) throw Error('Shift already exists; use --resume.');
  if (resume && (!previous.length || previous.some(e => e.type === 'shift_finished'))) throw Error('No unfinished shift to resume.');
  await mkdir(dir, { recursive: true });
  const pidFile = join(dir, 'runner.pid');
  if (existsSync(pidFile)) {
    const existing = JSON.parse(await readFile(pidFile, 'utf8'));
    try { process.kill(existing.pid, 0); throw Error('Shift runner is already active.'); } catch (e) { if (e.code !== 'ESRCH') throw e; }
  }
  await writeFile(pidFile, JSON.stringify({ pid: process.pid, shiftId: shift, script: 'scripts/webgoat-shift.mjs' }));
  await writeFile(join(dir, 'control.json'), JSON.stringify({ controllable: true, runnerType: 'webgoat', displayName: 'WebGoat overnight 01', targetDurationSeconds: 28800 }));
  const done = new Set(previous.filter(e => e.type === 'job_finished').map(e => e.job));
  await appendEvent(dir, resume ? 'shift_resumed' : 'shift_started', { shiftId: shift, jobs, mode: 'live-maintenance' });
  const env = { ...process.env, JAVA_HOME: java, Path: `${join(java, 'bin')};${process.env.Path ?? process.env.PATH}`, TIRION_OFFLINE: '1', TIRION_BUILD_PROVIDER_PROFILE: 'ollama', TIRION_BUILD_BASE_MODEL: 'qwen3:0.6b', OLLAMA_NUM_CTX: '8192' };
  delete env.SONAR_TOKEN;
  let activeMs = 0, activeSince = null;
  for (const e of await events()) {
    if (e.type === 'shift_started' || e.type === 'shift_resumed') activeSince = Date.parse(e.at);
    else if (['shift_paused', 'shift_finished'].includes(e.type) && activeSince !== null) { activeMs += Math.max(0, Date.parse(e.at) - activeSince); activeSince = null; }
  }
  const start = Date.now();
  for (const job of jobs) {
    if (done.has(job.id)) continue;
    while (activeMs + Date.now() - start < job.afterSeconds * 1000) {
      if (existsSync(join(dir, 'pause.flag'))) { await appendEvent(dir, 'shift_paused', { nextJob: job.id, reason: 'Paused between jobs.' }); await rm(pidFile, { force: true }); return; }
      await delay(1000);
    }
    if (existsSync(join(dir, 'pause.flag'))) { await appendEvent(dir, 'shift_paused', { nextJob: job.id }); await rm(pidFile, { force: true }); return; }
    const out = join(root, 'runs', job.runId);
    await mkdir(out, { recursive: true });
    if (!previous.some(e => e.type === 'job_started' && e.job === job.id)) await appendEvent(dir, 'job_started', { job: job.id, runId: job.runId });
    const receiptPath = join(out, 'webgoat.json');
    let receipt = existsSync(receiptPath) ? JSON.parse(await readFile(receiptPath, 'utf8')) : { task: job.prompt, test: job.test };
    await writeFile(receiptPath, JSON.stringify(receipt, null, 2));
    if (!receipt.proposal || receipt.proposal.status !== 'passed') {
      if (receipt.proposal) { receipt.proposalAttempts = [...(receipt.proposalAttempts ?? []), receipt.proposal]; }
      await appendEvent(dir, 'stage_started', { job: job.id, stage: 'tirion' });
      const testFile = await findTest(join(repo, 'src', 'test', 'java', 'org', 'owasp', 'webgoat', 'container'), `${job.test}.java`);
      if (!testFile) throw Error(`Missing test file: ${job.test}`);
      const testSource = (await readFile(testFile, 'utf8')).slice(0, 3500);
      const prompt = `${job.prompt} Work only on ordinary non-security functionality. Do not inspect or suggest changes to vulnerabilities, security lessons, cryptography, or exploitation. Answer in at most three sentences. Do not use tools, edit files, or execute commands. Here is the test source:\n\n${testSource}`;
      const result = await command('tirion.exe', ['--cd', out, '--mode', 'ask', '--access', 'manual', '--deny-tool', '*', '--no-memory-auto-save', '--prompt-permission-mode', 'fail-on-ask', '--reasoning-effort', 'off', '--timeout', '420', '--max-output-tokens', '768', '--prompt', prompt], out, env, join(out, 'tirion-live.log'));
      if (result.status === 'passed' && !result.stdout.trim()) { result.status = 'execution_error'; result.error = 'Tirion returned no proposal.'; }
      receipt.proposal = result;
      await writeFile(receiptPath, JSON.stringify(receipt, null, 2));
      await appendEvent(dir, 'stage_completed', { job: job.id, stage: 'tirion', status: result.status });
    }
    if (existsSync(join(dir, 'pause.flag'))) { await appendEvent(dir, 'shift_paused', { nextJob: job.id, reason: 'Paused after Tirion proposal.' }); await rm(pidFile, { force: true }); return; }
    if (!receipt.testResult) {
      await appendEvent(dir, 'stage_started', { job: job.id, stage: 'test' });
      receipt.testResult = await command('cmd.exe', ['/d', '/s', '/c', `mvnw.cmd -B -Dtest=${job.test} test`], repo, env);
      await writeFile(receiptPath, JSON.stringify(receipt, null, 2));
      await appendEvent(dir, 'stage_completed', { job: job.id, stage: 'test', status: receipt.testResult.status });
    }
    const status = receipt.proposal.status === 'passed' && receipt.testResult.status === 'passed' ? 'passed' : 'execution_error';
    await appendEvent(dir, 'job_finished', { job: job.id, kind: job.kind, runId: job.runId, status });
  }
  while (activeMs + Date.now() - start < 28800000) {
    if (existsSync(join(dir, 'pause.flag'))) { await appendEvent(dir, 'shift_paused', { reason: 'Paused after completed jobs.' }); await rm(pidFile, { force: true }); return; }
    await delay(1000);
  }
  await appendEvent(dir, 'shift_finished', { shiftId: shift, jobs: jobs.length });
  await rm(pidFile, { force: true });
}
main().catch(e => { console.error(e.message); process.exitCode = 2; });
