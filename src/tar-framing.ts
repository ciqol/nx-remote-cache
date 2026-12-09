import { InvalidArtifactError } from './errors';

const TAR_BLOCK_BYTES = 512;
const MAX_EXTENDED_HEADER_BYTES = 1024 * 1024;
const ZERO_BLOCK = Buffer.alloc(TAR_BLOCK_BYTES);
const EXTENDED_TYPES = new Set(['g', 'x', 'K', 'L', 'N']);

export async function* validateTarFraming(source: AsyncIterable<Buffer>, consumeEntrySize: () => number | undefined): AsyncGenerator<Buffer> {
  const header = Buffer.alloc(TAR_BLOCK_BYTES);
  let headerBytes = 0;
  let bodyBytes = 0;
  let extensionBytes = 0;
  let trailerBytes = 0;

  for await (const chunk of source) {
    let offset = 0;
    while (offset < chunk.length) {
      if (trailerBytes > 0) {
        const remainder = chunk.subarray(offset);
        if (remainder.some((byte) => byte !== 0)) {
          throw invalid('the tar stream contains data after an end marker');
        }
        trailerBytes += remainder.length;
        break;
      }
      if (bodyBytes > 0) {
        const count = Math.min(bodyBytes, chunk.length - offset);
        yield chunk.subarray(offset, offset + count);
        bodyBytes -= count;
        offset += count;
        continue;
      }
      const count = Math.min(TAR_BLOCK_BYTES - headerBytes, chunk.length - offset);
      chunk.copy(header, headerBytes, offset, offset + count);
      headerBytes += count;
      offset += count;
      if (headerBytes < TAR_BLOCK_BYTES) {
        continue;
      }
      if (header.equals(ZERO_BLOCK)) {
        if (extensionBytes > 0) {
          throw invalid('the tar stream ends with an unterminated extension record');
        }
        trailerBytes = TAR_BLOCK_BYTES;
        continue;
      }
      // The extractor drains each header before the next pull. It reports the effective size,
      // including PAX overrides, for entries and consumes extension records internally.
      yield header;
      const entrySize = consumeEntrySize();
      bodyBytes = Math.ceil((entrySize ?? readExtensionSize(header)) / TAR_BLOCK_BYTES) * TAR_BLOCK_BYTES;
      extensionBytes = entrySize === undefined ? extensionBytes + TAR_BLOCK_BYTES + bodyBytes : 0;
      if (extensionBytes > MAX_EXTENDED_HEADER_BYTES) {
        throw invalid('extended tar headers exceed their size limit');
      }
      headerBytes = 0;
    }
  }
  if (trailerBytes < 2 * TAR_BLOCK_BYTES) {
    throw invalid('the tar stream is missing its end markers');
  }
  if (trailerBytes % TAR_BLOCK_BYTES !== 0) {
    throw invalid('the tar stream contains incomplete trailing padding');
  }
}

const readExtensionSize = (header: Buffer): number => {
  if (!EXTENDED_TYPES.has(header.toString('latin1', 156, 157))) {
    throw invalid('the tar parser did not recognize an entry header');
  }
  const field = header.subarray(124, 136);
  if (field[0] === 0x80) {
    let size = 0;
    for (const byte of field.subarray(1)) {
      size = size * 256 + byte;
    }
    if (Number.isSafeInteger(size)) {
      return size;
    }
  } else {
    const octal = /^ *([0-7]+)[ \0]*$/u.exec(field.toString('latin1'))?.[1];
    if (octal !== undefined) {
      return Number.parseInt(octal, 8);
    }
  }
  throw invalid('a tar extension record has an invalid size');
};

const invalid = (message: string): InvalidArtifactError => new InvalidArtifactError(`Invalid remote cache artifact: ${message}`);
