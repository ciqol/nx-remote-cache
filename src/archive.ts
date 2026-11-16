import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { access, link, lstat, mkdir, mkdtemp, open, readdir, readFile, readlink, rename, rm, symlink, writeFile, type FileHandle } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { finished, pipeline } from 'node:stream/promises';
import { debuglog } from 'node:util';
import { createGunzip, createGzip } from 'node:zlib';
import { Header, Pack, Parser, ReadEntry } from 'tar';
import { InvalidArtifactError } from './errors';

const TERMINAL_OUTPUT = 'terminalOutput';
const CODE = 'code';
const MAX_EXTENDED_HEADER_BYTES = 1024 * 1024;
const MAX_TERMINAL_OUTPUT_BYTES = 16 * 1024 * 1024;
const WINDOWS_DRIVE = /^[a-zA-Z]:/u;
const debug = debuglog('nx-remote-cache');

type ExtractNativeArchiveOptions = {
  readonly hash: string;
  readonly maxArtifactSizeBytes?: number;
  readonly maxExtractedSizeBytes: number;
};

type CreateNativeArchiveOptions = {
  readonly archivePath: string;
  readonly maxArtifactSizeBytes?: number;
};

type DeferredHardLink = {
  readonly destination: string;
  readonly source: string;
};

type ExtractState = {
  readonly hardLinks: DeferredHardLink[];
  readonly names: Set<string>;
  readonly outputRoot: string;
  readonly signal: AbortSignal;
  readonly stagedEntry: string;
  readonly symlinks: Map<string, string>;
};

type WriteOutputOptions = {
  readonly name: string;
  readonly outputRoot: string;
  readonly signal: AbortSignal;
};

type WriteTarEntryOptions = {
  readonly body?: string | Buffer;
  readonly signal: AbortSignal;
};

type SizeLimiterOptions = {
  readonly message: string;
  readonly onComplete?: (size: number) => void;
};

export function validateArchivePath(name: string): string {
  if (!name || name.includes('\0')) {
    throw invalid('an entry has an empty or NUL-containing path');
  }
  if (name.startsWith('/') || name.startsWith('\\') || name.includes('\\') || WINDOWS_DRIVE.test(name)) {
    throw invalid(`entry path "${name}" is absolute or platform-ambiguous`);
  }

  const segments = name.split('/');
  if (segments.some((segment) => segment === '..')) {
    throw invalid(`entry path "${name}" contains parent traversal`);
  }

  const normalized = segments.filter((segment) => segment !== '' && segment !== '.').join('/');
  if (!normalized) {
    throw invalid(`entry path "${name}" does not identify a file or directory`);
  }

  return normalized;
}

export async function createNativeArchive(cacheDirectory: string, hash: string, options: CreateNativeArchiveOptions): Promise<void> {
  const { archivePath, maxArtifactSizeBytes } = options;
  assertHash(hash);
  const legacyEntry = join(cacheDirectory, hash);
  const outputRoot = join(legacyEntry, 'outputs');
  const terminalOutputPath = join(legacyEntry, TERMINAL_OUTPUT);
  const [terminalStats, rawCode, outputStats] = await Promise.all([lstat(terminalOutputPath), readFile(join(legacyEntry, CODE), 'utf8'), lstat(outputRoot)]);
  if (!outputStats.isDirectory() || !terminalStats.isFile()) {
    throw invalid('the legacy cache metadata or outputs have an invalid type');
  }
  if (terminalStats.size > MAX_TERMINAL_OUTPUT_BYTES) {
    throw invalid('the legacy terminal output exceeds 16 MiB');
  }
  const code = Number(rawCode);
  if (!Number.isInteger(code) || code < 0 || code > 0xffff_ffff) {
    throw invalid('the legacy exit code is not an unsigned 32-bit integer');
  }

  await mkdir(dirname(archivePath), { recursive: true });
  const controller = new AbortController();
  const { signal } = controller;
  const pack = new Pack({ strict: true });
  const abort = (cause: unknown): never => {
    controller.abort(cause);
    throw cause;
  };
  const output = pipeline(
    pack,
    createGzip({ level: 6 }),
    sizeLimiter(maxArtifactSizeBytes, { message: 'The generated cache artifact exceeds maxArtifactSizeBytes.' }),
    createWriteStream(archivePath, { flags: 'wx', mode: 0o600 }),
    { signal },
  ).catch(abort);
  const entries = (async () => {
    const names = (await readdir(outputRoot)).sort((a, b) => a.localeCompare(b));
    for (const name of names) {
      await writeOutput(pack, { name, outputRoot, signal });
    }
    await writeTarEntry(pack, new Header({ path: TERMINAL_OUTPUT, type: 'File', size: terminalStats.size, mode: 0o600 }), {
      body: terminalOutputPath,
      signal,
    });
    const codeBytes = Buffer.alloc(4);
    codeBytes.writeUInt32BE(code);
    await writeTarEntry(pack, new Header({ path: CODE, type: 'File', size: 4, mode: 0o600 }), { body: codeBytes, signal });
    pack.end();
  })().catch(abort);
  const results = await Promise.allSettled([output, entries]);
  if (results.some((result) => result.status === 'rejected')) {
    await rm(archivePath, { force: true });
    const cause: unknown = signal.reason;
    if (cause instanceof InvalidArtifactError) {
      throw cause;
    }
    throw invalid(`the legacy cache entry could not be archived (${String(cause)})`);
  }
}

export async function extractNativeArchive(input: Readable, cacheDirectory: string, options: ExtractNativeArchiveOptions): Promise<boolean> {
  const { hash, maxArtifactSizeBytes, maxExtractedSizeBytes } = options;
  const controller = new AbortController();
  const sourceCompletion = finished(input, { cleanup: true }).catch((cause: unknown) => {
    controller.abort(cause);
  });
  let temporaryRoot: string | undefined;
  let pending = Promise.resolve();
  let parsing = true;
  let completeTar = false;
  let entryFailure: unknown;

  try {
    assertHash(hash);
    await mkdir(cacheDirectory, { recursive: true });
    temporaryRoot = await mkdtemp(join(cacheDirectory, '.nx-remote-'));
    const stagedEntry = join(temporaryRoot, 'entry');
    const outputRoot = join(stagedEntry, 'outputs');
    await mkdir(outputRoot, { recursive: true });
    const state: ExtractState = { hardLinks: [], names: new Set(), outputRoot, signal: controller.signal, stagedEntry, symlinks: new Map() };
    const parser = new Parser({
      strict: true,
      maxMetaEntrySize: MAX_EXTENDED_HEADER_BYTES,
      onReadEntry: (entry) => {
        // Delay consumption until the previous file is closed, keeping filesystem work bounded.
        pending = pending.then(() => extractEntry(entry, state));
        pending.catch((cause: unknown) => {
          if (!controller.signal.aborted) {
            entryFailure = cause;
            controller.abort(cause);
            if (parsing) {
              parser.abort(cause instanceof Error ? cause : invalid(String(cause)));
            }
          }
        });
      },
    });
    parser.on('eof', () => {
      completeTar = true;
    });
    parser.on('ignoredEntry', () => parser.abort(invalid('an unsupported or oversized tar entry was ignored')));
    await pipeline(
      input,
      sizeLimiter(maxArtifactSizeBytes, {
        message: 'The remote artifact exceeds maxArtifactSizeBytes.',
        onComplete: (size) => debug('cache download completed bytes=%d', size),
      }),
      createGunzip(),
      sizeLimiter(maxExtractedSizeBytes, { message: 'Invalid remote cache artifact: the expanded artifact exceeds maxExtractedSizeBytes' }),
      parser,
      { signal: controller.signal },
    );
    parsing = false;
    await pending;
    if (!completeTar) {
      throw invalid('the tar stream is missing its end markers');
    }
    if (!state.names.has(TERMINAL_OUTPUT) || !state.names.has(CODE)) {
      throw invalid('terminalOutput and code metadata entries are required');
    }
    const codeBytes = await readFile(join(stagedEntry, CODE));
    await writeFile(join(stagedEntry, CODE), String(codeBytes.readUInt32BE(0)), { mode: 0o600 });
    await installLinks(state);
    const restored = await installLegacyEntry(cacheDirectory, hash, stagedEntry);
    debug('cache archive validated and installed hit=%s', restored);

    return restored;
  } catch (cause) {
    parsing = false;
    controller.abort(cause);
    await Promise.allSettled([pending]);
    const failure: unknown = entryFailure || controller.signal.reason || cause;
    if (failure instanceof InvalidArtifactError) {
      throw failure;
    }
    // Keep interrupted transport errors visible to the HTTP client's retry policy.
    if (failure instanceof Error && 'code' in failure && ['ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'ERR_STREAM_PREMATURE_CLOSE'].includes(String(failure.code))) {
      throw failure;
    }
    throw invalid(`the gzip/tar stream is corrupt or truncated (${String(failure)})`);
  } finally {
    input.destroy();
    await sourceCompletion;
    if (temporaryRoot) {
      await rm(temporaryRoot, { force: true, recursive: true });
    }
  }
}

const invalid = (message: string): InvalidArtifactError => {
  return new InvalidArtifactError(`Invalid remote cache artifact: ${message}`);
};

const assertHash = (hash: string): void => {
  if (!/^[a-zA-Z0-9_-]+$/u.test(hash)) {
    throw invalid('the task hash contains unsafe path characters');
  }
};

const isWithin = (root: string, candidate: string): boolean => {
  const pathFromRoot = relative(root, candidate);
  return pathFromRoot === '' || (!pathFromRoot.startsWith(`..${sep}`) && pathFromRoot !== '..' && !isAbsolute(pathFromRoot));
};

const outputPathFor = (root: string, archiveName: string): string => {
  const normalized = validateArchivePath(archiveName);
  if (normalized === TERMINAL_OUTPUT || normalized.startsWith(`${TERMINAL_OUTPUT}/`) || normalized === CODE || normalized.startsWith(`${CODE}/`)) {
    throw invalid(`output path "${normalized}" conflicts with native cache metadata`);
  }

  const destination = resolve(root, ...normalized.split('/'));
  if (!isWithin(root, destination)) {
    throw invalid(`entry path "${archiveName}" resolves outside the output directory`);
  }

  return destination;
};

const linkDestination = (root: string, entryPath: string, linkName: string): string => {
  if (
    !linkName ||
    linkName.includes('\0') ||
    linkName.startsWith('/') ||
    linkName.startsWith('\\') ||
    linkName.includes('\\') ||
    WINDOWS_DRIVE.test(linkName)
  ) {
    throw invalid(`link target "${linkName}" is absolute or platform-ambiguous`);
  }

  const destination = resolve(dirname(entryPath), ...linkName.split('/'));
  if (!isWithin(root, destination)) {
    throw invalid(`link target "${linkName}" escapes the output directory`);
  }

  return destination;
};

const assertNoSymlinkParents = (name: string, symlinks: ReadonlyMap<string, string>): void => {
  const segments = name.split('/');
  for (let i = 1; i < segments.length; i += 1) {
    if (symlinks.has(segments.slice(0, i).join('/'))) {
      throw invalid(`entry path "${name}" traverses an archive symlink`);
    }
  }
};

const validateSymlinkTargets = (symlinks: ReadonlyMap<string, string>): void => {
  for (const [name, target] of symlinks) {
    const pending = [...name.split('/').slice(0, -1), ...target.split('/')].reverse();
    const resolved: string[] = [];
    let followed = 0;
    while (pending.length > 0) {
      const segment = pending.pop();
      if (!segment || segment === '.') {
        continue;
      }
      if (segment === '..') {
        if (resolved.length < 1) {
          throw invalid(`symlink "${name}" resolves outside staged outputs`);
        }
        resolved.pop();
        continue;
      }
      resolved.push(segment);
      const nextTarget = symlinks.get(resolved.join('/'));
      if (nextTarget !== undefined) {
        followed += 1;
        // Bound resolution even when the archive contains cyclic links.
        if (followed > 40) {
          throw invalid(`symlink "${name}" has a cyclic or excessive link chain`);
        }
        resolved.pop();
        for (const part of nextTarget.split('/').reverse()) {
          pending.push(part);
        }
      }
    }
  }
};

const pathExists = async (path: string): Promise<boolean> => {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
};

const sizeLimiter = (maximum: number | undefined, options: SizeLimiterOptions): Transform => {
  const { message, onComplete } = options;
  let received = 0;

  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      received += chunk.length;
      callback(maximum !== undefined && received > maximum ? new InvalidArtifactError(message) : null, chunk);
    },
    flush(callback) {
      onComplete?.(received);
      callback();
    },
  });
};

const writeTarEntry = async (pack: Pack, header: Header, options: WriteTarEntryOptions): Promise<void> => {
  const { body, signal } = options;
  const entry = new ReadEntry(header);
  pack.add(entry);
  const input =
    typeof body === 'string' && (header.size || 0) > 0
      ? createReadStream(body, { end: (header.size || 0) - 1 })
      : Readable.from(body instanceof Buffer ? [body] : []);
  // tar narrows write() to Buffer; both of these input streams only emit Buffers.
  await pipeline(input, entry as unknown as NodeJS.WritableStream, { signal });
  if (entry.remain > 0) {
    throw invalid('a local cache file changed or was truncated while archiving');
  }
};

const writeOutput = async (pack: Pack, options: WriteOutputOptions): Promise<void> => {
  const { name, outputRoot, signal } = options;
  const source = outputPathFor(outputRoot, name);
  const stats = await lstat(source);
  const header = new Header({
    path: name,
    mode: stats.mode & 0o777,
    uid: stats.uid,
    gid: stats.gid,
    mtime: new Date(Math.max(0, Math.floor(stats.mtimeMs / 1000)) * 1000),
  });
  if (stats.isDirectory()) {
    header.type = 'Directory';
    header.size = 0;
    await writeTarEntry(pack, header, { signal });
    const children = (await readdir(source)).sort((a, b) => a.localeCompare(b));
    for (const child of children) {
      await writeOutput(pack, { name: `${name}/${child}`, outputRoot, signal });
    }

    return;
  }
  if (stats.isSymbolicLink()) {
    const target = await readlink(source);
    linkDestination(outputRoot, source, target);
    header.type = 'SymbolicLink';
    header.size = 0;
    header.linkpath = target;
    await writeTarEntry(pack, header, { signal });

    return;
  }
  if (!stats.isFile()) {
    throw invalid(`legacy output "${name}" is not a regular file, directory, or safe symlink`);
  }
  header.type = 'File';
  header.size = stats.size;
  await writeTarEntry(pack, header, { body: source, signal });
};

const extractEntry = async (entry: ReadEntry, state: ExtractState): Promise<void> => {
  const { names, outputRoot, signal, stagedEntry, symlinks, hardLinks } = state;
  const name = validateArchivePath(entry.path);
  if (names.has(name)) {
    throw invalid(`entry "${name}" appears more than once`);
  }
  names.add(name);
  if (!Number.isSafeInteger(entry.size) || entry.size < 0) {
    throw invalid('an entry has an invalid size');
  }
  const file = entry.type === 'File' || entry.type === 'OldFile';
  const metadata = name === TERMINAL_OUTPUT || name === CODE;
  if (metadata && (!file || (name === CODE && entry.size !== 4) || (name === TERMINAL_OUTPUT && entry.size > MAX_TERMINAL_OUTPUT_BYTES))) {
    throw invalid('terminalOutput and a four-byte code must be regular metadata files within their limits');
  }
  const destination = metadata ? join(stagedEntry, name) : outputPathFor(outputRoot, name);
  if (file) {
    await mkdir(dirname(destination), { recursive: true });
    await pipeline(entry, createWriteStream(destination, { flags: 'wx', mode: metadata ? 0o600 : (entry.mode ?? 0o600) & 0o777 }), { signal });

    return;
  }
  if (entry.size > 0) {
    throw invalid(`non-file entry "${name}" contains data`);
  }
  if (entry.type === 'Directory') {
    // A remote directory mode must not prevent staged writes or failure cleanup.
    await mkdir(destination, { recursive: true, mode: ((entry.mode ?? 0o700) & 0o777) | 0o700 });
  } else if (entry.type === 'SymbolicLink') {
    const target = entry.linkpath || '';
    linkDestination(outputRoot, destination, target);
    symlinks.set(name, target);
  } else if (entry.type === 'Link') {
    const source = outputPathFor(outputRoot, validateArchivePath(entry.linkpath || ''));
    hardLinks.push({ destination, source });
  } else {
    throw invalid(`entry "${name}" has unsupported type "${entry.type}"`);
  }
  entry.resume();
};

const installLinks = async (state: ExtractState): Promise<void> => {
  const { hardLinks, names, outputRoot, symlinks } = state;
  validateSymlinkTargets(symlinks);
  for (const name of names) {
    assertNoSymlinkParents(name, symlinks);
  }
  for (const { destination, source } of hardLinks) {
    assertNoSymlinkParents(relative(outputRoot, source).split(sep).join('/'), symlinks);
    const sourceStats = await lstat(source).catch(() => undefined);
    if (!sourceStats?.isFile()) {
      throw invalid('a hard link does not target an extracted regular file');
    }
    await mkdir(dirname(destination), { recursive: true });
    await link(source, destination);
  }
  for (const [name, target] of symlinks) {
    const destination = outputPathFor(outputRoot, name);
    await mkdir(dirname(destination), { recursive: true });
    await symlink(target, destination);
  }
};

const installLegacyEntry = async (cacheDirectory: string, hash: string, stagedEntry: string): Promise<boolean> => {
  const finalEntry = join(cacheDirectory, hash);
  const finalCommit = join(cacheDirectory, `${hash}.commit`);
  const lockPath = join(cacheDirectory, `${hash}.remote-lock`);
  let lockFile: FileHandle | undefined;

  try {
    lockFile = await open(lockPath, 'wx', 0o600);
  } catch (cause) {
    const code = (cause as NodeJS.ErrnoException).code;
    if (code === 'EEXIST') {
      return false;
    }
    throw cause;
  }

  try {
    if (await pathExists(finalCommit)) {
      return true;
    }
    if (await pathExists(finalEntry)) {
      return false;
    }

    await rename(stagedEntry, finalEntry);
    const temporaryCommit = join(cacheDirectory, `${hash}.commit.${randomUUID()}`);
    try {
      await writeFile(temporaryCommit, 'true', { flag: 'wx', mode: 0o600 });
      await rename(temporaryCommit, finalCommit);
    } finally {
      await rm(temporaryCommit, { force: true });
    }

    return true;
  } finally {
    await lockFile.close();
    await rm(lockPath, { force: true });
  }
};
