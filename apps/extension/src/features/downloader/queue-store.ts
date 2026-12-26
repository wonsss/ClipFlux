import { DOWNLOAD_CANCELLED_REASON, type BrowserStartDownloadPayload, type DownloadKind, type DownloadQueueTask, type HelperMessage, type StartDownloadPayload } from '@local-downloader/protocol';

const TERMINAL = new Set<DownloadQueueTask['status']>(['completed', 'failed', 'cancelled']);

export class DownloadQueueStore {
  private readonly tasks = new Map<string, DownloadQueueTask>();

  public add(payload: BrowserStartDownloadPayload, now = Date.now()): StartDownloadPayload {
    const task: DownloadQueueTask = {
      taskId: payload.taskId,
      videoId: payload.videoId,
      kind: payload.kind,
      status: 'queued',
      createdAt: now,
      ...(payload.displayTitle === undefined ? {} : { title: payload.displayTitle }),
    };
    // Starting again replaces the finished row of the same download.
    for (const [taskId, previous] of this.tasks) {
      if (previous.videoId === payload.videoId && previous.kind === payload.kind && TERMINAL.has(previous.status)) this.tasks.delete(taskId);
    }
    this.tasks.set(payload.taskId, task);
    this.prune();
    return { taskId: payload.taskId, videoId: payload.videoId, kind: payload.kind, url: payload.url };
  }

  public apply(event: HelperMessage): void {
    if (!('taskId' in event)) return;
    const task = this.tasks.get(event.taskId);
    if (task === undefined) return;
    if (event.type === 'download_queued') this.tasks.set(event.taskId, { ...task, status: 'queued', queuePosition: event.position });
    if (event.type === 'download_started') this.tasks.set(event.taskId, withoutPosition({ ...task, status: 'downloading', progress: 0 }));
    if (event.type === 'download_progress') this.tasks.set(event.taskId, { ...task, status: 'downloading', progress: event.percent, ...(event.downloadedBytes === null ? {} : { downloadedBytes: event.downloadedBytes }) });
    if (event.type === 'download_processing') this.tasks.set(event.taskId, withoutPosition({ ...task, status: 'processing', progress: 100 }));
    if (event.type === 'download_completed') this.tasks.set(event.taskId, withoutPosition({
      ...task,
      status: 'completed',
      progress: 100,
      finalFilePath: event.finalFilePath,
      fileName: event.fileName,
    }));
    if (event.type === 'download_failed') this.tasks.set(event.taskId, withoutPosition(event.reason === DOWNLOAD_CANCELLED_REASON
      ? { ...task, status: 'cancelled' }
      : { ...task, status: 'failed', error: event.reason }));
  }

  public snapshot(): DownloadQueueTask[] {
    return [...this.tasks.values()].sort((a, b) => {
      const rank = (task: DownloadQueueTask): number => task.status === 'downloading' || task.status === 'processing' ? 0 : task.status === 'queued' ? 1 : 2;
      if (rank(a) !== rank(b)) return rank(a) - rank(b);
      if (a.status === 'queued' && b.status === 'queued') return (a.queuePosition ?? 999) - (b.queuePosition ?? 999);
      return b.createdAt - a.createdAt;
    });
  }

  public findActive(videoId: string, kind: DownloadKind): DownloadQueueTask | undefined {
    return [...this.tasks.values()].find((task) => task.videoId === videoId && task.kind === kind && !TERMINAL.has(task.status));
  }

  /** Active task ids with queued ones first, so cancelling in order never promotes a queued task. */
  public activeTaskIds(): string[] {
    return this.snapshot().filter((task) => !TERMINAL.has(task.status)).map((task) => task.taskId).reverse();
  }

  /** Fails every active task and returns how many there were. */
  public failActive(reason: string): number {
    let failed = 0;
    for (const [taskId, task] of this.tasks) {
      if (TERMINAL.has(task.status)) continue;
      this.tasks.set(taskId, withoutPosition({ ...task, status: 'failed', error: reason }));
      failed += 1;
    }
    return failed;
  }

  public title(taskId: string): string | undefined {
    return this.tasks.get(taskId)?.title;
  }

  private prune(): void {
    const completed = this.snapshot().filter((task) => TERMINAL.has(task.status));
    for (const task of completed.slice(12)) this.tasks.delete(task.taskId);
  }
}

function withoutPosition(task: DownloadQueueTask): DownloadQueueTask {
  const result = { ...task };
  delete result.queuePosition;
  return result;
}
