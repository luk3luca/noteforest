/**
 * Settings-family IPC: global settings, personal document settings map,
 * renderer session, and their explicit recovery actions. Argument guards and
 * return shapes are unchanged from the previous inline `registerIpc()`.
 */

import { shell } from 'electron';
import type { SessionState } from '../../shared/api.js';
import {
  appSupportDir,
  resetDocumentSettingsMap,
  resetSettings,
  restoreDocumentSettingsMap,
  saveDocumentSettings,
  saveRendererSession,
  writeSettings,
} from '../library.js';
import { handleFromMainWindow, type MainWindowProvider } from './handle.js';

export function registerSettingsIpc(getMainWindow: MainWindowProvider): void {
  handleFromMainWindow(getMainWindow, 'settings:reveal', async () => {
    await shell.openPath(appSupportDir());
  });

  handleFromMainWindow(getMainWindow, 'session:save', async (_event, state: SessionState) => {
    await saveRendererSession(state);
  });

  handleFromMainWindow(getMainWindow, 'settings:save', async (_event, settings: unknown) =>
    writeSettings(settings),
  );

  // The only path allowed to replace a corrupt/unreadable settings file: the
  // explicit Settings → "Reset settings" action (UI Sentinel F3).
  handleFromMainWindow(getMainWindow, 'settings:reset', async () => resetSettings());

  // S3-13: the explicit map recovery actions. Both back up the current file and
  // write through the serialized map queue; ordinary saves stay refused.
  handleFromMainWindow(getMainWindow, 'document-settings:reset', async () =>
    resetDocumentSettingsMap(),
  );
  handleFromMainWindow(getMainWindow, 'document-settings:restore', async () =>
    restoreDocumentSettingsMap(),
  );

  handleFromMainWindow(getMainWindow, 'document-settings:save', async (_event, input: unknown) => {
    if (typeof input !== 'object' || input === null) {
      return { ok: false as const, message: 'No document settings were provided.' };
    }
    const record = input as {
      documentId?: unknown;
      packagePath?: unknown;
      page?: unknown;
    };
    if (typeof record.packagePath !== 'string' || record.packagePath.length === 0) {
      return { ok: false as const, message: 'No document path was provided.' };
    }
    if (
      record.documentId !== null &&
      record.documentId !== undefined &&
      typeof record.documentId !== 'string'
    ) {
      return { ok: false as const, message: 'Note settings weren’t saved.' };
    }
    return saveDocumentSettings({
      documentId:
        typeof record.documentId === 'string' && record.documentId.length > 0
          ? record.documentId
          : null,
      packagePath: record.packagePath,
      page: (record.page ?? null) as Parameters<typeof saveDocumentSettings>[0]['page'],
    });
  });
}
