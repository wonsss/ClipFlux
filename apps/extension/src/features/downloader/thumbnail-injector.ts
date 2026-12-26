import type { DownloadHistoryEntry, DownloadKind, DownloadQueueTask, ExtensionSettings, FileActionResponse, HelperMessage, StartDownloadResponse } from '@local-downloader/protocol';
import { currentVideoId, isMixUrl } from './page';
import { formatBytes, isActiveStatus, MISSING_FILE_ERROR, OPEN_FILE_ERROR, stateFromEvent, stateFromTask, type TaskState } from './task-state';
import { safeSendRuntimeMessage } from '../../lib/extension-context';

type ButtonSettings = Pick<ExtensionSettings, 'enabled' | 'showVideoButton' | 'showAudioButton'>;

const CARD_SELECTOR = [
  'ytd-rich-item-renderer',
  'ytd-video-renderer',
  'ytd-compact-video-renderer',
  'ytd-grid-video-renderer',
  'yt-lockup-view-model',
].join(',');
const THUMBNAIL_SELECTOR = [
  'a#thumbnail[href*="/watch?v="]',
  'a.yt-lockup-view-model__content-image[href*="/watch?v="]',
  'a.ytLockupViewModelContentImage[href*="/watch?v="]',
].join(',');
// Playlist and mix cards link to their first video; a button there would silently fetch only that one.
const COLLECTION_SELECTOR = 'yt-collection-thumbnail-view-model, yt-collections-stack';
const VIDEO_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="13" height="12" rx="2.5"/><path d="m16 10 5-3v10l-5-3"/></svg>';
const AUDIO_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18V6.5L19 4v11"/><path d="M9 15.5c-3.5-.7-5.5.6-5.5 2.4 0 1.5 1.5 2.5 3.4 2.1 1.3-.3 2.1-1.2 2.1-2.5m10-5c-3.5-.7-5.5.6-5.5 2.4 0 1.5 1.5 2.5 3.4 2.1 1.3-.3 2.1-1.2 2.1-2.5"/></svg>';
const CHECK_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.2 4.2L19 7"/></svg>';

export class ThumbnailInjector {
  /** Latest state per download key, so every card of a video, old or new, shows the same progress. */
  private readonly states = new Map<string, TaskState>();
  /** Downloads clicked in this tab; only these may raise the setup toast here. */
  private readonly startedHere = new Set<string>();
  private readonly buttonsByDownload = new Map<string, Set<HTMLButtonElement>>();
  private readonly downloaded = new Set<string>();

  public constructor(private readonly onSetupRequired: () => void) {
    try { chrome.runtime.onMessage.addListener((raw: unknown) => this.onNativeEvent(raw)); } catch { /* stale context */ }
    void safeSendRuntimeMessage<DownloadHistoryEntry[]>({ type: 'get_download_history' }).then((history) => {
      for (const entry of history) this.downloaded.add(this.downloadKey(entry.videoId, entry.kind));
      for (const [key, buttons] of this.buttonsByDownload) {
        if (this.downloaded.has(key)) for (const button of buttons) this.render(button);
      }
    }).catch(() => undefined);
    // A reload drops the button state, so pick up downloads that are still running.
    void safeSendRuntimeMessage<DownloadQueueTask[]>({ type: 'get_download_queue' }).then((queue) => {
      for (const task of queue) {
        const key = this.downloadKey(task.videoId, task.kind);
        if (isActiveStatus(task.status) && !this.states.has(key)) this.setState(key, stateFromTask(task));
      }
    }).catch(() => undefined);
  }

  public inject(settings: ButtonSettings, root: ParentNode = document): void {
    this.pruneDisconnectedButtons();
    if (!settings.enabled) {
      for (const actions of document.querySelectorAll<HTMLElement>('[data-local-downloader-thumbnail-actions="true"]')) actions.hidden = true;
      return;
    }
    for (const card of root.querySelectorAll<HTMLElement>(CARD_SELECTOR)) {
      const link = this.thumbnailLinkFor(card);
      const url = link === null ? null : new URL(link.href, window.location.origin).toString();
      const isCollection = url !== null && (isMixUrl(url) || card.querySelector(COLLECTION_SELECTOR) !== null);
      const videoId = url === null || isCollection ? null : currentVideoId(url);
      let existing = card.querySelector<HTMLElement>('[data-local-downloader-thumbnail-actions="true"]');
      // YouTube reuses card elements for other videos; actions bound to the old one must go.
      if (existing !== null && existing.dataset['videoId'] !== videoId) {
        existing.remove();
        existing = null;
      }
      if (link === null || videoId === null) continue;
      if (existing !== null) {
        existing.hidden = false;
        const host = this.thumbnailHostFor(link);
        if (host !== null && existing.parentElement !== host) {
          existing.className = 'ld-thumbnail-actions';
          host.classList.add('ld-thumbnail-host');
          host.append(existing);
        }
        this.applyVisibility(existing, settings);
        continue;
      }
      const actions = document.createElement('div');
      actions.dataset['localDownloaderThumbnailActions'] = 'true';
      actions.dataset['videoId'] = videoId;
      actions.className = 'ld-thumbnail-actions';
      actions.append(this.button('video', videoId, card), this.button('audio', videoId, card));
      const host = this.thumbnailHostFor(link);
      if (host === null) continue;
      host.classList.add('ld-thumbnail-host');
      host.append(actions);
      this.applyVisibility(actions, settings);
    }
  }

  private button(kind: DownloadKind, videoId: string, card: HTMLElement): HTMLButtonElement {
    const title = this.titleFor(card);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `ld-thumbnail-button ld-thumbnail-button--${kind}`;
    button.dataset['kind'] = kind;
    button.dataset['videoId'] = videoId;
    button.dataset['displayTitle'] = title;
    const key = this.downloadKey(videoId, kind);
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (isActiveStatus(this.states.get(key)?.status)) return;
      if (button.dataset['state'] === 'complete' && !event.altKey) { this.reveal(key, videoId, kind); return; }
      const taskId = crypto.randomUUID();
      this.startedHere.add(taskId);
      this.setState(key, { taskId, status: 'queued' });
      // The title may render after the link when a card is reused, so read it now.
      const displayTitle = this.titleFor(card);
      void safeSendRuntimeMessage<StartDownloadResponse | undefined>({
        type: 'start_download',
        payload: { taskId, videoId, kind, displayTitle, url: `https://www.youtube.com/watch?v=${videoId}` },
      }).then((response) => {
        const existing = response?.existing;
        if (existing === undefined) return;
        this.startedHere.delete(taskId);
        this.startedHere.add(existing.taskId);
        if (this.states.get(key)?.taskId === taskId) this.setState(key, stateFromTask(existing));
      }).catch(() => {
        this.startedHere.delete(taskId);
        this.onSetupRequired();
        this.setState(key, { taskId, status: 'failed', error: 'Downloader setup required' });
      });
    });
    const matchingButtons = this.buttonsByDownload.get(key) ?? new Set<HTMLButtonElement>();
    matchingButtons.add(button);
    this.buttonsByDownload.set(key, matchingButtons);
    this.render(button);
    return button;
  }

  private onNativeEvent(raw: unknown): void {
    const message = raw as { type?: string; event?: HelperMessage };
    if (message.type !== 'native_event' || message.event === undefined) return;
    const event = message.event;
    if (event.type === 'error' && event.code === 'NATIVE_UNAVAILABLE') {
      if (this.startedHere.size > 0) this.onSetupRequired();
      this.startedHere.clear();
      for (const [key, state] of this.states) {
        if (isActiveStatus(state.status)) this.setState(key, { taskId: state.taskId, status: 'failed', error: 'Downloader Engine에 연결할 수 없습니다' });
      }
      return;
    }
    if (!('taskId' in event)) return;
    if (event.type === 'download_completed' || event.type === 'download_failed') this.startedHere.delete(event.taskId);
    // Events that name the video also cover downloads started from the watch page or another tab.
    const key = 'videoId' in event
      ? this.downloadKey(event.videoId, event.kind)
      : [...this.states].find(([, state]) => state.taskId === event.taskId)?.[0];
    if (key === undefined) return;
    if (event.type === 'download_completed') this.downloaded.add(key);
    this.setState(key, stateFromEvent(event));
  }

  private reveal(key: string, videoId: string, kind: DownloadKind): void {
    void safeSendRuntimeMessage<FileActionResponse>({ type: 'open_download', videoId, kind, reveal: true }).then((response) => {
      if (response.ok) return;
      if (response.missing) this.downloaded.delete(key);
      this.setState(key, { taskId: '', status: response.missing ? 'failed' : 'completed', error: response.missing ? MISSING_FILE_ERROR : OPEN_FILE_ERROR });
    }).catch(() => undefined);
  }

  private setState(key: string, state: TaskState): void {
    this.states.set(key, state);
    for (const button of this.buttonsByDownload.get(key) ?? []) this.render(button);
  }

  private render(button: HTMLButtonElement): void {
    const kind = button.dataset['kind'] as DownloadKind;
    const key = this.downloadKey(button.dataset['videoId'] ?? '', kind);
    const state = this.states.get(key);
    const kindLabel = kind === 'video' ? '비디오' : '오디오';
    const displayTitle = button.dataset['displayTitle'] ?? 'YouTube 영상';
    const busy = isActiveStatus(state?.status);
    const failed = state?.status === 'failed';
    const complete = !busy && !failed && this.downloaded.has(key);
    const indeterminate = state?.status === 'downloading' && state.percent === null;

    if (busy) button.dataset['state'] = state?.status === 'processing' ? 'processing' : 'busy';
    else if (failed) button.dataset['state'] = 'failed';
    else if (complete) button.dataset['state'] = 'complete';
    else delete button.dataset['state'];
    const icon = complete ? CHECK_ICON : kind === 'video' ? VIDEO_ICON : AUDIO_ICON;
    // Progress arrives often; leave the icon alone unless it changes.
    if (button.dataset['icon'] !== (complete ? 'check' : kind)) {
      button.innerHTML = icon;
      button.dataset['icon'] = complete ? 'check' : kind;
    }
    button.title = state !== undefined && busy ? busyTitle(state)
      : failed ? state.error ?? '다운로드 실패'
        : complete ? state?.error ?? 'Finder에서 보기 · Option+클릭하면 다시 받기' : `${kindLabel} 다운로드`;
    button.setAttribute('aria-label', complete
      ? `${displayTitle} ${kindLabel} 다운로드됨. Finder에서 보기`
      : `${displayTitle} ${kindLabel} 다운로드`);
    if (busy) button.setAttribute('aria-busy', 'true');
    else button.removeAttribute('aria-busy');
    if (indeterminate) button.dataset['indeterminate'] = 'true';
    else delete button.dataset['indeterminate'];
    if (busy) button.style.setProperty('--ld-progress', state?.status === 'processing' ? '1' : `${(state?.percent ?? 0) / 100}`);
    else button.style.removeProperty('--ld-progress');
  }

  private downloadKey(videoId: string, kind: DownloadKind): string {
    return `${videoId}:${kind}`;
  }

  private pruneDisconnectedButtons(): void {
    for (const [key, buttons] of this.buttonsByDownload) {
      for (const button of buttons) if (!button.isConnected) buttons.delete(button);
      if (buttons.size === 0) this.buttonsByDownload.delete(key);
    }
  }

  private applyVisibility(actions: HTMLElement, settings: ButtonSettings): void {
    actions.hidden = !settings.enabled;
    const video = actions.querySelector<HTMLElement>('[data-kind="video"]');
    const audio = actions.querySelector<HTMLElement>('[data-kind="audio"]');
    if (video !== null) video.hidden = !settings.showVideoButton;
    if (audio !== null) audio.hidden = !settings.showAudioButton;
  }

  private thumbnailLinkFor(card: HTMLElement): HTMLAnchorElement | null {
    const thumbnail = card.querySelector<HTMLElement>('yt-thumbnail-view-model, ytd-thumbnail');
    const wrappingLink = thumbnail?.closest<HTMLAnchorElement>('a[href*="/watch?v="]');
    if (wrappingLink !== null && wrappingLink !== undefined) return wrappingLink;

    const nestedLink = thumbnail?.querySelector<HTMLAnchorElement>('a[href*="/watch?v="]');
    return nestedLink ?? card.querySelector<HTMLAnchorElement>(THUMBNAIL_SELECTOR);
  }

  private thumbnailHostFor(link: HTMLAnchorElement): HTMLElement | null {
    const nestedThumbnail = link.querySelector<HTMLElement>('ytd-thumbnail, yt-thumbnail-view-model');
    if (nestedThumbnail !== null) return nestedThumbnail;
    const ancestor = link.closest<HTMLElement>('ytd-thumbnail, yt-thumbnail-view-model');
    if (ancestor !== null) return ancestor;
    return link;
  }

  private titleFor(card: HTMLElement): string {
    const title = card.querySelector<HTMLElement>('#video-title, .yt-lockup-metadata-view-model__title, .ytLockupMetadataViewModelTitle, h3');
    return title?.textContent.trim() || 'YouTube 영상';
  }
}

function busyTitle(state: TaskState): string {
  if (state.status === 'processing') return '처리 중';
  if (state.status === 'queued') return state.position === undefined ? '대기 중' : `대기열 ${state.position}번째`;
  if (state.percent === null) return state.downloadedBytes === undefined ? '다운로드 중' : `${formatBytes(state.downloadedBytes)} 다운로드 중`;
  return `${Math.round(state.percent ?? 0)}% 다운로드 중`;
}
