import { TextDecoder } from 'node:util';
import { InvalidArtifactError } from './errors';

const BLOCK_BYTES = 512;
const MAX_EXTENSION_BYTES = 1024 * 1024;
const ZERO_BLOCK = Buffer.alloc(BLOCK_BYTES);
const EMPTY = ZERO_BLOCK.subarray(0, 0);
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const EXTENSION_TYPES = new Set(['x', 'g', 'L', 'K']);
const PAX_METADATA = new Set(['uid', 'gid', 'uname', 'gname', 'atime', 'ctime', 'mtime', 'comment', 'charset']);

type EntryType = 'file' | 'directory' | 'link' | 'symlink';

export type TarReadHeader = {
  readonly name: string;
  readonly size: number;
  readonly type: EntryType;
  readonly mode?: number;
  readonly linkname: string;
};

type ReadEntry = (header: TarReadHeader, body: AsyncIterable<Buffer>) => Promise<void>;

export async function readTarEntries(source: AsyncIterable<Buffer>, consumeEntry: ReadEntry): Promise<void> {
  const cursor = createCursor(source);
  let extensionBytes = 0;
  let pax: Map<string, string> | undefined;
  let longName: string | undefined;
  let longLink: string | undefined;

  for (;;) {
    const block = await cursor.read(BLOCK_BYTES, 'the tar stream is missing its end markers');
    if (block.equals(ZERO_BLOCK)) {
      if (extensionBytes > 0) {
        throw invalid('the tar stream ends with an unterminated extension record');
      }
      await cursor.finish();

      return;
    }

    const kind = readKind(block);
    const headerSize = tarNumber(block.subarray(124, 136));
    if (EXTENSION_TYPES.has(kind)) {
      extensionBytes += BLOCK_BYTES + paddedSize(headerSize);
      if (extensionBytes > MAX_EXTENSION_BYTES) {
        throw invalid('extended tar headers exceed their size limit');
      }
      const body = await cursor.read(headerSize);
      await cursor.skip(padding(headerSize));
      if (kind === 'x' && !pax) {
        pax = parsePax(body);
      } else if (kind === 'g') {
        if (parsePax(body).size > 0) {
          throw invalid('a global PAX header changes entry framing or paths');
        }
      } else if (kind === 'L' && longName === undefined) {
        longName = readLongField(body);
      } else if (kind === 'K' && longLink === undefined) {
        longLink = readLongField(body);
      } else {
        throw invalid('an entry has repeated extension records');
      }
      continue;
    }

    const name = pax?.get('path') ?? longName ?? headerName(block);
    const linkname = pax?.get('linkpath') ?? longLink ?? decodeField(block.subarray(157, 257));
    const size = pax?.has('size') ? decimal(pax.get('size') ?? '') : headerSize;
    const type = entryType(kind, name);
    const modeField = block.subarray(100, 108);
    // Nx's V7 terminalOutput and code entries omit mode altogether.
    const mode = modeField.every((byte) => byte === 0 || byte === 0x20) ? undefined : tarNumber(modeField);

    pax = undefined;
    longName = undefined;
    longLink = undefined;
    extensionBytes = 0;

    if (type !== 'file' && size > 0) {
      throw invalid('a non-file entry contains data');
    }
    let remaining = size;
    const body = async function* () {
      for await (const chunk of cursor.take(size)) {
        remaining -= chunk.length;
        yield chunk;
      }
    };
    await consumeEntry({ name, linkname, size, type, mode }, body());
    if (remaining > 0) {
      throw invalid('an entry body was not consumed');
    }
    await cursor.skip(padding(size));
  }
}

const createCursor = (source: AsyncIterable<Buffer>) => {
  const input = source[Symbol.asyncIterator]();
  let buffered: Buffer = EMPTY;

  const take = async function* (length: number, error = 'the tar stream ends partway through an entry'): AsyncGenerator<Buffer> {
    let remaining = length;
    while (remaining > 0) {
      if (buffered.length < 1) {
        const next = await input.next();
        if (next.done) {
          throw invalid(error);
        }
        buffered = next.value;
        continue;
      }
      const count = Math.min(buffered.length, remaining);
      const chunk = buffered.subarray(0, count);
      buffered = buffered.subarray(count);
      remaining -= count;
      yield chunk;
    }
  };

  const read = async (length: number, error?: string): Promise<Buffer> => {
    const result = Buffer.allocUnsafe(length);
    let offset = 0;
    for await (const chunk of take(length, error)) {
      offset += chunk.copy(result, offset);
    }

    return result;
  };

  const skip = async (length: number): Promise<void> => {
    if (length > 0) {
      // Advance over padding without allocating a buffer for it.
      for await (const chunk of take(length)) {
        if (chunk.some((byte) => byte !== 0)) {
          throw invalid('a tar entry contains nonzero padding');
        }
      }
    }
  };

  const finish = async (): Promise<void> => {
    const marker = await read(BLOCK_BYTES, 'the tar stream is missing its end markers');
    if (!marker.equals(ZERO_BLOCK)) {
      throw invalid('the tar stream contains data after an end marker');
    }
    let remainder = 0;
    for (;;) {
      if (buffered.some((byte) => byte !== 0)) {
        throw invalid('the tar stream contains data after an end marker');
      }
      remainder = (remainder + buffered.length) % BLOCK_BYTES;
      const next = await input.next();
      if (next.done) {
        break;
      }
      buffered = next.value;
    }
    if (remainder > 0) {
      throw invalid('the tar stream contains incomplete trailing padding');
    }
  };

  return { take, read, skip, finish };
};

const padding = (size: number): number => (BLOCK_BYTES - (size % BLOCK_BYTES)) % BLOCK_BYTES;

const paddedSize = (size: number): number => size + padding(size);

const readKind = (block: Buffer): string => {
  let sum = 0;
  for (let i = 0; i < BLOCK_BYTES; i++) {
    sum += i >= 148 && i < 156 ? 0x20 : block[i];
  }
  if (tarNumber(block.subarray(148, 156)) !== sum) {
    throw invalid('a tar header has a bad checksum');
  }
  const magic = block.toString('latin1', 257, 263);
  if (magic !== '\0\0\0\0\0\0' && magic !== 'ustar\0' && magic !== 'ustar ') {
    throw invalid('a tar header uses an unsupported format');
  }

  return String.fromCharCode(block[156] || 0x30);
};

const headerName = (block: Buffer): string => {
  const name = decodeField(block.subarray(0, 100));
  const prefix = block.toString('latin1', 257, 263) === 'ustar\0' ? decodeField(block.subarray(345, 500)) : '';

  return prefix ? `${prefix}/${name}` : name;
};

const decodeField = (bytes: Buffer): string => {
  const end = bytes.indexOf(0);

  return UTF8.decode(end < 0 ? bytes : bytes.subarray(0, end));
};

const readLongField = (bytes: Buffer): string => {
  const end = bytes.indexOf(0);
  if (end <= 0 || bytes.subarray(end + 1).some((byte) => byte !== 0)) {
    throw invalid('a GNU long name has invalid termination');
  }

  return UTF8.decode(bytes.subarray(0, end));
};

const entryType = (kind: string, name: string): EntryType => {
  switch (kind) {
    case '0':
      return name.endsWith('/') ? 'directory' : 'file';
    case '5':
      return 'directory';
    case '1':
      return 'link';
    case '2':
      return 'symlink';
    default:
      throw invalid('a tar header has an unsupported entry type');
  }
};

const tarNumber = (field: Buffer): number => {
  if (field[0] === 0x80) {
    let number = 0;
    for (const byte of field.subarray(1)) {
      number = number * 256 + byte;
    }
    if (Number.isSafeInteger(number)) {
      return number;
    }
  } else {
    const digits = /^ *([0-7]+)[ \0]*$/u.exec(field.toString('latin1'))?.[1];
    if (digits !== undefined) {
      return Number.parseInt(digits, 8);
    }
  }
  throw invalid('a tar header has an invalid numeric field');
};

const decimal = (text: string): number => {
  if (!/^\d+$/u.test(text) || !Number.isSafeInteger(Number(text))) {
    throw invalid('a PAX record has an invalid decimal number');
  }

  return Number(text);
};

const parsePax = (bytes: Buffer): Map<string, string> => {
  const fields = new Map<string, string>();
  let offset = 0;
  while (offset < bytes.length) {
    const space = bytes.indexOf(0x20, offset);
    if (space < 0 || space - offset > String(MAX_EXTENSION_BYTES).length) {
      throw invalid('a PAX record has an invalid length');
    }
    const length = decimal(bytes.toString('latin1', offset, space));
    const end = offset + length;
    if (end <= space + 2 || end > bytes.length || bytes[end - 1] !== 0x0a) {
      throw invalid('a PAX record does not match its declared length');
    }

    const record = UTF8.decode(bytes.subarray(space + 1, end - 1));
    const separator = record.indexOf('=');
    if (separator < 1 || record.includes('\0')) {
      throw invalid('a PAX record has invalid fields');
    }
    const key = record.slice(0, separator);
    if (key === 'path' || key === 'linkpath' || key === 'size') {
      if (fields.has(key) || separator === record.length - 1) {
        throw invalid('an entry has repeated or empty PAX fields');
      }
      fields.set(key, record.slice(separator + 1));
    } else if (!PAX_METADATA.has(key)) {
      throw invalid('a PAX record has an unsupported keyword');
    }
    offset = end;
  }

  return fields;
};

const invalid = (message: string): InvalidArtifactError => new InvalidArtifactError(`Invalid remote cache artifact: ${message}`);
