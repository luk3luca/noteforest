import type { SessionState } from '../../../shared/api';
import { DEFAULT_DOCUMENT_VIEW, normalizeDocumentViewState } from '../../../shared/view-state';
import { isDraftKey } from '../../../shared/drafts';
import { isMarkdownPath } from '../../../shared/markdown';
import { allRuntimes } from './registry';
import { useShell } from './shell';
import { getScroll } from './scroll-store';

export { getScroll, recordScroll } from './scroll-store';

/**
 * Build the shell session. Personal settings overrides are deliberately absent:
 * they live in `document-settings.json` (S2-2), so a tab close or quit cannot
 * lose them. Only navigation/UI state belongs here.
 *
 * Drafts are never persisted: an untouched draft is discarded on quit and a
 * dirty one materializes first, so only real package paths reach the session.
 */
export function buildSession(): SessionState {
  const state = useShell.getState();
  const byPath = new Map(allRuntimes().map((runtime) => [runtime.packagePath, runtime]));
  const tabs = state.tabs.filter(
    (tab) => !tab.missing && !isDraftKey(tab.packagePath),
  );
  const activeTab =
    state.activeTab !== null && tabs.some((tab) => tab.packagePath === state.activeTab)
      ? state.activeTab
      : null;
  return {
    tabs: tabs
      .map((tab) => {
        const runtime = byPath.get(tab.packagePath);
        const deferred = runtime === undefined ? tab.deferredSessionTab : undefined;
        const view = normalizeDocumentViewState(
          state.viewByDoc[tab.packagePath] ?? DEFAULT_DOCUMENT_VIEW,
        );
        const markdown = isMarkdownPath(tab.packagePath);
        return {
          packagePath: tab.packagePath,
          documentId: runtime?.document.id ?? deferred?.documentId ?? null,
          scrollTop: deferred !== undefined ? deferred.scrollTop : getScroll(tab.packagePath),
          selectedBlockId: runtime?.selectedBlockId ?? deferred?.selectedBlockId ?? null,
          collapsed:
            runtime !== undefined
              ? [...runtime.collapsed]
              : deferred !== undefined
                ? [...(deferred.collapsed ?? [])]
                : [],
          collapsedChapters:
            runtime !== undefined
              ? [...runtime.collapsedChapters]
              : deferred !== undefined
                ? [...(deferred.collapsedChapters ?? [])]
                : [],
          layout: markdown ? ('continuous' as const) : view.layout,
          interactionMode: view.interactionMode,
          currentPage: markdown ? 1 : view.currentPage,
          pageZoom: view.pageZoom,
          pageFit: view.pageFit,
          zoom: view.zoom,
        };
      }),
    activeTab,
    sidebarCollapsed: state.sidebarCollapsed,
    sidebarWidth: state.sidebarWidth,
    collapsedTopics: state.collapsedTopics,
    sidebarTab: state.sidebarTab,
    expandedLibraryFolders: [...state.expandedLibraryFolders],
    activeLibrary:
      state.library === null || state.library.libraryPath.length === 0
        ? null
        : state.library.libraryPath,
  };
}

export interface SessionSaver {
  saveIfChanged: (session: SessionState) => boolean;
  saveNow: (session: SessionState) => Promise<void> | void;
  reset: () => void;
}

/**
 * Tracks the last serialized session snapshot so periodic saves skip writing
 * `shell-session.json` when nothing changed. Explicit flushes call `saveNow`
 * and refresh the snapshot; a rejected write clears it so the next tick retries.
 */
export function createSessionSaver(
  save: (session: SessionState) => Promise<void> | void,
): SessionSaver {
  let lastSerialized: string | null = null;
  const clearIfCurrent = (serialized: string): void => {
    if (lastSerialized === serialized) lastSerialized = null;
  };
  return {
    saveIfChanged(session: SessionState): boolean {
      const serialized = JSON.stringify(session);
      if (serialized === lastSerialized) return false;
      lastSerialized = serialized;
      const result = save(session);
      if (result !== undefined && typeof result.then === 'function') {
        void result.catch(() => clearIfCurrent(serialized));
      }
      return true;
    },
    saveNow(session: SessionState): Promise<void> | void {
      const serialized = JSON.stringify(session);
      lastSerialized = serialized;
      const result = save(session);
      if (result !== undefined && typeof result.then === 'function') {
        result.catch(() => clearIfCurrent(serialized));
      }
      return result;
    },
    reset(): void {
      lastSerialized = null;
    },
  };
}
