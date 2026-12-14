import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const source = JSON.parse(readFileSync('package.json', 'utf8'));
const collection = JSON.parse(readFileSync('generators.json', 'utf8'));
const rebase = (path) => path.replace(/^\.\/dist\//u, './');
const writeJson = (name, value) => writeFileSync(join('dist', name), `${JSON.stringify(value, null, 2)}\n`);

const manifest = { private: true };
for (const field of [
  'name',
  'version',
  'description',
  'license',
  'author',
  'keywords',
  'repository',
  'homepage',
  'bugs',
  'engines',
  'type',
  'generators',
  'dependencies',
  'peerDependencies',
]) {
  manifest[field] = source[field];
}
manifest.main = rebase(source.main);
manifest.types = rebase(source.types);
manifest.exports = {
  ...source.exports,
  '.': Object.fromEntries(Object.entries(source.exports['.']).map(([condition, path]) => [condition, rebase(path)])),
};

for (const generator of Object.values(collection.generators)) {
  generator.factory = rebase(generator.factory);
}
for (const file of ['README.md', 'LICENSE', 'SECURITY.md', 'llms.txt', 'docs/security.md', 'docs/troubleshooting.md', 'generators/init/schema.json']) {
  const destination = join('dist', file);
  mkdirSync(dirname(destination), { recursive: true });
  copyFileSync(file, destination);
}
writeJson('generators.json', collection);
writeJson('package.json', manifest);
