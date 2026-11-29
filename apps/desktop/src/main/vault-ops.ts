// Extracted from library.ts (R-01 slice 2).

import { repository } from './library-helpers.js';
import { type CreateVaultFolderInput, type LockInfoView, type MoveVaultEntryInput, type RemoveMissingDocumentResult, type SessionTabState, type TrashDocumentResult, type TrashDocumentStatus, type TrashPreflight, type VaultActionResult, type VaultEntryKind, type VaultMoveView } from '../shared/api.js';
import { VAULT_ASSETS_DIR, VAULT_MARKER_NAME, breakStaleLock, documentJsonPath, isLockStale, isVaultAssetDirName, isVaultBackupName, packageTitle, pathExists, readDocumentLock, readRecentDocuments, recentManifestPath, removeRecentDocument, slugifyTitle, type VaultDocumentRow, type VaultNode, writeFileAtomic } from '@noteforest/core/node';
import { appSupportDir, isPathInside } from './path-utils.js';
import { canonicalLibraryPath, isInsideKnownLibrary, knownLibraryPaths, libraryRootForPath, pathIsDirectory } from './library-roots-runtime.js';
import { enqueueSessionWrite, readSession, writeSessionFile } from './session-store.js';
import { errorMessage } from './json-utils.js';
import { promises as fs } from 'node:fs';
import { isDraftKey } from '../shared/drafts.js';
import { isMarkdownFileName, markdownFileTitle } from '../shared/markdown.js';
import path from 'node:path';
import { remapDocumentSettingsPaths, removeDocumentSettingsEntries } from './document-settings.js';

import { scanLibrary, scanLibraryAfterChange, scanVaultCached } from './document-ops.js';
import { discardDraftSession } from './drafts.js';

export async function trashPreflight(packagePath: string): Promise<TrashPreflight> {
  if (typeof packagePath !== 'string' || packagePath.length === 0) {
    return {
      packagePath: '',
      title: 'Untitled',
      status: 'missing',
      documentId: null,
      liveLock: false,
      lock: null,
      open: false,
      canTrash: false,
      reason: 'No document path was provided.',
    };
  }
  if (isDraftKey(packagePath)) {
    return {
      packagePath,
      title: 'Untitled',
      status: 'missing',
      documentId: null,
      liveLock: false,
      lock: null,
      open: false,
      canTrash: false,
      reason: 'This note is still a draft. Close its tab to discard it; nothing has been written.',
    };
  }
  const resolved = path.resolve(packagePath);
  const fallbackTitle = path.basename(resolved) || 'Untitled';
  const base: TrashPreflight = {
    packagePath: resolved,
    title: fallbackTitle,
    status: 'missing',
    documentId: null,
    liveLock: false,
    lock: null,
    open: false,
    canTrash: false,
  };
  if (!(await isInsideKnownLibrary(resolved))) {
    return { ...base, reason: 'Document is outside the known NoteForest libraries.' };
  }
  const root = await libraryRootForPath(resolved);
  if (root !== null) {
    const rootCanonical = await canonicalLibraryPath(root);
    const packageCanonical = await canonicalLibraryPath(resolved);
    if (rootCanonical === packageCanonical) {
      return {
        ...base,
        reason:
          'The library folder itself cannot be moved to the Trash. Remove it from Recent instead; its notes stay on disk.',
      };
    }
  }

  // Phase 3: a plain folder and a `.md` guest file are first-class targets.
  const described = await describeVaultEntry(resolved);
  if (described !== null && described.kind === 'markdown') {
    return {
      ...base,
      title: described.title,
      status: 'ok',
      kind: 'markdown',
      canTrash: true,
    };
  }
  if (described !== null && described.kind === 'folder') {
    const content = await vaultContentUnder(resolved);
    let liveLock = false;
    let open = false;
    for (const note of content.notes) {
      if (repository.get(note.path) !== null) open = true;
      const info = await noteLiveLock(note.path);
      if (info.live) liveLock = true;
    }
    return {
      ...base,
      title: described.title,
      status: 'ok',
      kind: 'folder',
      open,
      liveLock,
      canTrash: !liveLock,
      contained: {
        notes: content.notes.length,
        folders: content.folders,
        markdown: content.markdown.length,
      },
      ...(liveLock
        ? {
            reason: 'Another window is writing a note in this folder.',
          }
        : {}),
    };
  }

  const store = repository.get(resolved);
  const open = store !== null;
  let status: TrashDocumentStatus = 'ok';
  let title = fallbackTitle;
  let documentId: string | null = null;
  const onDisk = await pathExists(documentJsonPath(resolved));
  if (!onDisk) {
    // The package folder exists but its document.json is gone, even if an open
    // store still holds the in-memory copy. The row is a missing package and the
    // cleanup (Remove from recents) is the safe action.
    status = 'missing';
    if (store !== null && store.document !== null) {
      title = store.document.title;
      documentId = store.document.id;
    } else {
      title = packageTitle(resolved, null);
    }
  } else if (store !== null && store.document !== null) {
    title = store.document.title;
    documentId = store.document.id;
  } else {
    const validated = await repository.validate(resolved);
    if (validated.ok) {
      title = validated.document.title;
      documentId = validated.document.id;
    } else {
      status = validated.error.code === 'newer-schema' ? 'newer-schema' : 'unreadable';
      try {
        const text = await fs.readFile(documentJsonPath(resolved), 'utf8');
        title = packageTitle(resolved, text);
      } catch {
        title = packageTitle(resolved, null);
      }
    }
  }

  // A lock in this process belongs to our editable store; only a read-only
  // store can be blocked by another session's live lock.
  let liveLock = false;
  let lock: LockInfoView | null = null;
  if (store === null || store.readOnly) {
    const record = await readDocumentLock(resolved, {
      appSupportDir: appSupportDir(),
    }).catch(() => null);
    if (record !== null) {
      liveLock = !isLockStale(record);
      lock = {
        pid: record.pid,
        host: record.host,
        sessionId: record.sessionId,
        acquiredAt: record.acquiredAt,
        heartbeatAt: record.heartbeatAt,
        corrupt: false,
      };
    }
  }

  const canTrash = status !== 'missing' && !liveLock;
  const reason =
    status === 'missing'
      ? 'This entry has no note folder.'
      : liveLock
        ? 'Another window is writing this note.'
        : undefined;
  return {
    packagePath: resolved,
    title,
    status,
    documentId,
    liveLock,
    lock,
    open,
    canTrash,
    ...(reason === undefined ? {} : { reason }),
  };
}

export type TrashItem = (target: string) => Promise<void>;

/**
 * Remove every session tab (and expanded-folder entry) at or under one path
 * after a folder or `.md` trash. Never touches recents or settings: those are
 * removed per contained note by the caller.
 */
export async function removeSessionPathsUnder(prefix: string): Promise<void> {
  try {
    await enqueueSessionWrite(async () => {
      const session = await readSession();
      const resolved = path.resolve(prefix);
      const library = session.activeLibrary ?? '';
      const tabs = session.tabs.filter((tab) => !isPathInside(resolved, tab.packagePath));
      const expanded = (session.expandedLibraryFolders ?? []).filter(
        (relative) => !isPathInside(resolved, path.join(library, relative)),
      );
      const tabsChanged = tabs.length !== session.tabs.length;
      const expandedChanged =
        expanded.length !== (session.expandedLibraryFolders ?? []).length;
      if (!tabsChanged && !expandedChanged) return;
      const activeTab =
        session.activeTab !== null && tabs.some((tab) => tab.packagePath === session.activeTab)
          ? session.activeTab
          : tabs[0]?.packagePath ?? null;
      await writeSessionFile({ ...session, tabs, activeTab, expandedLibraryFolders: expanded });
    });
  } catch {
    // Session cleanup is best effort; the renderer closes its tabs itself.
  }
}

/**
 * Move one plain library folder to the OS Trash. Every contained open note is
 * refused when unsaved or live-locked, then released; recents, per-document
 * settings, and session tabs of the contained notes are cleaned. The folder
 * itself (empty or not) is never silently deleted.
 */
export async function trashVaultFolder(
  resolved: string,
  preflight: TrashPreflight,
  trashItem: TrashItem,
): Promise<TrashDocumentResult> {
  const content = await vaultContentUnder(resolved);
  for (const note of content.notes) {
    const store = repository.get(note.path);
    if (store !== null && store.hasUnsavedChanges) {
      return {
        ok: false,
        code: 'unsaved',
        message: `“${note.title}” has unsaved changes. Save or discard them before moving the folder to the Trash.`,
      };
    }
  }
  for (const note of content.notes) {
    const { live } = await noteLiveLock(note.path);
    if (live) {
      return {
        ok: false,
        code: 'locked',
        message:
          'Another window is writing a note in this folder. Nothing was moved.',
      };
    }
  }

  for (const note of content.notes) {
    if (repository.get(note.path) === null) continue;
    await repository.close(note.path, { save: false });
    await breakStaleLock(note.path, { appSupportDir: appSupportDir() }).catch(
      () => undefined,
    );
  }

  try {
    await trashItem(resolved);
  } catch (error) {
    return {
      ok: false,
      code: 'trash-failed',
      message: `Couldn’t move “${preflight.title}” to the Trash. Nothing was changed.`,
      details: errorMessage(error),
    };
  }

  for (const note of content.notes) {
    await removeRecentDocument(note.path, appSupportDir()).catch(() => undefined);
    const sharedIdPaths = await sharedDocumentIdPaths(note.documentId, note.path);
    await removeDocumentSettingsEntries(
      appSupportDir(),
      { documentId: note.documentId, packagePath: note.path },
      { sharedIdPaths },
    ).catch(() => undefined);
  }
  await removeSessionPathsUnder(resolved);
  return { ok: true, library: await scanLibraryAfterChange() };
}

/**
 * Move one document package to the OS Trash after the explicit confirmation.
 *
 * The store is closed and the lock released before the move; the move is
 * Electron's `shell.trashItem` (never a recursive delete). A failure leaves the
 * file untouched and reports the OS error. A live lock is refused; a
 * stale/corrupt lock is broken here because the confirmation dialog is the
 * explicit authorization. On success the recent entry, per-document settings,
 * and session tab are removed.
 */
export async function trashDocument(
  packagePath: string,
  trashItem: TrashItem,
): Promise<TrashDocumentResult> {
  const preflight = await trashPreflight(packagePath);
  if (!preflight.canTrash) {
    const code =
      preflight.reason?.includes('library folder') === true
        ? 'library-root'
        : preflight.liveLock
          ? 'locked'
          : preflight.status === 'missing'
            ? 'not-found'
            : 'unknown';
    return {
      ok: false,
      code,
      message: preflight.reason ?? 'This document cannot be moved to the Trash.',
    };
  }
  const resolved = preflight.packagePath;
  if (!(await isInsideKnownLibrary(resolved))) {
    return { ok: false, code: 'not-found', message: 'Document is outside the known NoteForest libraries.' };
  }
  const root = await libraryRootForPath(resolved);
  if (root !== null) {
    const rootCanonical = await canonicalLibraryPath(root);
    const packageCanonical = await canonicalLibraryPath(resolved);
    if (rootCanonical === packageCanonical) {
      return {
        ok: false,
        code: 'library-root',
        message: 'The library folder itself can never be moved to the Trash.',
      };
    }
  }

  if (preflight.kind === 'markdown') {
    try {
      await trashItem(resolved);
    } catch (error) {
      return {
        ok: false,
        code: 'trash-failed',
        message: `Couldn’t move “${preflight.title}” to the Trash. Nothing was changed.`,
      details: errorMessage(error),
      };
    }
    await removeSessionPathsUnder(resolved);
    return { ok: true, library: await scanLibraryAfterChange() };
  }
  if (preflight.kind === 'folder') {
    return trashVaultFolder(resolved, preflight, trashItem);
  }

  const store = repository.get(resolved);
  if (store !== null && store.hasUnsavedChanges) {
    return {
      ok: false,
      code: 'unsaved',
      message: `“${preflight.title}” has unsaved changes. Save or discard them before moving it to the Trash.`,
    };
  }

  // Close the store and release our lock before the OS move. A stale/corrupt
  // lock is removed only here, after the confirmation.
  await repository.close(resolved, { save: false });
  const broken = await breakStaleLock(resolved, { appSupportDir: appSupportDir() });
  if (!broken.ok && broken.reason === 'locked') {
    return {
      ok: false,
      code: 'locked',
      message: 'Another window is writing this note. Nothing was moved.',
    };
  }
  if (!broken.ok && broken.reason === 'io-error') {
    return {
      ok: false,
      code: 'trash-failed',
      message: 'The note is still locked. Nothing was moved.',
      details: broken.message ?? 'filesystem error',
    };
  }

  try {
    await trashItem(resolved);
  } catch (error) {
    return {
      ok: false,
      code: 'trash-failed',
      message: `Couldn’t move “${preflight.title}” to the Trash. Nothing was changed.`,
      details:
        error instanceof Error && error.message.length > 0 ? error.message : String(error),
    };
  }

  await removeRecentDocument(resolved, appSupportDir()).catch(() => undefined);
  // A copy keeps the same document id (Save a copy / Finder duplicate): the
  // cleanup may use the id only when no other known package or session tab
  // shares it. Otherwise the copy keeps its override and its session tab.
  const sharedIdPaths = await sharedDocumentIdPaths(preflight.documentId, resolved);
  const removedSettings = await removeDocumentSettingsEntries(
    appSupportDir(),
    {
      documentId: preflight.documentId,
      packagePath: resolved,
    },
    { sharedIdPaths },
  ).catch(() => null);
  if (removedSettings !== null && removedSettings.ok && removedSettings.keptAmbiguous.length > 0) {
    console.warn(
      `[noteforest] kept document settings for ${removedSettings.keptAmbiguous.length} package(s) sharing document id ${preflight.documentId ?? 'unknown'}: ${removedSettings.keptAmbiguous.join(', ')}`,
    );
  }
  await removeSessionDocument(resolved, preflight.documentId, sharedIdPaths);
  return { ok: true, library: await scanLibraryAfterChange() };
}

/**
 * Cleanup-only removal for a package that no longer exists (`missing`). It
 * removes the recent entry, per-document settings, and session tab and never
 * deletes a folder or a file.
 */
export async function removeMissingDocument(
  packagePath: string,
  documentId: string | null = null,
): Promise<RemoveMissingDocumentResult> {
  if (typeof packagePath !== 'string' || packagePath.length === 0) {
    return { ok: false, message: 'No document path was provided.' };
  }
  if (isDraftKey(packagePath)) {
    await discardDraftSession(packagePath);
    return { ok: true, library: await scanLibrary() };
  }
  const resolved = path.resolve(packagePath);
  if (!(await isInsideKnownLibrary(resolved))) {
    return { ok: false, message: 'Document is outside the known NoteForest libraries.' };
  }
  if (await pathExists(documentJsonPath(resolved))) {
    return {
      ok: false,
      message: 'The document still exists. Use Move to Trash to remove it.',
    };
  }
  // An open tab may still hold the in-memory document; this cleanup never
  // writes and never deletes the folder.
  await repository.close(resolved, { save: false });
  await removeRecentDocument(resolved, appSupportDir()).catch(() => undefined);
  const sharedIdPaths = await sharedDocumentIdPaths(documentId, resolved);
  const removedSettings = await removeDocumentSettingsEntries(
    appSupportDir(),
    {
      documentId,
      packagePath: resolved,
    },
    { sharedIdPaths },
  ).catch(() => null);
  if (removedSettings !== null && removedSettings.ok && removedSettings.keptAmbiguous.length > 0) {
    console.warn(
      `[noteforest] kept document settings for ${removedSettings.keptAmbiguous.length} package(s) sharing document id ${documentId ?? 'unknown'}: ${removedSettings.keptAmbiguous.join(', ')}`,
    );
  }
  await removeSessionDocument(resolved, documentId, sharedIdPaths);
  return { ok: true, library: await scanLibraryAfterChange() };
}

/**
 * Other known packages and session tabs that carry one document id. The id is
 * not unique after a copy, so it can only be a cleanup key when this list is
 * empty (F3).
 */
export async function sharedDocumentIdPaths(
  documentId: string | null,
  packagePath: string,
): Promise<string[]> {
  if (documentId === null) return [];
  const resolved = path.resolve(packagePath);
  const paths = new Set<string>();
  for (const root of await knownLibraryPaths()) {
    if (!(await pathIsDirectory(root))) continue;
    const scanned = await scanVaultCached(root);
    for (const document of scanned.documents) {
      if (
        document.status === 'ok' &&
        document.documentId === documentId &&
        path.resolve(document.path) !== resolved
      ) {
        paths.add(document.path);
      }
    }
  }
  const session = await readSession();
  for (const tab of session.tabs) {
    if (tab.documentId === documentId && path.resolve(tab.packagePath) !== resolved) {
      paths.add(tab.packagePath);
    }
  }
  return [...paths];
}

/** Remove one document from the persisted session (tab + active fallback). */
export async function removeSessionDocument(
  packagePath: string,
  documentId: string | null,
  sharedIdPaths: readonly string[] = [],
): Promise<void> {
  try {
    await enqueueSessionWrite(async () => {
      const session = await readSession();
      const resolved = path.resolve(packagePath);
      const idShared =
        documentId !== null &&
        (sharedIdPaths.some((candidate) => path.resolve(candidate) !== resolved) ||
          session.tabs.some(
            (tab) =>
              tab.documentId === documentId && path.resolve(tab.packagePath) !== resolved,
          ));
      const tabs = session.tabs.filter(
        (tab) =>
          path.resolve(tab.packagePath) !== resolved &&
          !(
            documentId !== null &&
            !idShared &&
            tab.documentId !== undefined &&
            tab.documentId === documentId
          ),
      );
      if (tabs.length === session.tabs.length) return;
      if (
        idShared &&
        tabs.some(
          (tab) => documentId !== null && tab.documentId === documentId,
        )
      ) {
        console.warn(
          `[noteforest] kept the session tab of a package sharing document id ${documentId}; it is not the one that was removed.`,
        );
      }
      const activeTab =
        session.activeTab !== null &&
        tabs.some((tab) => tab.packagePath === session.activeTab)
          ? session.activeTab
          : tabs[0]?.packagePath ?? null;
      await writeSessionFile({ ...session, tabs, activeTab });
    });
  } catch {
    // Session cleanup is best effort; the renderer closes the tab itself.
  }
}

/* ------------------------------------------------- vault entries (phase 3) */

const VAULT_NAME_MAX = 120;

export function vaultFailure(
  code:
    | 'not-found'
    | 'library-root'
    | 'outside-library'
    | 'exists'
    | 'invalid-name'
    | 'invalid-target'
    | 'locked'
    | 'unsaved'
    | 'unknown',
  message: string,
): VaultActionResult {
  return { ok: false, code, message };
}

/** `assets`, hidden, backup, separator, and Markdown names are not folders. */
export function normalizeVaultFolderName(
  input: unknown,
): { ok: true; name: string } | { ok: false; message: string } {
  const name = typeof input === 'string' ? input.trim() : '';
  if (name.length === 0) return { ok: false, message: 'Enter a folder name.' };
  if (name === '.' || name === '..') {
    return { ok: false, message: 'That folder name is reserved.' };
  }
  if (name.startsWith('.')) {
    return { ok: false, message: 'A folder name cannot start with a dot.' };
  }
  if (/[\\/:\0]/.test(name)) {
    return { ok: false, message: 'A folder name cannot contain “/”, “\\”, or “:”.' };
  }
  if (name.length > VAULT_NAME_MAX) {
    return {
      ok: false,
      message: `A folder name cannot be longer than ${VAULT_NAME_MAX} characters.`,
    };
  }
  if (isVaultAssetDirName(name)) {
    return { ok: false, message: 'That name is reserved for note assets.' };
  }
  if (isVaultBackupName(name)) {
    return { ok: false, message: 'That name is reserved for backups.' };
  }
  if (isMarkdownFileName(name)) {
    return { ok: false, message: 'A folder name cannot end with a Markdown extension.' };
  }
  return { ok: true, name };
}

interface VaultEntryDescription {
  resolved: string;
  kind: VaultEntryKind;
  title: string;
  documentId: string | null;
  status: TrashDocumentStatus;
}

/**
 * Classify one existing library path: a plain folder, a note package (or a
 * missing one), or a Markdown guest file. Symlinks are never entries.
 */
export async function describeVaultEntry(
  targetPath: string,
): Promise<VaultEntryDescription | null> {
  const resolved = path.resolve(targetPath);
  let stats: Awaited<ReturnType<typeof fs.lstat>>;
  try {
    stats = await fs.lstat(resolved);
  } catch {
    return null;
  }
  if (stats.isSymbolicLink()) return null;
  if (stats.isFile()) {
    if (!isMarkdownFileName(resolved)) return null;
    return {
      resolved,
      kind: 'markdown',
      title: markdownFileTitle(resolved),
      documentId: null,
      status: 'ok',
    };
  }
  if (!stats.isDirectory()) return null;
  const hasDocumentJson = await pathExists(documentJsonPath(resolved));
  if (!hasDocumentJson) {
    const looksLikePackage =
      (await pathIsDirectory(path.join(resolved, VAULT_ASSETS_DIR))) ||
      (await pathExists(path.join(resolved, VAULT_MARKER_NAME)));
    if (!looksLikePackage) {
      return {
        resolved,
        kind: 'folder',
        title: path.basename(resolved) || 'Folder',
        documentId: null,
        status: 'ok',
      };
    }
    return {
      resolved,
      kind: 'note',
      title: packageTitle(resolved, null),
      documentId: null,
      status: 'missing',
    };
  }
  const store = repository.get(resolved);
  if (store !== null && store.document !== null) {
    return {
      resolved,
      kind: 'note',
      title: store.document.title,
      documentId: store.document.id,
      status: 'ok',
    };
  }
  const validated = await repository.validate(resolved);
  if (validated.ok) {
    return {
      resolved,
      kind: 'note',
      title: validated.document.title,
      documentId: validated.document.id,
      status: 'ok',
    };
  }
  let rawTitle = packageTitle(resolved, null);
  try {
    rawTitle = packageTitle(
      resolved,
      await fs.readFile(documentJsonPath(resolved), 'utf8'),
    );
  } catch {
    // The folder name is the honest fallback.
  }
  return {
    resolved,
    kind: 'note',
    title: rawTitle,
    documentId: null,
    status: validated.error.code === 'newer-schema' ? 'newer-schema' : 'unreadable',
  };
}

/** Contained notes/Markdown files and folder count for one folder. */
export async function vaultContentUnder(folder: string): Promise<{
  notes: VaultDocumentRow[];
  markdown: VaultDocumentRow[];
  folders: number;
}> {
  const scan = await repository.scanVault(folder);
  const notes: VaultDocumentRow[] = [];
  const markdown: VaultDocumentRow[] = [];
  let folders = 0;
  const walk = (nodes: VaultNode[]): void => {
    for (const node of nodes) {
      if (node.kind === 'folder') {
        folders += 1;
        walk(node.children);
      } else if (node.kind === 'note') {
        notes.push(node.row);
      } else {
        markdown.push(node.row);
      }
    }
  };
  walk(scan.nodes);
  return { notes, markdown, folders };
}

/** Live lock metadata for one package, unless this process holds the writer. */
export async function noteLiveLock(
  packagePath: string,
): Promise<{ live: boolean; lock: LockInfoView | null }> {
  const store = repository.get(packagePath);
  if (store !== null && !store.readOnly) return { live: false, lock: null };
  const record = await readDocumentLock(packagePath, {
    appSupportDir: appSupportDir(),
  }).catch(() => null);
  if (record === null) return { live: false, lock: null };
  return {
    live: !isLockStale(record),
    lock: {
      pid: record.pid,
      host: record.host,
      sessionId: record.sessionId,
      acquiredAt: record.acquiredAt,
      heartbeatAt: record.heartbeatAt,
      corrupt: false,
    },
  };
}

/** Every note path under one folder or entry, with its display title. */
export async function vaultNotesUnder(
  source: string,
  kind: VaultEntryKind,
  title: string,
): Promise<Array<{ path: string; title: string }>> {
  if (kind === 'markdown') return [];
  if (kind === 'note') return [{ path: source, title }];
  const content = await vaultContentUnder(source);
  return content.notes.map((note) => ({ path: note.path, title: note.title }));
}

/**
 * Session tabs, expanded folders, recent-document entries, and per-document
 * settings follow one move. Note identity is the document id, so the durable
 * settings map keeps its entry and only the path is re-keyed; a `.md` follows
 * by path and has no settings entry.
 */
export async function followMovedPaths(
  from: string,
  to: string,
  kind: VaultEntryKind,
  libraryRoot: string,
  documentId: string | null = null,
): Promise<VaultMoveView[]> {
  const fromResolved = path.resolve(from);
  const toResolved = path.resolve(to);
  const root = path.resolve(libraryRoot);
  const remap = (candidate: string): string => {
    if (!isPathInside(fromResolved, candidate)) return candidate;
    const relative = path.relative(fromResolved, candidate);
    return relative.length === 0 ? toResolved : path.join(toResolved, relative);
  };
  const toRelative = (absolute: string): string =>
    path.relative(root, absolute).split(path.sep).join('/');

  try {
    await enqueueSessionWrite(async () => {
      const session = await readSession();
      let changed = false;
      const tabs: SessionTabState[] = session.tabs.map((tab) => {
        if (!isPathInside(fromResolved, tab.packagePath)) return tab;
        changed = true;
        return { ...tab, packagePath: remap(tab.packagePath) };
      });
      const activeTab =
        session.activeTab !== null && isPathInside(fromResolved, session.activeTab)
          ? remap(session.activeTab)
          : session.activeTab;
      let expandedChanged = false;
      const expanded = (session.expandedLibraryFolders ?? []).map((relative) => {
        const absolute = path.join(root, relative);
        if (!isPathInside(fromResolved, absolute)) return relative;
        const nextRelative = toRelative(remap(absolute));
        if (nextRelative !== relative) expandedChanged = true;
        return nextRelative;
      });
      if (changed || activeTab !== session.activeTab || expandedChanged) {
        await writeSessionFile({
          ...session,
          tabs,
          activeTab,
          ...(session.expandedLibraryFolders === undefined
            ? {}
            : { expandedLibraryFolders: expanded }),
        });
      }
    });
  } catch {
    // Session follow-up is best effort; the renderer remaps its own tabs.
  }

  const moves: VaultMoveView[] = [];
  const seen = new Set<string>();
  const addMove = (move: VaultMoveView): void => {
    if (seen.has(move.from)) return;
    seen.add(move.from);
    moves.push(move);
  };
  if (kind === 'folder') {
    addMove({ from: fromResolved, to: toResolved, kind: 'folder', documentId: null });
    try {
      const content = await vaultContentUnder(toResolved);
      for (const note of content.notes) {
        addMove({
          from: path.join(fromResolved, path.relative(toResolved, note.path)),
          to: note.path,
          kind: 'note',
          documentId: note.documentId,
        });
      }
      for (const file of content.markdown) {
        addMove({
          from: path.join(fromResolved, path.relative(toResolved, file.path)),
          to: file.path,
          kind: 'markdown',
          documentId: null,
        });
      }
    } catch {
      // The move already succeeded; the renderer reopens from the fresh scan.
    }
  } else {
    addMove({ from: fromResolved, to: toResolved, kind, documentId });
  }

  try {
    const read = await readRecentDocuments(appSupportDir());
    let changed = false;
    const items = read.manifest.items.map((item) => {
      if (!isPathInside(fromResolved, item.path)) return item;
      changed = true;
      return { ...item, path: remap(item.path) };
    });
    if (changed) {
      await fs.mkdir(appSupportDir(), { recursive: true });
      await writeFileAtomic(
        recentManifestPath(appSupportDir()),
        `${JSON.stringify({ version: read.manifest.version, items }, null, 2)}\n`,
      );
    }
  } catch {
    // Recents are a convenience; the package is already at its new path.
  }

  if (kind !== 'markdown') {
    await remapDocumentSettingsPaths(appSupportDir(), fromResolved, toResolved).catch(
      () => undefined,
    );
  }
  return moves;
}

export async function createVaultFolder(
  input: CreateVaultFolderInput,
): Promise<VaultActionResult> {
  const parent = path.resolve(typeof input?.parentPath === 'string' ? input.parentPath : '');
  const root = await libraryRootForPath(parent);
  if (root === null) {
    return vaultFailure(
      'outside-library',
      'Choose a folder inside the current NoteForest library.',
    );
  }
  if (!(await pathIsDirectory(parent))) {
    return vaultFailure('not-found', 'That folder no longer exists.');
  }
  const parentDescription = await describeVaultEntry(parent);
  const parentIsRoot =
    (await canonicalLibraryPath(parent)) === (await canonicalLibraryPath(root));
  if (!parentIsRoot && (parentDescription === null || parentDescription.kind !== 'folder')) {
    return vaultFailure(
      'invalid-target',
      'Choose a folder, not a note package or a file.',
    );
  }
  const checked = normalizeVaultFolderName(input?.name);
  if (!checked.ok) return vaultFailure('invalid-name', checked.message);
  const target = path.join(parent, checked.name);
  if (await pathExists(target)) {
    return vaultFailure('exists', `“${checked.name}” already exists.`);
  }
  try {
    await fs.mkdir(target);
  } catch (error) {
    return vaultFailure('unknown', `Could not create the folder: ${errorMessage(error)}`);
  }
  return { ok: true, library: await scanLibraryAfterChange(root), moves: [] };
}

export async function prepareVaultMutation(
  sourcePath: string,
  kind: 'folder' | 'note' | 'markdown',
  title: string,
  actionLabel: 'moving' | 'renaming',
): Promise<VaultActionResult | null> {
  const affected = await vaultNotesUnder(sourcePath, kind, title);
  for (const note of affected) {
    const store = repository.get(note.path);
    if (store !== null && store.hasUnsavedChanges) {
      return vaultFailure(
        'unsaved',
        `“${note.title}” has unsaved changes. Save it before ${actionLabel}.`,
      );
    }
  }
  for (const note of affected) {
    const { live } = await noteLiveLock(note.path);
    if (live) {
      return vaultFailure(
        'locked',
        'Another NoteForest session is writing one of these notes. Close the other window and try again; the live lock is never broken.',
      );
    }
  }

  // Release this process's stores before the mutation. A stale lock inside the
  // package is broken here only because the move/rename itself is explicit.
  for (const note of affected) {
    if (repository.get(note.path) === null) continue;
    await repository.close(note.path, { save: false });
    await breakStaleLock(note.path, { appSupportDir: appSupportDir() }).catch(
      () => undefined,
    );
  }
  return null;
}

export async function renameVaultFolder(
  folderPath: string,
  name: string,
): Promise<VaultActionResult> {
  if (typeof folderPath !== 'string' || folderPath.length === 0) {
    return vaultFailure('not-found', 'No folder path was provided.');
  }
  const resolved = path.resolve(folderPath);
  const root = await libraryRootForPath(resolved);
  if (root === null) {
    return vaultFailure('outside-library', 'That folder is outside the known libraries.');
  }
  const rootCanonical = await canonicalLibraryPath(root);
  if ((await canonicalLibraryPath(resolved)) === rootCanonical) {
    return vaultFailure(
      'library-root',
      'The library folder itself cannot be renamed here. Use Reveal in Finder or replace it in Recent.',
    );
  }
  const description = await describeVaultEntry(resolved);
  if (description === null) return vaultFailure('not-found', 'That folder no longer exists.');
  if (description.kind !== 'folder') {
    return vaultFailure('invalid-target', 'Only folders can be renamed here.');
  }
  const checked = normalizeVaultFolderName(name);
  if (!checked.ok) return vaultFailure('invalid-name', checked.message);
  if (checked.name === description.title) {
    return { ok: true, library: await scanLibrary(), moves: [] };
  }
  const target = path.join(path.dirname(resolved), checked.name);
  // A case-only rename resolves to the same folder on a case-insensitive volume;
  // it is a valid rename, not an existing sibling.
  const caseOnly =
    path.basename(resolved).toLowerCase() === checked.name.toLowerCase() &&
    path.basename(resolved) !== checked.name;
  if (!caseOnly && (await pathExists(target))) {
    return vaultFailure('exists', `“${checked.name}” already exists in that folder.`);
  }
  const blocked = await prepareVaultMutation(resolved, 'folder', description.title, 'renaming');
  if (blocked !== null) return blocked;
  try {
    await fs.rename(resolved, target);
  } catch (error) {
    return vaultFailure('unknown', `Could not rename the folder: ${errorMessage(error)}`);
  }
  const moves = await followMovedPaths(resolved, target, 'folder', root);
  return { ok: true, library: await scanLibraryAfterChange(root), moves };
}

/**
 * Rename one note package folder on disk to match its new document title.
 * Closes the open store first, renames atomically, updates recents/settings/session,
 * and reopens the store at the new path so the renderer keeps editing seamlessly.
 */
export async function renameDocumentPackage(
  packagePath: string,
  title: string,
): Promise<VaultActionResult> {
  if (typeof packagePath !== 'string' || packagePath.length === 0) {
    return vaultFailure('not-found', 'No document path was provided.');
  }
  const resolved = path.resolve(packagePath);
  const root = await libraryRootForPath(resolved);
  if (root === null) {
    return vaultFailure('outside-library', 'That document is outside the known libraries.');
  }
  const description = await describeVaultEntry(resolved);
  if (description === null) return vaultFailure('not-found', 'That document no longer exists.');
  if (description.kind !== 'note') {
    return vaultFailure('invalid-target', 'Only note packages can be renamed here.');
  }
  const desiredSlug = slugifyTitle(title);
  if (path.basename(resolved) === desiredSlug) {
    return { ok: true, library: await scanLibrary(), moves: [] };
  }
  const wasOpen = repository.get(resolved) !== null;
  const liveLock = wasOpen ? null : await noteLiveLock(resolved);
  if (liveLock?.live === true) {
    return vaultFailure(
      'locked',
      `“${description.title}” is open in another NoteForest window or process. Close it before renaming.`,
    );
  }
  const parentDir = path.dirname(resolved);
  const caseOnly =
    path.basename(resolved).toLowerCase() === desiredSlug.toLowerCase() &&
    path.basename(resolved) !== desiredSlug;
  let target = path.join(parentDir, desiredSlug);
  if (!caseOnly) {
    let suffix = 2;
    while (await pathExists(target)) {
      target = path.join(parentDir, `${desiredSlug}-${suffix}`);
      suffix += 1;
    }
  }

  if (wasOpen) {
    await repository.close(resolved, { save: false });
  }
  try {
    await fs.rename(resolved, target);
  } catch (error) {
    if (wasOpen) {
      await repository.open(resolved, { registerRecent: false }).catch(() => undefined);
    }
    return vaultFailure('unknown', `Could not rename the document folder: ${errorMessage(error)}`);
  }
  const moves = await followMovedPaths(resolved, target, 'note', root, description.documentId);
  if (wasOpen) {
    await repository.open(target, { registerRecent: true });
  }
  return { ok: true, library: await scanLibraryAfterChange(root), moves };
}

/**
 * Move one folder, note package, or Markdown file into another library folder.
 *
 * Guards, in order: both paths are in the same known library, the destination
 * is a folder, a folder is never moved inside itself, the destination does not
 * exist, and every open note under the source is saved with no live lock from
 * another session. The renderer flushes first; these checks are the guard of
 * last resort.
 */
export async function moveVaultEntry(
  input: MoveVaultEntryInput,
): Promise<VaultActionResult> {
  if (typeof input?.sourcePath !== 'string' || input.sourcePath.length === 0) {
    return vaultFailure('not-found', 'No entry was chosen.');
  }
  if (
    typeof input?.targetFolderPath !== 'string' ||
    input.targetFolderPath.length === 0
  ) {
    return vaultFailure('invalid-target', 'Choose a destination folder.');
  }
  const source = path.resolve(input.sourcePath);
  const targetFolder = path.resolve(input.targetFolderPath);
  const root = await libraryRootForPath(source);
  if (root === null) {
    return vaultFailure('outside-library', 'That entry is outside the known libraries.');
  }
  const targetRoot = await libraryRootForPath(targetFolder);
  if (targetRoot === null || path.resolve(targetRoot) !== path.resolve(root)) {
    return vaultFailure('invalid-target', 'Move to a folder in the same library.');
  }
  const rootCanonical = await canonicalLibraryPath(root);
  if ((await canonicalLibraryPath(source)) === rootCanonical) {
    return vaultFailure('library-root', 'The library folder itself cannot be moved.');
  }
  if (!(await pathIsDirectory(targetFolder))) {
    return vaultFailure('invalid-target', 'The destination folder no longer exists.');
  }
  const targetDescription = await describeVaultEntry(targetFolder);
  const targetIsRoot =
    (await canonicalLibraryPath(targetFolder)) === (await canonicalLibraryPath(root));
  if (!targetIsRoot && (targetDescription === null || targetDescription.kind !== 'folder')) {
    return vaultFailure(
      'invalid-target',
      'Choose a folder, not a note package or a file.',
    );
  }
  const description = await describeVaultEntry(source);
  if (description === null) return vaultFailure('not-found', 'That entry no longer exists.');
  if (description.kind === 'folder' && isPathInside(source, targetFolder)) {
    return vaultFailure('invalid-target', 'A folder cannot be moved inside itself.');
  }
  if (path.dirname(source) === targetFolder) {
    return { ok: true, library: await scanLibrary(), moves: [] };
  }
  const destination = path.join(targetFolder, path.basename(source));
  if (await pathExists(destination)) {
    return vaultFailure(
      'exists',
      `“${path.basename(destination)}” already exists in the destination folder.`,
    );
  }

  const blocked = await prepareVaultMutation(source, description.kind, description.title, 'moving');
  if (blocked !== null) return blocked;

  try {
    await fs.rename(source, destination);
  } catch (error) {
    return vaultFailure('unknown', `Could not move the entry: ${errorMessage(error)}`);
  }
  const moves = await followMovedPaths(source, destination, description.kind, root, description.documentId);
  return { ok: true, library: await scanLibraryAfterChange(root), moves };
}

