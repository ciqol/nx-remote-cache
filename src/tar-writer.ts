import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { InvalidArtifactError } from './errors';

const BLOCK_SIZE = 512;
const END_MARKERS = Buffer.alloc(2 * BLOCK_SIZE);
const TYPE_FLAGS = { file: '0', directory: '5', symlink: '2', pax: 'x' } as const;

type Header = {
  readonly type: keyof typeof TYPE_FLAGS;
  readonly name: string;
  readonly linkname?: string;
  readonly mode: number;
  readonly uid?: number;
  readonly gid?: number;
  readonly mtime?: number;
  readonly size: number;
};

export type TarWriteEntry = Omit<Header, 'type'> & {
  readonly type: 'file' | 'directory' | 'symlink';
  readonly body?: string | Buffer;
};

export async function* writeTarArchive(entries: AsyncIterable<TarWriteEntry>, signal?: AbortSignal): AsyncGenerator<Buffer> {
  for await (const entry of entries) {
    signal?.throwIfAborted();
    yield* entryHeaders(entry);
    let written = 0;
    if (typeof entry.body === 'string') {
      // The inclusive end allows one extra byte to detect growth without streaming past the declared size.
      const file = await open(entry.body, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const input = file.createReadStream({ end: entry.size, signal });
        for await (const chunk of input as AsyncIterable<Buffer>) {
          written += chunk.length;
          if (written > entry.size) {
            break;
          }
          yield chunk;
        }
      } finally {
        await file.close();
      }
    } else if (Buffer.isBuffer(entry.body)) {
      written = entry.body.length;
      yield entry.body;
    }
    if (written !== entry.size) {
      throw new InvalidArtifactError('A cache output changed size while the archive was being written.');
    }
    yield* padding(entry.size);
  }
  yield END_MARKERS;
}

const entryHeaders = function* (entry: TarWriteEntry): Generator<Buffer> {
  const records: Buffer[] = [];
  const textField = (key: string, value: string): string => {
    if (Buffer.byteLength(value) <= 100 && /^[\x20-\x7e]*$/u.test(value)) {
      return value;
    }
    records.push(paxRecord(key, value));

    return key === 'path' ? 'PaxEntry' : '';
  };
  const numericField = (key: string, value: number, width: number): number => {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new InvalidArtifactError('A cache output has metadata outside the supported numeric range.');
    }
    if (value.toString(8).length < width) {
      return value;
    }
    records.push(paxRecord(key, String(value)));

    return 0;
  };
  const header: Header = {
    ...entry,
    name: textField('path', entry.name),
    linkname: textField('linkpath', entry.linkname ?? ''),
    size: numericField('size', entry.size, 12),
    uid: numericField('uid', entry.uid ?? 0, 8),
    gid: numericField('gid', entry.gid ?? 0, 8),
    mtime: numericField('mtime', entry.mtime ?? 0, 12),
  };
  if (records.length > 0) {
    const body = Buffer.concat(records);
    yield encodeHeader({ name: 'PaxHeader', type: 'pax', mode: 0o600, size: body.length });
    yield body;
    yield* padding(body.length);
  }
  yield encodeHeader(header);
};

const paxRecord = (key: string, value: string): Buffer => {
  const field = Buffer.from(` ${key}=${value}\n`);
  let length = field.length + 1;
  while (length !== field.length + String(length).length) {
    length = field.length + String(length).length;
  }

  return Buffer.concat([Buffer.from(String(length)), field]);
};

const encodeHeader = (header: Header): Buffer => {
  const block = Buffer.alloc(BLOCK_SIZE);
  const octal = (offset: number, width: number, value: number): void => {
    block.write(value.toString(8).padStart(width - 1, '0'), offset, width - 1, 'ascii');
  };
  block.write(header.name, 0, 100, 'ascii');
  octal(100, 8, header.mode);
  octal(108, 8, header.uid ?? 0);
  octal(116, 8, header.gid ?? 0);
  octal(124, 12, header.size);
  octal(136, 12, header.mtime ?? 0);
  block.fill(0x20, 148, 156);
  block.write(TYPE_FLAGS[header.type], 156, 1, 'ascii');
  block.write(header.linkname ?? '', 157, 100, 'ascii');
  block.write('ustar\0', 257, 6, 'ascii');
  block.write('00', 263, 2, 'ascii');
  octal(
    148,
    7,
    block.reduce((sum, byte) => sum + byte, 0),
  );
  block[154] = 0;

  return block;
};

const padding = function* (size: number): Generator<Buffer> {
  const remainder = size % BLOCK_SIZE;
  if (remainder > 0) {
    yield END_MARKERS.subarray(0, BLOCK_SIZE - remainder);
  }
};
