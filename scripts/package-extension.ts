import { readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { requireReleaseVersion, run } from './lib';

const root = resolve(import.meta.dir, '..');
const source = resolve(root, 'dist/chrome-extension');
const packageJson = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8')) as { version?: unknown };
const releaseVersion = requireReleaseVersion(packageJson.version);
const manifest = JSON.parse(await readFile(resolve(source, 'manifest.json'), 'utf8')) as { version?: unknown };
const version = manifest.version;
if (typeof version !== 'string' || !version.startsWith(`${releaseVersion}.`)) {
  throw new Error(`The built manifest version must start with ${releaseVersion}; run pnpm extension:build again`);
}
const output = resolve(root, `dist/ClipFlux-extension-${version}.zip`);

await rm(output, { force: true });
await run('/usr/bin/zip', ['-X', '-q', '-r', output, '.'], { cwd: source });
await run('/usr/bin/unzip', ['-t', output]);
console.log(`Created Chrome Web Store package ${output}`);
