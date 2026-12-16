import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readJson } from 'nx/src/devkit-exports';
import { FsTree } from 'nx/src/generators/tree';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { initGenerator } from './generator';

describe('configure cleanup', () => {
  let root: string;
  let tree: FsTree;

  const setVersion = (version: string) => {
    writeFileSync(join(root, 'node_modules/nx/package.json'), JSON.stringify({ version }));
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'nx-remote-cache-migrate-'));
    mkdirSync(join(root, 'node_modules/nx'), { recursive: true });
    setVersion('20.8.4');
    tree = new FsTree(root, false);
    tree.write(
      'package.json',
      JSON.stringify({
        name: 'workspace',
        devDependencies: {
          nx: '20.8.4',
          'nx-remote-cache': '0.1.0',
          other: '1.0.0',
        },
      }),
    );
    tree.write(
      'nx.json',
      JSON.stringify({
        useLegacyCache: true,
        tasksRunnerOptions: {
          default: {
            runner: 'nx-remote-cache',
            options: {
              cacheableOperations: ['build', 'test'],
              parallel: 4,
              cacheDirectory: '.cache/nx',
            },
          },
        },
        targetDefaults: {
          test: { cache: false, dependsOn: ['build'] },
          deploy: { cache: false },
        },
        namedInputs: { default: ['{projectRoot}/**/*'] },
      }),
    );
    tree.write('.env', 'NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN=private-token\n');
    tree.write('.env.example', 'NX_SELF_HOSTED_REMOTE_CACHE_SERVER=\n');
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it.each(['20.8.0', '20.8.4', '21.0.0', '21.6.4'])('migrates Nx %s while preserving targets, scheduling, and credentials', async (version) => {
    setVersion(version);
    const callback = await initGenerator(tree, { action: 'remove' });
    expect(typeof callback).toBe('function');
    expect(readJson(tree, 'nx.json')).toEqual({
      parallel: 4,
      cacheDirectory: '.cache/nx',
      targetDefaults: {
        build: { cache: true },
        test: { cache: false, dependsOn: ['build'] },
        deploy: { cache: false },
      },
      namedInputs: { default: ['{projectRoot}/**/*'] },
    });
    expect(readJson(tree, 'package.json')).toEqual({
      name: 'workspace',
      devDependencies: { nx: '20.8.4', other: '1.0.0' },
    });
    expect(tree.read('.env', 'utf8')).toBe('NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN=private-token\n');
    expect(tree.read('.env.example', 'utf8')).toBe('NX_SELF_HOSTED_REMOTE_CACHE_SERVER=\n');
  });

  it('preserves explicit native scheduling and removes both package identities from dependency sections', async () => {
    tree.write(
      'nx.json',
      JSON.stringify({
        ...readJson(tree, 'nx.json'),
        parallel: 8,
        cacheDirectory: 'custom-cache',
      }),
    );
    tree.write(
      'package.json',
      JSON.stringify({
        dependencies: { '@ciqol/nx-remote-cache': '0.0.1', runtime: '1.0.0' },
        devDependencies: { 'nx-remote-cache': '0.1.0', nx: '20.8.4' },
        optionalDependencies: { 'nx-remote-cache': '0.1.0' },
        peerDependencies: { '@ciqol/nx-remote-cache': '0.0.1' },
      }),
    );
    await initGenerator(tree, { action: 'remove', skipInstall: true });
    expect(readJson(tree, 'nx.json').parallel).toBe(8);
    expect(readJson(tree, 'nx.json').cacheDirectory).toBe('custom-cache');
    expect(readJson(tree, 'package.json')).toEqual({
      dependencies: { runtime: '1.0.0' },
      devDependencies: { nx: '20.8.4' },
      optionalDependencies: {},
      peerDependencies: {},
    });
  });

  it('removes named adapter runners and retains unrelated default runners', async () => {
    tree.write(
      'nx.json',
      JSON.stringify({
        useLegacyCache: true,
        tasksRunnerOptions: {
          default: {
            runner: 'nx/tasks-runners/default',
            options: { parallel: 3 },
          },
          remote: {
            runner: '@ciqol/nx-remote-cache',
            options: { cacheableOperations: ['lint'] },
          },
        },
      }),
    );
    await initGenerator(tree, { action: 'remove', skipInstall: true });
    expect(readJson(tree, 'nx.json')).toEqual({
      tasksRunnerOptions: {
        default: {
          runner: 'nx/tasks-runners/default',
          options: { parallel: 3 },
        },
      },
      targetDefaults: { lint: { cache: true } },
    });
  });

  it.each(['19.8.14', '20.7.2'])('rejects premature migration on Nx %s without changing any files', async (version) => {
    setVersion(version);
    const before = tree.listChanges();
    await expect(initGenerator(tree, { action: 'remove' })).rejects.toThrow(/20.8 or newer/u);
    expect(tree.listChanges()).toEqual(before);
  });

  it.each([
    { extends: './shared.json' },
    {
      tasksRunnerOptions: {
        default: { runner: 'other-cache' },
        remote: { runner: 'nx-remote-cache' },
      },
    },
    {
      nxCloudId: 'existing-cloud',
      tasksRunnerOptions: { default: { runner: 'nx-remote-cache' } },
    },
    {
      tasksRunnerOptions: {
        default: {
          runner: 'nx-remote-cache',
          options: { server: 'https://cache.example.test' },
        },
      },
    },
    {
      tasksRunnerOptions: {
        default: {
          runner: 'nx-remote-cache',
          options: { cacheableOperations: 'build' },
        },
      },
    },
    {
      tasksRunnerOptions: {
        remote: { runner: 'nx-remote-cache', options: { parallel: 3 } },
      },
    },
  ])('rejects configuration requiring manual review before any writes', async (nxJson) => {
    tree.write('nx.json', JSON.stringify(nxJson));
    const before = tree.listChanges();
    await expect(initGenerator(tree, { action: 'remove' })).rejects.toThrow();
    expect(tree.listChanges()).toEqual(before);
  });

  it('is idempotent and tolerates runner configuration already removed by Nx', async () => {
    tree.write('nx.json', JSON.stringify({ targetDefaults: { build: { cache: true } } }));
    await initGenerator(tree, { action: 'remove', skipInstall: true });
    const before = tree.listChanges();
    expect(await initGenerator(tree, { action: 'remove' })).toBeUndefined();
    expect(tree.listChanges()).toEqual(before);
  });

  it('preserves newer conditional target defaults for manual migration', async () => {
    setVersion('23.3.0');
    tree.write(
      'nx.json',
      JSON.stringify({
        ...readJson(tree, 'nx.json'),
        targetDefaults: { build: [{ projects: ['app'], cache: false }] },
      }),
    );
    const before = tree.listChanges();
    await expect(initGenerator(tree)).rejects.toThrow(/conditional target defaults/u);
    expect(tree.listChanges()).toEqual(before);
  });

  it.each(['21.0.0-beta.8', '21.0.0', '21.6.4', '23.3.0', '24.1.1'])(
    'automatically cleans up on Nx %s when the adapter is no longer supported',
    async (version) => {
      setVersion(version);
      const callback = await initGenerator(tree);
      expect(typeof callback).toBe('function');
      expect(readJson(tree, 'nx.json')).not.toHaveProperty('tasksRunnerOptions');
      expect(readJson(tree, 'package.json').devDependencies).not.toHaveProperty('nx-remote-cache');
    },
  );
  it.each([
    { nxCloudId: 'existing-cloud' },
    {
      useLegacyCache: true,
      tasksRunnerOptions: { default: { runner: 'other-cache' } },
    },
  ])('removes an unused adapter without changing another cache provider', async (nxJson) => {
    setVersion('21.0.0');
    const original = JSON.stringify(nxJson);
    tree.write('nx.json', original);
    await initGenerator(tree, { skipInstall: true });
    expect(tree.read('nx.json', 'utf8')).toBe(original);
    expect(readJson(tree, 'package.json').devDependencies).not.toHaveProperty('nx-remote-cache');
  });
});
