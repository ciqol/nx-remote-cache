import { readFile, writeFile } from 'node:fs/promises';
import { gunzipSync, gzipSync } from 'node:zlib';

const BLOCK_SIZE = 512;

export type TestTarEntry = {
  readonly body?: Buffer;
  readonly format?: 'ustar' | 'v7';
  readonly headerSize?: number;
  readonly linkName?: string;
  readonly name: string;
  readonly mode?: number;
  readonly omitMode?: boolean;
  readonly type?: 'directory' | 'file' | 'link' | 'pax' | 'symlink';
};

type WriteOctalOptions = {
  readonly offset: number;
  readonly length: number;
};

export async function writeTestTarGzip(path: string, entries: readonly TestTarEntry[]): Promise<void> {
  const parts: Buffer[] = [];
  for (const entry of entries) {
    const body = entry.body ?? Buffer.alloc(0);
    parts.push(headerFor({ ...entry, body }), body, padding(body.length));
  }
  parts.push(Buffer.alloc(BLOCK_SIZE * 2));
  await writeFile(path, gzipSync(Buffer.concat(parts)));
}

export async function readTestTarGzip(path: string): Promise<Map<string, Buffer>> {
  const tar = gunzipSync(await readFile(path));
  const entries = new Map<string, Buffer>();
  let offset = 0;
  let pendingPath: string | undefined;
  while (offset + BLOCK_SIZE <= tar.length) {
    const block = tar.subarray(offset, offset + BLOCK_SIZE);
    offset += BLOCK_SIZE;
    if (block.every((byte) => byte === 0)) {
      break;
    }
    const name = stringField(block, 0, 100);
    const size = octalField(block, 124, 12);
    const type = String.fromCharCode(block[156]);
    const body = tar.subarray(offset, offset + size);
    offset += size + ((BLOCK_SIZE - (size % BLOCK_SIZE)) % BLOCK_SIZE);
    if (type === 'x') {
      pendingPath = paxPath(body);
    } else {
      entries.set(pendingPath ?? name, Buffer.from(body));
      pendingPath = undefined;
    }
  }

  return entries;
}

const writeOctal = (header: Buffer, value: number, options: WriteOctalOptions): void => {
  const { offset, length } = options;
  header.write(value.toString(8).padStart(length - 1, '0'), offset, 'ascii');
  header[offset + length - 1] = 0;
};

const headerFor = (entry: TestTarEntry): Buffer => {
  const header = Buffer.alloc(BLOCK_SIZE);
  header.write(entry.name, 0, 100, 'utf8');
  if (!entry.omitMode) {
    writeOctal(header, entry.mode ?? 0o600, { offset: 100, length: 8 });
  }
  writeOctal(header, 0, { offset: 108, length: 8 });
  writeOctal(header, 0, { offset: 116, length: 8 });
  writeOctal(header, entry.headerSize ?? entry.body?.length ?? 0, { offset: 124, length: 12 });
  writeOctal(header, 0, { offset: 136, length: 12 });
  header.fill(0x20, 148, 156);
  header[156] =
    entry.type === 'directory'
      ? '5'.charCodeAt(0)
      : entry.type === 'symlink'
        ? '2'.charCodeAt(0)
        : entry.type === 'link'
          ? '1'.charCodeAt(0)
          : entry.type === 'pax'
            ? 'x'.charCodeAt(0)
            : '0'.charCodeAt(0);
  if (entry.linkName) {
    header.write(entry.linkName, 157, 100, 'utf8');
  }
  if (entry.format !== 'v7') {
    header.write('ustar\0', 257, 6, 'binary');
    header.write('00', 263, 2, 'ascii');
  }
  let checksum = 0;
  for (const byte of header) {
    checksum += byte;
  }
  header.write(checksum.toString(8).padStart(6, '0'), 148, 6, 'ascii');
  header[154] = 0;
  header[155] = 0x20;

  return header;
};

const padding = (size: number): Buffer => {
  return Buffer.alloc((BLOCK_SIZE - (size % BLOCK_SIZE)) % BLOCK_SIZE);
};

const stringField = (block: Buffer, offset: number, length: number): string => {
  const field = block.subarray(offset, offset + length);
  const end = field.indexOf(0);

  return (end === -1 ? field : field.subarray(0, end)).toString('utf8');
};

const octalField = (block: Buffer, offset: number, length: number): number => {
  const raw = block
    .subarray(offset, offset + length)
    .toString('ascii')
    .replace(/[\0 ]+$/u, '');
  return raw ? Number.parseInt(raw, 8) : 0;
};

const paxPath = (body: Buffer): string | undefined => {
  let offset = 0;
  while (offset < body.length) {
    const space = body.indexOf(0x20, offset);
    const length = Number(body.subarray(offset, space).toString('ascii'));
    const record = body.subarray(space + 1, offset + length - 1).toString();
    if (record.startsWith('path=')) {
      return record.slice(5);
    }
    offset += length;
  }

  return undefined;
};
