/**
 * Global personal settings persistence (`app-support/settings.json`).
 *
 * These are app settings (ADR-0008), never document content. The read carries
 * an explicit status so a missing, corrupt, or newer file is reported rather
 * than silently replaced; the write merges known fields over the stored object
 * so unknown fields survive (see `settingsDocumentForWrite`). Writes are
 * serialized through one queue.
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from '@noteforest/core/node';
import {
  DEFAULT_APP_SETTINGS,
  normalizeAppSettings,
  type AppSettings,
} from '@noteforest/layout';
import {
  SETTINGS_SCHEMA_VERSION,
  migrateSettingsDocument,
  settingsDocumentForWrite,
} from '../shared/settings-file.js';
import { preserveCorruptFile } from './document-settings.js';
import type {
  SettingsFileStatus,
  SettingsSaveResult,
} from '../shared/api.js';
import { errorMessage, isRecord } from './json-utils.js';
import { appSupportDir } from './path-utils.js';

function settingsPath(): string {
  return path.join(appSupportDir(), 'settings.json');
}

/** Last parsed `settings.json` object; used to preserve unknown fields on write. */
let lastSettingsRaw: Record<string, unknown> = {};
let settingsWriteQueue: Promise<void> = Promise.resolve();

export interface SettingsFileRead {
  settings: AppSettings;
  status: SettingsFileStatus;
  raw: Record<string, unknown>;
}

function isMissingFile(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'ENOENT'
  );
}

/**
 * Read the global personal settings with an explicit status (S2-5).
 *
 * A missing file is normal (`defaults`). Corrupt JSON is preserved as
 * `settings.corrupt-<timestamp>.json` and reported; it is never silently
 * replaced on read. A newer schema is normalized for this session and kept at
 * its version on write.
 */
export async function readSettingsFile(): Promise<SettingsFileRead> {
  const defaults = structuredClone(DEFAULT_APP_SETTINGS);
  let text: string;
  try {
    text = await fs.readFile(settingsPath(), 'utf8');
  } catch (error) {
    if (isMissingFile(error)) {
      lastSettingsRaw = {};
      return { settings: defaults, status: { state: 'defaults' }, raw: {} };
    }
    return {
      settings: defaults,
      status: { state: 'unreadable', message: errorMessage(error) },
      raw: lastSettingsRaw,
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch (error) {
    const backupPath = await preserveCorruptFile(settingsPath());
    return {
      settings: defaults,
      status: {
        state: 'corrupt',
        message: errorMessage(error),
        ...(backupPath === null ? {} : { backupPath }),
      },
      raw: {},
    };
  }
  const migrated = migrateSettingsDocument(parsed);
  lastSettingsRaw = migrated.raw;
  if (migrated.storedVersion > SETTINGS_SCHEMA_VERSION) {
    return {
      settings: migrated.settings,
      status: { state: 'newer', version: migrated.storedVersion },
      raw: migrated.raw,
    };
  }
  return {
    settings: migrated.settings,
    status: migrated.migrated ? { state: 'ok', migrated: true } : { state: 'ok' },
    raw: migrated.raw,
  };
}

/** Backwards-compatible accessor: the settings without their read status. */
export async function readSettings(): Promise<AppSettings> {
  return (await readSettingsFile()).settings;
}

/**
 * Raw settings object for one implicit write, or the reason the write must be
 * refused (UI Sentinel F3).
 *
 * A file that exists but cannot be read or parsed is treated like the corrupt
 * per-document map in `saveDocumentSettings`: the bytes and the backup stay
 * untouched until the user explicitly resets. The check runs at write time, so
 * a file corrupted after bootstrap is refused too.
 */
type SettingsRawForWrite =
  | { ok: true; raw: Record<string, unknown> }
  | { ok: false; message: string; details?: string };

async function readSettingsRawForWrite(): Promise<SettingsRawForWrite> {
  let text: string;
  try {
    text = await fs.readFile(settingsPath(), 'utf8');
  } catch (error) {
    if (isMissingFile(error)) return { ok: true, raw: {} };
    return {
      ok: false,
      message: 'Settings couldn’t be read. Nothing was written.',
      details: errorMessage(error),
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch (error) {
    return {
      ok: false,
      message: 'Settings couldn’t be read. Reset them to the defaults.',
      details: errorMessage(error),
    };
  }
  return { ok: true, raw: isRecord(parsed) ? parsed : lastSettingsRaw };
}

/** Serialize one settings-file write; the newest queued task wins. */
function enqueueSettingsWrite(
  task: () => Promise<SettingsSaveResult>,
): Promise<SettingsSaveResult> {
  const result = settingsWriteQueue.then(task, task);
  settingsWriteQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

/**
 * Persist the global personal settings atomically. Writes are serialized so two
 * rapid Apply actions land in order (last write wins) and the result is only a
 * success after the rename completed. Known paths are replaced; every other
 * stored field survives (see `settingsDocumentForWrite`).
 *
 * An implicit write is refused while `settings.json` exists but cannot be read
 * or parsed: corrupt bytes are never silently replaced by a normal change.
 */
export async function writeSettings(input: unknown): Promise<SettingsSaveResult> {
  return enqueueSettingsWrite(async () => {
    const settings = normalizeAppSettings(
      input as Parameters<typeof normalizeAppSettings>[0],
    );
    const read = await readSettingsRawForWrite();
    if (!read.ok) {
      return {
        ok: false,
        message: read.message,
        ...(read.details === undefined ? {} : { details: read.details }),
      };
    }
    const document = settingsDocumentForWrite(read.raw, settings);
    try {
      await fs.mkdir(appSupportDir(), { recursive: true });
      await writeFileAtomic(settingsPath(), `${JSON.stringify(document, null, 2)}\n`);
      lastSettingsRaw = document;
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        message: 'Settings weren’t saved.',
        details: errorMessage(error),
      };
    }
  });
}

/**
 * Explicit "Reset settings": atomically replace `settings.json` with the
 * product defaults. This is the only path allowed to replace a corrupt or
 * unreadable file, and it keeps the existing corrupt backup. Returns the real
 * write result so the renderer can clear the warning only after success.
 */
export async function resetSettings(): Promise<SettingsSaveResult> {
  return enqueueSettingsWrite(async () => {
    const settings = normalizeAppSettings(
      structuredClone(DEFAULT_APP_SETTINGS) as Parameters<typeof normalizeAppSettings>[0],
    );
    const document = settingsDocumentForWrite({}, settings);
    try {
      await fs.mkdir(appSupportDir(), { recursive: true });
      await writeFileAtomic(settingsPath(), `${JSON.stringify(document, null, 2)}\n`);
      lastSettingsRaw = document;
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        message: 'Settings weren’t reset.',
        details: errorMessage(error),
      };
    }
  });
}

/** Test-only: wait for the serialized settings queue. */
export async function flushSettingsWrites(): Promise<void> {
  await settingsWriteQueue;
}
