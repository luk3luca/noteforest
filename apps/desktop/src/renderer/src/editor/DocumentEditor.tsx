import type { ContentNode } from '@noteforest/core';
import type { Editor } from '@tiptap/core';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
} from 'react';
import { toast } from 'sonner';
import {
  continuousCssVariables,
  continuousEdgeStyle,
} from '@noteforest/layout';
import { branchSelectionAnchor } from '../lib/anchor-selection';
import { indentTarget, outdentTarget } from '../lib/indent';
import {
  bulkMoveOrder,
  nextMultiSelection,
  prunedRootBlockIds,
} from '../lib/multi-select';
import {
  ancestorPath,
  edgePairs,
  linkedAnchorIds,
  referenceEdgePairs,
  subtreeIds,
  visibleBlockIds,
} from '../lib/tree';
import { contentBounds, fitZoom } from '../lib/placement';
import { canDropBesideBlock, canReparentBlock, canReorderSibling } from '../lib/reorder';
import { GEOMETRY } from '../lib/geometry';
import { EdgeLayer } from './edges/EdgeLayer';
import { useBlockRects } from './edges/useBlockRects';
import { useBelowStackPlacement } from './useBelowStackPlacement';
import { getDragBlockId, setDragBlockId, type EditorBindings } from './bindings';
import type { InitialCaretPlacement } from './ActiveBlockEditor';
import { ContinuousTreeView } from './ContinuousTreeView';
import { clearEditorChapterFocus, useEditorFocusChapterId } from './editor-ui';
import type { DocumentRuntime } from '../state/runtime';
import { useShell, currentFindResult, findSurfaceActive } from '../state/shell';
import { overlayOwnsCommands } from '../shell/overlay-owner';
import { useSettingsStore } from '../state/settings';
import type { InteractionMode } from '../../../shared/view-state';
import {
  createChapter,
  openBlockMenu,
  openChapterMenu,
  openReferenceMenu,
  redoActive,
  requestBlockDelete,
  undoActive,
} from '../actions';
import { currentShortcutPlatform, matches } from '../../../shared/shortcuts';
import { editingEnabledFor, readOnlyReasonTitle } from '../lib/editability';
import { showsChapterCanvas } from '../lib/chapters';
import { getScroll, recordScroll } from '../state/session';
import { useRuntime } from '../state/registry';
import { CanvasHeader } from '../shell/CanvasHeader';
import { recordPerf } from '../lib/perf';
import { tabElementId, tabPanelElementId } from '../lib/tab-ids';
import { PageView } from '../page/PageView';

interface DocumentEditorProps {
  runtime: DocumentRuntime;
  active: boolean;
}

/** Canvas content width in layout pixels, independent of CSS zoom. */
function useCanvasWidth(
  ref: RefObject<HTMLDivElement | null>,
  active: boolean,
  canvasMax: number,
): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    if (!active) return undefined;
    const element = ref.current;
    if (element === null) return undefined;
    // The editor has a wide finite logical canvas: placement uses its full
    // content width, not the current viewport. A deep tree therefore keeps
    // going right and the scroll container reveals it, instead of wrapping at
    // the window edge. The CSS canvas grows to max-content (bounded by the
    // same resolved cap), so a short document still fills the viewport without
    // a permanent horizontal scrollbar.
    const logicalWidth = Math.max(
      0,
      canvasMax - 2 * GEOMETRY.editorPaddingX,
    );
    const update = (): void => setWidth(Math.max(element.clientWidth, logicalWidth));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    window.addEventListener('resize', update);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [ref, active, canvasMax]);
  return width;
}

/**
 * Document-local notices only (R4). Read-only/stale-lock state is the shell
 * `DocumentStatusPanel`; save failure and the draft materialization failure are
 * shell chrome in `Workspace` so every document-level error shares placement
 * and shape. The repair notice stays here because it describes this editor's
 * content.
 */
function DocumentBanners({ runtime }: { runtime: DocumentRuntime }): JSX.Element {
  return (
    <>
      {runtime.repairNotice === null ? null : (
        <div className="nf-repair-banner" role="status">
          <span>{runtime.repairNotice}</span>
          <button type="button" className="nf-repair-dismiss" onClick={() => runtime.clearRepairNotice()}>
            Dismiss
          </button>
        </div>
      )}
    </>
  );
}

function ContinuousEmptyDocument({
  runtime,
  editingEnabled,
}: {
  runtime: DocumentRuntime;
  editingEnabled: boolean;
}): JSX.Element {
  return (
    <div className="nf-empty-state nf-editor-empty" data-continuous-empty="true">
      <div className="nf-empty-inner">
        <p className="nf-empty-copy">This document has no blocks yet.</p>
        <div className="nf-empty-actions">
          <button
            type="button"
            className="nf-button nf-button-primary"
            disabled={!runtime.editable || !editingEnabled}
            onClick={() => {
              const chapterId = runtime.document.chapters[0]?.id;
              if (chapterId !== undefined) void runtime.addTopLevel(chapterId);
            }}
          >
            Add first block
          </button>
        </div>
      </div>
    </div>
  );
}

export function DocumentEditor({ runtime, active }: DocumentEditorProps): JSX.Element {
  useRuntime(runtime.packagePath);
  useEffect(() => {
    runtime.setSingleBlockMode(true);
    return () => {
      runtime.attachBlockEditor(null, null);
      runtime.setSingleBlockMode(false);
    };
  }, [runtime]);
  // Continuous has no pages and owns no page model. PageView mounts its own
  // resolved settings/model only while the Page layout is active.
  const layout = useShell(
    (state) => state.viewByDoc[runtime.packagePath]?.layout ?? 'continuous',
  );
  const interactionMode = useShell(
    (state) => state.viewByDoc[runtime.packagePath]?.interactionMode ?? 'edit',
  );
  const focusActive = useShell(
    (state) => (state.viewByDoc[runtime.packagePath]?.focusBlockId ?? null) !== null,
  );
  const editingEnabled = useShell((state) =>
    editingEnabledFor(runtime, state.viewByDoc[runtime.packagePath]),
  );
  // The new-document call to action stays for a pristine, single untitled
  // chapter. A legacy document with named or multiple chapters must keep those
  // chapter cards visible even when every chapter is empty.
  const blockCount = Object.keys(runtime.document.blocks).length;
  const continuousVisible = layout === 'continuous';
  const continuousSettings = useSettingsStore((state) => state.app.continuous);
  const continuousSurfaceStyle = useMemo(
    () => continuousCssVariables(continuousSettings) as CSSProperties,
    [continuousSettings],
  );
  const continuous = showsChapterCanvas(runtime.document.chapters, blockCount) ? (
    <EditorSurface
      runtime={runtime}
      active={active}
      visible={continuousVisible}
      interactionMode={interactionMode}
    />
  ) : (
    <ContinuousEmptyDocument runtime={runtime} editingEnabled={editingEnabled} />
  );

  useEffect(() => {
    if (!active || !continuousVisible || !editingEnabled) return undefined;
    const onWindowKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.defaultPrevented || overlayOwnsCommands()) return;
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.key.toLowerCase() !== 'z') {
        return;
      }
      const target = event.target instanceof Element ? event.target : null;
      if (target !== null && target.closest('.nf-editor') !== null) return;
      if (
        target !== null &&
        target.closest('input, textarea, select, [contenteditable="true"]') !== null
      ) {
        return;
      }
      event.preventDefault();
      if (event.shiftKey) redoActive();
      else undoActive();
    };
    window.addEventListener('keydown', onWindowKeyDown);
    return () => window.removeEventListener('keydown', onWindowKeyDown);
  }, [active, continuousVisible, editingEnabled]);

  const handleSurfaceKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>): void => {
      if (!active || !continuousVisible) return;
      const target = event.target instanceof Element ? event.target : null;
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'z') {
        if (event.defaultPrevented) return;
        if (
          target !== null &&
          target.closest('input, textarea, select, [data-formula-source], [data-code-language-input]') !== null
        ) {
          return;
        }
        if (!editingEnabled) return;
        event.preventDefault();
        if (event.shiftKey) redoActive();
        else undoActive();
        return;
      }
      if (target !== null && target.closest('.nf-single-block-prosemirror') !== null) {
        return;
      }
      if (
        target !== null &&
        target.closest('input, textarea, select, [contenteditable="true"]') !== null
      ) {
        return;
      }
      const blockId = runtime.selectedBlockId;
      if (blockId === null || runtime.document.blocks[blockId] === undefined) return;

      if (event.key === 'Escape') {
        runtime.clearAnchorSelection();
        // Escape leaves block editing, except while a node-view source editor
        // owns the key (it has its own Esc rule).
        if (
          target === null ||
          target.closest('input, textarea, [data-formula-source], [data-code-language-input]') === null
        ) {
          runtime.focusBlock(blockId, { select: true, scroll: false });
        }
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key === '.') {
        event.preventDefault();
        void runtime.toggleCollapse(blockId);
        return;
      }
      if (!editingEnabled) return;

      if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
        if (target !== null && target.closest('button, a') !== null) return;
        event.preventDefault();
        runtime.focusBlock(blockId, { at: 'end' });
        return;
      }
      if (event.key === 'Enter' && event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        void runtime.addChild(blockId).then((outcome) => {
          if (!outcome.ok) toast.error(outcome.message ?? 'Could not add child block.');
        });
        return;
      }
      if (
        event.key === 'Enter' &&
        ((event.metaKey && !event.ctrlKey && !event.altKey) ||
          (event.altKey && !event.metaKey && !event.ctrlKey))
      ) {
        event.preventDefault();
        if (event.shiftKey && event.metaKey) {
          void runtime.addChild(blockId).then((outcome) => {
            if (!outcome.ok) toast.error(outcome.message ?? 'Could not add child block.');
          });
        } else {
          void runtime.addSibling(blockId).then((outcome) => {
            if (!outcome.ok) toast.error(outcome.message ?? 'Could not add sibling block.');
          });
        }
        return;
      }
      if (
        matches(event, 'block-previous') ||
        matches(event, 'block-next') ||
        ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') &&
          !event.shiftKey &&
          !event.ctrlKey &&
          (currentShortcutPlatform() === 'win'
            ? event.altKey && !event.metaKey
            : event.metaKey && !event.altKey))
      ) {
        if (target !== null && target.closest('input, textarea, select') !== null) return;
        event.preventDefault();
        if (matches(event, 'block-previous')) {
          const ids = visibleBlockIds(runtime.document, runtime.collapsed, runtime.collapsedChapters);
          const next = ids[ids.indexOf(blockId) - 1];
          if (next !== undefined) runtime.focusBlock(next);
        } else if (matches(event, 'block-next')) {
          const ids = visibleBlockIds(runtime.document, runtime.collapsed, runtime.collapsedChapters);
          const next = ids[ids.indexOf(blockId) + 1];
          if (next !== undefined) runtime.focusBlock(next);
        } else if (event.key === 'ArrowLeft') {
          const ancestors = ancestorPath(runtime.document, blockId);
          const parentId = ancestors.length >= 2 ? ancestors[ancestors.length - 2] : undefined;
          if (parentId !== undefined) {
            runtime.focusBlock(parentId);
          } else {
            const ids = visibleBlockIds(runtime.document, runtime.collapsed, runtime.collapsedChapters);
            const prev = ids[ids.indexOf(blockId) - 1];
            if (prev !== undefined) runtime.focusBlock(prev);
          }
        } else {
          const ids = visibleBlockIds(runtime.document, runtime.collapsed, runtime.collapsedChapters);
          const next = ids[ids.indexOf(blockId) + 1];
          if (next !== undefined) runtime.focusBlock(next);
        }
        return;
      }
      if (
        event.altKey &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.shiftKey &&
        (event.key === 'ArrowUp' || event.key === 'ArrowDown')
      ) {
        if (!runtime.editable || interactionMode !== 'edit') return;
        if (target !== null && target.closest('button, a, input, textarea, select') !== null) return;
        event.preventDefault();
        const direction = event.key === 'ArrowUp' ? -1 : 1;
        void runtime.reorderSibling(blockId, direction).then((outcome) => {
          if (!outcome.ok) toast.error(outcome.message ?? 'Could not reorder the block.');
        });
        return;
      }
      if (event.key === 'Tab') {
        if (target !== null && target.closest('button, a') !== null) return;
        event.preventDefault();
        if (event.shiftKey) {
          const check = outdentTarget(runtime.document, blockId);
          if (!check.ok) {
            toast.info(check.reason);
            return;
          }
          void runtime.outdent(blockId).then((outcome) => {
            if (!outcome.ok) toast.error(outcome.message ?? 'Could not outdent block.');
            else if (outcome.notice !== undefined) toast.info(outcome.notice);
          });
        } else {
          const check = indentTarget(runtime.document, blockId);
          if (!check.ok) {
            toast.info(check.reason);
            return;
          }
          void runtime.indent(blockId).then((outcome) => {
            if (!outcome.ok) toast.error(outcome.message ?? 'Could not indent block.');
            else if (outcome.notice !== undefined) toast.info(outcome.notice);
          });
        }
      }
    },
    [active, continuousVisible, runtime, editingEnabled],
  );

  return (
    <div
      className="nf-editor"
      id={tabPanelElementId(runtime.packagePath)}
      role="tabpanel"
      aria-labelledby={tabElementId(runtime.packagePath)}
      style={active ? undefined : { display: 'none' }}
      data-active={active}
      data-layout={layout}
      data-interaction-mode={interactionMode}
      data-focus-active={focusActive}
    >
      <DocumentBanners runtime={runtime} />
      <div
        className="nf-continuous-surface"
        data-continuous-surface="true"
        style={continuousVisible ? continuousSurfaceStyle : { display: 'none' }}
        onKeyDown={handleSurfaceKeyDown}
      >
        {continuous}
      </div>
      {layout === 'page' ? (
        <PageView
          runtime={runtime}
          active={active}
          interactionMode={interactionMode}
        />
      ) : null}
    </div>
  );
}

function EditorSurface({
  runtime,
  active,
  visible,
  interactionMode,
}: DocumentEditorProps & {
  visible: boolean;
  interactionMode: InteractionMode;
}): JSX.Element {
  useRuntime(runtime.packagePath);
  const editingEnabled = useShell((state) =>
    editingEnabledFor(runtime, state.viewByDoc[runtime.packagePath]),
  );
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const restoredRef = useRef(false);
  const activeEditorRef = useRef<Editor | null>(null);
  const [activeEditBlockId, setActiveEditBlockId] = useState<string | null>(() => {
    if (!visible || !editingEnabled) return null;
    const req = runtime.focusRequest;
    if (req !== null && !req.select && runtime.document.blocks[req.blockId] !== undefined) {
      return req.blockId;
    }
    if (active && !runtime.hasRestore) {
      const blockIds = Object.keys(runtime.document.blocks);
      if (blockIds.length === 1) {
        const only = runtime.document.blocks[blockIds[0] ?? ''];
        if (only !== undefined && !JSON.stringify(only.content).includes('"text"')) {
          return only.id;
        }
      }
    }
    return null;
  });
  const activeEditBlockIdRef = useRef<string | null>(null);
  activeEditBlockIdRef.current = activeEditBlockId;
  const [initialPlacement, setInitialPlacement] = useState<InitialCaretPlacement | null>(() => {
    const req = runtime.focusRequest;
    if (req !== null && !req.select && runtime.document.blocks[req.blockId] !== undefined) {
      return { kind: req.placement ?? 'end' };
    }
    return { kind: 'start' };
  });
  const [visibleRangeVersion, setVisibleRangeVersion] = useState(0);

  const continuousSettings = useSettingsStore((state) => state.app.continuous);
  const continuousEdge = useMemo(
    () => continuousEdgeStyle(continuousSettings),
    [continuousSettings],
  );
  const previousInteractionMode = useRef(interactionMode);
  const visibleBeforeInteraction = useRef(visible);

  useEffect(() => {
    const mountedAt = performance.now();
    recordPerf('mount', performance.now() - mountedAt);
  }, [runtime]);

  const bindings = useMemo<EditorBindings>(
    () => ({
      runtime,
      openBlockMenu,
      openReferenceMenu,
      openChapterMenu,
      openLinkDialog: () => {
        const href = String(activeEditorRef.current?.getAttributes('link')['href'] ?? '');
        useShell.getState().openDialog({ kind: 'link', href });
      },
      focusRelative: (blockId: string, direction: -1 | 1) => {
        const ids = visibleBlockIds(runtime.document, runtime.collapsed, runtime.collapsedChapters);
        const index = ids.indexOf(blockId);
        const target = ids[index + direction];
        if (target !== undefined) runtime.focusBlock(target);
      },
      focusHorizontal: (blockId: string, direction: -1 | 1) => {
        if (direction === -1) {
          const ancestors = ancestorPath(runtime.document, blockId);
          const parentId = ancestors.length >= 2 ? ancestors[ancestors.length - 2] : undefined;
          if (parentId !== undefined) {
            runtime.focusBlock(parentId);
            return;
          }
        }
        const ids = visibleBlockIds(runtime.document, runtime.collapsed, runtime.collapsedChapters);
        const index = ids.indexOf(blockId);
        const target = ids[index + direction];
        if (target !== undefined) runtime.focusBlock(target);
      },
      reorder: (blockId: string, direction: -1 | 1) => {
        void runtime.reorderSibling(blockId, direction).then((outcome) => {
          if (!outcome.ok) toast.error(outcome.message ?? 'Could not reorder the block.');
        });
      },
      canReorder: (sourceId: string, targetId: string) =>
        canDropBesideBlock(runtime.document, sourceId, targetId),
      canReparent: (sourceId: string, targetId: string) =>
        canReparentBlock(runtime.document, sourceId, targetId),
      dropOnBlock: (
        sourceId: string,
        targetId: string,
        mode: 'before' | 'after' | 'child',
      ) => {
        if (mode === 'child') {
          void runtime
            .moveBlock(sourceId, { kind: 'child', parentBlockId: targetId })
            .then((outcome) => {
              if (!outcome.ok) toast.error(outcome.message ?? 'Could not move the block.');
            });
          return;
        }
        if (canReorderSibling(runtime.document, sourceId, targetId)) {
          void runtime
            .moveBlockBeforeOrAfter(sourceId, targetId, mode === 'after')
            .then((outcome) => {
              if (!outcome.ok) toast.error(outcome.message ?? 'Could not move the block.');
            });
          return;
        }
        void runtime
          .moveBlock(sourceId, {
            kind: 'sibling',
            siblingBlockId: targetId,
            after: mode === 'after',
          })
          .then((outcome) => {
            if (!outcome.ok) toast.error(outcome.message ?? 'Could not move the block.');
          });
      },
      setDragSource: (blockId: string | null) => setDragBlockId(blockId),
      dragSource: () => getDragBlockId(),
      requestDelete: (blockId: string) => requestBlockDelete(runtime, blockId),
      branchFromSelection: () => {
        const currentEditor = activeEditorRef.current;
        if (currentEditor === null) return;
        const selection = branchSelectionAnchor(currentEditor);
        if (!selection.ok) {
          if (selection.reason !== 'empty') toast.error(selection.message);
          return;
        }
        void runtime.branchFromSelection(selection.selection).then((outcome) => {
          if (!outcome.ok) {
            toast.error(outcome.message ?? 'Could not branch from the selection.');
          }
        });
      },
      report: (outcome) => {
        void outcome.then((value) => {
          if (value === undefined || value === null) return;
          if (!value.ok) {
            toast.error(value.message ?? 'The command was rejected.');
            return;
          }
          if (value.notice !== undefined) toast.info(value.notice);
        });
      },
      notify: (message: string, kind?: 'error' | 'info') => {
        if (kind === 'error') toast.error(message);
        else toast.info(message);
      },
    }),
    [runtime],
  );

  const handleActivateBlock = useCallback(
    (blockId: string, placement: InitialCaretPlacement) => {
      if (!editingEnabled) return;
      editRestoreRef.current = null;
      runtime.markSelectionExplicit();
      runtime.selectBlock(blockId);
      setInitialPlacement(placement);
      setActiveEditBlockId(blockId);
      setMultiSelectedIds((prev) => (prev.size === 0 ? prev : new Set()));
      multiAnchorRef.current = blockId;
    },
    [editingEnabled, runtime],
  );

  const editRestoreRef = useRef<{ blockId: string; caretPos: number } | null>(null);
  const handleDeactivateBlock = useCallback((blockId: string, _caretPos?: number) => {
    editRestoreRef.current = null;
    setActiveEditBlockId((current) => (current === blockId ? null : current));
    // Return focus to the scroll surface so block-level shortcuts (Enter, Tab,
    // Alt+Up/Down, Cmd+Arrows) remain reachable immediately after Escape.
    const activeEl = document.activeElement;
    if (
      activeEl === null ||
      activeEl === document.body ||
      (scrollRef.current !== null && scrollRef.current.contains(activeEl))
    ) {
      scrollRef.current?.focus({ preventScroll: true });
    }
  }, []);

  const handleEditorReady = useCallback(
    (editor: Editor) => {
      activeEditorRef.current = editor;
      runtime.attachBlockEditor(activeEditBlockIdRef.current, editor);
    },
    [runtime],
  );

  const handleEditorDestroy = useCallback(
    (editor: Editor) => {
      if (activeEditorRef.current === editor) {
        activeEditorRef.current = null;
        runtime.attachBlockEditor(null, null);
      }
    },
    [runtime],
  );

  const handleContentChange = useCallback(
    (blockId: string, content: ContentNode) => {
      runtime.commitActiveBlockContent(blockId, content);
    },
    [runtime],
  );

  const handleVisibleRangeChange = useCallback(() => {
    setVisibleRangeVersion((version) => version + 1);
  }, []);

  // An anchor with no live outgoing branch keeps its binding for undo, but
  // loses every visual marker. Static and active block bodies share this root,
  // so one pass covers both after any document or virtual-range change.
  useLayoutEffect(() => {
    const root = contentRef.current;
    if (root === null) return;
    const linked = linkedAnchorIds(runtime.document);
    const markIdle = (element: Element, attribute: string): void => {
      const ids = (element.getAttribute(attribute) ?? '')
        .split(',')
        .map((value) => value.trim())
        .filter((value) => value.length > 0);
      if (ids.length > 0 && ids.every((id) => !linked.has(id))) {
        element.setAttribute('data-anchor-idle', 'true');
      } else {
        element.removeAttribute('data-anchor-idle');
      }
    };
    for (const selector of [
      '[data-anchor-ids]',
      '[data-anchor-term-ids]',
      '[data-code-anchor-range]',
      '[data-code-anchor-id]',
      '[data-anchor-marker-id]',
    ]) {
      for (const element of root.querySelectorAll(selector)) markIdle(element, selector.slice(1, -1));
    }
  }, [runtime, runtime.version, runtime.document, visibleRangeVersion, activeEditBlockId]);

  const handleActivateAnchor = useCallback(
    (blockId: string, anchorId: string) => {
      runtime.activateAnchor(blockId, anchorId);
    },
    [runtime],
  );

  const findActive = useShell(findSurfaceActive);
  const findQuery = useShell((state) => state.findQuery);
  const findWholeWord = useShell((state) => state.findWholeWord);
  const findCurrent = useShell((state) => currentFindResult(state));
  const findCurrentBlockId = findCurrent?.blockId ?? null;
  const findCurrentOccurrence =
    findCurrent !== null && (findCurrent.field === 'text' || findCurrent.field === 'code')
      ? findCurrent.occurrence
      : -1;

  const findHighlight = useMemo(
    () =>
      active && visible && findActive && findQuery.length > 0
        ? {
            query: findQuery,
            wholeWord: findWholeWord,
            currentBlockId: findCurrentBlockId,
            currentOccurrence: findCurrentOccurrence,
          }
        : null,
    [
      active,
      visible,
      findActive,
      findQuery,
      findWholeWord,
      findCurrentBlockId,
      findCurrentOccurrence,
    ],
  );

  useEffect(() => {
    if (!visible || !editingEnabled) {
      setActiveEditBlockId(null);
    }
  }, [visible, editingEnabled]);

  useEffect(() => {
    if (activeEditBlockId !== null && runtime.document.blocks[activeEditBlockId] === undefined) {
      setActiveEditBlockId(null);
    }
  }, [activeEditBlockId, runtime.document, runtime.version]);

  // Continuous Read/Edit keeps the same scroll position.
  useEffect(() => {
    const changed = previousInteractionMode.current !== interactionMode;
    previousInteractionMode.current = interactionMode;
    const wasVisible = visibleBeforeInteraction.current;
    visibleBeforeInteraction.current = visible;
    const restoreContinuousScroll =
      changed && visible && wasVisible ? scrollRef.current?.scrollTop ?? null : null;
    if (interactionMode === 'read') {
      if (
        activeEditBlockIdRef.current !== null &&
        activeEditorRef.current !== null &&
        !activeEditorRef.current.isDestroyed
      ) {
        editRestoreRef.current = {
          blockId: activeEditBlockIdRef.current,
          caretPos: activeEditorRef.current.state.selection.from,
        };
      }
      setActiveEditBlockId(null);
    } else if (changed && editingEnabled && visible && editRestoreRef.current !== null) {
      // Read mounts zero editors. Returning to Edit remounts the one that was
      // active and restores its ProseMirror caret position.
      const restore = editRestoreRef.current;
      editRestoreRef.current = null;
      if (runtime.document.blocks[restore.blockId] !== undefined) {
        setInitialPlacement({ kind: 'offset', pos: restore.caretPos });
        setActiveEditBlockId(restore.blockId);
      }
    }
    if (restoreContinuousScroll !== null) {
      const scrollTop = restoreContinuousScroll;
      const restore = (): void => {
        if (scrollRef.current !== null && scrollRef.current.scrollTop !== scrollTop) {
          scrollRef.current.scrollTop = scrollTop;
        }
      };
      restore();
      requestAnimationFrame(() => {
        restore();
        requestAnimationFrame(restore);
      });
    }
  }, [visible, interactionMode, editingEnabled, runtime]);

  const previousVisible = useRef(visible);
  useEffect(() => {
    if (previousVisible.current === visible) return;
    previousVisible.current = visible;
    if (!visible) {
      setActiveEditBlockId(null);
      return;
    }
    if (runtime.selectedBlockId === null) {
      // Entering a surface with no block selection must not leave a caret in
      // whatever static block happened to hold the DOM selection before.
      window.getSelection()?.removeAllRanges();
    }
    const selected = runtime.selectedBlockId;
    const scrollTop = getScroll(runtime.packagePath);
    requestAnimationFrame(() => {
      if (selected !== null && runtime.document.blocks[selected] !== undefined) {
        runtime.focusBlock(selected, { scroll: false });
      }
      if (scrollRef.current !== null) scrollRef.current.scrollTop = scrollTop;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, runtime.packagePath]);

  useEffect(() => {
    if (restoredRef.current || !visible) return;
    restoredRef.current = true;
    const point = runtime.restore;
    if (point !== null) {
      requestAnimationFrame(() => {
        if (scrollRef.current !== null) scrollRef.current.scrollTop = point.scrollTop;
        if (point.selectedBlockId !== null) runtime.focusBlock(point.selectedBlockId, { scroll: false });
      });
      return;
    }
    const savedScroll = getScroll(runtime.packagePath);
    if (savedScroll > 0) {
      requestAnimationFrame(() => {
        if (scrollRef.current !== null) scrollRef.current.scrollTop = savedScroll;
      });
    }
    if (!active) return;
    const blockIds = Object.keys(runtime.document.blocks);
    if (blockIds.length !== 1) return;
    const only = runtime.document.blocks[blockIds[0] ?? ''];
    if (only === undefined) return;
    const empty = !JSON.stringify(only.content).includes('"text"');
    if (!empty) return;
    runtime.focusBlock(only.id);
  }, [runtime, active, visible]);

  const focusRequest = runtime.focusRequest;
  useEffect(() => {
    if (focusRequest === null || !visible) return;
    const { blockId, placement, select, scroll, seq } = focusRequest;
    if (runtime.document.blocks[blockId] === undefined) {
      runtime.clearFocusRequest(seq);
      return;
    }
    if (editingEnabled && !select) {
      setInitialPlacement({ kind: placement ?? 'end' });
      setActiveEditBlockId(blockId);
    } else {
      // A deferred select must not undo an anchor selection the caller just
      // installed (e.g. "Show in note" from health). Restore it after the
      // explicit block selection.
      const pendingAnchor =
        runtime.selectedAnchor?.blockId === blockId ? runtime.selectedAnchor : null;
      runtime.selectBlock(blockId);
      if (pendingAnchor !== null) {
        runtime.selectAnchor(pendingAnchor.blockId, pendingAnchor.anchorId, pendingAnchor.branchId);
      }
      if (select) {
        setActiveEditBlockId(null);
        const activeEl = document.activeElement;
        if (
          activeEl === null ||
          activeEl === document.body ||
          (scrollRef.current !== null && scrollRef.current.contains(activeEl))
        ) {
          scrollRef.current?.focus({ preventScroll: true });
        }
      }
    }
    runtime.clearFocusRequest(seq);
    if (scroll !== false) {
      const topLevelId = ancestorPath(runtime.document, blockId)[0] ?? blockId;
      requestAnimationFrame(() => {
        const root = contentRef.current;
        if (root === null) return;
        const target =
          root.querySelector<HTMLElement>(`[data-block-card="${blockId}"]`) ??
          root.querySelector<HTMLElement>(`[data-virtual-block-id="${topLevelId}"]`);
        target?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      });
    }
  }, [focusRequest, visible, editingEnabled, runtime]);

  // The mount-time editor selection is not a user selection: it must not mute
  // the tree's resting accent edges. Only an explicit action owns the path.
  const selectedId = runtime.selectionExplicit ? runtime.selectedBlockId : null;
  const focusChapterId = useEditorFocusChapterId(runtime);
  const handleClearChapterFocus = useCallback(
    (chapterId: string) => {
      clearEditorChapterFocus(runtime, chapterId);
    },
    [runtime],
  );
  const view = useShell((state) => state.viewByDoc[runtime.packagePath]);
  const zoom = view?.zoom ?? 1;
  const focusBlockId = view?.focusBlockId ?? null;
  const activePath = useMemo(
    () =>
      new Set(selectedId === null ? [] : ancestorPath(runtime.document, selectedId)),
    [runtime.document, selectedId, runtime.version],
  );
  const rects = useBlockRects(
    contentRef,
    runtime.version + visibleRangeVersion * 0.0001,
    active && visible,
    zoom,
  );
  const canvasWidth = useCanvasWidth(
    contentRef,
    active && visible,
    continuousSettings.widths.canvasMax,
  );
  const belowChildIds = useBelowStackPlacement({
    runtime,
    rects,
    availableWidth: canvasWidth,
    siblingGap: continuousSettings.spacing.siblingGap,
    active: active && visible,
  });
  const edges = useMemo(
    () => edgePairs(runtime.document, runtime.collapsed, belowChildIds),
    [runtime.document, runtime.collapsed, runtime.version, belowChildIds],
  );
  const referenceEdges = useMemo(
    () => referenceEdgePairs(runtime.document),
    [runtime.document, runtime.version],
  );

  const handleEdgeClick = useCallback(
    (childId: string, anchor: { x: number; y: number }) => openBlockMenu(childId, anchor),
    [],
  );
  const handleTrunkClick = useCallback(
    (parentId: string) => {
      void runtime.toggleCollapse(parentId);
    },
    [runtime],
  );
  const handleReferenceEdgeClick = useCallback(
    (targetId: string) => {
      runtime.focusBlock(targetId, { select: true });
    },
    [runtime],
  );

  /**
   * Active-path styling is a class toggle over the already-rendered SVG.
   *
   * Re-rendering 1,100+ edges on every block click made selection latency
   * dominate at 1,000+ blocks. Cache the SVG path lookup maps whenever edge
   * geometry changes, then update only the changed active/muted keys on click.
   */
  const edgeDomIndexRef = useRef<{
    edgePathsByKey: Map<string, SVGPathElement[]>;
    trunkPathsByKey: Map<string, SVGPathElement[]>;
    allPrimaryPaths: SVGPathElement[];
    refGroups: Array<{
      group: SVGGElement;
      sourceId: string;
      targetId: string;
      paths: SVGPathElement[];
    }>;
  } | null>(null);
  const edgeHighlightPrevRef = useRef<{
    hasSelection: boolean;
    activeEdgeKeys: Set<string>;
    activeTrunkKeys: Set<string>;
  } | null>(null);

  useLayoutEffect(() => {
    const svg = contentRef.current?.querySelector<SVGSVGElement>('svg.nf-edge-layer');
    if (svg === null || svg === undefined) {
      edgeDomIndexRef.current = null;
      edgeHighlightPrevRef.current = null;
      return;
    }
    const edgePathsByKey = new Map<string, SVGPathElement[]>();
    const trunkPathsByKey = new Map<string, SVGPathElement[]>();
    const allPrimaryPaths: SVGPathElement[] = [];

    for (const group of svg.querySelectorAll<SVGGElement>('g[data-edge-id]')) {
      const parentId = group.getAttribute('data-parent-id') ?? '';
      const childId = group.getAttribute('data-child-id') ?? '';
      const key = `${parentId}\u0000${childId}`;
      const paths = [...group.querySelectorAll<SVGPathElement>('[data-edge-path], [data-edge-arrow]')];
      const existing = edgePathsByKey.get(key);
      if (existing === undefined) edgePathsByKey.set(key, paths);
      else existing.push(...paths);
      allPrimaryPaths.push(...paths);
    }

    for (const path of svg.querySelectorAll<SVGPathElement>('path[data-trunk-parent]')) {
      const parentId = path.getAttribute('data-trunk-parent') ?? '';
      const placement = path.getAttribute('data-trunk-placement');
      if (placement !== null) {
        const key = `${parentId}\u0000${placement}`;
        const existing = trunkPathsByKey.get(key);
        if (existing === undefined) trunkPathsByKey.set(key, [path]);
        else existing.push(path);
      }
      allPrimaryPaths.push(path);
    }

    const refGroups: Array<{
      group: SVGGElement;
      sourceId: string;
      targetId: string;
      paths: SVGPathElement[];
    }> = [];
    for (const group of svg.querySelectorAll<SVGGElement>('g[data-reference-edge-id]')) {
      refGroups.push({
        group,
        sourceId: group.getAttribute('data-reference-source') ?? '',
        targetId: group.getAttribute('data-reference-target') ?? '',
        paths: [...group.querySelectorAll<SVGPathElement>('[data-reference-path]')],
      });
    }

    edgeDomIndexRef.current = {
      edgePathsByKey,
      trunkPathsByKey,
      allPrimaryPaths,
      refGroups,
    };
    edgeHighlightPrevRef.current = null;
  }, [edges, referenceEdges, rects, runtime.version]);

  useLayoutEffect(() => {
    const index = edgeDomIndexRef.current;
    if (index === null) return;
    const hasSelection = activePath.size > 0;
    const nextActiveEdgeKeys = new Set<string>();
    const nextActiveTrunkKeys = new Set<string>();
    for (const edge of edges) {
      if (activePath.has(edge.parentId) && activePath.has(edge.childId)) {
        nextActiveEdgeKeys.add(`${edge.parentId}\u0000${edge.childId}`);
        nextActiveTrunkKeys.add(`${edge.parentId}\u0000${edge.placement}`);
      }
    }

    const prev = edgeHighlightPrevRef.current;
    if (prev !== null && prev.hasSelection === hasSelection) {
      // Incremental diff: only touch paths whose active state changed (O(depth)).
      for (const key of prev.activeEdgeKeys) {
        if (nextActiveEdgeKeys.has(key)) continue;
        const paths = index.edgePathsByKey.get(key);
        if (paths === undefined) continue;
        for (const path of paths) {
          path.classList.remove('nf-edge-active');
          if (hasSelection) path.classList.add('nf-edge-muted');
        }
      }
      for (const key of nextActiveEdgeKeys) {
        if (prev.activeEdgeKeys.has(key)) continue;
        const paths = index.edgePathsByKey.get(key);
        if (paths === undefined) continue;
        for (const path of paths) {
          path.classList.add('nf-edge-active');
          path.classList.remove('nf-edge-muted');
        }
      }
      for (const key of prev.activeTrunkKeys) {
        if (nextActiveTrunkKeys.has(key)) continue;
        const paths = index.trunkPathsByKey.get(key);
        if (paths === undefined) continue;
        for (const path of paths) {
          path.classList.remove('nf-edge-active');
          if (hasSelection) path.classList.add('nf-edge-muted');
        }
      }
      for (const key of nextActiveTrunkKeys) {
        if (prev.activeTrunkKeys.has(key)) continue;
        const paths = index.trunkPathsByKey.get(key);
        if (paths === undefined) continue;
        for (const path of paths) {
          path.classList.add('nf-edge-active');
          path.classList.remove('nf-edge-muted');
        }
      }
    } else {
      // Full resting <-> selected transition (no querySelectorAll).
      for (const path of index.allPrimaryPaths) {
        path.classList.remove('nf-edge-active');
        path.classList.toggle('nf-edge-muted', hasSelection);
      }
      for (const key of nextActiveEdgeKeys) {
        const paths = index.edgePathsByKey.get(key);
        if (paths === undefined) continue;
        for (const path of paths) {
          path.classList.add('nf-edge-active');
          path.classList.remove('nf-edge-muted');
        }
      }
      for (const key of nextActiveTrunkKeys) {
        const paths = index.trunkPathsByKey.get(key);
        if (paths === undefined) continue;
        for (const path of paths) {
          path.classList.add('nf-edge-active');
          path.classList.remove('nf-edge-muted');
        }
      }
    }

    edgeHighlightPrevRef.current = {
      hasSelection,
      activeEdgeKeys: nextActiveEdgeKeys,
      activeTrunkKeys: nextActiveTrunkKeys,
    };

    for (const refGroup of index.refGroups) {
      const active =
        selectedId !== null && (selectedId === refGroup.sourceId || selectedId === refGroup.targetId);
      if (active) refGroup.group.setAttribute('data-reference-active', 'true');
      else refGroup.group.removeAttribute('data-reference-active');
      for (const path of refGroup.paths) {
        path.classList.toggle('nf-edge-reference-active', active);
      }
    }
  }, [activePath, selectedId, edges, referenceEdges, rects, runtime.version]);

  /** Ancestor chain + descendants of the focus anchor; null = whole document. */
  const focusSet = useMemo(() => {
    if (focusBlockId === null || runtime.document.blocks[focusBlockId] === undefined) return null;
    const ids = new Set<string>();
    for (const id of ancestorPath(runtime.document, focusBlockId)) ids.add(id);
    for (const id of subtreeIds(runtime.document, focusBlockId)) ids.add(id);
    return ids;
  }, [focusBlockId, runtime.document, runtime.version]);

  // Focus branch is a DOM view filter, never a document edit. A hidden block
  // cannot have a visible descendant in the focus set (the set is the ancestor
  // chain plus an entire subtree), so hiding its row is safe.
  useEffect(() => {
    const root = contentRef.current;
    if (root === null) return;
    for (const card of root.querySelectorAll<HTMLElement>('[data-block-card]')) {
      const id = card.dataset['blockCard'];
      const node = card.closest<HTMLElement>('.nf-block-node');
      if (node === null) continue;
      node.style.display = focusSet === null || (id !== undefined && focusSet.has(id)) ? '' : 'none';
    }
    for (const chapter of root.querySelectorAll<HTMLElement>('.nf-chapter')) {
      const cards = chapter.querySelectorAll<HTMLElement>('[data-block-card]');
      const visible =
        focusSet === null ||
        [...cards].some((card) => {
          const id = card.dataset['blockCard'];
          return id !== undefined && focusSet.has(id);
        });
      chapter.style.display = visible ? '' : 'none';
    }
  }, [focusSet, runtime.version, visibleRangeVersion]);

  useEffect(() => {
    if (focusBlockId !== null && runtime.document.blocks[focusBlockId] === undefined) {
      useShell.getState().setDocumentFocus(runtime.packagePath, null);
    }
  }, [focusBlockId, runtime.document, runtime.packagePath]);

  const fitWidth = useCallback(() => {
    const root = contentRef.current;
    const scroller = scrollRef.current;
    if (root === null || scroller === null) return;
    const rootRect = root.getBoundingClientRect();
    const factor = zoom > 0 ? zoom : 1;
    const cards = [...root.querySelectorAll<HTMLElement>('[data-block-card]')].map((card) => {
      const rect = card.getBoundingClientRect();
      return {
        x: (rect.left - rootRect.left) / factor,
        y: (rect.top - rootRect.top) / factor,
        width: rect.width / factor,
        height: rect.height / factor,
      };
    });
    const bounds = contentBounds(cards);
    if (bounds === null) return;
    // Keep the branch port and the collapse control inside the fitted width.
    const next = fitZoom(scroller.clientWidth, bounds.width + 24, {
      paddingX: GEOMETRY.editorPaddingX,
    });
    useShell.getState().setDocumentZoom(runtime.packagePath, next);
    requestAnimationFrame(() => {
      if (scrollRef.current !== null) scrollRef.current.scrollLeft = 0;
    });
  }, [runtime.packagePath, zoom]);

  useEffect(() => {
    if (!active || !visible) return undefined;
    const handler = (): void => fitWidth();
    window.addEventListener('nf:fit-width', handler);
    return () => window.removeEventListener('nf:fit-width', handler);
  }, [active, visible, fitWidth]);

  const [multiSelectedIds, setMultiSelectedIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const multiAnchorRef = useRef<string | null>(null);

  const clearMultiSelect = useCallback(() => {
    setMultiSelectedIds((prev) => (prev.size === 0 ? prev : new Set()));
    multiAnchorRef.current = null;
  }, []);

  const handleToggleMultiSelect = useCallback(
    (blockId: string, modifiers: { meta: boolean; shift: boolean }) => {
      setActiveEditBlockId(null);
      const visibleOrder = visibleBlockIds(
        runtime.document,
        runtime.collapsed,
        runtime.collapsedChapters,
      );
      const anchor = multiAnchorRef.current ?? runtime.selectedBlockId;
      setMultiSelectedIds((prev) => {
        const next = nextMultiSelection(prev, anchor, blockId, {
          meta: modifiers.meta,
          shift: modifiers.shift,
          visibleOrder,
        });
        if (!modifiers.shift) multiAnchorRef.current = blockId;
        return next;
      });
      runtime.focusBlock(blockId, { select: true, scroll: false });
    },
    [runtime],
  );

  // Drop deleted block IDs from multi-selection automatically.
  useEffect(() => {
    setMultiSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (runtime.document.blocks[id] !== undefined) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [runtime.document.blocks]);

  // Escape clears multi-selection when no text editor is active.
  useEffect(() => {
    if (!active || !visible || multiSelectedIds.size === 0) return undefined;
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      if (overlayOwnsCommands()) return;
      clearMultiSelect();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, visible, multiSelectedIds.size, clearMultiSelect]);

  const runBulkIndent = useCallback(async () => {
    const roots = prunedRootBlockIds(runtime.document, multiSelectedIds);
    let moved = 0;
    await runtime.runUndoBatch(async () => {
      for (const id of roots) {
        const outcome = await runtime.indent(id);
        if (outcome.ok) moved += 1;
      }
    });
    if (moved === 0) toast.info('Selected blocks cannot be indented further.');
  }, [runtime, multiSelectedIds]);

  const runBulkOutdent = useCallback(async () => {
    const roots = prunedRootBlockIds(runtime.document, multiSelectedIds).reverse();
    let moved = 0;
    await runtime.runUndoBatch(async () => {
      for (const id of roots) {
        const outcome = await runtime.outdent(id);
        if (outcome.ok) moved += 1;
      }
    });
    if (moved === 0) toast.info('Selected blocks are already top-level.');
  }, [runtime, multiSelectedIds]);

  const runBulkMove = useCallback(
    async (direction: -1 | 1) => {
      const order = bulkMoveOrder(runtime.document, multiSelectedIds, direction);
      let moved = 0;
      await runtime.runUndoBatch(async () => {
        for (const id of order) {
          const outcome = await runtime.reorderSibling(id, direction);
          if (outcome.ok) moved += 1;
        }
      });
      if (moved === 0) {
        toast.info(direction < 0 ? 'Selected blocks are already at the top.' : 'Selected blocks are already at the bottom.');
      }
    },
    [runtime, multiSelectedIds],
  );

  const runBulkDelete = useCallback(async () => {
    const roots = prunedRootBlockIds(runtime.document, multiSelectedIds);
    if (roots.length === 0) return;
    clearMultiSelect();
    await runtime.runUndoBatch(async () => {
      for (const id of roots) {
        await runtime.deleteBlock(id, 'delete-subtree');
      }
    });
    toast.success(`Deleted ${roots.length} ${roots.length === 1 ? 'block' : 'blocks'}.`);
  }, [runtime, multiSelectedIds, clearMultiSelect]);

  const handleCanvasMouseDown = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target === null) return;
      if (
        target.closest('[data-block-card]') === null &&
        target.closest('.nf-chapter-head') === null &&
        target.closest('.nf-chapter-footer') === null &&
        target.closest('.nf-canvas-footer') === null &&
        target.closest('.nf-bulk-bar') === null
      ) {
        setActiveEditBlockId(null);
        clearMultiSelect();
      }
    },
    [clearMultiSelect],
  );

  return (
    <>
      {active && visible ? <CanvasHeader /> : null}
      <div
        className="nf-editor-scroll"
        ref={scrollRef}
        tabIndex={-1}
        onScroll={(event) => {
          if (!active || !visible) return;
          recordScroll(runtime.packagePath, event.currentTarget.scrollTop);
        }}
      >
        <div className="nf-canvas" style={{ zoom }} data-zoom={Math.round(zoom * 100)}>
          <div
            className="nf-canvas-content"
            ref={contentRef}
            onMouseDown={handleCanvasMouseDown}
          >
            <ContinuousTreeView
              runtime={runtime}
              bindings={bindings}
              readOnly={!editingEnabled}
              activeEditBlockId={activeEditBlockId}
              initialPlacement={initialPlacement}
              belowChildIds={belowChildIds}
              selectedBlockId={selectedId}
              selectedAnchor={runtime.selectedAnchor}
              multiSelectedIds={multiSelectedIds}
              onToggleMultiSelect={editingEnabled ? handleToggleMultiSelect : undefined}
              focusChapterId={focusChapterId}
              scrollContainerRef={scrollRef}
              onVisibleRangeChange={handleVisibleRangeChange}
              findHighlight={findHighlight}
              onActivateAnchor={handleActivateAnchor}
              onActivateBlock={handleActivateBlock}
              onDeactivateBlock={handleDeactivateBlock}
              onEditorReady={handleEditorReady}
              onEditorDestroy={handleEditorDestroy}
              onContentChange={handleContentChange}
              onClearChapterFocus={handleClearChapterFocus}
            />
            <EdgeLayer
              edges={edges}
              referenceEdges={referenceEdges}
              rects={rects}
              edgeStyle={continuousEdge}
              onEdgeClick={handleEdgeClick}
              onTrunkClick={handleTrunkClick}
              onReferenceEdgeClick={handleReferenceEdgeClick}
            />
          </div>
          <div className="nf-canvas-footer" contentEditable={false}>
            <button
              type="button"
              className="nf-canvas-action"
              data-canvas-action="add-chapter"
              disabled={!editingEnabled}
              title={editingEnabled ? 'Add chapter' : readOnlyReasonTitle(runtime)}
              onClick={() => {
                void createChapter();
              }}
            >
              + Add chapter
            </button>
          </div>
        </div>
      </div>
      {active && visible && editingEnabled && multiSelectedIds.size >= 2 ? (
        <div className="nf-bulk-bar" role="toolbar" aria-label="Bulk block actions" data-bulk-bar="true">
          <span className="nf-bulk-bar-count">
            {multiSelectedIds.size} blocks selected
          </span>
          <button
            type="button"
            className="nf-button"
            data-bulk-action="outdent"
            onClick={() => void runBulkOutdent()}
          >
            Outdent
          </button>
          <button
            type="button"
            className="nf-button"
            data-bulk-action="indent"
            onClick={() => void runBulkIndent()}
          >
            Indent
          </button>
          <button
            type="button"
            className="nf-button"
            data-bulk-action="move-up"
            onClick={() => void runBulkMove(-1)}
          >
            Move up
          </button>
          <button
            type="button"
            className="nf-button"
            data-bulk-action="move-down"
            onClick={() => void runBulkMove(1)}
          >
            Move down
          </button>
          <button
            type="button"
            className="nf-button nf-button-danger"
            data-bulk-action="delete"
            onClick={() => void runBulkDelete()}
          >
            Delete
          </button>
          <button
            type="button"
            className="nf-button"
            data-bulk-action="clear"
            onClick={clearMultiSelect}
          >
            Clear
          </button>
        </div>
      ) : null}
    </>
  );
}
