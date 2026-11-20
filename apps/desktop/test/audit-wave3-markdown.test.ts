import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDocument, type Document } from '@noteforest/core';
import type {
  MarkdownFileView,
  MarkdownOpenResult,
  MarkdownSaveResult,
  OpenDocumentSnapshot,
} from '../src/shared/api';
import {
  clearMarkdownSaveState,
  MARKDOWN_AUTOSAVE_DELAY_MS,
  saveMarkdownNow,
  scheduleMarkdownAutosave,
} from '../src/renderer/src/markdown/markdown-save';
import { useMarkdownFiles } from '../src/renderer/src/state/markdown';
import { useShell } from '../src/renderer/src/state/shell';
import { getRuntime, registerRuntime, removeRuntime } from '../src/renderer/src/state/registry';
import { registerPageEdit } from '../src/renderer/src/page/page-edit-state';
import { closeTab, openMarkdownPath } from '../src/renderer/src/actions';

/**
 * Wave 3 audit regressions for Markdown guest files and tab close.
 *
 * - H-28: closing, trashing, moving, or freshly opening a Markdown file clears
 *   the conflict autosave block, so a dismissed conflict cannot permanently
 *   disable saving for the session.
 * - M-19: "Don't Save" closes without committing a Page Edit, and a clean note
 *   with uncommitted Page Edit text asks before closing.
 */

const markdownPath = '/tmp/noteforest-test/markdown/notes.md';
const packagePath = '/tmp/noteforest-test/library/close-note';
const fingerprint = { mtimeMs: 1, size: 10, hash: 'base-hash' };

function markdownView(): MarkdownFileView {
  return {
    path: markdownPath,
    title: 'notes.md',
    markdown: '# Notes\n\nBody\n',
    base: fingerprint,
    readOnly: false,
  };
}

function noteDocument(): Document {
  const document = createDocument({
    id: 'doc-close',
    title: 'Close note',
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

function noteSnapshot(): OpenDocumentSnapshot {
  return {
    packagePath,
    document: noteDocument(),
    status: 'editable',
    assetAvailability: [],
    errors: [],
    warnings: [],
  };
}

function openNote(): void {
  registerRuntime(noteSnapshot(), undefined, undefined);
  useShell.getState().setTabs(
    [{ packagePath, tabKey: `doc-close:${packagePath}`, title: 'Close note' }],
    packagePath,
  );
}

async function delay(ms: number): Promise<void> {
  await new Promise((done) => setTimeout(done, ms));
}

async function waitForSaveCount(expected: number): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (saveCount >= expected) return;
    await delay(20);
  }
  throw new Error(`timed out waiting for ${expected} Markdown saves (got ${saveCount})`);
}

let saveResult: MarkdownSaveResult = { ok: true, base: fingerprint, unchanged: false };
let readResult: MarkdownOpenResult = {
  ok: true,
  file: markdownView(),
};
let saveCount = 0;

vi.stubGlobal('window', {
  setTimeout,
  clearTimeout,
  noteforest: {
    saveMarkdownFile: async () => {
      saveCount += 1;
      return saveResult;
    },
    readMarkdownFile: async () => readResult,
    closeDocument: async () => undefined,
    save: async () => ({ ok: true, changed: false, revision: 0 }),
  },
});

/** Put the open guest file into the conflicted state a real external edit produces. */
async function makeConflicted(): Promise<void> {
  useMarkdownFiles.getState().openFile(markdownView());
  useMarkdownFiles.getState().setDirty(markdownPath, true);
  saveResult = { ok: false, code: 'conflict', base: fingerprint };
  const outcome = await saveMarkdownNow(markdownPath, { surfaceConflict: false });
  expect(outcome.status).toBe('conflict');
}

afterEach(() => {
  clearMarkdownSaveState(markdownPath);
  useMarkdownFiles.setState({ files: {} });
  removeRuntime(packagePath);
  useShell.getState().setTabs([], null);
  useShell.getState().closeDialog();
  saveCount = 0;
  saveResult = { ok: true, base: fingerprint, unchanged: false };
  readResult = { ok: true, file: markdownView() };
});

describe('H-28 Markdown conflict state clearing', () => {
  it('unblocks autosave after clearMarkdownSaveState', async () => {
    await makeConflicted();
    saveResult = { ok: true, base: fingerprint, unchanged: false };

    scheduleMarkdownAutosave(markdownPath);
    await delay(MARKDOWN_AUTOSAVE_DELAY_MS + 500);
    expect(saveCount).toBe(1);

    clearMarkdownSaveState(markdownPath);
    useMarkdownFiles.getState().setDirty(markdownPath, true);
    scheduleMarkdownAutosave(markdownPath);
    await waitForSaveCount(2);
    expect(useMarkdownFiles.getState().files[markdownPath]?.conflict).toBe(false);
  });

  it('clears the block when the guest tab closes', async () => {
    await makeConflicted();
    await closeTab(markdownPath, { force: true, save: false });
    expect(useMarkdownFiles.getState().files[markdownPath]).toBeUndefined();

    saveResult = { ok: true, base: fingerprint, unchanged: false };
    const reopened = await openMarkdownPath(markdownPath);
    expect(reopened).toBe(true);
    expect(useMarkdownFiles.getState().files[markdownPath]).toBeDefined();
    useMarkdownFiles.getState().setDirty(markdownPath, true);
    scheduleMarkdownAutosave(markdownPath);
    await waitForSaveCount(2);
    expect(saveCount).toBe(2);
  });

  it('clears the block on a fresh open even when no close ran', async () => {
    await makeConflicted();
    // Simulate a session that dropped the entry without the close action.
    useMarkdownFiles.getState().closeFile(markdownPath);
    useShell.getState().closeTab(markdownPath);

    const reopened = await openMarkdownPath(markdownPath);
    expect(reopened).toBe(true);
    saveResult = { ok: true, base: fingerprint, unchanged: false };
    useMarkdownFiles.getState().setDirty(markdownPath, true);
    scheduleMarkdownAutosave(markdownPath);
    await waitForSaveCount(2);
    expect(saveCount).toBe(2);
  });
});

describe('M-19.3 tab close and Page Edit', () => {
  it('asks when a clean note has uncommitted Page Edit text', async () => {
    openNote();
    const unregister = registerPageEdit(packagePath, {
      blockId: 'a',
      commit: async () => true,
      hasUncommittedText: () => true,
    });
    await closeTab(packagePath);
    expect(useShell.getState().dialog).toMatchObject({ kind: 'close-tab', packagePath });
    expect(getRuntime(packagePath)).not.toBeNull();
    unregister();
  });

  it('does not commit the overlay on "Don’t Save"', async () => {
    openNote();
    let commits = 0;
    const unregister = registerPageEdit(packagePath, {
      blockId: 'a',
      commit: async () => {
        commits += 1;
        return true;
      },
      hasUncommittedText: () => true,
    });
    await closeTab(packagePath, { force: true, save: false });
    expect(commits).toBe(0);
    expect(getRuntime(packagePath)).toBeNull();
    expect(useShell.getState().tabs).toEqual([]);
    unregister();
  });

  it('commits the overlay on Save before closing', async () => {
    openNote();
    let commits = 0;
    const unregister = registerPageEdit(packagePath, {
      blockId: 'a',
      commit: async () => {
        commits += 1;
        return true;
      },
      hasUncommittedText: () => false,
    });
    await closeTab(packagePath, { force: true, save: true });
    expect(commits).toBe(1);
    expect(getRuntime(packagePath)).toBeNull();
    unregister();
  });
});
