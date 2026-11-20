import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NoteDocument } from '@noteforest/layout';
import type { ExportSnapshot } from '../src/shared/export';

/**
 * M-04: a renderer that dies while the hidden print window is still loading
 * never settles `loadFile`, so the session must race the load against the
 * crash promise too. Before the fix this test only failed after the 30 s load
 * timeout; now it rejects with the crash reason immediately.
 */
const electron = vi.hoisted(() => {
  type Handler = (...args: unknown[]) => void;

  class FakeWebContents {
    private readonly handlers = new Map<string, Handler[]>();
    loadCalls = 0;
    loadFile(_path: string): Promise<void> {
      this.loadCalls += 1;
      // A crashed renderer never finishes loading.
      return new Promise<void>(() => undefined);
    }
    loadURL(_url: string): Promise<void> {
      this.loadCalls += 1;
      return new Promise<void>(() => undefined);
    }
    executeJavaScript(): Promise<unknown> {
      return new Promise<unknown>(() => undefined);
    }
    setWindowOpenHandler(): void {}
    getURL(): string {
      return 'file:///print.html';
    }
    on(event: string, handler: Handler): void {
      const list = this.handlers.get(event) ?? [];
      list.push(handler);
      this.handlers.set(event, list);
    }
    emit(event: string, ...args: unknown[]): void {
      for (const handler of this.handlers.get(event) ?? []) handler(...args);
    }
  }

  class FakeBrowserWindow {
    static readonly created: FakeBrowserWindow[] = [];
    readonly webContents = new FakeWebContents();
    private destroyed = false;

    constructor() {
      FakeBrowserWindow.created.push(this);
    }

    on(_event: string, _handler: Handler): void {}

    loadFile(path: string): Promise<void> {
      return this.webContents.loadFile(path);
    }

    loadURL(url: string): Promise<void> {
      return this.webContents.loadURL(url);
    }

    isDestroyed(): boolean {
      return this.destroyed;
    }

    destroy(): void {
      this.destroyed = true;
    }
  }

  return { FakeBrowserWindow };
});

vi.mock('electron', () => ({ BrowserWindow: electron.FakeBrowserWindow }));

const { openPrintWindowSession } = await import('../src/main/export-window');

function snapshot(): ExportSnapshot {
  return {
    packagePath: '/library/export-window',
    documentId: 'doc-1',
    revision: 1,
    title: 'Export window',
    document: {} as NoteDocument,
    settings: {
      setup: {
        size: 'A4',
        orientation: 'portrait',
        margins: { top: 12, right: 12, bottom: 12, left: 12 },
      },
      theme: {} as ExportSnapshot['settings']['theme'],
      chrome: { header: 'document', footer: 'chapter', pageNumber: true },
      manualBreakBeforeBlockIds: [],
    },
    settingsFingerprint: 'fingerprint-1',
    codeFont: 'jetbrains',
    anchorView: { documentId: 'doc-1', revision: 1, byBlock: {} },
    assetUrls: {},
    failedAssetIds: [],
  };
}

afterEach(() => {
  vi.useRealTimers();
  electron.FakeBrowserWindow.created.length = 0;
});

describe('PrintWindowSession load crash race (M-04)', () => {
  it('fails with the crash reason instead of waiting for the load timeout', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const session = openPrintWindowSession(
      { jobId: 'job-1', snapshot: snapshot(), signal: controller.signal },
      { kind: 'file', path: '/tmp/print.html' },
    );
    try {
      const pending = session.measure();
      const rejection = expect(pending).rejects.toThrow(/renderer exited \(crashed\)/i);
      const window = electron.FakeBrowserWindow.created[0]!;
      // `measure()` reached the load before it awaited the race.
      expect(window.webContents.loadCalls).toBe(1);

      window.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
      // The 30 s load timeout must not be what settles the promise.
      await vi.advanceTimersByTimeAsync(31_000);
      await rejection;
      expect(window.isDestroyed()).toBe(true);
    } finally {
      session.dispose();
    }
  });
});
