import { cwd, env } from 'node:process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { gte, lt, valid } from 'semver';
import { ConfigurationError } from './errors';
import type { NxJsonLike, TasksRunner } from './types';

type NxPackageJson = {
  readonly version?: string;
};

type RunnerModule = {
  readonly default?: TasksRunner;
};

export function loadNx(): { defaultRunner: TasksRunner; version: string } {
  const requireFromWorkspace = workspaceRequire();
  let packageJson: NxPackageJson;
  let runnerModule: RunnerModule | TasksRunner;

  try {
    packageJson = requireFromWorkspace('nx/package.json') as NxPackageJson;
    runnerModule = requireFromWorkspace('nx/tasks-runners/default') as RunnerModule | TasksRunner;
  } catch (cause) {
    throw new ConfigurationError('Could not load the workspace Nx installation. Install nx-remote-cache next to nx.', { cause });
  }

  const version = packageJson.version;
  if (!version || !valid(version)) {
    throw new ConfigurationError('Could not determine the workspace Nx version.');
  }

  const defaultRunner = typeof runnerModule === 'function' ? runnerModule : runnerModule.default;
  if (typeof defaultRunner !== 'function') {
    throw new ConfigurationError('Nx did not expose its default tasks runner.');
  }

  return { defaultRunner, version };
}

export function assertSupportedNx(version: string, nxJson: NxJsonLike = {}): void {
  if (lt(version, '15.0.0')) {
    throw new ConfigurationError(`Nx ${version} is unsupported. nx-remote-cache requires Nx 15 or newer.`);
  }
  if (gte(version, '21.0.0-0')) {
    throw new ConfigurationError(
      `Nx ${version} is unsupported. Nx 21 removed custom task runners and useLegacyCache. Run nx generate nx-remote-cache:configure to remove the adapter and use native HTTP caching.`,
    );
  }
  if (gte(version, '20.0.0') && nxJson.useLegacyCache !== true) {
    throw new ConfigurationError(`Nx ${version} requires "useLegacyCache": true in nx.json when using this adapter.`);
  }
  if (gte(version, '19.0.0') && (nxJson.enableDbCache === true || env.NX_DB_CACHE === 'true')) {
    throw new ConfigurationError('The Nx database cache cannot invoke a custom RemoteCache v1 adapter. Disable enableDbCache/NX_DB_CACHE.');
  }
}

const workspaceRequire = (): NodeRequire => {
  return createRequire(resolve(cwd(), 'package.json'));
};
