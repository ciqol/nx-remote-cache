# Compatibility

| Nx range  | Cache mode                 | Status                                               |
| --------- | -------------------------- | ---------------------------------------------------- |
| 15.x      | Legacy filesystem          | Real-workspace pass on 15.9.7                        |
| 16.x      | Legacy filesystem          | Real-workspace pass on 16.10.0                       |
| 17.x      | Legacy filesystem          | Real-workspace pass on 17.3.2                        |
| 18.x      | Legacy filesystem          | Real-workspace pass on 18.3.5                        |
| 19.x      | Legacy filesystem          | Real-workspace pass on 19.8.14                       |
| 20.0–20.7 | `useLegacyCache: true`     | Real-workspace passes on 20.1.4 and 20.7.2           |
| 20.8.x    | `useLegacyCache: true`     | Real-workspace passes on 20.8.0 and 20.8.4           |
| 21+       | Native database/HTTP cache | Unsupported; custom runners and legacy cache removed |

The minimum runtime is Node.js 18. Nx 15.7 added Node 18 support, and the selected Nx 15.9.7 representative is later than that change. Node.js 18 is end-of-life but remains the minimum only for old-workspace compatibility; CI should also exercise a current Node LTS.

Development tooling runs once on Node.js 24.22.3 with Nx 23.3.0 and Vitest 5. The runner and generator use the consumer's installed Nx. Historical runner cases use Node 22.23.5, with separate Node 18.20.8 consumers for Nx 15.9.7/20.8.4 and Node 20.20.2 for Nx 20.8.4. These older Node lines are end-of-life fixtures, not recommended development runtimes.

As reviewed November 14, 2026, [Nx 22/23 are LTS and Nx 24 is current](https://nx.dev/docs/reference/releases); [Node 22/24/26 are LTS](https://nodejs.org/en/about/previous-releases). Cleanup tests use Nx 22.7.12, 23.3.2 and 24.0.6 on Node 22.23.5, 24.22.3 and 26.13.1. Nx 21 remains an API-removal boundary case on Node 22. The adapter does not restore removed runner APIs on modern Nx: those combinations exercise generator removal and then native caching.

The installed Nx version's [Node support table](https://nx.dev/docs/technologies/node/introduction#requirements) still applies. In particular, Nx 20 officially lists Node 18/20/22; testing modern Nx cleanup on Node 24/26 does not claim that the old runner is officially supported there. Updating development tools does not narrow the published peer range or raise the adapter's Node minimum.

Linux is the mandatory compatibility platform. Windows archive paths are treated defensively, but Windows execution is not claimed until the real-workspace matrix is run there.

Each real-workspace test runs the packaged `init` generator and its `configure` alias through the real Nx CLI, checks dry-run and repeat-run behavior, exercises non-interactive `nx add` on Nx 18–20.7, then verifies a miss, local execution, upload, clean-workspace hit, output restoration, terminal replay, no execution on the hit, and zero HTTP requests when remote caching was skipped.

The upgrade regression configures the adapter using Nx 20.7.2, upgrades only the Nx dependency to 20.8.4, and repeats the cache checks with byte-for-byte unchanged `nx.json` and no generator rerun. This lets existing users keep the adapter on Nx 20.8 and migrate to native caching separately. Nx 21 removes the required APIs; run configure to remove the adapter when switching to native caching.

Two-way archive interoperability passed between the 19.8.14 adapter and native Nx 20.8.4. Hashes differed across every tested version, so the test mapped each request to the other client's artifact to isolate the wire format. Protocol-compatible archives do not imply natural cross-version hits.

The native interoperability fixture includes binary bytes, Unicode/space-containing paths, long names, empty directories, executable permissions, and a safe symbolic link. Both directions must restore output and terminal replay without running the target. Unit tests separately reject unsafe links and tar framing and enforce streaming size limits. None of these tests substitutes a fake Nx runner: generated workspaces invoke the actual installed CLI against a packed archive.

Routine CI covers one representative of every supported major. Full CI adds transitional minors and upgrade cases; both profiles use one build and six consumer jobs. Full coverage is manual and mandatory for release, rather than repeated on every feature push. Historical versions in the table are tested representatives, not a claim that every patch, platform, plugin, or project configuration has been exercised. Keep failures observable and add a regression when a new workspace pattern is reported.

## Version-aware configuration

The runner remains limited to Nx 15–20. The package peer range is `nx >=15` because the same `configure` generator also removes the adapter on newer Nx versions. The root package contains only the standard `init` generator, its `configure` alias, and the task runner; it does not register an `nx-migrations` collection.

The setup generator configures Nx 15–20.7 automatically. On Nx 20.8–20.x, it offers a choice between the adapter (with `useLegacyCache: true`) and native HTTP caching (with dependency/configuration removal). Non-interactive calls require `--action=configure` or `--action=remove`. The real terminal test exercises both choices, interactive `nx add`, and `--interactive=false` while attached to a terminal.

Cleanup is exercised on Nx 20.8.0, 20.8.4, 21.0.0, 21.6.11, 22.7.12, 23.3.2 and 24.0.6. On Nx 21+, omitting the action removes the adapter; explicitly requesting configuration fails before edits. Tests verify dry runs, uninstall and lockfile updates, preservation of cacheable targets and environment files, and native HTTP upload/output restoration after removal. Existing workspace migration plans are left unchanged.

## Matrix size and runner

The built-in Node test runner defines the compatibility cases in `test/compatibility.test.mjs`. Routine CI runs 21 cases; full CI runs 27. The additional current/LTS coverage is isolated from the historical matrix rather than a Cartesian product of every old Nx and every Node version. Each job downloads the same archive and verifies its digest, then executes cases serially with named failures and timeouts. Repository contributor/agent documentation is not part of the archive; consumer `llms.txt` guidance is.
