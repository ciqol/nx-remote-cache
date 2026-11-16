import { createReadStream } from 'node:fs';
import { access, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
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

  it('rejects reserved metadata collisions', async () => {
    await expectRejected([{ name: 'terminalOutput/nested' }]);
  });

  it('rejects duplicate archive entries', async () => {
    await expectRejected([{ name: 'dist/file' }, { name: 'dist/file' }]);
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

  it('requires both tar end markers', async () => {
    const root = await temporaryDirectory();
    const archive = await maliciousArchive(root, [{ name: 'terminalOutput' }, { name: 'code' }]);
    const tar = gunzipSync(await readFile(archive));
    await writeFile(archive, gzipSync(tar.subarray(0, -512)));

    await expect(
      extractNativeArchive(createReadStream(archive), join(root, 'cache'), { maxExtractedSizeBytes: 1024 * 1024, hash: '123' }),
    ).rejects.toBeInstanceOf(InvalidArtifactError);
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
