import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);

for (const name of ['vernacular-vnc', 'unige', 'commons-io']) {
  test(`${name} repair blocks safely without Sonar configuration`, async t => {
    const cwd = await mkdtemp(join(tmpdir(), 'nightwatch-cli-'));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    const cli = fileURLToPath(new URL(`../cases/${name}/repair.mjs`, import.meta.url));
    const env = { ...process.env };
    for (const variable of ['SONAR_TOKEN', 'FPR_SONAR_ORG', 'FPR_SONAR_PROJECT', 'FPR_RUN_ID', 'FPR_VNC_BASE_SHA']) delete env[variable];
    await assert.rejects(exec(process.execPath, [cli], { cwd, env }), error => error.code === 2);
    const [id] = await readdir(join(cwd, 'runs'));
    const receipt = JSON.parse(await readFile(join(cwd, 'runs', id, 'repair.json'), 'utf8'));
    assert.equal(receipt.status, 'blocked');
    assert.match(receipt.error, /^discover: Set FPR_SONAR_ORG/);
    assert.deepEqual(receipt.steps, {});
    assert.match(receipt.omegaRunId, /^workflow_run_/);
  });
}

test('commons-io repair requires FPR_COMMONS_IO_REPO when Sonar env vars are set', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'nightwatch-cli-cio-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL('../cases/commons-io/repair.mjs', import.meta.url));
  const env = {
    ...process.env,
    SONAR_TOKEN: 'fake-token',
    FPR_SONAR_ORG: 'test-org',
    FPR_SONAR_PROJECT: 'test-project',
  };
  delete env.FPR_COMMONS_IO_REPO;
  await assert.rejects(exec(process.execPath, [cli], { cwd, env }), error => error.code === 2);
  const [id] = await readdir(join(cwd, 'runs'));
  const receipt = JSON.parse(await readFile(join(cwd, 'runs', id, 'repair.json'), 'utf8'));
  assert.equal(receipt.status, 'blocked');
  assert.match(receipt.error, /FPR_COMMONS_IO_REPO/);
});
