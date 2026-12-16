# Contributing

Keep changes focused on compatibility, correctness, security, documentation and maintenance of the Nx 15–20 runner and version-aware setup/cleanup. Read [the design](docs/design.md) and [the compatibility contract](docs/compatibility.md) before changing the protocol or archive format.

## Development

Use Node.js 24.22.3 from `.nvmrc` and the `packageManager` pin. Development tooling does not change the adapter's Node 18 minimum.

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test:coverage
pnpm test:tooling
pnpm audit --audit-level low
pnpm build
pnpm pack:check
```

Add regression coverage for behavior changes. Protocol or archive changes must be checked against a real native Nx HTTP client. Tests use generated workspaces and synthetic credentials; no real application or deployed service is required. Never commit credentials, `.env` files, Nx cache directories, generated archives or fixture dependencies.

Use named imports from `node:process` and `node:` built-ins. Optional diagnostics use `node:util`'s `debuglog('nx-remote-cache')`; never log URLs, credentials, headers, response bodies or artifact contents. [AGENTS.md](AGENTS.md) maps the code and checks for coding agents; [llms.txt](llms.txt) describes deterministic consumer setup.

On pull requests, `verify` uses GitHub's dependency graph to check new and changed dependencies. A newly introduced vulnerability of low severity or higher fails the job. The root `pnpm audit` covers all dependencies, including release tooling. GitHub runs CodeQL separately for JavaScript, TypeScript and GitHub Actions.

Formatting runs directly through `pnpm format` (`prettier --write .`) and `pnpm format:check` (`prettier --check .`). CI's `verify` job requires `format:check`, `lint` and `typecheck` before building the candidate. Pull requests, default-branch pushes and manual CI run those checks; approved releases reuse the same CI workflow. No pre-commit hook or hook installer is configured. Run `pnpm format` locally or use an editor's Prettier integration before committing; CI remains the shared gate.

## Test coverage

Use `pnpm test` for a quick local run. CI runs the same suite once with `pnpm test:coverage` in `verify`. Vitest requires at least 90% of lines, statements and functions and 85% of branches across the source tree. Add tests for missed behavior when coverage drops.

Open `coverage/index.html` locally to see uncovered branches. In CI, the `Test with coverage` step logs the totals. Download the separate `vitest-coverage` artifact for the HTML report, JSON summary and Cobertura XML. A missed threshold fails verification and still produces reports.

Coverage includes unimported source files and excludes test files. The two-line CommonJS entry point `src/index.cts` uses an export assignment that the V8 provider cannot parse. The clean-consumer `pack:check` tests the compiled entry point with both loaders. The separate release tooling and packaged Nx compatibility suites do not contribute to the percentages.

## Tool configuration and package contents

Prettier, TypeScript, semantic-release and generator metadata use JSON. ESLint uses the upstream ESM flat-config format because supported ESLint versions no longer load legacy JSON eslintrc files. Vitest uses ESM for its executable configuration. Configuration format is a compatibility/maintenance choice; no load-time performance claim is made for JSON versus ESM.

The local style baseline follows [`ciqol/code-standards`](https://github.com/ciqol/code-standards/tree/96b1f029282a86f59534fa049538548f4755a94a/packages) without installing its packages. Prettier mirrors the shared preset: 160 columns, two spaces, LF, single quotes and trailing commas, with standard JSON overrides. ESLint mirrors the applicable core correctness and restriction rules using existing dependencies. Source files additionally use TypeScript ESLint's recommended type-aware checks, including unhandled promises, misused promises and unsafe `any` propagation. Tests retain non-type-aware checks, as in the shared test preset. `pnpm typecheck` remains a separate compiler gate.

This is a documented subset, not full preset parity: the stricter type-aware style rules and plugin-based Node/import checks remain deferred until the shared packages can be adopted. The built-in duplicate-import rule covers the basic duplicate check meanwhile. Browser/React presets do not apply. Configuration files retain their required default exports; application exports and imports retain the repository's named-export and `node:process` conventions. Replace the local subset with the shared presets once installation is available.

The maintainer's TypeScript authoring profile applies with one explicit override: caught errors are named `cause`. Exported entry points precede private helpers; exported functions use declarations and private helpers use `const` arrows. Async generator helpers use const-bound generator expressions. Internal signatures use named readonly options instead of long positional parameter lists; functions take at most three parameters. Control-flow bodies use braces. Lint enforces the function, parameter, brace and catch-binding rules; keep module layout aligned during review. Nx's runner and generator contracts remain unchanged. Archive helpers shared between internal modules and tests are not public package subpaths.

Prettier handles formatting separately from ESLint. `eslint-config-prettier` only disables conflicting lint rules; it does not run the formatter. It is omitted from this local subset because the selected rules lint Prettier's output without conflicts. Removing it restores `no-unexpected-multiline`. Reassess compatibility when adopting additional presets; the shared Ciqol configuration currently includes that compatibility layer.

TypeScript emits CommonJS and declarations directly into `dist/`. The `.cts` entry gives Nx a callable CommonJS export and matching `.d.cts` declaration. As in [Resenv](https://github.com/ciqol/resenv/blob/main/scripts/build.mjs), the build stages the complete package in `dist/`. The packaging step selects consumer metadata, rebases entry points and the generator factory, and copies the schema, README, LICENSE, SECURITY.md, llms.txt and consumer docs.

Run `pnpm build` before packing. `pnpm pack:check` checks the exact package contents, verifies the generated manifest excludes development settings, and confirms npm selects the same files when repacking.

The clean consumer loads the runner through both CommonJS `require` and ESM `import`, checks that they resolve to the same function, and compiles `.cts` and `.mts` declaration consumers. ESM interoperability uses the single CommonJS implementation; no second ESM distribution or facade is generated.

## Packaged compatibility tests

Build once, pack, then run the built-in Node test runner with the archive path:

```sh
pnpm --dir dist pack --pack-destination /tmp
NX_CACHE_TEST_ARCHIVE=/tmp/nx-remote-cache-0.1.0.tgz \
  NX_CACHE_TEST_SUITE=historical pnpm test:compatibility
```

`NX_CACHE_TEST_SUITE` selects `historical`, `native`, `node18`, `node20` or `lts`. `NX_CACHE_TEST_PROFILE=full` enables additional Nx 20 minors and upgrade/boundary cases; the default is `routine`. Run each suite with its documented Node version, using the same archive. `historical` and `native` use Node 22.23.5; `node18` uses 18.20.8; `node20` uses 20.20.2; `lts` runs on both 24.22.3 and 26.13.1. The test runner provides named cases, timeouts and failure reporting; each case calls a real Nx CLI in an independent temporary workspace.

In `ci.yml`, `verify` sets up Node 24 and the pinned pnpm version, then restores `node_modules`. An exact cache hit skips the root install. The audit, tests and build run on both hits and misses.

All six consumer jobs download the same archive named by `CANDIDATE_ARTIFACT`. Both the archive and coverage report use the repository’s default retention period. Branch protection requires `verify` and each of the six compatibility jobs directly. When changing a suite or Node version, coordinate the required check names with the maintainer before merging. Consumer jobs do not install development tools or rebuild. Cases share a pnpm download store within a runner. Routine checks cover all six historical runner majors, native interoperability, configuration, cleanup on Nx 21/current/LTS, the Node 18 minimum and Node 20 compatibility. The `lts` jobs verify current and LTS Nx cleanup on current Node LTS lines. This avoids multiplying every historical Nx version by every Node version.

Routine CI has 21 consumer cases. Manual CI with `full_compatibility: true` and release-enabled pushes to `main` run 27 cases including the unchanged-configuration Nx 20.7-to-20.8 upgrade. Feature pushes do not duplicate PR runs. Historical Nx/Node fixtures can carry upstream advisories and are separate from the maintained-tooling audit.

## Releases

The first published version is [0.1.0](https://www.npmjs.com/package/nx-remote-cache/v/0.1.0). Its source is [`6e74a58`](https://github.com/ciqol/nx-remote-cache/commit/6e74a583520c58d625d234b06343079264556e45). Preserve that commit when merging into `main`. The release job checks that `v0.1.0` resolves to this commit and that it is an ancestor of the checkout. This gives semantic-release the correct starting version.

### One-time setup

1. Confirm the published package integrity and the `v0.1.0` tag before enabling releases. Never republish the first version.
2. Restrict the GitHub `release` environment to `main`. Configure the [npm trusted publisher](https://docs.npmjs.com/trusted-publishers/) for GitHub Actions, owner `ciqol`, repository `nx-remote-cache`, workflow filename `ci.yml`, and environment `release`. Allow direct publishing. Staging alone would leave the version waiting for npm approval.
3. Set the repository variable `RELEASE_ENABLED` to `true` when automatic releases are approved. Leave it unset or set it to `false` to run checks only.

### Release flow

Pull requests and manual runs only validate. To run the full matrix without publishing, use:

```sh
gh workflow run ci.yml --ref main -f full_compatibility=true
```

With releases enabled, a push to `main` must pass the dependency audit, the build and package checks, and all 27 compatibility cases. Only the release job can request an npm publishing identity through GitHub OIDC. The built-in GitHub job token handles tags, GitHub releases and notifications. No stored npm credential is required.

The release job installs the same frozen dependency tree on a fresh runner with caching and install scripts disabled. The root and `dist/` manifests stay private. CI checks the candidate checksum and extracts the tested archive into `release/`. Only that copy loses its private marker. The pinned semantic-release plugins update the version, publish with provenance and create release notes. Package lifecycle scripts stay disabled.

GitHub uses the PR title as the default squash commit title. Dependabot uses `fix(deps)` for runtime updates, `chore(deps-dev)` for development dependencies and release tools, and `ci(actions)` for GitHub Actions. Before merging, check the effect on the published package. Use `chore(deps)` for a lockfile-only update that leaves the package unchanged. Use `fix` when a tooling change fixes the shipped package.

Use Conventional Commits. Fixes increment the patch version and features increment the minor version. Breaking changes increment the minor version while the project is on 0.x. CI and documentation changes alone do not trigger a new version. Run `pnpm test:tooling` to check these rules locally.

If a release stops after creating a tag or publishing to npm, compare the tag, npm integrity and workflow logs before retrying. Recover any missing release metadata separately. Never overwrite a published version.
