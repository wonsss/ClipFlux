import { DownloadKindSchema, type DownloadKind } from '@local-downloader/protocol';

const PREFIX = 'download';

/** The id carries the download so a click still works after the service worker restarts. */
export function notificationId(videoId: string, kind: DownloadKind): string {
  return `${PREFIX}:${kind}:${videoId}`;
}

export function parseNotificationId(id: string): { videoId: string; kind: DownloadKind } | null {
  const [prefix, rawKind, videoId] = id.split(':');
  const kind = DownloadKindSchema.safeParse(rawKind);
  return prefix === PREFIX && kind.success && videoId !== undefined ? { videoId, kind: kind.data } : null;
}

export async function notifyCompleted(videoId: string, kind: DownloadKind, title: string): Promise<void> {
  await chrome.notifications.create(notificationId(videoId, kind), {
    type: 'basic',
    iconUrl: chrome.runtime.getURL('/icons/icon-128.png'),
    title: kind === 'video' ? '비디오 다운로드 완료' : '오디오 다운로드 완료',
    message: title,
    buttons: [{ title: 'Finder에서 보기' }],
  });
}
