/**
 * Document-family IPC: open/save/apply, backups, trash, reveal, and image
 * imports. Argument guards and response shapes are unchanged from the previous
 * inline `registerIpc()` implementation.
 */

import { app, dialog, shell } from 'electron';
import { basename, join, resolve } from 'node:path';
import type { RevealResult } from '../../shared/api.js';
import { IMAGE_EXTENSIONS } from '../../shared/images.js';
import {
  applyCommand,
  assetIdsInBackups,
  closeDocument,
  copyImageAsset,
  defaultRestoreDestination,
  importImageBytes,
  importImageFile,
  isInsideKnownLibrary,
  libraryRootForPath,
  listBackups,
  openDocument,
  reloadDocument,
  removeMissingDocument,
  restoreBackup,
  restoreNewestBackup,
  saveDocument,
  extractChapterToNote,
  saveDocumentCopy,
  takeOverStaleLock,
  trashDocument,
  trashPreflight,
  trashUnusedImage,
} from '../library.js';
import { handleFromMainWindow, type MainWindowProvider } from './handle.js';

export function registerDocumentIpc(getMainWindow: MainWindowProvider): void {
  handleFromMainWindow(getMainWindow, 'document:trash-preflight', (_event, packagePath: unknown) => {
    if (typeof packagePath !== 'string' || packagePath.length === 0) {
      return {
        packagePath: '',
        title: 'Untitled',
        status: 'missing' as const,
        documentId: null,
        liveLock: false,
        lock: null,
        open: false,
        canTrash: false,
        reason: 'No document path was provided.',
      };
    }
    return trashPreflight(packagePath);
  });

  handleFromMainWindow(getMainWindow, 'document:trash', async (_event, packagePath: unknown) => {
    if (typeof packagePath !== 'string' || packagePath.length === 0) {
      return {
        ok: false as const,
        code: 'unknown' as const,
        message: 'No document path was provided.',
      };
    }
    return trashDocument(packagePath, (target) => shell.trashItem(target));
  });

  handleFromMainWindow(
    getMainWindow,
    'document:remove-missing',
    async (_event, packagePath: unknown, documentId: unknown) => {
      if (typeof packagePath !== 'string' || packagePath.length === 0) {
        return { ok: false as const, message: 'No document path was provided.' };
      }
      return removeMissingDocument(
        packagePath,
        typeof documentId === 'string' && documentId.length > 0 ? documentId : null,
      );
    },
  );

  handleFromMainWindow(getMainWindow, 'document:open', (_event, packagePath: string) =>
    openDocument(packagePath),
  );

  handleFromMainWindow(getMainWindow, 'document:take-over-lock', (_event, packagePath: string) =>
    takeOverStaleLock(packagePath),
  );

  handleFromMainWindow(getMainWindow, 'document:apply', (_event, packagePath: string, command) =>
    applyCommand(packagePath, command),
  );

  handleFromMainWindow(getMainWindow, 'document:save', (_event, packagePath: string, options) =>
    saveDocument(packagePath, options),
  );

  handleFromMainWindow(
    getMainWindow,
    'document:extract-chapter',
    async (_event, packagePath: string, chapterId: string, title?: string) => {
      if (typeof packagePath !== 'string' || typeof chapterId !== 'string' || chapterId.length === 0) {
        return { ok: false as const, message: 'Invalid chapter extraction request.' };
      }
      return extractChapterToNote(
        packagePath,
        chapterId,
        typeof title === 'string' ? title : undefined,
      );
    },
  );

  handleFromMainWindow(getMainWindow, 'document:save-copy', async (_event, packagePath: string) => {
    const win = getMainWindow();
    if (win === null || win.isDestroyed()) {
      return { ok: false as const, message: 'The window is not available.' };
    }
    const base = join(
      (await libraryRootForPath(packagePath)) ?? app.getPath('documents'),
      `${basename(packagePath) || 'document'} copy`,
    );
    const choice = await dialog.showSaveDialog(win, {
      title: 'Save a copy',
      buttonLabel: 'Save copy',
      defaultPath: base,
      properties: ['createDirectory', 'showOverwriteConfirmation'],
    });
    if (choice.canceled || choice.filePath === undefined || choice.filePath.length === 0) {
      return { ok: false as const, canceled: true };
    }
    const result = await saveDocumentCopy(packagePath, choice.filePath);
    if (result.ok && result.snapshot === undefined) {
      // A copy outside the library cannot be opened in-app; show it instead.
      shell.showItemInFolder(join(result.packagePath, 'document.json'));
    }
    return result;
  });

  handleFromMainWindow(getMainWindow, 'document:reload', (_event, packagePath: string) =>
    reloadDocument(packagePath),
  );

  handleFromMainWindow(getMainWindow, 'document:list-backups', (_event, packagePath: string) =>
    listBackups(packagePath),
  );

  handleFromMainWindow(
    getMainWindow,
    'document:restore-backup',
    async (_event, packagePath: string, sourcePath: string) => {
      const win = getMainWindow();
      if (win === null || win.isDestroyed()) {
        return {
          ok: false as const,
          code: 'unknown' as const,
          message: 'The window is not available.',
        };
      }
      // Validate the source before opening a destination picker: the renderer
      // may only restore one of the backups currently listed for this package.
      const listing = await listBackups(packagePath);
      if (!listing.ok) {
        return { ok: false as const, code: 'unknown' as const, message: listing.message };
      }
      const requested = typeof sourcePath === 'string' ? resolve(sourcePath) : '';
      const source = listing.backups.find(
        (backup) => backup.valid && resolve(backup.sourcePath) === requested,
      );
      if (source === undefined) {
        return {
          ok: false as const,
          code: 'invalid-source' as const,
          message: 'That backup is not one of the valid backups for this document.',
        };
      }
      const defaultPath = await defaultRestoreDestination(packagePath);
      const choice = await dialog.showSaveDialog(win, {
        title: 'Restore backup as a copy',
        buttonLabel: 'Restore copy',
        defaultPath,
        properties: ['createDirectory'],
      });
      if (choice.canceled || choice.filePath === undefined || choice.filePath.length === 0) {
        return { ok: false as const, canceled: true };
      }
      const result = await restoreBackup(packagePath, source.sourcePath, choice.filePath);
      if (result.ok && result.snapshot === undefined) {
        // The restored package is always inside the library; this is only a
        // fallback for an unexpected open failure.
        shell.showItemInFolder(join(result.packagePath, 'document.json'));
      }
      return result;
    },
  );

  handleFromMainWindow(
    getMainWindow,
    'document:restore-newest-backup',
    (_event, packagePath: unknown) => {
      if (typeof packagePath !== 'string' || packagePath.length === 0) {
        return {
          ok: false as const,
          code: 'unknown' as const,
          message: 'No document path was provided.',
        };
      }
      return restoreNewestBackup(packagePath);
    },
  );

  handleFromMainWindow(
    getMainWindow,
    'document:close',
    async (_event, packagePath: string, options: { save: boolean }) => {
      await closeDocument(packagePath, options);
    },
  );

  handleFromMainWindow(getMainWindow, 'document:reveal', async (_event, packagePath: unknown): Promise<RevealResult> => {
    if (typeof packagePath !== 'string' || packagePath.length === 0) {
      return { ok: false, message: 'No document path was provided.' };
    }
    if (!(await isInsideKnownLibrary(packagePath))) {
      return { ok: false, message: 'Document is outside the known NoteForest libraries.' };
    }
    shell.showItemInFolder(join(packagePath, 'document.json'));
    return { ok: true };
  });

  handleFromMainWindow(getMainWindow, 'document:import-image', async (_event, packagePath: unknown) => {
    if (typeof packagePath !== 'string' || packagePath.length === 0) {
      return { ok: false as const, message: 'No document path was provided.' };
    }
    const win = getMainWindow();
    if (win === null || win.isDestroyed()) {
      return { ok: false as const, message: 'The window is not available.' };
    }
    const choice = await dialog.showOpenDialog(win, {
      title: 'Insert image',
      buttonLabel: 'Insert',
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: [...IMAGE_EXTENSIONS] }],
    });
    const filePath = choice.filePaths[0];
    if (choice.canceled || filePath === undefined) {
      return { ok: false as const, canceled: true, message: 'No image selected.' };
    }
    return importImageFile(packagePath, filePath);
  });

  handleFromMainWindow(
    getMainWindow,
    'document:import-image-bytes',
    (_event, packagePath: unknown, input: unknown) => {
      if (typeof packagePath !== 'string' || packagePath.length === 0) {
        return { ok: false as const, message: 'No document path was provided.' };
      }
      if (typeof input !== 'object' || input === null) {
        return { ok: false as const, message: 'No image data was provided.' };
      }
      return importImageBytes(packagePath, input as Parameters<typeof importImageBytes>[1]);
    },
  );

  handleFromMainWindow(
    getMainWindow,
    'document:copy-image-asset',
    (_event, sourcePackagePath: unknown, targetPackagePath: unknown, assetId: unknown) => {
      if (typeof sourcePackagePath !== 'string' || sourcePackagePath.length === 0) {
        return { ok: false as const, message: 'No source document path was provided.' };
      }
      if (typeof targetPackagePath !== 'string' || targetPackagePath.length === 0) {
        return { ok: false as const, message: 'No destination document path was provided.' };
      }
      if (typeof assetId !== 'string' || assetId.length === 0) {
        return { ok: false as const, message: 'No image asset was provided.' };
      }
      return copyImageAsset(sourcePackagePath, targetPackagePath, assetId);
    },
  );

  // Unused-image cleanup (DR1b). The scan is read-only; the trash is the only
  // destructive step and it always goes through the OS Trash, never `unlink`.
  handleFromMainWindow(getMainWindow, 'document:backup-asset-ids', (_event, packagePath: unknown) => {
    if (typeof packagePath !== 'string' || packagePath.length === 0) {
      return { ok: false as const, message: 'No note was provided.' };
    }
    return assetIdsInBackups(packagePath);
  });

  handleFromMainWindow(
    getMainWindow,
    'document:trash-unused-image',
    (_event, packagePath: unknown, assetId: unknown) => {
      if (typeof packagePath !== 'string' || packagePath.length === 0) {
        return { ok: false as const, code: 'not-open' as const, message: 'No note was provided.' };
      }
      if (typeof assetId !== 'string' || assetId.length === 0) {
        return {
          ok: false as const,
          code: 'not-found' as const,
          message: 'No image was provided.',
        };
      }
      return trashUnusedImage(packagePath, assetId, (target) => shell.trashItem(target));
    },
  );
}
