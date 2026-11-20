/**
 * Library and vault actions: roots, folders, trash and missing-document recovery.
 *
 * Split from  (R-08a); behavior and exports are unchanged.
 */

import { type TrashPreflight } from '../../../shared/api';
import { cancelMarkdownAutosave, clearMarkdownSaveState, saveMarkdownNow } from '../markdown/markdown-save';
import { commitPageEdit } from '../page/page-edit-state';
import { errorToast } from '../lib/toast-details';
import { flushPendingSettingsEdits, flushSettingsWrites, useSettingsStore } from '../state/settings';
import { getRuntime, removeRuntime } from '../state/registry';
import { isDraftKey } from '../../../shared/drafts';
import { isMarkdownPath } from '../../../shared/markdown';
import { isPathInside } from '../lib/paths';
import { markdownEntry, useMarkdownFiles } from '../state/markdown';
import { toast } from 'sonner';
import { shell, activeRuntime, report, blockedByReadMode } from './shared.js';

export async function openLibrary(): Promise<void> {
  if (!(await flushBeforeLibrarySwitch())) return;
  const result = await window.noteforest.openLibrary();
  if (!result.ok) {
    if (result.canceled !== true) errorToast(result.message, result.details);
    return;
  }
  await applyLibraryResult(result);
}

export async function chooseLibraryParent(): Promise<string | null> {
  const choice = await window.noteforest.chooseLibraryParent();
  if (choice.canceled) return null;
  return choice.path ?? null;
}

export async function createLibrary(name: string, parentPath: string): Promise<boolean> {
  if (!(await flushBeforeLibrarySwitch())) return false;
  const result = await window.noteforest.createLibrary({ name, parentPath });
  if (!result.ok) {
    errorToast(result.message, result.details);
    return false;
  }
  await applyLibraryResult(result);
  return true;
}

export async function switchLibrary(libraryPath: string): Promise<void> {
  if (!(await flushBeforeLibrarySwitch())) return;
  const result = await window.noteforest.switchLibrary(libraryPath);
  if (!result.ok) {
    errorToast(result.message, result.details);
    return;
  }
  await applyLibraryResult(result);
}

export async function removeRecentLibrary(libraryPath: string): Promise<void> {
  if (!(await flushBeforeLibrarySwitch())) return;
  const result = await window.noteforest.removeRecentLibrary(libraryPath);
  if (!result.ok) {
    errorToast(result.message, result.details);
    return;
  }
  await applyLibraryResult(result);
}

export async function locateLibrary(missingPath: string): Promise<void> {
  if (!(await flushBeforeLibrarySwitch())) return;
  const result = await window.noteforest.locateLibrary(missingPath);
  if (!result.ok) {
    if (result.canceled !== true) errorToast(result.message, result.details);
    return;
  }
  await applyLibraryResult(result);
}

export async function refreshLibrary(): Promise<void> {
  const result = await window.noteforest.refreshLibrary();
  if (!result.ok) {
    errorToast(result.message, result.details);
    return;
  }
  await applyLibraryResult(result);
}

export async function revealLibraryPath(libraryPath?: string): Promise<void> {
  const result = await window.noteforest.revealLibrary(libraryPath);
  if (!result.ok) errorToast(result.message ?? 'Couldn’t reveal the library.', result.details);
}

export async function revealDocumentPath(packagePath: string): Promise<void> {
  const result = await window.noteforest.revealDocument(packagePath);
  if (!result.ok) errorToast(result.message ?? 'Couldn’t reveal the note.', result.details);
}

/* --------------------------------------------------------- Move to Trash */

/**
 * Open the confirmation for one library row. A live lock or an outside-library
 * path is reported directly and no destructive action is offered; a missing
 * package gets the cleanup-only variant instead.
 */
export async function requestTrashDocument(packagePath: string): Promise<void> {
  if (isDraftKey(packagePath)) {
    toast.info('This note is still a draft. Close its tab to discard it; nothing has been written.');
    return;
  }
  const preflight = await window.noteforest.trashPreflight(packagePath);
  if (!preflight.canTrash && (preflight.status !== 'missing' || preflight.liveLock)) {
    toast.error(preflight.reason ?? 'This document cannot be moved to the Trash.');
    return;
  }
  shell().openDialog({ kind: 'trash-document', packagePath, preflight });
}

/** Confirmed Move to Trash: flush first, then the main-process OS Trash move. */
export async function confirmTrashDocument(preflight: TrashPreflight): Promise<void> {
  const packagePath = preflight.packagePath;
  // A plain folder and a `.md` guest file have no package runtime of their own;
  // every open tab underneath is saved and closed before the OS move.
  if (preflight.kind === 'folder' || preflight.kind === 'markdown') {
    const contained = (shell().library?.documents ?? []).filter((document) =>
      isPathInside(packagePath, document.packagePath),
    );
    if (preflight.kind === 'folder') {
      const closed = await closeTabsForVaultChange(packagePath);
      if (closed === null) return;
      const result = await window.noteforest.trashDocument(packagePath);
      if (!result.ok) {
        errorToast(result.message, result.details);
        await reopenMovedTabs(closed, []);
        return;
      }
      shell().setLibrary(result.library);
      for (const document of contained) {
        useSettingsStore
          .getState()
          .forgetDocumentSettings(
            document.documentId,
            document.packagePath,
            sharedDocumentIdPaths(document.documentId, document.packagePath),
          );
      }
    } else {
      const result = await window.noteforest.trashDocument(packagePath);
      if (!result.ok) {
        errorToast(result.message, result.details);
        return;
      }
      shell().setLibrary(result.library);
      clearMarkdownSaveState(packagePath);
      useMarkdownFiles.getState().closeFile(packagePath);
      shell().closeTab(packagePath);
    }
    toast.success(`Moved “${preflight.title}” to the Trash`);
    return;
  }
  const runtime = getRuntime(packagePath);
  if (runtime !== null) {
    // An open Page Edit is not in the runtime until it commits.
    if (!(await commitPageEdit(packagePath))) {
      toast.error('Could not commit the Page Edit block before moving the note to the Trash.');
      return;
    }
    await runtime.flush();
    if (runtime.saveState === 'error') {
      toast.error(runtime.saveError ?? 'Could not save before moving the note to the Trash.');
      return;
    }
  }
  const result = await window.noteforest.trashDocument(packagePath);
  if (!result.ok) {
    errorToast(result.message, result.details);
    return;
  }
  shell().setLibrary(result.library);
  useSettingsStore
    .getState()
    .forgetDocumentSettings(
      preflight.documentId,
      packagePath,
      sharedDocumentIdPaths(preflight.documentId, packagePath),
    );
  if (runtime !== null) removeRuntime(packagePath);
  shell().closeTab(packagePath);
  toast.success(`Moved “${preflight.title}” to the Trash`);
}

/**
 * Other known packages and session tabs that carry one document id. A copy
 * keeps the same id, so the renderer cleanup must not remove the copy's
 * override either (F3).
 */
function sharedDocumentIdPaths(
  documentId: string | null,
  packagePath: string,
): string[] {
  if (documentId === null) return [];
  const state = shell();
  const paths = new Set<string>();
  for (const document of state.library?.documents ?? []) {
    if (document.documentId === documentId && document.packagePath !== packagePath) {
      paths.add(document.packagePath);
    }
  }
  for (const tab of state.tabs) {
    if (tab.packagePath === packagePath) continue;
    if (getRuntime(tab.packagePath)?.document.id === documentId) paths.add(tab.packagePath);
  }
  return [...paths];
}

/** Missing package: cleanup-only, never deletes anything. */
export async function confirmRemoveMissingDocument(preflight: TrashPreflight): Promise<void> {
  const result = await window.noteforest.removeMissingDocument(
    preflight.packagePath,
    preflight.documentId,
  );
  if (!result.ok) {
    errorToast(result.message, result.details);
    return;
  }
  shell().setLibrary(result.library);
  useSettingsStore
    .getState()
    .forgetDocumentSettings(
      preflight.documentId,
      preflight.packagePath,
      sharedDocumentIdPaths(preflight.documentId, preflight.packagePath),
    );
  if (getRuntime(preflight.packagePath) !== null) removeRuntime(preflight.packagePath);
  shell().closeTab(preflight.packagePath);
  toast.success(`Removed “${preflight.title}” from recents`);
}

/* ------------------------------------------------- vault entries (phase 3) */

/**
 * Library organization (folder create/rename/move/trash, note/Markdown move,
 * New note here) is app-level, exactly like New note and New library: it stays
 * available while a note is open in Read mode. Read mode gates document
 * **content** only (blocks, branches, anchors, table/formula edits).
 *
 * The renderer-side gate is the real one: there must be an open, present
 * library. A live lock and an unsaved/failed flush are refused by the
 * operation itself (`closeTabsForVaultChange` and the main-process guards), so
 * they are never turned into a disabled button that hides the reason.
 */
export function libraryMutationsEnabled(): boolean {
  const library = shell().library;
  return library !== null && library.libraryPath.length > 0 && !library.missing;
}

function vaultMutationBlocked(): boolean {
  if (libraryMutationsEnabled()) return false;
  toast.info('Open a library before creating or changing files.');
  return true;
}

interface ClosedVaultTab {
  path: string;
  kind: 'note' | 'markdown';
  active: boolean;
}

/**
 * Flush and close every open note/guest tab at or under one path before a
 * vault move or trash. Returns the closed tabs (to reopen when the operation is
 * refused) or null when a save refused the change.
 */
async function closeTabsForVaultChange(targetPath: string): Promise<ClosedVaultTab[] | null> {
  const affected = shell().tabs.filter((tab) => isPathInside(targetPath, tab.packagePath));
  if (affected.length > 0) {
    await flushPendingSettingsEdits();
    const settings = await flushSettingsWrites();
    if (!settings.ok) {
      errorToast(settings.message, settings.details);
      return null;
    }
  }
  const closed: ClosedVaultTab[] = [];
  const activeBefore = shell().activeTab;
  for (const tab of affected) {
    const path = tab.packagePath;
    if (isMarkdownPath(path)) {
      cancelMarkdownAutosave(path);
      const entry = markdownEntry(path);
      if (entry !== null && entry.dirty) {
        const outcome = await saveMarkdownNow(path, { manual: true });
        if (outcome.status !== 'saved' && outcome.status !== 'clean') {
          toast.error(
            outcome.status === 'conflict'
              ? 'This Markdown file changed outside NoteForest. Resolve it before moving the file.'
              : outcome.status === 'missing'
                ? 'This file is no longer on disk. Nothing was written.'
                : outcome.message,
          );
          return null;
        }
      }
      clearMarkdownSaveState(path);
      useMarkdownFiles.getState().closeFile(path);
      shell().closeTab(path);
      closed.push({ path, kind: 'markdown', active: activeBefore === path });
      continue;
    }
    const runtime = getRuntime(path);
    if (runtime !== null) {
      // An open Page Edit is not in the runtime until it commits.
      if (!(await commitPageEdit(path))) {
        toast.error('Could not commit the Page Edit block before moving.');
        return null;
      }
      await runtime.flush();
      if (runtime.saveState === 'error') {
        toast.error(runtime.saveError ?? 'Could not save before moving.');
        return null;
      }
      await window.noteforest.closeDocument(path, { save: false });
      removeRuntime(path);
    }
    shell().closeTab(path);
    closed.push({ path, kind: 'note', active: activeBefore === path });
  }
  return closed;
}

/** Reopen the tabs a refused/finished vault change closed, at their new paths. */
async function reopenMovedTabs(
  closed: readonly ClosedVaultTab[],
  moves: ReadonlyArray<{ from: string; to: string }>,
): Promise<void> {
  const mapping = new Map(moves.map((move) => [move.from, move.to]));
  let active: string | null = null;
  for (const tab of closed) {
    const target = mapping.get(tab.path) ?? (moves.length === 0 ? tab.path : null);
    if (target === null) continue;
    if (tab.kind === 'markdown') await openMarkdownPath(target);
    else await openPath(target);
    if (tab.active) active = target;
  }
  if (active !== null) shell().setActiveTab(active);
}

export async function revealVaultPath(targetPath: string): Promise<void> {
  const result = await window.noteforest.revealVaultEntry(targetPath);
  if (!result.ok) errorToast(result.message ?? 'Couldn’t reveal this item.', result.details);
}

export async function createVaultFolder(parentPath: string, name: string): Promise<boolean> {
  if (vaultMutationBlocked()) return false;
  const result = await window.noteforest.createVaultFolder({ parentPath, name });
  if (!result.ok) {
    errorToast(result.message, result.details);
    return false;
  }
  shell().setLibrary(result.library);
  return true;
}

export async function renameVaultFolder(folderPath: string, name: string): Promise<boolean> {
  if (vaultMutationBlocked()) return false;
  const closed = await closeTabsForVaultChange(folderPath);
  if (closed === null) return false;
  const result = await window.noteforest.renameVaultFolder(folderPath, name);
  if (!result.ok) {
    errorToast(result.message, result.details);
    await reopenMovedTabs(closed, []);
    return false;
  }
  shell().setLibrary(result.library);
  await reopenMovedTabs(closed, result.moves);
  return true;
}

export async function moveVaultEntryTo(
  sourcePath: string,
  targetFolderPath: string,
): Promise<boolean> {
  if (vaultMutationBlocked()) return false;
  const closed = await closeTabsForVaultChange(sourcePath);
  if (closed === null) return false;
  const result = await window.noteforest.moveVaultEntry({ sourcePath, targetFolderPath });
  if (!result.ok) {
    errorToast(result.message, result.details);
    await reopenMovedTabs(closed, []);
    return false;
  }
  shell().setLibrary(result.library);
  await reopenMovedTabs(closed, result.moves);
  return true;
}

export function openNewFolderDialog(parentPath: string): void {
  if (vaultMutationBlocked()) return;
  shell().openDialog({ kind: 'new-folder', parentPath });
}

export function openRenameFolderDialog(folderPath: string, name: string): void {
  if (vaultMutationBlocked()) return;
  shell().openDialog({ kind: 'rename-folder', path: folderPath, name });
}

export function openMoveVaultEntryDialog(entry: {
  path: string;
  name: string;
  entryKind: 'folder' | 'note' | 'markdown';
}): void {
  if (vaultMutationBlocked()) return;
  shell().openDialog({
    kind: 'move-vault-entry',
    path: entry.path,
    name: entry.name,
    entryKind: entry.entryKind,
  });
}

/**
 * Folder row context menu (phase 3). Library organization is app-level: the
 * entries stay available in Read mode (design §6). The order is create first,
 * then rename/move, then Reveal, then the destructive action.
 */
export function openVaultFolderMenu(
  folderPath: string,
  anchor: { x: number; y: number },
): void {
  const enabled = libraryMutationsEnabled();
  shell().openContextMenu(anchor.x, anchor.y, [
    {
      id: 'vault-new-note',
      label: 'New note here',
      disabled: !enabled,
      ...(enabled ? { onSelect: () => void createNewDocument(folderPath) } : {}),
    },
    { id: 'sep-vault-new-note', label: '', separator: true },
    {
      id: 'vault-new-folder',
      label: 'New folder…',
      disabled: !enabled,
      ...(enabled
        ? { onSelect: () => openNewFolderDialog(folderPath) }
        : {}),
    },
    {
      id: 'vault-rename-folder',
      label: 'Rename folder…',
      disabled: !enabled,
      ...(enabled
        ? {
            onSelect: () =>
              openRenameFolderDialog(folderPath, folderPath.split('/').at(-1) ?? ''),
          }
        : {}),
    },
    {
      id: 'vault-move-folder',
      label: 'Move to folder…',
      disabled: !enabled,
      ...(enabled
        ? {
            onSelect: () =>
              openMoveVaultEntryDialog({
                path: folderPath,
                name: folderPath.split('/').at(-1) ?? '',
                entryKind: 'folder',
              }),
          }
        : {}),
    },
    { id: 'sep-vault', label: '', separator: true },
    {
      id: 'vault-reveal',
      label: 'Reveal in Finder',
      onSelect: () => void revealVaultPath(folderPath),
    },
    {
      id: 'vault-trash-folder',
      label: 'Move to Trash…',
      danger: true,
      disabled: !enabled,
      ...(enabled
        ? { onSelect: () => void requestTrashDocument(folderPath) }
        : {}),
    },
  ]);
}
import { applyLibraryResult, createNewDocument, flushBeforeLibrarySwitch, openMarkdownPath, openPath } from './tabs.js';
