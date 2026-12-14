import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createLegacyEntry } from '../test/helpers';
import { readTestTarGzip, writeTestTarGzip } from '../test/tar-fixtures';
import { createNativeArchive, extractNativeArchive } from './archive';
import { writeTarArchive } from './tar-writer';

const temporaryDirectories: string[] = [];

const temporaryDirectory = async (): Promise<string> => {
  const directory = await mkdtemp(join(tmpdir(), 'ciqol-archive-test-'));
  temporaryDirectories.push(directory);

  return directory;
};

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { force: true, recursive: true })));
});

describe('native archive translation', () => {
  it('stops oversized uploads during compression and removes the partial file', async () => {
    const root = await temporaryDirectory();
    const archive = join(root, 'oversized.tar.gz');
    await createLegacyEntry(join(root, 'cache'), 'limited');
    await expect(createNativeArchive(join(root, 'cache'), 'limited', { maxArtifactSizeBytes: 32, archivePath: archive })).rejects.toThrow(
      /exceeds maxArtifactSizeBytes/u,
    );
    await expect(readFile(archive)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects cyclic output links before upload and removes the temporary file', async () => {
    const root = await temporaryDirectory();
    const archivePath = join(root, 'cycle.tgz');
    await createLegacyEntry(root, 'cycle');
    const outputs = join(root, 'cycle', 'outputs');
    await symlink('second', join(outputs, 'first'));
    await symlink('first', join(outputs, 'second'));
    await expect(createNativeArchive(root, 'cycle', { archivePath })).rejects.toThrow(/cyclic or excessive/u);
    await expect(readFile(archivePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.each([0, 2, 5])('rejects a stale file size of %i bytes when streaming an output', async (size) => {
    const file = join(await temporaryDirectory(), 'result');
    await writeFile(file, 'abc');
    const entries = async function* () {
      yield { name: 'result', type: 'file' as const, body: file, size, mode: 0o600 };
    };
    const consume = async () => {
      for await (const chunk of writeTarArchive(entries())) {
        expect(chunk.length).toBeGreaterThan(0);
      }
    };
    await expect(consume()).rejects.toThrow(/changed size/u);
  });

  it('matches the captured root layout and binary exit code', async () => {
    const root = await temporaryDirectory();
    const cache = join(root, 'cache');
    const archive = join(root, 'artifact.tar.gz');
    await createLegacyEntry(cache, '123');
    await createNativeArchive(cache, '123', { archivePath: archive });

    const entries = await readTestTarGzip(archive);
    expect([...entries.keys()]).toEqual(['dist', 'dist/result.txt', 'terminalOutput', 'code']);
    expect(entries.get('terminalOutput')?.toString()).toBe('task terminal output\n');
    expect(entries.get('code')).toEqual(Buffer.from([0, 0, 0, 0]));
    expect([...entries.keys()]).not.toContain('source');
  });

  it.each([
    { code: 1, bytes: [0, 0, 0, 1] },
    { code: 255, bytes: [0, 0, 0, 255] },
    { code: 256, bytes: [0, 0, 1, 0] },
    { code: 0x0102_0304, bytes: [1, 2, 3, 4] },
    { code: 0xffff_ffff, bytes: [255, 255, 255, 255] },
  ])('writes the native unsigned big-endian exit code $code', async ({ code, bytes }) => {
    const root = await temporaryDirectory();
    const cache = join(root, 'cache');
    const archive = join(root, 'encoded.tar.gz');
    await createLegacyEntry(cache, 'encoding');
    await writeFile(join(cache, 'encoding', 'code'), String(code));
    await createNativeArchive(cache, 'encoding', { archivePath: archive });

    expect((await readTestTarGzip(archive)).get('code')).toEqual(Buffer.from(bytes));
  });

  it.each([
    { code: 1, bytes: [0, 0, 0, 1] },
    { code: 255, bytes: [0, 0, 0, 255] },
    { code: 256, bytes: [0, 0, 1, 0] },
    { code: 0x0102_0304, bytes: [1, 2, 3, 4] },
    { code: 0xffff_ffff, bytes: [255, 255, 255, 255] },
  ])('reads all four bytes of a native big-endian exit code $code', async ({ code, bytes }) => {
    const root = await temporaryDirectory();
    const archive = join(root, 'native-code.tar.gz');
    const cache = join(root, 'cache');
    await writeTestTarGzip(archive, [
      { body: Buffer.from('native\n'), format: 'v7', name: 'dist/result.txt' },
      { body: Buffer.from('terminal\n'), format: 'v7', name: 'terminalOutput' },
      { body: Buffer.from(bytes), format: 'v7', name: 'code' },
    ]);
    await extractNativeArchive(createReadStream(archive), cache, { hash: 'encoding', maxExtractedSizeBytes: 1024 * 1024 });

    expect(await readFile(join(cache, 'encoding', 'code'), 'utf8')).toBe(String(code));
  });

  it.each(['-1', '4294967296', 'NaN', '', '0x10', '1'.repeat(13)])('rejects an invalid native exit code %s', async (code) => {
    const root = await temporaryDirectory();
    const cache = join(root, 'cache');
    await createLegacyEntry(cache, 'invalid-code');
    await writeFile(join(cache, 'invalid-code', 'code'), code);

    await expect(createNativeArchive(cache, 'invalid-code', { archivePath: join(root, 'invalid.tar.gz') })).rejects.toThrow(/unsigned 32-bit/u);
  });

  it('restores the legacy layout and creates only a local commit marker', async () => {
    const root = await temporaryDirectory();
    const sourceCache = join(root, 'source');
    const targetCache = join(root, 'target');
    const archive = join(root, 'artifact.tar.gz');
    await createLegacyEntry(sourceCache, '456', 'restored\n');
    await createNativeArchive(sourceCache, '456', { archivePath: archive });

    await expect(extractNativeArchive(createReadStream(archive), targetCache, { maxExtractedSizeBytes: 1024 * 1024, hash: '456' })).resolves.toBe(true);
    await expect(readFile(join(targetCache, '456', 'outputs', 'dist', 'result.txt'), 'utf8')).resolves.toBe('restored\n');
    await expect(readFile(join(targetCache, '456', 'code'), 'utf8')).resolves.toBe('0');
    await expect(readFile(join(targetCache, '456.commit'), 'utf8')).resolves.toBe('true');
    await expect(readFile(join(targetCache, '456', 'source'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('round-trips output paths that require a PAX header', async () => {
    const root = await temporaryDirectory();
    const sourceCache = join(root, 'source');
    const targetCache = join(root, 'target');
    const archive = join(root, 'artifact.tar.gz');
    const longName = `${'segment'.repeat(16)}.txt`;
    await createLegacyEntry(sourceCache, '789');
    await mkdir(join(sourceCache, '789', 'outputs', 'long'), {
      recursive: true,
    });
    await writeFile(join(sourceCache, '789', 'outputs', 'long', longName), 'long path\n');

    await createNativeArchive(sourceCache, '789', { archivePath: archive });
    expect((await readTestTarGzip(archive)).has(`long/${longName}`)).toBe(true);
    await extractNativeArchive(createReadStream(archive), targetCache, { maxExtractedSizeBytes: 1024 * 1024, hash: '789' });
    await expect(readFile(join(targetCache, '789', 'outputs', 'long', longName), 'utf8')).resolves.toBe('long path\n');
  });

  it('preserves a long UTF-8 symlink target and a 100-byte header name', async () => {
    const root = await temporaryDirectory();
    const cache = join(root, 'cache');
    const archive = join(root, 'links.tar.gz');
    const target = 'é'.repeat(55);
    const name = 'a'.repeat(100);
    await createLegacyEntry(cache, 'links');
    const outputs = join(cache, 'links', 'outputs');
    await writeFile(join(outputs, target), 'linked bytes');
    await symlink(target, join(outputs, name));
    await createNativeArchive(cache, 'links', { archivePath: archive });
    const restored = join(root, 'restored');
    await extractNativeArchive(createReadStream(archive), restored, { hash: 'links', maxExtractedSizeBytes: 1024 * 1024 });
    const link = join(restored, 'links', 'outputs', name);
    expect(await readlink(link)).toBe(target);
    expect(await readFile(link, 'utf8')).toBe('linked bytes');
  });

  it('preserves an existing destination when exclusive archive creation fails', async () => {
    const root = await temporaryDirectory();
    const cache = join(root, 'cache');
    const archive = join(root, 'existing.tar.gz');
    await createLegacyEntry(cache, 'existing');
    await writeFile(archive, 'existing bytes');
    await expect(createNativeArchive(cache, 'existing', { archivePath: archive })).rejects.toMatchObject({ code: 'EEXIST' });
    expect(await readFile(archive, 'utf8')).toBe('existing bytes');
  });

  it('restores the V7 tar headers emitted by the native Nx writer', async () => {
    const root = await temporaryDirectory();
    const archive = join(root, 'native-v7.tar.gz');
    const cache = join(root, 'cache');
    await writeTestTarGzip(archive, [
      { body: Buffer.from('native\n'), format: 'v7', name: 'dist/result.txt' },
      { body: Buffer.from('terminal\n'), format: 'v7', name: 'terminalOutput', omitMode: true },
      { body: Buffer.alloc(4), format: 'v7', name: 'code', omitMode: true },
    ]);

    await expect(extractNativeArchive(createReadStream(archive), cache, { maxExtractedSizeBytes: 1024 * 1024, hash: 'v7' })).resolves.toBe(true);
    await expect(readFile(join(cache, 'v7', 'outputs', 'dist', 'result.txt'), 'utf8')).resolves.toBe('native\n');
  });

  it('restores safe symlinks and hard links without traversing symlink parents', async () => {
    const root = await temporaryDirectory();
    const archive = join(root, 'links.tar.gz');
    const cache = join(root, 'cache');
    await writeTestTarGzip(archive, [
      { body: Buffer.from('linked output\n'), name: 'dist/result.txt' },
      { name: 'dist/symlink', type: 'symlink', linkName: 'result.txt' },
      { name: 'dist/hard-link', type: 'link', linkName: 'dist/result.txt' },
      { body: Buffer.from('terminal\n'), name: 'terminalOutput' },
      { body: Buffer.alloc(4), name: 'code' },
    ]);
    await expect(extractNativeArchive(createReadStream(archive), cache, { maxExtractedSizeBytes: 1024 * 1024, hash: 'links' })).resolves.toBe(true);
    const output = join(cache, 'links', 'outputs', 'dist');
    await expect(readFile(join(output, 'symlink'), 'utf8')).resolves.toBe('linked output\n');
    await expect(readFile(join(output, 'hard-link'), 'utf8')).resolves.toBe('linked output\n');
    await expect(readlink(join(output, 'symlink'))).resolves.toBe('result.txt');
  });
});
