import { BrowserMessageSchema, type HelperMessage, type StartDownloadResponse } from '@local-downloader/protocol';
import { getExtensionSettings } from '../lib/storage';
import { installerUrl } from '../lib/installer';
import { NativeClient } from '../lib/native-client';
import { DownloadQueueStore } from '../features/downloader/queue-store';
import { renderToolbarStatus, ToolbarStatus } from '../features/downloader/toolbar-status';
import { DownloadHistoryStore } from '../features/downloader/download-history';
import { FileActions } from '../features/downloader/file-actions';
import { notifyCompleted, parseNotificationId } from '../features/downloader/notifications';

export default defineBackground(() => {
  const native = new NativeClient();
  const queue = new DownloadQueueStore();
  const toolbar = new ToolbarStatus();
  const history = new DownloadHistoryStore();
  const files = new FileActions(history, (message) => native.send(message));
  let openPopups = 0;
  const refreshToolbar = (): void => { void renderToolbarStatus(toolbar.snapshot(queue.snapshot())).catch(() => undefined); };
  refreshToolbar();
  const broadcast = (event: HelperMessage): void => {
    if (event.type === 'error' && event.code === 'NATIVE_UNAVAILABLE') toolbar.addFailures(queue.failActive('Downloader Engine에 연결할 수 없습니다'));
    files.apply(event);
    queue.apply(event);
    toolbar.apply(event);
    if (openPopups > 0) toolbar.reset();
    if (event.type === 'download_completed') {
      const title = queue.title(event.taskId) ?? event.fileName;
      void history.record({ videoId: event.videoId, kind: event.kind, completedAt: Date.now(), title, filePath: event.finalFilePath }).catch(() => undefined);
      // The popup already shows the result while it is open.
      if (openPopups === 0) void getExtensionSettings().then((settings) => settings.notifyOnComplete ? notifyCompleted(event.videoId, event.kind, title) : undefined).catch(() => undefined);
    }
    refreshToolbar();
    void chrome.runtime.sendMessage({ type: 'native_event', event }).catch(() => undefined);
    void chrome.tabs.query({ url: 'https://www.youtube.com/*' }).then((tabs) => {
      for (const tab of tabs) if (tab.id !== undefined) void chrome.tabs.sendMessage(tab.id, { type: 'native_event', event }).catch(() => undefined);
    });
  };
  native.subscribe(broadcast);

  const revealFromNotification = (id: string): void => {
    const download = parseNotificationId(id);
    if (download === null) return;
    void chrome.notifications.clear(id);
    void files.run(download.videoId, download.kind, true);
  };
  chrome.notifications.onClicked.addListener(revealFromNotification);
  chrome.notifications.onButtonClicked.addListener(revealFromNotification);

  chrome.runtime.onMessage.addListener((raw: unknown, _sender, sendResponse) => {
    const parsed = BrowserMessageSchema.safeParse(raw);
    if (!parsed.success) return false;
    if (parsed.data.type === 'get_extension_settings') {
      void getExtensionSettings().then(sendResponse);
      return true;
    }
    if (parsed.data.type === 'start_download') {
      const existing = queue.findActive(parsed.data.payload.videoId, parsed.data.payload.kind);
      if (existing !== undefined) {
        sendResponse({ accepted: true, existing } satisfies StartDownloadResponse);
        return false;
      }
      native.send({ type: 'start_download', payload: queue.add(parsed.data.payload) });
      refreshToolbar();
      sendResponse({ accepted: true } satisfies StartDownloadResponse);
      return false;
    }
    if (parsed.data.type === 'get_download_queue') {
      sendResponse(queue.snapshot());
      return false;
    }
    if (parsed.data.type === 'get_download_history') {
      void history.snapshot().then(sendResponse);
      return true;
    }
    if (parsed.data.type === 'cancel_download') {
      native.send({ type: 'cancel_download', taskId: parsed.data.taskId });
      sendResponse({ accepted: true });
      return false;
    }
    if (parsed.data.type === 'cancel_all_downloads') {
      for (const taskId of queue.activeTaskIds()) native.send({ type: 'cancel_download', taskId });
      sendResponse({ accepted: true });
      return false;
    }
    if (parsed.data.type === 'open_setup') {
      // Web pages cannot open extension pages themselves; Chrome blocks the navigation.
      void chrome.tabs.create({ url: installerUrl() });
      sendResponse({ accepted: true });
      return false;
    }
    if (parsed.data.type === 'open_download') {
      void files.run(parsed.data.videoId, parsed.data.kind, parsed.data.reveal).then(sendResponse);
      return true;
    }
    return false;
  });

  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== 'popup-native' && port.name !== 'setup-native') return;
    if (port.name === 'popup-native') {
      openPopups += 1;
      port.onDisconnect.addListener(() => { openPopups -= 1; });
      toolbar.reset();
      refreshToolbar();
    }
    const unsubscribe = native.subscribe((event) => port.postMessage(event));
    port.onMessage.addListener((message: unknown) => {
      const request = message as { type?: string };
      if (request.type !== undefined) native.send(message as never);
    });
    port.onDisconnect.addListener(unsubscribe);
    native.connect();
  });
});
