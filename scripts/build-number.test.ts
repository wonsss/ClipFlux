import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MAX_BUILD_NUMBER, nextBuildNumber, takeBuildNumber } from './build-number';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { force: true, recursive: true })));
});

describe('nextBuildNumber', () => {
  it.each([undefined, '', 'abc', '-3', '1.5', '4 5'])('starts at 1 when the stored value is %j', (stored) => {
    expect(nextBuildNumber(stored)).toBe(1);
  });

  it('adds one to the stored number', () => {
    expect(nextBuildNumber('41\n')).toBe(42);
  });

  it('allows the Chrome limit and rejects anything above it', () => {
    expect(nextBuildNumber(String(MAX_BUILD_NUMBER - 1))).toBe(MAX_BUILD_NUMBER);
    expect(() => nextBuildNumber(String(MAX_BUILD_NUMBER))).toThrow('65535');
  });
});

describe('takeBuildNumber', () => {
  it('creates the file and increments it once per call', async () => {
    const root = await mkdtemp(join(tmpdir(), 'clipflux-build-number-'));
    temporaryDirectories.push(root);
    const path = join(root, '.build-number');

    expect(await takeBuildNumber(path)).toBe(1);
    expect(await takeBuildNumber(path)).toBe(2);
    expect(await readFile(path, 'utf8')).toBe('2\n');
  });
});
