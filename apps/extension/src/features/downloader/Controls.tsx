import { Fragment, useEffect, useRef, useState } from 'react';
import type { DownloadHistoryEntry, DownloadKind, DownloadQueueTask, FileActionResponse, HelperMessage, StartDownloadResponse } from '@local-downloader/protocol';
import { AudioDownloadIcon, CheckIcon, CloseIcon, VideoDownloadIcon } from './icons';
import { formatBytes, isActiveStatus, MISSING_FILE_ERROR, OPEN_FILE_ERROR, stateFromEvent, stateFromTask, type TaskState } from './task-state';
import { safeSendRuntimeMessage } from '../../lib/extension-context';

type Props = { videoId: string; displayTitle: string; showVideo: boolean; showAudio: boolean; onSetupRequired: () => void };

function label(kind: DownloadKind, task: TaskState | undefined, saved: boolean): string {
  const idle = kind === 'video' ? 'Video' : 'Audio';
  if (task === undefined || task.status === 'idle' || task.status === 'cancelled') return saved ? `${idle} saved` : idle;
  if (task.status === 'queued') return task.position === undefined ? 'Queued' : `Queued · ${task.position}`;
  if (task.status === 'downloading' && task.percent === null) return task.downloadedBytes === undefined ? 'Downloading…' : formatBytes(task.downloadedBytes);
  if (task.status === 'downloading') return `${Math.round(task.percent ?? 0)}%`;
  if (task.status === 'processing') return 'Processing…';
  if (task.status === 'completed') return kind === 'video' ? 'Video saved' : 'Audio saved';
  return 'Retry';
}

export function Controls({ videoId, displayTitle, showVideo, showAudio, onSetupRequired }: Props) {
  const [tasks, setTasks] = useState<Partial<Record<DownloadKind, TaskState>>>({});
  const [saved, setSaved] = useState<Partial<Record<DownloadKind, boolean>>>({});
  // Downloads clicked in this tab; only these may raise the setup toast here.
  const startedHere = useRef(new Set<string>());

  useEffect(() => {
    let active = true;
    setTasks({});
    setSaved({});
    void safeSendRuntimeMessage<DownloadHistoryEntry[]>({ type: 'get_download_history' }).then((history) => {
      if (!active) return;
      setSaved({
        video: history.some((entry) => entry.videoId === videoId && entry.kind === 'video'),
        audio: history.some((entry) => entry.videoId === videoId && entry.kind === 'audio'),
      });
    }).catch(() => undefined);
    // A reload or navigation drops the button state, so pick up downloads that are still running.
    void safeSendRuntimeMessage<DownloadQueueTask[]>({ type: 'get_download_queue' }).then((queue) => {
      if (!active) return;
      const running = queue.filter((task) => task.videoId === videoId && isActiveStatus(task.status));
      setTasks((current) => ({ ...Object.fromEntries(running.map((task) => [task.kind, stateFromTask(task)])), ...current }));
    }).catch(() => undefined);
    return () => { active = false; };
  }, [videoId]);

  useEffect(() => {
    const listener = (raw: unknown): void => {
      const message = raw as { type?: string; event?: HelperMessage };
      if (message.type !== 'native_event' || message.event === undefined) return;
      const event = message.event;
      if (event.type === 'error' && event.code === 'NATIVE_UNAVAILABLE') {
        if (startedHere.current.size > 0) onSetupRequired();
        startedHere.current.clear();
        setTasks((current) => Object.fromEntries(Object.entries(current).map(([kind, task]) => [
          kind, isActiveStatus(task.status) ? { taskId: task.taskId, status: 'failed', error: 'Downloader Engine에 연결할 수 없습니다' } : task,
        ])));
        return;
      }
      if (!('taskId' in event)) return;
      if (event.type === 'download_completed' || event.type === 'download_failed') startedHere.current.delete(event.taskId);
      if (event.type === 'download_completed' && event.videoId === videoId) {
        setSaved((currentSaved) => ({ ...currentSaved, [event.kind]: true }));
      }
      setTasks((current) => {
        // Events that name the video also cover downloads started from another card or tab.
        const kind = 'videoId' in event && event.videoId === videoId
          ? event.kind
          : (Object.entries(current).find(([, task]) => task.taskId === event.taskId)?.[0] as DownloadKind | undefined);
        return kind === undefined ? current : { ...current, [kind]: stateFromEvent(event) };
      });
    };
    try { chrome.runtime.onMessage.addListener(listener); } catch { return undefined; }
    return () => { try { chrome.runtime.onMessage.removeListener(listener); } catch { /* stale context */ } };
  }, [onSetupRequired, videoId]);

  const start = (kind: DownloadKind): void => {
    if (isActiveStatus(tasks[kind]?.status)) return;
    const taskId = crypto.randomUUID();
    startedHere.current.add(taskId);
    setTasks((current) => ({ ...current, [kind]: { taskId, status: 'queued' } }));
    void safeSendRuntimeMessage<StartDownloadResponse | undefined>({
      type: 'start_download',
      payload: { taskId, videoId, kind, displayTitle, url: `https://www.youtube.com/watch?v=${videoId}` },
    }).then((response) => {
      const existing = response?.existing;
      if (existing === undefined) return;
      startedHere.current.delete(taskId);
      startedHere.current.add(existing.taskId);
      setTasks((current) => current[kind]?.taskId === taskId ? { ...current, [kind]: stateFromTask(existing) } : current);
    }).catch(() => { startedHere.current.delete(taskId); onSetupRequired(); setTasks((current) => ({ ...current, [kind]: { taskId, status: 'failed', error: 'Downloader setup required' } })); });
  };

  const reveal = (kind: DownloadKind): void => {
    void safeSendRuntimeMessage<FileActionResponse>({ type: 'open_download', videoId, kind, reveal: true }).then((response) => {
      if (response.ok) return;
      if (response.missing) setSaved((current) => ({ ...current, [kind]: false }));
      setTasks((current) => ({ ...current, [kind]: { taskId: '', status: response.missing ? 'failed' : 'completed', error: response.missing ? MISSING_FILE_ERROR : OPEN_FILE_ERROR } }));
    }).catch(() => undefined);
  };

  const cancel = (taskId: string): void => { void safeSendRuntimeMessage({ type: 'cancel_download', taskId }).catch(() => undefined); };

  const button = (kind: DownloadKind) => {
    const task = tasks[kind];
    const busy = isActiveStatus(task?.status);
    const isSaved = saved[kind] === true;
    const complete = task?.status === 'completed' || ((task === undefined || task.status === 'cancelled') && isSaved);
    const icon = complete ? <CheckIcon /> : kind === 'video' ? <VideoDownloadIcon /> : <AudioDownloadIcon />;
    const actionLabel = kind === 'video' ? '비디오' : '오디오';
    const cancellable = task !== undefined && (task.status === 'queued' || task.status === 'downloading');
    return <Fragment key={kind}><button className={`ld-button ld-button--${kind}`} data-state={complete ? 'completed' : task?.status ?? 'idle'} data-indeterminate={task?.status === 'downloading' && task.percent === null ? 'true' : undefined} style={{ '--ld-progress': task?.status === 'processing' ? 1 : (task?.percent ?? 0) / 100 } as React.CSSProperties} aria-label={complete ? `${actionLabel} 다운로드됨. Finder에서 보기` : `${actionLabel} 다운로드`} aria-live="polite" aria-busy={busy} disabled={busy} title={task?.error ?? (complete ? 'Finder에서 보기 · Option+클릭하면 다시 받기' : undefined)} onClick={(event) => { if (complete && !event.altKey) reveal(kind); else start(kind); }}>{icon}<span>{label(kind, task, isSaved)}</span></button>{cancellable && <button className="ld-cancel" type="button" aria-label={`${actionLabel} 다운로드 취소`} title="다운로드 취소" onClick={() => cancel(task.taskId)}><CloseIcon /></button>}</Fragment>;
  };

  return <div className="ld-controls" data-local-downloader-controls="true">{showVideo && button('video')}{showAudio && button('audio')}</div>;
}
