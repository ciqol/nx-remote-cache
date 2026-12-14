import { env } from 'node:process';
import { debuglog } from 'node:util';
import { RemoteCacheClient } from './cache-client';
import { isCI, remoteCacheIsSkipped, resolveConfig } from './config';
import { assertSupportedNx, loadNx } from './nx-compat';
import type { RunnerOptions, TasksRunnerContext } from './types';

const debug = debuglog('nx-remote-cache');

export function runner(tasks: readonly unknown[], options: RunnerOptions, context?: TasksRunnerContext): unknown {
  const { defaultRunner, version } = loadNx();
  assertSupportedNx(version, context?.nxJson);
  debug('runner Nx=%s tasks=%d', version, tasks.length);
  if (remoteCacheIsSkipped(options)) {
    debug('remote cache disabled by the caller');
    return defaultRunner(tasks, { ...options, remoteCache: undefined }, context);
  }
  if (!isCI() && options.server === undefined && !env.NX_SELF_HOSTED_REMOTE_CACHE_SERVER?.trim()) {
    console.warn('[Nx Remote Cache] Set NX_SELF_HOSTED_REMOTE_CACHE_SERVER to enable remote caching. Continuing with the local cache.');

    return defaultRunner(tasks, { ...options, remoteCache: undefined }, context);
  }
  const remoteCache = new RemoteCacheClient(resolveConfig(options));

  return defaultRunner(tasks, { ...options, remoteCache }, context);
}
