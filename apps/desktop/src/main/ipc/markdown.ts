/**
 * Markdown-family IPC: open, read, save, image resolution and reveal.
 *
 * Guest `.md` files are ordinary files, not packages: no store, lock, revision,
 * recent entry or document-settings write is involved. Argument guards and
 * response shapes are unchanged from the previous inline `registerIpc()`.
 */

import { dialog, shell } from 'electron';
import { isAbsolute } from 'node:path';
import type { MarkdownSaveInput, RevealResult } from '../../shared/api.js';
import { isMarkdownFileName } from '../../shared/markdown.js';
import { appSupportDir, isInsideKnownLibrary } from '../library.js';
import {
  authorizeMarkdownPath,
  isAuthorizedMarkdownPath,
  readMarkdownFile,
  resolveMarkdownImage,
  saveMarkdownFile,
} from '../markdown-file.js';
import { handleFromMainWindow, type MainWindowProvider } from './handle.js';

export function registerMarkdownIpc(getMainWindow: MainWindowProvider): void {
  handleFromMainWindow(getMainWindow, 'markdown:open', async () => {
    const win = getMainWindow();
    if (win === null || win.isDestroyed()) {
      return { ok: false as const, message: 'The window is not available.' };
    }
    const choice = await dialog.showOpenDialog(win, {
      title: 'Open Markdown',
      buttonLabel: 'Open',
      properties: ['openFile'],
      filters: [{ name: 'Markdown', extensions: ['md', 'markdown', 'mdown', 'mkd'] }],
    });
    const filePath = choice.filePaths[0];
    if (choice.canceled || filePath === undefined) {
      return { ok: false as const, canceled: true, message: 'No Markdown file was chosen.' };
    }
    await authorizeMarkdownPath(filePath);
    return readMarkdownFile(filePath);
  });

  handleFromMainWindow(getMainWindow, 'markdown:read', async (_event, filePath: unknown) => {
    if (typeof filePath !== 'string' || filePath.length === 0) {
      return { ok: false as const, message: 'No Markdown path was provided.' };
    }
    if (!(await isAuthorizedMarkdownPath(filePath, isInsideKnownLibrary))) {
      return {
        ok: false as const,
        message: 'That Markdown file is not open or inside a known library.',
      };
    }
    return readMarkdownFile(filePath);
  });

  handleFromMainWindow(getMainWindow, 'markdown:save', async (_event, input: unknown) => {
    if (typeof input !== 'object' || input === null) {
      return { ok: false as const, code: 'unknown' as const, message: 'No Markdown save was provided.' };
    }
    const candidate = input as {
      path?: unknown;
      markdown?: unknown;
      base?: unknown;
      overwriteExternal?: unknown;
    };
    if (typeof candidate.path !== 'string' || candidate.path.length === 0) {
      return { ok: false as const, code: 'unknown' as const, message: 'No Markdown path was provided.' };
    }
    if (!(await isAuthorizedMarkdownPath(candidate.path, isInsideKnownLibrary))) {
      return {
        ok: false as const,
        code: 'unknown' as const,
        message: 'That Markdown file is not open or inside a known library.',
      };
    }
    if (typeof candidate.markdown !== 'string') {
      return { ok: false as const, code: 'unknown' as const, message: 'No Markdown content was provided.' };
    }
    let base = null;
    if (candidate.base !== null) {
      if (typeof candidate.base !== 'object' || candidate.base === null) {
        return { ok: false as const, code: 'unknown' as const, message: 'No Markdown base was provided.' };
      }
      const fingerprint = candidate.base as { mtimeMs?: unknown; size?: unknown; hash?: unknown };
      if (
        typeof fingerprint.mtimeMs !== 'number' ||
        typeof fingerprint.size !== 'number' ||
        typeof fingerprint.hash !== 'string'
      ) {
        return { ok: false as const, code: 'unknown' as const, message: 'No Markdown base was provided.' };
      }
      base = { mtimeMs: fingerprint.mtimeMs, size: fingerprint.size, hash: fingerprint.hash };
    }
    const saveInput: MarkdownSaveInput = {
      path: candidate.path,
      markdown: candidate.markdown,
      base,
      overwriteExternal: candidate.overwriteExternal === true,
    };
    return saveMarkdownFile(saveInput, { appSupportDir: appSupportDir() });
  });

  handleFromMainWindow(getMainWindow, 'markdown:resolve-image', (_event, filePath: unknown, source: unknown) => {
    if (typeof filePath !== 'string' || filePath.length === 0) {
      return { ok: false, reason: 'The Markdown file is not open.' };
    }
    if (typeof source !== 'string') {
      return { ok: false, reason: 'The image has no source.' };
    }
    return resolveMarkdownImage(filePath, source);
  });

  handleFromMainWindow(getMainWindow, 'markdown:reveal', async (_event, filePath: unknown): Promise<RevealResult> => {
    if (typeof filePath !== 'string' || filePath.length === 0 || !isAbsolute(filePath)) {
      return { ok: false, message: 'No Markdown path was provided.' };
    }
    if (!isMarkdownFileName(filePath)) {
      return { ok: false, message: 'That is not a Markdown file.' };
    }
    if (!(await isAuthorizedMarkdownPath(filePath, isInsideKnownLibrary))) {
      return { ok: false, message: 'That Markdown file is not open or inside a known library.' };
    }
    shell.showItemInFolder(filePath);
    return { ok: true };
  });
}
