import { argv, stdout } from 'node:process';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createCacheServer, runPnpm } from './helpers.mjs';

const [nxVersion, packageArgument, upgradeFrom] = argv.slice(2);
if (!nxVersion || !packageArgument) {
  throw new Error('usage: node compatibility.mjs <nx-version> <package.tgz> [upgrade-from]');
}

const packageTarball = resolve(packageArgument);
const root = await mkdtemp(join(tmpdir(), `ciqol-nx-${nxVersion}-`));
const executionMarker = join(root, 'executions.txt');
const { artifacts, requests, server, serverUrl } = await createCacheServer('compatibility-token');

const command = (cwd, args, environment = {}) => {
  return runPnpm(cwd, args, {
    NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN: 'compatibility-token',
    NX_SELF_HOSTED_REMOTE_CACHE_SERVER: serverUrl,
    ...environment,
  });
};

const createWorkspace = async (name) => {
  const setupVersion = upgradeFrom || nxVersion;
  const workspace = join(root, name);
  await mkdir(workspace, { recursive: true });
  const nxJson = {
    tasksRunnerOptions: {
      default: {
        options: { cacheableOperations: ['build'] },
        runner: 'nx/tasks-runners/default',
      },
    },
  };
  await Promise.all([
    writeFile(
      join(workspace, 'package.json'),
      `${JSON.stringify(
        {
          name: 'compatibility-workspace',
          private: true,
          packageManager: 'pnpm@10.33.0',
          devDependencies: {
            'nx-remote-cache': `file:${packageTarball}`,
            nx: setupVersion,
          },
        },
        null,
        2,
      )}\n`,
    ),
    writeFile(join(workspace, 'nx.json'), `${JSON.stringify(nxJson, null, 2)}\n`),
    writeFile(
      join(workspace, 'project.json'),
      `${JSON.stringify(
        {
          name: 'app',
          root: '.',
          targets: {
            build: {
              executor: 'nx:run-commands',
              options: { command: 'node build.js' },
              inputs: ['{projectRoot}/build.js'],
              outputs: ['{workspaceRoot}/dist'],
            },
          },
        },
        null,
        2,
      )}\n`,
    ),
    writeFile(
      join(workspace, 'build.js'),
      `const { appendFileSync, mkdirSync, writeFileSync } = require('node:fs');\n` +
        `const { env, stdout } = require('node:process');\n` +
        `mkdirSync('dist', { recursive: true });\n` +
        `writeFileSync('dist/result.txt', 'compatibility result\\n');\n` +
        `appendFileSync(env.EXECUTION_MARKER, 'executed\\n');\n` +
        `stdout.write('compatibility task executed\\n');\n`,
    ),
  ]);
  await command(workspace, ['install', '--ignore-workspace', '--no-frozen-lockfile', '--ignore-scripts']);
  const usesNativeCapableNx = Number(setupVersion.split('.')[0]) === 20 && Number(setupVersion.split('.')[1]) >= 8;
  const before = await readFile(join(workspace, 'nx.json'), 'utf8');
  const generator = name === 'second' ? 'configure' : 'init';
  const args = ['exec', 'nx', 'generate', `nx-remote-cache:${generator}`, '--interactive=false', ...(usesNativeCapableNx ? ['--action=configure'] : [])];
  await command(workspace, [...args, '--dry-run']);
  assert.equal(await readFile(join(workspace, 'nx.json'), 'utf8'), before, 'dry run changed nx.json');
  if (name === 'first' && Number(setupVersion.split('.')[0]) >= 18 && !usesNativeCapableNx) {
    await command(workspace, ['exec', 'nx', 'add', `nx-remote-cache@file:${packageTarball}`, '--interactive=false']);
  } else {
    await command(workspace, args);
  }
  const configured = await readFile(join(workspace, 'nx.json'), 'utf8');
  const config = JSON.parse(configured);
  assert.equal(config.tasksRunnerOptions.default.runner, 'nx-remote-cache');
  assert.deepEqual(config.tasksRunnerOptions.default.options.cacheableOperations, ['build']);
  assert.equal(config.useLegacyCache, Number(setupVersion.split('.')[0]) >= 20 ? true : undefined);
  const template = await readFile(join(workspace, '.env.example'), 'utf8');
  assert.ok(template.includes('NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN=\n'));
  assert.ok(!template.includes('compatibility-token'), 'generator copied a token from its environment');
  await command(workspace, args);
  assert.equal(await readFile(join(workspace, 'nx.json'), 'utf8'), configured, 'second init changed nx.json');
  if (upgradeFrom) {
    const manifestPath = join(workspace, 'package.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    manifest.devDependencies.nx = nxVersion;
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    await command(workspace, ['install', '--ignore-workspace', '--no-frozen-lockfile', '--ignore-scripts']);
    assert.equal(JSON.parse(await readFile(join(workspace, 'node_modules/nx/package.json'), 'utf8')).version, nxVersion, 'Nx dependency was not upgraded');
    assert.equal(await readFile(join(workspace, 'nx.json'), 'utf8'), configured, 'Nx upgrade changed the cache configuration');
  }

  return workspace;
};

try {
  const first = await createWorkspace('first');
  const firstRun = await command(first, ['exec', 'nx', 'run', 'app:build', '--output-style=static'], { EXECUTION_MARKER: executionMarker });
  if (!firstRun.stdout.includes('compatibility task executed')) {
    throw new Error('first workspace did not execute the task');
  }
  const put = requests.find((request) => request.method === 'PUT');
  if (!put || !artifacts.has(put.hash)) {
    throw new Error('first workspace did not upload an artifact');
  }

  const second = await createWorkspace('second');
  const secondRun = await command(second, ['exec', 'nx', 'run', 'app:build', '--output-style=static'], { EXECUTION_MARKER: executionMarker });
  const executions = (await readFile(executionMarker, 'utf8')).trim().split(/\r?\n/u);
  if (executions.length !== 1) {
    throw new Error(`expected one task execution, observed ${executions.length}`);
  }
  if (!secondRun.stdout.includes('compatibility task executed')) {
    throw new Error('cached terminal output was not replayed');
  }
  const restored = await readFile(join(second, 'dist', 'result.txt'), 'utf8');
  if (restored !== 'compatibility result\n') {
    throw new Error('cached output was not restored correctly');
  }

  if (nxVersion === '19.8.14') {
    const args = ['exec', 'nx', 'run', 'app:build', '--output-style=static'];
    const missingServer = { NX_SELF_HOSTED_REMOTE_CACHE_SERVER: '', EXECUTION_MARKER: executionMarker };
    const localEnv = { ...missingServer, CI: 'false' };
    const local = await command(second, args, localEnv);
    assert.match(local.stdout + local.stderr, /Continuing with the local cache/u);
    const beforeRepeat = await readFile(executionMarker, 'utf8');
    await command(second, args, localEnv);
    assert.equal(await readFile(executionMarker, 'utf8'), beforeRepeat, 'local cache should still work');
    await assert.rejects(command(second, args, { ...missingServer, CI: 'true' }), (cause) => {
      assert.match(cause.stdout + cause.stderr, /Set NX_SELF_HOSTED_REMOTE_CACHE_SERVER/u);

      return true;
    });
  }

  const requestsBeforeSkip = requests.length;
  const skipped = await createWorkspace('skipped');
  await command(skipped, ['exec', 'nx', 'run', 'app:build', '--output-style=static'], { EXECUTION_MARKER: executionMarker, NX_SKIP_REMOTE_CACHE: 'true' });
  if (requests.length !== requestsBeforeSkip) {
    throw new Error('skip-remote-cache behavior made an HTTP request');
  }

  stdout.write(
    `${JSON.stringify({ artifactBytes: artifacts.get(put.hash).length, hash: put.hash, nxVersion, upgradeFrom, generator: 'passed', dryRun: 'passed', idempotent: true, cacheRestore: 'passed', skipRemoteCache: 'passed' })}\n`,
  );
} finally {
  await new Promise((resolveClose) => server.close(resolveClose));
  await rm(root, { force: true, recursive: true });
}
