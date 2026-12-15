import { cwd, env } from 'node:process';
import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const requireRelease = createRequire(realpathSync(new URL('../tools/release/node_modules/semantic-release/package.json', import.meta.url)));
test('semantic-release loads standard plugins and analyzes pre-1.0 commits without publishing', async () => {
  const { default: getConfig } = await import('../tools/release/node_modules/semantic-release/lib/get-config.js');
  const logger = { log() {}, success() {}, warn() {}, error() {} };
  const { options, plugins } = await getConfig({
    cwd: cwd(),
    env,
    logger,
  });
  assert.deepEqual(options.branches, ['main']);
  assert.ok(options.plugins.some((p) => Array.isArray(p) && p[0] === '@semantic-release/npm' && p[1].pkgRoot === 'release'));
  assert.ok(options.plugins.includes('@semantic-release/github'));
  assert.equal(typeof plugins.publish, 'function');
  const { analyzeCommits } = await import(pathToFileURL(requireRelease.resolve('@semantic-release/commit-analyzer')).href);
  const [, analyzerOptions] = options.plugins.find((plugin) => Array.isArray(plugin) && plugin[0] === '@semantic-release/commit-analyzer');
  for (const [message, expected] of [
    ['fix(deps): bump semver from 7.8.5 to 7.8.6 (#11)', 'patch'],
    ['chore(deps): refresh the lockfile', null],
    ['chore(deps-dev): bump the development-dependencies group with 5 updates', null],
    ['chore(deps-dev): bump semantic-release in /tools/release', null],
    ['ci(actions): bump actions/checkout from 6.1.0 to 7.0.1 (#7)', null],
    ['ci(release): enable trusted publishing', null],
    ['docs(release): explain trusted publishing', null],
    ['fix(cache): preserve output permissions', 'patch'],
    ['feat(cache): support another output form', 'minor'],
    ['feat(cache)!: change the wire contract\n\nBREAKING CHANGE: require a newer protocol', 'minor'],
  ]) {
    assert.equal(
      await analyzeCommits(analyzerOptions, {
        cwd: cwd(),
        env,
        logger,
        commits: [{ message }],
      }),
      expected,
    );
  }
});
