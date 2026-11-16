import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { env, stdin, stdout } from 'node:process';
import { debuglog } from 'node:util';
import { logger, readJson, updateJson } from 'nx/src/devkit-exports';
import type { GeneratorCallback, Tree } from 'nx/src/devkit-exports';
import { combineOptionsForGenerator } from 'nx/src/utils/params';
import { gte, valid } from 'semver';
import { ConfigurationError } from '../../errors';
import { assertSupportedNx } from '../../nx-compat';
import type { WorkspaceNxJson } from '../../types';
import { removeAdapter } from './remove-adapter';

export type InitGeneratorOptions = {
  readonly action?: 'configure' | 'remove';
  readonly envFile?: boolean;
  readonly keepExistingVersions?: boolean;
  readonly replaceRunner?: boolean;
  readonly skipInstall?: boolean;
};

const PACKAGE_NAME = 'nx-remote-cache';
const debug = debuglog(PACKAGE_NAME);
const DEFAULT_RUNNERS = new Set([PACKAGE_NAME, '@ciqol/nx-remote-cache', 'nx/tasks-runners/default', '@nrwl/workspace/tasks-runners/default']);
const ENVIRONMENT_TEMPLATE = `# Nx Remote Cache: copy these settings into your local environment or CI secrets.
# This template is not loaded by Nx. Keep real credentials out of version control.
NX_SELF_HOSTED_REMOTE_CACHE_SERVER=
NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN=
`;

export async function initGenerator(tree: Tree, options: InitGeneratorOptions = {}): Promise<GeneratorCallback | void> {
  const { envFile = true, replaceRunner = false } = options;
  const requireFromWorkspace = createRequire(resolve(tree.root, 'package.json'));
  const nxPackage: unknown = requireFromWorkspace('nx/package.json');
  if (!nxPackage || typeof nxPackage !== 'object' || !('version' in nxPackage) || typeof nxPackage.version !== 'string' || !valid(nxPackage.version)) {
    throw new ConfigurationError('Could not determine the installed Nx version.');
  }

  const { version } = nxPackage;
  debug('configure Nx=%s action=%s', version, options.action || 'automatic');
  if (gte(version, '21.0.0-0')) {
    if (options.action === 'configure') {
      throw new ConfigurationError(
        `Nx '${version}' removed custom task runners and the legacy cache. Rerun configure without --action=configure to remove nx-remote-cache and use native HTTP caching.`,
      );
    }
    logger.info(`Nx '${version}' no longer supports this adapter's custom task runner or the legacy cache. Removing the package and any adapter settings.`);
    debug('removing the adapter for native caching');

    return removeAdapter(tree, { version, skipInstall: options.skipInstall });
  }
  if (gte(version, '20.8.0')) {
    const action = options.action || (await chooseAction(version));
    if (action === 'remove') {
      debug('removing the adapter for native caching');
      return removeAdapter(tree, { version, skipInstall: options.skipInstall });
    }
    logger.info(
      `Nx '${version}' has native HTTP caching. Keeping nx-remote-cache with useLegacyCache: true as requested. Custom task runners and the legacy cache are removed in Nx 21.`,
    );
  } else if (options.action === 'remove') {
    throw new ConfigurationError(`Nx '${version}' does not include native HTTP caching. Upgrade to Nx 20.8 or newer before choosing --action=remove.`);
  }
  const nxJson = readJson<WorkspaceNxJson>(tree, 'nx.json');
  if (nxJson.extends) {
    throw new ConfigurationError(
      'nx.json extends another configuration. Configure the runner in the shared configuration manually to preserve inherited settings.',
    );
  }

  const existing = nxJson.tasksRunnerOptions?.default;
  const usesNxCloud = Boolean(nxJson.nxCloudId || nxJson.nxCloudAccessToken);
  if (!replaceRunner && (usesNxCloud || (existing?.runner && !DEFAULT_RUNNERS.has(existing.runner)))) {
    throw new ConfigurationError('A different remote cache or task runner is configured. Review it before rerunning with --replaceRunner.');
  }

  const configured = {
    ...nxJson,
    ...(gte(version, '20.0.0') ? { useLegacyCache: true } : {}),
    tasksRunnerOptions: {
      ...nxJson.tasksRunnerOptions,
      default: {
        ...existing,
        runner: PACKAGE_NAME,
        options: {
          cacheableOperations: ['build', 'test', 'lint'],
          ...existing?.options,
        },
      },
    },
  };
  assertSupportedNx(version, configured);
  if (replaceRunner) {
    delete configured.nxCloudId;
    delete configured.nxCloudAccessToken;
    delete configured.nxCloudUrl;
  }

  if (JSON.stringify(nxJson) !== JSON.stringify(configured)) {
    updateJson(tree, 'nx.json', () => configured);
  }
  if (envFile && !tree.exists('.env.example')) {
    tree.write('.env.example', ENVIRONMENT_TEMPLATE);
  }

  logger.info(
    'Configured nx-remote-cache. Set NX_SELF_HOSTED_REMOTE_CACHE_SERVER and NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN in your environment or CI secrets. Existing environment files were preserved.',
  );
  debug('adapter configuration completed envTemplate=%s', envFile);
}

const chooseAction = async (version: string): Promise<'configure' | 'remove'> => {
  const isCI = Boolean(env.CI && !['0', 'false'].includes(env.CI));
  const interactive = env.NX_INTERACTIVE !== 'false' && !isCI && stdin.isTTY && stdout.isTTY;
  if (!interactive) {
    throw new ConfigurationError(
      `Nx '${version}' includes native HTTP caching. Choose --action=remove to remove nx-remote-cache and use native caching, or --action=configure to keep the adapter with useLegacyCache: true.`,
    );
  }
  const answer = await combineOptionsForGenerator(
    {},
    'nx-remote-cache',
    'init',
    { version: 2, projects: {} },
    {},
    {
      properties: {
        action: {
          type: 'string',
          'x-prompt': {
            message: `Nx '${version}' supports native HTTP caching. How should remote caching be configured?`,
            type: 'list',
            items: [
              {
                value: 'remove',
                label: 'Use native HTTP caching and remove nx-remote-cache (recommended)',
              },
              {
                value: 'configure',
                label: 'Keep nx-remote-cache with useLegacyCache: true (supported until Nx 21)',
              },
            ],
          },
        },
      },
      required: ['action'],
    },
    true,
    null,
    null,
  );
  if (answer.action !== 'configure' && answer.action !== 'remove') {
    throw new ConfigurationError('Choose whether to configure or remove nx-remote-cache.');
  }

  return answer.action;
};
