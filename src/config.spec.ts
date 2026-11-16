import { describe, expect, it } from 'vitest';
import { remoteCacheIsSkipped, resolveConfig } from './config';
import { ConfigurationError } from './errors';

describe('resolveConfig', () => {
  it('uses the native Nx environment variable names', () => {
    const config = resolveConfig(
      {},
      {
        NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN: 'secret',
        NX_SELF_HOSTED_REMOTE_CACHE_SERVER: 'https://cache.example.test/base',
      },
    );

    expect(config.server.href).toBe('https://cache.example.test/base/');
    expect(config.accessToken).toBe('secret');
    expect(config.timeoutMs).toBe(10_000);
    expect(config.retries).toBe(2);
  });

  it('allows a non-secret runner URL override', () => {
    const config = resolveConfig(
      { server: 'http://localhost:9000', timeoutMs: 500, retries: 0 },
      { NX_SELF_HOSTED_REMOTE_CACHE_SERVER: 'https://ignored.example.test' },
    );

    expect(config.server.href).toBe('http://localhost:9000/');
    expect(config.timeoutMs).toBe(500);
    expect(config.retries).toBe(0);
  });

  it.each([
    ['', 'missing'],
    ['file:///tmp/cache', 'protocol'],
    ['https://user:password@example.test', 'credentials'],
    ['https://example.test/?token=secret', 'query'],
  ])('rejects unsafe server value %j (%s)', (server) => {
    expect(() => resolveConfig({}, { NX_SELF_HOSTED_REMOTE_CACHE_SERVER: server })).toThrow(ConfigurationError);
  });

  it('rejects header injection in the access token', () => {
    expect(() =>
      resolveConfig(
        {},
        {
          NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN: 'token\r\ninjected: true',
          NX_SELF_HOSTED_REMOTE_CACHE_SERVER: 'https://example.test',
        },
      ),
    ).toThrow(ConfigurationError);
  });
});

describe('remoteCacheIsSkipped', () => {
  it.each([
    [{ skipNxCache: true }, {}],
    [{ skipRemoteCache: true }, {}],
    [{}, { NX_SKIP_REMOTE_CACHE: 'true' }],
    [{}, { NX_DISABLE_REMOTE_CACHE: 'true' }],
    [{}, { NX_SKIP_NX_CACHE: 'true' }],
  ])('honors standard Nx skip input', (options, environment) => {
    expect(remoteCacheIsSkipped(options, environment)).toBe(true);
  });

  it('does not treat unrelated values as true', () => {
    expect(remoteCacheIsSkipped({}, { NX_SKIP_REMOTE_CACHE: 'false' })).toBe(false);
  });
});
