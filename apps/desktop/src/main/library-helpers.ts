// Extracted from library.ts (R-01 slice 2).

import { NodeDocumentRepository } from '@noteforest/core/node';
import { appSupportDir } from './path-utils.js';

/** Process-wide store registry shared by every library operation family. */
export const repository = new NodeDocumentRepository({ appSupportDir });

import { type DocumentStore } from '@noteforest/core/node';
import { type LockInfoView } from '../shared/api.js';

export function dedupeWarnings(warnings: readonly string[]): string[] {
  return [...new Set(warnings)];
}
export function lockInfoView(store: DocumentStore): LockInfoView | undefined {
  const info = store.lockInfo;
  if (info === undefined) return undefined;
  return {
    pid: info.record?.pid ?? null,
    host: info.record?.host ?? null,
    sessionId: info.record?.sessionId ?? null,
    acquiredAt: info.record?.acquiredAt ?? null,
    heartbeatAt: info.record?.heartbeatAt ?? null,
    corrupt: info.corrupt,
  };
}
export function parseOverwriteFlag(options: unknown):
  | { ok: true; value: boolean | undefined }
  | { ok: false } {
  if (typeof options !== 'object' || options === null || Array.isArray(options)) {
    return { ok: false };
  }
  const value = (options as { overwriteExternal?: unknown }).overwriteExternal;
  if (value !== undefined && typeof value !== 'boolean') return { ok: false };
  return { ok: true, value };
}
