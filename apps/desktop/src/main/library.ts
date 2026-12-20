/**
 * Public main-process library surface. Operations live in sibling modules;
 * this barrel keeps every historical import path working. See R-01 slice 2.
 */

/**
 * Library and document runtime for the Electron main process.
 *
 * The renderer never sees the filesystem. Every document is opened once
 * through `@noteforest/core/node`, held as a single `DocumentStore`, and
 * mutated only through typed commands.
 *
 * This file is the public barrel for the main process. Session persistence,
 * personal settings, seed fixtures, and the active-library/roots runtime live
 * in sibling modules and are re-exported here so existing imports keep working.
 */

import type { DocumentSettingsBackupView, DocumentSettingsEntry, DocumentSettingsRecoveryResult, DocumentSettingsSaveInput, DocumentSettingsSaveResult, LibraryView, MarkdownFileView, OpenDocumentSnapshot, RecoveryDocumentView, SessionState, SettingsFileStatus, SettingsSaveResult } from '../shared/api.js';
import type { AppSettings } from '@noteforest/layout';
import { findNewestValidDocumentSettingsBackup, migrateLegacySessionOverrides, readDocumentSettingsFile, resetDocumentSettings, restoreDocumentSettingsBackup, saveDocumentSettings as applyDocumentSettings, writeDocumentSettingsFile } from './document-settings.js';
import { isMarkdownPath, markdownFileTitle } from '../shared/markdown.js';
import { authorizeMarkdownPath, readMarkdownFile } from './markdown-file.js';
import { appSupportDir } from './path-utils.js';
import { activeLibraryPath, reconcileMovedDocuments } from './library-roots-runtime.js';
import { readSessionWithOverrides } from './session-store.js';
import { readSettingsFile } from './settings-store.js';

export { libraryDir, appSupportDir } from './path-utils.js';
export {
  activeLibraryPath,
  isKnownLibraryRoot,
  isKnownLibraryDirectory,
  isInsideKnownLibrary,
  libraryRootForPath,
  openLibraryPath,
  createLibraryRoot,
  switchLibraryRoot,
  removeRecentLibraryRoot,
  locateLibraryRoot,
} from './library-roots-runtime.js';
export {
  readSession,
  writeSession,
  saveRendererSession,
  readSessionWithOverrides,
  type SessionRead,
} from './session-store.js';
export {
  readSettings,
  readSettingsFile,
  writeSettings,
  resetSettings,
  flushSettingsWrites,
  type SettingsFileRead,
} from './settings-store.js';
export { seedDocument } from './seed-fixtures.js';



/**
 * Last vault scan per root. `scanLibrary` is called by bootstrap, refresh, and
 * after every library mutation; a recursive scan must never run per keystroke
 * or per row render. The cache is invalidated by every mutating operation and
 * by an explicit Refresh (which also sees external nested changes). A root
 * mtime change (a folder or file added at the top level outside the app) also
 * invalidates it.
 */
import { openStore, recoveryViewForError, scanLibrary } from './document-ops.js';

export * from './library-helpers.js';
export * from './drafts.js';
export * from './document-ops.js';
export * from './asset-ops.js';
export * from './vault-ops.js';

/** Durable per-document map used by bootstrap and the settings dialog. */
export function readDocumentSettings(): ReturnType<typeof readDocumentSettingsFile> {
  return readDocumentSettingsFile(appSupportDir());
}

export function writeDocumentSettings(
  entries: readonly DocumentSettingsEntry[],
): Promise<SettingsSaveResult> {
  return writeDocumentSettingsFile(appSupportDir(), entries);
}

export function saveDocumentSettings(
  input: DocumentSettingsSaveInput,
): Promise<DocumentSettingsSaveResult> {
  return applyDocumentSettings(appSupportDir(), input);
}

/**
 * Explicit recovery for a corrupt/unreadable map (S3-13): back up the current
 * file, then atomically replace it with an empty map.
 */
export function resetDocumentSettingsMap(): Promise<DocumentSettingsRecoveryResult> {
  return resetDocumentSettings(appSupportDir());
}

/** Restore the newest valid map backup; the current file is backed up first. */
export function restoreDocumentSettingsMap(): Promise<DocumentSettingsRecoveryResult> {
  return restoreDocumentSettingsBackup(appSupportDir());
}

export async function bootstrap(): Promise<{
  library: LibraryView;
  settings: AppSettings;
  settingsStatus: SettingsFileStatus;
  documentSettings: DocumentSettingsEntry[];
  documentSettingsStatus: SettingsFileStatus;
  documentSettingsBackup: DocumentSettingsBackupView | null;
  session: SessionState;
  openDocuments: OpenDocumentSnapshot[];
  markdownFiles: MarkdownFileView[];
  recoveries: RecoveryDocumentView[];
}> {
  const [settingsRead, active] = await Promise.all([
    readSettingsFile(),
    activeLibraryPath(),
  ]);
  let library = await scanLibrary(active ?? undefined);
  if (active !== null && !library.missing) {
    const reconciliation = await reconcileMovedDocuments(active, library.documents);
    if (reconciliation.tabs.length > 0 || reconciliation.recentChanged) {
      library = await scanLibrary(active);
    }
  }
  const sessionRead = await readSessionWithOverrides();
  const session = sessionRead.session;
  // Authorize any guest `.md` tabs in the session so lazy opening a background
  // Markdown tab later passes the allowlist without blocking startup on reads.
  await Promise.all(
    session.tabs
      .filter((tab) => isMarkdownPath(tab.packagePath))
      .map((tab) => authorizeMarkdownPath(tab.packagePath)),
  );
  // Only open the active tab eagerly during bootstrap; background tabs are
  // hydrated lazily when the user switches to them so startup work is O(1)
  // regardless of how many large notes are left open in the tab strip.
  const activeTab =
    session.tabs.find((tab) => tab.packagePath === session.activeTab) ??
    session.tabs[0] ??
    null;
  const tabsToOpen = activeTab === null ? [] : [activeTab];
  const tabResults = await Promise.all(
    tabsToOpen.map(async (tab) => {
      // A `.md` tab is a guest file, re-read from its own path. It never goes
      // through the package store, lock, schema validation, or recent manifest.
      if (isMarkdownPath(tab.packagePath)) {
        const read = await readMarkdownFile(tab.packagePath);
        const file: MarkdownFileView = read.ok
          ? read.file
          : {
              path: tab.packagePath,
              title: markdownFileTitle(tab.packagePath),
              markdown: '',
              base: null,
              readOnly: true,
              error: read.message ?? 'The Markdown file could not be read.',
            };
        return { kind: 'markdown' as const, file };
      }
      try {
        const opened = await openStore(tab.packagePath);
        if ('recovery' in opened) {
          return { kind: 'recovery' as const, recovery: opened.recovery };
        }
        if ('error' in opened) {
          return {
            kind: 'recovery' as const,
            recovery: recoveryViewForError(tab.packagePath, opened.error),
          };
        }
        return { kind: 'document' as const, snapshot: opened.snapshot };
      } catch (error) {
        return {
          kind: 'recovery' as const,
          recovery: recoveryViewForError(
            tab.packagePath,
            error instanceof Error ? error.message : String(error),
          ),
        };
      }
    }),
  );
  const openDocuments: OpenDocumentSnapshot[] = [];
  const markdownFiles: MarkdownFileView[] = [];
  const recoveries: RecoveryDocumentView[] = [];
  for (const result of tabResults) {
    if (result.kind === 'markdown') markdownFiles.push(result.file);
    else if (result.kind === 'recovery') recoveries.push(result.recovery);
    else openDocuments.push(result.snapshot);
  }
  // S2-2: move any session-only override into the durable map keyed by the
  // canonical document id (path fallback when a package cannot be opened).
  const documentIdByPath = new Map(
    openDocuments.map((snapshot) => [snapshot.packagePath, snapshot.document.id]),
  );
  const migrated = await migrateLegacySessionOverrides(
    appSupportDir(),
    sessionRead.legacyOverrides,
    documentIdByPath,
  );
  return {
    library,
    settings: settingsRead.settings,
    settingsStatus: settingsRead.status,
    documentSettings: migrated.entries,
    documentSettingsStatus: migrated.status,
    // Computed after the one-time session migration so a backup written by it
    // is visible on the first Data page. A read-only scan, never a write.
    documentSettingsBackup: await findNewestValidDocumentSettingsBackup(appSupportDir()),
    session,
    openDocuments,
    markdownFiles,
    recoveries,
  };
}
