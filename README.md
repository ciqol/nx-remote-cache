# Nx Remote Cache

Remote caching for Nx 15–20 using the HTTP cache protocol introduced in Nx 20.8.

> Run `nx generate nx-remote-cache:configure` for setup or cleanup. On Nx 20.8–20.x it asks whether to keep the adapter or use native HTTP caching. On Nx 21+ it removes the adapter, whose runner APIs are no longer available.

`nx-remote-cache` is a small compatibility bridge for teams using Nx 15–20, including those upgrading Nx before migrating their cache setup. It delegates task scheduling and local caching to Nx's standard task runner and only adapts legacy cache entries to the HTTP wire format used by Nx 20.8+.

## How it works

Nx computes each task's hash and checks its local cache. On a local miss, Nx calls the adapter's `retrieve` method, which downloads `GET /v1/cache/{hash}` and translates the archive into Nx's local cache layout. Nx then restores the outputs and terminal output. On a remote miss, Nx executes the task, writes its local cache entry, and calls `store` to upload it with `PUT /v1/cache/{hash}`.

```text
Nx default runner <--> nx-remote-cache <--> Your HTTP cache server
                              |
                         Archive codec
                  local cache entries <--> gzip/tar
```

The HTTP client follows the [official Nx self-hosted cache OpenAPI specification](https://nx.dev/docs/kb/self-hosted-caching), using the same server/token environment variables and bearer authentication. The archive codec translates task outputs, terminal output and the exit code between the old filesystem cache and the native Nx 20.8 archive convention. It validates paths, links and size limits before installing a downloaded entry.

Downloads stream through decompression into a private staging directory; no downloaded archive file is created. Uploads stream tar generation and compression into one private temporary file, then stream that file to the server. The file supplies the exact `Content-Length` required by the API and allows retries without buffering the full archive in memory. Temporary data is removed after success or failure.

The OpenAPI specification defines the HTTP contract and binary payload; the archive's internal layout comes from Nx's implementation and can change independently. Compatibility tests therefore exercise real Nx clients in both directions. Nx 20.8+ can use its own native HTTP client after the generator removes this adapter. See the [design](https://github.com/ciqol/nx-remote-cache/blob/HEAD/docs/design.md) for the module map and archive details.

## Install and configure

```sh
pnpm add -D nx-remote-cache
pnpm exec nx generate nx-remote-cache:configure
```

The standard `init` generator and its `configure` alias run the same code. On Nx 18 and newer, `pnpm exec nx add nx-remote-cache` installs the package and invokes `init`. Do not add this package to `nx.json.plugins`; it provides a task runner and a setup generator.

The same generator checks the installed Nx version each time:

| Installed Nx | `configure` behavior                                                                                                                     |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Below 15     | Rejects the unsupported version without edits.                                                                                           |
| 15–20.7      | Configures the adapter.                                                                                                                  |
| 20.8–20.x    | Asks whether to keep the adapter with the legacy cache or remove it for native HTTP caching.                                             |
| 21+          | Explains that the runner and legacy cache are unavailable, removes the adapter and its configuration, so Nx can use native HTTP caching. |

On Nx 20.8–20.x, choose explicitly in CI or when prompts are disabled (install with your package manager first):

```sh
# Keep the adapter while upgrading Nx separately.
pnpm exec nx generate nx-remote-cache:configure --action=configure

# Use native HTTP caching and remove the adapter.
pnpm exec nx generate nx-remote-cache:configure --action=remove
```

Without an explicit action, non-interactive Nx 20.8–20.x runs stop with guidance before changing files. Nx 21+ defaults to removal; `--action=configure` is rejected because that version cannot use the adapter. `--action=remove` requires Nx 20.8 or newer.

When configuring the adapter, the generator sets the default task runner in `nx.json`, preserves existing runner options and named runners, and enables `useLegacyCache` on Nx 20. It creates a blank `.env.example` only when one does not already exist. If it already exists, add the two cache settings yourself. It never copies credentials from your environment. Set the values in your shell, local environment, or CI secrets; `.env.example` itself is not loaded by Nx.

Setup defaults `cacheableOperations` to `build`, `test` and `lint` when no list already exists. Include any other targets you want cached, and check that their Nx output declarations cover the generated files. Nx controls which tasks are cacheable and which files are restored.

- Preview edits with `--dry-run`; running setup again is safe.
- Use `--envFile=false` to skip the environment template.
- A different cache provider or runner requires an explicit `--replaceRunner`. Review its options before switching.
- If `nx.json` extends another configuration, configure the shared settings manually instead.

For manual setup, configure the standard runner entry in `nx.json`:

```json
{
  "tasksRunnerOptions": {
    "default": {
      "runner": "nx-remote-cache",
      "options": {
        "cacheableOperations": ["build", "test", "lint"]
      }
    }
  }
}
```

Nx 20.x must also use the legacy filesystem cache:

```json
{
  "useLegacyCache": true
}
```

On Nx 19 and 20, disable database-cache opt-ins (`enableDbCache` or `NX_DB_CACHE=true`) before configuring the adapter. Its remote-cache interface requires the filesystem cache; the generator stops with guidance when those opt-ins are present.

## Set the server and token

The adapter uses the same environment variables as Nx's native self-hosted HTTP cache:

```sh
export NX_SELF_HOSTED_REMOTE_CACHE_SERVER="https://cache.example.com"
export NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN="your-token"
```

Never put an access token in `nx.json` or commit it to the repository. `NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN` is optional only when the server deliberately permits unauthenticated access.

The following non-secret runner options are available:

| Option                  |              Default | Purpose                                      |
| ----------------------- | -------------------: | -------------------------------------------- |
| `server`                | environment variable | Override the server base URL                 |
| `timeoutMs`             |              `10000` | Per-request timeout                          |
| `retries`               |                  `2` | Retries for network errors, `429`, and `5xx` |
| `maxArtifactSizeBytes`  |               10 GiB | Maximum compressed download/upload size      |
| `maxExtractedSizeBytes` |               20 GiB | Maximum expanded archive size                |

`--skip-nx-cache` disables local and remote caching. Where the installed Nx version exposes it, `--skip-remote-cache` disables only remote access. `NX_SKIP_REMOTE_CACHE=true` and `NX_DISABLE_REMOTE_CACHE=true` are also honored across the supported adapter range.

## Compatible servers

The client is vendor-neutral: it works with a server that implements Nx's HTTP remote-cache protocol at `GET` and `PUT /v1/cache/{hash}` with immutable writes. Providers configure their own authentication and storage; the adapter uses only the standard URL and token.

For managed and open-source implementations, see [Cache server options](https://github.com/ciqol/nx-remote-cache/discussions/1).

For native Nx interoperability, the server should return `200 OK` after a successful upload, as specified by the API. The adapter also tolerates other `2xx` upload responses, but inspected native Nx clients do not accept `202 Accepted` as an upload success.

A self-hosted implementation can follow the [Nx remote-cache OpenAPI specification](https://nx.dev/docs/kb/self-hosted-caching).

Use read-write cache credentials only in trusted workflows. The server must reject overwrites with `409 Conflict`; permitting an untrusted build to replace a shared key creates a cache-poisoning risk.

## Diagnostics

Use Node's opt-in diagnostics when investigating cache behavior:

```sh
NODE_DEBUG=nx-remote-cache pnpm exec nx run app:build
```

Normal runs are quiet. Diagnostics show the Nx version, cache hits/misses, HTTP status, retry delays, transfer sizes and header timing. They omit URLs, tokens, headers, output contents and server response bodies. With a token configured, the adapter rejects Node's `http`/`https` debug namespaces, including `NODE_DEBUG=*`, because those transport logs can expose credentials.

To verify setup, run a cacheable target with diagnostics enabled and confirm an upload. Run `nx reset` to clear Nx's local cache, remove only that target's generated outputs, then run the unchanged target again. A remote hit should restore its outputs and replay its terminal output. An immediate second run without clearing the local cache verifies only the local cache. Keep inputs unchanged while checking remote hits.

For coding agents and unattended setup, see [automation guidance](llms.txt). Use the same generator with an explicit action and `--dry-run` before applying changes; no separate automation API is needed.

## Failure behavior

- `404` is a normal miss.
- `409` on upload is success because cache records are immutable.
- Exhausted network, `429`, or `5xx` failures emit one concise warning and run locally.
- `401` and `403` throw an actionable token configuration error.
- Corrupt or unsafe archives are rejected, reported, and never restored.

See [troubleshooting](docs/troubleshooting.md) for common configuration problems.

## Upgrading and removing the adapter

When possible, choose `--action=remove` on Nx 20.8 before migrating to Nx 21. Nx’s own migrations can delete the old runner configuration; this generator cannot recover settings that were already removed. If you have already upgraded, review `targetDefaults` to confirm your intended targets still have caching enabled.

Removal deletes the adapter dependency and runner entries, removes `useLegacyCache`, and reinstalls dependencies to update the lockfile. It transfers `cacheableOperations` to `targetDefaults`, preserves explicit cache settings and transferable scheduling options, and leaves environment files unchanged. Preview with `--dry-run`, or use `--skipInstall` and reinstall dependencies yourself. Run `nx reset` once after removal.

Keep `NX_SELF_HOSTED_REMOTE_CACHE_SERVER` and `NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN`; native Nx uses the same variables. If a runner has an explicit `server` option, move that URL to the environment first and remove the option. Other adapter-specific options, inherited configuration, conditional target defaults in newer Nx versions, or an adapter configured alongside a competing cache provider require manual review; cleanup stops before writing files in those cases. If the adapter is unused and another provider is active, removal preserves that provider’s settings.

This is a standard Nx generator. Run `configure` when you want setup or cleanup; it does not run automatically during `nx migrate`. No migration collection, upgrade wrapper, or install hook is included.

The package's Nx peer range allows newer versions so users can install or retain the generator long enough to remove the package, including with strict peer-dependency checks. The runner itself still enforces Nx 15 through 20. Cleanup is verified separately on Nx 21, 22, 23 and 24.

Task hashes can change when Nx or dependency versions change, so an upgrade does not guarantee old cache hits even though the clients use the same archive protocol.

## Compatibility and maintenance

The cache runner supports Nx 15–20. Nx 20 requires `"useLegacyCache": true`; Nx 21+ supports only the cleanup generator. Node.js 18 or newer is required; the installed Nx version may require a newer Node release. CI targets Linux, and release preparation is also validated locally on macOS. Windows has not yet been verified and is not currently claimed as supported.

The distribution is **CommonJS only**. Nx 15–20 synchronously loads custom runners and generators with `require()`, including on Node 18, which cannot require an ESM-only entry. A second ESM build would not help this host contract. Source modules and executable build configuration can still use ESM.

Compatibility support does not backport security fixes to Nx itself. Older Nx releases have [known upstream advisories](https://github.com/nrwl/nx/security/advisories); evaluate the installed Nx version separately and move to a patched release with native caching when possible.

The packaged consumer tests also exercise the cleanup generator on current Nx and its LTS lines, across supported Node LTS releases. See the repository's [compatibility contract](https://github.com/ciqol/nx-remote-cache/blob/HEAD/docs/compatibility.md) for exact tested combinations. Runtime requirements are the intersection of this package's Node minimum and the installed Nx version's own support range.

See [the security policy](SECURITY.md) for vulnerability reporting and [the security design](docs/security.md) for extraction and transport protections. These documents and the troubleshooting guide are included in the npm package. Do not open a public issue for an undisclosed vulnerability.

This adapter supports Nx 15–20, allowing the Nx upgrade and native HTTP cache migration to happen separately. It receives compatibility and security fixes, but no new feature development is planned.

Created and maintained by [titan-ron](https://github.com/titan-ron), hosted under [ciqol](https://github.com/ciqol). This is a community project and is not affiliated with or endorsed by Nx.

Development, compatibility test commands and release procedures live in the repository's [contributor guide](https://github.com/ciqol/nx-remote-cache/blob/HEAD/CONTRIBUTING.md). They are excluded from the npm package.

Licensed under the [MIT License](LICENSE).
