import { cwd, stderr, stdout } from 'node:process';
import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';

const requireRelease = createRequire(realpathSync(new URL('../tools/release/node_modules/semantic-release/package.json', import.meta.url)));

test('semantic-release loads standard plugins and analyzes pre-1.0 commits without publishing', async () => {
  const { getLogger, resolveConfig } = requireRelease('@semantic-release/core');
  const context = { cwd: cwd(), env: {}, logger: getLogger({ stdout, stderr }) };
  const { options, plugins } = await resolveConfig(context, { dryRun: true }, { buildPlugins: true });

  assert.deepEqual(options.branches, ['main']);
  assert.ok(options.plugins.includes('@semantic-release/release-notes-generator'));
  assert.ok(options.plugins.some((p) => Array.isArray(p) && p[0] === '@semantic-release/npm' && p[1].pkgRoot === 'release'));
  assert.ok(options.plugins.includes('@semantic-release/github'));
  assert.equal(typeof plugins.publish, 'function');

  for (const [message, expected] of [
    ['fix(deps): bump semver from 7.8.5 to 7.8.6 (#11)', 'patch'],
    ['chore(deps): refresh the lockfile', undefined],
    ['chore(deps-dev): bump the development-dependencies group with 5 updates', undefined],
    ['chore(deps-dev): bump semantic-release in /tools/release', undefined],
    ['ci(actions): bump actions/checkout from 6.1.0 to 7.0.1 (#7)', undefined],
    ['ci(release): enable trusted publishing', undefined],
    ['docs(release): explain trusted publishing', undefined],
    ['fix(cache): preserve output permissions', 'patch'],
    ['feat(cache): support another output form', 'minor'],
    ['feat(cache)!: change the wire contract\n\nBREAKING CHANGE: require a newer protocol', 'minor'],
  ]) {
    const releaseType = await plugins.analyzeCommits({ ...context, options, commits: [{ message }] });
    assert.equal(releaseType, expected, message);
  }
});
