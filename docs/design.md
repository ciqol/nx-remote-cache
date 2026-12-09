# Design

## Scope

The package supplies Nx's deprecated custom task-runner entry point, injects a `RemoteCache`, and delegates to `nx/tasks-runners/default`. It does not schedule tasks, calculate hashes, or replace Nx's local cache.

## Module responsibilities

| Module                               | Responsibility                                                                                                                   |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `src/index.cts` / `src/runner.ts`    | Expose the callable CommonJS runner, load the workspace's Nx, and inject the adapter into Nx's default runner.                   |
| `src/nx-compat.ts` / `src/config.ts` | Enforce the runner/version/cache-mode boundary, resolve environment and non-secret options, and honor skip settings.             |
| `src/cache-client.ts`                | Implement Nx's `retrieve` / `store` interface using bounded HTTP streams, authentication, retries and one temporary upload file. |
| `src/archive.ts`                     | Translate cache layouts through maintained tar streams and validate staged downloads before committing them locally.             |
| `src/tar-framing.ts`                 | Require tar end markers and reject any content after the first end marker, except zero padding.                                  |
| `src/generators/init/`               | Configure or remove the adapter when explicitly invoked through Nx; this is separate from task execution.                        |

The archive module handles **cached task artifacts**. npm package archives are assembled independently by the standard package manager; this module is not part of the library's build or publishing pipeline. Its translation is necessary because old Nx cache directories and the native HTTP payload have different layouts and exit-code encodings. The server stores the opaque payload; Nx still owns task hashes, execution and copying restored outputs into the workspace.

## Nx source findings

The published `nx` packages were inspected at 15.9.7, 16.10.0, 18.3.5 (the final Nx 18 release), 19.8.14, 20.1.4, 20.7.2, 20.8.0, and 20.8.4.

| Nx              | Custom runner signature                                       | RemoteCache contract                                                                                | Relevant cache implementation                                  |
| --------------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| 15.9.7          | `(tasks, options, context?) => any or Promise<TaskStatusMap>` | `retrieve(hash, cacheDirectory): Promise<boolean>`; `store(hash, cacheDirectory): Promise<boolean>` | Legacy filesystem cache                                        |
| 16.10.0         | Same                                                          | Same                                                                                                | Legacy filesystem cache with machine source marker             |
| 18.3.5          | Same                                                          | Same                                                                                                | Legacy filesystem cache with machine source marker             |
| 19.8.14         | Same                                                          | V1 remains unchanged; Nx also introduces internal `RemoteCacheV2`                                   | Legacy by default; database cache is opt-in                    |
| 20.1.4          | Same                                                          | V1 remains unchanged                                                                                | Database cache by default; custom V1 requires `useLegacyCache` |
| 20.7.2          | Same                                                          | V1 remains unchanged; runner options add `skipRemoteCache`                                          | Database cache by default; custom V1 requires `useLegacyCache` |
| 20.8.0 / 20.8.4 | Same                                                          | V1 remains available with `useLegacyCache`; native `HttpRemoteCache` uses V2 internally             | Database cache by default; custom V1 requires `useLegacyCache` |

Native HTTP caching arriving in Nx 20.8 does not remove the adapter APIs. The supported range is `>=15.0.0 <21.0.0`; Nx 20.8 users may keep the adapter while preparing a separate cache migration. [Nx 21 removes custom task runners and `useLegacyCache`](https://nx.dev/blog/nx-21-release), establishing the upper compatibility boundary.

The legacy entry is:

```text
<cacheDirectory>/
├── <hash>/
│   ├── terminalOutput
│   ├── code
│   ├── outputs/<workspace-relative output paths>
│   └── source                  # Nx 16+, local machine ID
└── <hash>.commit               # atomic completeness marker
```

Nx 15 does not write `source`. Nx 16 and later reject a legacy local artifact whose non-empty `source` belongs to another machine unless `NX_REJECT_UNKNOWN_LOCAL_CACHE` disables that check. A remote adapter must therefore keep `source` local. This adapter does not upload it and does not create it while restoring; Nx accepts a missing source marker while still requiring the local `.commit` marker.

`skipNxCache` reaches runner options in every inspected release and is also populated from `NX_SKIP_NX_CACHE`. Nx 20.7.2 exposes `skipRemoteCache` and populates it from `NX_SKIP_REMOTE_CACHE` or `NX_DISABLE_REMOTE_CACHE`. The adapter reads those standard environment variables itself so remote-only skipping also works with older runners, without parsing CLI arguments.

## Captured native wire format

Nx 20.8.4 was run against a local capture server on 2026-08-09. Its real PUT request used:

- `PUT /v1/cache/12520662223739600458`
- `Authorization: Bearer <token>`
- `Content-Type: application/octet-stream`
- an exact `Content-Length`
- a gzip-compressed POSIX tar body

The captured archive contained workspace-relative outputs at its root, then:

```text
dist/
dist/nested/
dist/nested/result.txt
terminalOutput     # UTF-8 bytes
code               # four-byte unsigned big-endian integer
```

It did not contain a task-hash directory, `outputs/` wrapper, commit marker, or machine ID. The adapter uses this captured structure in both directions.

The native Rust writer emits checksum-protected V7 tar headers with a zeroed USTAR magic field. The maintained `tar-stream` dependency validates checksums and decodes native V7, USTAR and PAX records. The adapter uses the parser's effective entry sizes and reads the size field of extension records to locate the first end marker. It requires two zero blocks and accepts only zero padding after the first marker. The gzip stream and pending filesystem writes must also finish before installation.

The earlier all-zero successful-task capture could not establish exit-code byte order. A 2026-11-15 check of the published Nx 20.8.4 native writer with `0x01020304` produced bytes `01 02 03 04`, matching [`u32::to_be_bytes()` in its source](https://github.com/nrwl/nx/blob/20.8.4/packages/nx/src/native/cache/http_remote_cache.rs#L137). The adapter now writes and reads all four bytes as unsigned big-endian. Unit fixtures include nonzero values and the packaged native interoperability test checks the real writer's bytes independently with the system tar reader.

Nx 20.8.4 has a separate native-reader defect: it reads only the first two bytes as a signed integer. The same direct native probe restored `0x01020304` as 258. Nx normally caches successful tasks with code zero, so the real cross-client restoration claim covers successful artifacts. Do not infer failed-task interoperability or enable `NX_CACHE_FAILURES` from this claim. The adapter decodes the full value written by the native writer rather than reproducing that reader defect.

## Streaming boundary

Nx's custom runner calls the adapter with a task hash and cache-directory path, not a prebuilt archive or readable stream. The adapter reads those existing local files through tar generation and Node's gzip stream. The compressed upload is written once to a private temporary file with restrictive permissions; the HTTP PUT streams that file with an exact `Content-Length`. Bounded retries replay the same bytes. Cleanup runs after success or failure.

HTTP supports streamed request and response bodies. That does not remove the official PUT contract's required `Content-Length`: compressing directly into a one-pass, unknown-length chunked PUT would depend on server behavior beyond that contract. Both the [20.8.4 native HTTP client](https://github.com/nrwl/nx/blob/20.8.4/packages/nx/src/native/cache/http_remote_cache.rs) and the inspected [24.0.6 client](https://github.com/nrwl/nx/blob/24.0.6/packages/nx/src/native/cache/http_remote_cache.rs) build the compressed upload in a `Vec<u8>` before sending and read downloads through `response.bytes()`. The adapter's upload file keeps memory use bounded instead of copying that buffering strategy.

Downloads accept streamed/chunked responses with or without `Content-Length`. The response feeds compressed-size accounting, gunzip, expanded-size accounting, tar framing validation and the maintained tar parser. Entries are written sequentially into a fresh cache-local staging directory. Symlink parent directories are reserved before symlinks are created, and targets are checked component by component using the staging filesystem's own name lookup rules. A complete, validated artifact is moved into place and receives its commit marker. Each interrupted retry gets a new staging directory and removes the partial one before restarting.

The [current Nx OpenAPI specification](https://nx.dev/docs/kb/self-hosted-caching) specifies `200` for a successful PUT. The inspected 20.8.4 native client treated `202 Accepted` as unexpected and retried. Compatible servers should return `200`; the adapter tolerates every `2xx` upload response plus immutable `409`.

## Hashes versus archives

Nx owns task hashing; the adapter forwards Nx's supplied hash unchanged. Archive compatibility does not imply hash compatibility. Real-workspace compatibility tests record hashes per Nx release, and documentation must not claim cross-major hits when dependency or hashing changes produce different keys.

On 2026-08-10, real-workspace runs of 15.9.7, 16.10.0, 17.3.2, 18.3.5, 19.8.14, 20.1.4, and 20.7.2 produced a different key for every version-specific workspace. Nx 15 used a 64-character hexadecimal representation while Nx 16 and later used decimal representations. Normal upgrades therefore should expect a cold remote cache.

To isolate archive compatibility from keys, the interoperability test deliberately serves the captured artifact for the requesting client's different hash. Nx 19.8.14 restored the native 20.8.4 archive, and native Nx 20.8.4 restored the adapter archive without executing either target.

## Failure boundary

Network and transient server failures return a miss or skip an upload after bounded retries. Authentication errors remain hard, actionable configuration failures. An archive is extracted into a cache-local temporary directory, fully validated, and moved into place before an atomic commit marker is written.

## Workspace initialization

The packaged `init` generator (alias `configure`) uses Nx's Tree and JSON update helpers, so dry runs behave like other Nx generators. These helpers come from the installed peer's `nx/src/devkit-exports`, which `@nx/devkit` re-exports. This avoids installing a second devkit with a different Nx version. Because that import is an internal path, the real CLI compatibility matrix covers its availability on every supported major.

Configuration is validated before any tree writes. Existing target definitions, named runners, runner options, and environment files are preserved. The generator refuses inherited configuration and competing providers unless the latter are explicitly replaced. The environment template contains blank values only.

## Version-aware setup and removal

`init` and `configure` share one implementation. It reads the installed Nx version and configures the adapter below 20.8. For Nx 20.8–20.x, a conditional prompt uses Nx's schema prompt helper to offer native HTTP caching or the legacy adapter. `NX_INTERACTIVE=false`, CI, and non-terminal input prevent prompts; those calls must supply an action. No new prompt dependency is shipped.

Nx 21+ no longer supports the runner, so the generator explains that boundary and removes the adapter by default. Runner compatibility is still enforced independently even though the package peer range permits newer Nx installations for cleanup.

Removal translates `cacheableOperations` into native target defaults and default-runner `parallel` / `cacheDirectory` into workspace settings. Explicit native settings win. Unknown options, inherited settings, and competing providers fail before tree writes. Environment files and workspace migration plans are preserved. A callback uses Nx's detected package manager to reinstall after dependency removal; `--skipInstall` leaves that install to the user.

The generator does not intercept upgrades or use install hooks. The deferred `nx migrate` collection and queue flow are not shipped. Real CLI tests exercise the choices in a terminal, automatic cleanup on newer Nx, and native remote caching after uninstall.

## Build and release boundary

The [Nx 15 runner loader](https://github.com/nrwl/nx/blob/15.9.7/packages/nx/src/tasks-runner/run-command.ts) and [Nx 20 runner loader](https://github.com/nrwl/nx/blob/20.8.4/packages/nx/src/tasks-runner/run-command.ts) use synchronous `require()`. The [Nx 20 generator loader](https://github.com/nrwl/nx/blob/20.8.4/packages/nx/src/config/schema-utils.ts) does the same. Node 18 cannot synchronously require an ESM-only entry. TypeScript therefore emits CommonJS only; the `.cts` entry compiles to `module.exports = runner` with a matching generated `.d.cts` declaration; a second ESM output would not serve this compatibility contract. This does not claim that every newer Nx plugin API is CommonJS-only. Source/build configuration can use ESM independently.

There is one canonical package manifest at the repository root. The standard npm `files` allowlist selects compiled `dist/` files, generator metadata/schema and consumer documents; README/LICENSE are automatically included. No build hook generates metadata or copies assets. Ordinary development/script metadata remains in the packed manifest, as with normal npm packaging, while development dependencies and source/tooling files are excluded from consumer installation. Tests verify that no automatic install/prepare hooks exist.

The root and packed candidate remain private. CI compiles once with `tsc`, packs from the root and shares those exact bytes with all consumer jobs. The CommonJS entry and declarations are checked from an installed clean consumer in addition to real Nx CLI tests. Repository-only documentation and agent instructions are not packed.

The first `0.1.0` release uses the manually dispatched bootstrap workflow, which defaults to validation and an npm dry run. Later releases use semantic-release with GitHub OIDC and the verified archive extracted into `release/`. See [the contributor guide](../CONTRIBUTING.md#releases) for publication gates, initial authentication and recovery. The repository remains private until explicit approval; the bootstrap's publishing mode requires public source for npm provenance.
