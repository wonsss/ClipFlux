import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { promisify } from 'node:util';

export type SystemFileOpener = (path: string) => Promise<void>;

const execFileAsync = promisify(execFile);

export class DownloadedFileMissingError extends Error {
  public constructor() { super('Downloaded file no longer exists'); }
}

export async function openDownloadedFile(path: string, systemOpen: SystemFileOpener = openWithDefaultApplication): Promise<void> {
  await assertDownloadedFile(path);
  await systemOpen(path);
}

export async function revealDownloadedFile(path: string, systemReveal: SystemFileOpener = revealInFinder): Promise<void> {
  await assertDownloadedFile(path);
  await systemReveal(path);
}

async function assertDownloadedFile(path: string): Promise<void> {
  if (!isAbsolute(path)) throw new Error('Downloaded file path must be absolute');
  const file = await stat(path).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) throw new DownloadedFileMissingError();
    throw error;
  });
  if (!file.isFile()) throw new DownloadedFileMissingError();
}

async function openWithDefaultApplication(path: string): Promise<void> {
  await execFileAsync('/usr/bin/open', ['--', path], { timeout: 15_000 });
}

async function revealInFinder(path: string): Promise<void> {
  await execFileAsync('/usr/bin/open', ['-R', path], { timeout: 15_000 });
}
