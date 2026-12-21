/**
 * Shell-session persistence (`app-support/shell-session.json`).
 *
 * The session is UI state only, never document content. Reads are normalized so
 * a corrupt or legacy file falls back to the empty default; writes are
 * serialized through one queue so two rapid saves land in order. Legacy
 * `pageSettingsOverride` fields are reported separately for the one-time
 * migration into the durable per-document map (S2-2).
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from '@noteforest/core/node';
import { normalizePageSettingsOverride } from '@noteforest/layout';
import type {
  SessionState,
  SessionTabState,
} from '../shared/api.js';
import type { LegacySessionOverride } from '../shared/document-settings.js';
import {
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  SIDEBAR_SNAP_WIDTH,
} from '../shared/shell.js';
import { normalizeDocumentViewState } from '../shared/view-state.js';
import { appSupportDir } from './path-utils.js';

const DEFAULT_SESSION: SessionState = {
  tabs: [],
  activeTab: null,
  sidebarCollapsed: false,
  sidebarWidth: SIDEBAR_SNAP_WIDTH,
  collapsedTopics: {},
  sidebarTab: 'library',
  expandedLibraryFolders: [],
};

function sessionPath(): string {
  return path.join(appSupportDir(), 'shell-session.json');
}

export interface SessionRead {
  session: SessionState;
  /**
   * Pre-S2-2 session overrides, read only to migrate them once into
   * `document-settings.json`. New session writes never contain these fields.
   */
  legacyOverrides: LegacySessionOverride[];
}

/**
 * Read the shell session. Legacy `pageSettingsOverride` and
 * `continuousSettingsOverride` fields are removed from the returned tabs and
 * reported separately so bootstrap can migrate them into the durable per-document
 * map (S2-2). A corrupt session still falls back to the empty default.
 */
export async function readSessionWithOverrides(): Promise<SessionRead> {
  const file = sessionPath();
  try {
    const text = await fs.readFile(file, 'utf8');
    const raw = JSON.parse(text) as Partial<SessionState>;
    const tabs: SessionTabState[] = [];
    const legacyOverrides: LegacySessionOverride[] = [];
    if (Array.isArray(raw.tabs)) {
      for (const tab of raw.tabs) {
        if (typeof tab !== 'object' || tab === null) continue;
        const packagePath = (tab as { packagePath?: unknown }).packagePath;
        if (typeof packagePath !== 'string' || packagePath.length === 0) continue;
        const scrollTop = Number((tab as { scrollTop?: unknown }).scrollTop);
        const selectedBlockId = (tab as { selectedBlockId?: unknown }).selectedBlockId;
        const collapsedRaw = (tab as { collapsed?: unknown }).collapsed;
        const collapsed = Array.isArray(collapsedRaw)
          ? collapsedRaw.filter((item): item is string => typeof item === 'string')
          : [];
        const collapsedChaptersRaw = (tab as { collapsedChapters?: unknown }).collapsedChapters;
        const collapsedChapters = Array.isArray(collapsedChaptersRaw)
          ? collapsedChaptersRaw.filter((item): item is string => typeof item === 'string')
          : [];
        const view = normalizeDocumentViewState({
          layout: (tab as { layout?: unknown }).layout,
          interactionMode: (tab as { interactionMode?: unknown }).interactionMode,
          currentPage: (tab as { currentPage?: unknown }).currentPage,
          pageZoom: (tab as { pageZoom?: unknown }).pageZoom,
          pageFit: (tab as { pageFit?: unknown }).pageFit,
          zoom: (tab as { zoom?: unknown }).zoom,
        });
        const pageSettingsOverride = normalizePageSettingsOverride(
          (tab as { pageSettingsOverride?: unknown }).pageSettingsOverride,
        );
        if (pageSettingsOverride !== undefined) {
          legacyOverrides.push({ packagePath, pageSettingsOverride });
        }
        tabs.push({
          packagePath,
          ...(typeof (tab as { documentId?: unknown }).documentId === 'string'
            ? { documentId: (tab as { documentId: string }).documentId }
            : {}),
          scrollTop: Number.isFinite(scrollTop) && scrollTop >= 0 ? scrollTop : 0,
          selectedBlockId: typeof selectedBlockId === 'string' ? selectedBlockId : null,
          collapsed,
          ...(collapsedChapters.length > 0 ? { collapsedChapters } : {}),
          layout: view.layout,
          interactionMode: view.interactionMode,
          currentPage: view.currentPage,
          pageZoom: view.pageZoom,
          pageFit: view.pageFit,
          zoom: view.zoom,
        });
      }
    }
    const activeTab =
      typeof raw.activeTab === 'string' && tabs.some((tab) => tab.packagePath === raw.activeTab)
        ? raw.activeTab
        : tabs[0]?.packagePath ?? null;
    const width = Number(raw.sidebarWidth);
    const collapsedTopics: Record<string, string[]> = {};
    if (typeof raw.collapsedTopics === 'object' && raw.collapsedTopics !== null) {
      for (const [key, value] of Object.entries(raw.collapsedTopics)) {
        if (Array.isArray(value)) {
          collapsedTopics[key] = value.filter((item): item is string => typeof item === 'string');
        }
      }
    }
    const rawActiveLibrary = (raw as { activeLibrary?: unknown }).activeLibrary;
    const activeLibrary =
      rawActiveLibrary === null
        ? null
        : typeof rawActiveLibrary === 'string' && rawActiveLibrary.length > 0
          ? path.resolve(rawActiveLibrary)
          : undefined;
    const rawExpanded = (raw as { expandedLibraryFolders?: unknown }).expandedLibraryFolders;
    const expandedLibraryFolders = Array.isArray(rawExpanded)
      ? rawExpanded
          .filter((item): item is string => typeof item === 'string' && item.length > 0)
          .slice(0, 500)
      : undefined;
    return {
      session: {
        tabs,
        activeTab,
        sidebarCollapsed: raw.sidebarCollapsed === true,
        sidebarWidth:
          Number.isFinite(width) &&
          width >= SIDEBAR_MIN_WIDTH &&
          width <= SIDEBAR_MAX_WIDTH
            ? Math.round(width)
            : SIDEBAR_SNAP_WIDTH,
        collapsedTopics,
        sidebarTab:
          raw.sidebarTab === 'outline' ||
          raw.sidebarTab === 'health' ||
          raw.sidebarTab === 'search' ||
          raw.sidebarTab === 'breaks'
            ? raw.sidebarTab
            : 'library',
        ...(expandedLibraryFolders === undefined ? {} : { expandedLibraryFolders }),
        ...(activeLibrary === undefined ? {} : { activeLibrary }),
      },
      legacyOverrides,
    };
  } catch {
    return { session: structuredClone(DEFAULT_SESSION), legacyOverrides: [] };
  }
}

let sessionWriteQueue: Promise<void> = Promise.resolve();

export function enqueueSessionWrite<T>(task: () => Promise<T>): Promise<T> {
  const result = sessionWriteQueue.then(task, task);
  sessionWriteQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

export async function writeSessionFile(state: SessionState): Promise<void> {
  await fs.mkdir(appSupportDir(), { recursive: true });
  await writeFileAtomic(sessionPath(), `${JSON.stringify(state, null, 2)}\n`);
}

export async function readSession(): Promise<SessionState> {
  return (await readSessionWithOverrides()).session;
}

export async function writeSession(state: SessionState): Promise<void> {
  return enqueueSessionWrite(() => writeSessionFile(state));
}

export async function saveRendererSession(state: SessionState): Promise<void> {
  return enqueueSessionWrite(async () => {
    const existing = await readSession();
    const next: SessionState =
      state.activeLibrary === undefined && existing.activeLibrary !== undefined
        ? { ...state, activeLibrary: existing.activeLibrary }
        : state;
    await writeSessionFile(next);
  });
}
