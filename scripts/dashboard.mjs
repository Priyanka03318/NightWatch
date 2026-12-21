import { createServer } from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const shift = process.argv[2] ?? 'overnight-01';
const port = Number(process.argv[3] ?? 4317);
if (!/^[a-z0-9][a-z0-9-]{0,23}$/.test(shift) || !Number.isInteger(port) || port < 0 || port > 65535) {
  throw Error('Usage: npm run dashboard -- [shift-id] [port]');
}

const safeId = /^[a-z0-9][a-z0-9-]{0,79}$/;
const files = new Map([
  ['/', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']],
]);
async function read(path) {
  try { return await readFile(path, 'utf8'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return ''; }
}
const json = async path => JSON.parse(await read(path) || 'null');
async function events(path) {
  // A record is visible once the writer has appended its newline.
  const lines = (await read(path)).split('\n');
  lines.pop();
  return lines.filter(Boolean).map(line => JSON.parse(line));
}

async function details(job) {
  if (typeof job.runId !== 'string' || !safeId.test(job.runId)) return {};
  const dir = join(root, 'runs', job.runId);
  if (job.kind !== 'vnc-repair') {
    const result = await json(join(dir, 'baseline.json'));
    return result ? { baseline: { status: result.status, commit: result.commit, omegaRunId: result.omega?.runId,
      resultLine: result.stdout?.split(/\r?\n/).filter(line => /Tests run: \d+, Failures:/.test(line)).at(-1) } } : {};
  }
  const receipt = await json(join(dir, 'repair.json'));
  const trace = await events(join(dir, 'events.ndjson'));
  const names = await readdir(dir).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
  const attempts = await Promise.all(names.filter(name => /^tirion-attempt-[1-9]\d*\.json$/.test(name)).sort()
    .map(async name => {
      const draft = await json(join(dir, name)).catch(error => {
        if (!(error instanceof SyntaxError)) throw error;
        return null; // A proposal can still be in the process of being written.
      });
      return { number: Number(name.match(/\d+/)[0]), text: draft?.draft };
    }));
  return {
    trace: trace.map(({ at, type, phase, status }) => ({ at, type, phase, status })),
    attempts,
    repair: receipt && { status: receipt.status, inFlight: receipt.inFlight, omegaRunId: receipt.omegaRunId,
      project: receipt.sonarProject, baseline: receipt.steps.discover, candidate: receipt.steps.repair?.candidate,
      replay: receipt.steps.replay, sonar: receipt.steps.verify },
  };
}

async function snapshot() {
  const runs = join(root, 'runs');
  const entries = await readdir(runs, { withFileTypes: true }).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return [];
  });
  const shiftDir = entries.find(entry => entry.isDirectory() && entry.name === `shift-${shift}`);
  if (!shiftDir) return { shift, jobs: [], observedAt: new Date().toISOString() };
  const dir = join(runs, shiftDir.name);
  const trace = await events(join(dir, 'events.ndjson'));
  const start = trace.find(event => event.type === 'shift_started');
  const end = trace.findLast(event => event.type === 'shift_finished');
  const jobs = await Promise.all((start?.jobs ?? []).map(async job => {
    const started = trace.find(event => event.type === 'job_started' && event.job === job.id);
    const finished = trace.findLast(event => event.type === 'job_finished' && event.job === job.id);
    const runId = started?.runId ?? job.runId;
    return { id: job.id, kind: job.kind, runId, afterSeconds: job.afterSeconds,
      startedAt: started?.at, finishedAt: finished?.at,
      status: finished?.status ?? (started ? 'running' : 'queued'),
      ...(started ? await details({ ...job, runId }) : {}) };
  }));
  return { shift, startedAt: start?.at, finishedAt: end?.at, jobs, observedAt: new Date().toISOString() };
}

const server = createServer(async (request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Content-Security-Policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'");
  try {
    const listeningPort = server.address().port;
    if (request.headers.host !== `127.0.0.1:${listeningPort}` && request.headers.host !== `localhost:${listeningPort}`) {
      response.writeHead(403).end();
    } else if (request.method !== 'GET') {
      response.writeHead(405).end();
    } else if (request.url === '/api/shift') {
      const data = await snapshot();
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(data));
    } else if (files.has(request.url)) {
      const [file, mime] = files.get(request.url);
      const content = await readFile(join(root, 'dashboard', file));
      response.writeHead(200, { 'Content-Type': `${mime}; charset=utf-8` }).end(content);
    } else response.writeHead(404).end();
  } catch (error) {
    console.error(error.message);
    if (!response.headersSent) response.writeHead(500);
    response.end();
  }
});

server.listen(port, '127.0.0.1', () => console.log(`Dashboard: http://127.0.0.1:${server.address().port}`));
if (process.connected) process.once('disconnect', () => server.close());
