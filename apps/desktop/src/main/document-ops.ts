// Extracted from library.ts (R-01 slice 2).

let vaultScanCache: { scope: string; root: string; rootMtimeMs: number; scan: VaultScan } | null = null;

import { type ApplyResult, type BackupCandidateView, type DocumentSummary, type LibraryActionResult, type LibraryTreeNode, type LibraryView, type ListBackupsResult, type OpenDocumentResult, type OpenDocumentSnapshot, type RecoveryDocumentView, type ReloadDocumentResult, type RestoreBackupResult, type SaveCopyResult, type SaveRequestOptions, type SaveResult, type TakeOverLockResult } from '../shared/api.js';
import { backupsDirForPackage, breakStaleLock, documentJsonPath, pathExists, readRecentDocuments, restoreCandidateToPackage, type DocumentStore, type OpenDocumentResult as CoreOpenDocumentResult, type VaultDocumentRow, type VaultNode, type VaultScan, type VaultSummaryCacheEntry, writeDocumentPackageCopy, writeFileAtomic } from '@noteforest/core/node';
import { createDocumentCopy, parseDocumentJson, type ContentNode, type Document, type DocumentCommand } from '@noteforest/core';
import { SUPPORTED_IMAGE_MIMES } from '../shared/images.js';
import { activeLibraryPath, currentLibraryCacheKey, ensureLibraryCacheScope, isInsideKnownLibrary, libraryRootForPath, pathIsDirectory, recentLibraryViews, reconcileMovedDocuments } from './library-roots-runtime.js';
import { appSupportDir, isPathInside } from './path-utils.js';
import { backupCandidates, restoreDestinationProblem, uniqueRestoreDestination } from './backup-restore.js';
import { commandRejection, libraryRowReasonText, recoveryReasonText } from './core-reasons.js';
import { errorMessage } from './json-utils.js';
import { constants as fsConstants, promises as fs } from 'node:fs';
import { isDraftKey } from '../shared/drafts.js';
import { libraryBasename, normalizeLibraryPath } from './library-roots.js';
import { mentionsTableCells, unrepresentableTableCells } from './table-cell-guard.js';
import path from 'node:path';
import { recoveryDetails, recoveryStatus, recoveryTitle } from './recovery-view.js';
import { saveFailureCode } from './save-error.js';
import { dedupeWarnings, parseOverwriteFlag, repository } from './library-helpers.js';
import { discardDraftSession, draftSessionForPath, ensureDraftMaterialized, snapshot } from './drafts.js';

export function invalidateLibraryScan(): void {
  vaultScanCache = null;
}

/** Force the next scan to hit the filesystem (explicit Refresh). */
export function invalidateLibraryScanFor(root?: string): void {
  if (root === undefined || vaultScanCache === null) {
    vaultScanCache = null;
    return;
  }
  if (path.resolve(root) === vaultScanCache.root) vaultScanCache = null;
}
/**
 * Process-wide persistence boundary. It owns the open-store registry; the
 * renderer still talks only to the main process.
 */

// ---------------------------------------------------------------------------
// Draft sessions (L3)
//
// A draft is a canonical document that exists only in memory: no package
// folder, no lock, and no recent entry. It keeps a stable `draftId`, a stable
// document id, and the library that was active at creation. The first real
// mutation materializes it into a normal package; the tab key/path changes but
// the renderer never remounts its editor.
// ---------------------------------------------------------------------------

export function documentSummaryFromRow(row: VaultDocumentRow): DocumentSummary {
  const rawReason = row.reason;
  // A list row keeps one short line; the core sentence stays in the tooltip.
  const reason = row.status === 'ok' ? undefined : libraryRowReasonText(row.status, row.kind);
  return {
    packagePath: row.path,
    title: row.title,
    kind: row.kind,
    status: row.status,
    ...(reason === undefined ? {} : { reason }),
    ...(reason === undefined || rawReason === undefined || rawReason.length === 0
      ? {}
      : { reasonDetails: rawReason }),
    documentId: row.documentId,
    revision: row.revision,
    updatedAt: row.updatedAt,
    blockCount: row.blockCount,
    chapterCount: row.chapterCount,
  };
}

export function libraryTreeFromVault(nodes: VaultNode[]): LibraryTreeNode[] {
  return nodes.map((node): LibraryTreeNode => {
    if (node.kind === 'folder') {
      return {
        kind: 'folder',
        path: node.path,
        name: node.name,
        relativePath: node.relativePath,
        children: libraryTreeFromVault(node.children),
        ...(node.warning === undefined ? {} : { warning: node.warning }),
      };
    }
    return {
      kind: node.kind,
      path: node.path,
      name: node.name,
      relativePath: node.relativePath,
      summary: documentSummaryFromRow(node.row),
    };
  });
}

const VAULT_INDEX_CACHE_FILE = 'vault-index-cache.json';
const VAULT_INDEX_CACHE_VERSION = 1;

let persistentSummaryCacheScope: string | null = null;
let persistentSummaryCache: Map<string, VaultSummaryCacheEntry> | null = null;

function isValidCachedVaultRow(value: unknown): value is VaultDocumentRow {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row['path'] === 'string' &&
    typeof row['title'] === 'string' &&
    row['kind'] === 'note' &&
    row['status'] === 'ok' &&
    (row['documentId'] === null || typeof row['documentId'] === 'string') &&
    (row['revision'] === null || typeof row['revision'] === 'number') &&
    typeof row['updatedAt'] === 'string' &&
    typeof row['blockCount'] === 'number' &&
    typeof row['chapterCount'] === 'number'
  );
}

function isValidSummaryCacheEntry(value: unknown): value is VaultSummaryCacheEntry {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry['mtimeMs'] === 'number' &&
    Number.isFinite(entry['mtimeMs']) &&
    typeof entry['size'] === 'number' &&
    Number.isFinite(entry['size']) &&
    isValidCachedVaultRow(entry['row'])
  );
}

async function loadVaultIndexCache(support: string): Promise<Map<string, VaultSummaryCacheEntry>> {
  if (persistentSummaryCacheScope === support && persistentSummaryCache !== null) {
    return persistentSummaryCache;
  }
  const map = new Map<string, VaultSummaryCacheEntry>();
  try {
    const rawText = await fs.readFile(path.join(support, VAULT_INDEX_CACHE_FILE), 'utf8');
    const parsed: unknown = JSON.parse(rawText);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>;
      const entries = record['entries'];
      if (
        record['version'] === VAULT_INDEX_CACHE_VERSION &&
        typeof entries === 'object' &&
        entries !== null &&
        !Array.isArray(entries)
      ) {
        for (const [key, entry] of Object.entries(entries as Record<string, unknown>)) {
          if (isValidSummaryCacheEntry(entry)) {
            map.set(path.resolve(key), entry);
          }
        }
      }
    }
  } catch {
    // Missing or corrupt cache is ignored and rebuilt lazily.
  }
  persistentSummaryCacheScope = support;
  persistentSummaryCache = map;
  return map;
}

async function persistVaultIndexCache(
  support: string,
  cache: Map<string, VaultSummaryCacheEntry>,
): Promise<void> {
  const payload = {
    version: VAULT_INDEX_CACHE_VERSION,
    entries: Object.fromEntries(cache),
  };
  try {
    await fs.mkdir(support, { recursive: true });
    await writeFileAtomic(path.join(support, VAULT_INDEX_CACHE_FILE), JSON.stringify(payload));
  } catch {
    // Cache persistence is best-effort and must never break a library scan.
  }
}

/**
 * Cached recursive scan. A recursive vault is more than a one-level `readdir`;
 * the shell must not rescan it on every render or keystroke. Every library
 * mutation invalidates the cache, and Refresh forces a fresh scan.
 */
export async function scanVaultCached(
  directory: string,
  options: { force?: boolean } = {},
): Promise<VaultScan> {
  const scope = currentLibraryCacheKey();
  const support = appSupportDir();
  const root = path.resolve(directory);
  let rootMtimeMs = 0;
  try {
    rootMtimeMs = (await fs.stat(root)).mtimeMs;
  } catch {
    // The caller reports the missing-library state; the scan warns as well.
  }
  const cached = vaultScanCache;
  if (
    options.force !== true &&
    cached !== null &&
    cached.scope === scope &&
    cached.root === root &&
    cached.rootMtimeMs === rootMtimeMs
  ) {
    return cached.scan;
  }
  const summaryCache = await loadVaultIndexCache(support);
  let cacheDirty = false;
  if (options.force === true) {
    for (const key of [...summaryCache.keys()]) {
      if (key === root || isPathInside(root, key)) {
        summaryCache.delete(key);
        cacheDirty = true;
      }
    }
  }
  const scan = await repository.scanVault(root, {
    summaryCache,
    onCacheChange: () => {
      cacheDirty = true;
    },
  });
  if (scan.warnings.length === 0) {
    const seen = new Set(scan.documents.map((row) => path.resolve(row.path)));
    for (const key of [...summaryCache.keys()]) {
      if (isPathInside(root, key) && !seen.has(key)) {
        summaryCache.delete(key);
        cacheDirty = true;
      }
    }
  }
  if (cacheDirty) {
    await persistVaultIndexCache(support, summaryCache);
  }
  vaultScanCache = { scope, root, rootMtimeMs, scan };
  return scan;
}

export interface ScanLibraryOptions {
  /** Skip the cache: an explicit Refresh must see external changes. */
  force?: boolean;
}

export async function scanLibrary(
  root?: string,
  options: ScanLibraryOptions = {},
): Promise<LibraryView> {
  ensureLibraryCacheScope();
  const active = await activeLibraryPath();
  const directory = root === undefined ? active : normalizeLibraryPath(root);
  const support = appSupportDir();

  if (directory === null || directory.length === 0) {
    const { views: libraries, warnings: libraryWarnings } = await recentLibraryViews(active);
    return {
      libraryPath: '',
      libraryName: 'Library',
      appSupportPath: support,
      documents: [],
      tree: [],
      recent: [],
      libraries,
      missing: false,
      warnings: dedupeWarnings([...libraryWarnings]),
    };
  }

  const [{ views: libraries, warnings: libraryWarnings }, scanResult, recentResult] =
    await Promise.all([
      recentLibraryViews(active),
      (async (): Promise<{
        documents: DocumentSummary[];
        tree: LibraryTreeNode[];
        missing: boolean;
        warnings: string[];
      }> => {
        if (!(await pathIsDirectory(directory))) {
          return {
            documents: [],
            tree: [],
            missing: true,
            warnings: [`Library not found: ${directory}`],
          };
        }
        try {
          if (options.force === true) invalidateLibraryScanFor(directory);
          const scan = await scanVaultCached(directory, { force: options.force });
          const documents = scan.documents.map(documentSummaryFromRow).sort((left, right) => {
            const byUpdatedAt = right.updatedAt.localeCompare(left.updatedAt);
            return byUpdatedAt !== 0 ? byUpdatedAt : left.title.localeCompare(right.title);
          });
          return {
            documents,
            tree: libraryTreeFromVault(scan.nodes),
            missing: false,
            warnings: [...scan.warnings],
          };
        } catch (error) {
          return {
            documents: [],
            tree: [],
            missing: false,
            warnings: [`Could not scan the library: ${errorMessage(error)}`],
          };
        }
      })(),
      (async (): Promise<{ recent: LibraryView['recent']; warnings: string[] }> => {
        try {
          const read = await readRecentDocuments(support);
          const recent = await Promise.all(
            read.manifest.items.map(async (item) => {
              const packagePath = path.resolve(item.path);
              let itemMissing = false;
              try {
                await fs.access(documentJsonPath(packagePath));
              } catch {
                itemMissing = true;
              }
              return {
                documentId: item.documentId,
                title: item.title,
                packagePath,
                lastOpenedAt: item.lastOpenedAt,
                ...(itemMissing ? { missing: true } : {}),
              };
            }),
          );
          return { recent, warnings: [...read.warnings] };
        } catch (error) {
          return {
            recent: [],
            warnings: [`Could not read recent documents: ${errorMessage(error)}`],
          };
        }
      })(),
    ]);

  const warnings: string[] = [
    ...libraryWarnings,
    ...scanResult.warnings,
    ...recentResult.warnings,
  ];

  return {
    libraryPath: directory,
    libraryName: libraryBasename(directory),
    appSupportPath: support,
    documents: scanResult.documents,
    tree: scanResult.tree,
    recent: recentResult.recent,
    libraries,
    missing: scanResult.missing,
    warnings: dedupeWarnings(warnings),
  };
}

/**
 * Scan after a mutation: the cache can never serve a pre-change tree.
 */
export async function scanLibraryAfterChange(root?: string): Promise<LibraryView> {
  invalidateLibraryScanFor(root);
  return scanLibrary(root, { force: true });
}

/**
 * Explicit Refresh (menu, palette, after external changes). External moves and
 * renames are reconciled by document id exactly like a library open, and the
 * renderer receives the tab path mappings so it can follow them.
 */
export async function refreshLibrary(): Promise<LibraryActionResult> {
  ensureLibraryCacheScope();
  const active = await activeLibraryPath();
  invalidateLibraryScan();
  const scanned = await scanLibrary(active ?? undefined, { force: true });
  if (scanned.missing || active === null || scanned.libraryPath.length === 0) {
    return { ok: true, library: scanned };
  }
  const reconciliation = await reconcileMovedDocuments(active, scanned.documents);
  if (reconciliation.tabs.length === 0 && !reconciliation.recentChanged) {
    return { ok: true, library: scanned };
  }
  return {
    ok: true,
    library: await scanLibrary(active, { force: true }),
    ...(reconciliation.tabs.length === 0 ? {} : { reconciledTabs: reconciliation.tabs }),
  };
}

export interface OpenedStore {
  store: DocumentStore;
  snapshot: OpenDocumentSnapshot;
}

export interface OpenedRecovery {
  recovery: RecoveryDocumentView;
}

export type OpenStoreResult = OpenedStore | OpenedRecovery | { error: string };

/**
 * Build the renderer-safe recovery view for a package whose `document.json`
 * did not parse. The package store is already read-only and holds no document;
 * nothing here writes to the package.
 */
export async function recoveryViewFromOpen(
  result: CoreOpenDocumentResult,
): Promise<RecoveryDocumentView> {
  const status = recoveryStatus(result.readOnlyReason);
  let rawText: string | null = null;
  try {
    rawText = await fs.readFile(documentJsonPath(result.packagePath), 'utf8');
  } catch {
    // Missing/unreadable file: the folder-name fallback is the title.
  }
  const raw = result.errors[0]?.message;
  return {
    recovery: true,
    packagePath: result.packagePath,
    title: recoveryTitle(result.packagePath, rawText),
    status,
    // The row says why the package cannot open; the core sentence is technical
    // and opens under Details only (copy-plan §E).
    reason: recoveryReasonText(status),
    ...(raw === undefined || raw.length === 0 ? {} : { reasonDetails: raw }),
    details: recoveryDetails(result.errors),
    warnings: result.warnings.map((warning) => warning.message),
  };
}

export function recoveryViewForError(packagePath: string, message: string): RecoveryDocumentView {
  return {
    recovery: true,
    packagePath,
    title: recoveryTitle(packagePath, null),
    status: 'unreadable',
    reason: recoveryReasonText('unreadable'),
    reasonDetails: message,
    details: [message],
    warnings: [],
  };
}

/**
 * VH1 table-cell guard: a canonical document whose table cell holds block
 * content opens in the existing unreadable/recovery state instead of having the
 * cell flattened (and its content silently destroyed) by the editor. The check
 * runs **before** the package is opened, so no lock, migration, or save can
 * touch `document.json`; a file that does not parse is left to the normal open
 * path, which owns the corrupt/newer-schema reasons.
 */
/**
 * Read `document.json` once and check the VH1 table-cell guard before acquiring
 * any lock or running migrations. Returns either a recovery refusal or the
 * preloaded raw text (and parsed document when table cells were present) so
 * `repository.open` never reads or validates the same file twice.
 */
async function preloadAndGuardDocument(
  packagePath: string,
): Promise<
  | { refused: RecoveryDocumentView }
  | { preloaded?: { rawText: string; parsed?: ReturnType<typeof parseDocumentJson> } }
> {
  let rawText: string;
  try {
    rawText = await fs.readFile(documentJsonPath(packagePath), 'utf8');
  } catch {
    return {};
  }
  if (!mentionsTableCells(rawText)) {
    return { preloaded: { rawText } };
  }
  const parsed = parseDocumentJson(rawText);
  if (!parsed.ok) {
    return { preloaded: { rawText, parsed } };
  }
  const refusal = unrepresentableTableCells(parsed.document)[0];
  if (refusal === undefined) {
    return { preloaded: { rawText, parsed } };
  }
  return {
    refused: {
      recovery: true,
      packagePath,
      title: recoveryTitle(packagePath, rawText),
      status: 'unreadable',
      // The row says why the package cannot open; the raw sentence, which names a
      // block and a cell path, opens under Details only (copy-plan §E).
      reason: recoveryReasonText('unreadable'),
      reasonDetails: refusal.message,
      details: [refusal.message],
      warnings: [],
    },
  };
}

export async function refuseUnrepresentableTableCells(
  packagePath: string,
): Promise<RecoveryDocumentView | null> {
  const checked = await preloadAndGuardDocument(packagePath);
  return 'refused' in checked ? checked.refused : null;
}

export async function openStore(packagePath: string): Promise<OpenStoreResult> {
  if (isDraftKey(packagePath)) {
    const draft = draftSessionForPath(packagePath);
    if (draft === null) return { error: 'This note isn’t open any more.' };
    // A draft has no package to open; callers that need a real store must
    // materialize first (apply/save/import do this themselves).
    return { error: 'The note is still a draft and has no package folder yet.' };
  }
  const resolved = path.resolve(packagePath);
  if (!(await isInsideKnownLibrary(resolved))) {
    return { error: 'Document is outside the known NoteForest libraries.' };
  }
  const existing = repository.get(resolved);
  if (existing !== null) {
    const current = await snapshot(existing);
    if (current !== null) return { store: existing, snapshot: current };
  }

  const checked = await preloadAndGuardDocument(resolved);
  if ('refused' in checked) return { recovery: checked.refused };

  const result = await repository.open(resolved, {
    registerRecent: true,
    ...(checked.preloaded === undefined ? {} : { preloaded: checked.preloaded }),
  });
  if (result.document === null) {
    // Recovery-only stores are closed by the repository: they have no
    // document, no lock, and no writable path.
    return { recovery: await recoveryViewFromOpen(result) };
  }
  const current = await snapshot(result.store);
  if (current === null) {
    return { recovery: await recoveryViewFromOpen(result) };
  }
  return { store: result.store, snapshot: current };
}

export async function openDocument(packagePath: string): Promise<OpenDocumentResult> {
  const opened = await openStore(packagePath);
  if ('error' in opened) {
    return { ok: false, message: opened.error, packagePath };
  }
  if ('recovery' in opened) return opened.recovery;
  return opened.snapshot;
}

/**
 * Explicit stale-lock takeover, reachable only from the read-only banner's
 * "Take over lock" action. It never runs as part of a normal open:
 * `breakStaleLock` refuses a live lock, so a current writable session can
 * never be stolen by a delayed heartbeat.
 */
export async function takeOverStaleLock(
  packagePath: string,
): Promise<TakeOverLockResult> {
  if (typeof packagePath !== 'string' || packagePath.length === 0) {
    return { ok: false, code: 'unknown', message: 'No document path was provided.' };
  }
  const resolved = path.resolve(packagePath);
  if (!(await isInsideKnownLibrary(resolved))) {
    return { ok: false, code: 'unknown', message: 'Document is outside the known NoteForest libraries.' };
  }

  const existing = repository.get(resolved);
  if (existing !== null) {
    const current = await snapshot(existing);
    if (current !== null && !existing.readOnly) return { ok: true, snapshot: current };
    await repository.close(resolved);
  }

  // The same judgement `openStore` makes before `repository.open`: a package
  // with a rich (block-content) table cell is unrepresentable and must never
  // become an editable store, not even through the explicit takeover (S4-2).
  // It runs before the lock is broken, so a refused takeover touches nothing.
  const refused = await refuseUnrepresentableTableCells(resolved);
  if (refused !== null) {
    return {
      ok: false,
      code: 'read-only',
      message: refused.reason,
      ...(refused.reasonDetails === undefined ? {} : { details: refused.reasonDetails }),
    };
  }

  const broken = await breakStaleLock(resolved, { appSupportDir: appSupportDir() });
  if (!broken.ok && broken.reason !== 'missing') {
    if (broken.reason === 'locked') {
      return {
        ok: false,
        code: 'locked',
        message: 'Another window has this note open.',
      };
    }
    if (broken.reason === 'io-error') {
      return {
        ok: false,
        code: 'unknown',
        message: `Could not remove the stale lock: ${broken.message ?? 'filesystem error'}`,
      };
    }
  }

  const opened = await repository.open(resolved, { registerRecent: true });
  if (opened.document === null) {
    return {
      ok: false,
      code: 'read-only',
      message: opened.errors[0]?.message ?? 'The document could not be opened after taking over the lock.',
    };
  }
  if (opened.status !== 'editable') {
    await repository.close(resolved);
    return {
      ok: false,
      code: 'read-only',
      message:
        'The document is still read-only. Another session may have acquired the lock before the takeover completed; reopen the document to inspect it.',
    };
  }
  const current = await snapshot(opened.store);
  if (current === null) {
    await repository.close(resolved);
    return { ok: false, code: 'unknown', message: 'The reopened document has no snapshot.' };
  }
  return { ok: true, snapshot: current };
}

export async function createDocument(input: { title?: string }): Promise<{
  ok: true;
  snapshot: OpenDocumentSnapshot;
  library: LibraryView;
} | { ok: false; message: string; details?: string }> {
  const directory = await activeLibraryPath();
  if (directory === null || directory.length === 0) {
    return {
      ok: false,
      message: 'No library is open. Open a folder as a library first.',
    };
  }
  if (!(await pathIsDirectory(directory))) {
    return {
      ok: false,
      message: 'The library isn’t there any more. Locate it or open another.',
      details: directory,
    };
  }
  const title = input.title?.trim() || 'Untitled';
  const created = await repository.create(directory, { title });
  if (!created.ok) {
    // A live lock on the freshly allocated folder name is a session collision,
    // not a filesystem detail: never surface the raw lock path/message.
    if (
      created.error.code === 'document-locked' ||
      created.error.code === 'stale-lock'
    ) {
      return {
        ok: false,
        message: 'Another window has this note open. Close it there and try again.',
      };
    }
    return { ok: false, message: created.error.message };
  }
  const chapterId = created.document.chapters[0]?.id;
  if (chapterId !== undefined) {
    const block = created.store.apply({
      type: 'block.create',
      placement: { kind: 'top-level', chapterId },
    });
    if (!block.ok) {
      await repository.close(created.packagePath);
      return {
        ok: false,
        message: 'The first block wasn’t created.',
        details: block.message,
      };
    }
    await repository.save(created.packagePath);
  }
  const current = await snapshot(created.store);
  if (current === null) return { ok: false, message: 'The note couldn’t be opened.' };
  return { ok: true, snapshot: current, library: await scanLibraryAfterChange() };
}

export async function applyCommand(
  packagePath: string,
  command: DocumentCommand,
): Promise<ApplyResult> {
  // A draft has no store. Any real command materializes the package first; the
  // result carries the new path so the renderer can swap its tab key without
  // remounting the editor.
  const draft = draftSessionForPath(packagePath);
  if (draft !== null) {
    const target = await ensureDraftMaterialized(draft);
    if (!target.ok) {
      return { ok: false, message: target.message, code: target.code };
    }
    const result = await applyCommand(target.packagePath, command);
    return { ...result, packagePath: target.packagePath };
  }
  const opened = await openStore(packagePath);
  if ('error' in opened) return { ok: false, message: opened.error, code: 'not-found' };
  if ('recovery' in opened) {
    // The package cannot open at all: the short recovery line explains why the
    // command was refused, and the raw parse reason opens under Details.
    return {
      ok: false,
      message: opened.recovery.reason,
      ...(opened.recovery.reasonDetails === undefined
        ? {}
        : { details: opened.recovery.reasonDetails }),
      code: 'read-only',
    };
  }
  const result = opened.store.apply(command);
  if (!result.ok) {
    // A core rejection (`block "b1" does not exist`, `the selection is already
    // bound …`) is a log sentence: the code selects one short line and the raw
    // sentence goes to Details (copy-plan §E).
    const mapped = commandRejection(result.code, result.message);
    return {
      ok: false,
      message: mapped.message,
      ...(mapped.details === undefined ? {} : { details: mapped.details }),
      code: result.code,
    };
  }
  const affectedAssetIds = result.affected.assetIds;
  // A command that adds/removes a record invalidates the cached availability
  // decision for that id. Verified bytes stay trusted (the file is content
  // addressed), so an import is not hashed twice in one session.
  for (const id of affectedAssetIds) opened.store.assets.invalidateAvailability(id);
  const assetAvailability =
    affectedAssetIds.length === 0
      ? undefined
      : await Promise.all(
          affectedAssetIds.map(async (id) => {
            const asset = result.document.assets[id];
            if (asset === undefined) {
              return {
                id,
                state: 'asset-missing' as const,
                detail: 'record-missing' as const,
                message: `asset record ${id} is missing`,
              };
            }
            if (!SUPPORTED_IMAGE_MIMES.has(asset.mime)) {
              return {
                id,
                state: 'asset-missing' as const,
                detail: 'unsupported-mime' as const,
                message: `asset ${id} has an unsupported MIME type`,
              };
            }
            return opened.store.assets.availability(id);
          }),
        );
  return {
    ok: true,
    document: result.document,
    revision: result.revision,
    created: result.created,
    inverse: result.inverse,
    ...(assetAvailability === undefined ? {} : { assetAvailability }),
  };
}

export async function saveDocument(
  packagePath: string,
  options: SaveRequestOptions = {},
): Promise<SaveResult> {
  if (typeof packagePath !== 'string' || packagePath.length === 0) {
    return { ok: false, changed: false, revision: 0, code: 'unknown', error: 'No document path was provided.' };
  }
  // An untouched draft is never written: a plain save (⌘S or a clean flush)
  // succeeds with no change. A dirty draft materializes before the write in the
  // renderer; this branch only forwards a materialized draft.
  const draft = draftSessionForPath(packagePath);
  if (draft !== null) {
    if (draft.materializedPath === null) {
      return { ok: true, changed: false, revision: draft.document.revision };
    }
    const saved = await saveDocument(draft.materializedPath, options);
    return saved.ok ? { ...saved, packagePath: draft.materializedPath } : saved;
  }
  // The renderer may only force a write after the explicit overwrite dialog.
  // Anything other than a boolean flag is rejected before the store is touched.
  const parsed = parseOverwriteFlag(options);
  if (!parsed.ok) {
    return {
      ok: false,
      changed: false,
      revision: 0,
      code: 'unknown',
      error: 'Invalid overwrite flag.',
    };
  }
  const overwriteExternal = parsed.value;
  const opened = await openStore(packagePath);
  if ('recovery' in opened) {
    return {
      ok: false,
      changed: false,
      revision: 0,
      code: opened.recovery.status === 'newer-schema' ? 'read-only' : 'not-found',
      // The short recovery line stays the message; the core parse sentence is
      // the technical value the save-failure banner shows under Details.
      error: opened.recovery.reason,
      ...(opened.recovery.reasonDetails === undefined
        ? {}
        : { details: opened.recovery.reasonDetails }),
    };
  }
  if ('error' in opened) {
    return {
      ok: false,
      changed: false,
      revision: 0,
      code: 'unknown',
      error: opened.error,
    };
  }
  if (overwriteExternal === true && opened.store.readOnly) {
    return {
      ok: false,
      changed: false,
      revision: opened.store.revision ?? 0,
      code: 'read-only',
      coreCode: 'read-only',
      error: 'document is open read-only; save is blocked',
    };
  }
  const result = await repository.save(
    opened.store.packagePath,
    overwriteExternal === true ? { overwriteExternal: true } : {},
  );
  if (!result.ok) {
    const failure: SaveResult = {
      ok: false,
      changed: false,
      revision: opened.store.revision ?? 0,
      code: saveFailureCode(result.error),
      coreCode: result.error.code,
      error: result.error.message,
    };
    return failure;
  }
  return {
    ok: true,
    changed: result.changed,
    revision: result.revision,
  };
}

/**
 * Write the current canonical document (including edits not yet on disk) plus
 * its assets into a new package. The original package is never written.
 *
 * The copy is a **new document** (ADR-0009): a fresh canonical id, the
 * destination package name as its title, copy-time timestamps, and revision 1.
 * Content, anchors, branches, and assets are preserved; per-document Page
 * settings are keyed by document id, so the copy starts on the global layer.
 */
export async function saveDocumentCopy(
  packagePath: string,
  destination: string,
): Promise<SaveCopyResult> {
  if (typeof packagePath !== 'string' || packagePath.length === 0) {
    return { ok: false, message: 'No document path was provided.' };
  }
  if (typeof destination !== 'string' || destination.length === 0) {
    return { ok: false, message: 'No copy location was provided.' };
  }
  const opened = await openStore(packagePath);
  if ('error' in opened) return { ok: false, message: opened.error };
  if ('recovery' in opened) return { ok: false, message: opened.recovery.reason };
  const document = opened.store.document;
  if (document === null) {
    return { ok: false, message: 'There is no note to copy.' };
  }

  const target = path.resolve(destination);
  const source = path.resolve(opened.store.packagePath);
  if (target === source || target.startsWith(`${source}${path.sep}`)) {
    return { ok: false, message: 'Choose a location outside the current document folder.' };
  }

  const copied = await writeDocumentPackageCopy({
    sourcePackagePath: source,
    targetPackagePath: target,
    document: createDocumentCopy(document, { title: path.basename(target) }),
  });
  if (!copied.ok) return { ok: false, message: copied.error.message };

  // Opening is only possible inside a known library; a copy saved elsewhere is
  // revealed in Finder by the caller instead.
  if (await isInsideKnownLibrary(copied.packagePath)) {
    const copy = await openStore(copied.packagePath);
    if (!('error' in copy) && !('recovery' in copy)) {
      return {
        ok: true,
        packagePath: copied.packagePath,
        snapshot: copy.snapshot,
        library: await scanLibraryAfterChange(),
      };
    }
  }
  return {
    ok: true,
    packagePath: copied.packagePath,
    library: await scanLibrary(),
  };
}

function collectNodeAssetIds(node: ContentNode | undefined, out: Set<string>): void {
  if (node === undefined) return;
  if (node.type === 'image' && typeof node.attrs?.['assetId'] === 'string') {
    const id = node.attrs['assetId'];
    if (id.length > 0) out.add(id);
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) collectNodeAssetIds(child, out);
  }
}

/**
 * Build a standalone canonical `Document` containing a single chapter, its
 * reachable blocks, internal branches, anchors, and only the assets referenced
 * by those blocks.
 */
export function buildChapterDocument(
  source: Document,
  chapterId: string,
  titleOverride?: string,
): Document | null {
  const chapter = source.chapters.find((c) => c.id === chapterId);
  if (chapter === undefined) return null;

  const primaryChildren = new Map<string, string[]>();
  for (const branch of Object.values(source.branches)) {
    if (branch.role !== 'primary') continue;
    const list = primaryChildren.get(branch.source.blockId) ?? [];
    list.push(branch.targetBlockId);
    primaryChildren.set(branch.source.blockId, list);
  }

  const keptBlockIds = new Set<string>();
  const queue = [...chapter.topLevelBlockIds];
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (keptBlockIds.has(id) || source.blocks[id] === undefined) continue;
    keptBlockIds.add(id);
    for (const childId of primaryChildren.get(id) ?? []) {
      if (!keptBlockIds.has(childId)) queue.push(childId);
    }
  }

  const blocks: Document['blocks'] = {};
  const referencedAssetIds = new Set<string>();
  for (const id of keptBlockIds) {
    const block = source.blocks[id]!;
    blocks[id] = block;
    collectNodeAssetIds(block.content, referencedAssetIds);
  }

  const branches: Document['branches'] = {};
  for (const [id, branch] of Object.entries(source.branches)) {
    if (keptBlockIds.has(branch.source.blockId) && keptBlockIds.has(branch.targetBlockId)) {
      branches[id] = branch;
    }
  }

  const anchors: Document['anchors'] = {};
  for (const [id, anchor] of Object.entries(source.anchors)) {
    if (keptBlockIds.has(anchor.blockId)) {
      anchors[id] = anchor;
    }
  }

  const assets: Document['assets'] = {};
  for (const id of referencedAssetIds) {
    const asset = source.assets[id];
    if (asset !== undefined) assets[id] = asset;
  }

  const resolvedTitle =
    (titleOverride ?? chapter.title ?? '').trim() || `${source.title} — Chapter`;

  const filtered: Document = {
    ...source,
    title: resolvedTitle,
    chapters: [
      {
        ...chapter,
        title: (chapter.title ?? '').trim() || resolvedTitle,
        topLevelBlockIds: chapter.topLevelBlockIds.filter((id) => keptBlockIds.has(id)),
      },
    ],
    blocks,
    branches,
    anchors,
    assets,
  };

  return createDocumentCopy(filtered, { title: resolvedTitle });
}

function slugForExtractedNote(title: string): string {
  const cleaned = title
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > 0 ? cleaned.slice(0, 80) : 'Extracted chapter';
}

/**
 * Extract one chapter from an open document into a brand-new sibling note
 * package in the same folder, copying only the assets used by that chapter.
 * The source note is left untouched so the user can verify before deleting.
 */
export async function extractChapterToNote(
  packagePath: string,
  chapterId: string,
  titleOverride?: string,
): Promise<SaveCopyResult> {
  const opened = await openStore(packagePath);
  if ('error' in opened) return { ok: false, message: opened.error };
  if ('recovery' in opened) return { ok: false, message: opened.recovery.reason };
  const sourceDoc = opened.store.document;
  if (sourceDoc === null) {
    return { ok: false, message: 'There is no note to extract from.' };
  }
  const chapterDoc = buildChapterDocument(sourceDoc, chapterId, titleOverride);
  if (chapterDoc === null) {
    return { ok: false, message: 'Chapter not found.' };
  }
  const source = path.resolve(opened.store.packagePath);
  const parentDir = path.dirname(source);
  const baseName = slugForExtractedNote(chapterDoc.title);
  let target = path.join(parentDir, `${baseName}.noteforest`);
  for (let suffix = 2; suffix < 500; suffix += 1) {
    if (!(await pathExists(target))) break;
    target = path.join(parentDir, `${baseName} ${suffix}.noteforest`);
  }

  const copied = await writeDocumentPackageCopy({
    sourcePackagePath: source,
    targetPackagePath: target,
    document: chapterDoc,
    onlyReferencedAssets: true,
  });
  if (!copied.ok) return { ok: false, message: copied.error.message };

  if (await isInsideKnownLibrary(copied.packagePath)) {
    const copy = await openStore(copied.packagePath);
    if (!('error' in copy) && !('recovery' in copy)) {
      return {
        ok: true,
        packagePath: copied.packagePath,
        snapshot: copy.snapshot,
        library: await scanLibraryAfterChange(),
      };
    }
  }
  return {
    ok: true,
    packagePath: copied.packagePath,
    library: await scanLibrary(),
  };
}

/**
 * List the rotating backups for one document, newest first. Read-only: the
 * package and the backup files are never modified. Invalid backups stay in the
 * list so the renderer can disable them with a reason.
 */
export async function listBackups(packagePath: string): Promise<ListBackupsResult> {
  if (typeof packagePath !== 'string' || packagePath.length === 0) {
    return { ok: false, message: 'No document path was provided.' };
  }
  const resolved = path.resolve(packagePath);
  if (!(await isInsideKnownLibrary(resolved))) {
    return { ok: false, message: 'Document is outside the known NoteForest libraries.' };
  }
  try {
    const candidates = await repository.listBackups(resolved);
    return { ok: true, backups: backupCandidates(candidates) };
  } catch (error) {
    return {
      ok: false,
      message: 'Backups couldn’t be listed.',
      details: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function findValidBackup(
  packagePath: string,
  sourcePath: string,
): Promise<BackupCandidateView | null> {
  const listing = await listBackups(packagePath);
  if (!listing.ok) return null;
  const resolvedSource = path.resolve(sourcePath);
  return (
    listing.backups.find(
      (backup) => backup.valid && path.resolve(backup.sourcePath) === resolvedSource,
    ) ?? null
  );
}

/** Unique default copy name: `<library>/<folder> restored <timestamp>`. */
export async function defaultRestoreDestination(packagePath: string): Promise<string> {
  const root = (await libraryRootForPath(packagePath)) ?? (await activeLibraryPath());
  if (root === null || root.length === 0) {
    throw new Error('No library is open.');
  }
  return uniqueRestoreDestination(root, packagePath, new Date(), pathExists);
}

/**
 * Restore one listed backup into a new package chosen by the native dialog.
 * The source is re-validated against the current backup listing (no arbitrary
 * path read), the destination must be a new folder inside the library, and the
 * original package is never written.
 */
export async function restoreBackup(
  packagePath: string,
  sourcePath: string,
  destination: string,
): Promise<RestoreBackupResult> {
  if (typeof packagePath !== 'string' || packagePath.length === 0) {
    return { ok: false, code: 'unknown', message: 'No document path was provided.' };
  }
  if (typeof sourcePath !== 'string' || sourcePath.length === 0) {
    return { ok: false, code: 'invalid-source', message: 'No backup was selected.' };
  }
  if (typeof destination !== 'string' || destination.length === 0) {
    return { ok: false, code: 'invalid-destination', message: 'No restore location was provided.' };
  }

  const sourcePackage = path.resolve(packagePath);
  const sourceRoot = await libraryRootForPath(sourcePackage);
  if (sourceRoot === null) {
    return {
      ok: false,
      code: 'outside-library',
      message: 'Document is outside the known NoteForest libraries.',
    };
  }

  const backup = await findValidBackup(sourcePackage, sourcePath);
  if (backup === null) {
    return {
      ok: false,
      code: 'invalid-source',
      message: 'That backup is not one of the valid backups for this document.',
    };
  }
  const backupsRoot = backupsDirForPackage(appSupportDir(), sourcePackage);
  if (!isPathInside(backupsRoot, backup.sourcePath)) {
    return {
      ok: false,
      code: 'invalid-source',
      message: 'That backup does not belong to this document.',
    };
  }

  const target = path.resolve(destination);
  const scope = restoreDestinationProblem({
    destination: target,
    libraryDir: sourceRoot,
    sourcePackagePath: sourcePackage,
    documentExists: false,
  });
  if (scope !== null) {
    return { ok: false, code: scope.code, message: scope.message };
  }

  const targetDocument = documentJsonPath(target);
  let documentExists = false;
  try {
    await fs.access(targetDocument);
    documentExists = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      return {
        ok: false,
        code: 'restore-failed',
        message: 'That folder can’t be checked.',
        details: error instanceof Error ? error.message : String(error),
      };
    }
  }
  if (documentExists) {
    return {
      ok: false,
      code: 'exists',
      message: 'A note already exists there. Choose a new folder.',
    };
  }

  try {
    await fs.mkdir(target, { recursive: true });
    await fs.access(target, fsConstants.W_OK);
  } catch (error) {
    return {
      ok: false,
      code: 'not-writable',
      message: 'That folder isn’t writable.',
      details: error instanceof Error ? error.message : String(error),
    };
  }

  const restored = await restoreCandidateToPackage(backup.sourcePath, target, {
    assetsSourcePackagePath: sourcePackage,
  });
  if (!restored.ok) {
    const reason = restored.error.details?.['reason'];
    const code =
      restored.error.code === 'recovery-failed'
        ? 'exists'
        : reason === 'permission' || reason === 'read-only'
          ? 'not-writable'
          : 'restore-failed';
    return { ok: false, code, message: restored.error.message };
  }

  const library = await scanLibraryAfterChange();
  const opened = await openStore(restored.targetPackagePath);
  if ('error' in opened || 'recovery' in opened) {
    return { ok: true, packagePath: restored.targetPackagePath, library };
  }
  return {
    ok: true,
    packagePath: restored.targetPackagePath,
    snapshot: opened.snapshot,
    library,
  };
}

/**
 * Restore the newest valid backup into a unique new package without a native
 * destination picker. This is the recovery-tab action: it reuses the same
 * listing, source validation, destination rules, and core restore writer as the
 * 2b2b surface, and never writes the original package.
 */
export async function restoreNewestBackup(
  packagePath: string,
): Promise<RestoreBackupResult> {
  if (typeof packagePath !== 'string' || packagePath.length === 0) {
    return { ok: false, code: 'unknown', message: 'No document path was provided.' };
  }
  const resolved = path.resolve(packagePath);
  if (!(await isInsideKnownLibrary(resolved))) {
    return {
      ok: false,
      code: 'outside-library',
      message: 'Document is outside the known NoteForest libraries.',
    };
  }
  const listing = await listBackups(resolved);
  if (!listing.ok) {
    return {
      ok: false,
      code: 'unknown',
      message: listing.message,
      ...(listing.details === undefined ? {} : { details: listing.details }),
    };
  }
  const newest = listing.backups.find((backup) => backup.valid);
  if (newest === undefined) {
    return {
      ok: false,
      code: 'no-backup',
      message: 'There is no valid backup for this note.',
    };
  }
  const destination = await defaultRestoreDestination(resolved);
  return restoreBackup(resolved, newest.sourcePath, destination);
}

/**
 * Close the in-memory store and reopen the canonical package from disk.
 * Unsaved renderer changes are discarded by the caller after explicit
 * confirmation; nothing is written here.
 */
export async function reloadDocument(packagePath: string): Promise<ReloadDocumentResult> {
  if (typeof packagePath !== 'string' || packagePath.length === 0) {
    return { ok: false, message: 'No document path was provided.' };
  }
  const resolved = path.resolve(packagePath);
  if (!(await isInsideKnownLibrary(resolved))) {
    return { ok: false, message: 'Document is outside the known NoteForest libraries.' };
  }
  const existing = repository.get(resolved);
  if (existing !== null) {
    await repository.close(resolved);
  }
  const opened = await openStore(resolved);
  if ('error' in opened) return { ok: false, message: opened.error };
  if ('recovery' in opened) return { ok: false, message: opened.recovery.reason };
  return { ok: true, snapshot: opened.snapshot };
}

export async function closeDocument(packagePath: string, options: { save: boolean }): Promise<void> {
  if (isDraftKey(packagePath)) {
    await discardDraftSession(packagePath);
    return;
  }
  const resolved = path.resolve(packagePath);
  await repository.close(resolved, { save: options.save });
}

/**
 * Read-only preflight for Move to Trash. It reuses the same validation as the
 * library scan, reports a live lock without breaking it, and refuses the
 * library root itself (LD-12). The confirmation dialog is the explicit
 * authorization for a stale/corrupt lock.
 */
export function dirtyDocuments(): Array<{ packagePath: string; title: string }> {
  return repository.dirty();
}

export async function saveAllDirty(): Promise<Array<{ packagePath: string; error: string }>> {
  return repository.saveAllDirty();
}

export async function closeAllStores(): Promise<void> {
  await repository.closeAll();
}

