/**
 * Tab/document actions: open, create, save, close, draft and recent-tab flows.
 *
 * Split from  (R-08a); behavior and exports are unchanged.
 */

import { type ApplyOutcome, type DocumentRuntime } from '../state/runtime';
import { type LibraryActionSuccess, type MarkdownFileView, type OpenDocumentResult, type RecoveryDocumentView } from '../../../shared/api';
import { allRuntimes, getRuntime, registerRuntime, removeRuntime } from '../state/registry';
import { cancelMarkdownAutosave, clearMarkdownSaveState, saveMarkdownNow } from '../markdown/markdown-save';
import { chapterIdOf, deleteNeedsConfirmation } from '../lib/tree';
import { chapterInsertIndex } from '../lib/chapters';
import { commitPageEdit, pageEditHasUncommittedText } from '../page/page-edit-state';
import { errorToast } from '../lib/toast-details';
import { flushPendingSettingsEdits, flushSettingsWrites, useSettingsStore } from '../state/settings';
import { isDraftKey } from '../../../shared/drafts';
import { isMarkdownPath } from '../../../shared/markdown';
import { isPathInside } from '../lib/paths';
import { markdownEntry, useMarkdownFiles } from '../state/markdown';
import { setEditorChapterFocus } from '../editor/editor-ui';
import { toast } from 'sonner';
import { useShell } from '../state/shell';
import { shell, activeRuntime, report, blockedByReadMode } from './shared.js';

const openingDeferredTabs = new Map<string, Promise<void>>();

/**
 * Hydrate a background tab that was restored lazily from `shell-session.json`
 * without opening its package during bootstrap. Safe to call concurrently;
 * if the user closes the tab while the IPC open is in flight, the opened store
 * is released and the tab is never resurrected.
 */
export function hydrateDeferredTab(packagePath: string): Promise<void> {
  const existing = openingDeferredTabs.get(packagePath);
  if (existing !== undefined) return existing;
  const tab = shell().tabs.find((item) => item.packagePath === packagePath);
  if (tab?.deferred !== true) return Promise.resolve();

  const stillOpen = (): boolean =>
    shell().tabs.some((item) => item.packagePath === packagePath);

  const task = (async () => {
    try {
      if (isMarkdownPath(packagePath)) {
        const read = await window.noteforest.readMarkdownFile(packagePath);
        if (!stillOpen()) return;
        const file: MarkdownFileView = read.ok
          ? read.file
          : {
              path: packagePath,
              title: tab.title,
              markdown: '',
              base: null,
              readOnly: true,
              error: read.message ?? 'The Markdown file could not be read.',
            };
        clearMarkdownSaveState(file.path);
        useMarkdownFiles.getState().openFile(file);
        shell().openTab(
          {
            packagePath: file.path,
            tabKey: file.path,
            title: file.title,
            kind: 'markdown',
            ...(file.readOnly ? { readOnlyReason: file.readOnlyReason } : {}),
            ...(file.error !== undefined ? { missing: true } : {}),
          },
          { activate: false },
        );
        if (file.readOnly) {
          useShell.getState().setDocumentViewState(file.path, {
            layout: 'continuous',
            interactionMode: 'read',
          });
        }
        return;
      }

      const result = await window.noteforest.openDocument(packagePath);
      if (!stillOpen()) {
        if (!isOpenFailure(result) && !isRecoveryResult(result)) {
          await window.noteforest.closeDocument(packagePath, { save: false });
        }
        return;
      }
      if (isOpenFailure(result)) {
        shell().openTab(
          {
            packagePath,
            tabKey: packagePath,
            title: tab.title,
            missing: true,
          },
          { activate: false },
        );
        errorToast(result.message, result.details);
        return;
      }
      if (isRecoveryResult(result)) {
        shell().openTab(
          {
            packagePath: result.packagePath,
            tabKey: result.packagePath,
            title: result.title,
            recovery: {
              status: result.status,
              reason: result.reason,
              ...(result.reasonDetails === undefined
                ? {}
                : { reasonDetails: result.reasonDetails }),
              details: result.details,
              warnings: result.warnings,
            },
          },
          { activate: false },
        );
        return;
      }
      registerRuntime(
        result,
        tab.deferredSessionTab,
        shell().collapsedTopics[packagePath],
      );
      useSettingsStore
        .getState()
        .adoptDocumentSettings(packagePath, result.document.id);
      shell().openTab(
        {
          packagePath,
          tabKey: `${result.document.id}:${packagePath}`,
          title: result.document.title,
          ...(result.status === 'read-only' ? { readOnlyReason: result.readOnlyReason } : {}),
        },
        { activate: false },
      );
      if (result.status === 'read-only') {
        toast.error('This note opened read-only. Your file was not changed.');
      }
    } finally {
      openingDeferredTabs.delete(packagePath);
    }
  })();

  openingDeferredTabs.set(packagePath, task);
  return task;
}

export async function openPath(packagePath: string): Promise<boolean> {
  if (isMarkdownPath(packagePath)) return openMarkdownPath(packagePath);
  const inFlight = openingDeferredTabs.get(packagePath);
  if (inFlight !== undefined) await inFlight;
  const existing = getRuntime(packagePath);
  if (existing !== null) {
    await syncActiveLibraryForPath(packagePath);
    shell().setActiveTab(packagePath);
    return true;
  }
  const result = await window.noteforest.openDocument(packagePath);
  if (isOpenFailure(result)) {
    errorToast(result.message, result.details);
    return false;
  }
  await syncActiveLibraryForPath(packagePath);
  if (isRecoveryResult(result)) {
    shell().openTab({
      packagePath: result.packagePath,
      tabKey: result.packagePath,
      title: result.title,
      recovery: {
        status: result.status,
        reason: result.reason,
        ...(result.reasonDetails === undefined
          ? {}
          : { reasonDetails: result.reasonDetails }),
        details: result.details,
        warnings: result.warnings,
      },
    });
    return true;
  }
  const deferredSessionTab = shell().tabs.find(
    (item) => item.packagePath === packagePath,
  )?.deferredSessionTab;
  const runtime = registerRuntime(
    result,
    deferredSessionTab,
    shell().collapsedTopics[packagePath],
  );
  // A document moved/renamed on disk keeps its personal settings: re-key the
  // durable entry from the canonical id to the newly opened path (S2-2).
  useSettingsStore
    .getState()
    .adoptDocumentSettings(packagePath, result.document.id);
  shell().openTab({
    packagePath,
    // A copy keeps the document id, so the path keeps the editor key unique
    // for two open copies (F3). A draft keys by the document id so its
    // materialization never remounts the editor.
    tabKey: `${result.document.id}:${packagePath}`,
    title: result.document.title,
    ...(result.status === 'read-only' ? { readOnlyReason: result.readOnlyReason } : {}),
  });
  if (result.status === 'read-only') {
    toast.error('This note opened read-only. Your file was not changed.');
  }
  void runtime;
  return true;
}

function isOpenFailure(
  result: OpenDocumentResult,
): result is { ok: false; message: string; packagePath: string } {
  return 'ok' in result && result.ok === false;
}

function isRecoveryResult(result: OpenDocumentResult): result is RecoveryDocumentView {
  return 'recovery' in result && result.recovery === true;
}

/* ------------------------------------------------------ Markdown guest files */

/** True when the active tab is a Markdown guest file (never a package). */
export function activeTabIsMarkdown(): boolean {
  const path = shell().activeTab;
  return path !== null && isMarkdownPath(path);
}

function adoptMarkdownFile(file: MarkdownFileView): void {
  // A fresh open starts with no pending timer, conflict block, or write chain
  // inherited from a previous session on the same path.
  clearMarkdownSaveState(file.path);
  useMarkdownFiles.getState().openFile(file);
  shell().openTab({
    packagePath: file.path,
    tabKey: file.path,
    title: file.title,
    kind: 'markdown',
    ...(file.readOnly ? { readOnlyReason: file.readOnlyReason } : {}),
  });
  useShell.getState().setDocumentViewState(file.path, {
    layout: 'continuous',
    interactionMode: file.readOnly ? 'read' : 'edit',
  });
}

/** Open a `.md` path from the library, a session restore, or Reopen Tab. */
export async function openMarkdownPath(path: string): Promise<boolean> {
  const existing = markdownEntry(path);
  if (existing !== null) {
    shell().setActiveTab(path);
    return true;
  }
  const result = await window.noteforest.readMarkdownFile(path);
  if (!result.ok) {
    if (result.canceled !== true) {
      errorToast(result.message ?? 'Couldn’t open the file.', result.details);
    }
    return false;
  }
  adoptMarkdownFile(result.file);
  return true;
}

/** File → Open Markdown…: one native picker, then the same guest tab. */
export async function openMarkdownDialog(): Promise<void> {
  const result = await window.noteforest.openMarkdownFile();
  if (!result.ok) {
    if (result.canceled !== true) {
      errorToast(result.message ?? 'Couldn’t open the file.', result.details);
    }
    return;
  }
  adoptMarkdownFile(result.file);
  await syncActiveLibraryForPath(result.file.path);
}

/**
 * `+` creates an in-memory draft bound to the active library. Nothing is
 * written, locked, or added to the library list/recents until the first real
 * mutation materializes it. The global New note is root-bound; a folder's
 * "New note here" passes the target folder and the package appears inside it.
 */
export async function createNewDocument(targetFolderPath?: string): Promise<void> {
  const result = await window.noteforest.createDraft(
    targetFolderPath === undefined ? undefined : { targetFolderPath },
  );
  if (!result.ok) {
    errorToast(result.message, result.details);
    return;
  }
  const { snapshot } = result.draft;
  registerRuntime(snapshot, undefined, undefined);
  shell().openTab({
    packagePath: snapshot.packagePath,
    tabKey: snapshot.document.id,
    title: snapshot.document.title,
  });
}

/** Retry a failed draft materialization (library reconnected, lock freed). */
export async function retryDraftMaterialization(runtime: DocumentRuntime): Promise<boolean> {
  const result = await runtime.ensureMaterialized();
  if (!result.ok) {
    errorToast(result.message, result.details);
    return false;
  }
  return true;
}

/** Choose another library for a draft whose creation library is missing. */
export async function chooseLibraryForDraft(runtime: DocumentRuntime): Promise<void> {
  if (!runtime.isDraft) return;
  const result = await window.noteforest.chooseDraftLibrary(runtime.packagePath);
  if (!result.ok) {
    if (result.canceled !== true) errorToast(result.message, result.details);
    return;
  }
  shell().setLibrary(result.library);
  await retryDraftMaterialization(runtime);
}

/* ------------------------------------------------------------- libraries */

export async function applyLibraryResult(result: LibraryActionSuccess): Promise<void> {
  useShell.getState().setLibrary(result.library);
  for (const mapping of result.reconciledTabs ?? []) {
    const state = useShell.getState();
    if (!state.tabs.some((tab) => tab.packagePath === mapping.from)) continue;
    state.closeTab(mapping.from);
    await openPath(mapping.to);
  }
}

/**
 * Flush every open document and pending settings write before a library switch.
 * A failed flush blocks the switch with the real error (LD-03 keeps tabs open).
 */
export async function flushBeforeLibrarySwitch(): Promise<boolean> {
  for (const runtime of allRuntimes()) {
    if (!(await commitPageEdit(runtime.packagePath))) {
      toast.error('Page Edit wasn’t saved, so the library didn’t change.');
      return false;
    }
  }
  await flushPendingSettingsEdits();
  const settings = await flushSettingsWrites();
  if (!settings.ok) {
    errorToast(settings.message, settings.details);
    return false;
  }
  for (const runtime of allRuntimes()) {
    await runtime.flush();
    if (runtime.saveState === 'error') {
      toast.error(runtime.saveError ?? 'The note wasn’t saved, so the library didn’t change.');
      return false;
    }
  }
  return true;
}

/**
 * LD-03: activating a tab from another known library makes that library
 * active. Switching from the Library menu never retargets open tabs.
 */
export async function syncActiveLibraryForPath(packagePath: string): Promise<void> {
  // A draft has no library path of its own; it keeps its creation binding until
  // materialization (LD-10).
  if (isDraftKey(packagePath)) return;
  const state = useShell.getState();
  const library = state.library;
  if (library === null) return;
  if (library.libraryPath.length > 0 && isPathInside(library.libraryPath, packagePath)) {
    // Materialization adds a package the last scan did not see; activation of a
    // known row is a no-op.
    if (!library.documents.some((document) => document.packagePath === packagePath)) {
      const refreshed = await window.noteforest.refreshLibrary();
      if (refreshed.ok) await applyLibraryResult(refreshed);
    }
    return;
  }
  const target = library.libraries.find((entry) => isPathInside(entry.path, packagePath));
  if (target === undefined || target.active) return;
  const result = await window.noteforest.switchLibrary(target.path);
  if (!result.ok) {
    errorToast(result.message, result.details);
    return;
  }
  await applyLibraryResult(result);
}

export async function createChapter(): Promise<ApplyOutcome | null> {
  const runtime = activeRuntime();
  if (runtime === null) return null;
  if (blockedByReadMode(runtime)) return null;
  const selected = runtime.selectedBlockId;
  const selectedChapterId = selected === null ? null : chapterIdOf(runtime.document, selected);
  // Insert immediately after the active chapter; without a selection, append.
  const atIndex = chapterInsertIndex(runtime.document.chapters, selectedChapterId);
  // One queue task and one structural inverse: a single ⌘Z removes the new
  // chapter and its first block (see DocumentRuntime.createChapterWithFirstBlock).
  const created = await runtime.createChapterWithFirstBlock('New chapter', atIndex);
  if (!created.ok) {
    errorToast(created.message ?? 'Couldn’t create a chapter.', created.details);
    return created;
  }
  const chapterId = created.chapterId;
  if (chapterId === undefined) {
    toast.error('The chapter wasn’t created.');
    return { ok: false, message: 'The chapter wasn’t created.' };
  }
  // Focus the new chapter's title immediately before the async save so disk
  // I/O never steals focus mid-typing.
  setEditorChapterFocus(runtime, chapterId);
  if (runtime.editor !== null) {
    setEditorChapterFocus(runtime.editor, chapterId);
  }
  await runtime.saveNow();
  return created;
}

/**
 * Delete confirmation is a document command, not a text edit: plain Backspace
 * never deletes a block, ⌘Backspace/Delete does. A block with descendants
 * always asks promote vs subtree. A leaf block asks only when incoming
 * reference edges from outside the deletion would be removed with it (S3-8);
 * a bare leaf keeps the fast path.
 */
export function requestBlockDelete(runtime: DocumentRuntime, blockId: string): void {
  if (blockedByReadMode(runtime)) return;
  if (deleteNeedsConfirmation(runtime.document, blockId)) {
    shell().openDialog({ kind: 'delete-block', blockId });
    return;
  }
  report(runtime.deleteBlock(blockId, 'promote'));
}

/** Add a top-level block to the chapter of the selected block, else the last. */
export function addTopLevelContextual(runtime: DocumentRuntime): void {
  if (blockedByReadMode(runtime)) return;
  const selected = runtime.selectedBlockId;
  const selectedChapterId = selected === null ? null : chapterIdOf(runtime.document, selected);
  const chapterId =
    selectedChapterId ?? runtime.document.chapters.at(-1)?.id ?? null;
  if (chapterId === null) return;
  report(
    runtime.addTopLevel(chapterId).then((outcome) => {
      if (outcome.ok && outcome.blockId !== undefined) {
        runtime.focusBlock(outcome.blockId);
      }
      return outcome;
    }),
  );
}

export async function renameDocument(title: string): Promise<void> {
  const runtime = activeRuntime();
  if (runtime === null) return;
  const clean = title.trim();
  if (clean.length === 0 || clean === runtime.document.title) return;
  // A rename is a real mutation: a draft materializes first so the title change
  // and the package are saved together.
  if (runtime.isDraft) {
    const prepared = await runtime.ensureMaterialized();
    if (!prepared.ok) {
      toast.error(prepared.message);
      return;
    }
  }
  const outcome = await runtime.applyStructural({ type: 'document.rename', title: clean });
  if (!outcome.ok) {
    errorToast(outcome.message ?? 'Couldn’t rename the document.', outcome.details);
    return;
  }
  shell().updateTitle(runtime.packagePath, clean);
  await runtime.saveNow();
  const renamed = await window.noteforest.renameDocumentPackage(runtime.packagePath, clean);
  if (renamed.ok) {
    const movedTo = renamed.moves[0]?.to;
    if (movedTo !== undefined) {
      runtime.adoptPackagePath(movedTo, { library: renamed.library });
      shell().updateTitle(runtime.packagePath, clean);
    } else {
      shell().setLibrary(renamed.library);
    }
  } else {
    toast.warning(renamed.message);
    const library = await window.noteforest.scanLibrary();
    shell().setLibrary(library);
  }
}

export async function renameChapter(chapterId: string, title: string): Promise<void> {
  const runtime = activeRuntime();
  if (runtime === null) return;
  if (blockedByReadMode(runtime)) return;
  const clean = title.trim();
  report(
    await runtime.applyStructural({
      type: 'chapter.rename',
      chapterId,
      title: clean.length === 0 ? null : clean,
    }),
  );
}

export async function saveActive(): Promise<void> {
  if (activeTabIsMarkdown()) {
    const path = shell().activeTab;
    if (path === null) return;
    cancelMarkdownAutosave(path);
    const outcome = await saveMarkdownNow(path, { manual: true });
    if (outcome.status === 'failed') toast.error(outcome.message);
    else if (outcome.status === 'blocked') toast.info(outcome.message);
    else if (outcome.status === 'missing') {
      toast.error('This file is no longer on disk. Nothing was written.');
    }
    return;
  }
  const runtime = activeRuntime();
  if (runtime === null) return;
  if (!(await commitPageEdit(runtime.packagePath))) {
    toast.error('Page Edit wasn’t saved.');
    return;
  }
  await runtime.saveNow();
  if (runtime.saveState === 'error') {
    toast.error(runtime.saveError ?? 'The note wasn’t saved.');
  }
}

export async function closeTab(
  packagePath: string,
  options: { force?: boolean; save?: boolean } = {},
): Promise<void> {
  // A Markdown guest file lives only in the renderer. A dirty tab uses the
  // same Save / Don't Save / Cancel prompt as a note; Save writes atomically
  // first and keeps the tab open when it conflicts.
  if (isMarkdownPath(packagePath)) {
    const entry = markdownEntry(packagePath);
    const dirty = entry !== null && entry.dirty;
    if (dirty && options.force !== true) {
      // The dialog owns the decision: do not autosave behind it. Otherwise
      // "Don't Save" could race a debounce that already wrote the file.
      cancelMarkdownAutosave(packagePath);
      shell().openDialog({ kind: 'markdown-close', path: packagePath });
      return;
    }
    if (dirty && options.save === true) {
      cancelMarkdownAutosave(packagePath);
      const outcome = await saveMarkdownNow(packagePath, { manual: true });
      if (outcome.status === 'conflict') {
        shell().openDialog({ kind: 'markdown-conflict', path: packagePath });
        return;
      }
      if (outcome.status !== 'saved' && outcome.status !== 'clean') {
        toast.error(
          outcome.status === 'blocked'
            ? outcome.message
            : outcome.status === 'missing'
              ? 'This file is no longer on disk. Nothing was written.'
              : outcome.message,
        );
        return;
      }
    }
    clearMarkdownSaveState(packagePath);
    useMarkdownFiles.getState().closeFile(packagePath);
    const tab = shell().tabs.find((item) => item.packagePath === packagePath);
    if (tab !== undefined) shell().pushClosed(tab);
    shell().closeTab(packagePath);
    return;
  }
  const runtime = getRuntime(packagePath);
  const tab = shell().tabs.find((item) => item.packagePath === packagePath);
  // A clean note can still own an uncommitted Page Edit overlay: its typed
  // text is not in the runtime until the block commits, so closing without
  // asking would discard it silently.
  const pageEditDirty = pageEditHasUncommittedText(packagePath);
  if (
    runtime !== null &&
    options.force !== true &&
    ((runtime.dirty && runtime.saveState !== 'saved') || pageEditDirty)
  ) {
    shell().openDialog({ kind: 'close-tab', packagePath });
    return;
  }
  if (runtime !== null) {
    // "Don't Save" discards the overlay too: committing it against the user's
    // choice would write the text they explicitly declined to keep.
    if (options.save !== false) {
      if (!(await commitPageEdit(packagePath))) {
        toast.error('Page Edit wasn’t saved, so the tab stayed open.');
        return;
      }
      await runtime.flush();
      if (runtime.saveState === 'error') {
        toast.error(runtime.saveError ?? 'The note wasn’t saved, so the tab stayed open.');
        return;
      }
    }
    // A draft key is discarded in the main process; a materialized document
    // path releases its store and lock as usual.
    await window.noteforest.closeDocument(runtime.packagePath, { save: false });
    removeRuntime(runtime.packagePath);
  }
  // A draft is never a reopenable closed tab: it has no package on disk until
  // it materializes, and a discarded draft must not be reopened.
  if (tab !== undefined && !isDraftKey(tab.packagePath)) shell().pushClosed(tab);
  shell().closeTab(packagePath);
}

export async function closeActiveTab(): Promise<void> {
  const current = shell().activeTab;
  if (current !== null) await closeTab(current);
}

export async function reopenClosedTab(): Promise<void> {
  const tab = shell().popClosed();
  if (tab === undefined) {
    toast.info('No recently closed tab.');
    return;
  }
  const opened = await openPath(tab.packagePath);
  if (!opened) {
    toast.error('That note is no longer available.');
  }
}

