import type { DownloadKind, ExtensionMessage, FileActionResponse, HelperMessage } from '@local-downloader/protocol';
import type { DownloadHistoryStore } from './download-history';

const TIMEOUT_MS = 20_000;
const FAILED: FileActionResponse = { ok: false, missing: false };

/** Opens finished downloads through the helper and reports whether the file was still there. */
export class FileActions {
  private readonly pending = new Map<string, (response: FileActionResponse) => void>();

  public constructor(
    private readonly history: Pick<DownloadHistoryStore, 'find'>,
    private readonly send: (message: ExtensionMessage) => void,
  ) {}

  public apply(event: HelperMessage): void {
    if (event.type === 'file_result') this.settle(event.requestId, { ok: event.ok, missing: event.missing });
    if (event.type === 'error' && event.code === 'NATIVE_UNAVAILABLE') for (const requestId of [...this.pending.keys()]) this.settle(requestId, FAILED);
  }

  public async run(videoId: string, kind: DownloadKind, reveal: boolean): Promise<FileActionResponse> {
    const path = (await this.history.find(videoId, kind))?.filePath;
    // Entries recorded before paths were stored cannot be located, so offer them again.
    if (path === undefined) return { ok: false, missing: true };
    const requestId = crypto.randomUUID();
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.settle(requestId, FAILED), TIMEOUT_MS);
      this.pending.set(requestId, (response) => { clearTimeout(timer); resolve(response); });
      try {
        this.send({ type: reveal ? 'reveal_file' : 'open_file', requestId, path });
      } catch {
        this.settle(requestId, FAILED);
      }
    });
  }

  private settle(requestId: string, response: FileActionResponse): void {
    this.pending.get(requestId)?.(response);
    this.pending.delete(requestId);
  }
}
