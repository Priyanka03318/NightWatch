import { execFile } from 'node:child_process';
import { mkdir, readFile, realpath, rename, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  AgentWorkflowRunner, OmegaRuntime, ToolRegistry,
  defineWorkflow, inputStep, outputStep, tool, toolStep,
} from '@future-agi/omega-core';

const execute = promisify(execFile);
const projectRoot = fileURLToPath(new URL('../', import.meta.url));

type BaselineConfig = {
  repoPath: string;
  commit: string;
  cwd: string;
  command: string;
  args: string[];
  timeoutMs: number;
};

type CommandResult = {
  status: 'passed' | 'command_failed' | 'execution_error';
  exitCode: number | null;
  signal: string | null;
  errorCode: string | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
};

function parseConfig(raw: string): BaselineConfig {
  const config = JSON.parse(raw) as Partial<BaselineConfig> | null;
  if (!config || typeof config.repoPath !== 'string' || !config.repoPath.trim()
    || typeof config.commit !== 'string' || !/^[a-f0-9]{40}$/.test(config.commit)
    || typeof config.cwd !== 'string' || isAbsolute(config.cwd)
    || typeof config.command !== 'string' || !config.command.trim()
    || !Array.isArray(config.args) || config.args.some(arg => typeof arg !== 'string')
    || typeof config.timeoutMs !== 'number' || !Number.isSafeInteger(config.timeoutMs)
    || config.timeoutMs < 1 || config.timeoutMs > 30 * 60 * 1000) {
    throw new Error('Expected repoPath, a full Git SHA, a relative cwd, command, args, and timeoutMs (1–1800000).');
  }
  return config as BaselineConfig;
}

async function git(repoPath: string, ...args: string[]) {
  const { stdout } = await execute('git', ['-C', repoPath, ...args], {
    encoding: 'utf8', windowsHide: true, timeout: 15000,
  });
  return stdout.trim();
}

async function runTest(config: BaselineConfig, cwd: string): Promise<CommandResult> {
  const startedAt = new Date().toISOString();
  const started = performance.now();
  let result: Omit<CommandResult, 'startedAt' | 'finishedAt' | 'durationMs'>;
  try {
    const output = await execute(config.command, config.args, {
      cwd, timeout: config.timeoutMs, maxBuffer: 8 * 1024 * 1024,
      encoding: 'utf8', windowsHide: true,
    });
    result = {
      status: 'passed', exitCode: 0, signal: null, errorCode: null, timedOut: false, ...output,
    };
  } catch (caught) {
    const error = caught as Error & {
      code?: number | string; signal?: string; killed?: boolean; stdout?: string; stderr?: string;
    };
    const exitCode = typeof error.code === 'number' ? error.code : null;
    const timedOut = error.killed === true && error.signal === 'SIGTERM'
      && performance.now() - started >= config.timeoutMs;
    result = {
      status: timedOut || exitCode === null ? 'execution_error' : 'command_failed',
      exitCode,
      signal: error.signal ?? null,
      errorCode: typeof error.code === 'string' ? error.code : null,
      timedOut,
      stdout: error.stdout ?? '',
      stderr: error.stderr ?? '',
    };
  }
  return {
    ...result, startedAt, finishedAt: new Date().toISOString(),
    durationMs: Math.round(performance.now() - started),
  };
}

async function main() {
  const [configArg, runId, extraArg] = process.argv.slice(2);
  if (!configArg || !runId || extraArg || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(runId)) {
    throw new Error('Usage: npm run baseline -- <config.json> <run-id> (lowercase letters, digits, hyphens)');
  }

  const configFile = resolve(configArg);
  const config = parseConfig(await readFile(configFile, 'utf8'));
  const repoPath = await realpath(resolve(dirname(configFile), config.repoPath));
  const checkoutRoot = await realpath(await git(repoPath, 'rev-parse', '--show-toplevel'));
  if (relative(repoPath, checkoutRoot)) throw new Error('repoPath must be the root of the target Git checkout.');
  if (!relative(await realpath(projectRoot), repoPath)) throw new Error('Use a separate target checkout.');
  const commit = await git(repoPath, 'rev-parse', 'HEAD');
  if (commit !== config.commit) throw new Error(`Target HEAD is ${commit}, expected ${config.commit}.`);
  if (await git(repoPath, 'status', '--porcelain', '--untracked-files=all')) {
    throw new Error('Use a clean checkout for a reproducible baseline.');
  }
  const cwd = await realpath(resolve(repoPath, config.cwd));
  const withinRepo = relative(repoPath, cwd);
  if (withinRepo === '..' || withinRepo.startsWith(`..${sep}`) || isAbsolute(withinRepo)) {
    throw new Error('cwd must stay inside the target checkout.');
  }

  const runsDir = join(projectRoot, 'runs');
  const outputDir = join(runsDir, runId);
  await mkdir(runsDir, { recursive: true });
  try {
    await mkdir(outputDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new Error(`Run ID ${runId} already exists. Use a new ID to rerun the test.`);
    }
    throw error;
  }

  let commandResult: CommandResult | undefined;
  const baselineTool = tool({
    name: 'run_baseline_test',
    description: 'Run the configured baseline test on the preflighted Git revision.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    execute: async () => {
      commandResult = await runTest(config, cwd);
      return commandResult.status;
    },
  });
  const tools = new ToolRegistry();
  tools.register(baselineTool);
  const { workflow } = defineWorkflow({
    id: 'baseline', name: 'Failure Path Repair baseline',
    steps: [inputStep(), toolStep('test', baselineTool, { arguments: {} }),
      outputStep('result', { inputFrom: 'nodes.test.content' })],
  });
  const runner = new AgentWorkflowRunner({ runtime: new OmegaRuntime({ tools }), journal: false });
  const run = await runner.run(workflow, { input: { runId, commit } });
  if (!commandResult) throw new Error(`Omega did not execute the test (${run.status}).`);

  const outputFile = join(outputDir, 'baseline.json');
  const pendingFile = join(outputDir, 'baseline.pending.json');
  const evidence = {
    schemaVersion: 1, runId, commit, repoPath, cwd,
    command: config.command, args: config.args, timeoutMs: config.timeoutMs,
    omega: { workflowId: run.workflowId, runId: run.id, status: run.status },
    ...commandResult,
  };
  await writeFile(pendingFile, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
  await rename(pendingFile, outputFile);
  console.log(`Baseline ${evidence.status} on ${commit}. Saved ${outputFile}`);
  if (run.status !== 'succeeded' || evidence.status === 'execution_error') return 2;
  return evidence.status === 'passed' ? 0 : 1;
}

try {
  process.exit(await main());
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(2);
}
