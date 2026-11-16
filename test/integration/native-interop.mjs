import { argv, stderr, stdout } from 'node:process';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { access, mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { listen, runPnpm } from './helpers.mjs';

const packageArgument = argv[2];
if (!packageArgument) {
  throw new Error('usage: node native-interop.mjs <package.tgz>');
}
const packageTarball = resolve(packageArgument);
const root = await mkdtemp(join(tmpdir(), 'ciqol-native-interop-'));

let artifact;
let serveArtifactForAnyHash = false;
let lastPutHash;
const server = createServer(async (request, response) => {
  const hash = request.url?.split('/').at(-1) ?? '';
  if (request.headers.authorization !== 'Bearer interop-token') {
    response.writeHead(401).end('invalid token');
    return;
  }
  if (request.method === 'GET') {
    if (!artifact || !serveArtifactForAnyHash) {
      response.writeHead(404).end();
    } else {
      response.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      response.write(artifact.subarray(0, Math.floor(artifact.length / 2)));
      response.end(artifact.subarray(Math.floor(artifact.length / 2)));
    }
    return;
  }
  if (request.method === 'PUT') {
    const chunks = [];
    for await (const chunk of request) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    artifact = Buffer.concat(chunks);
    if (Number(request.headers['content-length']) !== artifact.length || request.headers['transfer-encoding']) {
      response.writeHead(411).end('an upload must supply its exact Content-Length');

      return;
    }
    lastPutHash = hash;
    response.writeHead(200).end();

    return;
  }
  response.writeHead(405).end();
});

const serverUrl = await listen(server);

const command = (cwd, args, environment = {}) => {
  return runPnpm(cwd, args, {
    NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN: 'interop-token',
    NX_SELF_HOSTED_REMOTE_CACHE_SERVER: serverUrl,
    ...environment,
  });
};

const createWorkspace = async (name, nxVersion, options = {}) => {
  const { adapter } = options;
  const workspace = join(root, name);
  await mkdir(workspace, { recursive: true });
  const nxJson = adapter
    ? {
        tasksRunnerOptions: {
          default: {
            options: { cacheableOperations: ['build'] },
            runner: 'nx-remote-cache',
          },
        },
      }
    : { targetDefaults: { build: { cache: true } } };
  await Promise.all([
    writeFile(
      join(workspace, 'package.json'),
      `${JSON.stringify(
        {
          name: 'native-interop-workspace',
          private: true,
          packageManager: 'pnpm@10.33.0',
          devDependencies: {
            ...(adapter ? { 'nx-remote-cache': `file:${packageTarball}` } : {}),
            nx: nxVersion,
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
        `writeFileSync('dist/result.txt', 'native interop result\\n');\n` +
        `mkdirSync('dist/nested/empty', { recursive: true });\n` +
        `writeFileSync('dist/nested/space ü.txt', 'unicode output\\n');\n` +
        `writeFileSync('dist/binary.bin', Buffer.from(Array.from({ length: 256 }, (_, i) => i)));\n` +
        `writeFileSync('dist/nested/' + 'long'.repeat(35) + '.txt', 'long path output\\n');\n` +
        `writeFileSync('dist/executable.sh', '#!/bin/sh\\nexit 0\\n', { mode: 0o755 });\n` +
        `require('node:fs').symlinkSync('result.txt', 'dist/result-link.txt');\n` +
        `appendFileSync(env.EXECUTION_MARKER, 'executed\\n');\n` +
        `stdout.write('native interop task executed\\n');\n`,
    ),
  ]);
  await command(workspace, ['install', '--ignore-workspace', '--no-frozen-lockfile', '--ignore-scripts']);

  return workspace;
};

const assertNotExecuted = async (marker) => {
  await access(marker)
    .then(() => {
      throw new Error('a task executed instead of using the remote artifact');
    })
    .catch((cause) => {
      if (cause.code !== 'ENOENT') {
        throw cause;
      }
    });
};

const assertRestored = async (workspace, marker) => {
  await assertNotExecuted(marker);
  const output = await readFile(join(workspace, 'dist', 'result.txt'), 'utf8');
  if (output !== 'native interop result\n') {
    throw new Error('remote output was not restored');
  }
  if ((await readFile(join(workspace, 'dist/nested/space ü.txt'), 'utf8')) !== 'unicode output\n') {
    throw new Error('Unicode output was not restored');
  }
  if (!(await readFile(join(workspace, 'dist/binary.bin'))).equals(Buffer.from(Array.from({ length: 256 }, (_, i) => i)))) {
    throw new Error('binary output was not restored');
  }
  if ((await readFile(join(workspace, 'dist/nested', 'long'.repeat(35) + '.txt'), 'utf8')) !== 'long path output\n') {
    throw new Error('long-path output was not restored');
  }
  if (!(await stat(join(workspace, 'dist/nested/empty'))).isDirectory()) {
    throw new Error('empty output directory was not restored');
  }
  if (((await stat(join(workspace, 'dist/executable.sh'))).mode & 0o111) === 0) {
    throw new Error('executable permission was not restored');
  }
  if ((await readFile(join(workspace, 'dist/result-link.txt'), 'utf8')) !== output) {
    throw new Error('safe symlink output was not restored');
  }
};

const run = async (workspace, marker) => {
  const result = await command(workspace, ['exec', 'nx', 'run', 'app:build', '--output-style=static'], { EXECUTION_MARKER: marker });
  stdout.write(result.stdout);
  stderr.write(result.stderr);

  return result;
};

try {
  const nativeSource = await createWorkspace('native-source', '20.8.4', { adapter: false });
  await mkdir(join(nativeSource, 'wire-cache', 'encoding'), { recursive: true });
  await writeFile(join(nativeSource, 'wire-cache', 'encoding', 'result.txt'), 'wire encoding probe\n');
  await command(nativeSource, [
    'exec',
    'node',
    '--input-type=module',
    '-e',
    "import { createRequire } from 'node:module';\n" +
      "import { resolve } from 'node:path';\n" +
      'const require = createRequire(import.meta.url);\n' +
      "const { HttpRemoteCache } = require('nx/src/native');\n" +
      "await new HttpRemoteCache().store('encoding', resolve('wire-cache'), 'wire encoding probe', 0x01020304);\n",
  ]);
  const wireProbe = join(root, 'native-wire-probe.tar.gz');
  await writeFile(wireProbe, artifact);
  if (!execFileSync('tar', ['-xzOf', wireProbe, 'code']).equals(Buffer.from([1, 2, 3, 4]))) {
    throw new Error('the real native Nx writer did not use four-byte unsigned big-endian exit metadata');
  }
  stdout.write('native exit-code encoding: verified four-byte unsigned big-endian\n');
  const nativeSourceMarker = join(root, 'native-source-executed');
  artifact = undefined;
  serveArtifactForAnyHash = false;
  await run(nativeSource, nativeSourceMarker);
  if (!artifact || !lastPutHash) {
    throw new Error('native Nx did not upload an artifact');
  }
  const nativeBytes = artifact.length;
  const nativeHash = lastPutHash;

  const adapterTarget = await createWorkspace('adapter-target', '19.8.14', { adapter: true });
  const adapterTargetMarker = join(root, 'adapter-target-executed');
  serveArtifactForAnyHash = true;
  await run(adapterTarget, adapterTargetMarker);
  await assertRestored(adapterTarget, adapterTargetMarker);

  const adapterSource = await createWorkspace('adapter-source', '19.8.14', { adapter: true });
  const adapterSourceMarker = join(root, 'adapter-source-executed');
  artifact = undefined;
  lastPutHash = undefined;
  serveArtifactForAnyHash = false;
  await run(adapterSource, adapterSourceMarker);
  if (!artifact || !lastPutHash) {
    throw new Error('the adapter did not upload an artifact');
  }
  const adapterBytes = artifact.length;
  const adapterHash = lastPutHash;

  const nativeTarget = await createWorkspace('native-target', '20.8.4', { adapter: false });
  const nativeTargetMarker = join(root, 'native-target-executed');
  serveArtifactForAnyHash = true;
  await run(nativeTarget, nativeTargetMarker);
  await assertRestored(nativeTarget, nativeTargetMarker);

  stdout.write(`${JSON.stringify({ adapterBytes, adapterHash, nativeBytes, nativeHash })}\n`);
} finally {
  await new Promise((resolveClose) => server.close(resolveClose));
  await rm(root, { force: true, recursive: true });
}
