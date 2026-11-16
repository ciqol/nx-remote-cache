import { execSync } from 'node:child_process';
import { detectPackageManager, getPackageManagerCommand, logger, readJson, updateJson } from 'nx/src/devkit-exports';
import type { GeneratorCallback, Tree } from 'nx/src/devkit-exports';
import { ConfigurationError } from '../../errors';
import type { WorkspaceNxJson } from '../../types';

export type RemoveAdapterOptions = {
  readonly version: string;
  readonly skipInstall?: boolean;
};

type WorkspacePackageJson = {
  readonly dependencies?: Record<string, string>;
  readonly devDependencies?: Record<string, string>;
  readonly optionalDependencies?: Record<string, string>;
  readonly peerDependencies?: Record<string, string>;
};

const PACKAGE_NAMES = new Set(['nx-remote-cache', '@ciqol/nx-remote-cache']);
const DEFAULT_RUNNERS = new Set(['nx/tasks-runners/default', '@nrwl/workspace/tasks-runners/default']);
const TRANSFERABLE_OPTIONS = new Set(['cacheableOperations', 'parallel', 'cacheDirectory']);
export function removeAdapter(tree: Tree, options: RemoveAdapterOptions): GeneratorCallback | void {
  const { version, skipInstall = false } = options;
  const nxJson = readJson<WorkspaceNxJson>(tree, 'nx.json');
  if (nxJson.extends) {
    throw new ConfigurationError('nx.json extends another configuration. Migrate the shared runner configuration manually before removing the adapter.');
  }
  const runners = nxJson.tasksRunnerOptions || {};
  const owned = Object.entries(runners).filter(([, r]) => PACKAGE_NAMES.has(r.runner || ''));
  const remaining = Object.fromEntries(Object.entries(runners).filter(([, r]) => !PACKAGE_NAMES.has(r.runner || '')));
  const hasOtherCache = Boolean(
    Object.values(remaining).some((r) => r.runner && !DEFAULT_RUNNERS.has(r.runner)) || nxJson.nxCloudId || nxJson.nxCloudAccessToken,
  );
  if (hasOtherCache && owned.length > 0) {
    throw new ConfigurationError('Another custom task runner or Nx Cloud is configured. Resolve that configuration before migrating to native HTTP caching.');
  }

  const configured = { ...nxJson };
  for (const [name, runner] of owned) {
    const runnerOptions = runner.options || {};
    const { cacheableOperations, parallel, cacheDirectory } = runnerOptions;
    const unsupported = Object.keys(runnerOptions).filter((o) => !TRANSFERABLE_OPTIONS.has(o));
    if (unsupported.length > 0) {
      throw new ConfigurationError(
        `Runner '${name}' has options without a native configuration equivalent: ${unsupported.join(', ')}. Move 'server' to NX_SELF_HOSTED_REMOTE_CACHE_SERVER and review other options before rerunning.`,
      );
    }
    if (cacheableOperations !== undefined && (!Array.isArray(cacheableOperations) || !cacheableOperations.every((o: unknown) => typeof o === 'string'))) {
      throw new ConfigurationError(`Runner '${name}' has an invalid cacheableOperations list. Review it before rerunning.`);
    }
    if (parallel !== undefined && (typeof parallel !== 'number' || !Number.isInteger(parallel) || parallel < 1)) {
      throw new ConfigurationError(`Runner '${name}' needs a positive numeric parallel setting for native caching. Review it before rerunning.`);
    }
    if (cacheDirectory !== undefined && (typeof cacheDirectory !== 'string' || !cacheDirectory)) {
      throw new ConfigurationError(`Runner '${name}' has an invalid cacheDirectory. Review it before rerunning.`);
    }
    for (const target of cacheableOperations || []) {
      const targetDefaults = configured.targetDefaults?.[target];
      if (Array.isArray(targetDefaults)) {
        throw new ConfigurationError(`Target '${target}' has conditional target defaults. Migrate its caching settings manually before rerunning.`);
      }
      configured.targetDefaults = {
        ...configured.targetDefaults,
        [target]: {
          ...targetDefaults,
          cache: targetDefaults?.cache ?? true,
        },
      };
    }
    if (name === 'default') {
      configured.parallel ??= parallel;
      configured.cacheDirectory ??= cacheDirectory;
    } else if (parallel !== undefined || cacheDirectory !== undefined) {
      throw new ConfigurationError(`Named runner '${name}' has scheduling or cache-directory options. Migrate them manually before rerunning.`);
    }
  }
  if (!hasOtherCache) {
    delete configured.useLegacyCache;
  }
  if (Object.keys(remaining).length > 0) {
    configured.tasksRunnerOptions = remaining;
  } else {
    delete configured.tasksRunnerOptions;
  }

  const manifest = readJson<WorkspacePackageJson>(tree, 'package.json');
  const updatedManifest = { ...manifest };
  for (const section of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'] as const) {
    if (!manifest[section]) {
      continue;
    }
    updatedManifest[section] = Object.fromEntries(Object.entries(manifest[section]).filter(([name]) => !PACKAGE_NAMES.has(name)));
  }
  const dependenciesChanged = JSON.stringify(manifest) !== JSON.stringify(updatedManifest);
  if (JSON.stringify(nxJson) !== JSON.stringify(configured)) {
    updateJson(tree, 'nx.json', () => configured);
  }
  if (dependenciesChanged) {
    updateJson(tree, 'package.json', () => updatedManifest);
  }
  logger.info(
    hasOtherCache
      ? `Nx '${version}' is using another cache provider. Removed the unused nx-remote-cache dependency and preserved the active cache configuration.`
      : `Nx '${version}' supports native HTTP caching. Removed nx-remote-cache and its runner configuration. Keep NX_SELF_HOSTED_REMOTE_CACHE_SERVER and NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN in your environment or CI secrets. Run nx reset before the next build.`,
  );
  if (dependenciesChanged && !skipInstall) {
    return () => {
      const packageManager = detectPackageManager(tree.root);
      const { install } = getPackageManagerCommand(packageManager, tree.root);
      execSync(install, { cwd: tree.root, stdio: 'inherit' });
    };
  }
}
