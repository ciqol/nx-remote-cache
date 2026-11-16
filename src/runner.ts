import { debuglog } from 'node:util';
import { RemoteCacheClient } from './cache-client';
import { remoteCacheIsSkipped, resolveConfig } from './config';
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
  const remoteCache = new RemoteCacheClient(resolveConfig(options));

  return defaultRunner(tasks, { ...options, remoteCache }, context);
}
