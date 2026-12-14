# Repository guide

This repository contains nx-remote-cache, a small HTTP cache compatibility adapter. Read README.md and docs/design.md before changing behavior. Contributor instructions and release prerequisites live in CONTRIBUTING.md; consumer automation guidance lives in llms.txt.

## Architecture and boundaries

- src/runner.ts delegates scheduling and local caching to the consumer's Nx runner. Do not reimplement the scheduler.
- src/cache-client.ts owns bounded HTTP transfers/retries; src/archive.ts translates the native archive format and validates untrusted input.
- src/generators/init/ contains the standard init/configure generator. It configures Nx 15-20 and safely removes the adapter for native caching. There is no separate CLI or automatic migration hook.
- Nx 15-20 requires CommonJS entry points. Build configuration may use ESM; do not add an ESM distribution without verifying the actual host loader.
- Keep providers interchangeable. Never commit credentials or private integration infrastructure.

## Changes and verification

Use the pinned Node version from .nvmrc and the packageManager pin. Install root and tools/release with --frozen-lockfile --ignore-scripts. Run pnpm format:check, pnpm lint, pnpm typecheck, pnpm test, pnpm test:tooling, pnpm build and pnpm pack:check. Use pnpm audit --audit-level low for both maintained dependency trees. CONTRIBUTING.md describes packaged compatibility tests.

Import Node built-ins with node: specifiers and named imports from node:process. Static configuration uses JSON; executable configuration uses ESM. Follow the local Prettier/ESLint subset of ciqol/code-standards documented in CONTRIBUTING.md; do not install the shared packages yet. Prettier uses 160 columns. Preserve the source-only type-aware lint gate and separate compiler check. Use node:util debuglog('nx-remote-cache') for optional diagnostics. Never log configuration objects, credentials, authorization headers, artifact contents or server response bodies. Add meaningful regression coverage for observable behavior and unsafe input.

Follow the maintainer's TypeScript authoring profile. Name caught errors cause, overriding the profile's err preference for this repository. Put exported entry points before private helpers. Exported functions use declarations; private helpers use const arrows. Async generator helpers use const-bound generator expressions because generator arrows do not exist. Use named readonly options for long internal signatures, keep functions to at most three parameters, and brace control-flow bodies. Preserve Nx's runner/generator contracts and diagnostic messages when applying style changes.

The root and packed candidate manifests stay private. Build the self-contained candidate in dist/ with a private consumer manifest. Do not publish, create release tags, or change repository visibility/permissions without explicit maintainer authorization. Keep commits focused and use Conventional Commits. Preserve unrelated work and follow the user's worktree, account and Git identity rules.

## Documentation and distribution

README.md is shared consumer documentation for GitHub and npm. Ship runtime code/types, generator metadata/schema, README, LICENSE, SECURITY.md, llms.txt and consumer security/troubleshooting docs. Keep this guide, tests, workflows, tooling, compatibility evidence, dependency records and release procedures in the repository only. Use tools/package.mjs to stage consumer files and package-relative entry points in dist/. Pack from dist/. TypeScript emits CommonJS and declarations directly. Verify package contents, clean-consumer loading and types with pnpm pack:check.
