import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { env, execPath } from 'node:process';
import test from 'node:test';

const require = createRequire(import.meta.url);

test('the packed package exposes one CommonJS runner to require and import consumers with matching types', { timeout: 180_000 }, () => {
  const destination = mkdtempSync(join(tmpdir(), 'nx-package-'));
  try {
    const output = execFileSync('pnpm', ['--dir', 'dist', 'pack', '--pack-destination', destination], { encoding: 'utf8' });
    const tarball = output.trim().split(/\r?\n/u).at(-1);
    assert.ok(tarball, 'pnpm pack must report a tarball path');
    const entries = execFileSync('tar', ['-tzf', tarball], {
      encoding: 'utf8',
    })
      .trim()
      .split(/\r?\n/u);
    const expected = [
      'package/LICENSE',
      'package/README.md',
      'package/SECURITY.md',
      'package/archive.d.ts',
      'package/archive.js',
      'package/cache-client.d.ts',
      'package/cache-client.js',
      'package/config.d.ts',
      'package/config.js',
      'package/errors.d.ts',
      'package/errors.js',
      'package/generators/init/generator.d.ts',
      'package/generators/init/generator.js',
      'package/generators/init/remove-adapter.d.ts',
      'package/generators/init/remove-adapter.js',
      'package/index.cjs',
      'package/index.d.cts',
      'package/nx-compat.d.ts',
      'package/nx-compat.js',
      'package/runner.d.ts',
      'package/runner.js',
      'package/tar-reader.d.ts',
      'package/tar-reader.js',
      'package/tar-writer.d.ts',
      'package/tar-writer.js',
      'package/types.d.ts',
      'package/types.js',
      'package/docs/security.md',
      'package/docs/troubleshooting.md',
      'package/generators.json',
      'package/generators/init/schema.json',
      'package/llms.txt',
      'package/package.json',
    ];
    assert.deepEqual(entries.sort(), expected.sort());
    assert.deepEqual(
      execFileSync('tar', ['-xOf', tarball, 'package/SECURITY.md']),
      readFileSync('SECURITY.md'),
      'the package must ship the current security policy',
    );
    const source = JSON.parse(readFileSync('package.json', 'utf8'));
    const manifest = JSON.parse(
      execFileSync('tar', ['-xOf', tarball, 'package/package.json'], {
        encoding: 'utf8',
      }),
    );
    assert.equal(source.private, true);
    assert.equal(manifest.private, true);
    assert.equal(manifest.name, 'nx-remote-cache');
    assert.equal(manifest.type, 'commonjs');
    assert.equal(manifest.module, undefined);
    assert.equal(manifest.main, './index.cjs');
    assert.equal(manifest.types, './index.d.cts');
    assert.deepEqual(Object.keys(manifest.exports['.']), ['types', 'require', 'default']);
    assert.equal(manifest.version, source.version);
    assert.equal(manifest.author.name, 'titan-ron');
    assert.equal(manifest.generators, './generators.json');
    assert.equal(manifest['nx-migrations'], undefined);
    assert.equal(manifest.license, 'MIT');
    assert.equal(manifest.engines.node, '>=18');
    assert.equal(manifest.peerDependencies.nx, '>=15.0.0');
    assert.equal(manifest.repository.url, 'git+https://github.com/ciqol/nx-remote-cache.git');
    assert.deepEqual(manifest.dependencies, source.dependencies);
    assert.deepEqual(manifest.peerDependencies, source.peerDependencies);
    assert.deepEqual(manifest.exports['.'], { types: manifest.types, require: manifest.main, default: manifest.main });
    for (const field of ['scripts', 'devDependencies', 'packageManager', 'pnpm', 'overrides', 'publishConfig', 'files']) {
      assert.equal(Object.hasOwn(manifest, field), false, `Development field '${field}' in packed manifest`);
    }

    const consumer = join(destination, 'consumer');
    mkdirSync(consumer);
    writeFileSync(
      join(consumer, 'package.json'),
      JSON.stringify({
        name: 'package-consumer',
        private: true,
        packageManager: source.packageManager,
        dependencies: {
          'nx-remote-cache': `file:${tarball}`,
          nx: source.devDependencies.nx,
        },
      }),
    );
    execFileSync('pnpm', ['install', '--ignore-workspace', '--no-frozen-lockfile', '--ignore-scripts'], { cwd: consumer, encoding: 'utf8', timeout: 120_000 });
    const consumerRequire = createRequire(join(consumer, 'package.json'));
    assert.equal(typeof consumerRequire('nx-remote-cache'), 'function');
    assert.equal(consumerRequire('nx-remote-cache/generators.json').generators.init.factory, './generators/init/generator#initGenerator');
    assert.equal(consumerRequire('nx-remote-cache/package.json').version, source.version);
    const esmConsumer = join(consumer, 'consumer.mjs');
    writeFileSync(
      esmConsumer,
      "import assert from 'node:assert/strict';\n" +
        "import { createRequire } from 'node:module';\n" +
        "import runner from 'nx-remote-cache';\n" +
        'const require = createRequire(import.meta.url);\n' +
        "assert.equal(typeof runner, 'function');\n" +
        "assert.equal(runner, require('nx-remote-cache'));\n",
    );
    execFileSync(execPath, [esmConsumer], { cwd: consumer, encoding: 'utf8', timeout: 30_000 });
    const npmPackage = JSON.parse(
      execFileSync('npm', ['pack', '--dry-run', '--ignore-scripts', '--json'], {
        cwd: dirname(consumerRequire.resolve('nx-remote-cache/package.json')),
        env: {
          // pnpm injects npm_config_* keys that npm does not recognize.
          ...Object.fromEntries(Object.entries(env).filter(([key]) => !key.toLowerCase().startsWith('npm_config_'))),
          npm_config_cache: join(destination, 'npm-cache'),
        },
        encoding: 'utf8',
        timeout: 30_000,
      }),
    );
    assert.deepEqual(
      npmPackage[0].files.map(({ path }) => path).sort(),
      expected.map((path) => path.slice('package/'.length)).sort(),
      'npm must repack the same tested files without a build hook',
    );
    assert.equal(existsSync(join(consumer, 'node_modules', 'eslint')), false, 'Development tooling must not install for a consumer');
    writeFileSync(join(consumer, 'consumer.cts'), "import runner = require('nx-remote-cache');\nconst result: unknown = runner([], {});\nvoid result;\n");
    writeFileSync(join(consumer, 'consumer.mts'), "import runner from 'nx-remote-cache';\nconst result: unknown = runner([], {});\nvoid result;\n");
    execFileSync(
      execPath,
      [
        require.resolve('typescript/bin/tsc'),
        '--noEmit',
        '--strict',
        '--skipLibCheck',
        '--module',
        'Node16',
        '--moduleResolution',
        'Node16',
        join(consumer, 'consumer.cts'),
        join(consumer, 'consumer.mts'),
      ],
      { cwd: consumer, encoding: 'utf8', timeout: 30_000 },
    );
  } finally {
    rmSync(destination, { force: true, recursive: true });
  }
});
