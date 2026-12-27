import { readFile, writeFile } from 'node:fs/promises';

// Chrome allows at most 65535 in each part of a manifest version.
export const MAX_BUILD_NUMBER = 65_535;

export function nextBuildNumber(stored: string | undefined): number {
  const value = stored?.trim() ?? '';
  const next = /^\d+$/.test(value) ? Number(value) + 1 : 1;
  if (next > MAX_BUILD_NUMBER) {
    throw new Error(`Build number exceeds Chrome's limit of ${MAX_BUILD_NUMBER}; raise the root package version and delete .build-number`);
  }
  return next;
}

export async function takeBuildNumber(path: string): Promise<number> {
  const stored = await readFile(path, 'utf8').catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  });
  const next = nextBuildNumber(stored);
  await writeFile(path, `${next}\n`);
  return next;
}
