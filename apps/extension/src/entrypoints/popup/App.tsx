import { useEffect, useRef, useState } from 'react';
import {
  DEFAULT_EXTENSION_SETTINGS, DEFAULT_HELPER_SETTINGS,
  type DownloadHistoryEntry, type DownloadKind, type DownloadQueueTask, type ExtensionSettings, type FileActionResponse, type HelperMessage, type HelperSettings, type RuntimeStatus,
} from '@local-downloader/protocol';
import { saveExtensionSettings, getExtensionSettings } from '../../lib/storage';
import { hasPublicInstaller, installerUrl } from '../../lib/installer';
import { formatBytes, isActiveStatus } from '../../features/downloader/task-state';
import { AudioDownloadIcon, CheckIcon, CloseIcon, FolderIcon, OpenFileIcon, RetryIcon, VideoDownloadIcon } from '../../features/downloader/icons';

const qualityOptions = [
  ['best-up-to-1080p', 'Best up to 1080p'], ['best', 'Best available'], ['2160p', '2160p'],
  ['1440p', '1440p'], ['1080p', '1080p'], ['720p', '720p'], ['480p', '480p'],
] as const;

const RECENT_LIMIT = 20;

type Download = { videoId: string; kind: DownloadKind; title?: string | undefined };
type FileError = { key: string; missing: boolean } | null;
const downloadKey = ({ videoId, kind }: Download): string => `${videoId}:${kind}`;

export function App() {
  const [settings, setSettings] = useState<HelperSettings>(structuredClone(DEFAULT_HELPER_SETTINGS));
  const [extensionSettings, setExtensionSettings] = useState<ExtensionSettings>(structuredClone(DEFAULT_EXTENSION_SETTINGS));
  const [health, setHealth] = useState<RuntimeStatus | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [notice, setNotice] = useState('');
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [queue, setQueue] = useState<DownloadQueueTask[]>([]);
  const [recent, setRecent] = useState<DownloadHistoryEntry[]>([]);
  const [fileError, setFileError] = useState<FileError>(null);
  const port = useRef<chrome.runtime.Port | null>(null);

  useEffect(() => {
    const refreshQueue = (): void => { void chrome.runtime.sendMessage({ type: 'get_download_queue' }).then((tasks: DownloadQueueTask[]) => setQueue(tasks)); };
    const refreshRecent = (): void => { void chrome.runtime.sendMessage({ type: 'get_download_history' }).then((entries: DownloadHistoryEntry[]) => setRecent(entries.filter((entry) => entry.filePath !== undefined).slice(0, RECENT_LIMIT))); };
    void getExtensionSettings().then(setExtensionSettings);
    refreshQueue();
    refreshRecent();
    const nativePort = chrome.runtime.connect({ name: 'popup-native' });
    port.current = nativePort;
    nativePort.onMessage.addListener((message: HelperMessage) => {
      if ('taskId' in message) refreshQueue();
      if (message.type === 'download_completed') refreshRecent();
      if (message.type === 'health_result') { setHealth(message.status); setUnavailable(!message.status.ready); }
      if (message.type === 'settings_result') setSettings(message.settings);
      if (message.type === 'update_status') { setUpdateAvailable(message.updateAvailable); setNotice(message.updated ? `yt-dlp updated to ${message.latestVersion ?? ''}` : message.updateAvailable ? `yt-dlp ${message.latestVersion ?? ''} is available` : 'yt-dlp is up to date'); }
      if (message.type === 'error') { if (message.code === 'NATIVE_UNAVAILABLE') setUnavailable(true); setNotice(message.message); }
    });
    nativePort.postMessage({ type: 'health_check' });
    nativePort.postMessage({ type: 'get_settings' });
    const browserListener = (message: unknown): void => { const value = message as { type?: string }; if (value.type === 'native_event') refreshQueue(); };
    chrome.runtime.onMessage.addListener(browserListener);
    return () => { chrome.runtime.onMessage.removeListener(browserListener); nativePort.disconnect(); port.current = null; };
  }, []);

  const openFile = (entry: DownloadHistoryEntry, reveal: boolean): void => {
    setFileError(null);
    void chrome.runtime.sendMessage({ type: 'open_download', videoId: entry.videoId, kind: entry.kind, reveal }).then((response: FileActionResponse) => {
      if (!response.ok) setFileError({ key: downloadKey(entry), missing: response.missing });
    });
  };
  const downloadAgain = (task: Download): void => {
    setFileError(null);
    void chrome.runtime.sendMessage({
      type: 'start_download',
      payload: {
        taskId: crypto.randomUUID(), videoId: task.videoId, kind: task.kind, url: `https://www.youtube.com/watch?v=${task.videoId}`,
        ...(task.title === undefined ? {} : { displayTitle: task.title }),
      },
    });
  };
  const save = (next: HelperSettings): void => { setSettings(next); port.current?.postMessage({ type: 'update_settings', settings: next }); };
  const updateExtension = (next: ExtensionSettings): void => { setExtensionSettings(next); void saveExtensionSettings(next); };
  const patch = (mutate: (next: HelperSettings) => void): void => { const next = structuredClone(settings); mutate(next); save(next); };

  if (unavailable) return <main className="popup setup"><h1>ClipFlux</h1><div className="setup-icon"><VideoDownloadIcon /></div><h2>다운로드 엔진을 설치해 주세요</h2><p>한 번만 설치하면 Video와 Audio를 바로 저장할 수 있습니다. 개발 도구나 터미널은 필요하지 않습니다.</p><a className="primary" href={installerUrl()} target="_blank" rel="noreferrer">{hasPublicInstaller() ? 'macOS용 엔진 다운로드' : '설치 안내 열기'}</a><button onClick={() => { setUnavailable(false); setHealth(null); port.current?.postMessage({ type: 'health_check' }); }}>설치 후 다시 확인</button><p className="setup-help">설치 파일을 열어 설치한 뒤 이 버튼을 누르세요.</p></main>;

  return <main className="popup">
    <header><div><h1>ClipFlux</h1><p className={health?.ready ? 'ready' : 'checking'}><span />{health === null ? 'Checking…' : health.ready ? 'Ready' : 'Setup incomplete'}</p></div></header>

    <Queue tasks={queue} onCancel={(taskId) => { void chrome.runtime.sendMessage({ type: 'cancel_download', taskId }); }} onCancelAll={() => { void chrome.runtime.sendMessage({ type: 'cancel_all_downloads' }); }} onDownloadAgain={downloadAgain} />

    {recent.length > 0 && <Recent entries={recent} onOpen={openFile} fileError={fileError} onDownloadAgain={downloadAgain} />}

    <section><h2>Video</h2><label>Default quality<select value={settings.video.quality} onChange={(event) => patch((next) => { next.video.quality = event.target.value as HelperSettings['video']['quality']; })}>{qualityOptions.map(([value, text]) => <option key={value} value={value}>{text}</option>)}</select></label><label>Container<select value={settings.video.container} onChange={() => undefined}><option value="mp4">MP4</option></select></label></section>

    <section><h2>Audio</h2><label>Format<select value={settings.audio.format} onChange={(event) => patch((next) => { next.audio.format = event.target.value as HelperSettings['audio']['format']; })}><option value="m4a">M4A</option><option value="mp3">MP3</option></select></label>{settings.audio.format === 'mp3' && <label>MP3 encoding bitrate<select value={settings.audio.mp3Bitrate} onChange={(event) => patch((next) => { next.audio.mp3Bitrate = Number(event.target.value) as 320 | 256 | 192; })}><option value="320">320 kbps</option><option value="256">256 kbps</option><option value="192">192 kbps</option></select><small>Output bitrate; it cannot improve the source quality.</small></label>}</section>

    <section><h2>Save location</h2><div className="path-row"><code title={settings.output.baseDirectory}>{settings.output.baseDirectory}</code><button onClick={() => port.current?.postMessage({ type: 'choose_download_directory' })}>Change…</button></div><Check label="Separate Video and Audio folders" checked={settings.output.separateFolders} onChange={(checked) => patch((next) => { next.output.separateFolders = checked; })} /></section>

    <section><h2>Downloader</h2><div className="engine"><strong>Downloader Engine</strong><span className={health?.ready ? 'ready' : 'checking'}><i />{health?.ready ? 'Ready' : 'Not ready'}</span></div><details><summary>Details</summary><Runtime label="yt-dlp" component={health?.ytDlp} /><Runtime label="FFmpeg" component={health?.ffmpeg} /><Runtime label="FFprobe" component={health?.ffprobe} /><Runtime label="JS Runtime" component={health?.deno} /><Runtime label="Helper" component={health?.helper} /><Check label="Automatic yt-dlp updates" checked={settings.updates.automaticYtDlp} onChange={(checked) => patch((next) => { next.updates.automaticYtDlp = checked; })} /></details><button className="wide" onClick={() => port.current?.postMessage({ type: updateAvailable ? 'update_ytdlp' : 'check_for_updates' })}>{updateAvailable ? 'Update yt-dlp' : 'Check for updates'}</button>{notice !== '' && <p className="notice">{notice}</p>}</section>

    <section><h2>Notifications</h2><Check label="다운로드가 끝나면 알림 보내기" checked={extensionSettings.notifyOnComplete} onChange={(checked) => updateExtension({ ...extensionSettings, notifyOnComplete: checked })} /></section>

    <section className="toggles"><div className="extension-toggle"><div><h2>YouTube 다운로드 버튼</h2><p>{extensionSettings.enabled ? 'YouTube 페이지와 카드에 버튼을 표시합니다.' : 'YouTube에 ClipFlux 다운로드 버튼을 표시하지 않습니다.'}</p></div><Switch checked={extensionSettings.enabled} onChange={(enabled) => updateExtension({ ...extensionSettings, enabled })} /></div><div className={extensionSettings.enabled ? undefined : 'toggle-options--disabled'}><Check label="Show Video button" checked={extensionSettings.showVideoButton} disabled={!extensionSettings.enabled} onChange={(checked) => updateExtension({ ...extensionSettings, showVideoButton: checked })} /><Check label="Show Audio button" checked={extensionSettings.showAudioButton} disabled={!extensionSettings.enabled} onChange={(checked) => updateExtension({ ...extensionSettings, showAudioButton: checked })} /></div></section>
  </main>;
}

function Switch({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) { return <label className="switch"><input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} aria-label="YouTube 다운로드 버튼 표시" /><span aria-hidden="true" /></label>; }
function Check({ label, checked, disabled = false, onChange }: { label: string; checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void }) { return <label className="check"><input type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} /><span>{label}</span></label>; }
function Runtime({ label, component }: { label: string; component: RuntimeStatus['ytDlp'] | undefined }) { return <div className="runtime"><span>{label}</span><span title={component?.version}>{component?.installed ? <CheckIcon /> : '—'}</span></div>; }

// Finished downloads move to Recent, so this lists only what is running or needs another try.
function Queue({ tasks, onCancel, onCancelAll, onDownloadAgain }: { tasks: DownloadQueueTask[]; onCancel: (taskId: string) => void; onCancelAll: () => void; onDownloadAgain: (task: DownloadQueueTask) => void }) {
  const visible = tasks.filter((task) => task.status !== 'completed');
  const active = tasks.filter((task) => isActiveStatus(task.status)).length;
  return <section className="queue-section">
    <div className="section-heading"><h2>Downloads</h2>{active > 0 && <span>{active} active</span>}{active > 1 && <CancelAllButton onConfirm={onCancelAll} />}</div>
    {visible.length === 0 ? <div className="queue-empty"><VideoDownloadIcon /><p>다운로드를 시작하면 진행 상황이 여기에 표시됩니다.</p></div> : <div className="queue-list">{visible.map((task) => <QueueRow key={task.taskId} task={task} onCancel={onCancel} onDownloadAgain={onDownloadAgain} />)}</div>}
  </section>;
}

function Recent({ entries, onOpen, fileError, onDownloadAgain }: { entries: DownloadHistoryEntry[]; onOpen: (entry: DownloadHistoryEntry, reveal: boolean) => void; fileError: FileError; onDownloadAgain: (entry: DownloadHistoryEntry) => void }) {
  return <section className="recent-section">
    <div className="section-heading"><h2>최근 다운로드</h2></div>
    <div className="queue-list recent-list">{entries.map((entry) => {
      const key = downloadKey(entry);
      const title = entry.title ?? `YouTube · ${entry.videoId}`;
      return <div key={key}>
        <div className="recent-row">
          <button type="button" className="queue-row queue-row-button queue-row--completed" title={`${title} 열기`} onClick={() => onOpen(entry, false)}>
            <div className="queue-kind">{entry.kind === 'video' ? <VideoDownloadIcon /> : <AudioDownloadIcon />}</div>
            <div className="queue-copy"><strong>{title}</strong><span>{entry.kind === 'video' ? 'Video' : 'Audio'} · {formatCompletedAt(entry.completedAt)}</span></div>
            <OpenFileIcon className="queue-open-icon" />
          </button>
          <button type="button" className="icon-button" aria-label={`${title} Finder에서 보기`} title="Finder에서 보기" onClick={() => onOpen(entry, true)}><FolderIcon /></button>
        </div>
        {fileError?.key === key && <div className="queue-error" role="alert"><span>{fileError.missing ? '파일을 찾을 수 없습니다. 옮겼거나 지웠을 수 있습니다.' : '파일을 열 수 없습니다.'}</span>{fileError.missing && <button type="button" onClick={() => onDownloadAgain(entry)}>다시 받기</button>}</div>}
      </div>;
    })}</div>
  </section>;
}

function formatCompletedAt(timestamp: number): string {
  const date = new Date(timestamp);
  const time = date.toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
  return date.toDateString() === new Date().toDateString() ? `오늘 ${time}` : `${date.toLocaleDateString('ko-KR', { month: 'long', day: 'numeric' })} ${time}`;
}

// Cancelled downloads restart from zero, so ask for a second click.
function CancelAllButton({ onConfirm }: { onConfirm: () => void }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return undefined;
    const timer = setTimeout(() => setArmed(false), 3000);
    return () => clearTimeout(timer);
  }, [armed]);
  return <button type="button" className="cancel-all" onClick={() => { if (armed) onConfirm(); setArmed(!armed); }}>{armed ? '한 번 더 누르면 모두 취소' : '모두 취소'}</button>;
}

function QueueRow({ task, onCancel, onDownloadAgain }: { task: DownloadQueueTask; onCancel: (taskId: string) => void; onDownloadAgain: (task: DownloadQueueTask) => void }) {
  const active = isActiveStatus(task.status);
  const indeterminate = task.status === 'downloading' && task.progress === null;
  const progress = task.status === 'processing' ? 100 : task.progress ?? 0;
  const status = task.status === 'queued' ? `대기열 ${task.queuePosition ?? '—'}번째` : indeterminate ? (task.downloadedBytes === undefined ? '다운로드 중' : `${formatBytes(task.downloadedBytes)} 다운로드 중`) : task.status === 'downloading' ? `${Math.round(task.progress ?? 0)}% 다운로드 중` : task.status === 'processing' ? '파일 처리 중' : task.status === 'cancelled' ? '취소됨' : task.error ?? '실패';
  const content = <>
    <div className="queue-kind">{task.kind === 'video' ? <VideoDownloadIcon /> : <AudioDownloadIcon />}</div>
    <div className="queue-copy"><strong title={task.title ?? task.videoId}>{task.title ?? `YouTube · ${task.videoId}`}</strong><span>{task.kind === 'video' ? 'Video' : 'Audio'} · {status}</span>{active && <div className="queue-progress" aria-label={status}><i className={indeterminate ? 'indeterminate' : undefined} style={indeterminate ? undefined : { transform: `scaleX(${progress / 100})` }} /></div>}</div>
    {active ? <button className="icon-button" type="button" aria-label="다운로드 취소" title="다운로드 취소" onClick={() => onCancel(task.taskId)}><CloseIcon /></button> : <button className="icon-button" type="button" aria-label="다시 받기" title="다시 받기" onClick={() => onDownloadAgain(task)}><RetryIcon /></button>}
  </>;
  return <div className={`queue-row queue-row--${task.status}`}>{content}</div>;
}
