import { argv, stdout } from 'node:process';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { createCacheServer, runPnpm, workspaceEnvironment } from './helpers.mjs';

const execute = promisify(execFile);
const [nxVersion, packageArgument, mode = 'explicit'] = argv.slice(2);
if (!nxVersion || !packageArgument || !['explicit', 'automatic', 'interactive'].includes(mode)) {
  throw new Error('usage: node configuration.mjs <nx-version> <package.tgz> [explicit|automatic|interactive]');
}
const packageTarball = resolve(packageArgument);
const root = await mkdtemp(join(tmpdir(), 'nx-cache-configuration-'));
const workspace = join(root, 'source');
const executionMarker = join(root, 'executions.txt');
const { artifacts, requests, server, serverUrl } = await createCacheServer('configuration-token');

const command = (cwd, args) => {
  return runPnpm(cwd, args, {
    NX_MIGRATE_USE_LOCAL: 'true',
    NX_MIGRATE_SKIP_INSTALL: 'true',
    EXECUTION_MARKER: executionMarker,
    npm_config_ignore_scripts: 'true',
    npm_config_cache: join(root, 'npm-cache'),
  });
};

const install = async (cwd) => {
  await command(cwd, ['install', '--ignore-workspace', '--no-frozen-lockfile', '--ignore-scripts']);
};

const json = async (cwd, path) => {
  return JSON.parse(await readFile(join(cwd, path), 'utf8'));
};

const interactiveCommand = async (cwd, action, options = {}) => {
  const { add = false } = options;
  const driver = String.raw`
import errno, os, pty, select, signal, sys, termios, time
pid, terminal = pty.fork()
if pid == 0:
    os.chdir(sys.argv[1])
    interactive = '--interactive=false' if sys.argv[2] == 'none' else '--interactive=true'
    args = ['pnpm', 'exec', 'nx', 'add', 'nx-remote-cache@file:' + sys.argv[4]] if sys.argv[3] == 'add' else ['pnpm', 'exec', 'nx', 'generate', 'nx-remote-cache:configure', interactive]
    os.execvpe('pnpm', args, os.environ)
termios.tcsetwinsize(terminal, (40, 140))
output = bytearray()
transcript = open(sys.argv[5], 'wb')
answered = False
status = None
deadline = time.monotonic() + 120
while time.monotonic() < deadline:
    if select.select([terminal], [], [], 0.2)[0]:
        try:
            chunk = os.read(terminal, 65536)
        except OSError as cause:
            if cause.errno != errno.EIO:
                raise
            break
        if not chunk:
            break
        output.extend(chunk)
        transcript.write(chunk)
        transcript.flush()
        if not answered and sys.argv[2] != 'none' and b'Use native HTTP caching and remove nx-remote-cache' in output and b'Keep nx-remote-cache with useLegacyCache:' in output:
            os.write(terminal, b'\x1b[B\r' if sys.argv[2] == 'configure' else b'\r')
            answered = True
    completed, child_status = os.waitpid(pid, os.WNOHANG)
    if completed:
        status = child_status
        break
else:
    os.killpg(pid, signal.SIGKILL)
    os.waitpid(pid, 0)
    raise RuntimeError('interactive configure timed out')
if status is None:
    _, status = os.waitpid(pid, 0)
os.close(terminal)
sys.stdout.write(output.decode(errors='replace'))
if sys.argv[2] != 'none' and not answered:
    raise RuntimeError('configure did not show its version-dependent choice')
sys.exit(os.waitstatus_to_exitcode(status))
`;

  return execute('python3', ['-c', driver, cwd, action, add ? 'add' : 'generate', packageTarball, join(root, `${action}-prompt.log`)], {
    cwd,
    env: {
      ...workspaceEnvironment,
      CI: '',
      NX_DAEMON: 'false',
      NX_INTERACTIVE: 'true',
      npm_config_ignore_scripts: 'true',
      npm_config_cache: join(root, 'npm-cache'),
    },
    timeout: 150_000,
    maxBuffer: 20 * 1024 * 1024,
  });
};

try {
  await mkdir(workspace);
  const files = {
    'package.json': JSON.stringify(
      {
        name: 'configuration-workspace',
        private: true,
        packageManager: 'pnpm@10.33.0',
        devDependencies: {
          nx: '20.7.2',
          'nx-remote-cache': `file:${packageTarball}`,
        },
      },
      null,
      2,
    ),
    'nx.json': JSON.stringify(
      {
        tasksRunnerOptions: {
          default: {
            runner: 'nx/tasks-runners/default',
            options: { cacheableOperations: ['build'], parallel: 3 },
          },
        },
        namedInputs: { default: ['{projectRoot}/**/*'] },
      },
      null,
      2,
    ),
    'project.json': JSON.stringify(
      {
        name: 'app',
        root: '.',
        targets: {
          build: {
            executor: 'nx:run-commands',
            options: { command: 'node build.js' },
            outputs: ['{workspaceRoot}/dist'],
          },
        },
      },
      null,
      2,
    ),
    'build.js':
      "const { appendFileSync, mkdirSync, writeFileSync } = require('node:fs');\nconst { env } = require('node:process');\nmkdirSync('dist', { recursive: true });\nwriteFileSync('dist/result.txt', 'native configuration result\\n');\nappendFileSync(env.EXECUTION_MARKER, 'executed\\n');\nconsole.log('configuration task executed');\n",
    '.env.local': `NX_SELF_HOSTED_REMOTE_CACHE_SERVER=${serverUrl}\nNX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN=configuration-token\n`,
  };
  await Promise.all(Object.entries(files).map(([path, contents]) => writeFile(join(workspace, path), `${contents}\n`)));
  await install(workspace);
  await command(workspace, ['exec', 'nx', 'generate', 'nx-remote-cache:init', '--interactive=false']);
  await command(workspace, ['exec', 'nx', 'run', 'app:build', '--output-style=static']);
  assert.ok(
    requests.some((r) => r.method === 'PUT'),
    'adapter did not upload before upgrade',
  );
  const environmentTemplate = await readFile(join(workspace, '.env.example'), 'utf8');
  await writeFile(join(workspace, 'migrations.json'), '{"migrations":[]}\n');
  const environmentFile = await readFile(join(workspace, '.env.local'), 'utf8');

  const manifest = await json(workspace, 'package.json');
  manifest.devDependencies.nx = nxVersion;
  await writeFile(join(workspace, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  await install(workspace);
  const args = ['exec', 'nx', 'generate', 'nx-remote-cache:configure', '--interactive=false', ...(mode === 'automatic' ? [] : ['--action=remove'])];
  const paths = ['package.json', 'nx.json', 'pnpm-lock.yaml'];
  const before = await Promise.all(paths.map((path) => readFile(join(workspace, path), 'utf8')));
  await command(workspace, [...args, '--dry-run']);
  assert.deepEqual(await Promise.all(paths.map((path) => readFile(join(workspace, path), 'utf8'))), before, 'configure dry run changed workspace files');
  if (mode === 'interactive') {
    await assert.rejects(command(workspace, ['exec', 'nx', 'generate', 'nx-remote-cache:configure', '--interactive=false']), (cause) => {
      assert.match(`${cause.stdout}${cause.stderr}`, /--action=remove.*--action=configure/u);
      return true;
    });
    assert.deepEqual(await Promise.all(paths.map((path) => readFile(join(workspace, path), 'utf8'))), before, 'missing action changed workspace files');
    const kept = await interactiveCommand(workspace, 'configure', { add: true });
    assert.match(kept.stdout, /Keeping nx-remote-cache with useLegacyCache: true/u);
    assert.equal((await json(workspace, 'nx.json')).useLegacyCache, true);
    assert.equal((await json(workspace, 'nx.json')).tasksRunnerOptions.default.runner, 'nx-remote-cache');
    assert.ok((await json(workspace, 'package.json')).devDependencies['nx-remote-cache']);
    await assert.rejects(interactiveCommand(workspace, 'none'), (cause) => {
      assert.match(`${cause.stdout}${cause.stderr}`, /--action=remove.*--action=configure/u);
      return true;
    });
    assert.equal((await json(workspace, 'nx.json')).useLegacyCache, true);
    await interactiveCommand(workspace, 'remove');
  } else {
    const removed = await command(workspace, args);
    assert.match(removed.stdout, /Removed nx-remote-cache and its runner configuration/u);
  }

  assert.equal((await json(workspace, 'node_modules/nx/package.json')).version, nxVersion);
  assert.equal((await json(workspace, 'package.json')).devDependencies['nx-remote-cache'], undefined);
  await assert.rejects(readFile(join(workspace, 'node_modules/nx-remote-cache/package.json')), { code: 'ENOENT' });
  const configured = await json(workspace, 'nx.json');
  assert.equal(configured.tasksRunnerOptions, undefined);
  assert.equal(configured.useLegacyCache, undefined);
  assert.equal(configured.parallel, 3);
  assert.equal(configured.targetDefaults.build.cache, true);
  assert.deepEqual(configured.namedInputs, { default: ['{projectRoot}/**/*'] });
  assert.equal(await readFile(join(workspace, 'migrations.json'), 'utf8'), '{"migrations":[]}\n');
  assert.equal(await readFile(join(workspace, '.env.example'), 'utf8'), environmentTemplate);
  assert.equal(await readFile(join(workspace, '.env.local'), 'utf8'), environmentFile);

  await command(workspace, ['exec', 'nx', 'reset']);
  await rm(join(workspace, 'dist'), { recursive: true, force: true });
  artifacts.clear();
  requests.length = 0;
  await command(workspace, ['exec', 'nx', 'run', 'app:build', '--output-style=static']);
  assert.ok(
    requests.some((r) => r.method === 'PUT'),
    'native Nx did not upload after migration',
  );

  const restoredWorkspace = join(root, 'restored');
  await mkdir(restoredWorkspace);
  const copyPaths = [...Object.keys(files), '.env.example', 'pnpm-lock.yaml', 'migrations.json'];
  await Promise.all(copyPaths.map((path) => copyFile(join(workspace, path), join(restoredWorkspace, path))));
  await install(restoredWorkspace);
  const restored = await command(restoredWorkspace, ['exec', 'nx', 'run', 'app:build', '--output-style=static']);
  assert.match(restored.stdout, /configuration task executed/u, 'native cache did not replay terminal output');
  assert.equal(await readFile(join(restoredWorkspace, 'dist/result.txt'), 'utf8'), 'native configuration result\n');
  assert.equal((await readFile(executionMarker, 'utf8')).trim().split(/\r?\n/u).length, 2, 'native cache hit executed the task again');
  stdout.write(`${JSON.stringify({ nxVersion, mode, dependencyRemoved: true, nativeCacheRestore: 'passed', environmentPreserved: true })}\n`);
} finally {
  await new Promise((done) => server.close(done));
  await rm(root, { recursive: true, force: true });
}
