/**
 * Shared `ipcMain.handle` wrapper for the app's main-window IPC surface.
 *
 * Every channel registered through this wrapper is invoked only by the
 * NoteForest renderer, so an invoke from any other sender (the hidden print
 * window, a DevTools frame, ...) is refused before the handler runs. The
 * runtime argument guards stay in each handler: this wrapper never re-validates
 * a payload or changes an accepted input.
 *
 * `mainWindow` lives in `index.ts`, so the window is injected as a provider to
 * avoid a circular import between the entry point and the handler modules.
 */

import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';

/** Returns the current main window, or `null` while none exists. */
export type MainWindowProvider = () => BrowserWindow | null;

export type IpcHandler = (event: IpcMainInvokeEvent, ...args: any[]) => any;

/**
 * Register `channel` so only invocations from the live main window reach
 * `handler`. A missing/destroyed window is the handler's own concern (dialogs
 * return their "window not available" result), so it is not treated as a
 * foreign sender here.
 */
export function handleFromMainWindow(
  getMainWindow: MainWindowProvider,
  channel: string,
  handler: IpcHandler,
): void {
  ipcMain.handle(channel, (event, ...args) => {
    const win = getMainWindow();
    if (win !== null && !win.isDestroyed() && event.sender.id !== win.webContents.id) {
      throw new Error(`"${channel}" is only available from the NoteForest main window.`);
    }
    return handler(event, ...args);
  });
}
