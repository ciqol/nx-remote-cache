# Contributing

Keep changes focused on compatibility, correctness, security, documentation and maintenance of the Nx 15–20 runner and version-aware setup/cleanup. Read [the design](docs/design.md) and [the compatibility contract](docs/compatibility.md) before changing the protocol or archive format.

## Development

Use Node.js 24.22.3 from `.nvmrc` and the `packageManager` pin. Development tooling does not change the adapter's Node 18 minimum.

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm --dir tools/release install --frozen-lockfile --ignore-scripts
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm test:tooling
pnpm audit --audit-level low
pnpm --dir tools/release audit --audit-level low
pnpm build
pnpm pack:check
```

Add regression coverage for behavior changes. Protocol or archive changes must be checked against a real native Nx HTTP client. Tests use generated workspaces and synthetic credentials; no real application or deployed service is required. Never commit credentials, `.env` files, Nx cache directories, generated archives or fixture dependencies.

Use named imports from `node:process` and `node:` built-ins. Optional diagnostics use `node:util`'s `debuglog('nx-remote-cache')`; never log URLs, credentials, headers, response bodies or artifact contents. [AGENTS.md](AGENTS.md) maps the code and checks for coding agents; [llms.txt](llms.txt) describes deterministic consumer setup.

Formatting runs directly through `pnpm format` (`prettier --write .`) and `pnpm format:check` (`prettier --check .`). CI's `verify` job requires `format:check`, `lint` and `typecheck` before building the candidate. Pull requests, default-branch pushes and manual CI run those checks; approved releases reuse the same CI workflow. No pre-commit hook or hook installer is configured. Run `pnpm format` locally or use an editor's Prettier integration before committing; CI remains the shared gate.

## Tool configuration and package contents

Prettier, TypeScript, semantic-release and generator metadata use JSON. ESLint uses the upstream ESM flat-config format because supported ESLint versions no longer load legacy JSON eslintrc files. Vitest uses ESM for its executable configuration. Configuration format is a compatibility/maintenance choice; no load-time performance claim is made for JSON versus ESM.

The local style baseline follows [`ciqol/code-standards`](https://github.com/ciqol/code-standards/tree/96b1f029282a86f59534fa049538548f4755a94a/packages) without installing its packages. Prettier mirrors the shared preset: 160 columns, two spaces, LF, single quotes and trailing commas, with standard JSON overrides. ESLint mirrors the applicable core correctness and restriction rules using existing dependencies. Source files additionally use TypeScript ESLint's recommended type-aware checks, including unhandled promises, misused promises and unsafe `any` propagation. Tests retain non-type-aware checks, as in the shared test preset. `pnpm typecheck` remains a separate compiler gate.

This is a documented subset, not full preset parity: the stricter type-aware style rules and plugin-based Node/import checks remain deferred until the shared packages can be adopted. The built-in duplicate-import rule covers the basic duplicate check meanwhile. Browser/React presets do not apply. Configuration files retain their required default exports; application exports and imports retain the repository's named-export and `node:process` conventions. Replace the local subset with the shared presets once installation is available.

The maintainer's TypeScript authoring profile applies with one explicit override: caught errors are named `cause`. Exported entry points precede private helpers; exported functions use declarations and private helpers use `const` arrows. Async generator helpers use const-bound generator expressions. Internal signatures use named readonly options instead of long positional parameter lists; functions take at most three parameters. Control-flow bodies use braces. Lint enforces the function, parameter, brace and catch-binding rules; keep module layout aligned during review. Nx's runner and generator contracts remain unchanged. Archive helpers shared between internal modules and tests are not public package subpaths.

Prettier handles formatting separately from ESLint. `eslint-config-prettier` only disables conflicting lint rules; it does not run the formatter. It is omitted from this local subset because the selected rules lint Prettier's output without conflicts. Removing it restores `no-unexpected-multiline`. Reassess compatibility when adopting additional presets; the shared Ciqol configuration currently includes that compatibility layer.

Use the tools' normal CLIs and official configuration APIs. There is no custom release plugin, compatibility launcher or clean script: cleanup uses the supported platforms' `rm`, compatibility uses `node --test`, and semantic-release uses its official plugins. TypeScript emits CommonJS JavaScript and declarations directly into `dist/`. The `.cts` entry gives a callable CommonJS export and matching `.d.cts` declaration without a facade generator. There is no bundler, copy hook, build wrapper or generated package manifest.

The same consumer README ships on GitHub and npm. The distribution includes runtime code/types, generator schema/metadata, README, LICENSE, SECURITY.md, llms.txt and consumer security/troubleshooting docs. Contributor/agent instructions, compatibility evidence, dependency reviews, tests, workflows and development configuration remain repository-only. `package.json` is the single manifest and its standard `files` allowlist controls the archive; npm includes README/LICENSE automatically. As with ordinary npm packages, development dependency and script metadata remains in the manifest, but development dependencies are not installed for consumers and no install/prepare hooks are defined. `pnpm pack:check` verifies the archive file list and metadata. It installs the archive in a clean consumer, checks callable loading and declaration resolution, and verifies that npm selects the same files when repacking.

The clean consumer loads the runner through both CommonJS `require` and ESM `import`, checks that they resolve to the same function, and compiles `.cts` and `.mts` declaration consumers. ESM interoperability uses the single CommonJS implementation; no second ESM distribution or facade is generated.

## Packaged compatibility tests

Build once, pack, then run the built-in Node test runner with the archive path:

```sh
pnpm pack --pack-destination /tmp
NX_CACHE_TEST_ARCHIVE=/tmp/nx-remote-cache-0.1.0.tgz \
  NX_CACHE_TEST_SUITE=historical pnpm test:compatibility
```

`NX_CACHE_TEST_SUITE` selects `historical`, `native`, `node18`, `node20` or `lts`. `NX_CACHE_TEST_PROFILE=full` enables additional Nx 20 minors and upgrade/boundary cases; the default is `routine`. Run each suite with its documented Node version, using the same archive. `historical` and `native` use Node 22.23.5; `node18` uses 18.20.8; `node20` uses 20.20.2; `lts` runs on both 24.22.3 and 26.13.1. The test runner provides named cases, timeouts and failure reporting; each case calls a real Nx CLI in an independent temporary workspace.

CI builds once on Node 24 and shares the archive across six consumer jobs, seven jobs total. Consumer jobs do not install development tools or rebuild. Cases share a pnpm download store within a runner. Routine checks cover all six historical runner majors, native interoperability, configuration, cleanup on Nx 21/current/LTS, the Node 18 minimum and Node 20 compatibility. The `lts` jobs verify current and LTS Nx cleanup on current Node LTS lines. This avoids multiplying every historical Nx version by every Node version.

Routine CI has 21 consumer cases. Manual CI with `full_compatibility: true`, and approved releases, run 27 cases including the unchanged-configuration Nx 20.7-to-20.8 upgrade. Feature pushes do not duplicate PR runs. Historical Nx/Node fixtures can carry upstream advisories and are separate from the maintained-tooling audit.

## Releases

The repository manifest and ordinary packed candidates remain `private`. `dist/` contains compiled code and declarations, not an independent publishable package. Version `0.1.0` identifies the first unpublished candidate. Release tooling has its own locked installation in `tools/release`.

Releases use Conventional Commits and semantic-release after the initial publication. `.releaserc.json` uses the official commit analyzer, release notes, npm and GitHub plugins. The GitHub plugin uses its defaults, including release notifications, labels and failure issues. Only the approved release job receives the corresponding issue/PR/release write permissions. The npm plugin targets the verified package extracted into `release/`; breaking changes map to a minor release while the project stays on 0.x. Fixes increment patch and features increment minor. A stable 1.0 transition requires a reviewed policy change.

The first publication must be the explicitly approved `0.1.0` candidate. Recheck name availability, establish npm ownership and review the full validation results. The unclaimed name is not reserved. After the real first publication, tag its exact source commit `v0.1.0`; never create an unpublished baseline tag. The normal publishing job requires that tag in its ancestry before invoking semantic-release, whose default first release would otherwise be 1.0.0. This preparation does not publish or create tags.

The first release uses `bootstrap.yml` on `main`. Its default `publish: false` mode runs the full 27-case compatibility profile, stages the verified `0.1.0` candidate, and invokes `npm publish --dry-run --ignore-scripts`. It never creates a tag or release in validation mode. Run it with:

```sh
gh workflow run bootstrap.yml --ref main
```

The checkout and ordinary candidate remain private. Bootstrap staging removes `private` only from a separate copy of the tested package, uses standard `npm pack` without rebuilding, and records the final archive's SHA-256 and source commit. The prepared archive is shared with the publishing job rather than packed again there. No custom build, publishing wrapper or version-policy plugin is included.

Actual first publication requires explicit maintainer authorization, public source for provenance, an expected npm username in the `npm_user` input, and `publish: true`. Before any publishing job starts, bootstrap checks that the `npm` environment has required reviewers. Configure that environment for `main` with the maintainer as reviewer, then add a short-lived initial-publication write token as its `NPM_TOKEN` secret. Do not put the token in workflow inputs, source files or chat. The publishing job checks `npm whoami` against the requested username, publishes the prepared archive with provenance, and creates the real `v0.1.0` tag and GitHub release only after npm succeeds. No credentials are needed for the default validation run.

GitHub Free does not support protected environments for private repositories. Keep validation available during private preparation; once public visibility is explicitly approved, configure the protected `npm` environment before requesting publication. Bootstrap rejects a publishing request while the source is private or the reviewer protection is absent, instead of relying on an automatically created, unprotected environment.

If npm publication succeeds but GitHub release creation fails, do not republish or create an invented baseline. Verify the registry's `0.1.0` integrity against the recorded prepared archive and confirm the exact source commit, then recover only the missing tag/release through the maintainer's approved process. Revoke and remove the bootstrap token after successful first publication. Do not publish from a developer machine.

`release.yml` defaults to `dry_run: true` and `approved: false`. On `main` or a maintainer's `titan/*` branch, it runs full validation once, extracts the verified private candidate and invokes standard `semantic-release --dry-run`. The preview prints the proposed version and release notes in the job log. It has no npm credentials, OIDC or protected-environment secrets, and leaves both manifests private. Its short-lived GitHub token needs `contents: write` because semantic-release checks Git push permission even during a dry run; issue/PR write permissions remain exclusive to publication. Branch previews override only the preview's release-branch argument, without changing `.releaserc.json` or the publishing branch.

```sh
gh workflow run release.yml --ref main -f dry_run=true
```

Before the real `v0.1.0` baseline exists, the preview explicitly reports that semantic-release's default initial version is `1.0.0`. This is tooling validation, not the first-release plan: actual `0.1.0` publication still uses bootstrap. Do not invent a baseline tag to change the preview.

Later publication requires `dry_run: false`, `approved: true`, public source and `main`. The preview checks the real baseline and required environment reviewers before a publishing job can start. That job depends on full CI and the successful dry run, then enters the `npm` environment. It consumes the same verified archive without recompiling. Only that approved publishing job removes the candidate's private marker. The official npm plugin targets `release/`, updates version metadata and repacks the tested files. npm lifecycle scripts are disabled in that job to prevent rebuilding during publication. A dispatch input is not a substitute for environment protection; configure reviewers, allowed refs and required CI checks when public release is approved.

The default and release branch is `main`. Prepare changes on a separate `titan/*` branch and integrate reviewed work through the maintainer's approved process. Both maintained dependency audits must pass without exceptions; review [the dependency record](docs/dependencies.md). `pnpm test:tooling` loads configuration and tests commit analysis without invoking publication hooks.

Once the package exists, configure an [npm trusted publisher](https://docs.npmjs.com/trusted-publishers/) for owner `ciqol`, repository `nx-remote-cache`, workflow `release.yml` and environment `npm`. Configure required environment reviewers and allowed release refs where the GitHub plan supports them. These are separately authorized maintainer setup steps; the workflow does not change access controls. OIDC needs no npm token. A private repository can publish a public package, but npm provenance requires public source.

The remaining release setup is confirmation of npm publisher identity/ownership, protected-environment and bootstrap-token configuration, and approval of the exact `0.1.0` artifact. Public source visibility, working public vulnerability reporting and provenance must be settled before announcing the open-source release. Windows support and complete shared-lint-preset parity remain outside the current compatibility claim; neither is required for the documented Linux/macOS release.

The repository stays private unless the maintainer explicitly approves otherwise. When public visibility is approved, enable GitHub private vulnerability reporting and update SECURITY.md before public release. The reporting form cannot accept reports while the repository is private; see [GitHub's reporting requirements](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/report-privately).

## Packaging comparison

[Resenv's build script](https://github.com/ciqol/resenv/blob/main/scripts/build.mjs) builds dual-format facades, rebases package metadata and copies files into a separate publish root. That serves its multi-entry dual-format contract but is custom packaging too. This adapter has a CommonJS-only host and needs neither a bundler nor facade generation. Standard TypeScript emission and npm's `files` allowlist keep one manifest, preserve consumer document paths, and avoid asset copying or metadata rewriting. The clean-consumer checks protect entry points, generator paths, dependency boundaries and declarations.
