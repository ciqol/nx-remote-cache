import { createReadStream } from 'node:fs';
import { access, mkdtemp, readdir, readFile, readlink, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { extractNativeArchive } from '../../src/archive';
import { InvalidArtifactError } from '../../src/errors';
import { writeTestTarGzip, type TestTarEntry } from '../tar-fixtures';

const temporaryDirectories: string[] = [];

const temporaryDirectory = async (): Promise<string> => {
  const directory = await mkdtemp(join(tmpdir(), 'ciqol-security-test-'));
  temporaryDirectories.push(directory);

  return directory;
};

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { force: true, recursive: true })));
});

const maliciousArchive = async (root: string, headers: readonly TestTarEntry[]): Promise<string> => {
  const archive = join(root, `artifact-${Math.random()}.tar.gz`);
  await writeTestTarGzip(
    archive,
    headers.map((header) => ({
      ...header,
      body: header.type && header.type !== 'file' ? Buffer.alloc(0) : header.name === 'code' ? Buffer.alloc(4) : Buffer.from('x'),
    })),
  );

  return archive;
};

const expectRejected = async (headers: readonly TestTarEntry[]): Promise<void> => {
  const root = await temporaryDirectory();
  const archive = await maliciousArchive(root, headers);
  await expect(
    extractNativeArchive(createReadStream(archive), join(root, 'cache'), { maxExtractedSizeBytes: 1024 * 1024, hash: '123' }),
  ).rejects.toBeInstanceOf(InvalidArtifactError);
};

describe('archive extraction security', () => {
  it.each(['/absolute.txt', '../escape.txt', 'nested/../../escape.txt', 'C:/windows/escape.txt', '\\\\server\\share\\escape.txt', 'nested\\..\\escape.txt'])(
    'rejects unsafe entry path %j',
    async (name) => {
      await expectRejected([{ name }]);
    },
  );

  it('does not write a traversal entry outside the cache', async () => {
    const root = await temporaryDirectory();
    const archive = await maliciousArchive(root, [{ name: '../escaped.txt' }]);
    await expect(extractNativeArchive(createReadStream(archive), join(root, 'cache'), { maxExtractedSizeBytes: 1024, hash: '123' })).rejects.toBeInstanceOf(
      InvalidArtifactError,
    );
    await expect(access(join(root, 'escaped.txt'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('rejects an escaping symlink', async () => {
    await expectRejected([
      {
        linkName: '../../outside',
        name: 'dist/link',
        type: 'symlink',
      },
    ]);
  });

  it('rejects an escaping hard link', async () => {
    await expectRejected([{ linkName: '../../outside', name: 'dist/link', type: 'link' }]);
  });

  it.each(['file', 'directory', 'symlink', 'link'] as const)('rejects a %s entry whose parent is an archive symlink', async (type) => {
    await expectRejected([
      { name: 'alias', type: 'symlink', linkName: '.' },
      { name: 'alias/child', type, linkName: 'dist/file' },
      { name: 'dist/file' },
      { name: 'terminalOutput' },
      { name: 'code' },
    ]);
  });

  it('rejects chained symlinks before they can write outside staged outputs', async () => {
    const root = await temporaryDirectory();
    const archive = await maliciousArchive(root, [
      { name: 'a', type: 'symlink', linkName: '.' },
      { name: 'a/b', type: 'symlink', linkName: '..' },
      { name: 'a/b/c', type: 'symlink', linkName: '..' },
      { name: 'a/b/c/d', type: 'symlink', linkName: '..' },
      { name: 'a/b/c/d/e', type: 'symlink', linkName: '..' },
      { name: 'a/b/c/d/e/escaped.txt' },
      { name: 'terminalOutput' },
      { name: 'code' },
    ]);
    await expect(
      extractNativeArchive(createReadStream(archive), join(root, 'cache'), { maxExtractedSizeBytes: 1024 * 1024, hash: '123' }),
    ).rejects.toBeInstanceOf(InvalidArtifactError);
    await expect(access(join(root, 'escaped.txt'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('rejects hard-link sources reached through archive symlinks', async () => {
    await expectRejected([
      { name: 'dist/file' },
      { name: 'alias', type: 'symlink', linkName: 'dist' },
      { name: 'hard-link', type: 'link', linkName: 'alias/file' },
      { name: 'terminalOutput' },
      { name: 'code' },
    ]);
  });

  it.each([false, true])('rejects link-target traversal through another symlink (forward: %s)', async (forward) => {
    const links: TestTarEntry[] = [
      { name: 'alias', type: 'symlink', linkName: '.' },
      { name: 'escape', type: 'symlink', linkName: 'alias/..' },
    ];
    await expectRejected([...(forward ? links.reverse() : links), { name: 'terminalOutput' }, { name: 'code' }]);
  });

  it('rejects cyclic symlink targets', async () => {
    await expectRejected([
      { name: 'a', type: 'symlink', linkName: 'b' },
      { name: 'b', type: 'symlink', linkName: 'a' },
      { name: 'terminalOutput' },
      { name: 'code' },
    ]);
  });

  it.each([
    ['alias', 'ALIAS'],
    ['caf\u00e9', 'cafe\u0301'],
  ])('uses the staging filesystem to resolve symlink aliases (%s and %s)', async (name, alternateName) => {
    const root = await temporaryDirectory();
    const cache = join(root, 'cache');
    const probe = await mkdtemp(join(root, 'probe-'));
    await writeFile(join(probe, name), 'probe');
    const aliases = await access(join(probe, alternateName)).then(
      () => true,
      (cause: unknown) => {
        expect(cause).toMatchObject({ code: 'ENOENT' });

        return false;
      },
    );
    const archive = await maliciousArchive(root, [{ name, type: 'symlink', linkName: alternateName }, { name: 'terminalOutput' }, { name: 'code' }]);
    const extract = extractNativeArchive(createReadStream(archive), cache, { maxExtractedSizeBytes: 1024 * 1024, hash: '123' });
    if (aliases) {
      await expect(extract).rejects.toThrow(/cyclic or excessive link chain/u);
      expect(await readdir(cache)).toEqual([]);

      return;
    }
    await expect(extract).resolves.toBe(true);
    expect(await readlink(join(cache, '123', 'outputs', name))).toBe(alternateName);
  });

  it('rejects reserved metadata collisions', async () => {
    await expectRejected([{ name: 'terminalOutput/nested' }]);
  });

  it('rejects duplicate archive entries', async () => {
    await expectRejected([{ name: 'dist/file' }, { name: 'dist/file' }]);
  });

  it('applies GNU long paths and symlink targets only to the next entry', async () => {
    const root = await temporaryDirectory();
    const archive = join(root, 'gnu.tar.gz');
    const cache = join(root, 'cache');
    const target = 'a'.repeat(120);
    const alias = 'b'.repeat(120);
    await writeTestTarGzip(archive, [
      { name: '././@LongLink', type: 'longName', body: Buffer.from(`${target}\0`) },
      { name: 'truncated', body: Buffer.from('output') },
      { name: '././@LongLink', type: 'longName', body: Buffer.from(`${alias}\0`) },
      { name: '././@LongLink', type: 'longLink', body: Buffer.from(`${target}\0`) },
      { name: 'short-link', type: 'symlink', linkName: 'truncated' },
      { name: 'terminalOutput' },
      { name: 'code', body: Buffer.alloc(4) },
    ]);

    await expect(extractNativeArchive(createReadStream(archive), cache, { maxExtractedSizeBytes: 16_384, hash: '123' })).resolves.toBe(true);
    const link = join(cache, '123', 'outputs', alias);
    expect(await readlink(link)).toBe(target);
    expect(await readFile(link, 'utf8')).toBe('output');
  });

  it.each([
    ['longName', 'unterminated', /invalid termination/u],
    ['longLink', 'visible\0hidden', /invalid termination/u],
    ['pax', 'invalid', /invalid length/u],
    ['pax', 'x path=a\n', /invalid decimal/u],
    ['pax', '9 path=ab\n', /declared length/u],
    ['pax', '8 abcde\n', /invalid fields/u],
    ['pax', '9 path=a\n9 path=b\n', /repeated or empty/u],
    ['pax', '8 path=\n', /repeated or empty/u],
    ['pax', '11 other=a\n', /unsupported keyword/u],
  ] as const)('rejects malformed %s metadata %j before installing a cache entry', async (type, record, message) => {
    const root = await temporaryDirectory();
    const archive = join(root, 'invalid-extension.tar.gz');
    const cache = join(root, 'cache');
    await writeTestTarGzip(archive, [{ name: 'extension', type, body: Buffer.from(record) }, { name: 'result' }]);
    await expect(extractNativeArchive(createReadStream(archive), cache, { maxExtractedSizeBytes: 4096, hash: '123' })).rejects.toThrow(message);
    expect(await readdir(cache)).toEqual([]);
  });

  it('rejects traversal supplied through a PAX path record', async () => {
    const root = await temporaryDirectory();
    const archive = join(root, 'pax-traversal.tar.gz');
    const value = 'path=../escaped.txt\n';
    let length = Buffer.byteLength(value) + 2;
    while (length !== Buffer.byteLength(value) + String(length).length + 1) {
      length = Buffer.byteLength(value) + String(length).length + 1;
    }
    await writeTestTarGzip(archive, [
      {
        body: Buffer.from(`${length} ${value}`),
        name: 'PaxHeaders/entry',
        type: 'pax',
      },
      { body: Buffer.from('unsafe'), name: 'placeholder' },
      { body: Buffer.from('terminal'), name: 'terminalOutput' },
      { body: Buffer.alloc(4), name: 'code' },
    ]);

    await expect(
      extractNativeArchive(createReadStream(archive), join(root, 'cache'), { maxExtractedSizeBytes: 1024 * 1024, hash: '123' }),
    ).rejects.toBeInstanceOf(InvalidArtifactError);
    await expect(access(join(root, 'escaped.txt'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('rejects oversized PAX names before filesystem operations', async () => {
    const root = await temporaryDirectory();
    const archive = join(root, 'large-name.tgz');
    const name = 'a'.repeat(4097);
    const record = Buffer.from(`4108 path=${name}\n`);
    expect(record.length).toBe(4108);
    await writeTestTarGzip(archive, [{ type: 'pax', name: 'PaxHeader', body: record }, { name: 'result' }]);
    await expect(extractNativeArchive(createReadStream(archive), join(root, 'cache'), { maxExtractedSizeBytes: 16384, hash: '123' })).rejects.toThrow(
      /path size limit/u,
    );
  });

  it('rejects nonzero entry padding before installing a cache hit', async () => {
    const root = await temporaryDirectory();
    const archive = await maliciousArchive(root, [{ name: 'terminalOutput' }, { name: 'code' }]);
    const tar = gunzipSync(await readFile(archive));
    tar[1023] = 1;
    await writeFile(archive, gzipSync(tar));
    await expect(extractNativeArchive(createReadStream(archive), join(root, 'cache'), { maxExtractedSizeBytes: 4096, hash: '123' })).rejects.toThrow(
      /nonzero padding/u,
    );
  });

  it('rejects a tar header with a bad checksum', async () => {
    const root = await temporaryDirectory();
    const archive = await maliciousArchive(root, [{ name: 'terminalOutput' }, { name: 'code' }]);
    const tar = gunzipSync(await readFile(archive));
    tar[0] ^= 1;
    await writeFile(archive, gzipSync(tar));

    await expect(
      extractNativeArchive(createReadStream(archive), join(root, 'cache'), { maxExtractedSizeBytes: 1024 * 1024, hash: '123' }),
    ).rejects.toBeInstanceOf(InvalidArtifactError);
  });

  it.each([0, 1])('rejects an otherwise complete archive with %i tar end markers', async (markers) => {
    const root = await temporaryDirectory();
    const archive = await maliciousArchive(root, [
      { name: 'terminalOutput' },
      { body: Buffer.alloc(4), name: 'code' },
      { body: Buffer.alloc(1024), name: 'zero-filled-output' },
    ]);
    const tar = gunzipSync(await readFile(archive));
    const cache = join(root, 'cache');
    await writeFile(archive, gzipSync(tar.subarray(0, -(2 - markers) * 512)));

    await expect(extractNativeArchive(createReadStream(archive), cache, { maxExtractedSizeBytes: 1024 * 1024, hash: '123' })).rejects.toThrow(
      /missing its end markers/u,
    );
    await expect(access(join(cache, '123.commit'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.each([1, 2])('rejects another ordinary entry after %i tar end markers', async (markers) => {
    const root = await temporaryDirectory();
    const archive = await maliciousArchive(root, [{ name: 'terminalOutput' }, { name: 'code' }]);
    const extra = await maliciousArchive(root, [{ name: 'dist/extra.txt' }]);
    const firstTar = gunzipSync(await readFile(archive));
    const extraTar = gunzipSync(await readFile(extra));
    const cache = join(root, 'cache');
    await writeFile(archive, gzipSync(Buffer.concat([firstTar.subarray(0, firstTar.length - (2 - markers) * 512), extraTar])));

    await expect(extractNativeArchive(createReadStream(archive), cache, { maxExtractedSizeBytes: 1024 * 1024, hash: '123' })).rejects.toThrow(
      /data after an end marker/u,
    );
    expect(await readdir(cache)).toEqual([]);
  });

  it('rejects an extension record with no following entry', async () => {
    const root = await temporaryDirectory();
    const archive = join(root, 'unterminated-extension.tar.gz');
    const cache = join(root, 'cache');
    await writeTestTarGzip(archive, [
      { name: 'terminalOutput' },
      { name: 'code', body: Buffer.alloc(4) },
      { name: 'PaxHeaders/entry', type: 'pax', body: Buffer.from('9 size=1\n') },
    ]);

    await expect(extractNativeArchive(createReadStream(archive), cache, { maxExtractedSizeBytes: 1024 * 1024, hash: '123' })).rejects.toThrow(
      /unterminated extension record/u,
    );
    expect(await readdir(cache)).toEqual([]);
  });

  it('restores zero-filled data with a PAX size override and permits zero padding after the end markers', async () => {
    const root = await temporaryDirectory();
    const archive = join(root, 'padded-pax.tar.gz');
    const cache = join(root, 'cache');
    const body = Buffer.alloc(1025);
    await writeTestTarGzip(archive, [
      { name: 'PaxHeaders/entry', type: 'pax', body: Buffer.from('13 size=1025\n') },
      { name: 'dist/zero-filled', body, headerSize: 0 },
      { name: 'terminalOutput' },
      { name: 'code', body: Buffer.alloc(4) },
    ]);
    const tar = gunzipSync(await readFile(archive));
    await writeFile(archive, gzipSync(Buffer.concat([tar, Buffer.alloc(2048)])));

    await expect(extractNativeArchive(createReadStream(archive), cache, { maxExtractedSizeBytes: 1024 * 1024, hash: '123' })).resolves.toBe(true);
    expect(await readFile(join(cache, '123', 'outputs', 'dist', 'zero-filled'))).toEqual(body);
  });

  it('rejects missing native metadata', async () => {
    await expectRejected([{ name: 'dist/file' }]);
  });

  it('rejects oversized expanded content', async () => {
    const root = await temporaryDirectory();
    const archive = await maliciousArchive(root, [{ name: 'terminalOutput' }, { name: 'code' }, { name: 'dist/file' }]);
    await expect(extractNativeArchive(createReadStream(archive), join(root, 'cache'), { maxExtractedSizeBytes: 4, hash: '123' })).rejects.toBeInstanceOf(
      InvalidArtifactError,
    );
  });

  it('counts tar headers and padding toward the expanded-size limit', async () => {
    const root = await temporaryDirectory();
    const archive = await maliciousArchive(root, [
      { name: 'terminalOutput' },
      { name: 'code' },
      ...Array.from({ length: 10 }, (_, i) => ({
        name: `empty-${i}`,
        type: 'directory' as const,
      })),
    ]);
    await expect(extractNativeArchive(createReadStream(archive), join(root, 'cache'), { maxExtractedSizeBytes: 4096, hash: '123' })).rejects.toThrow(
      /expanded artifact exceeds/u,
    );
  });

  it('counts trailing zero padding toward the expanded-size limit', async () => {
    const root = await temporaryDirectory();
    const archive = await maliciousArchive(root, [{ name: 'terminalOutput' }, { name: 'code' }]);
    const tar = gunzipSync(await readFile(archive));
    await writeFile(archive, gzipSync(Buffer.concat([tar, Buffer.alloc(8192)])));
    await expect(extractNativeArchive(createReadStream(archive), join(root, 'cache'), { maxExtractedSizeBytes: 4096, hash: '123' })).rejects.toThrow(
      /expanded artifact exceeds/u,
    );
  });

  it('rejects truncated gzip/tar streams', async () => {
    const root = await temporaryDirectory();
    const archive = join(root, 'truncated.tar.gz');
    await import('node:fs/promises').then(({ writeFile }) => writeFile(archive, Buffer.from([0x1f, 0x8b, 0x08, 0x00])));
    await expect(extractNativeArchive(createReadStream(archive), join(root, 'cache'), { maxExtractedSizeBytes: 1024, hash: '123' })).rejects.toBeInstanceOf(
      InvalidArtifactError,
    );
  });

  it('cleans up corrupt artifacts even when their directory permissions remove owner access', async () => {
    const root = await temporaryDirectory();
    const archive = join(root, 'restrictive-directory.tar.gz');
    const cache = join(root, 'cache');
    await writeTestTarGzip(archive, [
      { name: 'locked', type: 'directory', mode: 0 },
      { name: 'locked/file', body: Buffer.from('staged output') },
      { name: 'terminalOutput', body: Buffer.from('terminal') },
      { name: 'code', body: Buffer.alloc(4) },
    ]);
    const bytes = await readFile(archive);
    bytes[bytes.length - 8] ^= 1;
    await writeFile(archive, bytes);

    await expect(extractNativeArchive(createReadStream(archive), cache, { maxExtractedSizeBytes: 1024 * 1024, hash: '123' })).rejects.toBeInstanceOf(
      InvalidArtifactError,
    );
    expect(await readdir(cache)).toEqual([]);
  });
});
