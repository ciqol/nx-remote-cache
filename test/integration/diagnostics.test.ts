import { mkdtemp, rm } from 'node:fs/promises';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type * as nodeUtil from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RemoteCacheClient } from '../../src/cache-client';
import { resolveConfig } from '../../src/config';
import { close, createLegacyEntry, createServer, listen, readRequestBody } from '../helpers';

const diagnostics = vi.hoisted(() => ({
  lines: [] as string[],
  enabled: new Set(['nx-remote-cache']),
}));
vi.mock('node:util', async (importOriginal) => {
  const actual = await importOriginal<typeof nodeUtil>();
  return {
    ...actual,
    debuglog: (section: string) =>
      Object.defineProperty(
        (message: string, ...values: unknown[]) => {
          if (diagnostics.enabled.has(section)) {
            diagnostics.lines.push(actual.format(message, ...values));
          }
        },
        'enabled',
        { get: () => diagnostics.enabled.has(section) },
      ),
  };
});

const servers: Server[] = [];
const directories: string[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map(close));
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
  diagnostics.lines.splice(0);
  diagnostics.enabled.clear();
  diagnostics.enabled.add('nx-remote-cache');
});

describe('safe diagnostics', () => {
  it('traces misses, retries, transfers and hits without exposing credentials or server bodies', async () => {
    const token = 'diagnostic-secret-token';
    const echoed = `private response ${token}`;
    let requests = 0;
    let artifact: Buffer | undefined;
    const server = createServer(async (request, response) => {
      requests += 1;
      if (requests === 1) {
        response.writeHead(503).end(echoed);
        return;
      }
      if (request.method === 'PUT') {
        artifact = await readRequestBody(request);
        response.writeHead(202).end();

        return;
      }
      if (!artifact) {
        response.writeHead(404).end();
        return;
      }
      response.writeHead(200).end(artifact);
    });
    servers.push(server);
    const directory = await mkdtemp(join(tmpdir(), 'nx-diagnostics-'));
    directories.push(directory);
    const url = await listen(server);
    const client = new RemoteCacheClient(
      resolveConfig(
        { retries: 1 },
        {
          NX_SELF_HOSTED_REMOTE_CACHE_SERVER: url,
          NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN: token,
        },
      ),
    );
    expect(await client.retrieve('trace', join(directory, 'target'))).toBe(false);
    await createLegacyEntry(join(directory, 'source'), 'trace');
    expect(await client.store('trace', join(directory, 'source'))).toBe(true);
    expect(await client.retrieve('trace', join(directory, 'target'))).toBe(true);
    const output = diagnostics.lines.join('\n');
    expect(output).toContain('HTTP GET status=503');
    expect(output).toContain('retry attempt=1 limit=1');
    expect(output).toContain('cache miss');
    expect(output).toContain('cache upload completed bytes=');
    expect(output).toContain('cache download completed bytes=');
    expect(output).toContain('cache restore completed hit=true');
    for (const secret of [token, echoed, url, 'Bearer']) {
      expect(output).not.toContain(secret);
    }
  });

  it.each(['http', 'https'])('blocks Node %s tracing before constructing an authenticated request', (section) => {
    diagnostics.enabled.add(section);
    expect(() =>
      resolveConfig(
        {},
        {
          NX_SELF_HOSTED_REMOTE_CACHE_SERVER: 'https://cache.example.com',
          NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN: 'diagnostic-secret-token',
        },
      ),
    ).toThrow(/Use NODE_DEBUG=nx-remote-cache instead/u);
  });

  it('stays quiet when the diagnostic namespace is disabled', async () => {
    diagnostics.enabled.clear();
    const server = createServer((_request, response) => response.writeHead(404).end());
    servers.push(server);
    const directory = await mkdtemp(join(tmpdir(), 'nx-diagnostics-'));
    directories.push(directory);
    const client = new RemoteCacheClient(
      resolveConfig(
        {},
        {
          NX_SELF_HOSTED_REMOTE_CACHE_SERVER: await listen(server),
        },
      ),
    );
    expect(await client.retrieve('quiet', directory)).toBe(false);
    expect(diagnostics.lines).toEqual([]);
  });
});
