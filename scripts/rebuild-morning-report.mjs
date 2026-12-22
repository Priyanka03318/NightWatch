import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyBaseline } from '../src/failure-investigation.mjs';
import { renderMorningReport, summarizeShift } from '../src/morning-report.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const shiftId = process.argv[2];
if (!/^[a-z0-9][a-z0-9-]{0,23}$/.test(shiftId ?? '') || process.argv.length !== 3) {
  throw Error('Usage: npm run report -- <shift-id>');
}
const readJson = async path => JSON.parse(await readFile(path, 'utf8'));
const dir = join(root, 'runs', `shift-${shiftId}`);
const summary = await readJson(join(dir, 'summary.json'));
if (summary.shiftId !== shiftId) throw Error('Shift summary ID mismatch');
const jobs = await Promise.all(summary.jobs.map(async job => {
  if (job.kind !== 'baseline') return job;
  const baseline = await readJson(join(root, 'runs', job.runId, 'baseline.json'));
  if (job.investigation || job.status !== 'command_failed') return { ...job, baselineSha: baseline.commit };
  const diagnosis = classifyBaseline(baseline);
  return { ...job, baselineSha: baseline.commit,
    investigation: { status: 'reported', diagnosis: diagnosis.kind, reason: diagnosis.reason } };
}));
const receipts = {};
for (const job of jobs) {
  const runId = job.kind === 'vnc-repair' ? job.runId : job.investigation?.repairRunId;
  if (!runId || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(runId) || receipts[runId]) continue;
  receipts[runId] = await readJson(join(root, 'runs', runId, 'repair.json'));
}
const report = summarizeShift({ ...summary, jobs }, receipts);
await writeFile(join(dir, 'morning-report.json.tmp'), JSON.stringify(report, null, 2) + '\n');
await rename(join(dir, 'morning-report.json.tmp'), join(dir, 'morning-report.json'));
await writeFile(join(dir, 'morning-report.md.tmp'), renderMorningReport(report));
await rename(join(dir, 'morning-report.md.tmp'), join(dir, 'morning-report.md'));
console.log(`Report saved: ${join(dir, 'morning-report.md')}`);
