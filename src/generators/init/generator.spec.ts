import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readJson } from 'nx/src/devkit-exports';
import type { NxJsonConfiguration } from 'nx/src/devkit-exports';
import { FsTree } from 'nx/src/generators/tree';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { initGenerator } from './generator';

describe('initGenerator', () => {
  let root: string;
  let tree: FsTree;

  const setVersion = (version: string) => {
    writeFileSync(join(root, 'node_modules/nx/package.json'), JSON.stringify({ version }));
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'nx-remote-cache-init-'));
    mkdirSync(join(root, 'node_modules/nx'), { recursive: true });
    setVersion('20.7.2');
    tree = new FsTree(root, false);
    tree.write('nx.json', '{}');
    tree.write(
      'package.json',
      JSON.stringify({
        devDependencies: { nx: '20.7.2', 'nx-remote-cache': '0.1.0' },
      }),
    );
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it.each(['20.7.2', '20.8.0', '20.8.4'])('configures Nx %s and writes only empty environment settings', async (version) => {
    setVersion(version);
    await initGenerator(tree, { action: 'configure' });
    expect(readJson(tree, 'nx.json')).toEqual({
      useLegacyCache: true,
      tasksRunnerOptions: {
        default: {
          runner: 'nx-remote-cache',
          options: { cacheableOperations: ['build', 'test', 'lint'] },
        },
      },
    });
    expect(tree.read('.env.example', 'utf8')).toContain('NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN=\n');
    expect(tree.exists('.env')).toBe(false);
    expect(tree.exists('.env.local')).toBe(false);
  });

  it.each(['15.9.7', '16.10.0', '17.3.2', '18.3.5', '19.8.14'])('configures Nx %s without adding the Nx 20 flag', async (version) => {
    setVersion(version);
    await initGenerator(tree, { envFile: false });
    expect(readJson(tree, 'nx.json')).not.toHaveProperty('useLegacyCache');
    expect(tree.exists('.env.example')).toBe(false);
  });

  it('preserves named runners, options, target defaults, and existing templates', async () => {
    const original: NxJsonConfiguration = {
      targetDefaults: { deploy: { cache: false } },
      tasksRunnerOptions: {
        default: {
          runner: 'nx/tasks-runners/default',
          options: { cacheableOperations: ['build'], parallel: 3 },
        },
        another: { runner: 'another-runner', options: { custom: true } },
      },
    };
    tree.write('nx.json', JSON.stringify(original));
    tree.write('.env.example', '# Existing template\nEXISTING=value\n');
    tree.write('.env.local', 'EXISTING_SECRET=do-not-change\n');
    await initGenerator(tree);
    const updated = readJson<NxJsonConfiguration>(tree, 'nx.json');
    expect(updated.targetDefaults).toEqual(original.targetDefaults);
    expect(updated.tasksRunnerOptions?.another).toEqual(original.tasksRunnerOptions?.another);
    expect(updated.tasksRunnerOptions?.default.options).toEqual(original.tasksRunnerOptions?.default.options);
    expect(tree.read('.env.example', 'utf8')).toBe('# Existing template\nEXISTING=value\n');
    expect(tree.read('.env.local', 'utf8')).toBe('EXISTING_SECRET=do-not-change\n');
  });

  it('accepts the Nx 18 add compatibility option without editing dependencies', async () => {
    setVersion('18.3.5');
    const manifest = '{"devDependencies":{"nx":"18.3.5"}}';
    tree.write('package.json', manifest);
    await initGenerator(tree, { keepExistingVersions: true });
    expect(tree.read('package.json', 'utf8')).toBe(manifest);
    expect(readJson<NxJsonConfiguration>(tree, 'nx.json').tasksRunnerOptions?.default.runner).toBe('nx-remote-cache');
  });

  it('makes no further edits on a second run', async () => {
    await initGenerator(tree);
    const first = tree.listChanges().map((c) => [c.path, c.content?.toString()]);
    await initGenerator(tree);
    expect(tree.listChanges().map((c) => [c.path, c.content?.toString()])).toEqual(first);
  });

  it('migrates the previous scoped runner and keeps an intentional empty cacheable list', async () => {
    tree.write(
      'nx.json',
      JSON.stringify({
        tasksRunnerOptions: {
          default: {
            runner: '@ciqol/nx-remote-cache',
            options: { cacheableOperations: [] },
          },
        },
      }),
    );
    await initGenerator(tree);
    expect(readJson<NxJsonConfiguration>(tree, 'nx.json').tasksRunnerOptions?.default).toEqual({
      runner: 'nx-remote-cache',
      options: { cacheableOperations: [] },
    });
  });

  it.each([{ tasksRunnerOptions: { default: { runner: 'other-cache' } } }, { nxCloudId: 'existing-cloud-id' }, { nxCloudAccessToken: 'existing-cloud-token' }])(
    'requires explicit consent before replacing another cache',
    async (nxJson) => {
      const original = JSON.stringify(nxJson);
      tree.write('nx.json', original);
      await expect(initGenerator(tree)).rejects.toThrow(/--replaceRunner/u);
      expect(tree.read('nx.json', 'utf8')).toBe(original);
      expect(tree.exists('.env.example')).toBe(false);
    },
  );

  it('switches providers only when requested and removes obsolete Nx Cloud configuration', async () => {
    tree.write(
      'nx.json',
      JSON.stringify({
        nxCloudId: 'id',
        nxCloudAccessToken: 'token',
        nxCloudUrl: 'https://example.test',
        tasksRunnerOptions: {
          default: { runner: 'nx-cloud', options: { parallel: 2 } },
        },
      }),
    );
    await initGenerator(tree, { replaceRunner: true });
    const configured = readJson<NxJsonConfiguration>(tree, 'nx.json');
    expect(configured).not.toHaveProperty('nxCloudId');
    expect(configured).not.toHaveProperty('nxCloudAccessToken');
    expect(configured).not.toHaveProperty('nxCloudUrl');
    expect(configured.tasksRunnerOptions?.default.runner).toBe('nx-remote-cache');
    expect(configured.tasksRunnerOptions?.default.options.parallel).toBe(2);
  });

  it.each(['14.8.0', '21.0.0-beta.8', '21.0.0'])('leaves unsupported Nx %s untouched', async (version) => {
    setVersion(version);
    await expect(initGenerator(tree, { action: 'configure' })).rejects.toThrow(/unsupported|removed custom task runners/u);
    expect(tree.read('nx.json', 'utf8')).toBe('{}');
    expect(tree.exists('.env.example')).toBe(false);
  });

  it('leaves inherited configuration untouched', async () => {
    tree.write('nx.json', '{"extends":"./base.json"}');
    await expect(initGenerator(tree)).rejects.toThrow(/inherited settings/u);
    expect(tree.read('nx.json', 'utf8')).toBe('{"extends":"./base.json"}');
  });

  it('rejects an explicitly enabled database cache before writing files', async () => {
    setVersion('19.8.14');
    tree.write('nx.json', '{"enableDbCache":true}');
    await expect(initGenerator(tree)).rejects.toThrow(/database cache/u);
    expect(tree.read('nx.json', 'utf8')).toBe('{"enableDbCache":true}');
    expect(tree.exists('.env.example')).toBe(false);
  });
  it.each(['20.8.0', '20.8.4'])('requires an explicit choice on non-interactive Nx %s', async (version) => {
    setVersion(version);
    const before = tree.listChanges();
    await expect(initGenerator(tree)).rejects.toThrow(/--action=remove.*--action=configure/u);
    expect(tree.listChanges()).toEqual(before);
  });

  it('keeps native removal unavailable before Nx 20.8', async () => {
    const before = tree.listChanges();
    await expect(initGenerator(tree, { action: 'remove' })).rejects.toThrow(/Upgrade to Nx 20.8/u);
    expect(tree.listChanges()).toEqual(before);
  });
});
