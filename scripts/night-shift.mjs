import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { appendEvent } from '../src/checkpoint.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const uuid = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const slug = /^[a-z0-9][a-z0-9-]{0,50}$/;

function readPlan(plan, shiftId, configDir) {
  if (!plan || !Array.isArray(plan.jobs) || !plan.jobs.length) throw Error('Add at least one job to the plan');
  const seen = new Set();
  return plan.jobs.map(job => {
    if (!job || !slug.test(job.id ?? '') || !Number.isInteger(job.afterSeconds) ||
        job.afterSeconds < 0 || job.afterSeconds > 86400) throw Error('Invalid job ID or delay (0–86400 seconds)');
    let args, runId, receipt, resume = false;
    if (job.kind === 'baseline' && typeof job.config === 'string' && job.config.trim()) {
      runId = `${shiftId}-${job.id}`;
      args = ['src/baseline.ts', resolve(configDir, job.config), runId];
      receipt = 'baseline.json';
    } else if (job.kind === 'vnc-repair' && (job.runId === undefined || uuid.test(job.runId))) {
      resume = job.runId !== undefined;
      runId = job.runId ?? randomUUID();
      args = ['cases/vernacular-vnc/repair.mjs', ...(resume ? [runId] : [])];
      receipt = 'repair.json';
    } else throw Error(`Invalid configuration for job ${job.id}`);
    if (seen.has(job.id) || seen.has(`run:${runId}`)) throw Error(`Duplicate job or repair run ${job.id}`);
    seen.add(job.id);
    seen.add(`run:${runId}`);
    return { id: job.id, kind: job.kind, afterSeconds: job.afterSeconds, args, runId, receipt, resume };
  }).sort((a, b) => a.afterSeconds - b.afterSeconds);
}

async function runJob(job) {
  const receiptPath = join(root, 'runs', job.runId, job.receipt);
  let before;
  if (job.resume) {
    try { before = await readFile(receiptPath, 'utf8'); }
    catch (error) { return { status: 'setup_error', reason: `Cannot read existing repair receipt (${error.code})` }; }
    if (JSON.parse(before).status === 'verified') return { status: 'already_verified', receiptPath };
  }
  const env = { ...process.env };
  delete env.FPR_RUN_ID;
  if (job.kind === 'vnc-repair' && !job.resume) env.FPR_RUN_ID = job.runId;
  if (job.kind === 'baseline') delete env.SONAR_TOKEN;
  const outcome = await new Promise(done => {
    const child = spawn(process.execPath, job.args, { cwd: root, env, stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true });
    child.once('error', error => done({ error: error.code }));
    child.once('close', (exitCode, signal) => done({ exitCode, signal }));
  });
  const raw = await readFile(receiptPath, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (!raw || raw === before) return { status: 'execution_error', ...outcome };
  const receipt = JSON.parse(raw);
  const expected = job.kind === 'baseline' ? ['passed', 'command_failed'] : ['verified', 'blocked'];
  const valid = receipt.runId === job.runId && expected.includes(receipt.status) &&
    outcome.exitCode === ({ passed: 0, command_failed: 1, verified: 0, blocked: 2 })[receipt.status];
  return { status: valid ? receipt.status : 'execution_error', ...outcome, receiptPath };
}

async function main() {
  const [configArg, shiftId, extra] = process.argv.slice(2);
  if (!configArg || !/^[a-z0-9][a-z0-9-]{0,23}$/.test(shiftId ?? '') || extra) {
    throw Error('Usage: npm run night-shift -- <plan.json> <shift-id> (up to 24 lowercase letters, digits and hyphens)');
  }
  const configPath = resolve(configArg);
  const jobs = readPlan(JSON.parse(await readFile(configPath, 'utf8')), shiftId, dirname(configPath));
  const dir = join(root, 'runs', `shift-${shiftId}`);
  await mkdir(dirname(dir), { recursive: true });
  await mkdir(dir);
  const startedAt = new Date().toISOString();
  const started = performance.now();
  const results = [];
  await appendEvent(dir, 'shift_started', { shiftId, jobs: jobs.map(({ id, kind, afterSeconds, runId }) => ({ id, kind, afterSeconds, runId })) });
  for (const job of jobs) {
    await delay(Math.max(0, job.afterSeconds * 1000 - (performance.now() - started)));
    await appendEvent(dir, 'job_started', { job: job.id, runId: job.runId });
    let outcome;
    try { outcome = await runJob(job); }
    catch (error) { outcome = { status: 'execution_error', reason: error.code ?? error.message }; }
    const result = { job: job.id, kind: job.kind, runId: job.runId, ...outcome };
    results.push(result);
    await appendEvent(dir, 'job_finished', result);
  }
  const elapsedSeconds = Math.floor((performance.now() - started) / 1000);
  const summary = { shiftId, startedAt, finishedAt: new Date().toISOString(), elapsedSeconds, jobs: results };
  await writeFile(join(dir, 'summary.tmp'), JSON.stringify(summary, null, 2) + '\n');
  await rename(join(dir, 'summary.tmp'), join(dir, 'summary.json'));
  await appendEvent(dir, 'shift_finished', { elapsedSeconds, jobs: results.length });
  console.log(`Shift finished. Evidence saved under ${dir}`);
  if (results.some(result => ['setup_error', 'execution_error'].includes(result.status))) process.exitCode = 2;
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 2;
});
