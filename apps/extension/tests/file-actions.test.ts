import { describe, expect, it, vi } from 'vitest';
import type { ExtensionMessage } from '@local-downloader/protocol';
import { FileActions } from '../src/features/downloader/file-actions';
import { notificationId, parseNotificationId } from '../src/features/downloader/notifications';

const entry = (filePath?: string) => ({
  find: () => Promise.resolve({ videoId: 'dQw4w9WgXcQ', kind: 'video' as const, completedAt: 1, ...(filePath === undefined ? {} : { filePath }) }),
});

describe('FileActions', () => {
  it('resolves with the helper result for the matching request', async () => {
    const send = vi.fn<(message: ExtensionMessage) => void>();
    const actions = new FileActions(entry('/tmp/a.mp4'), send);
    const result = actions.run('dQw4w9WgXcQ', 'video', true);
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    const message = send.mock.calls[0]?.[0];
    if (message?.type !== 'reveal_file') throw new Error('Expected a reveal request');
    expect(message.path).toBe('/tmp/a.mp4');
    actions.apply({ type: 'file_result', requestId: message.requestId, ok: false, missing: true });
    expect(await result).toEqual({ ok: false, missing: true });
  });

  it('treats entries without a path as missing and fails when the helper is gone', async () => {
    const send = vi.fn<(message: ExtensionMessage) => void>();
    expect(await new FileActions(entry(), send).run('dQw4w9WgXcQ', 'video', false)).toEqual({ ok: false, missing: true });
    expect(send).not.toHaveBeenCalled();
    const actions = new FileActions(entry('/tmp/a.mp4'), send);
    const result = actions.run('dQw4w9WgXcQ', 'video', false);
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    actions.apply({ type: 'error', code: 'NATIVE_UNAVAILABLE', message: 'x' });
    expect(await result).toEqual({ ok: false, missing: false });
  });

  it('round-trips the download through the notification id', () => {
    expect(parseNotificationId(notificationId('a-_4w9WgXcQ', 'audio'))).toEqual({ videoId: 'a-_4w9WgXcQ', kind: 'audio' });
    expect(parseNotificationId('other')).toBeNull();
  });
});
