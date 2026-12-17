# Dependency review

Reviewed 2026-11-15. Maintainer: titan-ron.

## Runtime and generator

`semver` is the sole direct runtime dependency. Nx is a peer. The generator uses the installed Nx devkit exports instead of adding a potentially mismatched `@nx/devkit`. Development overrides and release tools are excluded from the distribution. The published requirements remain Node `>=18` and Nx `>=15`; the runner supports Nx 15 through 20, while the generator also cleans up newer workspaces.

## Archive handling

The adapter reads and writes the Nx gzip/tar cache format with Node 18 built-ins. Removing the direct `tar-stream@3.3.0` dependency makes this repository responsible for tar framing, checksums and extended headers. The archive security suite and two-way interoperability tests with native Nx cover that boundary. See the [wire format](design.md#captured-native-wire-format) and [extraction rules](security.md#extraction-rules).

Supporting historical Nx versions is not a security backport. Those temporary consumer installations deliberately use old versions and can have upstream advisories. Prefer patched Nx releases and native caching where possible. A clean tooling audit does not clear a consumer's Nx installation.

## Maintained tooling

The original October remediation removed 41 findings, including three critical findings. The November review found ten additional root findings. The December review replaced the vulnerable tar codec and refreshed cross-spawn and minimatch. CI runs `pnpm audit --audit-level low` against the root lockfile, which covers runtime, development and release dependencies.

| Component                                                                                     | Reviewed version | Scope and reason                                                                                                                                                                      |
| --------------------------------------------------------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Vitest](https://github.com/vitest-dev/vitest/releases/tag/v5.0.4)                            | 5.0.4            | Existing test runner; removes the old UI/mocker and Tinypool findings.                                                                                                                |
| [Vite](https://github.com/vitejs/vite/releases/tag/v8.3.4)                                    | 8.3.4            | Explicit supported Vitest peer, replacing the vulnerable older toolchain.                                                                                                             |
| [Nx](https://github.com/nrwl/nx/releases/tag/24.1.1)                                          | 24.1.1           | Development and cleanup tests use the current Nx devkit. The adapter still loads Nx from the consumer workspace.                                                                      |
| Node declarations                                                                             | 22.20.5          | Supported development types; does not raise the consumer Node requirement.                                                                                                            |
| [Undici](https://github.com/nodejs/undici/releases/tag/v7.30.1)                               | 7.30.1           | Nx 24.1.1 pins this version directly. The Nx 23 override has been removed.                                                                                                            |
| [minimatch](https://github.com/isaacs/minimatch/releases/tag/v11.0.13)                        | 11.0.13          | The override applies only to Nx 24.1.1 and replaces its [affected 11.0.8 pin](https://github.com/advisories/GHSA-3924-r96c-gp9w). Remove the override when Nx pins a patched version. |
| [cross-spawn](https://github.com/moxystudio/node-cross-spawn/releases/tag/v7.1.2)             | 7.1.2            | The root lockfile resolves the security fixes and Windows batch-file follow-up within the parents' existing 7.x ranges.                                                               |
| [semver](https://github.com/npm/node-semver/releases/tag/v7.8.6)                              | 7.8.6            | Nx 24.1.1 already pins the [patched version](https://github.com/advisories/GHSA-rfgr-cjwv-66j6). The root project and release tools also resolve this version.                        |
| [semantic-release](https://github.com/semantic-release/semantic-release/releases/tag/v26.0.2) | 26.0.2           | Root development dependency. Version 26 requires Node 26.13 or newer and ships the release engine in `@semantic-release/core`.                                                        |

These updates retain their canonical upstream owners and registry integrity entries. The existing Vitest, Vite, Nx, Undici, and semantic-release artifacts were reviewed for registry signatures/provenance and MIT licensing. Minimatch and its new `@isaacs/nonrecursive-glob-match` implementation use the permissive BlueOak-1.0.0 license. On December 16, 2026, titan-ron approved Nx 24.1.1 and the scoped minimatch 11.0.13 override. Both npm tarballs matched the SHA-512 hashes in the lockfile. The override stays out of the published package. No new install hook, network permission, or publication credential is introduced. Installs of these tools disable lifecycle scripts, including Nx's existing postinstall hook.

The [Vitest migration guide](https://vitest.dev/guide/migration/) was reviewed. This project uses the standard assertion/test hooks and an ESM configuration, without UI, API, or browser mode. The unused Rollup TypeScript plugin was removed earlier; the final build now uses only the existing compiler. Rollup and its package-assets hook were removed after comparing resenv's custom build pipeline. No replacement packaging dependency was added.

Development builds and tests use Node 26.13.1. The same package archive is consumed by real Nx workspaces on Node 18.20.8, 20.20.2, 22.23.5, 24.22.3 and 26.13.1, using the ranges documented in the compatibility contract. Newer Nx types support conditional `targetDefaults` arrays; cleanup stops for manual review rather than spreading an array into invalid configuration.

## Release tooling

On December 16, 2026, titan-ron approved Node 26.13.1, semantic-release 26.0.2 and the scoped semver override. Both semver and semantic-release retain their registry sources and licenses (ISC and MIT respectively). The root lockfile resolves semver 7.8.6 for release tooling within its declared ranges. It includes npm 12 and prerelease versions of the commit analyzer, release notes generator and npm plugin selected by semantic-release. The tooling test loads the configured plugins through the public `resolveConfig` export and checks release decisions without requesting credentials or publishing.

## Unmodified release dependencies

The [braces recursion advisory](https://github.com/advisories/GHSA-vfj7-8cjw-p6xm) was **withdrawn on October 23, 2026**. The former local patch, patch selector, and patch-specific recursion regressions have been removed. This is not an upstream fix claim: release tooling once again installs the unchanged upstream artifacts. Real configuration loading, commit-analysis checks and a direct full-tree audit remain. The former release-pattern test exercised unchanged upstream micromatch behavior and has been removed; CI audits the full tree. No advisory identifiers or severities are suppressed.

The repository and candidate manifests remain private. Only the release job requests a publishing identity through GitHub OIDC. It reuses the verified archive and requires the tag for the published 0.1.0 source commit before running semantic-release. Breaking changes increment the minor version during 0.x.

## Test coverage provider

On 2026-12-14, titan-ron approved [`@vitest/coverage-v8` 5.0.4](https://github.com/vitest-dev/vitest/tree/v5.0.4/packages/coverage-v8) as a development dependency matching Vitest 5.0.4. It maps V8 execution counts back to TypeScript and produces HTML, JSON and Cobertura reports. Raw Node counters lack that mapping for Vitest workers. The Istanbul provider would instrument source before execution. V8 uses the existing Node 24 runtime and test suite.

The [npm package](https://www.npmjs.com/package/@vitest/coverage-v8/v/5.0.4) had five maintainers and 72,714,200 downloads during December 7–13, 2026. The 5.0 series shipped six stable versions from September 3 through October 15. The upstream issue tracker was active in December. The tarball SHA-512 matched the npm provenance subject for the Vitest repository's publishing workflow. The registry metadata did not establish individual maintainer MFA settings.

The provider adds 11 transitive packages. All 12 additions declare MIT licenses and have no install lifecycle hooks. The frozen tree passed the low-severity audit. The provider uses the Node inspector in process, reads sources and writes local reports. The existing artifact action uploads those reports separately from the package. No publishing permission or external reporting service is needed.

Keep the provider and Vitest pinned together in the root lockfile. The maintainer reviews weekly Dependabot updates and CI audits. To remove the provider, switch verification back to `pnpm test`, remove the coverage steps and configuration, then remove the development dependency and its unused lockfile entries.

## GitHub Actions intake

The CI workflow references exact release tags. [actions.lock](../.github/workflows/actions.lock) pins those tags to the reviewed commits below. After an approved action change, run [`gh actions-lock`](https://github.com/github/gh-actions-lock) from the repository root, review the generated diff against this table and run `gh actions-lock --no-fix` to verify the workflow.

The artifact actions let CI build once and test the same bytes in every consumer. Alternatives considered were rebuilding in each job (the prior redundant cost), one long serial job (less failure isolation), and external artifact storage (unnecessary credentials/service). Official same-run artifacts fit the existing GitHub workflow and require no new service account.

| Action                                                                                                      | Release | Reviewed commit                            |
| ----------------------------------------------------------------------------------------------------------- | ------- | ------------------------------------------ |
| [actions/cache](https://github.com/actions/cache/releases/tag/v6.1.0)                                       | 6.1.0   | `55cc8345863c7cc4c66a329aec7e433d2d1c52a9` |
| [actions/checkout](https://github.com/actions/checkout/releases/tag/v7.0.1)                                 | 7.0.1   | `3d3c42e5aac5ba805825da76410c181273ba90b1` |
| [actions/dependency-review-action](https://github.com/actions/dependency-review-action/releases/tag/v5.0.1) | 5.0.1   | `bbc44d14a204704ccc493733616cd1e93a0321ec` |
| [actions/setup-node](https://github.com/actions/setup-node/releases/tag/v7.2.0)                             | 7.2.0   | `8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce` |
| [actions/upload-artifact](https://github.com/actions/upload-artifact/releases/tag/v7.0.2)                   | 7.0.2   | `cf430e030ddbb5b0abf93d22962f4752f3646cd9` |
| [actions/download-artifact](https://github.com/actions/download-artifact/releases/tag/v8.0.2)               | 8.0.2   | `9000827ccba6bdab643e8b6fd33ac0654aef8333` |

On December 15, 2026, titan-ron approved GitHub's MIT-licensed dependency review action. GitHub published v5.0.1 on November 17, 2026. The reviewed commit has a verified signature. The project had 942 stars, 197 forks and 61 contributors at review. Its [action manifest](https://github.com/actions/dependency-review-action/blob/bbc44d14a204704ccc493733616cd1e93a0321ec/action.yml) runs the bundled `dist/index.js` on Node 24 without a package install. The action compares dependency graph changes using `contents: read`. It covers pull request changes across supported manifests while the pnpm audit checks the full dependency tree. To retire it, remove the review step and regenerate the Actions lockfile.

GitHub maintains both artifact actions under the MIT license. At review, upload had 4,259 stars, 1,108 forks, and at least 45 contributors; download had 1,931 stars, 755 forks, and at least 35 contributors. Both artifact releases were published October 7, 2026. These figures support maintenance/adoption review, not a security guarantee.

The candidate artifact contains only the tarball and SHA-256 manifest. The separate coverage artifact contains test reports. Both exclude hidden files and use the repository’s default retention period. Downloads select a fixed name from the current run and reject digest mismatches; consumers also verify the SHA-256 manifest. No cross-repository token or arbitrary artifact URL is accepted. Checkout never persists credentials. Verification has read-only repository permissions, timeouts, frozen installs, and no publication credentials. Maintainer titan-ron owns the integration; Dependabot monitors action versions weekly. If these actions become unsuitable, the exit path is to run packaged consumers sequentially in the verification job without external storage.

CI installs the pinned pnpm through npm with lifecycle scripts disabled. Only `verify` caches `node_modules`. The key includes the runner OS and architecture plus a hash of `.nvmrc`, `package.json` and `pnpm-lock.yaml`. This covers the Node and pnpm versions, dependency declarations, overrides and resolved versions. Only an exact hit skips the frozen install. The release job always installs from the frozen root lockfile on its own runner.

## Standard lint configuration update

Reviewed 2026-11-14 for the requested tooling simplification. ESLint 8 and 9 are [end-of-life](https://eslint.org/version-support/); ESLint 10.15.0 is the current maintained release. The [v10 migration guide](https://eslint.org/docs/latest/use/migrate-to-10.0.0) removes legacy eslintrc loading and raises the development Node minimum. Development already uses Node 24, independently of the distributed adapter. Use the [official TypeScript flat-config setup](https://typescript-eslint.io/getting-started/) in `eslint.config.mjs`; JSON remains appropriate for Prettier, TypeScript, generator metadata and semantic-release. No custom config loader or compatibility adapter is introduced.

The original linting setup needed a broad `minimatch@10` override. ESLint and TypeScript ESLint now accept minimatch 11.0.13 directly, so the Nx 24 migration removes that override.

| Component           | Exact version | Need and alternative                                                                                                                                                                                                                             | Evidence                                                                                                                                                                                 |
| ------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ESLint              | 10.15.0       | Update the existing unsupported linter to its maintained default configuration model. Keeping ESLint 8 just to retain JSON configuration would retain an unsupported major.                                                                      | Same canonical ESLint repository and MIT license; [release notes](https://eslint.org/blog/2026/11/eslint-v10.15.0-released/) and major migration reviewed.                               |
| `@eslint/js`        | 10.0.1        | Official recommended JavaScript rules; avoids copying/reimplementing ESLint's rule list. This component was already transitive under the old linter and now becomes a direct import.                                                             | OpenJS Foundation/eslintbot maintainers; 177,676,422 weekly downloads; released February 6, 2026. No runtime dependencies or install hooks.                                              |
| `typescript-eslint` | 8.72.2        | Official flat-config entry replacing separate direct parser/plugin declarations; retains those same upstream components transitively. Alternative: hand-assemble their parser/plugin/config exports. The documented entry reduces custom wiring. | Same existing TypeScript ESLint monorepo, two registry maintainers, 116,633,643 weekly downloads; released November 9, 2026; supports ESLint 10 and this project's TypeScript.           |
| `globals`           | 17.14.0       | Maintained Node globals data for standard flat config, replacing legacy `env.node`. Avoids maintaining a partial globals allowlist. The package was already transitive under the old linter.                                                     | Four registry maintainers, 316,555,621 weekly downloads; released November 1, 2026. No runtime dependencies; its upstream prepare script is not needed from the built registry artifact. |

All three newly direct entry points identify their canonical repositories in registry metadata. Their downloaded tarballs were checked against registry SHA-512 integrity; distributed license files are MIT, compatible with this repository. Registry signatures exist for all three; TypeScript ESLint also publishes a provenance attestation. Registry metadata does not expose maintainers' MFA settings, so that was not independently verified. Recent releases and broad adoption support the health assessment; no claim is made that download counts prove security.

These are development-only tools, run without lifecycle scripts and without publication credentials. They can read source files as part of linting; no additional network service is configured. Versions are exact and transitive integrity remains locked. Maintainer titan-ron owns updates through the existing Dependabot setup. Removal means removing lint imports and their declarations together; the fallback is to configure the existing parser/plugin directly, not restore an unsupported linter. This record accompanies the maintainer-requested migration; final project lint, types, tests and audits must pass before delivery.

The consumer matrix retains Node 24.22.3 alongside 22.23.5 and 26.13.1. Historical Node 18.20.8/20.20.2 remain isolated consumer fixtures, not maintained development runtimes. No runtime dependency or published engine range changes.

## Packaging dependency removal

Reviewed 2026-11-14. Removed the direct `rollup` dependency and its exclusive locked packages with the deleted configuration/hook. This CommonJS-only Node plugin does not need bundling: existing TypeScript emits JavaScript and `.d.cts`/`.d.ts` declarations, while the package manager's standard `files` allowlist assembles the archive from one manifest. No copy, manifest-generation or replacement build dependency was added. Runtime/peer dependencies remain external through normal Node resolution. Artifact checks now install the archive, verify a callable CommonJS entry and generator metadata, compile a clean declaration consumer, and confirm development tooling is not installed. Existing real-Nx consumer matrices remain mandatory.

## Lint compatibility dependency removal

Reviewed 2026-11-14. Removed `eslint-config-prettier` from this local lint subset at the maintainer's request. It disables stylistic conflicts rather than executing Prettier. Comparing resolved configurations showed that its only effect on the selected rules was disabling ESLint's `no-unexpected-multiline`; linting without it passed before removal. The project runs Prettier directly and checks both formatting and lint in CI. No substitute dependency or copied compatibility-rule list is added. Reassess this decision when shared presets are adopted; their own compatibility layer can be used then.
