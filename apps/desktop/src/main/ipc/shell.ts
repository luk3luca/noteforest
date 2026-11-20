/**
 * Shell/system/export IPC: native text commands, window state, system info and
 * the export sheet's folder/PDF helpers. The export service and the authorized
 * directory set stay owned by `index.ts`; only the handlers move here. Guards
 * and return shapes are unchanged from the previous inline `registerIpc()`.
 */

import { app, dialog, shell } from 'electron';
import { stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import type { ExportDefaults, RevealResult, TextEditCommand, WindowState } from '../../shared/api.js';
import { resolveExportDefaultFolder } from '../../shared/export.js';
import { readSettings } from '../library.js';
import { handleFromMainWindow, type MainWindowProvider } from './handle.js';

export interface ShellIpcDeps {
  /** Authorize and canonicalize an export directory (owned by `index.ts`). */
  authorizeExportDir(directory: string): Promise<void>;
  /** True only for PDFs exported in this session (the export service). */
  isCompletedExport(outputPath: string): Promise<boolean>;
}

export function registerShellIpc(
  getMainWindow: MainWindowProvider,
  deps: ShellIpcDeps,
): void {
  /**
   * The renderer-owned editor context menu runs the platform edit command.
   * Focus is restored by the renderer before this invoke, so Cut/Copy/Paste
   * act on the control that was right-clicked and keep rich text plus the
   * native undo stack. Only the three fixed commands are accepted.
   */
  handleFromMainWindow(getMainWindow, 'shell:edit-text-command', (event, command: unknown) => {
    if (command !== 'cut' && command !== 'copy' && command !== 'paste') {
      throw new Error('unknown text edit command');
    }
    const target: TextEditCommand = command;
    if (target === 'cut') event.sender.cut();
    else if (target === 'copy') event.sender.copy();
    else event.sender.paste();
  });

  handleFromMainWindow(getMainWindow, 'window:set-state', (_event, state: WindowState) => {
    const win = getMainWindow();
    if (win === null || win.isDestroyed()) return;
    win.setDocumentEdited(Boolean(state.dirty));
    const safeTitle = state.title.trim().length > 0 ? state.title : 'NoteForest';
    win.setTitle(`${safeTitle} — NoteForest`);
    win.setRepresentedFilename(state.representedPath ?? '');
  });

  handleFromMainWindow(getMainWindow, 'system:info', () => ({
    electron: process.versions.electron ?? 'unknown',
    chrome: process.versions.chrome ?? 'unknown',
    appVersion: app.getVersion(),
    platform: process.platform,
  }));

  // Batch A export sheet: the folder picker is the only native surface. The
  // renderer owns the filename and the in-sheet overwrite decision; the job
  // engine still refuses to clobber for `overwrite: false`.
  //
  // R4: the global `export.folder` setting is the source of truth. A missing
  // setting means the OS Documents folder. Choosing a folder in the sheet is a
  // per-export decision and never writes the setting.
  handleFromMainWindow(getMainWindow, 'export:defaults', async (): Promise<ExportDefaults> => {
    let folder: string | null = null;
    try {
      folder = (await readSettings()).export.folder;
    } catch {
      folder = null;
    }
    const resolvedFolder = resolveExportDefaultFolder(folder, app.getPath('documents'));
    await deps.authorizeExportDir(resolvedFolder);
    return { folder: resolvedFolder };
  });

  handleFromMainWindow(getMainWindow, 'export:choose-folder', async (_event, input: unknown) => {
    const win = getMainWindow();
    if (win === null || win.isDestroyed()) return { canceled: true as const };
    const requestedPath =
      typeof input === 'object' &&
      input !== null &&
      typeof (input as { defaultPath?: unknown }).defaultPath === 'string' &&
      (input as { defaultPath: string }).defaultPath.length > 0
        ? (input as { defaultPath: string }).defaultPath
        : null;
    const choice = await dialog.showOpenDialog(win, {
      title: 'Choose export folder',
      buttonLabel: 'Choose',
      defaultPath: requestedPath ?? app.getPath('documents'),
      properties: ['openDirectory', 'createDirectory'],
    });
    const folderPath = choice.filePaths[0];
    if (choice.canceled || folderPath === undefined || folderPath.trim().length === 0) {
      return { canceled: true as const };
    }
    await deps.authorizeExportDir(folderPath);
    return { canceled: false as const, folderPath };
  });

  handleFromMainWindow(getMainWindow, 'export:path-exists', async (_event, outputPath: unknown) => {
    if (typeof outputPath !== 'string' || !isAbsolute(outputPath) || !/\.pdf$/i.test(outputPath)) {
      return { exists: false };
    }
    try {
      await stat(outputPath);
      return { exists: true };
    } catch {
      return { exists: false };
    }
  });

  handleFromMainWindow(getMainWindow, 'export:open', async (_event, outputPath: unknown): Promise<RevealResult> => {
    if (typeof outputPath !== 'string' || !isAbsolute(outputPath) || !/\.pdf$/i.test(outputPath)) {
      return { ok: false, message: 'No PDF path was provided.' };
    }
    if (!(await deps.isCompletedExport(outputPath))) {
      return { ok: false, message: 'That PDF was not exported in this session.' };
    }
    const message = await shell.openPath(outputPath);
    return message.length === 0 ? { ok: true } : { ok: false, message };
  });

  handleFromMainWindow(getMainWindow, 'export:reveal', (_event, outputPath: unknown): RevealResult => {
    if (typeof outputPath !== 'string' || !isAbsolute(outputPath) || !/\.pdf$/i.test(outputPath)) {
      return { ok: false, message: 'No PDF path was provided.' };
    }
    shell.showItemInFolder(outputPath);
    return { ok: true };
  });
}
