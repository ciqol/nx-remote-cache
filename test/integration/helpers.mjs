import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { env, stderr } from 'node:process';
import { promisify } from 'node:util';

const execute = promisify(execFile);
export const workspaceEnvironment = Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith('NX_')));

export async function runPnpm(cwd, args, environment = {}) {
  return execute('pnpm', args, {
    cwd,
    env: {
      ...workspaceEnvironment,
      CI: 'true',
      NX_DAEMON: 'false',
      ...environment,
    },
    maxBuffer: 20 * 1024 * 1024,
    timeout: 180_000,
  }).catch((cause) => {
    stderr.write(cause.stdout || '');
    stderr.write(cause.stderr || '');
    throw cause;
  });
}

export async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');

  return `http://127.0.0.1:${address.port}`;
}

export async function createCacheServer(token) {
  const artifacts = new Map();
  const requests = [];
  const server = createServer(async (request, response) => {
    const hash = request.url?.match(/^\/v1\/cache\/([a-zA-Z0-9_-]+)$/u)?.[1];
    requests.push({ hash, method: request.method });
    if (request.headers.authorization !== `Bearer ${token}`) {
      response.writeHead(401).end();
      return;
    }
    if (!hash) {
      response.writeHead(404).end();
      return;
    }
    if (request.method === 'GET') {
      const artifact = artifacts.get(hash);
      if (!artifact) {
        response.writeHead(404).end();
        return;
      }
      response
        .writeHead(200, {
          'Content-Length': artifact.length,
          'Content-Type': 'application/octet-stream',
        })
        .end(artifact);

      return;
    }
    if (request.method === 'PUT') {
      const chunks = [];
      for await (const chunk of request) {
        chunks.push(Buffer.from(chunk));
      }
      if (artifacts.has(hash)) {
        response.writeHead(409).end();
        return;
      }
      artifacts.set(hash, Buffer.concat(chunks));
      response.writeHead(200).end();

      return;
    }
    response.writeHead(405).end();
  });
  const serverUrl = await listen(server);

  return { artifacts, requests, server, serverUrl };
}
