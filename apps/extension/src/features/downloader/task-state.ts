import { DOWNLOAD_CANCELLED_REASON, type DownloadQueueTask, type DownloadStatus, type HelperMessage } from '@local-downloader/protocol';

/** Progress of one download as shown on the page buttons. A null percent means the total size is unknown. */
export type TaskState = {
  taskId: string;
  status: DownloadStatus;
  percent?: number | null;
  downloadedBytes?: number;
  position?: number;
  error?: string;
};
export type TaskEvent = Extract<HelperMessage, { taskId: string }>;

const ACTIVE = new Set<DownloadStatus>(['queued', 'downloading', 'processing']);

export function isActiveStatus(status: DownloadStatus | undefined): boolean {
  return status !== undefined && ACTIVE.has(status);
}

export function stateFromTask(task: DownloadQueueTask): TaskState {
  return {
    taskId: task.taskId,
    status: task.status,
    ...(task.progress === undefined ? {} : { percent: task.progress }),
    ...(task.downloadedBytes === undefined ? {} : { downloadedBytes: task.downloadedBytes }),
    ...(task.queuePosition === undefined ? {} : { position: task.queuePosition }),
    ...(task.error === undefined ? {} : { error: task.error }),
  };
}

export function stateFromEvent(event: TaskEvent): TaskState {
  const { taskId } = event;
  switch (event.type) {
    case 'download_queued': return { taskId, status: 'queued', position: event.position };
    case 'download_started': return { taskId, status: 'downloading', percent: 0 };
    case 'download_progress': return {
      taskId, status: 'downloading', percent: event.percent,
      ...(event.downloadedBytes === null ? {} : { downloadedBytes: event.downloadedBytes }),
    };
    case 'download_processing': return { taskId, status: 'processing' };
    case 'download_completed': return { taskId, status: 'completed' };
    case 'download_failed': return event.reason === DOWNLOAD_CANCELLED_REASON
      ? { taskId, status: 'cancelled' }
      : { taskId, status: 'failed', error: event.reason };
  }
}

export const MISSING_FILE_ERROR = '파일을 찾을 수 없습니다. 누르면 다시 받습니다';
export const OPEN_FILE_ERROR = '파일을 열 수 없습니다';

export function formatBytes(bytes: number): string {
  const megabytes = bytes / 1_000_000;
  return megabytes >= 1000 ? `${(megabytes / 1000).toFixed(1)} GB` : `${megabytes.toFixed(megabytes < 10 ? 1 : 0)} MB`;
}
