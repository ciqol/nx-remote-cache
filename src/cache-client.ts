import { createReadStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { debuglog } from 'node:util';
import { createNativeArchive, extractNativeArchive } from './archive';
import { AuthenticationError, ConfigurationError, InvalidArtifactError, ProtocolError } from './errors';
import type { RemoteCache, ResolvedConfig, WarningHandler } from './types';

const USER_AGENT = 'nx-remote-cache';
const MAX_ERROR_BODY_BYTES = 8 * 1024;
const debug = debuglog('nx-remote-cache');

type CacheRequestOptions = {
  readonly method: 'GET' | 'PUT';
  readonly bodyPath?: string;
  readonly contentLength?: number;
};

export class RemoteCacheClient implements RemoteCache {
  private authenticationFailure?: AuthenticationError;
  private readonly warned = new Set<string>();

  constructor(
    private readonly config: ResolvedConfig,
    private readonly warn: WarningHandler = (message) => console.warn(`[Nx Remote Cache] ${message}`),
  ) {}

  async retrieve(hash: string, cacheDirectory: string): Promise<boolean> {
    this.throwRememberedAuthenticationFailure();
    try {
      const restored = await this.withRetries(() => this.download(hash, cacheDirectory));
      debug('cache restore completed hit=%s', restored);

      return restored;
    } catch (cause) {
      if (cause instanceof CacheMiss) {
        debug('cache miss');
        return false;
      }
      if (cause instanceof InvalidArtifactError) {
        debug('cache restore rejected an invalid artifact');
        this.warnOnce('invalid-artifact', `${cause.message}; running the task locally.`);

        return false;
      }

      return this.handleRemoteFailure(cause, 'read');
    }
  }

  async store(hash: string, cacheDirectory: string): Promise<boolean> {
    this.throwRememberedAuthenticationFailure();
    const temporaryDirectory = await mkdtemp(join(tmpdir(), 'nx-remote-cache-'));
    const archivePath = join(temporaryDirectory, 'artifact.tar.gz');

    try {
      try {
        await createNativeArchive(cacheDirectory, hash, { maxArtifactSizeBytes: this.config.maxArtifactSizeBytes, archivePath });
        const archiveStats = await stat(archivePath);
        await this.withRetries(() => this.upload(hash, archivePath, archiveStats.size));
        debug('cache upload completed bytes=%d', archiveStats.size);

        return true;
      } catch (cause) {
        if (cause instanceof InvalidArtifactError) {
          debug('cache upload skipped an invalid local artifact');
          this.warnOnce('invalid-local-artifact', `${cause.message}; upload skipped.`);

          return false;
        }
        return this.handleRemoteFailure(cause, 'write');
      }
    } finally {
      await rm(temporaryDirectory, { force: true, recursive: true });
    }
  }

  private endpoint(hash: string): URL {
    if (!/^[a-zA-Z0-9_-]+$/u.test(hash)) {
      throw new ConfigurationError('Nx supplied an unsafe task hash.');
    }
    return new URL(`v1/cache/${encodeURIComponent(hash)}`, this.config.server);
  }

  private headers(contentLength?: number): Record<string, string | number> {
    return {
      Accept: '*/*',
      ...(this.config.accessToken ? { Authorization: `Bearer ${this.config.accessToken}` } : {}),
      ...(contentLength === undefined
        ? {}
        : {
            'Content-Length': contentLength,
            'Content-Type': 'application/octet-stream',
          }),
      'User-Agent': USER_AGENT,
    };
  }

  private async download(hash: string, cacheDirectory: string): Promise<boolean> {
    const endpoint = this.endpoint(hash);
    const response = await this.request(endpoint, { method: 'GET' });
    const status = response.statusCode ?? 0;
    if (status === 404) {
      response.resume();
      throw new CacheMiss();
    }
    if (status === 401 || status === 403) {
      throw this.authenticationError(response);
    }
    if (status !== 200) {
      throw new HttpStatusError(status, await responseText(response), retryAfter(response));
    }

    const declaredLength = Number(response.headers['content-length']);
    if (Number.isFinite(declaredLength) && declaredLength > this.config.maxArtifactSizeBytes) {
      response.destroy();
      throw new InvalidArtifactError('The remote artifact exceeds maxArtifactSizeBytes.');
    }

    return extractNativeArchive(response, cacheDirectory, {
      hash,
      maxArtifactSizeBytes: this.config.maxArtifactSizeBytes,
      maxExtractedSizeBytes: this.config.maxExtractedSizeBytes,
    });
  }

  private async upload(hash: string, archivePath: string, size: number): Promise<void> {
    const endpoint = this.endpoint(hash);
    const response = await this.request(endpoint, { method: 'PUT', bodyPath: archivePath, contentLength: size });
    const status = response.statusCode ?? 0;
    if (status === 409 || (status >= 200 && status < 300)) {
      if (status === 409) {
        debug('cache upload retained an existing immutable record');
      }
      response.resume();

      return;
    }
    if (status === 401 || status === 403) {
      throw this.authenticationError(response);
    }
    throw new HttpStatusError(status, await responseText(response), retryAfter(response));
  }

  private request(endpoint: URL, options: CacheRequestOptions): Promise<IncomingMessage> {
    const { method, bodyPath, contentLength } = options;
    return new Promise((resolveResponse, rejectRequest) => {
      const transport = endpoint.protocol === 'https:' ? httpsRequest : httpRequest;
      const started = debug.enabled ? Date.now() : 0;
      const request = transport(
        endpoint,
        {
          headers: this.headers(contentLength),
          method,
        },
        (response) => {
          if (debug.enabled) {
            debug('HTTP %s status=%d headersAfterMs=%d', method, response.statusCode || 0, Date.now() - started);
          }
          resolveResponse(response);
        },
      );
      const timeout = setTimeout(() => {
        const error = new Error(`Remote cache request timed out after ${this.config.timeoutMs}ms.`) as NodeJS.ErrnoException;
        error.code = 'ETIMEDOUT';
        request.destroy(error);
      }, this.config.timeoutMs);
      request.once('close', () => clearTimeout(timeout));
      request.once('error', rejectRequest);

      if (bodyPath) {
        const input = createReadStream(bodyPath);
        input.once('error', (cause) => request.destroy(cause));
        request.once('close', () => input.destroy());
        input.pipe(request);
      } else {
        request.end();
      }
    });
  }

  private authenticationError(response: IncomingMessage): AuthenticationError {
    // A proxy or server may echo the bearer token in an error response.
    response.resume();
    debug('authentication rejected status=%d; no retry', response.statusCode || 0);
    const error = new AuthenticationError(
      `Remote cache authentication failed (${response.statusCode}). Check NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN and the token's read/write permissions.`,
    );
    this.authenticationFailure = error;

    return error;
  }

  private throwRememberedAuthenticationFailure(): void {
    if (this.authenticationFailure) {
      throw this.authenticationFailure;
    }
  }

  private async withRetries<T>(operation: () => Promise<T>): Promise<T> {
    for (let attempt = 0; attempt <= this.config.retries; attempt += 1) {
      try {
        return await operation();
      } catch (cause) {
        if (!isRetryable(cause) || attempt >= this.config.retries) {
          throw cause;
        }
        const retryDelay = cause instanceof HttpStatusError && cause.retryAfterMs !== undefined ? cause.retryAfterMs : 100 * 2 ** attempt;
        debug('retry attempt=%d limit=%d delayMs=%d', attempt + 1, this.config.retries, retryDelay);
        await delay(retryDelay);
      }
    }

    throw new Error('unreachable retry state');
  }

  private handleRemoteFailure(cause: unknown, operation: 'read' | 'write'): false {
    if (cause instanceof AuthenticationError || cause instanceof ConfigurationError) {
      throw cause;
    }

    const detail =
      cause instanceof HttpStatusError
        ? `HTTP ${cause.status}`
        : cause instanceof ProtocolError
          ? cause.message
          : (cause as NodeJS.ErrnoException).code || String(cause);
    debug('cache %s unavailable; using the local task cache', operation);
    this.warnOnce(`remote-${operation}`, `Remote cache ${operation} failed (${detail}); continuing with the local task cache.`);

    return false;
  }

  private warnOnce(key: string, message: string): void {
    if (!this.warned.has(key)) {
      this.warned.add(key);
      this.warn(message);
    }
  }
}

class HttpStatusError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
    readonly retryAfterMs?: number,
  ) {
    super(`HTTP ${status}${body ? `: ${body}` : ''}`);
  }
}

class CacheMiss extends Error {}

const delay = (milliseconds: number): Promise<void> => {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));
};

const retryAfter = (response: IncomingMessage): number | undefined => {
  const value = response.headers['retry-after'];
  if (!value || Array.isArray(value)) {
    return undefined;
  }
  const seconds = Number(value);
  if (Number.isFinite(seconds)) {
    return Math.min(Math.max(seconds * 1_000, 0), 5_000);
  }
  const date = Date.parse(value);

  return Number.isNaN(date) ? undefined : Math.min(Math.max(date - Date.now(), 0), 5_000);
};

const responseText = async (response: IncomingMessage): Promise<string> => {
  const chunks: Buffer[] = [];
  let size = 0;
  // IncomingMessage yields Buffers because this client never calls setEncoding.
  for await (const buffer of response as AsyncIterable<Buffer>) {
    if (size >= MAX_ERROR_BODY_BYTES) {
      continue;
    }
    const remaining = MAX_ERROR_BODY_BYTES - size;
    chunks.push(buffer.subarray(0, remaining));
    size += Math.min(buffer.length, remaining);
  }

  return Buffer.concat(chunks).toString('utf8').trim();
};

const isRetryableNetworkError = (cause: unknown): boolean => {
  const code = (cause as NodeJS.ErrnoException).code;
  return (
    code === 'ECONNREFUSED' ||
    code === 'ECONNRESET' ||
    code === 'EPIPE' ||
    code === 'ETIMEDOUT' ||
    code === 'EAI_AGAIN' ||
    code === 'ENETUNREACH' ||
    code === 'EHOSTUNREACH'
  );
};

const isRetryable = (cause: unknown): boolean => {
  return isRetryableNetworkError(cause) || (cause instanceof HttpStatusError && (cause.status === 429 || cause.status >= 500));
};
