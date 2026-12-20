# Nx Remote Cache

Share cached task outputs across developers and CI using the [Nx HTTP cache API](https://nx.dev/docs/kb/self-hosted-caching). Use this adapter on Nx 15–20.7 with Node.js 18+ and a Node version supported by your Nx release. Nx 20.8 and newer have native HTTP caching.

## Quick start

On Nx 18–20, run this in your workspace:

```sh
npx nx add nx-remote-cache
```

On Nx 15–17, run `npm install -D nx-remote-cache` followed by `npx nx g nx-remote-cache:configure`.

Set the server and token in your shell or CI secrets. Keep credentials out of version control.

```sh
export NX_SELF_HOSTED_REMOTE_CACHE_SERVER="https://cache.example.com"
export NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN="your-token"
```

Run your usual Nx commands. By default the adapter caches `build`, `test` and `lint`. The generator preserves existing target lists and creates a blank `.env.example` if needed. Without a server, local builds warn and continue using Nx’s local cache. CI requires a server unless remote caching is explicitly skipped.

## Upgrading Nx

On Nx 20.8–20.x, choose native caching when prompted, or keep the adapter with `useLegacyCache: true`. In CI and other non-interactive runs, `configure` keeps the adapter until Nx 21.

To preserve your cache settings during an upgrade to Nx 21, run the following **after installing Nx 21 and before running `nx migrate --run-migrations`**:

```sh
npx nx g nx-remote-cache:configure
```

The generator transfers supported settings and removes the adapter. Keep your existing server and token. See [upgrade steps and recovery](docs/troubleshooting.md#upgrading-to-nx-21) for details.

## Verify a remote hit

Run a cacheable target, run `npx nx reset`, delete the target’s generated outputs, then rerun the same target with unchanged inputs. A remote hit restores the outputs without executing the task. See [optional tracing](docs/troubleshooting.md#optional-cache-trace) and [how streaming works](https://github.com/ciqol/nx-remote-cache/blob/HEAD/docs/design.md#streaming-boundary).

## Cache servers

Use a server implementing the Nx HTTP cache API with immutable writes. See [Cache server options](https://github.com/ciqol/nx-remote-cache/discussions/1) for managed and open-source implementations.

Give write credentials only to trusted builds. The server must reject attempts to overwrite an existing cache entry with `409 Conflict`.

## Compatibility and documentation

The package is CommonJS because Nx 15–20 loads runners and generators with `require()`. Linux is covered by CI and macOS is validated locally; Windows is not yet verified. Older Nx releases can have [upstream security advisories](https://github.com/nrwl/nx/security/advisories), which this adapter does not fix.

- [Configuration and troubleshooting](docs/troubleshooting.md)
- [Security design](docs/security.md) and [vulnerability reporting](SECURITY.md)
- [Tested Nx/Node combinations](https://github.com/ciqol/nx-remote-cache/blob/HEAD/docs/compatibility.md)
- [Automation guidance](llms.txt)
- [Contributing and releases](https://github.com/ciqol/nx-remote-cache/blob/HEAD/CONTRIBUTING.md)

This adapter receives compatibility and security fixes; no new feature development is planned.

Created and maintained by [titan-ron](https://github.com/titan-ron), hosted under [ciqol](https://github.com/ciqol). Community-maintained and not affiliated with or endorsed by Nx. [MIT License](LICENSE).
