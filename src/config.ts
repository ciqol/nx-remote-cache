import { env } from 'node:process';
import { debuglog } from 'node:util';
import { ConfigurationError } from './errors';
import type { ResolvedConfig, RunnerOptions } from './types';

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_RETRIES = 2;
const DEFAULT_MAX_ARTIFACT_SIZE_BYTES = 10 * 1024 * 1024 * 1024;
const DEFAULT_MAX_EXTRACTED_SIZE_BYTES = 20 * 1024 * 1024 * 1024;

type ResolveIntegerOptions = {
  readonly name: string;
  readonly fallback: number;
  readonly minimum: number;
  readonly maximum: number;
};

export function isCI(): boolean {
  return Boolean(env.CI && !['0', 'false'].includes(env.CI));
}

export function resolveConfig(options: RunnerOptions, environment: NodeJS.ProcessEnv = env): ResolvedConfig {
  const rawServer = options.server ?? environment.NX_SELF_HOSTED_REMOTE_CACHE_SERVER;
  if (typeof rawServer !== 'string' || rawServer.trim() === '') {
    throw new ConfigurationError('Set NX_SELF_HOSTED_REMOTE_CACHE_SERVER to the base URL of an Nx HTTP remote-cache server.');
  }

  let server: URL;
  try {
    server = new URL(rawServer);
  } catch (cause) {
    throw new ConfigurationError('NX_SELF_HOSTED_REMOTE_CACHE_SERVER must be a valid absolute URL.', { cause });
  }

  if (server.protocol !== 'http:' && server.protocol !== 'https:') {
    throw new ConfigurationError('NX_SELF_HOSTED_REMOTE_CACHE_SERVER must use http: or https:.');
  }
  if (server.username || server.password) {
    throw new ConfigurationError('Do not put credentials in NX_SELF_HOSTED_REMOTE_CACHE_SERVER; use NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN.');
  }
  if (server.search || server.hash) {
    throw new ConfigurationError('NX_SELF_HOSTED_REMOTE_CACHE_SERVER must not contain a query string or fragment.');
  }
  server.pathname = `${server.pathname.replace(/\/+$/, '')}/`;

  const accessToken = environment.NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN;
  if (accessToken && ['http', 'https'].some((section) => debuglog(section).enabled)) {
    throw new ConfigurationError(
      'Disable http and https in NODE_DEBUG when using a cache token; Node transport diagnostics can expose Authorization headers. Use NODE_DEBUG=nx-remote-cache instead.',
    );
  }
  if (accessToken && /[\r\n]/u.test(accessToken)) {
    throw new ConfigurationError('NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN contains an invalid newline.');
  }

  return {
    accessToken: accessToken || undefined,
    maxArtifactSizeBytes: resolveIntegerOption(options.maxArtifactSizeBytes, {
      name: 'maxArtifactSizeBytes',
      fallback: DEFAULT_MAX_ARTIFACT_SIZE_BYTES,
      minimum: 1,
      maximum: Number.MAX_SAFE_INTEGER,
    }),
    maxExtractedSizeBytes: resolveIntegerOption(options.maxExtractedSizeBytes, {
      name: 'maxExtractedSizeBytes',
      fallback: DEFAULT_MAX_EXTRACTED_SIZE_BYTES,
      minimum: 1,
      maximum: Number.MAX_SAFE_INTEGER,
    }),
    retries: resolveIntegerOption(options.retries, { name: 'retries', fallback: DEFAULT_RETRIES, minimum: 0, maximum: 5 }),
    server,
    timeoutMs: resolveIntegerOption(options.timeoutMs, { name: 'timeoutMs', fallback: DEFAULT_TIMEOUT_MS, minimum: 100, maximum: 300_000 }),
  };
}

export function remoteCacheIsSkipped(options: RunnerOptions, environment: NodeJS.ProcessEnv = env): boolean {
  return Boolean(
    options.skipNxCache ||
    options.skipRemoteCache ||
    environment.NX_SKIP_NX_CACHE === 'true' ||
    environment.NX_DISABLE_NX_CACHE === 'true' ||
    environment.NX_SKIP_REMOTE_CACHE === 'true' ||
    environment.NX_DISABLE_REMOTE_CACHE === 'true',
  );
}

const resolveIntegerOption = (value: unknown, options: ResolveIntegerOptions): number => {
  const { name, fallback, minimum, maximum } = options;
  if (value === undefined) {
    return fallback;
  }

  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new ConfigurationError(`Runner option "${name}" must be an integer between ${minimum} and ${maximum}.`);
  }

  return value;
};
