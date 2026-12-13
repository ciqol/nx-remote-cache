# Configuration and troubleshooting

## Generator options

`init` and its `configure` alias run the same generator. On Nx 18 and newer, `pnpm exec nx add nx-remote-cache` installs the package and invokes `init`; older workspaces should install with their package manager and run configure explicitly.

The generator preserves existing runner options, named runners and target definitions. When no `cacheableOperations` list exists, it defaults to `build`, `test` and `lint`. Add other targets you want cached and check that their output declarations cover the generated files.

- `--dry-run` previews edits. Repeating setup is safe.
- `--envFile=false` skips the blank environment template. Existing `.env.example` files are preserved; add missing cache variables yourself.
- `--replaceRunner` explicitly replaces another runner or cache provider. Review its settings first.
- If `nx.json` extends another configuration, configure the shared settings manually instead.

Nx versions below 15 are rejected. On Nx 20.8–20.x, non-interactive setup requires `--action=configure` or `--action=remove`; otherwise it stops before edits. On Nx 21+, configure defaults to removal and rejects `--action=configure`. Explicit removal requires Nx 20.8 or newer.

## Manual setup

Configure the standard runner entry in `nx.json`:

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

Nx 20.x also requires the legacy filesystem cache:

```json
{
  "useLegacyCache": true
}
```

On Nx 19 and 20, remove database-cache opt-ins (`enableDbCache` or `NX_DB_CACHE=true`) before using the adapter. Set the server and token in your shell or CI environment, as shown in the [quick start](../README.md#quick-start).

## Runner options

Non-secret options belong in `tasksRunnerOptions.default.options`:

| Option                  |              Default | Purpose                                     |
| ----------------------- | -------------------: | ------------------------------------------- |
| `server`                | environment variable | Override the server base URL                |
| `timeoutMs`             |              `10000` | Per-request timeout                         |
| `retries`               |                  `2` | Retries for network errors, `429` and `5xx` |
| `maxArtifactSizeBytes`  |               10 GiB | Maximum compressed upload/download size     |
| `maxExtractedSizeBytes` |               20 GiB | Maximum expanded archive size               |

Keep the access token in `NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN`, never in runner options. For native Nx interoperability, the server should return `200 OK` for a successful upload. The adapter also accepts other `2xx` responses, but inspected native clients retry `202 Accepted`.

## Cleanup details

Removal deletes the dependency and runner entries, removes `useLegacyCache`, and reinstalls dependencies through Nx's detected package manager to update the lockfile. Use `--skipInstall` only when you will reinstall dependencies yourself. Run `nx reset` once after removal.

The generator transfers `cacheableOperations` to `targetDefaults`, preserves explicit cache settings and transferable scheduling options, and leaves environment files and existing migration plans unchanged. The Nx peer range permits newer versions so the generator remains installable for cleanup; the runner still enforces Nx 15–20.

Keep both server/token environment variables for native caching. If the runner has a `server` option, move its URL to the environment before removing that option. Other adapter-specific settings, inherited configuration, conditional target defaults, or a competing provider need manual review; cleanup stops before edits in those cases. If this adapter is unused and another provider is active, removing the unused adapter preserves that provider.

## Troubleshooting

### The server URL is missing

When the server is missing, local runs warn and continue with the local cache. Runs with `CI` enabled require a server unless remote caching is skipped. A malformed URL fails in either environment. Set `NX_SELF_HOSTED_REMOTE_CACHE_SERVER` to the server base URL. The adapter appends `/v1/cache/{hash}`.

### Authentication fails

Set `NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN` in the process environment. A `401` or `403` is deliberately not treated as a miss. Check token validity and read/write permissions without printing the token.

### Nx 20 reports that the adapter needs the legacy cache

Add `"useLegacyCache": true` at the top level of `nx.json`. Keep this setting while using the adapter on Nx 20. Run `nx generate nx-remote-cache:configure` to choose native caching on Nx 20.8–20.x, or to remove the adapter on Nx 21+.

### Nx 19 or 20 has the database cache enabled

The adapter uses Nx's filesystem-cache interface. Remove `enableDbCache: true` from `nx.json` and unset `NX_DB_CACHE=true` before running configure. Nx 20 also needs `useLegacyCache: true`; the generator adds it. On Nx 20.8+, `--action=remove` instead switches to native HTTP caching, which uses Nx's database cache.

### The remote cache is unavailable

Network errors, `429`, and `5xx` responses receive a small bounded retry. If the server remains unavailable, Nx runs locally and the adapter emits one warning per operation type.

`404` is a normal miss. `409` on upload means the immutable record already exists and is treated as success. Authentication errors (`401`/`403`) remain hard configuration failures.

### An artifact is rejected

The server returned corrupt, truncated, oversized, unsafe, or unexpected tar content. Nx runs the task locally rather than restoring it. Inspect server storage and proxy transformations; the response body must be the original gzip-compressed tar bytes.

### A cross-version cache entry is not hit

Nx computes task hashes, and hashes can change with Nx, dependency, configuration, or lockfile changes. Matching wire formats do not force two Nx versions to use the same key.

### Failed-task artifacts and native Nx 20.8.4

Native interoperability is tested with successful tasks, whose exit code is zero. Nx 20.8.4 writes a four-byte unsigned big-endian exit code but its native reader uses only the first two bytes. The adapter reads and writes the complete value. Do not enable `NX_CACHE_FAILURES` expecting failed-task artifacts to behave identically across these clients; the successful-task interoperability check does not establish that claim.

### Skip remote caching

Use `--skip-remote-cache` when the installed Nx release supports it, or set `NX_SKIP_REMOTE_CACHE=true` or `NX_DISABLE_REMOTE_CACHE=true`. Use `--skip-nx-cache` to disable both local and remote caching.

### Nx 20.8 setup asks for an action in CI

This version supports both native HTTP caching and the adapter. Use `nx generate nx-remote-cache:configure --action=configure` to retain the adapter with the legacy cache, or `--action=remove` to use native caching and uninstall the adapter. The interactive generator offers the same choice. On Nx 21+, the generator removes the unsupported adapter by default.

### Upgrading to Nx 21

Nx can delete `tasksRunnerOptions` when it applies migrations. The adapter needs those options to transfer cacheable targets, parallelism and the cache directory. Keep a copy of your original `nx.json` in version control.

On Nx 20.8, run `npx nx g nx-remote-cache:configure` and choose native caching before upgrading. If upgrading directly from an older version, run the generator between the two phases of the upgrade. For example, in an npm workspace:

```sh
npx nx migrate nx@21
npm install
npx nx g nx-remote-cache:configure
npx nx migrate --run-migrations
npx nx reset
```

Use your workspace’s package manager for installation. Review the generated migration plan and follow [Nx’s upgrade guidance](https://nx.dev/docs/guides/tips-n-tricks/advanced-update) when crossing multiple major versions. The generator preserves existing native settings. If it reports options that require manual migration, resolve them before applying the Nx migrations.

If you already applied the migrations, compare your previous `nx.json` with the current file. Restore missing `cacheableOperations` as `targetDefaults.<target>.cache`, and move `parallel` and `cacheDirectory` to the top level. Keep explicit native settings and existing environment variables. Run the generator to remove any remaining adapter dependency.

### Optional cache trace

Run `NODE_DEBUG=nx-remote-cache pnpm exec nx run app:build` to inspect hits/misses, HTTP status codes, bounded retries and transfer sizes. The namespace is quiet unless enabled. Review any shared trace for unrelated tools' output. Do not use `NODE_DEBUG=http`, `https` or `*` with cache credentials; the adapter rejects that combination because Node transport logs can print authorization headers.
