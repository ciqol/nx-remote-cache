# Nx Remote Cache

HTTP remote caching for Nx 15–20 using the [Nx self-hosted cache API](https://nx.dev/docs/kb/self-hosted-caching). Nx keeps control of task hashing, execution and local caching.

Requires Node.js 18+ and a Node version supported by your installed Nx. The runner supports Nx 15–20; on newer Nx, the configure generator removes the adapter so you can use native caching.

## Quick start

```sh
pnpm add -D nx-remote-cache
pnpm exec nx generate nx-remote-cache:configure
```

Set your server and token in the environment Nx runs in:

```sh
export NX_SELF_HOSTED_REMOTE_CACHE_SERVER="https://cache.example.com"
export NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN="your-token"
```

Keep tokens in your local environment or CI secrets. Never commit them or put them in `nx.json`. The token is optional only when your server deliberately permits unauthenticated access.

The generator configures `nx.json` and adds `useLegacyCache: true` on Nx 20. It creates a blank `.env.example` if one does not exist; that example file is not loaded by Nx. Do not add this package to `nx.json.plugins`.

## Configure or remove

Run the same generator when setting up the adapter or upgrading Nx:

| Installed Nx | Configure behavior                                                 |
| ------------ | ------------------------------------------------------------------ |
| 15–20.7      | Sets up the adapter.                                               |
| 20.8–20.x    | Asks whether to keep the adapter or switch to native HTTP caching. |
| 21+          | Removes the adapter and its configuration.                         |

On Nx 20.8–20.x, choose explicitly in CI or other non-interactive environments:

```sh
# Keep the adapter while upgrading Nx separately.
pnpm exec nx generate nx-remote-cache:configure --action=configure

# Switch to native HTTP caching and uninstall the adapter.
pnpm exec nx generate nx-remote-cache:configure --action=remove
```

Prefer removal on Nx 20.8 before migrating to Nx 21, while the old configuration is still available. Keep the server/token environment variables; native Nx uses them too. Configure does not run automatically during `nx migrate`.

Preview changes with `--dry-run`. See [configuration and troubleshooting](docs/troubleshooting.md) for manual setup, runner options, existing cache providers and cleanup details.

## Verify a remote hit

Run a cacheable target, clear Nx's local cache with `pnpm exec nx reset`, remove that target's generated outputs, and rerun with unchanged inputs. A remote hit should restore its outputs without executing the target.

For optional diagnostics:

```sh
NODE_DEBUG=nx-remote-cache pnpm exec nx run app:build
```

Replace `app:build` with your target. Diagnostics omit credentials and artifact contents. See [troubleshooting](docs/troubleshooting.md#optional-cache-trace) for failure handling and tracing guidance.

## Streaming

Downloads stream through decompression and validation into a staging directory. Uploads stream through compression into one private temporary archive, then stream that file to HTTP. The file supplies the API's required `Content-Length` and lets retries reuse the same bytes. The full archive is never buffered in memory, and temporary data is cleaned up after success or failure.

See the [design guide](https://github.com/ciqol/nx-remote-cache/blob/HEAD/docs/design.md#streaming-boundary) for the Nx integration and archive format.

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
