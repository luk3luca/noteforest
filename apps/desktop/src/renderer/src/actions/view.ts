/**
 * View actions: layout, mode, zoom, page navigation, find, focus and history.
 *
 * Split from  (R-08a); behavior and exports are unchanged.
 */

import { type Document } from '@noteforest/core';
import { type DocumentLayout, type InteractionMode, type PageFit } from '../state/shell';
import { type DocumentRuntime } from '../state/runtime';
import { type FindResult } from '../lib/find';
import { chooseHistoryRoute, type HistoryAction } from '../lib/history-routing';
import { type ZoomCommand, zoomCommandIsValid } from '../lib/view-zoom';
import { clampPageNumber } from '../page/model';
import { commitPageEdit } from '../page/page-edit-state';
import { errorToast } from '../lib/toast-details';
import { extractBlockBodies } from '../state/editor-projection';
import { chapterIdOf, flattenBlocks } from '../lib/tree';
import { getRuntime } from '../state/registry';
import { isMarkdownPath } from '../../../shared/markdown';
import { markdownHistory } from '../markdown/markdown-editor-registry';
import { pageStatusFor, stepPageZoom } from '../page/page-status';
import { withBody, type PMNode } from '../lib/adapter';
import { blockContentFromEditorJson } from '../lib/page-edit';
import { notifyEditorCommitSync } from '../editor/bindings';
import { shell, activeRuntime, report, blockedByReadMode } from './shared.js';

export function toggleSidebar(): void {
  shell().setSidebarCollapsed(!shell().sidebarCollapsed);
}

/* ------------------------------------------------------------------- view */

export function setActiveZoom(zoom: number): void {
  const current = shell().activeTab;
  if (current === null) return;
  shell().setDocumentZoom(current, zoom);
}

export function adjustActiveZoom(delta: number): void {
  const current = shell().activeTab;
  if (current === null) return;
  const view = shell().viewByDoc[current];
  setActiveZoom((view?.zoom ?? 1) + delta);
}

export function resetActiveZoom(): void {
  setActiveZoom(1);
}

/** Ask the active editor to compute a Fit-width zoom from its visible cards. */
export function fitActiveWidth(): void {
  if (activeTabIsMarkdown()) return;
  if (shell().activeTab === null) return;
  window.dispatchEvent(new CustomEvent('nf:fit-width'));
}

/**
 * Adjust the zoom of the active layout: Continuous `zoom` or Page `pageZoom`.
 * Page never touches the hidden Continuous zoom and vice versa.
 */
export function adjustActiveLayoutZoom(delta: number): void {
  if (activeTabIsMarkdown()) return;
  if (activeDocumentLayout() === 'page') {
    adjustActivePageZoom(delta);
    return;
  }
  adjustActiveZoom(delta);
}

/** 100% for the active layout (Page: manual zoom, no fit). */
export function resetActiveLayoutZoom(): void {
  if (activeTabIsMarkdown()) return;
  if (activeDocumentLayout() === 'page') {
    resetActivePageZoom();
    return;
  }
  resetActiveZoom();
}

/**
 * Apply one zoom menu command to the active layout. `fit-page` only exists in
 * Page; calling it from Continuous is ignored instead of silently fitting a
 * page that is not on screen.
 */
export function fitActiveLayout(command: ZoomCommand): void {
  if (activeTabIsMarkdown()) return;
  const layout = activeDocumentLayout();
  if (!zoomCommandIsValid(layout, command)) return;
  if (layout === 'page') {
    if (command === 'actual') resetActivePageZoom();
    else setActivePageFit(command === 'fit-page' ? 'page' : 'width');
    return;
  }
  if (command === 'actual') resetActiveZoom();
  else fitActiveWidth();
}

/* ------------------------------------------------- editor layouts and modes */

export function activeDocumentLayout(): DocumentLayout {
  const state = shell();
  if (state.activeTab !== null && isMarkdownPath(state.activeTab)) return 'continuous';
  return state.activeTab === null
    ? 'continuous'
    : state.viewByDoc[state.activeTab]?.layout ?? 'continuous';
}

/**
 * Switch the active document between the continuous editor and the page
 * layout. An open Page Edit overlay commits first; a rejected commit keeps both
 * the overlay and the view unchanged, so typed text is never lost.
 */
export function setActiveDocumentLayout(layout: DocumentLayout): void {
  const path = shell().activeTab;
  if (path === null) return;
  // A Markdown guest file is Continuous only; there is no Page/PDF surface.
  if (isMarkdownPath(path)) return;
  if ((shell().viewByDoc[path]?.layout ?? 'continuous') === layout) return;
  void commitPageEdit(path).then((committed) => {
    if (committed) shell().setDocumentLayout(path, layout);
  });
}

/**
 * The one Continuous verb for `⌘2`, the Continuous segment, and the palette.
 *
 * A plain layout switch preserves the surface state, but leaving Page with a
 * block selected carries that block: select it, switch, reveal and scroll to
 * it (and, in Edit, put the caret in it). With no selection — or from
 * Continuous — this is exactly `setActiveDocumentLayout('continuous')`. The
 * Edit/Read mode is preserved, so a Read user stays in Read; a pending Page
 * Edit commit still wins, and a rejected commit keeps the overlay and the
 * layout (VF item 6).
 */
export function goToContinuous(): void {
  const path = shell().activeTab;
  if (path === null) return;
  if (isMarkdownPath(path)) return;
  const runtime = activeRuntime();
  const selected = runtime?.selectedBlockId ?? null;
  const layout = shell().viewByDoc[path]?.layout ?? 'continuous';
  if (layout !== 'page' || runtime === null || selected === null) {
    setActiveDocumentLayout('continuous');
    return;
  }
  void commitPageEdit(path).then((committed) => {
    if (!committed) return;
    // The document may have changed tabs while the commit awaited: never move
    // a block in a layout the user is no longer looking at.
    if (getRuntime(path) !== runtime) return;
    runtime.selectBlock(selected);
    shell().setDocumentLayout(path, 'continuous');
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        runtime.focusBlock(selected, { scroll: true });
      });
    });
  });
}

export function activeInteractionMode(): InteractionMode {
  const state = shell();
  return state.activeTab === null
    ? 'edit'
    : state.viewByDoc[state.activeTab]?.interactionMode ?? 'edit';
}

/**
 * Switch Edit/Read inside the active layout. A Page Edit overlay commits before
 * the mode changes; a rejected commit keeps the overlay open.
 */
export function setActiveInteractionMode(mode: InteractionMode): void {
  const path = shell().activeTab;
  if (path === null) return;
  const current = shell().viewByDoc[path];
  if ((current?.interactionMode ?? 'edit') === mode) return;
  void commitPageEdit(path).then((committed) => {
    if (committed) shell().setDocumentInteractionMode(path, mode);
  });
}

/** `⌘E`: Edit/Read inside Continuous or Page. */
export function toggleActiveInteractionMode(): void {
  const state = shell();
  const path = state.activeTab;
  if (path === null) return;
  const view = state.viewByDoc[path];
  const current = view?.interactionMode ?? (view?.layout === 'page' ? 'read' : 'edit');
  setActiveInteractionMode(current === 'edit' ? 'read' : 'edit');
}

export function setActivePageFit(fit: PageFit): void {
  const path = shell().activeTab;
  if (path === null) return;
  shell().setDocumentPageFit(path, fit);
}

/**
 * The page the toolbar currently names: the store's page, which the Page
 * surface keeps equal to the page under the centre of the viewport.
 */
function activePagePosition(path: string): { page: number; pageCount: number; percent: number } {
  const view = shell().viewByDoc[path];
  const status = pageStatusFor(path);
  const pageCount = status?.pageCount ?? 0;
  const page = clampPageNumber(view?.currentPage ?? 1, pageCount);
  const percent = status?.percent ?? Math.round((view?.pageZoom ?? 1) * 100);
  return { page, pageCount, percent };
}

/**
 * Move the surface to one page start. The indicator jump, `⌘↑`/`⌘↓`, the
 * `Breaks` list, find and Health all go through the same view-state write; the
 * Page surface scrolls to the page, it never re-paginates. An open Page Edit
 * overlay commits first, and a rejected commit keeps the overlay and the
 * scroll position instead of dropping the text.
 */
export function goToActivePage(pageNumber: number): Promise<boolean> {
  const runtime = activeRuntime();
  if (runtime === null) return Promise.resolve(false);
  const path = runtime.packagePath;
  const target = Math.max(1, Math.round(pageNumber));
  // Resolves false when the jump was refused (no runtime, a rejected Page Edit
  // commit, or the document closed meanwhile): the caller's pending request is
  // then stale and must be cleared, not retried against the next scroll.
  return commitPageEdit(path).then((committed) => {
    if (!committed || getRuntime(path) !== runtime) return false;
    shell().setDocumentPage(path, target);
    return true;
  });
}

/** `⌘↑` / `⌘↓`: the previous or next page start. */
export function stepActivePage(delta: number): void {
  const path = shell().activeTab;
  if (path === null) return;
  const { page, pageCount } = activePagePosition(path);
  if (pageCount <= 0) return;
  const target = page + (delta < 0 ? -1 : 1);
  if (target < 1 || target > pageCount) return;
  void goToActivePage(target);
}

/**
 * The zoom stepper in Page. 100 % is fit width; a step from a fit mode starts
 * from the percentage the user actually sees (the Page surface publishes it),
 * then owns the manual value.
 */
export function adjustActivePageZoom(delta: number): void {
  const state = shell();
  const path = state.activeTab;
  if (path === null) return;
  const { percent } = activePagePosition(path);
  state.setDocumentPageFit(path, 'none');
  state.setDocumentPageZoom(path, stepPageZoom(percent, delta * 100));
}

/** Reset Page to the rest state: fit width at 100 %. */
export function resetActivePageZoom(): void {
  const state = shell();
  const path = state.activeTab;
  if (path === null) return;
  state.setDocumentPageZoom(path, 1);
  state.setDocumentPageFit(path, 'width');
}

/**
 * Find bar (`⌘F`, docs/design/find-bar.md).
 *
 * `⌘F` opens the one bar over the current note; Escape closes it and puts the
 * block/anchor selection back where it was, with focus returned to the surface.
 * Navigation is view state only: no document command, no history entry.
 */
let findRestorePoint: {
  /** The note the bar was opened on: a tab switch never restores across notes. */
  packagePath: string;
  blockId: string | null;
  anchor: { blockId: string; anchorId: string; branchId: string } | null;
} | null = null;

/** Narrow the stored anchor selection to the fields restore needs. */
function findAnchorSnapshot(runtime: DocumentRuntime): {
  blockId: string;
  anchorId: string;
  branchId: string;
} | null {
  const anchor = runtime.selectedAnchor;
  if (anchor === null) return null;
  return { blockId: anchor.blockId, anchorId: anchor.anchorId, branchId: anchor.branchId };
}

/**
 * `⌘F`: open the bar and focus its query. With no note open (library, no tab)
 * or a Markdown guest file it does nothing at all.
 */
export function openFind(): void {
  if (activeTabIsMarkdown()) return;
  const runtime = activeRuntime();
  if (runtime === null) return;
  const state = shell();
  if (!state.findOpen) {
    findRestorePoint = {
      packagePath: runtime.packagePath,
      blockId: runtime.selectedBlockId,
      anchor: findAnchorSnapshot(runtime),
    };
  }
  state.openFind();
}

function focusFindSurface(runtime: DocumentRuntime, layout: DocumentLayout): void {
  if (layout === 'page') {
    document
      .querySelector<HTMLElement>('.nf-editor[data-active="true"] .nf-page-view')
      ?.focus({ preventScroll: true });
    return;
  }
  runtime.editor?.view.focus();
}

/**
 * Escape/close: clear the highlight, restore the selection saved when the bar
 * opened (not the last hit) and return focus to the editor or the page.
 */
export function closeFind(): void {
  const state = shell();
  if (!state.findOpen) return;
  const runtime = activeRuntime();
  const restore = findRestorePoint;
  findRestorePoint = null;
  state.closeFind();
  if (runtime === null) return;
  const restoreHere =
    restore !== null &&
    restore.packagePath === runtime.packagePath &&
    (restore.blockId === null || runtime.document.blocks[restore.blockId] !== undefined);
  if (restoreHere && restore !== null) {
    runtime.selectBlock(restore.blockId);
    if (restore.anchor !== null) {
      runtime.selectAnchor(restore.anchor.blockId, restore.anchor.anchorId, restore.anchor.branchId);
    }
  }
  const layout = shell().viewByDoc[runtime.packagePath]?.layout ?? 'continuous';
  focusFindSurface(runtime, layout);
}

export function findNext(): void {
  shell().nextFind();
}

export function findPrevious(): void {
  shell().previousFind();
}

/**
 * Move the view to one result. Page navigation and the block ring belong to
 * `PageView`, which owns the derived page model; Continuous reveals the block,
 * selects it and scrolls the card into view without stealing the bar's focus.
 */
export function navigateToFindResult(runtime: DocumentRuntime, result: FindResult): void {
  if (result.blockId !== null) runtime.selectBlock(result.blockId);
  const layout = shell().viewByDoc[runtime.packagePath]?.layout ?? 'continuous';
  if (layout === 'page') return;
  const target =
    result.blockId ??
    runtime.document.chapters
      .find((chapter) => chapter.id === result.chapterId)
      ?.topLevelBlockIds[0] ??
    null;
  if (target === null) return;
  if (runtime.document.blocks[target] === undefined) return;
  runtime.expandAncestors(target);
  const targetChapterId = result.chapterId ?? chapterIdOf(runtime.document, target);
  requestAnimationFrame(() => {
    const scope = document.querySelector('.nf-editor[data-active="true"]');
    if (scope === null) return;
    const card = scope.querySelector<HTMLElement>(
      `[data-block-card="${CSS.escape(target)}"]`,
    );
    if (card !== null) {
      card.scrollIntoView({ block: 'center', inline: 'nearest' });
      return;
    }
    // Virtualized offscreen chapter: scroll the chapter placeholder into view
    // first so `ChapterSection` mounts its cards, then center the target card.
    if (targetChapterId !== null) {
      const chapterEl = scope.querySelector<HTMLElement>(
        `[data-chapter-id="${CSS.escape(targetChapterId)}"]`,
      );
      chapterEl?.scrollIntoView({ block: 'start', inline: 'nearest' });
    }
    requestAnimationFrame(() => {
      const mounted = scope.querySelector<HTMLElement>(
        `[data-block-card="${CSS.escape(target)}"]`,
      );
      mounted?.scrollIntoView({ block: 'center', inline: 'nearest' });
    });
  });
}

/**
 * The document a find query runs over: the editor buffer's bodies merged into
 * the canonical blocks. Typed text reaches the search immediately instead of
 * waiting for the idle content commit; the search itself stays a pure function.
 */
export function findSearchDocument(runtime: DocumentRuntime): Document {
  const editor = runtime.editor;
  if (editor === null) return runtime.document;
  if (runtime.singleBlockMode) {
    const blockId = runtime.activeEditorBlockId;
    if (blockId === null) return runtime.document;
    const block = runtime.document.blocks[blockId];
    if (block === undefined) return runtime.document;
    const content = blockContentFromEditorJson(
      block.content,
      editor.getJSON() as PMNode,
    );
    return {
      ...runtime.document,
      blocks: {
        ...runtime.document.blocks,
        [blockId]: { ...block, content },
      },
    };
  }
  const bodies = extractBlockBodies(editor.state.doc);
  if (bodies.size === 0) return runtime.document;
  const blocks = { ...runtime.document.blocks };
  let changed = false;
  for (const [blockId, body] of bodies) {
    const block = blocks[blockId];
    if (block === undefined) continue;
    blocks[blockId] = { ...block, content: withBody(block.content, body.content) };
    changed = true;
  }
  return changed ? { ...runtime.document, blocks } : runtime.document;
}

/**
 * Switch to the continuous editor in Edit mode and reveal one block. The page
 * layout uses this for double-click/Return and for the explicit "Open in
 * continuous editor" action; the continuous scroll is preserved for a plain
 * layout toggle, but this path intentionally reveals the chosen block.
 */
export function openBlockInContinuous(blockId: string | null): void {
  const runtime = activeRuntime();
  if (runtime === null) return;
  const path = runtime.packagePath;
  void commitPageEdit(path).then((committed) => {
    if (!committed) return;
    if (blockId !== null) runtime.selectBlock(blockId);
    shell().setDocumentLayout(path, 'continuous');
    shell().setDocumentInteractionMode(path, 'edit');
    if (blockId !== null) {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          runtime.focusBlock(blockId, { scroll: true });
        });
      });
    }
  });
}

/**
 * Toggle Focus branch around the selected block. This is navigation state
 * only: the document, the editor buffer, and the saved file are untouched.
 */
export function toggleFocusBranch(): void {
  if (activeTabIsMarkdown()) return;
  const runtime = activeRuntime();
  if (runtime === null) return;
  const path = runtime.packagePath;
  const current = shell().viewByDoc[path]?.focusBlockId ?? null;
  if (current !== null) {
    shell().setDocumentFocus(path, null);
    return;
  }
  const target = runtime.selectedBlockId ?? flattenBlocks(runtime.document)[0] ?? null;
  if (target === null) return;
  shell().setDocumentFocus(path, target);
  runtime.focusBlock(target);
}

export function revealActive(): void {
  const path = shell().activeTab;
  if (path !== null && isMarkdownPath(path)) {
    void window.noteforest.revealMarkdownFile(path).then((result) => {
      if (!result.ok) errorToast(result.message ?? 'Couldn’t reveal the file.', result.details);
    });
    return;
  }
  const runtime = activeRuntime();
  if (runtime === null) return;
  void revealDocumentPath(runtime.packagePath);
}

export function focusBlock(packagePath: string, blockId: string): void {
  const runtime = getRuntime(packagePath);
  if (runtime === null) return;
  shell().setActiveTab(packagePath);
  runtime.focusBlock(blockId);
  runtime.selectBlock(blockId);
}

export function selectBlock(packagePath: string, blockId: string | null): void {
  const runtime = getRuntime(packagePath);
  if (runtime === null) return;
  runtime.selectBlock(blockId);
}

/** Apply one text-history step and record that the user operation was text. */
function applyTextHistory(
  runtime: DocumentRuntime,
  action: HistoryAction,
): boolean {
  const editor = runtime.editor;
  if (editor === null) return false;
  const applied = action === 'undo' ? editor.commands.undo() : editor.commands.redo();
  if (applied) {
    runtime.markTextHistory();
    if (runtime.singleBlockMode && runtime.activeEditorBlockId !== null) {
      const blockId = runtime.activeEditorBlockId;
      const block = runtime.document.blocks[blockId];
      if (block !== undefined) {
        const merged = blockContentFromEditorJson(block.content, editor.getJSON() as PMNode);
        notifyEditorCommitSync(editor, merged);
        runtime.commitActiveBlockContent(blockId, merged);
      }
    }
  }
  return applied;
}

/**
 * One user-visible undo/redo command. The preferred stack is chosen from the
 * last operation; an empty preferred stack falls back once to the other stack.
 * The command never retries after a stack was chosen, so a single keypress can
 * never perform two undos.
 */
function runHistory(runtime: DocumentRuntime, action: HistoryAction): void {
  const route = chooseHistoryRoute({
    action,
    lastOperation: runtime.lastHistoryOperation,
    textAvailable: action === 'undo' ? runtime.canUndoText : runtime.canRedoText,
    structuralAvailable:
      action === 'undo' ? runtime.canUndoStructural : runtime.canRedoStructural,
    editorFocused: runtime.editor?.isFocused === true,
  });
  if (route.kind === 'text') {
    applyTextHistory(runtime, action);
    return;
  }
  if (route.kind === 'structural') {
    const outcome =
      action === 'undo' ? runtime.undoStructural() : runtime.redoStructural();
    void outcome.then(report);
  }
}

function dispatchFormulaSourceHistory(action: 'undo' | 'redo'): boolean {
  const active = document.activeElement;
  if (!(active instanceof HTMLTextAreaElement) || active.dataset['formulaSource'] !== 'true') {
    return false;
  }
  active.dispatchEvent(new CustomEvent('nf-formula-history', { detail: { action } }));
  return true;
}

export function undoActive(): void {
  if (dispatchFormulaSourceHistory('undo')) return;
  const path = shell().activeTab;
  if (path !== null && isMarkdownPath(path)) {
    markdownHistory(path, 'undo');
    return;
  }
  const runtime = activeRuntime();
  if (runtime === null) return;
  if (blockedByReadMode(runtime)) return;
  runHistory(runtime, 'undo');
}

export function redoActive(): void {
  if (dispatchFormulaSourceHistory('redo')) return;
  const path = shell().activeTab;
  if (path !== null && isMarkdownPath(path)) {
    markdownHistory(path, 'redo');
    return;
  }
  const runtime = activeRuntime();
  if (runtime === null) return;
  if (blockedByReadMode(runtime)) return;
  runHistory(runtime, 'redo');
}

/* ------------------------------------------------------------------ menus */

/** Entries that only navigate, select, follow, or change view state. */
import { activeTabIsMarkdown } from './tabs.js';
import { revealDocumentPath } from './vault.js';
