import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { env, execPath, stderr, stdout } from 'node:process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const suite = env.NX_CACHE_TEST_SUITE || 'historical';
const profile = env.NX_CACHE_TEST_PROFILE || 'routine';
const archive = env.NX_CACHE_TEST_ARCHIVE;
if (!archive || !['routine', 'full'].includes(profile)) {
  throw new Error('Set NX_CACHE_TEST_ARCHIVE to the candidate tarball and NX_CACHE_TEST_PROFILE to routine or full.');
}
const historical = ['15.9.7', '16.10.0', '17.3.2', '18.3.5', '19.8.14', '20.8.4'];
const cleanupVersions = ['22.7.12', '23.3.2', '24.1.1'];
const suites = {
  historical: [
    ...historical.map((version) => ['compatibility.mjs', version]),
    ...(profile === 'full'
      ? [...['20.1.4', '20.7.2', '20.8.0'].map((version) => ['compatibility.mjs', version]), ['compatibility.mjs', '20.8.4', '20.7.2']]
      : []),
  ],
  native: [
    ['native-interop.mjs'],
    ['configuration.mjs', '20.8.4', 'interactive'],
    ...['21.0.0', ...cleanupVersions].map((version) => ['configuration.mjs', version, 'automatic']),
    ...(profile === 'full'
      ? [
          ['configuration.mjs', '20.8.0', 'interactive'],
          ['configuration.mjs', '21.6.11', 'automatic'],
        ]
      : []),
  ],
  node18: ['15.9.7', '20.8.4'].map((version) => ['compatibility.mjs', version]),
  node20: [['compatibility.mjs', '20.8.4']],
  lts: cleanupVersions.map((version) => ['configuration.mjs', version, 'automatic']),
};
if (!Object.hasOwn(suites, suite)) {
  throw new Error(`Unknown compatibility suite '${suite}'.`);
}
for (const [script, version, mode] of suites[suite]) {
  const name = `${script}${version ? ` Nx ${version}` : ''}${mode ? ` ${mode}` : ''}`;
  test(name, { timeout: 8 * 60_000 }, async () => {
    const args = script === 'native-interop.mjs' ? [resolve(archive)] : [version, resolve(archive), ...(mode ? [mode] : [])];
    const result = await execute(execPath, [fileURLToPath(new URL(`./integration/${script}`, import.meta.url)), ...args], {
      env,
      timeout: 7 * 60_000,
      maxBuffer: 20 * 1024 * 1024,
    }).catch((cause) => {
      stdout.write(cause.stdout || '');
      stderr.write(cause.stderr || '');
      throw cause;
    });
    stdout.write(result.stdout);
    stderr.write(result.stderr);
  });
}
