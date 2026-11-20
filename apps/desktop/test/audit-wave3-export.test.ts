import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDocument, type Document } from '@noteforest/core';
import type { ExportJobView, ExportPdfStartResult } from '../src/shared/export';
import type { OpenDocumentSnapshot } from '../src/shared/api';
import {
  cancelActiveExport,
  dismissExportStatus,
  openExportSheet,
  retryExport,
  startExport,
  useExportUi,
} from '../src/renderer/src/export/export-flow';
import { exportSheetVisible } from '../src/renderer/src/export/ExportSheet';
import { registerPageEdit } from '../src/renderer/src/page/page-edit-state';
import { getRuntime, registerRuntime, removeRuntime } from '../src/renderer/src/state/registry';
import { useShell } from '../src/renderer/src/state/shell';

/**
 * Wave 3 audit regressions for the Export sheet and the dev/test bundle gate.
 *
 * - H-27: the sheet mounts only while visible, so focus capture/restore runs.
 * - M-19: a failed open resets to the pinned note, Retry needs a destination,
 *   and Cancel clicked before the job id arrives is honoured.
 * - M-20: production main-window modules never load the test bridge or print
 *   CSS statically; the preload exposes the explicit E2E flag.
 */

const packagePath = '/tmp/noteforest-test/library/export-note';
const root = resolve(import.meta.dirname, '..');
const rendererSrc = resolve(root, 'src/renderer/src');

function read(relative: string): string {
  return readFileSync(resolve(rendererSrc, relative), 'utf8');
}

function documentFixture(): Document {
  const document = createDocument({
    id: 'doc-export',
    title: 'Export note',
    chapterId: 'chapter-1',
    chapterTitle: 'One',
  });
  document.blocks['a'] = {
    id: 'a',
    label: 'Alpha',
    content: {
      type: 'doc',
      children: [{ type: 'paragraph', children: [{ type: 'text', text: 'Alpha' }] }],
    },
  };
  document.chapters[0]!.topLevelBlockIds = ['a'];
  return document;
}

function snapshot(document: Document): OpenDocumentSnapshot {
  return {
    packagePath,
    document,
    status: 'editable',
    assetAvailability: [],
    errors: [],
    warnings: [],
  };
}

let unregisterPageEdit: (() => void) | null = null;

function openDocument(): void {
  registerRuntime(snapshot(documentFixture()), undefined, undefined);
  useShell.getState().setTabs(
    [{ packagePath, tabKey: `doc-export:${packagePath}`, title: 'Export note' }],
    packagePath,
  );
}

function configure(folder: string | null): void {
  useExportUi.setState({
    ...useExportUi.getState(),
    status: 'configure',
    packagePath,
    documentTitle: 'Export note',
    folder,
    baseName: 'Export note',
    outputPath: folder === null ? null : `${folder}/Export note.pdf`,
    jobId: null,
    error: null,
    warnings: [],
  });
}

function job(status: ExportJobView['status']): ExportJobView {
  return {
    id: 'job-1',
    packagePath,
    outputPath: '/tmp/out/Export note.pdf',
    overwrite: false,
    status,
    phase: status === 'cancelled' ? 'cancelled' : 'done',
    progress: status === 'cancelled' ? 0 : 1,
    createdAt: 0,
    updatedAt: 0,
    finishedAt: status === 'cancelled' ? 0 : null,
    documentId: 'doc-export',
    revision: 0,
    title: 'Export note',
    fingerprint: null,
    pageCount: null,
    pageSetup: null,
    pageWidthMm: null,
    pageHeightMm: null,
    rendered: true,
    framesSettled: true,
    imagesSettled: true,
    fontsSettled: true,
    timings: null,
    warnings: [],
    error: null,
  };
}

async function waitFor(predicate: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((done) => setTimeout(done, 10));
  }
  throw new Error(`timed out waiting for ${label}`);
}

afterEach(() => {
  unregisterPageEdit?.();
  unregisterPageEdit = null;
  if (useExportUi.getState().status !== 'running') dismissExportStatus();
  removeRuntime(packagePath);
  useShell.getState().setTabs([], null);
  useShell.getState().closeDialog();
  vi.unstubAllGlobals();
});

describe('H-27 export sheet mount gate', () => {
  it('is visible for every non-idle state and hidden at idle', () => {
    expect(exportSheetVisible('idle')).toBe(false);
    for (const status of [
      'configure',
      'confirm-overwrite',
      'running',
      'done',
      'failed',
      'cancelled',
    ] as const) {
      expect(exportSheetVisible(status)).toBe(true);
    }
  });

  it('keeps focus capture and restore inside the lazily mounted modal', () => {
    const source = read('export/ExportSheet.tsx');
    const gate = source.slice(
      source.indexOf('export function ExportSheet'),
      source.indexOf('function ExportSheetModal'),
    );
    expect(gate).toContain('if (!exportSheetVisible(status)) return null;');
    expect(gate).toContain('return <ExportSheetModal />;');
    expect(gate).not.toContain('peekExportReturnFocus');
    const modal = source.slice(source.indexOf('function ExportSheetModal'));
    expect(modal).toContain('peekExportReturnFocus()');
    expect(modal).toContain('clearExportReturnFocus()');
    expect(modal).toContain('useEffect(');
  });
});

describe('M-19.1 export flow recovery', () => {
  it('resets to the pinned note before failing, so Retry cannot inherit the previous destination', async () => {
    openDocument();
    // A previous export left its destination and title on the store.
    useExportUi.setState({
      ...useExportUi.getState(),
      status: 'done',
      packagePath: '/old/package',
      documentTitle: 'Old note',
      folder: '/old/folder',
      baseName: 'Old note',
    });
    unregisterPageEdit = registerPageEdit(packagePath, {
      blockId: 'a',
      commit: async () => false,
    });

    await openExportSheet(null);

    const failed = useExportUi.getState();
    expect(failed.status).toBe('failed');
    expect(failed.packagePath).toBe(packagePath);
    expect(failed.documentTitle).toBe('Export note');
    expect(failed.folder).toBeNull();
    expect(failed.baseName).toBe('');
    expect(failed.outputPath).toBeNull();

    retryExport();
    expect(useExportUi.getState().status).toBe('failed');
  });

  it('still retries a failed run that has a destination', () => {
    useExportUi.setState({
      ...useExportUi.getState(),
      status: 'failed',
      packagePath,
      documentTitle: 'Export note',
      folder: '/tmp/out',
      baseName: 'Export note',
      jobId: 'job-1',
      error: { code: 'internal-error', message: 'nope', details: [] },
    });
    retryExport();
    const state = useExportUi.getState();
    expect(state.status).toBe('configure');
    expect(state.jobId).toBeNull();
    expect(state.folder).toBe('/tmp/out');
  });

  it('honours Cancel clicked before the job id arrives', async () => {
    openDocument();
    configure('/tmp/out');
    let resolveStart: (result: ExportPdfStartResult) => void = () => undefined;
    const startResult = new Promise<ExportPdfStartResult>((resolve) => {
      resolveStart = resolve;
    });
    const cancelCalls: string[] = [];
    vi.stubGlobal('window', {
      setTimeout,
      clearTimeout,
      noteforest: {
        exportPdf: () => startResult,
        exportPathExists: async () => ({ exists: false }),
        cancelExport: async (jobId: string) => {
          cancelCalls.push(jobId);
          return true;
        },
        getExportJob: async () => job('cancelled'),
      },
    });

    const running = startExport();
    await waitFor(
      () => useExportUi.getState().status === 'running' && useExportUi.getState().jobId === null,
      'the running sheet before the job id',
    );
    expect(cancelCalls).toEqual([]);

    await cancelActiveExport();
    expect(useExportUi.getState().cancelling).toBe(true);

    resolveStart({ ok: true, jobId: 'job-1' });
    await running;

    expect(cancelCalls).toEqual(['job-1']);
    expect(useExportUi.getState().status).toBe('cancelled');
  });
});

describe('M-20 dev/test bundle gate', () => {
  it('never imports the test bridge or print CSS statically in the app entry', () => {
    const appSource = read('App.tsx');
    expect(appSource).not.toMatch(/from '\.\/test-surface'/);
    expect(appSource).toContain("import('./test-surface')");
    expect(appSource).toContain('__noteforestTestMode');
    expect(appSource).toContain('installTestSurface()');

    const mainSource = read('main.tsx');
    expect(mainSource).not.toContain('print/print.css');
    expect(mainSource).toContain("import './styles.css';");

    const testSurface = read('test-surface.ts');
    expect(testSurface).toContain("import './print/print.css';");
    expect(testSurface).toContain('export function installTestSurface');
  });

  it('exposes the explicit E2E flag from the preload', () => {
    const preload = readFileSync(resolve(root, 'src/preload/index.ts'), 'utf8');
    expect(preload).toContain("contextBridge.exposeInMainWorld(\n  '__noteforestTestMode',");
    expect(preload).toContain("process.env['NOTEFOREST_E2E'] === '1'");
  });
});
