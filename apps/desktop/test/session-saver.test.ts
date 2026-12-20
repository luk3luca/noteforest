import { describe, expect, it, vi } from 'vitest';
import type { SessionState } from '../src/shared/api';
import { buildSession, createSessionSaver } from '../src/renderer/src/state/session';
import { useShell } from '../src/renderer/src/state/shell';

function makeSession(patch: Partial<SessionState> = {}): SessionState {
  return {
    tabs: [],
    activeTab: null,
    sidebarCollapsed: false,
    sidebarWidth: 264,
    collapsedTopics: {},
    sidebarTab: 'library',
    expandedLibraryFolders: [],
    activeLibrary: '/tmp/lib',
    ...patch,
  };
}

describe('createSessionSaver', () => {
  it('skips saving when the serialized session is unchanged', () => {
    const save = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const saver = createSessionSaver(save);

    expect(saver.saveIfChanged(makeSession())).toBe(true);
    expect(saver.saveIfChanged(makeSession())).toBe(false);
    expect(save).toHaveBeenCalledTimes(1);

    expect(saver.saveIfChanged(makeSession({ sidebarCollapsed: true }))).toBe(true);
    expect(saver.saveIfChanged(makeSession({ sidebarCollapsed: true }))).toBe(false);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('always writes on saveNow and updates the deduplication baseline', async () => {
    const save = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const saver = createSessionSaver(save);
    const snapshot = makeSession({ activeTab: '/tmp/lib/note-1' });

    await saver.saveNow(snapshot);
    await saver.saveNow(snapshot);
    expect(save).toHaveBeenCalledTimes(2);

    expect(saver.saveIfChanged(snapshot)).toBe(false);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('clears the baseline after a rejected save so the next attempt retries', async () => {
    const save = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error('disk full'))
      .mockResolvedValueOnce(undefined);
    const saver = createSessionSaver(save);
    const snapshot = makeSession();

    expect(saver.saveIfChanged(snapshot)).toBe(true);
    await Promise.resolve();
    await Promise.resolve();

    expect(saver.saveIfChanged(snapshot)).toBe(true);
    expect(save).toHaveBeenCalledTimes(2);
  });
});

describe('buildSession with deferred tabs', () => {
  it('preserves saved session fields for unopened deferred background tabs', () => {
    useShell.getState().setTabs(
      [
        {
          packagePath: '/tmp/lib/bg-note',
          tabKey: '/tmp/lib/bg-note',
          title: 'Background Note',
          deferred: true,
          deferredSessionTab: {
            packagePath: '/tmp/lib/bg-note',
            documentId: 'doc-bg-1',
            scrollTop: 420,
            selectedBlockId: 'blk-9',
            collapsed: ['blk-1', 'blk-2'],
          },
        },
      ],
      '/tmp/lib/bg-note',
    );

    const session = buildSession();
    expect(session.tabs).toHaveLength(1);
    expect(session.tabs[0]).toMatchObject({
      packagePath: '/tmp/lib/bg-note',
      documentId: 'doc-bg-1',
      scrollTop: 420,
      selectedBlockId: 'blk-9',
      collapsed: ['blk-1', 'blk-2'],
    });
    useShell.getState().setTabs([], null);
  });
});
