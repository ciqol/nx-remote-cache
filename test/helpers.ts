import { createServer, type IncomingMessage, type Server } from 'node:http';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function createLegacyEntry(cacheDirectory: string, hash: string, content = 'cached output\n'): Promise<void> {
  const entry = join(cacheDirectory, hash);
  await mkdir(join(entry, 'outputs', 'dist'), { recursive: true });
  await Promise.all([
    writeFile(join(entry, 'terminalOutput'), 'task terminal output\n'),
    writeFile(join(entry, 'code'), '0'),
    writeFile(join(entry, 'outputs', 'dist', 'result.txt'), content),
    writeFile(join(cacheDirectory, `${hash}.commit`), 'true'),
  ]);
}

export async function readRequestBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  return Buffer.concat(chunks);
}

export async function listen(server: Server): Promise<string> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('fake server did not expose an IP address');
  }

  return `http://127.0.0.1:${address.port}`;
}

export async function close(server: Server): Promise<void> {
  server.close();
  await once(server, 'close');
}

export { createServer };
