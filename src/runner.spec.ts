import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RemoteCacheClient } from './cache-client';
import { ConfigurationError } from './errors';
import { runner } from './runner';

const requireFromWorkspace = vi.hoisted(() => vi.fn());
vi.mock('node:module', () => ({ createRequire: () => requireFromWorkspace }));

const tasks = [{ id: 'app:build' }];
const context = { nxJson: { useLegacyCache: true } };

beforeEach(() => {
  vi.stubEnv('CI', 'true');
  for (const key of [
    'NX_SELF_HOSTED_REMOTE_CACHE_SERVER',
    'NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN',
    'NX_DB_CACHE',
    'NX_SKIP_NX_CACHE',
    'NX_DISABLE_NX_CACHE',
    'NX_SKIP_REMOTE_CACHE',
    'NX_DISABLE_REMOTE_CACHE',
  ]) {
    vi.stubEnv(key, undefined);
  }
});

afterEach(() => {
  requireFromWorkspace.mockReset();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('workspace runner', () => {
  it('passes through the task context, options and result while supplying the cache client', () => {
    const result = { task: 'success' };
    const defaultRunner = vi.fn().mockReturnValue(result);
    requireFromWorkspace.mockReturnValueOnce({ version: '20.8.4' }).mockReturnValueOnce({ default: defaultRunner });
    const options = { server: 'https://cache.example.test', parallel: 2 };

    expect(runner(tasks, options, context)).toBe(result);
    expect(requireFromWorkspace.mock.calls).toEqual([['nx/package.json'], ['nx/tasks-runners/default']]);
    expect(defaultRunner).toHaveBeenCalledWith(tasks, { ...options, remoteCache: expect.any(RemoteCacheClient) }, context);
    expect(options).not.toHaveProperty('remoteCache');
  });

  it('delegates to a CommonJS runner without reading server configuration when skipping remote cache', () => {
    const defaultRunner = vi.fn();
    requireFromWorkspace.mockReturnValueOnce({ version: '18.3.5' }).mockReturnValueOnce(defaultRunner);
    runner(tasks, { skipRemoteCache: true });
    expect(defaultRunner).toHaveBeenCalledWith(tasks, { skipRemoteCache: true, remoteCache: undefined }, undefined);
  });

  it('warns and falls back to the local cache outside CI when the server is blank', () => {
    vi.stubEnv('CI', 'false');
    vi.stubEnv('NX_SELF_HOSTED_REMOTE_CACHE_SERVER', '   ');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const defaultRunner = vi.fn();
    requireFromWorkspace.mockReturnValueOnce({ version: '20.8.4' }).mockReturnValueOnce(defaultRunner);
    runner(tasks, {}, context);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Continuing with the local cache'));
    expect(defaultRunner).toHaveBeenCalledWith(tasks, { remoteCache: undefined }, context);
  });

  it('rejects a missing server in CI before starting tasks', () => {
    const defaultRunner = vi.fn();
    requireFromWorkspace.mockReturnValueOnce({ version: '20.8.4' }).mockReturnValueOnce(defaultRunner);
    expect(() => runner(tasks, {}, context)).toThrow(/Set NX_SELF_HOSTED_REMOTE_CACHE_SERVER/u);
    expect(defaultRunner).not.toHaveBeenCalled();
  });

  it('preserves the cause when the workspace has no Nx installation', () => {
    const cause = new Error('missing module');
    requireFromWorkspace.mockImplementationOnce(() => {
      throw cause;
    });
    expect(() => runner(tasks, {})).toThrow(expect.objectContaining({ cause, name: ConfigurationError.name }));
  });

  it.each([
    [{}, vi.fn(), /determine the workspace Nx version/u],
    [{ version: 'invalid' }, vi.fn(), /determine the workspace Nx version/u],
    [{ version: '20.8.4' }, {}, /did not expose its default tasks runner/u],
  ] as const)('rejects an invalid workspace installation (%j)', (manifest, module, message) => {
    requireFromWorkspace.mockReturnValueOnce(manifest).mockReturnValueOnce(module);
    expect(() => runner(tasks, {}, context)).toThrow(message);
  });
});
