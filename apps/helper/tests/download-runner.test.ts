import { chmod, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_HELPER_SETTINGS, type HelperMessage, type StartDownloadPayload } from '@local-downloader/protocol';
import { DownloadRegistry } from '../src/downloader/download-registry';
import { DownloadRunner } from '../src/downloader/download-runner';
import { createRuntimePaths } from '../src/runtime/paths';
import { RuntimeManager } from '../src/runtime/runtime-manager';

describe('DownloadRunner integration', () => {
  it('streams typed events from a fake yt-dlp executable', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'local-downloader-test-'));
    const paths = createRuntimePaths(directory);
    await mkdir(paths.runtimeDirectory, { recursive: true });
    await writeFile(paths.ytDlp, `#!${process.execPath}\nrequire('node:fs').writeFileSync('${directory}/video.mp4', 'fake video');\nprocess.stdout.write('LOCAL_DOWNLOADER_PROGRESS|25|100|NA|5|15\\n');\nprocess.stdout.write('LOCAL_DOWNLOADER_COMPLETE|${directory}/video.mp4\\n');\n`);
    await chmod(paths.ytDlp, 0o755);
    const runner = new DownloadRunner(new RuntimeManager(paths, false, []));
    const request: StartDownloadPayload = { taskId: '00000000-0000-4000-8000-000000000000', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', videoId: 'dQw4w9WgXcQ', kind: 'video' };
    const settings = structuredClone(DEFAULT_HELPER_SETTINGS);
    settings.output.baseDirectory = directory;
    const events: HelperMessage[] = [];
    await new Promise<void>((resolve, reject) => {
      void runner.start(request, settings, (event) => {
        events.push(event);
        if (event.type === 'download_completed') resolve();
        if (event.type === 'download_failed') reject(new Error(event.reason));
      }).catch(reject);
    });
    expect(events.map((event) => event.type)).toEqual(['download_queued', 'download_started', 'download_progress', 'download_processing', 'download_completed']);
  });

  it('queues beyond the concurrency limit and cancels a pending task', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'local-downloader-queue-test-'));
    const paths = createRuntimePaths(directory);
    await mkdir(paths.runtimeDirectory, { recursive: true });
    await writeFile(paths.ytDlp, `#!${process.execPath}\nsetTimeout(() => {\n  require('node:fs').writeFileSync('${directory}/video.mp4', 'fake video');\n  process.stdout.write('LOCAL_DOWNLOADER_COMPLETE|${directory}/video.mp4\\n');\n}, 80);\n`);
    await chmod(paths.ytDlp, 0o755);
    const runner = new DownloadRunner(new RuntimeManager(paths, false, []), 1);
    const settings = structuredClone(DEFAULT_HELPER_SETTINGS);
    settings.output.baseDirectory = directory;
    const first: StartDownloadPayload = { taskId: '00000000-0000-4000-8000-000000000001', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', videoId: 'dQw4w9WgXcQ', kind: 'video' };
    const second: StartDownloadPayload = { taskId: '00000000-0000-4000-8000-000000000002', url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa', videoId: 'aaaaaaaaaaa', kind: 'audio' };
    const firstEvents: HelperMessage[] = [];
    const secondEvents: HelperMessage[] = [];
    await runner.start(first, settings, (event) => firstEvents.push(event));
    await runner.start(second, settings, (event) => secondEvents.push(event));
    expect(runner.cancel(second.taskId)).toBe(true);
    await new Promise<void>((resolve, reject) => {
      const timer = setInterval(() => {
        if (firstEvents.some((event) => event.type === 'download_completed')) { clearInterval(timer); resolve(); }
      }, 10);
      setTimeout(() => { clearInterval(timer); reject(new Error('fake download timed out')); }, 2000);
    });
    expect(secondEvents.some((event) => event.type === 'download_started')).toBe(false);
    expect(secondEvents.at(-1)).toMatchObject({ type: 'download_failed', reason: 'Download cancelled' });
  });

  it('fails instead of finalizing a lone video stream when the audio stream fails', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'local-downloader-partial-test-'));
    const paths = createRuntimePaths(directory);
    await mkdir(paths.runtimeDirectory, { recursive: true });
    await writeFile(paths.ytDlp, `#!${process.execPath}
const fs = require('node:fs');
const output = process.argv[process.argv.indexOf('-o') + 1].replace('.%(ext)s', '');
fs.writeFileSync(output + '.info.json', JSON.stringify({ title: 'Song' }));
fs.writeFileSync(output + '.f137.mp4', 'video only');
process.stderr.write('ERROR: unable to download video data: HTTP Error 403: Forbidden\\n');
process.exitCode = 1;
`);
    await chmod(paths.ytDlp, 0o755);
    const saved = join(directory, 'Video', 'Song.mp4');
    await mkdir(join(directory, 'Video'));
    await writeFile(saved, 'good copy');
    const registry = new DownloadRegistry(join(paths.applicationSupport, 'downloads.json'));
    await registry.record('dQw4w9WgXcQ', 'video', 'Song.mp4');
    const runner = new DownloadRunner(new RuntimeManager(paths, false, []), 2, 20, registry);
    const settings = structuredClone(DEFAULT_HELPER_SETTINGS);
    settings.output.baseDirectory = directory;
    const request: StartDownloadPayload = { taskId: '00000000-0000-4000-8000-000000000003', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', videoId: 'dQw4w9WgXcQ', kind: 'video' };
    const last = await new Promise<HelperMessage>((resolve, reject) => {
      runner.start(request, settings, (event) => {
        if (event.type === 'download_completed' || event.type === 'download_failed') resolve(event);
      }).catch(reject);
    });
    expect(last.type).toBe('download_failed');
    expect(await readFile(saved, 'utf8')).toBe('good copy');
  });

  it('honours a cancellation that arrives before yt-dlp is spawned', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'local-downloader-early-cancel-test-'));
    const paths = createRuntimePaths(directory);
    await mkdir(paths.runtimeDirectory, { recursive: true });
    await writeFile(paths.ytDlp, `#!${process.execPath}\n`);
    await chmod(paths.ytDlp, 0o755);
    const runner = new DownloadRunner(new RuntimeManager(paths, false, []));
    const settings = structuredClone(DEFAULT_HELPER_SETTINGS);
    settings.output.baseDirectory = directory;
    const request: StartDownloadPayload = { taskId: '00000000-0000-4000-8000-000000000004', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', videoId: 'dQw4w9WgXcQ', kind: 'video' };
    const events: HelperMessage[] = [];
    await new Promise<void>((resolve, reject) => {
      runner.start(request, settings, (event) => {
        events.push(event);
        if (event.type === 'download_failed') resolve();
        if (event.type === 'download_completed') reject(new Error('Download was not cancelled'));
      }).catch(reject);
      expect(runner.cancel(request.taskId)).toBe(true);
    });
    expect(events.some((event) => event.type === 'download_started')).toBe(false);
    expect(events.at(-1)).toMatchObject({ reason: 'Download cancelled' });
  });
});
