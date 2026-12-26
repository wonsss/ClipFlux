// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BrowserMessageSchema } from '@local-downloader/protocol';
import { ThumbnailInjector } from '../src/features/downloader/thumbnail-injector';

const sendMessage = vi.fn<(message: unknown) => Promise<unknown>>((message) => Promise.resolve(
  (message as { type?: string }).type === 'get_download_history' ? [] : { accepted: true },
));
let runtimeListener: ((message: unknown) => void) | undefined;

describe('ThumbnailInjector', () => {
  beforeEach(() => {
    document.body.innerHTML = `<ytd-rich-item-renderer><ytd-thumbnail><a id="thumbnail" href="https://www.youtube.com/watch?v=dQw4w9WgXcQ"></a></ytd-thumbnail><h3 id="video-title">A useful video</h3></ytd-rich-item-renderer>`;
    sendMessage.mockReset();
    sendMessage.mockImplementation((message) => Promise.resolve(
      (message as { type?: string }).type === 'get_download_history' ? [] : { accepted: true },
    ));
    runtimeListener = undefined;
    vi.stubGlobal('chrome', { runtime: { sendMessage, onMessage: { addListener: vi.fn((listener: (message: unknown) => void) => { runtimeListener = listener; }) } } });
  });

  it('adds video and audio actions exactly once', () => {
    const injector = new ThumbnailInjector(vi.fn());
    injector.inject({ enabled: true, showVideoButton: true, showAudioButton: true });
    injector.inject({ enabled: true, showVideoButton: true, showAudioButton: true });
    expect(document.querySelectorAll('[data-local-downloader-thumbnail-actions="true"]')).toHaveLength(1);
    expect(document.querySelectorAll('.ld-thumbnail-button')).toHaveLength(2);
  });

  it('honors visibility settings and sends a structured download', () => {
    const injector = new ThumbnailInjector(vi.fn());
    injector.inject({ enabled: true, showVideoButton: false, showAudioButton: true });
    const video = document.querySelector<HTMLButtonElement>('[data-kind="video"]');
    const audio = document.querySelector<HTMLButtonElement>('[data-kind="audio"]');
    expect(video?.hidden).toBe(true);
    audio?.click();
    const startMessage = sendMessage.mock.calls.find(([message]) => (message as { type?: string }).type === 'start_download')?.[0];
    const parsed = BrowserMessageSchema.parse(startMessage);
    expect(parsed).toMatchObject({ type: 'start_download', payload: { videoId: 'dQw4w9WgXcQ', kind: 'audio', displayTitle: 'A useful video' } });
  });

  it('rebinds the actions when YouTube reuses a card for another video', () => {
    const injector = new ThumbnailInjector(vi.fn());
    const settings = { enabled: true, showVideoButton: true, showAudioButton: true };
    injector.inject(settings);
    const link = document.querySelector<HTMLAnchorElement>('a#thumbnail');
    if (link === null) throw new Error('Missing thumbnail link');
    link.href = 'https://www.youtube.com/watch?v=aqz-KE-bpKQ';
    injector.inject(settings);
    const title = document.querySelector('h3');
    if (title !== null) title.textContent = 'Another video';

    expect(document.querySelectorAll('.ld-thumbnail-button')).toHaveLength(2);
    document.querySelector<HTMLButtonElement>('[data-kind="video"]')?.click();
    expect(sendMessage.mock.calls.at(-1)?.[0]).toMatchObject({
      type: 'start_download',
      payload: { videoId: 'aqz-KE-bpKQ', url: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ', displayTitle: 'Another video' },
    });
  });

  it('removes the actions when a reused card no longer shows a watch link', () => {
    const injector = new ThumbnailInjector(vi.fn());
    const settings = { enabled: true, showVideoButton: true, showAudioButton: true };
    injector.inject(settings);
    document.querySelector('a#thumbnail')?.setAttribute('href', 'https://www.youtube.com/shorts/aqz-KE-bpKQ');
    injector.inject(settings);
    expect(document.querySelector('.ld-thumbnail-actions')).toBeNull();
  });

  const taskId = '00000000-0000-4000-8000-000000000009';
  const settings = { enabled: true, showVideoButton: true, showAudioButton: true };
  const videoButton = () => document.querySelector<HTMLButtonElement>('[data-kind="video"]');
  const emit = (event: unknown) => runtimeListener?.({ type: 'native_event', event });
  const startCount = () => sendMessage.mock.calls.filter(([message]) => (message as { type?: string }).type === 'start_download').length;

  it('restores a running download from the background queue', async () => {
    sendMessage.mockImplementation((message) => Promise.resolve(
      (message as { type?: string }).type === 'get_download_queue'
        ? [{ taskId, videoId: 'dQw4w9WgXcQ', kind: 'video', status: 'downloading', progress: 40, createdAt: 1 }]
        : [],
    ));
    new ThumbnailInjector(vi.fn()).inject(settings);
    await vi.waitFor(() => expect(videoButton()?.dataset['state']).toBe('busy'));
    expect(videoButton()?.title).toBe('40% 다운로드 중');
    videoButton()?.click();
    expect(startCount()).toBe(0);
  });

  it('ignores clicks while processing and follows downloads started elsewhere', () => {
    new ThumbnailInjector(vi.fn()).inject(settings);
    emit({ type: 'download_started', taskId, kind: 'video', videoId: 'dQw4w9WgXcQ' });
    expect(videoButton()?.dataset['state']).toBe('busy');
    emit({ type: 'download_processing', taskId });
    videoButton()?.click();
    expect(videoButton()?.dataset['state']).toBe('processing');
    expect(startCount()).toBe(0);
  });

  it('attaches to the existing task instead of failing', async () => {
    sendMessage.mockImplementation((message) => Promise.resolve(
      (message as { type?: string }).type === 'start_download'
        ? { accepted: true, existing: { taskId, videoId: 'dQw4w9WgXcQ', kind: 'video', status: 'downloading', progress: 10, createdAt: 1 } }
        : [],
    ));
    new ThumbnailInjector(vi.fn()).inject(settings);
    videoButton()?.click();
    await vi.waitFor(() => expect(videoButton()?.title).toBe('10% 다운로드 중'));
    emit({ type: 'download_progress', taskId, percent: 55, downloadedBytes: 1, totalBytes: 2, speedBytesPerSecond: 1, etaSeconds: 1 });
    expect(videoButton()?.title).toBe('55% 다운로드 중');
  });

  it('asks for setup only in the tab that started a download', () => {
    const onSetupRequired = vi.fn();
    new ThumbnailInjector(onSetupRequired).inject(settings);
    emit({ type: 'error', code: 'NATIVE_UNAVAILABLE', message: 'x' });
    expect(onSetupRequired).not.toHaveBeenCalled();
    videoButton()?.click();
    emit({ type: 'error', code: 'NATIVE_UNAVAILABLE', message: 'x' });
    expect(onSetupRequired).toHaveBeenCalledOnce();
    expect(videoButton()?.dataset['state']).toBe('failed');
  });

  it('shows downloaded size when the total is unknown', () => {
    new ThumbnailInjector(vi.fn()).inject(settings);
    emit({ type: 'download_started', taskId, kind: 'video', videoId: 'dQw4w9WgXcQ' });
    emit({ type: 'download_progress', taskId, percent: null, downloadedBytes: 12_000_000, totalBytes: null, speedBytesPerSecond: 1, etaSeconds: null });
    expect(videoButton()?.title).toBe('12 MB 다운로드 중');
    expect(videoButton()?.dataset['indeterminate']).toBe('true');
  });

  it('shows a finished file in Finder, downloads again with Option, and recovers from a missing file', async () => {
    let missing = false;
    sendMessage.mockImplementation((message) => Promise.resolve(
      (message as { type?: string }).type === 'open_download' ? { ok: !missing, missing } : [],
    ));
    new ThumbnailInjector(vi.fn()).inject(settings);
    const complete = () => emit({ type: 'download_completed', taskId, kind: 'video', videoId: 'dQw4w9WgXcQ', finalFilePath: '/tmp/a.mp4', fileName: 'a.mp4' });
    complete();
    videoButton()?.click();
    expect(sendMessage.mock.calls.at(-1)?.[0]).toEqual({ type: 'open_download', videoId: 'dQw4w9WgXcQ', kind: 'video', reveal: true });
    expect(startCount()).toBe(0);
    videoButton()?.dispatchEvent(new MouseEvent('click', { altKey: true }));
    expect(startCount()).toBe(1);
    complete();
    missing = true;
    videoButton()?.click();
    await vi.waitFor(() => expect(videoButton()?.dataset['state']).toBe('failed'));
    videoButton()?.click();
    expect(startCount()).toBe(2);
  });

  it('returns to idle after a cancellation', () => {
    new ThumbnailInjector(vi.fn()).inject(settings);
    emit({ type: 'download_started', taskId, kind: 'video', videoId: 'dQw4w9WgXcQ' });
    emit({ type: 'download_failed', taskId, reason: 'Download cancelled' });
    expect(videoButton()?.dataset['state']).toBeUndefined();
    expect(videoButton()?.title).toBe('비디오 다운로드');
  });

  it('skips mix and playlist cards but keeps single videos opened from a list', () => {
    const card = (href: string, inner = '') => `<yt-lockup-view-model><a class="ytLockupViewModelContentImage" href="${href}">${inner}<yt-thumbnail-view-model></yt-thumbnail-view-model></a></yt-lockup-view-model>`;
    document.body.innerHTML = card('https://www.youtube.com/watch?v=aaaaaaaaaaa&list=RDaaaaaaaaaaa&start_radio=1')
      + card('https://www.youtube.com/watch?v=bbbbbbbbbbb&list=PLx', '<yt-collections-stack></yt-collections-stack>')
      + card('https://www.youtube.com/watch?v=ccccccccccc&list=PLx');
    new ThumbnailInjector(vi.fn()).inject(settings);
    expect([...document.querySelectorAll<HTMLElement>('.ld-thumbnail-actions')].map((node) => node.dataset['videoId'])).toEqual(['ccccccccccc']);
  });

  it('hides existing card actions and skips injection while disabled', () => {
    const injector = new ThumbnailInjector(vi.fn());
    injector.inject({ enabled: true, showVideoButton: true, showAudioButton: true });
    injector.inject({ enabled: false, showVideoButton: true, showAudioButton: true });

    expect(document.querySelector<HTMLElement>('[data-local-downloader-thumbnail-actions="true"]')?.hidden).toBe(true);

    document.body.insertAdjacentHTML('beforeend', '<ytd-rich-item-renderer><ytd-thumbnail><a id="thumbnail" href="https://www.youtube.com/watch?v=aqz-KE-bpKQ"></a></ytd-thumbnail></ytd-rich-item-renderer>');
    injector.inject({ enabled: false, showVideoButton: true, showAudioButton: true });
    expect(document.querySelectorAll('[data-local-downloader-thumbnail-actions="true"]')).toHaveLength(1);
  });

  it('marks previously downloaded video and audio independently', async () => {
    sendMessage.mockImplementation((message) => Promise.resolve(
      (message as { type?: string }).type === 'get_download_history'
        ? [{ videoId: 'dQw4w9WgXcQ', kind: 'video', completedAt: 10 }]
        : { accepted: true },
    ));
    const injector = new ThumbnailInjector(vi.fn());
    injector.inject({ enabled: true, showVideoButton: true, showAudioButton: true });

    await vi.waitFor(() => {
      expect(document.querySelector<HTMLButtonElement>('[data-kind="video"]')?.dataset['state']).toBe('complete');
    });
    expect(document.querySelector<HTMLButtonElement>('[data-kind="video"]')?.title).toBe('Finder에서 보기 · Option+클릭하면 다시 받기');
    expect(document.querySelector<HTMLButtonElement>('[data-kind="video"]')?.getAttribute('aria-label')).toContain('Finder에서 보기');
    expect(document.querySelector<HTMLButtonElement>('[data-kind="audio"]')?.dataset['state']).toBeUndefined();
  });

  it('updates every matching card when the same video completes elsewhere', () => {
    const injector = new ThumbnailInjector(vi.fn());
    injector.inject({ enabled: true, showVideoButton: true, showAudioButton: true });

    runtimeListener?.({
      type: 'native_event',
      event: {
        type: 'download_completed',
        taskId: '00000000-0000-4000-8000-000000000001',
        videoId: 'dQw4w9WgXcQ',
        kind: 'video',
        finalFilePath: '/tmp/video.mp4',
        fileName: 'video.mp4',
      },
    });

    expect(document.querySelector<HTMLButtonElement>('[data-kind="video"]')?.dataset['state']).toBe('complete');
    expect(document.querySelector<HTMLButtonElement>('[data-kind="audio"]')?.dataset['state']).toBeUndefined();
  });

  it('places current YouTube lockup card actions inside the thumbnail', () => {
    document.body.innerHTML = `
      <ytd-rich-item-renderer>
        <yt-lockup-view-model>
          <div class="ytLockupViewModelHost">
            <a class="ytLockupViewModelContentImage" href="https://www.youtube.com/watch?v=aqz-KE-bpKQ">
              <yt-thumbnail-view-model></yt-thumbnail-view-model>
            </a>
            <div class="ytLockupViewModelMetadata">
              <yt-lockup-metadata-view-model class="ytLockupMetadataViewModelHost">
                <h3><a class="ytLockupMetadataViewModelTitle">Big Buck Bunny</a></h3>
                <div><span>조회수 100만회</span><span> · 4년 전</span></div>
              </yt-lockup-metadata-view-model>
            </div>
          </div>
        </yt-lockup-view-model>
      </ytd-rich-item-renderer>`;

    const injector = new ThumbnailInjector(vi.fn());
    injector.inject({ enabled: true, showVideoButton: true, showAudioButton: true });

    const host = document.querySelector('yt-thumbnail-view-model');
    expect(host?.classList.contains('ld-thumbnail-host')).toBe(true);
    expect(host?.lastElementChild?.classList.contains('ld-thumbnail-actions')).toBe(true);
    expect(host?.querySelectorAll('.ld-thumbnail-button')).toHaveLength(2);
    expect(host?.querySelector<HTMLButtonElement>('[data-kind="video"]')?.getAttribute('aria-label'))
      .toBe('Big Buck Bunny 비디오 다운로드');
  });

  it('places home-feed actions in the thumbnail rather than metadata', () => {
    document.body.innerHTML = `
      <ytd-rich-item-renderer>
        <ytd-thumbnail><a id="thumbnail" href="https://www.youtube.com/watch?v=aqz-KE-bpKQ"></a></ytd-thumbnail>
        <div class="ytLockupMetadataViewModelMetadata"><span>조회수 389만회</span><span> · 4년 전</span></div>
      </ytd-rich-item-renderer>`;

    const injector = new ThumbnailInjector(vi.fn());
    injector.inject({ enabled: true, showVideoButton: true, showAudioButton: true });

    const thumbnail = document.querySelector('ytd-thumbnail');
    const metadata = document.querySelector('.ytLockupMetadataViewModelMetadata');
    expect(thumbnail?.classList.contains('ld-thumbnail-host')).toBe(true);
    expect(thumbnail?.querySelectorAll('.ld-thumbnail-actions .ld-thumbnail-button')).toHaveLength(2);
    expect(metadata?.querySelector('.ld-thumbnail-actions')).toBeNull();
  });

  it('places sidebar recommendation actions in the thumbnail rather than the more menu', () => {
    document.body.innerHTML = `
      <ytd-watch-next-secondary-results-renderer>
        <ytd-compact-video-renderer>
          <ytd-thumbnail><a id="thumbnail" href="https://www.youtube.com/watch?v=aqz-KE-bpKQ"></a></ytd-thumbnail>
          <div id="menu"><button class="more">…</button></div>
        </ytd-compact-video-renderer>
      </ytd-watch-next-secondary-results-renderer>`;

    const injector = new ThumbnailInjector(vi.fn());
    injector.inject({ enabled: true, showVideoButton: true, showAudioButton: true });

    const thumbnail = document.querySelector('ytd-thumbnail');
    const menu = document.querySelector('#menu');
    expect(thumbnail?.classList.contains('ld-thumbnail-host')).toBe(true);
    expect(thumbnail?.querySelectorAll('.ld-thumbnail-actions .ld-thumbnail-button')).toHaveLength(2);
    expect(menu?.querySelector('.ld-thumbnail-actions')).toBeNull();
  });
});
