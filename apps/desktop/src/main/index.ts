import { BrowserWindow, app, dialog, ipcMain, nativeTheme, session } from 'electron';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { realpath } from 'node:fs/promises';
import type { FlushResult, MarkdownFlushResult, MenuCommand } from '../shared/api.js';
import { resolveExportDefaultFolder } from '../shared/export.js';
import { normalizeFlushResult, normalizeMarkdownFlushResult } from '../shared/flush.js';
import { appSupportDir, bootstrap, closeAllStores, dirtyDocuments, discardAllDraftSessions, readSettings, saveAllDirty } from './library.js';
import { attachTextContextMenu, installApplicationMenu } from './menu.js';
import { flushDecision, quitCanProceed } from './lifecycle.js';
import { installE2EDialogGuard } from './dialog-guard.js';
import { installAssetProtocol, registerAssetScheme } from './asset-protocol.js';
import { installMarkdownProtocol, registerMarkdownScheme } from './markdown-protocol.js';
import { createExportService, installExportIpc } from './export-service.js';
import type { PrintPageTarget } from './export-window.js';
import { resolveWindowTheme, type WindowThemePalette } from './window-theme.js';
import { registerLibraryIpc } from './ipc/library.js';
import { registerDocumentIpc } from './ipc/document.js';
import { registerMarkdownIpc } from './ipc/markdown.js';
import { registerSettingsIpc } from './ipc/settings.js';
import { registerShellIpc } from './ipc/shell.js';

const isDev = Boolean(process.env['ELECTRON_RENDERER_URL']);
const isE2E = process.env['NOTEFOREST_E2E'] === '1';
/** E2E windows stay hidden by default so a test run never steals OS focus. */
const isE2EHidden = isE2E && process.env['NOTEFOREST_E2E_HIDDEN'] !== '0';
if (isE2E) installE2EDialogGuard(dialog);
// Custom schemes must be registered before the app is ready.
registerAssetScheme();
registerMarkdownScheme();
let mainWindow: BrowserWindow | null = null;
let allowClose = false;
let closeInProgress = false;
let quitting = false;
let initialWindowTheme: WindowThemePalette = resolveWindowTheme('dark', true);
let prewarmedBootstrap: ReturnType<typeof bootstrap> | null = null;

/** Production `print.html` or the dev-server equivalent for the hidden export window. */
function printPageTarget(): PrintPageTarget {
  const devUrl = process.env['ELECTRON_RENDERER_URL'];
  if (devUrl) {
    const base = devUrl.endsWith('/') ? devUrl : `${devUrl}/`;
    return { kind: 'url', url: new URL('print.html', base).toString() };
  }
  return { kind: 'file', path: join(__dirname, '../renderer/print.html') };
}

const authorizedExportDirs = new Set<string>();

async function canonicalPath(target: string): Promise<string> {
  const resolved = resolve(target);
  try {
    return await realpath(resolved);
  } catch {
    const parent = dirname(resolved);
    if (parent === resolved) return resolved;
    return join(await canonicalPath(parent), basename(resolved));
  }
}

async function authorizeExportDir(directory: string): Promise<void> {
  if (!isAbsolute(directory)) return;
  authorizedExportDirs.add(await canonicalPath(directory));
}

async function isAuthorizedExportDir(directory: string): Promise<boolean> {
  if (isE2E) return true;
  if (!isAbsolute(directory)) return false;
  const canonical = await canonicalPath(directory);
  if (authorizedExportDirs.has(canonical)) return true;
  let configuredFolder: string | null = null;
  try {
    configuredFolder = (await readSettings()).export.folder;
  } catch {
    configuredFolder = null;
  }
  const defaultFolder = resolveExportDefaultFolder(configuredFolder, app.getPath('documents'));
  return canonical === (await canonicalPath(defaultFolder));
}

/** PDF export job + hidden print window; registered with the app IPC surface. */
const exportService = createExportService({
  getWindow: () => mainWindow,
  printPageTarget,
  isAuthorizedOutputDir: isAuthorizedExportDir,
});

if (isE2E) app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.setName('NoteForest');
// Keep Electron's Chromium profile with the app-support override so test
// instances (and parallel worktrees) never share a profile lock.
app.setPath('userData', appSupportDir());

function preloadPath(): string {
  return join(__dirname, '../preload/index.js');
}

function rendererEntry(win: BrowserWindow): Promise<void> {
  const devUrl = process.env['ELECTRON_RENDERER_URL'];
  if (devUrl) return win.loadURL(devUrl);
  return win.loadFile(join(__dirname, '../renderer/index.html'));
}

function webPreferences(): Electron.WebPreferences {
  return {
    preload: preloadPath(),
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webSecurity: true,
    allowRunningInsecureContent: false,
    spellcheck: true,
    backgroundThrottling: false,
  };
}

function harden(contents: Electron.WebContents): void {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event, url) => {
    if (url !== contents.getURL()) event.preventDefault();
  });
  contents.on('will-redirect', (event, url) => {
    if (url !== contents.getURL()) event.preventDefault();
  });
}

function sendMenuCommand(command: MenuCommand): void {
  if (mainWindow === null || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('menu:command', command);
}

const DEFAULT_FLUSH_TIMEOUT_MS = 2500;
const flushWaiters = new Map<string, (result: FlushResult) => void>();

function flushTimeoutMs(): number {
  const override = Number(process.env['NOTEFOREST_FLUSH_TIMEOUT_MS']);
  if (Number.isFinite(override) && override >= 1) return Math.floor(override);
  return DEFAULT_FLUSH_TIMEOUT_MS;
}

function requestRendererFlush(win: BrowserWindow): Promise<FlushResult> {
  return new Promise((resolve) => {
    if (win.isDestroyed()) {
      resolve({ status: 'error', error: 'The window was closed before it could save.' });
      return;
    }
    const timeout = flushTimeoutMs();
    const requestId = `flush-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const timer = setTimeout(() => {
      flushWaiters.delete(requestId);
      resolve({
        status: 'timeout',
        error: `The editor did not confirm the save within ${timeout} ms.`,
      });
    }, timeout);
    flushWaiters.set(requestId, (result) => {
      clearTimeout(timer);
      flushWaiters.delete(requestId);
      resolve(result);
    });
    win.webContents.send('app:request-flush', requestId);
  });
}

const markdownSaveWaiters = new Map<string, (result: MarkdownFlushResult) => void>();

function markdownSaveTimeoutMs(): number {
  const override = Number(process.env['NOTEFOREST_MARKDOWN_SAVE_TIMEOUT_MS']);
  if (Number.isFinite(override) && override >= 1) return Math.floor(override);
  return 10000;
}

/**
 * Ask the renderer to atomically save every dirty Markdown guest file. The
 * content lives only in the renderer, so the main process cannot write it.
 * Used by the shared Save/Don't Save/Cancel close flow and the E2E branch.
 */
function requestRendererMarkdownSave(win: BrowserWindow): Promise<MarkdownFlushResult> {
  return new Promise((resolve) => {
    if (win.isDestroyed()) {
      resolve({ ok: false, failures: ['The window was closed before it could save.'] });
      return;
    }
    const timeout = markdownSaveTimeoutMs();
    const requestId = `markdown-save-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const timer = setTimeout(() => {
      markdownSaveWaiters.delete(requestId);
      resolve({
        ok: false,
        failures: [`The editor did not confirm the Markdown save within ${timeout} ms.`],
      });
    }, timeout);
    markdownSaveWaiters.set(requestId, (result) => {
      clearTimeout(timer);
      markdownSaveWaiters.delete(requestId);
      resolve(result);
    });
    win.webContents.send('app:request-markdown-save', requestId);
  });
}

async function showFlushFailure(
  win: BrowserWindow,
  result: FlushResult,
): Promise<'retry' | 'cancel' | 'quit'> {
  const reason = result.error ?? 'The editor did not report a reason.';
  const response = await dialog.showMessageBox(win, {
    type: 'error',
    title: 'Changes not saved',
    message: 'NoteForest couldn’t save your changes.',
    // Outcome first, technical reason last (copy-plan C-15.2).
    detail: `The window is still open. Retry, cancel and keep working, or quit anyway.\n\n${reason}`,
    buttons: ['Retry', 'Cancel', 'Quit Anyway'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  if (response.response === 0) return 'retry';
  if (response.response === 2) return 'quit';
  return 'cancel';
}

async function attemptClose(win: BrowserWindow): Promise<void> {
  if (allowClose || closeInProgress || win.isDestroyed()) return;
  closeInProgress = true;
  let completedQuit = false;
  try {
    let result = await requestRendererFlush(win);
    while (flushDecision(result, !win.isDestroyed()) === 'block') {
      if (win.isDestroyed()) return;
      const choice = await showFlushFailure(win, result);
      if (choice === 'cancel') {
        quitting = false;
        return;
      }
      if (choice === 'quit') {
        break;
      }
      result = await requestRendererFlush(win);
    }
    if (win.isDestroyed()) return;
    const dirty = dirtyDocuments();
    // Markdown guest files live only in the renderer: the flush response names
    // the dirty ones so this same Save / Don't Save / Cancel prompt covers
    // them, and Save asks the renderer for the atomic writes.
    const pendingMarkdown = result.pendingMarkdown ?? [];
    const dirtyTitles = [...dirty.map((item) => item.title), ...pendingMarkdown.map((item) => item.title)];
    if (dirtyTitles.length > 0) {
      if (isE2E) {
        const failures = (await saveAllDirty()).map((item) => item.error);
        if (pendingMarkdown.length > 0) {
          failures.push(...(await requestRendererMarkdownSave(win)).failures);
        }
        if (failures.length > 0) {
          await dialog.showMessageBox(win, {
            type: 'error',
            message: 'Your changes weren’t saved.',
            detail: failures.join('\n'),
            buttons: ['Cancel'],
          });
          quitting = false;
          return;
        }
      } else {
        const response = await dialog.showMessageBox(win, {
          type: 'warning',
          message: 'Save changes before closing?',
          detail: dirtyTitles.join('\n'),
          buttons: ['Save', 'Don’t Save', 'Cancel'],
          defaultId: 0,
          cancelId: 2,
        });
        if (response.response === 2) {
          quitting = false;
          return;
        }
        if (response.response === 0) {
          const failures = (await saveAllDirty()).map((item) => item.error);
          if (pendingMarkdown.length > 0) {
            failures.push(...(await requestRendererMarkdownSave(win)).failures);
          }
          if (failures.length > 0) {
            await dialog.showMessageBox(win, {
              type: 'error',
              message: 'Your changes weren’t saved.',
              detail: failures.join('\n'),
              buttons: ['Cancel'],
            });
            quitting = false;
            return;
          }
        }
      }
    }
    await closeAllStores();
    await discardAllDraftSessions();
    allowClose = true;
    if (quitting) {
      completedQuit = true;
      app.quit();
    } else {
      win.close();
    }
  } finally {
    closeInProgress = false;
    if (!completedQuit) quitting = false;
  }
}

function createMainWindow(theme: WindowThemePalette = initialWindowTheme): void {
  // Hidden E2E mode: no window, no dock icon, no focus stealing. Playwright
  // still drives the renderer through CDP.
  if (isE2EHidden && process.platform === 'darwin') app.dock?.hide();
  // A new window always starts with the close guard armed. Resetting it in
  // `closed` instead would re-arm the M2 quit bug: after the last window is
  // gone, `before-quit` would cancel every quit with no window left to ask.
  allowClose = false;
  quitting = false;
  const isMac = process.platform === 'darwin';
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    show: false,
    backgroundColor: theme.backgroundColor,
    title: 'NoteForest',
    ...(isMac
      ? {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: { x: 16, y: 9 },
        }
      : {
          titleBarStyle: 'hidden' as const,
          titleBarOverlay: { ...theme.titleBarOverlay },
          autoHideMenuBar: true,
        }),
    webPreferences: webPreferences(),
  });
  attachTextContextMenu(mainWindow);
  mainWindow.once('ready-to-show', () => {
    if (!isE2EHidden) mainWindow?.show();
  });
  mainWindow.on('close', (event) => {
    if (allowClose) return;
    event.preventDefault();
    if (mainWindow !== null) void attemptClose(mainWindow);
  });
  mainWindow.on('closed', () => {
    // Keep `allowClose` as-is: it reflects the completed close handshake, and
    // resetting it here would leave a later quit with no window to prompt and
    // no way to allow the quit. `createMainWindow` resets it for a new window.
    mainWindow = null;
  });
  void rendererEntry(mainWindow).catch((error) => {
    console.error('Failed to load the NoteForest renderer', error);
  });
}

/** Native directory picker used by the library open/create/locate flows. */
function registerIpc(): void {
  const getMainWindow = (): BrowserWindow | null => mainWindow;
  registerLibraryIpc(getMainWindow, () => {
    const pending = prewarmedBootstrap;
    prewarmedBootstrap = null;
    return pending;
  });
  registerDocumentIpc(getMainWindow);
  registerMarkdownIpc(getMainWindow);
  registerSettingsIpc(getMainWindow);
  registerShellIpc(getMainWindow, {
    authorizeExportDir,
    isCompletedExport: (outputPath) => exportService.isCompletedExport(outputPath),
  });

  // Renderer → main completion signals for the flush handshake. They stay in
  // the entry point because they resolve waiters owned by this module.
  ipcMain.on('app:flush-done', (_event, requestId: unknown, result: unknown) => {
    if (typeof requestId !== 'string') return;
    flushWaiters.get(requestId)?.(normalizeFlushResult(result));
  });

  ipcMain.on('app:markdown-save-done', (_event, requestId: unknown, result: unknown) => {
    if (typeof requestId !== 'string') return;
    markdownSaveWaiters.get(requestId)?.(normalizeMarkdownFlushResult(result));
  });

  installExportIpc(exportService);
  ipcMain.handle('window:set-theme', (event, theme: unknown) => {
    if (theme !== 'light' && theme !== 'dark') return;
    const palette = resolveWindowTheme(theme, true);
    initialWindowTheme = palette;
    nativeTheme.themeSource = theme;
    if (process.platform === 'darwin') return;
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win === null || win.isDestroyed()) return;
    try {
      win.setTitleBarOverlay({ ...palette.titleBarOverlay });
    } catch {
      // Platforms without titleBarOverlay support ignore this cleanly.
    }
  });
}

app.on('before-quit', (event) => {
  const win = mainWindow;
  const liveWindow = win !== null && !win.isDestroyed();
  if (quitCanProceed(allowClose, liveWindow)) {
    allowClose = true;
    exportService.dispose();
    return;
  }
  event.preventDefault();
  quitting = true;
  if (win !== null && !win.isDestroyed()) void attemptClose(win);
});

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow !== null) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    const systemPrefersDark = nativeTheme.shouldUseDarkColors;
    let storedTheme: 'dark' | 'light' | 'system' = 'dark';
    try {
      const settings = await readSettings();
      storedTheme = settings.appearance.theme;
    } catch {
      storedTheme = 'dark';
    }
    initialWindowTheme = resolveWindowTheme(storedTheme, systemPrefersDark);
    nativeTheme.themeSource = storedTheme;
    if (process.platform === 'darwin') app.setAccessibilitySupportEnabled(true);
    session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
      callback(false);
    });
    installAssetProtocol();
    installMarkdownProtocol();
    registerIpc();
    installApplicationMenu(() => mainWindow, sendMenuCommand);
    // Start bootstrap in parallel with Chromium loading/parsing the renderer
    // bundle so main-process disk I/O overlaps with window startup.
    prewarmedBootstrap = bootstrap();
    prewarmedBootstrap.catch(() => undefined);
    createMainWindow(initialWindowTheme);

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createMainWindow(initialWindowTheme);
      }
    });
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('web-contents-created', (_event, contents) => {
  harden(contents);
});

process.on('uncaughtException', (error) => {
  console.error('Uncaught main-process error', error);
});

if (isDev) {
  console.log(`NoteForest ${app.getVersion()} in development mode.`);
}
