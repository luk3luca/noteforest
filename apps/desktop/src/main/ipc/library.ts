/**
 * Library-family IPC: bootstrap, library roots, vault entries, and drafts.
 *
 * These handlers register through `handleFromMainWindow` so only the app's
 * main window can reach them. Argument guards are unchanged from the previous
 * inline `registerIpc()` implementation.
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { app, dialog, shell } from 'electron';
import type {
  BootstrapResult,
  CreateLibraryInput,
  LibrarySearchHit,
  LibrarySearchResult,
  RevealResult,
} from '../../shared/api.js';
import {
  activeLibraryPath,
  bootstrap,
  chooseDraftLibrary,
  createDocument,
  createDraftSession,
  createLibraryRoot,
  createVaultFolder,
  isInsideKnownLibrary,
  isKnownLibraryDirectory,
  isKnownLibraryRoot,
  locateLibraryRoot,
  materializeDraftSession,
  moveVaultEntry,
  openLibraryPath,
  refreshLibrary,
  removeRecentLibraryRoot,
  renameVaultFolder,
  scanLibrary,
  seedDocument,
  switchLibraryRoot,
} from '../library.js';
import { handleFromMainWindow, type MainWindowProvider } from './handle.js';
import { renameDocumentPackage } from '../vault-ops.js';

/** Native directory picker used by the library open/create/locate flows. */
async function chooseLibraryDirectory(
  getMainWindow: MainWindowProvider,
  title: string,
  buttonLabel: string,
  defaultPath?: string,
): Promise<string | null> {
  const win = getMainWindow();
  if (win === null || win.isDestroyed()) return null;
  const choice = await dialog.showOpenDialog(win, {
    title,
    buttonLabel,
    ...(defaultPath === undefined ? {} : { defaultPath }),
    properties: ['openDirectory', 'createDirectory'],
  });
  const folder = choice.filePaths[0];
  if (choice.canceled || folder === undefined || folder.trim().length === 0) return null;
  return folder;
}

function libraryActionFailure(error: unknown): { ok: false; message: string } {
  return {
    ok: false,
    message: error instanceof Error && error.message.length > 0 ? error.message : String(error),
  };
}

export function registerLibraryIpc(
  getMainWindow: MainWindowProvider,
  consumePrewarmedBootstrap?: () => ReturnType<typeof bootstrap> | null,
): void {
  handleFromMainWindow(getMainWindow, 'app:bootstrap', async (): Promise<BootstrapResult> => {
    const prewarmed = consumePrewarmedBootstrap?.() ?? null;
    const restored = await (prewarmed ?? bootstrap());
    return {
      library: restored.library,
      session: restored.session,
      settings: restored.settings,
      settingsStatus: restored.settingsStatus,
      documentSettings: restored.documentSettings,
      documentSettingsStatus: restored.documentSettingsStatus,
      documentSettingsBackup: restored.documentSettingsBackup,
      openDocuments: restored.openDocuments,
      markdownFiles: restored.markdownFiles,
      recoveries: restored.recoveries,
      appVersion: app.getVersion(),
      platform: process.platform,
    };
  });

  // The renderer asks for a scan only on an explicit action (bootstrap is
  // separate, Refresh goes through `library:refresh`), so it never sees a
  // cached title or tree from before its own mutation.
  handleFromMainWindow(getMainWindow, 'library:scan', async (_event, root?: unknown) => {
    if (root === undefined) return scanLibrary(undefined, { force: true });
    if (typeof root !== 'string' || root.length === 0) {
      throw new Error('No library root was provided.');
    }
    if (!(await isKnownLibraryRoot(root))) {
      throw new Error('Library root is outside the known NoteForest libraries.');
    }
    return scanLibrary(root, { force: true });
  });

  handleFromMainWindow(
    getMainWindow,
    'library:search',
    async (_event, input: unknown): Promise<LibrarySearchResult> => {
      const payload =
        typeof input === 'object' && input !== null
          ? (input as { query?: unknown; wholeWord?: unknown })
          : {};
      const query = typeof payload.query === 'string' ? payload.query.trim().replace(/\s+/g, ' ') : '';
      if (query.length === 0) return { hits: [], truncated: false };
      const wholeWord = payload.wholeWord === true;
      const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+');
      const pattern = wholeWord ? `\\b${escaped}\\b` : escaped;
      const regex = new RegExp(pattern, 'gi');
      const view = await scanLibrary(undefined, { force: false });
      const hits: LibrarySearchHit[] = [];
      const limit = 100;
      let truncated = false;

      const extractStrings = (node: unknown, out: string[]): void => {
        if (typeof node !== 'object' || node === null) return;
        const record = node as { text?: unknown; attrs?: Record<string, unknown>; children?: unknown[] };
        if (typeof record.text === 'string' && record.text.length > 0) out.push(record.text);
        if (typeof record.attrs?.['latex'] === 'string' && record.attrs['latex'].length > 0) {
          out.push(record.attrs['latex']);
        }
        if (Array.isArray(record.children)) {
          for (const child of record.children) extractStrings(child, out);
        }
      };

      for (const entry of view.documents) {
        if (entry.status !== 'ok') continue;
        let raw: string;
        try {
          raw = await readFile(join(entry.packagePath, 'document.json'), 'utf8');
        } catch {
          continue;
        }
        let parsed: {
          title?: unknown;
          blocks?: Record<string, { id?: unknown; content?: unknown }>;
        };
        try {
          parsed = JSON.parse(raw) as typeof parsed;
        } catch {
          continue;
        }
        const documentTitle =
          typeof parsed.title === 'string' && parsed.title.trim().length > 0
            ? parsed.title
            : entry.title;
        for (const [blockId, block] of Object.entries(parsed.blocks ?? {})) {
          const parts: string[] = [];
          extractStrings(block.content, parts);
          const full = parts.join(' ').replace(/\s+/g, ' ').trim();
          if (full.length === 0) continue;
          regex.lastIndex = 0;
          const match = regex.exec(full);
          if (match === null) continue;
          if (hits.length >= limit) {
            truncated = true;
            return { hits, truncated };
          }
          const start = Math.max(0, match.index - 32);
          const end = Math.min(full.length, match.index + match[0].length + 48);
          const snippet = `${start > 0 ? '…' : ''}${full.slice(start, end)}${end < full.length ? '…' : ''}`;
          const offsetDelta = start > 0 ? 1 : 0;
          hits.push({
            packagePath: entry.packagePath,
            documentTitle,
            blockId,
            blockTitle: full.slice(0, 60),
            snippet,
            matchStart: match.index - start + offsetDelta,
            matchEnd: match.index - start + offsetDelta + match[0].length,
          });
        }
      }
      return { hits, truncated };
    },
  );

  handleFromMainWindow(getMainWindow, 'library:open', async () => {
    const folder = await chooseLibraryDirectory(getMainWindow, 'Open folder as library', 'Open Library');
    if (folder === null) {
      return { ok: false as const, canceled: true, message: 'No folder was chosen.' };
    }
    try {
      return await openLibraryPath(folder);
    } catch (error) {
      return libraryActionFailure(error);
    }
  });

  handleFromMainWindow(getMainWindow, 'library:choose-parent', async () => {
    const folder = await chooseLibraryDirectory(getMainWindow, 'Choose parent folder', 'Choose');
    if (folder === null) return { canceled: true as const };
    return { canceled: false as const, path: folder };
  });

  handleFromMainWindow(getMainWindow, 'library:create-root', async (_event, input: unknown) => {
    try {
      return await createLibraryRoot(input as CreateLibraryInput);
    } catch (error) {
      return libraryActionFailure(error);
    }
  });

  handleFromMainWindow(getMainWindow, 'library:switch', async (_event, libraryPath: unknown) => {
    if (typeof libraryPath !== 'string' || libraryPath.length === 0) {
      return { ok: false as const, message: 'No library path was provided.' };
    }
    try {
      return await switchLibraryRoot(libraryPath);
    } catch (error) {
      return libraryActionFailure(error);
    }
  });

  handleFromMainWindow(getMainWindow, 'library:remove-recent', async (_event, libraryPath: unknown) => {
    if (typeof libraryPath !== 'string' || libraryPath.length === 0) {
      return { ok: false as const, message: 'No library path was provided.' };
    }
    try {
      return await removeRecentLibraryRoot(libraryPath);
    } catch (error) {
      return libraryActionFailure(error);
    }
  });

  handleFromMainWindow(getMainWindow, 'library:locate', async (_event, missingPath: unknown) => {
    if (typeof missingPath !== 'string' || missingPath.length === 0) {
      return { ok: false as const, message: 'No missing library path was provided.' };
    }
    const folder = await chooseLibraryDirectory(getMainWindow, 'Locate library', 'Use this folder');
    if (folder === null) {
      return { ok: false as const, canceled: true, message: 'No folder was chosen.' };
    }
    try {
      return await locateLibraryRoot(missingPath, folder);
    } catch (error) {
      return libraryActionFailure(error);
    }
  });

  handleFromMainWindow(getMainWindow, 'library:refresh', () => refreshLibrary());

  handleFromMainWindow(getMainWindow, 'vault:create-folder', (_event, input: unknown) => {
    if (typeof input !== 'object' || input === null) {
      return { ok: false as const, code: 'invalid-name' as const, message: 'Enter a folder name.' };
    }
    const candidate = input as { parentPath?: unknown; name?: unknown };
    return createVaultFolder({
      parentPath: typeof candidate.parentPath === 'string' ? candidate.parentPath : '',
      name: typeof candidate.name === 'string' ? candidate.name : '',
    });
  });

  handleFromMainWindow(getMainWindow, 'vault:rename-folder', (_event, folderPath: unknown, name: unknown) => {
    if (typeof folderPath !== 'string' || folderPath.length === 0) {
      return { ok: false as const, code: 'not-found' as const, message: 'No folder path was provided.' };
    }
    return renameVaultFolder(folderPath, typeof name === 'string' ? name : '');
  });

  handleFromMainWindow(
    getMainWindow,
    'vault:rename-document-package',
    (_event, packagePath: unknown, title: unknown) => {
      if (typeof packagePath !== 'string' || packagePath.length === 0) {
        return {
          ok: false as const,
          code: 'not-found' as const,
          message: 'No document path was provided.',
        };
      }
      return renameDocumentPackage(packagePath, typeof title === 'string' ? title : '');
    },
  );

  handleFromMainWindow(getMainWindow, 'vault:move', (_event, input: unknown) => {
    if (typeof input !== 'object' || input === null) {
      return { ok: false as const, code: 'not-found' as const, message: 'No entry was chosen.' };
    }
    const candidate = input as { sourcePath?: unknown; targetFolderPath?: unknown };
    return moveVaultEntry({
      sourcePath: typeof candidate.sourcePath === 'string' ? candidate.sourcePath : '',
      targetFolderPath:
        typeof candidate.targetFolderPath === 'string' ? candidate.targetFolderPath : '',
    });
  });

  handleFromMainWindow(
    getMainWindow,
    'vault:reveal',
    async (_event, target: unknown): Promise<RevealResult> => {
      if (typeof target !== 'string' || target.length === 0) {
        return { ok: false, message: 'No path was provided.' };
      }
      if (!(await isInsideKnownLibrary(target))) {
        return { ok: false, message: 'That item is outside the known NoteForest libraries.' };
      }
      shell.showItemInFolder(target);
      return { ok: true };
    },
  );

  handleFromMainWindow(getMainWindow, 'library:create', (_event, input: { title?: string }) =>
    createDocument(input ?? {}),
  );

  // L3: a draft is in-memory only; nothing is written until materialization.
  // A folder target only chooses where the first package appears.
  handleFromMainWindow(getMainWindow, 'draft:create', (_event, input: unknown) => {
    if (typeof input !== 'object' || input === null || !('targetFolderPath' in input)) {
      return createDraftSession();
    }
    const { targetFolderPath } = input as { targetFolderPath?: unknown };
    if (targetFolderPath === undefined) return createDraftSession();
    if (typeof targetFolderPath !== 'string' || targetFolderPath.trim().length === 0) {
      return {
        ok: false as const,
        message: 'Choose a folder inside the library for this note.',
      };
    }
    return createDraftSession({ targetFolderPath });
  });

  handleFromMainWindow(getMainWindow, 'draft:materialize', (_event, documentKey: unknown) => {
    if (typeof documentKey !== 'string' || documentKey.length === 0) {
      return {
        ok: false as const,
        code: 'unknown' as const,
        message: 'No draft was provided.',
      };
    }
    return materializeDraftSession(documentKey);
  });

  handleFromMainWindow(getMainWindow, 'draft:choose-library', async (_event, documentKey: unknown) => {
    if (typeof documentKey !== 'string' || documentKey.length === 0) {
      return { ok: false as const, message: 'No draft was provided.' };
    }
    const folder = await chooseLibraryDirectory(
      getMainWindow,
      'Choose a library for this note',
      'Use this library',
    );
    if (folder === null) {
      return { ok: false as const, canceled: true, message: 'No folder was chosen.' };
    }
    return chooseDraftLibrary(documentKey, folder);
  });

  handleFromMainWindow(getMainWindow, 'library:reveal', async (_event, libraryPath?: unknown): Promise<RevealResult> => {
    if (libraryPath !== undefined && (typeof libraryPath !== 'string' || libraryPath.length === 0)) {
      return { ok: false, message: 'No library path was provided.' };
    }
    const target = libraryPath !== undefined ? libraryPath : await activeLibraryPath();
    if (target === null || target.length === 0) {
      return { ok: false, message: 'No library is open.' };
    }
    if (!(await isKnownLibraryDirectory(target))) {
      return {
        ok: false,
        message: 'Library is outside the known NoteForest libraries or is not a directory.',
      };
    }
    const message = await shell.openPath(target);
    return message.length === 0 ? { ok: true } : { ok: false, message };
  });

  handleFromMainWindow(
    getMainWindow,
    'debug:seed',
    async (_event, kind: 'demo' | 'performance' | 'performance-1000' | 'performance-anchors' | 'performance-mixed' | 'performance-mixed-2000') =>
      seedDocument(kind),
  );
}
