import { randomFillSync } from 'node:crypto';
import { access, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { RemoteCacheClient } from '../../src/cache-client';
import { resolveConfig } from '../../src/config';
import { createNativeArchive } from '../../src/archive';
import { AuthenticationError } from '../../src/errors';
import { close, createLegacyEntry, createServer, listen, readRequestBody } from '../helpers';

const temporaryDirectories: string[] = [];
const servers: Server[] = [];

type CreateClientOptions = {
  readonly warnings?: string[];
  readonly retries?: number;
  readonly maxArtifactSizeBytes?: number;
  readonly maxExtractedSizeBytes?: number;
};

const temporaryDirectory = async (): Promise<string> => {
  const directory = await mkdtemp(join(tmpdir(), 'ciqol-client-test-'));
  temporaryDirectories.push(directory);

  return directory;
};

afterEach(async () => {
  await Promise.all(servers.splice(0).map(close));
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { force: true, recursive: true })));
});

const client = (server: string, options: CreateClientOptions = {}): RemoteCacheClient => {
  const { warnings = [], retries = 1, maxArtifactSizeBytes, maxExtractedSizeBytes } = options;
  return new RemoteCacheClient(
    resolveConfig(
      { retries, timeoutMs: 2_000, maxArtifactSizeBytes, maxExtractedSizeBytes },
      {
        NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN: 'test-token',
        NX_SELF_HOSTED_REMOTE_CACHE_SERVER: server,
      },
    ),
    (warning) => warnings.push(warning),
  );
};

describe('RemoteCacheClient', () => {
  it('misses, uploads, and restores outputs, terminal output, and exit code', async () => {
    const artifacts = new Map<string, Buffer>();
    const requests: Array<{
      length?: string;
      method?: string;
      token?: string;
    }> = [];
    const server = createServer(async (request, response) => {
      const hash = request.url?.split('/').at(-1) ?? '';
      requests.push({
        length: request.headers['content-length'],
        method: request.method,
        token: request.headers.authorization,
      });
      if (request.method === 'GET') {
        const artifact = artifacts.get(hash);
        if (!artifact) {
          response.writeHead(404).end();
        } else {
          response
            .writeHead(200, {
              'Content-Length': artifact.length,
              'Content-Type': 'application/octet-stream',
            })
            .end(artifact);
        }

        return;
      }
      if (request.method === 'PUT') {
        const body = await readRequestBody(request);
        artifacts.set(hash, body);
        response.writeHead(202).end();

        return;
      }
      response.writeHead(405).end();
    });
    servers.push(server);
    const url = await listen(server);
    const remote = client(url);
    const root = await temporaryDirectory();
    const source = join(root, 'source');
    const target = join(root, 'target');

    await expect(remote.retrieve('123', target)).resolves.toBe(false);
    await createLegacyEntry(source, '123', 'first result\n');
    await expect(remote.store('123', source)).resolves.toBe(true);
    await expect(remote.retrieve('123', target)).resolves.toBe(true);

    await expect(readFile(join(target, '123', 'outputs', 'dist', 'result.txt'), 'utf8')).resolves.toBe('first result\n');
    await expect(readFile(join(target, '123', 'terminalOutput'), 'utf8')).resolves.toBe('task terminal output\n');
    await expect(readFile(join(target, '123', 'code'), 'utf8')).resolves.toBe('0');
    expect(requests.at(-2)).toMatchObject({
      method: 'PUT',
      token: 'Bearer test-token',
    });
    expect(Number(requests.at(-2)?.length)).toBe(artifacts.get('123')?.length);
  });

  it('treats immutable 409 uploads as success', async () => {
    const server = createServer(async (request, response) => {
      await readRequestBody(request);
      response.writeHead(409).end();
    });
    servers.push(server);
    const root = await temporaryDirectory();
    await createLegacyEntry(root, '409');
    await expect(client(await listen(server)).store('409', root)).resolves.toBe(true);
  });

  it.each(['0', 'Thu, 01 Jan 1970 00:00:00 GMT', 'invalid'])('retries a rate-limited read with Retry-After %s', async (retryAfter) => {
    let requests = 0;
    const warnings: string[] = [];
    const server = createServer((_request, response) => {
      requests += 1;
      if (requests === 1) {
        response.writeHead(429, { 'Retry-After': retryAfter }).end();
        return;
      }
      response.writeHead(404).end();
    });
    servers.push(server);
    const remote = client(await listen(server), { warnings });
    await expect(remote.retrieve('limited', await temporaryDirectory())).resolves.toBe(false);
    expect(requests).toBe(2);
    expect(warnings).toEqual([]);
  });

  it('fails open once after bounded 5xx retries', async () => {
    let requestCount = 0;
    const warnings: string[] = [];
    const server = createServer((_request, response) => {
      requestCount += 1;
      response.writeHead(503).end('temporarily unavailable');
    });
    servers.push(server);
    const remote = client(await listen(server), { warnings, retries: 2 });
    const root = await temporaryDirectory();

    await expect(remote.retrieve('500', root)).resolves.toBe(false);
    expect(requestCount).toBe(3);
    expect(warnings).toHaveLength(1);
    await expect(remote.retrieve('501', root)).resolves.toBe(false);
    expect(warnings).toHaveLength(1);
  });

  it('fails open after bounded network retries', async () => {
    const warnings: string[] = [];
    const unavailable = createServer();
    servers.push(unavailable);
    const url = await listen(unavailable);
    await close(unavailable);
    servers.splice(servers.indexOf(unavailable), 1);

    const remote = client(url, { warnings, retries: 1 });
    await expect(remote.retrieve('offline', await temporaryDirectory())).resolves.toBe(false);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/Remote cache read failed/u);
  });

  it('does not retry authentication and remembers the failure', async () => {
    let requestCount = 0;
    const server = createServer((_request, response) => {
      requestCount += 1;
      response.writeHead(401).end('invalid token');
    });
    servers.push(server);
    const remote = client(await listen(server), { warnings: [], retries: 5 });
    const root = await temporaryDirectory();

    await expect(remote.retrieve('401', root)).rejects.toThrow(AuthenticationError);
    await expect(remote.retrieve('another', root)).rejects.toThrow(/ACCESS_TOKEN/u);
    expect(requestCount).toBe(1);
  });

  it.each([
    { status: 401, operation: 'retrieve' as const },
    { status: 403, operation: 'retrieve' as const },
    { status: 401, operation: 'store' as const },
    { status: 403, operation: 'store' as const },
  ])('does not expose an echoed token on $operation HTTP $status', async ({ status, operation }) => {
    const server = createServer(async (request, response) => {
      await readRequestBody(request);
      response.writeHead(status).end(`Rejected ${request.headers.authorization}`);
    });
    servers.push(server);
    const root = await temporaryDirectory();
    await createLegacyEntry(root, 'auth');
    const remote = client(await listen(server));
    const failure = await remote[operation]('auth', root).catch((cause: unknown) => cause);
    expect(failure).toBeInstanceOf(AuthenticationError);
    expect(String(failure)).toContain('ACCESS_TOKEN');
    expect(String(failure)).not.toContain('test-token');
    expect(String(failure)).not.toContain('Bearer');
  });

  it('rejects a corrupt artifact and runs locally', async () => {
    const warnings: string[] = [];
    const server = createServer((_request, response) => {
      response
        .writeHead(200, {
          'Content-Length': 6,
          'Content-Type': 'application/octet-stream',
        })
        .end('broken');
    });
    servers.push(server);
    const remote = client(await listen(server), { warnings });

    await expect(remote.retrieve('corrupt', await temporaryDirectory())).resolves.toBe(false);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/Invalid remote cache artifact/u);
  });

  it('handles concurrent immutable uploads of the same hash', async () => {
    let stored = false;
    const server = createServer(async (request, response) => {
      await readRequestBody(request);
      if (stored) {
        response.writeHead(409).end();
      } else {
        stored = true;
        response.writeHead(200).end();
      }
    });
    servers.push(server);
    const root = await temporaryDirectory();
    await createLegacyEntry(root, 'same');
    const remote = client(await listen(server));

    await expect(Promise.all([remote.store('same', root), remote.store('same', root)])).resolves.toEqual([true, true]);
  });

  it('streams a large artifact through disk-backed archives', async () => {
    let uploadedLength = 0;
    const server = createServer(async (request, response) => {
      const body = await readRequestBody(request);
      uploadedLength = body.length;
      response.writeHead(200).end();
    });
    servers.push(server);
    const root = await temporaryDirectory();
    await createLegacyEntry(root, 'large');
    const incompressible = randomFillSync(Buffer.allocUnsafe(8 * 1024 * 1024));
    await writeFile(join(root, 'large', 'outputs', 'dist', 'large.bin'), incompressible);

    await expect(client(await listen(server)).store('large', root)).resolves.toBe(true);
    expect(uploadedLength).toBeGreaterThan(7 * 1024 * 1024);
  });

  it('extracts a chunked download before its response ends and commits only after validation', async () => {
    const root = await temporaryDirectory();
    const source = join(root, 'source');
    const target = join(root, 'target');
    const archive = join(root, 'download.tar.gz');
    await createLegacyEntry(source, 'streaming');
    const bytes = randomFillSync(Buffer.allocUnsafe(1024 * 1024));
    await writeFile(join(source, 'streaming', 'outputs', 'dist', 'streamed.bin'), bytes);
    await createNativeArchive(source, 'streaming', { archivePath: archive });
    const body = await readFile(archive);
    let finishResponse: (() => void) | undefined;
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      response.write(body.subarray(0, Math.floor(body.length / 2)));
      finishResponse = () => response.end(body.subarray(Math.floor(body.length / 2)));
    });
    servers.push(server);
    const pending = client(await listen(server)).retrieve('streaming', target);
    try {
      await expect
        .poll(async () => {
          const paths = await readdir(target, { recursive: true }).catch((cause: NodeJS.ErrnoException) => {
            if (cause.code === 'ENOENT') {
              return [];
            }
            throw cause;
          });
          const file = paths.find((path) => path.endsWith('streamed.bin'));

          return file ? (await stat(join(target, file))).size : 0;
        })
        .toBeGreaterThan(0);
      await expect(access(join(target, 'streaming.commit'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      finishResponse?.();
      await pending;
    }

    await expect(pending).resolves.toBe(true);
    expect(await readFile(join(target, 'streaming', 'outputs', 'dist', 'streamed.bin'))).toEqual(bytes);
    expect((await readdir(target)).sort()).toEqual(['streaming', 'streaming.commit']);
  });

  it('discards an interrupted staging entry and retries the download from the beginning', async () => {
    const root = await temporaryDirectory();
    const source = join(root, 'source');
    const target = join(root, 'target');
    const archive = join(root, 'retry.tar.gz');
    await createLegacyEntry(source, 'interrupted');
    await writeFile(join(source, 'interrupted', 'outputs', 'dist', 'large.bin'), randomFillSync(Buffer.allocUnsafe(128 * 1024)));
    await createNativeArchive(source, 'interrupted', { archivePath: archive });
    const body = await readFile(archive);
    let requests = 0;
    const server = createServer((_request, response) => {
      requests += 1;
      response.writeHead(200, { 'Content-Length': body.length });
      if (requests === 1) {
        response.write(body.subarray(0, Math.floor(body.length / 2)));
        setImmediate(() => response.destroy());

        return;
      }
      response.end(body);
    });
    servers.push(server);
    const warnings: string[] = [];

    await expect(client(await listen(server), { warnings, retries: 1 }).retrieve('interrupted', target)).resolves.toBe(true);
    expect(requests).toBe(2);
    expect(warnings).toEqual([]);
    expect((await readdir(target)).sort()).toEqual(['interrupted', 'interrupted.commit']);
  });

  it('never commits files from a download with a corrupt gzip checksum', async () => {
    const root = await temporaryDirectory();
    const source = join(root, 'source');
    const target = join(root, 'target');
    const archive = join(root, 'corrupt-footer.tar.gz');
    await createLegacyEntry(source, 'checksum');
    await createNativeArchive(source, 'checksum', { archivePath: archive });
    const body = await readFile(archive);
    body[body.length - 8] ^= 1;
    const server = createServer((_request, response) => response.writeHead(200).end(body));
    servers.push(server);

    await expect(client(await listen(server)).retrieve('checksum', target)).resolves.toBe(false);
    expect(await readdir(target)).toEqual([]);
  });

  it('removes partial extracted files when all transport attempts fail', async () => {
    const root = await temporaryDirectory();
    const source = join(root, 'source');
    const target = join(root, 'target');
    const archive = join(root, 'incomplete.tar.gz');
    await createLegacyEntry(source, 'incomplete');
    await createNativeArchive(source, 'incomplete', { archivePath: archive });
    const body = await readFile(archive);
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'Content-Length': body.length });
      response.write(body.subarray(0, Math.floor(body.length / 2)));
      setImmediate(() => response.destroy());
    });
    servers.push(server);

    await expect(client(await listen(server), { retries: 0 }).retrieve('incomplete', target)).resolves.toBe(false);
    expect(await readdir(target)).toEqual([]);
  });

  it.each([
    { maxArtifactSizeBytes: 32, maxExtractedSizeBytes: 1024 * 1024 },
    { maxArtifactSizeBytes: 1024 * 1024, maxExtractedSizeBytes: 32 },
  ])('enforces streaming download limits without Content-Length: %j', async (limits) => {
    const root = await temporaryDirectory();
    const source = join(root, 'source');
    const target = join(root, 'target');
    const archive = join(root, 'limited.tar.gz');
    await createLegacyEntry(source, 'limited');
    await createNativeArchive(source, 'limited', { archivePath: archive });
    const body = await readFile(archive);
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      response.write(body.subarray(0, 16));
      response.end(body.subarray(16));
    });
    servers.push(server);
    const warnings: string[] = [];

    await expect(client(await listen(server), { ...limits, warnings }).retrieve('limited', target)).resolves.toBe(false);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/exceeds max/u);
    expect(await readdir(target)).toEqual([]);
  });

  it('closes the response when local staging cannot be initialized', async () => {
    const root = await temporaryDirectory();
    const target = join(root, 'not-a-directory');
    await writeFile(target, 'existing file');
    let responseClosed: (() => void) | undefined;
    const closed = new Promise<void>((resolve) => {
      responseClosed = resolve;
    });
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      response.write(Buffer.from([0x1f, 0x8b]));
      response.once('close', () => responseClosed?.());
    });
    servers.push(server);

    await expect(client(await listen(server), { retries: 0 }).retrieve('staging', target)).resolves.toBe(false);
    await closed;
    expect(await readFile(target, 'utf8')).toBe('existing file');
  });
});
