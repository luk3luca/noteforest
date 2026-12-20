import type { Anchor, Chapter, ContentBlock, ContentNode } from '@noteforest/core';
import { codePointSlice, formulaLatex, getNodeAtPath } from '@noteforest/core';
import type { Editor } from '@tiptap/core';
import {
  ChevronRight,
  GripVertical,
  Maximize2,
  Minimize2,
  Plus,
  TriangleAlert,
} from 'lucide-react';
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { openDocumentHealth } from '../actions';
import { projectPrimaryChildren, type CalloutDescriptor } from '../lib/adapter';
import { wholeAnchorHighlighted } from '../lib/anchor-highlight';
import { codeLineMarkerRect, codeRangeRects } from '../lib/code-anchor-geometry';
import { chapterAuthoringEnabled } from '../lib/editability';
import { openTextOnlyContextMenu, rememberTextControlSelection } from '../lib/editor-context-menu';
import {
  anchorVisualTargets,
  elementScale,
  formulaTermRect,
  relativeRect,
} from '../lib/formula-term-geometry';
import { calloutLaneWidth, GEOMETRY, placeCallout } from '../lib/geometry';
import { structureIndexFor } from '../lib/structure-cache';
import { blockAccentFromContent } from '../lib/block-accent';
import {
  computeDragScrollVelocity,
  dragGhostLabel,
  resolveBlockDropMode,
} from '../lib/drag-scroll';
import {
  ancestorPath,
  anchoredChildBranches,
  anchorQuote,
  anchorState,
  blockTitle,
  chapterIdOf,
  chapterStats,
  incomingReferenceBranches,
  outgoingReferenceBranches,
} from '../lib/tree';
import type { DocumentRuntime } from '../state/runtime';
import { useSettingsStore } from '../state/settings';
import { useShell } from '../state/shell';
import { ActiveBlockEditor, type InitialCaretPlacement } from './ActiveBlockEditor';
import { anchorFormulaRender } from './anchor-formula';
import { setDragBlockId, type EditorBindings } from './bindings';
import type { EditorAnchorSelection } from './editor-ui';
import { StaticBlockContent, type StaticFindHighlight } from './StaticBlockContent';
import { useRuntimeBlockCollapsed, useRuntimeBlockSnapshot } from './useRuntimeVersion';

const CODE_QUOTE_CHIP_LIMIT = 48;
const VIRTUALIZE_BLOCK_THRESHOLD = 80;
const VIRTUAL_OVERSCAN_PX = 1200;
const DEFAULT_VIRTUAL_ROW_HEIGHT_PX = 160;

export interface VirtualViewport {
  scrollTop: number;
  viewportHeight: number;
  chapterTop: number;
  /** Effective CSS zoom scale of `.nf-canvas` (1 = 100%, 0.9 = 90%). */
  scale: number;
  /** Unscaled CSS `row-gap` of `.nf-chapter-blocks` in layout pixels. */
  rowGap: number;
}

/**
 * Compute which top-level block rows should be mounted for a virtualized
 * chapter. `heights` and `viewport.rowGap` are in unscaled (inner) layout
 * pixels, whereas `viewport.scrollTop`, `viewport.viewportHeight`, and
 * `viewport.chapterTop` are in outer viewport pixels; multiplying by
 * `viewport.scale` keeps both coordinate spaces aligned at any zoom level.
 */
export function computeMountedTopLevelIds(input: {
  topLevelIds: readonly string[];
  heights: ReadonlyMap<string, number>;
  viewport: VirtualViewport;
  forcedIds?: ReadonlySet<string>;
  overscanPx?: number;
  defaultRowHeightPx?: number;
}): Set<string> {
  const {
    topLevelIds,
    heights,
    viewport,
    forcedIds,
    overscanPx = VIRTUAL_OVERSCAN_PX,
    defaultRowHeightPx = DEFAULT_VIRTUAL_ROW_HEIGHT_PX,
  } = input;
  const scale = Number.isFinite(viewport.scale) && viewport.scale > 0 ? viewport.scale : 1;
  const scaledGap = (Number.isFinite(viewport.rowGap) && viewport.rowGap > 0 ? viewport.rowGap : 0) * scale;
  const windowTop = viewport.scrollTop - overscanPx;
  const windowBottom = viewport.scrollTop + viewport.viewportHeight + overscanPx;
  const mounted = new Set<string>();
  let offset = 0;
  for (let i = 0; i < topLevelIds.length; i += 1) {
    const blockId = topLevelIds[i]!;
    const unscaledHeight = heights.get(blockId) ?? defaultRowHeightPx;
    const height = unscaledHeight * scale;
    const rowTop = viewport.chapterTop + offset;
    const rowBottom = rowTop + height;
    offset += height + (i < topLevelIds.length - 1 ? scaledGap : 0);
    if (forcedIds?.has(blockId) === true || (rowBottom >= windowTop && rowTop <= windowBottom)) {
      mounted.add(blockId);
    }
  }
  return mounted;
}

function quoteChipText(kind: string, quote: string): string {
  if (kind !== 'code') return quote;
  const points = Array.from(quote);
  if (points.length <= CODE_QUOTE_CHIP_LIMIT) return quote;
  return `${points.slice(0, CODE_QUOTE_CHIP_LIMIT - 1).join('')}…`;
}

interface AnchorMarkerInfo {
  anchorId: string;
  quote: string;
  state: ReturnType<typeof anchorState>;
  count: number;
}

interface ReferenceChipInfo {
  branchId: string;
  blockId: string;
  title: string;
  chapter: string;
  quote: string;
}

interface ReferenceChipGroups {
  seeAlso: ReferenceChipInfo[];
  referencedBy: ReferenceChipInfo[];
}

interface FormulaTermTarget {
  anchorId: string;
  term: string;
}

interface CodeAnchorTarget {
  anchorId: string;
  startOffset: number;
  endOffset: number;
  lineStart: number;
  lineEnd: number;
}

export interface ContinuousFindHighlight {
  query: string;
  wholeWord?: boolean;
  currentBlockId: string | null;
  currentOccurrence: number;
}

interface MultiSelectContextValue {
  ids: ReadonlySet<string>;
  onToggle?: (blockId: string, modifiers: { meta: boolean; shift: boolean }) => void;
}

const EMPTY_MULTI_SELECT: ReadonlySet<string> = new Set();
const MultiSelectContext = createContext<MultiSelectContextValue>({ ids: EMPTY_MULTI_SELECT });

export interface ContinuousTreeViewProps {
  runtime: DocumentRuntime;
  bindings: EditorBindings;
  readOnly: boolean;
  activeEditBlockId: string | null;
  initialPlacement?: InitialCaretPlacement | null;
  belowChildIds: ReadonlySet<string>;
  selectedBlockId: string | null;
  selectedAnchor: EditorAnchorSelection | null;
  multiSelectedIds?: ReadonlySet<string>;
  onToggleMultiSelect?: (blockId: string, modifiers: { meta: boolean; shift: boolean }) => void;
  focusChapterId?: string | null;
  scrollContainerRef?: RefObject<HTMLDivElement | null>;
  onVisibleRangeChange?: () => void;
  onMeasureBlockWidths?: (updates: ReadonlyArray<readonly [string, number]>) => void;
  findHighlight?: ContinuousFindHighlight | null;
  onActivateAnchor?: (blockId: string, anchorId: string) => void;
  onActivateBlock: (blockId: string, placement: InitialCaretPlacement) => void;
  onDeactivateBlock?: (blockId: string, caretPos?: number) => void;
  onEditorReady: (editor: Editor) => void;
  onEditorDestroy: (editor: Editor) => void;
  onContentChange: (blockId: string, content: ContentNode) => void;
  onClearChapterFocus?: (chapterId: string) => void;
}

interface ChapterSectionProps {
  chapter: Chapter;
  runtime: DocumentRuntime;
  bindings: EditorBindings;
  readOnly: boolean;
  canAuthor: boolean;
  focusRequested: boolean;
  collapsed: boolean;
  virtualize: boolean;
  estimatedChapterTop: number;
  scrollContainerRef?: RefObject<HTMLDivElement | null>;
  onVisibleRangeChange?: () => void;
  onMeasureBlockWidths?: (updates: ReadonlyArray<readonly [string, number]>) => void;
  activeEditBlockId: string | null;
  activeEditPath: ReadonlySet<string>;
  initialPlacement: InitialCaretPlacement | null;
  belowChildIds: ReadonlySet<string>;
  selectedBlockId: string | null;
  selectedPath: ReadonlySet<string>;
  selectedAnchor: EditorAnchorSelection | null;
  selectedAnchorPath: ReadonlySet<string>;
  findHighlight?: ContinuousFindHighlight | null;
  findCurrentPath: ReadonlySet<string>;
  onActivateAnchor?: (blockId: string, anchorId: string) => void;
  onActivateBlock: (blockId: string, placement: InitialCaretPlacement) => void;
  onDeactivateBlock?: (blockId: string, caretPos?: number) => void;
  onEditorReady: (editor: Editor) => void;
  onEditorDestroy: (editor: Editor) => void;
  onContentChange: (blockId: string, content: ContentNode) => void;
  onClearChapterFocus?: (chapterId: string) => void;
}

const ChapterSection = memo(function ChapterSection({
  chapter,
  runtime,
  bindings,
  readOnly,
  canAuthor,
  focusRequested,
  collapsed: chapterCollapsed,
  virtualize,
  estimatedChapterTop,
  scrollContainerRef,
  onVisibleRangeChange,
  onMeasureBlockWidths,
  activeEditBlockId,
  activeEditPath,
  initialPlacement,
  belowChildIds,
  selectedBlockId,
  selectedPath,
  selectedAnchor,
  selectedAnchorPath,
  findHighlight = null,
  findCurrentPath,
  onActivateAnchor,
  onActivateBlock,
  onDeactivateBlock,
  onEditorReady,
  onEditorDestroy,
  onContentChange,
  onClearChapterFocus,
}: ChapterSectionProps): JSX.Element {
  const title = chapter.title ?? 'Untitled chapter';
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(title);
  const committing = useRef(false);
  const suppressBlur = useRef(false);
  const headRef = useRef<HTMLDivElement | null>(null);
  const blocksRef = useRef<HTMLDivElement | null>(null);
  const heightsRef = useRef<Map<string, number>>(new Map());
  const [heightVersion, setHeightVersion] = useState(0);
  const [viewport, setViewport] = useState<VirtualViewport>(() => ({
    scrollTop: 0,
    viewportHeight: 800,
    chapterTop: estimatedChapterTop,
    scale: 1,
    rowGap: 0,
  }));
  const prevMountedSignatureRef = useRef<string | null>(null);

  useEffect(() => {
    if (!editing) setValue(title);
  }, [title, editing]);

  useEffect(() => {
    if (!readOnly || !editing) return;
    setEditing(false);
    setValue(title);
  }, [readOnly, editing, title]);

  useEffect(() => {
    if (!focusRequested || readOnly) return;
    onClearChapterFocus?.(chapter.id);
    setValue(title);
    setEditing(true);
    requestAnimationFrame(() => {
      headRef.current?.scrollIntoView({ block: 'nearest' });
    });
  }, [focusRequested, readOnly, chapter.id, title, onClearChapterFocus]);

  const commit = useCallback(() => {
    if (committing.current) return;
    committing.current = true;
    const clean = value.trim();
    setEditing(false);
    if (clean === title.trim()) {
      setValue(title);
      committing.current = false;
      return;
    }
    bindings.report(
      runtime
        .applyStructural({
          type: 'chapter.rename',
          chapterId: chapter.id,
          title: clean.length === 0 ? null : clean,
        })
        .finally(() => {
          committing.current = false;
        }),
    );
  }, [bindings, runtime, chapter.id, title, value]);

  const cancel = useCallback(() => {
    setValue(title);
    setEditing(false);
  }, [title]);

  const onContextMenu = (event: MouseEvent<HTMLDivElement>): void => {
    event.preventDefault();
    if (event.target instanceof HTMLInputElement) {
      suppressBlur.current = true;
      openTextOnlyContextMenu(
        event.target,
        { x: event.clientX, y: event.clientY },
        { onClose: () => { suppressBlur.current = false; } },
      );
      return;
    }
    if (readOnly) return;
    bindings.openChapterMenu(chapter.id, { x: event.clientX, y: event.clientY });
  };

  const onTitleKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    event.stopPropagation();
    if (event.key === 'Enter') {
      event.preventDefault();
      commit();
      const firstBlockId = chapter.topLevelBlockIds.find(
        (id) => runtime.document.blocks[id] !== undefined,
      );
      if (firstBlockId !== undefined && !chapterCollapsed) {
        runtime.focusBlock(firstBlockId, { at: 'start' });
      }
    } else if (event.key === 'Escape') {
      event.preventDefault();
      cancel();
    }
  };

  const addTopLevel = (): void => {
    if (readOnly || !runtime.editable) return;
    bindings.report(
      runtime.addTopLevel(chapter.id).then((outcome) => {
        if (outcome.ok && outcome.blockId !== undefined) {
          runtime.focusBlock(outcome.blockId);
        }
        return outcome;
      }),
    );
  };

  const topLevelIds = chapter.topLevelBlockIds.filter(
    (id) => runtime.document.blocks[id] !== undefined,
  );

  useEffect(() => {
    if (!virtualize) return undefined;
    const scroller = scrollContainerRef?.current ?? null;
    if (scroller === null) return undefined;

    let frame = 0;
    let disposed = false;

    const readViewport = (): void => {
      frame = 0;
      if (disposed) return;
      const blocksEl = blocksRef.current;
      const scrollerRect = scroller.getBoundingClientRect();
      const blocksTop =
        blocksEl !== null
          ? blocksEl.getBoundingClientRect().top - scrollerRect.top + scroller.scrollTop
          : 0;
      const canvasEl = blocksEl?.closest<HTMLElement>('.nf-canvas') ?? null;
      const rawZoom = canvasEl?.dataset['zoom'];
      const parsedZoom = rawZoom !== undefined ? Number(rawZoom) / 100 : 1;
      const nextScale = Number.isFinite(parsedZoom) && parsedZoom > 0 ? parsedZoom : 1;
      const nextRowGap =
        blocksEl !== null ? parseFloat(getComputedStyle(blocksEl).rowGap) || 0 : 0;
      const nextScrollTop = scroller.scrollTop;
      const nextViewportHeight = scroller.clientHeight > 0 ? scroller.clientHeight : 800;
      setViewport((prev) => {
        if (
          Math.abs(prev.scrollTop - nextScrollTop) < 1 &&
          Math.abs(prev.viewportHeight - nextViewportHeight) < 1 &&
          Math.abs(prev.chapterTop - blocksTop) < 1 &&
          Math.abs(prev.scale - nextScale) < 0.0005 &&
          Math.abs(prev.rowGap - nextRowGap) < 0.5
        ) {
          return prev;
        }
        return {
          scrollTop: nextScrollTop,
          viewportHeight: nextViewportHeight,
          chapterTop: blocksTop,
          scale: nextScale,
          rowGap: nextRowGap,
        };
      });
    };

    const schedule = (): void => {
      if (disposed || frame !== 0) return;
      frame = requestAnimationFrame(readViewport);
    };

    readViewport();
    scroller.addEventListener('scroll', schedule, { passive: true });
    const observer = new ResizeObserver(schedule);
    observer.observe(scroller);
    if (blocksRef.current !== null) observer.observe(blocksRef.current);
    const canvasEl = blocksRef.current?.closest<HTMLElement>('.nf-canvas') ?? null;
    if (canvasEl !== null) observer.observe(canvasEl);
    const zoomObserver =
      canvasEl !== null ? new MutationObserver(schedule) : null;
    if (zoomObserver !== null && canvasEl !== null) {
      zoomObserver.observe(canvasEl, { attributes: true, attributeFilter: ['data-zoom', 'style'] });
    }

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      scroller.removeEventListener('scroll', schedule);
      observer.disconnect();
      zoomObserver?.disconnect();
    };
  }, [virtualize, scrollContainerRef]);

  const mountedSet = useMemo<ReadonlySet<string> | null>(() => {
    if (!virtualize) return null;
    const forcedIds = new Set<string>();
    for (const id of activeEditPath) forcedIds.add(id);
    for (const id of selectedPath) forcedIds.add(id);
    for (const id of selectedAnchorPath) forcedIds.add(id);
    for (const id of findCurrentPath) forcedIds.add(id);
    return computeMountedTopLevelIds({
      topLevelIds,
      heights: heightsRef.current,
      viewport,
      forcedIds,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    virtualize,
    topLevelIds,
    viewport,
    heightVersion,
    activeEditPath,
    selectedPath,
    selectedAnchorPath,
    findCurrentPath,
  ]);

  const mountedSignature = useMemo(() => {
    if (mountedSet === null) return '';
    const mountedIds: string[] = [];
    for (const id of topLevelIds) {
      if (mountedSet.has(id)) mountedIds.push(id);
    }
    return mountedIds.join(',');
  }, [mountedSet, topLevelIds]);

  useLayoutEffect(() => {
    if (!virtualize) {
      prevMountedSignatureRef.current = null;
      return undefined;
    }
    const blocksEl = blocksRef.current;
    if (blocksEl === null) return undefined;

    let frame = 0;
    let disposed = false;

    const measureMounted = (): void => {
      frame = 0;
      if (disposed) return;
      let changed = false;
      const widthUpdates: Array<readonly [string, number]> = [];
      for (const child of blocksEl.children) {
        if (!(child instanceof HTMLElement)) continue;
        if (child.classList.contains('nf-virtual-row')) continue;
        const id = child.dataset['blockId'];
        if (id === undefined || id.length === 0) continue;
        const height = Math.ceil(child.offsetHeight || child.getBoundingClientRect().height);
        if (height > 0 && Math.abs((heightsRef.current.get(id) ?? 0) - height) >= 1) {
          heightsRef.current.set(id, height);
          changed = true;
        }
        const width = Math.ceil(child.scrollWidth || child.offsetWidth);
        if (width > 0) {
          widthUpdates.push([id, width]);
        }
      }
      if (widthUpdates.length > 0) {
        onMeasureBlockWidths?.(widthUpdates);
      }
      if (changed) {
        setHeightVersion((v) => v + 1);
      }
    };

    const scheduleMeasure = (): void => {
      if (disposed || frame !== 0) return;
      frame = requestAnimationFrame(measureMounted);
    };

    measureMounted();
    const observer = new ResizeObserver(scheduleMeasure);
    for (const child of blocksEl.children) {
      if (child instanceof HTMLElement && !child.classList.contains('nf-virtual-row')) {
        observer.observe(child);
      }
    }

    if (prevMountedSignatureRef.current !== mountedSignature) {
      prevMountedSignatureRef.current = mountedSignature;
      onVisibleRangeChange?.();
    }

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [virtualize, mountedSignature, onVisibleRangeChange, onMeasureBlockWidths]);

  useEffect(() => {
    onVisibleRangeChange?.();
  }, [chapterCollapsed, onVisibleRangeChange]);

  return (
    <section
      className="nf-chapter"
      data-chapter-id={chapter.id}
      data-chapter-collapsed={chapterCollapsed ? 'true' : undefined}
    >
      <div className="nf-chapter-head" ref={headRef} onContextMenu={onContextMenu}>
        <div className="nf-chapter-meta">
          <span className="nf-chapter-label">Chapter</span>
          <span className="nf-chapter-stats" data-chapter-stats={chapter.id}>
            {(() => {
              const stats = chapterStats(runtime.document, chapter.id);
              return `${stats.blocks} ${stats.blocks === 1 ? 'block' : 'blocks'} · ${stats.words.toLocaleString()} ${stats.words === 1 ? 'word' : 'words'}`;
            })()}
          </span>
        </div>
        <div className="nf-chapter-title-row">
          <button
            type="button"
            className="nf-chapter-collapse"
            data-chapter-collapse={chapter.id}
            aria-expanded={!chapterCollapsed}
            aria-label={chapterCollapsed ? 'Expand chapter' : 'Collapse chapter'}
            title={chapterCollapsed ? 'Expand chapter' : 'Collapse chapter'}
            onClick={() => runtime.toggleChapterCollapse(chapter.id)}
          >
            <ChevronRight size={14} strokeWidth={1.8} aria-hidden="true" />
          </button>
          {editing ? (
            <input
              className="nf-chapter-title-input"
              value={value}
              autoFocus
              aria-label="Chapter title"
              onChange={(event) => setValue(event.target.value)}
              onMouseDown={(event) => {
                if (event.button === 2) rememberTextControlSelection(event.currentTarget);
              }}
              onBlur={() => {
                if (suppressBlur.current) return;
                commit();
              }}
              onKeyDown={onTitleKeyDown}
              onFocus={(event) => {
                suppressBlur.current = false;
                event.currentTarget.select();
              }}
            />
          ) : (
            <button
              type="button"
              className="nf-chapter-title"
              title={readOnly ? undefined : 'Edit chapter title'}
              tabIndex={readOnly ? -1 : undefined}
              onClick={() => {
                if (readOnly) return;
                setValue(title);
                setEditing(true);
              }}
              onDoubleClick={() => {
                if (readOnly) return;
                setValue(title);
                setEditing(true);
              }}
            >
              {title}
            </button>
          )}
        </div>
      </div>
      {chapterCollapsed ? null : (
        <>
          <div className="nf-chapter-blocks" ref={blocksRef}>
            {topLevelIds.map((blockId) => {
              if (mountedSet !== null && !mountedSet.has(blockId)) {
                const cachedHeight =
                  heightsRef.current.get(blockId) ?? DEFAULT_VIRTUAL_ROW_HEIGHT_PX;
                return (
                  <div
                    key={blockId}
                    className="nf-virtual-row"
                    data-virtual-block-id={blockId}
                    style={{ height: cachedHeight }}
                  />
                );
              }
              return (
                <BlockNodeRow
                  key={blockId}
                  runtime={runtime}
                  blockId={blockId}
                  depth={0}
                  topLevel
                  bindings={bindings}
                  readOnly={readOnly}
                  activeEditBlockId={activeEditPath.has(blockId) ? activeEditBlockId : null}
                  activeEditPath={activeEditPath}
                  initialPlacement={activeEditBlockId === blockId ? initialPlacement : null}
                  belowChildIds={belowChildIds}
                  selectedBlockId={selectedPath.has(blockId) ? selectedBlockId : null}
                  selectedPath={selectedPath}
                  selectedAnchor={selectedAnchorPath.has(blockId) ? selectedAnchor : null}
                  selectedAnchorPath={selectedAnchorPath}
                  parentSelectedAnchor={null}
                  findHighlight={findHighlight}
                  onActivateAnchor={onActivateAnchor}
                  onActivateBlock={onActivateBlock}
                  onDeactivateBlock={onDeactivateBlock}
                  onEditorReady={onEditorReady}
                  onEditorDestroy={onEditorDestroy}
                  onContentChange={onContentChange}
                />
              );
            })}
          </div>
          {topLevelIds.length === 0 ? (
            <div className="nf-chapter-empty" data-chapter-empty={chapter.id}>
              <span className="nf-chapter-empty-copy">No top-level blocks yet.</span>
            </div>
          ) : null}
          <div className="nf-chapter-footer">
            <button
              type="button"
              className="nf-chapter-add"
              data-chapter-add={chapter.id}
              disabled={!canAuthor}
              title={
                canAuthor
                  ? 'Add a top-level block to this chapter'
                  : 'Read mode — editing is disabled'
              }
              onClick={addTopLevel}
            >
              <Plus size={12} strokeWidth={1.5} aria-hidden="true" />
              Add top-level block
            </button>
          </div>
        </>
      )}
    </section>
  );
});

interface CalloutLaneProps {
  parentId: string;
  childCount: number;
  runtimeVersion: number;
  children: ReactNode;
}

function CalloutLane({
  parentId,
  childCount,
  runtimeVersion,
  children,
}: CalloutLaneProps): JSX.Element {
  const laneRef = useRef<HTMLDivElement | null>(null);
  const siblingGap = useSettingsStore((state) => state.app.continuous.spacing.siblingGap);

  useLayoutEffect(() => {
    const lane = laneRef.current;
    if (lane === null) return undefined;
    const host = lane.closest<HTMLElement>('.nf-block-node');
    if (host === null) return undefined;
    const laneRoot = lane.closest('.nf-callout-lane');
    let frame = 0;
    let disposed = false;
    let observedCard: HTMLElement | null = null;

    const cardForHost = (): HTMLElement | null => {
      if (observedCard !== null && observedCard.isConnected) return observedCard;
      const card = host.querySelector<HTMLElement>(`[data-block-card="${parentId}"]`);
      return card !== null && card.isConnected ? card : null;
    };

    const align = (): void => {
      frame = 0;
      if (disposed) return;
      const card = cardForHost();
      if (card === null) return;
      if (observedCard !== card) {
        if (observedCard !== null) resizeObserver.unobserve(observedCard);
        resizeObserver.observe(card);
        observedCard = card;
        cardMutation.disconnect();
        cardMutation.observe(card, {
          childList: true,
          subtree: true,
          characterData: true,
          attributes: true,
          attributeFilter: [
            'class',
            'data-collapsed',
            'style',
            'data-anchor-ids',
            'data-anchor-term-ids',
          ],
        });
      }
      const laneRect = lane.getBoundingClientRect();
      const cardRect = card.getBoundingClientRect();
      if (laneRect.width <= 0 || cardRect.width <= 0) return;
      const scale = lane.offsetWidth > 0 ? laneRect.width / lane.offsetWidth : 1;
      const factor = scale > 0 ? scale : 1;
      const cardWidth = cardRect.width / factor;
      const laneWidth = Math.round(calloutLaneWidth(cardWidth));
      host.style.setProperty('--nf-lane-width', `${laneWidth}px`);
      lane.dataset['laneWidth'] = String(laneWidth);

      for (const row of lane.querySelectorAll<HTMLElement>('[data-callout-row="true"]')) {
        if (row.closest('.nf-callout-lane') !== laneRoot) continue;
        const anchorId = row.dataset['anchorId'] ?? '';
        const targets = anchorVisualTargets(card, anchorId);
        let anchorX: number | null = null;
        for (const candidate of targets) {
          const left = (candidate.getBoundingClientRect().left - laneRect.left) / factor;
          anchorX = anchorX === null ? left : Math.min(anchorX, left);
        }
        if (anchorX === null) {
          row.style.setProperty('--nf-callout-offset', `${Math.round(GEOMETRY.rowIndent)}px`);
          row.style.setProperty('--nf-callout-dot-left', '0px');
          row.style.setProperty('--nf-callout-leader-left', '0px');
          row.style.setProperty('--nf-callout-leader-width', '0px');
          row.dataset['calloutClamped'] = 'true';
          continue;
        }
        const placement = placeCallout(
          { x: 0, width: cardWidth },
          laneWidth,
          anchorX,
          siblingGap,
        );
        const offset = Math.round(placement.left);
        const delta = Math.round(anchorX - offset);
        row.style.setProperty('--nf-callout-offset', `${offset}px`);
        row.style.setProperty('--nf-callout-dot-left', `${delta - 2}px`);
        row.style.setProperty('--nf-callout-leader-left', `${Math.min(0, delta)}px`);
        row.style.setProperty('--nf-callout-leader-width', `${Math.abs(delta)}px`);
        row.dataset['calloutClamped'] = placement.clamped ? 'true' : 'false';
      }
    };

    const schedule = (): void => {
      if (disposed || frame !== 0) return;
      frame = requestAnimationFrame(align);
    };

    const resizeObserver = new ResizeObserver(schedule);
    const cardMutation = new MutationObserver(schedule);
    window.addEventListener('resize', schedule);
    void document.fonts.ready.then(schedule);
    frame = requestAnimationFrame(align);

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      resizeObserver.disconnect();
      cardMutation.disconnect();
      window.removeEventListener('resize', schedule);
    };
  }, [parentId, siblingGap, childCount, runtimeVersion]);

  return (
    <div className="nf-callout-lane" data-parent-id={parentId} data-callout-lane={parentId}>
      <div className="nf-callout-measure" ref={laneRef}>
        <div className="nf-callout-lane-inner">{children}</div>
      </div>
    </div>
  );
}

interface BranchChildrenProps {
  parentId: string;
  hasBelowStack: boolean;
  children: ReactNode;
}

/**
 * Direct right-hand branch children. Only attaches a `ResizeObserver` when the
 * parent actually has a below-stack/callout lane (`hasBelowStack === true`),
 * with zero `MutationObserver({ subtree: true })` to avoid nested thrashing.
 */
function BranchChildren({
  parentId,
  hasBelowStack,
  children,
}: BranchChildrenProps): JSX.Element {
  const groupRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const group = groupRef.current;
    if (group === null) return undefined;
    const host = group.closest<HTMLElement>('.nf-block-inner');
    if (host === null) return undefined;

    if (!hasBelowStack) {
      host.style.removeProperty('--nf-right-group-height');
      return undefined;
    }

    let disposed = false;
    let frame = 0;

    const update = (): void => {
      frame = 0;
      if (disposed) return;
      host.style.setProperty(
        '--nf-right-group-height',
        `${Math.ceil(group.offsetHeight)}px`,
      );
    };

    const schedule = (): void => {
      if (disposed || frame !== 0) return;
      frame = requestAnimationFrame(update);
    };

    update();
    const observer = new ResizeObserver(schedule);
    observer.observe(group);

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
      host.style.removeProperty('--nf-right-group-height');
    };
  }, [hasBelowStack]);

  return (
    <div className="nf-branch-children" data-parent-id={parentId}>
      <div className="nf-branch-children-measure" ref={groupRef}>
        <div className="nf-branch-children-inner">{children}</div>
      </div>
    </div>
  );
}

interface BlockCardProps {
  runtime: DocumentRuntime;
  block: ContentBlock;
  blockId: string;
  depth: number;
  topLevel: boolean;
  collapsed: boolean;
  childCount: number;
  callout: boolean;
  belowRow: boolean;
  calloutDescriptor?: CalloutDescriptor;
  bindings: EditorBindings;
  readOnly: boolean;
  isActiveEdit: boolean;
  isSelected: boolean;
  initialPlacement: InitialCaretPlacement | null;
  selectedAnchor: EditorAnchorSelection | null;
  parentSelectedAnchor: EditorAnchorSelection | null;
  findHighlight?: ContinuousFindHighlight | null;
  onActivateAnchor?: (blockId: string, anchorId: string) => void;
  onActivateBlock: (blockId: string, placement: InitialCaretPlacement) => void;
  onDeactivateBlock?: (blockId: string, caretPos?: number) => void;
  onEditorReady: (editor: Editor) => void;
  onEditorDestroy: (editor: Editor) => void;
  onContentChange: (blockId: string, content: ContentNode) => void;
}

const BlockCard = memo(function BlockCard({
  runtime,
  block,
  blockId,
  depth,
  topLevel,
  collapsed,
  childCount,
  callout,
  belowRow,
  calloutDescriptor,
  bindings,
  readOnly,
  isActiveEdit,
  isSelected,
  initialPlacement,
  selectedAnchor,
  parentSelectedAnchor,
  findHighlight = null,
  onActivateAnchor,
  onActivateBlock,
  onDeactivateBlock,
  onEditorReady,
  onEditorDestroy,
  onContentChange,
}: BlockCardProps): JSX.Element {
  const runtimeSnapshot = useRuntimeBlockSnapshot(runtime, blockId);
  const active = isSelected || isActiveEdit;
  const editing = isActiveEdit;
  const selectedAnchorId = selectedAnchor?.anchorId ?? null;

  const anchorQuoteText = calloutDescriptor?.quote ?? '';
  const anchorStateAttr = calloutDescriptor?.state ?? '';
  const anchorKind = calloutDescriptor?.kind ?? '';
  const anchorId = calloutDescriptor?.anchorId ?? '';
  const calloutParentId = calloutDescriptor?.parentId ?? '';
  const calloutBranchId = calloutDescriptor?.branchId ?? '';

  const markerLayerRef = useRef<HTMLDivElement | null>(null);
  const termLayerRef = useRef<HTMLDivElement | null>(null);
  const codeLayerRef = useRef<HTMLDivElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(
    () => () => {
      dragCleanupRef.current?.();
    },
    [],
  );

  const anchored = useMemo(
    () => anchoredChildBranches(runtime.document, blockId),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [runtime, blockId, runtimeSnapshot],
  );

  const anchorMarkers = useMemo<AnchorMarkerInfo[]>(() => {
    const document = runtime.document;
    const groups = new Map<string, AnchorMarkerInfo>();
    for (const branch of anchored) {
      const id = branch.source.anchorId;
      if (id === undefined || document.blocks[branch.targetBlockId] === undefined) continue;
      if (document.anchors[id]?.kind === 'image') continue;
      const group = groups.get(id);
      if (group === undefined) {
        const state = anchorState(runtime.anchorIndex, id);
        groups.set(id, {
          anchorId: id,
          quote: anchorQuote(document, id),
          state,
          count: 1,
        });
      } else {
        group.count += 1;
      }
    }
    return [...groups.values()];
  }, [runtime, anchored]);

  const markerKey = anchorMarkers
    .map((marker) => `${marker.anchorId}:${marker.count}:${marker.state}`)
    .join('|');
  const showMarkers = active && !editing && anchorMarkers.length > 0;

  const formulaTermTargets = useMemo<FormulaTermTarget[]>(() => {
    const runtimeDocument = runtime.document;
    const currentBlock = runtimeDocument.blocks[blockId];
    if (currentBlock === undefined) return [];
    const targets = new Map<string, FormulaTermTarget>();
    for (const branch of anchored) {
      const id = branch.source.anchorId;
      if (id === undefined || targets.has(id)) continue;
      const anchor = runtimeDocument.anchors[id];
      if (anchor === undefined || anchor.kind !== 'formula') continue;
      const selector = anchor.selector as unknown as Record<string, unknown>;
      if (selector['kind'] !== 'formula' || selector['form'] !== 'term') continue;
      const resolution = runtime.anchorIndex.entry(id);
      if (resolution?.state !== 'resolved' || resolution.resolved === null) continue;
      const range = resolution.resolved.range;
      if (range.kind !== 'formula' || range.form !== 'term') continue;
      const node = getNodeAtPath(currentBlock.content, range.nodePath);
      const latex = node === null ? '' : formulaLatex(node);
      const selectorLatex = typeof selector['latex'] === 'string' ? selector['latex'] : '';
      const term =
        latex.length > 0 && range.latexStart !== undefined && range.latexEnd !== undefined
          ? codePointSlice(latex, range.latexStart, range.latexEnd)
          : selectorLatex;
      if (term.length === 0) continue;
      targets.set(id, { anchorId: id, term });
    }
    return [...targets.values()];
  }, [runtime, blockId, anchored]);

  const termTargetsKey = JSON.stringify(
    formulaTermTargets.map((target) => [target.anchorId, target.term]),
  );

  const codeAnchorTargets = useMemo<CodeAnchorTarget[]>(() => {
    const runtimeDocument = runtime.document;
    const targets = new Map<string, CodeAnchorTarget>();
    for (const branch of anchored) {
      const id = branch.source.anchorId;
      if (id === undefined || targets.has(id)) continue;
      const anchor = runtimeDocument.anchors[id];
      if (anchor === undefined || anchor.kind !== 'code') continue;
      const resolution = runtime.anchorIndex.entry(id);
      if (resolution?.state !== 'resolved' || resolution.resolved === null) continue;
      const range = resolution.resolved.range;
      if (range.kind !== 'code') continue;
      targets.set(id, {
        anchorId: id,
        startOffset: range.start,
        endOffset: range.end,
        lineStart: range.lineStart ?? 1,
        lineEnd: range.lineEnd ?? range.lineStart ?? 1,
      });
    }
    return [...targets.values()];
  }, [runtime, anchored]);

  const codeTargetsKey = JSON.stringify(
    codeAnchorTargets.map((target) => [
      target.anchorId,
      target.startOffset,
      target.endOffset,
      target.lineStart,
      target.lineEnd,
    ]),
  );

  const calloutAnchorCount = useMemo(() => {
    if (calloutParentId.length === 0 || anchorId.length === 0) return 0;
    return anchoredChildBranches(runtime.document, calloutParentId).filter(
      (branch) =>
        branch.source.anchorId === anchorId &&
        runtime.document.blocks[branch.targetBlockId] !== undefined,
    ).length;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runtime, calloutParentId, anchorId, runtimeSnapshot]);

  const branchSelected =
    callout &&
    parentSelectedAnchor !== null &&
    parentSelectedAnchor.anchorId === anchorId &&
    parentSelectedAnchor.branchId === calloutBranchId;

  const calloutImagePoint = useMemo(() => {
    if (anchorKind !== 'image' || anchorId.length === 0) return false;
    const selector = runtime.document.anchors[anchorId]?.selector;
    return (
      typeof selector === 'object' &&
      selector !== null &&
      (selector as Record<string, unknown>)['kind'] === 'image' &&
      (selector as Record<string, unknown>)['point'] === true
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anchorKind, anchorId, runtime, runtimeSnapshot]);

  const chipQuote =
    anchorKind === 'image'
      ? `${quoteChipText('text', anchorQuoteText || 'Image')} · ${
          calloutImagePoint ? 'point' : 'region'
        }`
      : quoteChipText(anchorKind, anchorQuoteText);

  const calloutFormulaLatex = useMemo(() => {
    if (anchorKind !== 'formula' || anchorId.length === 0) return '';
    const selector = runtime.document.anchors[anchorId]?.selector;
    if (typeof selector !== 'object' || selector === null || Array.isArray(selector)) {
      return '';
    }
    const record = selector as Record<string, unknown>;
    return record['kind'] === 'formula' && typeof record['latex'] === 'string'
      ? record['latex']
      : '';
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anchorKind, anchorId, runtime, runtimeSnapshot]);

  const formulaChip = useMemo(
    () =>
      anchorKind === 'formula'
        ? anchorFormulaRender(calloutFormulaLatex || anchorQuoteText)
        : null,
    [anchorKind, calloutFormulaLatex, anchorQuoteText],
  );
  const chipFormulaText = formulaChip?.plain || chipQuote;
  const chipTitle =
    anchorKind === 'formula'
      ? `Formula anchor: “${chipFormulaText || 'anchor'}”`
      : anchorKind === 'code'
        ? `Code anchor: “${chipQuote}”`
        : anchorKind === 'image'
          ? `Image ${calloutImagePoint ? 'point' : 'region'} anchor: “${chipQuote}”`
          : anchorQuoteText.length > 0
            ? `Anchor: “${chipQuote}”`
            : 'Anchored branch';

  const liveCalloutState = useMemo(() => {
    if (!callout || anchorId.length === 0) return null;
    const document = runtime.document;
    return document.anchors[anchorId] === undefined
      ? null
      : anchorState(runtime.anchorIndex, anchorId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runtime, callout, anchorId, runtimeSnapshot]);
  const effectiveAnchorState = liveCalloutState ?? anchorStateAttr;

  useLayoutEffect(() => {
    const layer = termLayerRef.current;
    if (layer === null) return undefined;
    if (formulaTermTargets.length === 0) {
      layer.replaceChildren();
      return undefined;
    }
    const card = cardRef.current;
    if (card === null) {
      layer.replaceChildren();
      return undefined;
    }
    let frame = 0;
    let disposed = false;
    const position = (): void => {
      frame = 0;
      if (disposed) return;
      const cardRect = card.getBoundingClientRect();
      if (cardRect.width <= 0 || cardRect.height <= 0) {
        layer.replaceChildren();
        return;
      }
      const scale = elementScale(card);
      const highlights: HTMLElement[] = [];
      for (const target of formulaTermTargets) {
        const formulas = [
          ...card.querySelectorAll<HTMLElement>(
            '[data-anchor-kind="formula"][data-anchor-ids]',
          ),
        ].filter((formula) =>
          (formula.dataset['anchorIds'] ?? '')
            .split(',')
            .map((value) => value.trim())
            .includes(target.anchorId),
        );
        const formula = formulas.length === 1 ? formulas[0] : undefined;
        if (formula === undefined) continue;
        const termRect = formulaTermRect(formula, target.term);
        if (termRect === null) continue;
        const local = relativeRect(termRect, cardRect, scale);
        if (local.width <= 0 || local.height <= 0) continue;
        const highlight = document.createElement('span');
        highlight.className = 'nf-formula-term-highlight';
        highlight.dataset['anchorTermIds'] = target.anchorId;
        highlight.dataset['anchorTermText'] = target.term;
        highlight.setAttribute('aria-hidden', 'true');
        if (selectedAnchorId === target.anchorId) {
          highlight.dataset['anchorSelected'] = 'true';
        }
        highlight.style.left = `${local.left.toFixed(2)}px`;
        highlight.style.top = `${local.top.toFixed(2)}px`;
        highlight.style.width = `${local.width.toFixed(2)}px`;
        highlight.style.height = `${local.height.toFixed(2)}px`;
        highlights.push(highlight);
      }
      layer.replaceChildren(...highlights);
    };
    const schedule = (): void => {
      if (disposed || frame !== 0) return;
      frame = requestAnimationFrame(position);
    };
    schedule();
    const observer = new ResizeObserver(schedule);
    observer.observe(card);
    window.addEventListener('resize', schedule);
    void document.fonts.ready.then(schedule);
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize', schedule);
    };
  }, [blockId, formulaTermTargets, termTargetsKey, selectedAnchorId, runtimeSnapshot]);

  useLayoutEffect(() => {
    const layer = codeLayerRef.current;
    if (layer === null) return undefined;
    if (codeAnchorTargets.length === 0) {
      layer.replaceChildren();
      return undefined;
    }
    const card = cardRef.current;
    if (card === null) {
      layer.replaceChildren();
      return undefined;
    }
    let frame = 0;
    let disposed = false;
    const position = (): void => {
      frame = 0;
      if (disposed) return;
      const cardRect = card.getBoundingClientRect();
      if (cardRect.width <= 0 || cardRect.height <= 0) {
        layer.replaceChildren();
        return;
      }
      const scale = elementScale(card);
      const overlay: HTMLElement[] = [];
      for (const target of codeAnchorTargets) {
        const blocks = [
          ...card.querySelectorAll<HTMLElement>(
            'pre[data-anchor-kind="code"][data-anchor-ids]',
          ),
        ].filter((codeEl) =>
          (codeEl.dataset['anchorIds'] ?? '')
            .split(',')
            .map((value) => value.trim())
            .includes(target.anchorId),
        );
        const codeEl = blocks.length === 1 ? blocks[0] : undefined;
        if (codeEl === undefined) continue;
        const measured = codeRangeRects(codeEl, target.startOffset, target.endOffset);
        for (const rect of measured.highlights) {
          const local = relativeRect(rect, cardRect, scale);
          if (local.width <= 0 || local.height <= 0) continue;
          const highlight = document.createElement('span');
          highlight.className = 'nf-code-anchor-range';
          highlight.dataset['codeAnchorRange'] = target.anchorId;
          highlight.setAttribute('aria-hidden', 'true');
          if (selectedAnchorId === target.anchorId) {
            highlight.dataset['anchorSelected'] = 'true';
          }
          highlight.style.left = `${local.left.toFixed(2)}px`;
          highlight.style.top = `${local.top.toFixed(2)}px`;
          highlight.style.width = `${local.width.toFixed(2)}px`;
          highlight.style.height = `${local.height.toFixed(2)}px`;
          overlay.push(highlight);
        }
        if (measured.firstLine === null) continue;
        const marker = codeLineMarkerRect(measured.firstLine);
        const local = relativeRect(marker, cardRect, scale);
        const dot = document.createElement('span');
        dot.className = 'nf-code-anchor-marker';
        dot.dataset['codeAnchorId'] = target.anchorId;
        dot.dataset['codeAnchorLine'] = String(target.lineStart);
        dot.dataset['anchorState'] = 'resolved';
        dot.setAttribute('aria-hidden', 'true');
        if (selectedAnchorId === target.anchorId) {
          dot.dataset['anchorSelected'] = 'true';
        }
        dot.style.left = `${local.left.toFixed(2)}px`;
        dot.style.top = `${local.top.toFixed(2)}px`;
        overlay.push(dot);
      }
      layer.replaceChildren(...overlay);
    };
    const schedule = (): void => {
      if (disposed || frame !== 0) return;
      frame = requestAnimationFrame(position);
    };
    schedule();
    const observer = new ResizeObserver(schedule);
    observer.observe(card);
    window.addEventListener('resize', schedule);
    void document.fonts.ready.then(schedule);
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize', schedule);
    };
  }, [blockId, codeAnchorTargets, codeTargetsKey, selectedAnchorId, runtimeSnapshot]);

  useLayoutEffect(() => {
    if (!showMarkers) return undefined;
    const layer = markerLayerRef.current;
    const card = cardRef.current;
    if (layer === null || card === null) return undefined;
    let frame = 0;
    const position = (): void => {
      frame = 0;
      const cardRect = card.getBoundingClientRect();
      const factor = elementScale(card);
      let missing = 0;
      for (const button of layer.querySelectorAll<HTMLElement>('[data-anchor-marker-id]')) {
        const id = button.dataset['anchorMarkerId'] ?? '';
        const target = anchorVisualTargets(card, id)[0] ?? null;
        if (target === null) {
          button.style.left = 'auto';
          button.style.top = `${8 + missing * 18}px`;
          button.style.right = '8px';
          missing += 1;
          continue;
        }
        const rect = target.getBoundingClientRect();
        button.style.right = 'auto';
        button.style.left = `${Math.round((rect.right - cardRect.left) / factor - 2)}px`;
        button.style.top = `${Math.round((rect.top + rect.height / 2 - cardRect.top) / factor - 8)}px`;
      }
    };
    const schedule = (): void => {
      if (frame !== 0) return;
      frame = requestAnimationFrame(position);
    };
    frame = requestAnimationFrame(position);
    const observer = new ResizeObserver(schedule);
    observer.observe(card);
    window.addEventListener('resize', schedule);
    void document.fonts.ready.then(schedule);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize', schedule);
    };
  }, [showMarkers, markerKey, blockId]);

  useEffect(() => {
    const card = cardRef.current;
    if (card === null) return;
    const selected = selectedAnchorId;
    const termIds = new Set<string>();
    for (const term of card.querySelectorAll<HTMLElement>('[data-anchor-term-ids]')) {
      const ids = (term.dataset['anchorTermIds'] ?? '')
        .split(',')
        .map((value) => value.trim())
        .filter((value) => value.length > 0);
      for (const id of ids) termIds.add(id);
      if (selected !== null && ids.includes(selected)) {
        term.setAttribute('data-anchor-selected', 'true');
      } else {
        term.removeAttribute('data-anchor-selected');
      }
    }
    for (const mark of card.querySelectorAll<HTMLElement>('[data-anchor-ids]')) {
      const ids = (mark.dataset['anchorIds'] ?? '').split(',');
      if (wholeAnchorHighlighted(selected, ids, termIds)) {
        mark.setAttribute('data-anchor-selected', 'true');
      } else {
        mark.removeAttribute('data-anchor-selected');
      }
    }
  }, [selectedAnchorId, blockId, runtimeSnapshot, termTargetsKey]);

  const onHandlePointerDown = (event: PointerEvent<HTMLButtonElement>): void => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    dragCleanupRef.current?.();
    const source = blockId;
    runtime.focusBlock(source, { select: true, scroll: false });
    bindings.setDragSource(source);
    setDragBlockId(source);
    runtime.selectBlock(source);
    document.body.classList.add('nf-dragging-block');

    const sourceCard = cardRef.current;
    sourceCard?.setAttribute('data-dragging', 'true');

    // Count descendants in the dragged subtree so the ghost badge shows how many
    // attached branches move with this block.
    const countDescendants = (id: string): number => {
      const seen = new Set<string>([id]);
      const queue = [id];
      while (queue.length > 0) {
        const current = queue.shift()!;
        for (const branch of Object.values(runtime.document.branches)) {
          if (branch.role !== 'primary' || branch.source.blockId !== current) continue;
          if (!seen.has(branch.targetBlockId)) {
            seen.add(branch.targetBlockId);
            queue.push(branch.targetBlockId);
          }
        }
      }
      return seen.size - 1;
    };
    const rawSnippet =
      sourceCard?.querySelector<HTMLElement>('.nf-block-prose')?.innerText ??
      (runtime.document.blocks[source] ? blockTitle(runtime.document.blocks[source]) : '');
    const ghostInfo = dragGhostLabel(rawSnippet, countDescendants(source));

    const ghost = document.createElement('div');
    ghost.className = 'nf-drag-ghost';
    ghost.setAttribute('aria-hidden', 'true');
    const gripEl = document.createElement('span');
    gripEl.className = 'nf-drag-ghost-grip';
    gripEl.textContent = '⋮⋮';
    const titleEl = document.createElement('span');
    titleEl.className = 'nf-drag-ghost-title';
    titleEl.textContent = ghostInfo.title;
    ghost.append(gripEl, titleEl);
    if (ghostInfo.badge !== null) {
      const badgeEl = document.createElement('span');
      badgeEl.className = 'nf-drag-ghost-badge';
      badgeEl.textContent = ghostInfo.badge;
      ghost.append(badgeEl);
    }
    const modeEl = document.createElement('span');
    modeEl.className = 'nf-drag-ghost-mode';
    modeEl.hidden = true;
    ghost.append(modeEl);
    const positionGhost = (x: number, y: number): void => {
      ghost.style.transform = `translate3d(${Math.round(x + 14)}px, ${Math.round(y - 16)}px, 0)`;
    };
    positionGhost(event.clientX, event.clientY);
    document.body.append(ghost);

    const scrollContainer = sourceCard?.closest<HTMLElement>('.nf-editor-scroll') ?? null;
    let pointerX = event.clientX;
    let pointerY = event.clientY;
    let scrollRaf = 0;

    const clearHint = (): void => {
      for (const element of document.querySelectorAll<HTMLElement>('[data-drop]')) {
        element.removeAttribute('data-drop');
      }
    };
    const updateDropModePill = (mode: 'before' | 'after' | 'child' | null): void => {
      if (mode === null) {
        modeEl.hidden = true;
        modeEl.textContent = '';
        return;
      }
      modeEl.hidden = false;
      modeEl.textContent = mode === 'child' ? 'As child' : mode === 'before' ? 'Before' : 'After';
    };
    let finished = false;
    const teardown = (): void => {
      if (finished) return;
      finished = true;
      if (scrollRaf !== 0) {
        cancelAnimationFrame(scrollRaf);
        scrollRaf = 0;
      }
      document.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('pointerup', onPointerUp);
      document.removeEventListener('pointercancel', onPointerCancel);
      window.removeEventListener('blur', onWindowBlur);
      document.body.classList.remove('nf-dragging-block');
      sourceCard?.removeAttribute('data-dragging');
      ghost.remove();
      clearHint();
      setDragBlockId(null);
      bindings.setDragSource(null);
      dragCleanupRef.current = null;
    };
    const resolveDropMode = (
      target: string | undefined,
      rect: DOMRect | undefined,
      clientX: number,
      clientY: number,
    ): 'before' | 'after' | 'child' | null => {
      if (target === undefined || rect === undefined || target === source) return null;
      return resolveBlockDropMode(
        rect,
        { x: clientX, y: clientY },
        {
          canDropBeside: bindings.canReorder(source, target),
          canReparent: bindings.canReparent(source, target),
        },
      );
    };
    const updateDropTarget = (clientX: number, clientY: number): void => {
      clearHint();
      const element = document.elementFromPoint(clientX, clientY);
      const card =
        element instanceof HTMLElement ? element.closest<HTMLElement>('[data-block-card]') : null;
      if (card === null) {
        updateDropModePill(null);
        return;
      }
      const target = card.dataset['blockCard'];
      const rect = card.getBoundingClientRect();
      const mode = resolveDropMode(target, rect, clientX, clientY);
      updateDropModePill(mode);
      if (mode === null) return;
      card.setAttribute('data-drop', mode);
    };
    const tickAutoScroll = (): void => {
      scrollRaf = 0;
      if (finished || scrollContainer === null) return;
      const rect = scrollContainer.getBoundingClientRect();
      const { dx, dy } = computeDragScrollVelocity({ x: pointerX, y: pointerY }, rect);
      if (dx !== 0 || dy !== 0) {
        scrollContainer.scrollLeft += dx;
        scrollContainer.scrollTop += dy;
        updateDropTarget(pointerX, pointerY);
      }
      scrollRaf = requestAnimationFrame(tickAutoScroll);
    };
    if (scrollContainer !== null) {
      scrollRaf = requestAnimationFrame(tickAutoScroll);
    }
    const onPointerMove = (moveEvent: globalThis.PointerEvent): void => {
      if (finished) return;
      pointerX = moveEvent.clientX;
      pointerY = moveEvent.clientY;
      positionGhost(pointerX, pointerY);
      updateDropTarget(pointerX, pointerY);
    };
    const onPointerUp = (upEvent: globalThis.PointerEvent): void => {
      if (finished) return;
      const element = document.elementFromPoint(upEvent.clientX, upEvent.clientY);
      const card =
        element instanceof HTMLElement ? element.closest<HTMLElement>('[data-block-card]') : null;
      const target = card?.dataset['blockCard'];
      const rect = card?.getBoundingClientRect();
      teardown();
      const mode = resolveDropMode(target, rect, upEvent.clientX, upEvent.clientY);
      if (card === null || target === undefined || mode === null) return;
      bindings.dropOnBlock(source, target, mode);
    };
    const onPointerCancel = (): void => teardown();
    const onWindowBlur = (): void => teardown();
    dragCleanupRef.current = teardown;
    document.addEventListener('pointermove', onPointerMove);
    document.addEventListener('pointerup', onPointerUp);
    document.addEventListener('pointercancel', onPointerCancel);
    window.addEventListener('blur', onWindowBlur);
  };

  const onContextMenu = (event: MouseEvent<HTMLDivElement>): void => {
    event.preventDefault();
    bindings.openBlockMenu(
      blockId,
      { x: event.clientX, y: event.clientY },
      { target: event.target instanceof Element ? event.target : null },
    );
  };

  const toggleCollapse = useCallback(() => {
    bindings.report(runtime.toggleCollapse(blockId));
  }, [bindings, runtime, blockId]);

  const childLabel = childCount === 1 ? '1 child block' : `${childCount} child blocks`;
  const portLabel = collapsed
    ? `Expand branch, ${childLabel} hidden`
    : `Collapse branch, ${childLabel}`;

  const anchorWarnings = useMemo<Array<{ anchorId: string; state: string; reason: string }>>(() => {
    const document = runtime.document;
    const warnings: Array<{ anchorId: string; state: string; reason: string }> = [];
    const seen = new Set<string>();
    const sources = [...anchored, ...outgoingReferenceBranches(document, blockId)];
    for (const branch of sources) {
      const id = branch.source.anchorId;
      if (id === undefined || seen.has(id)) continue;
      seen.add(id);
      const resolution = runtime.anchorIndex.entry(id);
      if (
        resolution?.state === 'broken' ||
        resolution?.state === 'ambiguous' ||
        resolution?.state === 'block-missing'
      ) {
        warnings.push({
          anchorId: id,
          state: resolution.state,
          reason: resolution.reason,
        });
      }
    }
    return warnings;
  }, [runtime, anchored, blockId]);

  const referenceChips = useMemo<ReferenceChipGroups>(() => {
    const runtimeDocument = runtime.document;
    const chapterTitle = (targetId: string): string => {
      const chapterId = chapterIdOf(runtimeDocument, targetId);
      const chapter = runtimeDocument.chapters.find((candidate) => candidate.id === chapterId);
      return chapter?.title ?? 'Untitled chapter';
    };
    const seeAlso = outgoingReferenceBranches(runtimeDocument, blockId).map((branch) => {
      const id = branch.source.anchorId;
      return {
        branchId: branch.id,
        blockId: branch.targetBlockId,
        title: blockTitle(runtimeDocument.blocks[branch.targetBlockId]),
        chapter: chapterTitle(branch.targetBlockId),
        quote: id === undefined ? '' : anchorQuote(runtimeDocument, id),
      };
    });
    const referencedBy = incomingReferenceBranches(runtimeDocument, blockId).map((branch) => {
      const id = branch.source.anchorId;
      return {
        branchId: branch.id,
        blockId: branch.source.blockId,
        title: blockTitle(runtimeDocument.blocks[branch.source.blockId]),
        chapter: chapterTitle(branch.source.blockId),
        quote: id === undefined ? '' : anchorQuote(runtimeDocument, id),
      };
    });
    return { seeAlso, referencedBy };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runtime, blockId, runtimeSnapshot]);

  const referenceChipCount =
    referenceChips.seeAlso.length + referenceChips.referencedBy.length;
  const chromeRow = anchorWarnings.length > 0 || referenceChipCount > 0;

  const focusReferenceChip = (chip: ReferenceChipInfo): void => {
    runtime.focusBlock(chip.blockId, { select: true });
    runtime.selectBlock(chip.blockId);
  };

  const staticFindHighlight = useMemo<StaticFindHighlight | undefined>(() => {
    if (
      findHighlight === null ||
      findHighlight === undefined ||
      findHighlight.query.trim().length === 0
    ) {
      return undefined;
    }
    return {
      query: findHighlight.query,
      wholeWord: findHighlight.wholeWord,
      currentOccurrence:
        findHighlight.currentBlockId === blockId ? findHighlight.currentOccurrence : -1,
    };
  }, [findHighlight, blockId]);

  const blockImageAnchors = useMemo<Anchor[]>(() => {
    const anchors: Anchor[] = [];
    for (const anchor of Object.values(runtime.document.anchors)) {
      if (anchor.blockId === blockId && anchor.kind === 'image') {
        anchors.push(anchor);
      }
    }
    return anchors;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runtime, blockId, runtimeSnapshot]);

  const anchorBranchCounts = useMemo<Record<string, number> | undefined>(() => {
    if (blockImageAnchors.length === 0) return undefined;
    const counts: Record<string, number> = {};
    for (const branch of anchored) {
      const id = branch.source.anchorId;
      if (id !== undefined && runtime.document.blocks[branch.targetBlockId] !== undefined) {
        counts[id] = (counts[id] ?? 0) + 1;
      }
    }
    for (const branch of outgoingReferenceBranches(runtime.document, blockId)) {
      const id = branch.source.anchorId;
      if (id !== undefined && runtime.document.blocks[branch.targetBlockId] !== undefined) {
        counts[id] = (counts[id] ?? 0) + 1;
      }
    }
    return counts;
  }, [blockImageAnchors.length, anchored, runtime, blockId]);

  const handleActivateAnchor = useCallback(
    (id: string) => {
      if (onActivateAnchor !== undefined) {
        onActivateAnchor(blockId, id);
      } else {
        runtime.activateAnchor(blockId, id);
      }
    },
    [onActivateAnchor, runtime, blockId],
  );

  const packagePath = runtime.packagePath;
  const wideFit = useShell(
    (state) =>
      packagePath.length > 0 &&
      (state.viewByDoc[packagePath]?.wideBlockIds ?? []).includes(blockId),
  );
  const [hasOverflow, setHasOverflow] = useState(false);

  useLayoutEffect(() => {
    const card = cardRef.current;
    if (card === null) return undefined;
    const measure = (): void => {
      if (wideFit) {
        setHasOverflow(true);
        return;
      }
      const prose = card.querySelector<HTMLElement>('.nf-block-prose');
      let overflowing = prose !== null && prose.scrollWidth > prose.clientWidth + 2;
      if (!overflowing && prose !== null) {
        for (const el of prose.querySelectorAll<HTMLElement>(
          '.nf-table-scroll, pre, .nf-formula-node',
        )) {
          if (el.scrollWidth > el.clientWidth + 2) {
            overflowing = true;
            break;
          }
        }
      }
      setHasOverflow(overflowing);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(card);
    return () => observer.disconnect();
  }, [blockId, wideFit, runtimeSnapshot]);

  const multiSelect = useContext(MultiSelectContext);
  const isMultiSelected = multiSelect.ids.has(blockId);
  const blockAccent = blockAccentFromContent(block?.content);

  return (
    <div
      ref={cardRef}
      className="nf-block-body"
      data-block-card={blockId}
      data-active={active}
      data-multi-selected={isMultiSelected ? 'true' : undefined}
      data-block-accent={blockAccent ?? undefined}
      data-top-level={topLevel}
      data-depth={depth}
      data-collapsed={collapsed}
      data-callout={callout ? 'true' : 'false'}
      data-below-row={belowRow ? 'true' : undefined}
      data-wide-fit={wideFit ? 'true' : undefined}
      data-anchor-branch-selected={branchSelected ? 'true' : undefined}
      data-anchor-markers={showMarkers ? 'true' : undefined}
      data-has-references={referenceChipCount > 0 ? 'true' : undefined}
      onClickCapture={(event) => {
        if (multiSelect.onToggle === undefined || readOnly) return;
        const meta = event.metaKey || event.ctrlKey;
        const shift = event.shiftKey && !isActiveEdit;
        if ((!meta && !shift) || event.altKey) return;
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest('a, button, input, textarea, select') !== null) return;
        event.preventDefault();
        event.stopPropagation();
        multiSelect.onToggle(blockId, { meta, shift });
      }}
      onContextMenu={onContextMenu}
    >
      <div className="nf-gutter">
        {readOnly ? null : (
          <button
            type="button"
            className="nf-gutter-button nf-gutter-handle"
            title="Block actions and reorder"
            aria-label="Block actions and reorder"
            aria-haspopup="menu"
            data-block-actions={blockId}
            onPointerDown={onHandlePointerDown}
            onClick={(event) => {
              if (event.detail !== 0) return;
              event.stopPropagation();
              const rect = event.currentTarget.getBoundingClientRect();
              bindings.openBlockMenu(blockId, { x: rect.right + 4, y: rect.top });
            }}
          >
            <GripVertical size={14} strokeWidth={1.5} aria-hidden="true" />
          </button>
        )}
      </div>
      {showMarkers ? (
        <div
          className="nf-anchor-markers"
          ref={markerLayerRef}
          data-anchor-markers-layer={blockId}
        >
          {anchorMarkers.map((marker) => (
            <button
              key={marker.anchorId}
              type="button"
              className="nf-anchor-marker"
              data-anchor-marker-id={marker.anchorId}
              data-anchor-state={marker.state}
              aria-label={`Anchor: “${marker.quote || 'anchor'}”, ${marker.count} ${
                marker.count === 1 ? 'branch' : 'branches'
              }`}
              title={`Anchor: “${marker.quote || 'anchor'}” · ${marker.count} ${
                marker.count === 1 ? 'branch' : 'branches'
              }`}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                runtime.activateAnchor(blockId, marker.anchorId);
              }}
            >
              <span className="nf-anchor-marker-dot" aria-hidden="true" />
            </button>
          ))}
        </div>
      ) : null}
      {formulaTermTargets.length > 0 ? (
        <div
          className="nf-formula-term-layer"
          aria-hidden="true"
          ref={termLayerRef}
          data-formula-term-layer={blockId}
        />
      ) : null}
      {codeAnchorTargets.length > 0 ? (
        <div
          className="nf-code-anchor-layer"
          aria-hidden="true"
          ref={codeLayerRef}
          data-code-anchor-layer={blockId}
        />
      ) : null}
      {callout ? (
        <div className="nf-callout-head">
          <button
            type="button"
            className="nf-callout-quote"
            data-anchor-quote={anchorQuoteText}
            data-anchor-state={effectiveAnchorState}
            data-anchor-kind={anchorKind || undefined}
            data-anchor-selected={branchSelected ? 'true' : 'false'}
            data-anchor-formula={
              anchorKind === 'formula'
                ? formulaChip?.html !== null
                  ? 'katex'
                  : 'fallback'
                : undefined
            }
            aria-label={`Select ${
              anchorKind === 'formula'
                ? 'formula '
                : anchorKind === 'code'
                  ? 'code '
                  : anchorKind === 'image'
                    ? `image ${calloutImagePoint ? 'point ' : 'region '}`
                    : ''
            }anchor “${chipQuote || 'anchor'}”, ${calloutAnchorCount} ${
              calloutAnchorCount === 1 ? 'branch' : 'branches'
            }`}
            title={chipTitle}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              if (calloutParentId.length === 0) return;
              runtime.focusBlock(calloutParentId, { select: true });
              runtime.selectAnchor(calloutParentId, anchorId, calloutBranchId);
            }}
          >
            <span className="nf-callout-quote-glyph" aria-hidden="true">
              {anchorKind === 'formula'
                ? 'Σ'
                : anchorKind === 'code'
                  ? '{}'
                  : anchorKind === 'image'
                    ? '▧'
                    : '“'}
            </span>
            {anchorKind === 'formula' && formulaChip?.html ? (
              <span
                className="nf-callout-quote-text nf-callout-quote-formula"
                aria-hidden="true"
                dangerouslySetInnerHTML={{ __html: formulaChip.html }}
              />
            ) : (
              <span
                className={
                  anchorKind === 'code'
                    ? 'nf-callout-quote-text nf-callout-quote-code'
                    : 'nf-callout-quote-text'
                }
              >
                {(anchorKind === 'formula' ? chipFormulaText : chipQuote) || 'anchor'}
              </span>
            )}
          </button>
          {effectiveAnchorState === 'broken' ||
          effectiveAnchorState === 'ambiguous' ||
          effectiveAnchorState === 'block-missing' ? (
            <span className="nf-callout-state" data-anchor-state={effectiveAnchorState}>
              <TriangleAlert size={10} strokeWidth={1.5} aria-hidden="true" />
              {effectiveAnchorState === 'ambiguous' ? 'Ambiguous' : 'Lost anchor'}
            </span>
          ) : null}
        </div>
      ) : null}
      {isActiveEdit ? (
        <ActiveBlockEditor
          runtime={runtime}
          blockId={blockId}
          bindings={bindings}
          editable={!readOnly && runtime.editable}
          initialPlacement={initialPlacement}
          onEditorReady={onEditorReady}
          onEditorDestroy={onEditorDestroy}
          onContentChange={onContentChange}
          onBlur={onDeactivateBlock}
        />
      ) : (
        <div
          style={{ display: 'contents' }}
          onClick={(event) => {
            if (readOnly || !runtime.editable) {
              // Read-only is not inert: a click still selects the block, but
              // never mounts an editor.
              runtime.focusBlock(blockId, { select: true, scroll: false });
              return;
            }
            const target = event.target instanceof Element ? event.target : null;
            const prose = target?.closest('.nf-block-prose') ?? null;
            if (target === null || prose === null) return;
            if (target.closest('a') !== null) return;
            // Preserve a drag-selection made directly on an inactive block so
            // selecting text and formatting it works in one gesture.
            const domSel = window.getSelection();
            if (
              domSel !== null &&
              !domSel.isCollapsed &&
              domSel.rangeCount > 0 &&
              prose.contains(domSel.anchorNode) &&
              prose.contains(domSel.focusNode)
            ) {
              const range = domSel.getRangeAt(0);
              const startRange = document.createRange();
              startRange.setStart(range.startContainer, range.startOffset);
              startRange.collapse(true);
              const endRange = document.createRange();
              endRange.setStart(range.endContainer, range.endOffset);
              endRange.collapse(true);
              const startRect = startRange.getBoundingClientRect();
              const endRect = endRange.getBoundingClientRect();
              let fromX = startRect.left;
              let fromY = startRect.top + startRect.height / 2;
              let toX = endRect.left;
              let toY = endRect.top + endRect.height / 2;
              let valid = startRect.height > 0 && endRect.height > 0;
              if (!valid) {
                const rects = Array.from(range.getClientRects()).filter(
                  (r) => r.width > 0 && r.height > 0,
                );
                if (rects.length > 0) {
                  const first = rects[0]!;
                  const last = rects[rects.length - 1]!;
                  fromX = first.left;
                  fromY = first.top + first.height / 2;
                  toX = last.right;
                  toY = last.top + last.height / 2;
                  valid = true;
                }
              }
              if (valid) {
                onActivateBlock(blockId, {
                  kind: 'rangeCoords',
                  fromX,
                  fromY,
                  toX,
                  toY,
                });
                return;
              }
            }
            const pathEl = target.closest<HTMLElement>('[data-nf-path]');
            const path = pathEl?.dataset['nfPath']
              ?.split('.')
              .map((part) => Number(part))
              .filter((part) => Number.isInteger(part) && part >= 0);
            if (event.clientX === 0 && event.clientY === 0 && path !== undefined && path.length > 0) {
              onActivateBlock(blockId, { kind: 'node', path });
              return;
            }
            onActivateBlock(blockId, {
              kind: 'coords',
              x: event.clientX,
              y: event.clientY,
              fallbackPath: path !== undefined && path.length > 0 ? path : undefined,
            });
          }}
        >
          <StaticBlockContent
            content={block.content}
            blockId={blockId}
            assets={runtime.document.assets}
            assetAvailability={runtime.assetAvailability}
            anchors={blockImageAnchors.length > 0 ? blockImageAnchors : undefined}
            branchCounts={anchorBranchCounts}
            selectedAnchorId={selectedAnchorId}
            findHighlight={staticFindHighlight}
            onActivateAnchor={handleActivateAnchor}
          />
        </div>
      )}
      {chromeRow ? (
        <div className="nf-block-chrome" data-block-chrome={blockId}>
          {anchorWarnings.length > 0 ? (
            <button
              type="button"
              className="nf-anchor-warning"
              data-anchor-warning={anchorWarnings[0]?.anchorId ?? ''}
              data-anchor-state={anchorWarnings[0]?.state ?? ''}
              aria-label={`${
                anchorWarnings[0]?.state === 'ambiguous' ? 'Ambiguous anchor' : 'Lost anchor'
              }. Open document health to repair.`}
              title={
                anchorWarnings[0] === undefined
                  ? 'Open document health'
                  : 'Open document health to repair.'
              }
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                const first = anchorWarnings[0];
                if (first === undefined) return;
                openDocumentHealth({ anchorId: first.anchorId });
              }}
            >
              <TriangleAlert size={12} strokeWidth={1.5} aria-hidden="true" />
              {anchorWarnings[0]?.state === 'ambiguous' ? 'Ambiguous anchor' : 'Lost anchor'}
            </button>
          ) : null}
          {referenceChips.seeAlso.map((chip) => (
            <button
              key={`see-${chip.branchId}`}
              type="button"
              className="nf-ref-chip nf-ref-chip-see-also"
              data-see-also-branch={chip.branchId}
              data-see-also-target={chip.blockId}
              title={`See also: ${chip.title} — ${chip.chapter}${
                chip.quote.length === 0 ? '' : ` (from “${chip.quote}”)`
              }`}
              onContextMenu={(event) => {
                event.preventDefault();
                event.stopPropagation();
                if (readOnly) return;
                bindings.openReferenceMenu(chip.branchId, {
                  x: event.clientX,
                  y: event.clientY,
                });
              }}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                focusReferenceChip(chip);
              }}
            >
              <span className="nf-ref-chip-kind">See also</span>
              {chip.quote.length === 0 ? null : (
                <span className="nf-ref-chip-quote">“{chip.quote}”</span>
              )}
              <span className="nf-ref-chip-label">{chip.title}</span>
            </button>
          ))}
          {referenceChips.referencedBy.map((chip) => (
            <button
              key={`back-${chip.branchId}`}
              type="button"
              className="nf-ref-chip nf-ref-chip-referenced-by"
              data-referenced-by-branch={chip.branchId}
              data-referenced-by-source={chip.blockId}
              title={`Referenced by: ${chip.title} — ${chip.chapter}${
                chip.quote.length === 0 ? '' : ` (from “${chip.quote}”)`
              }`}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                focusReferenceChip(chip);
              }}
            >
              <span className="nf-ref-chip-kind">Referenced by</span>
              {chip.quote.length === 0 ? null : (
                <span className="nf-ref-chip-quote">“{chip.quote}”</span>
              )}
              <span className="nf-ref-chip-label">{chip.title}</span>
            </button>
          ))}
        </div>
      ) : null}
      {readOnly ? null : (
        <>
          <button
            type="button"
            className="nf-add-edge nf-add-child"
            title="Add child"
            aria-label="Add child block"
            data-add-child={blockId}
            onClick={(event) => {
              event.stopPropagation();
              bindings.report(runtime.addChild(blockId));
            }}
          >
            <Plus size={12} strokeWidth={1.5} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="nf-add-edge nf-add-sibling"
            title="Add sibling"
            aria-label="Add sibling block"
            data-add-sibling={blockId}
            onClick={(event) => {
              event.stopPropagation();
              bindings.report(runtime.addSibling(blockId));
            }}
          >
            <Plus size={12} strokeWidth={1.5} aria-hidden="true" />
          </button>
        </>
      )}
      {childCount > 0 ? (
        <button
          type="button"
          className="nf-branch-port"
          aria-expanded={!collapsed}
          aria-label={portLabel}
          title={`${portLabel} (⌘.)`}
          data-branch-port={blockId}
          data-collapsed={collapsed}
          onClick={(event) => {
            event.stopPropagation();
            toggleCollapse();
          }}
        >
          <ChevronRight size={12} strokeWidth={1.5} className="nf-port-chevron" aria-hidden="true" />
          <span className="nf-port-dot" aria-hidden="true">
            {childCount}
          </span>
        </button>
      ) : null}
      {hasOverflow || wideFit ? (
        <button
          type="button"
          className="nf-wide-fit-toggle"
          aria-pressed={wideFit}
          aria-label={wideFit ? 'Reset block width' : 'Fit wide content'}
          title={wideFit ? 'Reset block width' : 'Fit wide content'}
          data-wide-fit-toggle={blockId}
          data-wide-fit={wideFit}
          onClick={(event) => {
            event.stopPropagation();
            if (packagePath.length > 0) {
              useShell.getState().toggleWideBlock(packagePath, blockId);
            }
          }}
        >
          {wideFit ? (
            <Minimize2 size={11} strokeWidth={1.5} aria-hidden="true" />
          ) : (
            <Maximize2 size={11} strokeWidth={1.5} aria-hidden="true" />
          )}
        </button>
      ) : null}
    </div>
  );
});

interface BlockNodeRowProps {
  runtime: DocumentRuntime;
  blockId: string;
  depth: number;
  topLevel: boolean;
  belowRow?: boolean;
  calloutDescriptor?: CalloutDescriptor;
  bindings: EditorBindings;
  readOnly: boolean;
  activeEditBlockId: string | null;
  activeEditPath: ReadonlySet<string>;
  initialPlacement: InitialCaretPlacement | null;
  belowChildIds: ReadonlySet<string>;
  selectedBlockId: string | null;
  selectedPath: ReadonlySet<string>;
  selectedAnchor: EditorAnchorSelection | null;
  selectedAnchorPath: ReadonlySet<string>;
  parentSelectedAnchor: EditorAnchorSelection | null;
  findHighlight?: ContinuousFindHighlight | null;
  onActivateAnchor?: (blockId: string, anchorId: string) => void;
  onActivateBlock: (blockId: string, placement: InitialCaretPlacement) => void;
  onDeactivateBlock?: (blockId: string, caretPos?: number) => void;
  onEditorReady: (editor: Editor) => void;
  onEditorDestroy: (editor: Editor) => void;
  onContentChange: (blockId: string, content: ContentNode) => void;
}

const BlockNodeRow = memo(function BlockNodeRow({
  runtime,
  blockId,
  depth,
  topLevel,
  belowRow = false,
  calloutDescriptor,
  bindings,
  readOnly,
  activeEditBlockId,
  activeEditPath,
  initialPlacement,
  belowChildIds,
  selectedBlockId,
  selectedPath,
  selectedAnchor,
  selectedAnchorPath,
  parentSelectedAnchor,
  findHighlight = null,
  onActivateAnchor,
  onActivateBlock,
  onDeactivateBlock,
  onEditorReady,
  onEditorDestroy,
  onContentChange,
}: BlockNodeRowProps): JSX.Element | null {
  useRuntimeBlockSnapshot(runtime, blockId);
  const document = runtime.document;
  const block = document.blocks[blockId];
  if (block === undefined) return null;

  const isCollapsed = useRuntimeBlockCollapsed(runtime, blockId);
  const index = structureIndexFor(document);
  const childCount = index
    .childIds(blockId)
    .filter((childId) => document.blocks[childId] !== undefined).length;

  const projection = projectPrimaryChildren(
    document,
    blockId,
    runtime.assetAvailability,
    runtime.anchorIndex,
  );
  const belowEntries = projection.children.filter(
    (entry) => entry.kind === 'callout' || belowChildIds.has(entry.blockId),
  );
  const rightEntries = projection.children.filter(
    (entry) => entry.kind === 'direct' && !belowChildIds.has(entry.blockId),
  );
  const hasBelowStack = belowEntries.length > 0;
  const isCallout = calloutDescriptor !== undefined;
  const className = [
    'nf-block-node',
    isCallout ? 'nf-callout-row' : '',
    !isCallout && belowRow ? 'nf-below-row' : '',
  ]
    .filter((part) => part.length > 0)
    .join(' ');

  const isSelfActiveEdit = activeEditBlockId === blockId;
  const isSelfSelected = selectedBlockId === blockId;
  const selfSelectedAnchor =
    selectedAnchor !== null && selectedAnchor.blockId === blockId ? selectedAnchor : null;

  return (
    <div
      className={className}
      data-block-id={blockId}
      {...(isCallout
        ? { 'data-callout-row': 'true', 'data-anchor-id': calloutDescriptor.anchorId }
        : {})}
      {...(!isCallout && belowRow ? { 'data-below-row': 'true' } : {})}
    >
      {isCallout ? (
        <>
          <span className="nf-callout-dot" aria-hidden="true" />
          <span className="nf-callout-leader" aria-hidden="true" />
        </>
      ) : null}
      <div
        className="nf-block-inner"
        data-collapsed={isCollapsed ? 'true' : 'false'}
        data-callouts={hasBelowStack ? 'true' : 'false'}
      >
        <div className="nf-block-inner-content">
          <BlockCard
            runtime={runtime}
            block={block}
            blockId={blockId}
            depth={depth}
            topLevel={topLevel}
            collapsed={isCollapsed}
            childCount={childCount}
            callout={isCallout}
            belowRow={belowRow}
            calloutDescriptor={calloutDescriptor}
            bindings={bindings}
            readOnly={readOnly}
            isActiveEdit={isSelfActiveEdit}
            isSelected={isSelfSelected}
            initialPlacement={isSelfActiveEdit ? initialPlacement : null}
            selectedAnchor={selfSelectedAnchor}
            parentSelectedAnchor={parentSelectedAnchor}
            findHighlight={findHighlight}
            onActivateAnchor={onActivateAnchor}
            onActivateBlock={onActivateBlock}
            onDeactivateBlock={onDeactivateBlock}
            onEditorReady={onEditorReady}
            onEditorDestroy={onEditorDestroy}
            onContentChange={onContentChange}
          />
          {!isCollapsed && hasBelowStack ? (
            <CalloutLane
              parentId={blockId}
              childCount={belowEntries.length}
              runtimeVersion={runtime.version}
            >
              {belowEntries.map((entry) => (
                <BlockNodeRow
                  key={entry.blockId}
                  runtime={runtime}
                  blockId={entry.blockId}
                  depth={depth + 1}
                  topLevel={false}
                  belowRow
                  calloutDescriptor={entry.kind === 'callout' ? entry.callout : undefined}
                  bindings={bindings}
                  readOnly={readOnly}
                  activeEditBlockId={
                    activeEditPath.has(entry.blockId) ? activeEditBlockId : null
                  }
                  activeEditPath={activeEditPath}
                  initialPlacement={
                    activeEditBlockId === entry.blockId ? initialPlacement : null
                  }
                  belowChildIds={belowChildIds}
                  selectedBlockId={selectedPath.has(entry.blockId) ? selectedBlockId : null}
                  selectedPath={selectedPath}
                  selectedAnchor={
                    selectedAnchorPath.has(entry.blockId) ? selectedAnchor : null
                  }
                  selectedAnchorPath={selectedAnchorPath}
                  parentSelectedAnchor={selfSelectedAnchor}
                  findHighlight={findHighlight}
                  onActivateAnchor={onActivateAnchor}
                  onActivateBlock={onActivateBlock}
                  onDeactivateBlock={onDeactivateBlock}
                  onEditorReady={onEditorReady}
                  onEditorDestroy={onEditorDestroy}
                  onContentChange={onContentChange}
                />
              ))}
            </CalloutLane>
          ) : null}
          {!isCollapsed && rightEntries.length > 0 ? (
            <BranchChildren parentId={blockId} hasBelowStack={hasBelowStack}>
              {rightEntries.map((entry) => (
                <BlockNodeRow
                  key={entry.blockId}
                  runtime={runtime}
                  blockId={entry.blockId}
                  depth={depth + 1}
                  topLevel={false}
                  bindings={bindings}
                  readOnly={readOnly}
                  activeEditBlockId={
                    activeEditPath.has(entry.blockId) ? activeEditBlockId : null
                  }
                  activeEditPath={activeEditPath}
                  initialPlacement={
                    activeEditBlockId === entry.blockId ? initialPlacement : null
                  }
                  belowChildIds={belowChildIds}
                  selectedBlockId={selectedPath.has(entry.blockId) ? selectedBlockId : null}
                  selectedPath={selectedPath}
                  selectedAnchor={
                    selectedAnchorPath.has(entry.blockId) ? selectedAnchor : null
                  }
                  selectedAnchorPath={selectedAnchorPath}
                  parentSelectedAnchor={null}
                  findHighlight={findHighlight}
                  onActivateAnchor={onActivateAnchor}
                  onActivateBlock={onActivateBlock}
                  onDeactivateBlock={onDeactivateBlock}
                  onEditorReady={onEditorReady}
                  onEditorDestroy={onEditorDestroy}
                  onContentChange={onContentChange}
                />
              ))}
            </BranchChildren>
          ) : null}
        </div>
      </div>
    </div>
  );
});

const EMPTY_PATH: ReadonlySet<string> = new Set();

/**
 * Pure React tree shell for Continuous mode. Renders inactive blocks via
 * `StaticBlockContent` and mounts `ActiveBlockEditor` only for `activeEditBlockId`.
 */
export function ContinuousTreeView({
  runtime,
  bindings,
  readOnly,
  activeEditBlockId,
  initialPlacement = null,
  belowChildIds,
  selectedBlockId,
  selectedAnchor,
  multiSelectedIds = EMPTY_MULTI_SELECT,
  onToggleMultiSelect,
  focusChapterId = null,
  scrollContainerRef,
  onVisibleRangeChange,
  onMeasureBlockWidths,
  findHighlight = null,
  onActivateAnchor,
  onActivateBlock,
  onDeactivateBlock,
  onEditorReady,
  onEditorDestroy,
  onContentChange,
  onClearChapterFocus,
}: ContinuousTreeViewProps): JSX.Element {
  const canAuthor = chapterAuthoringEnabled(runtime, readOnly);
  const totalBlockCount = Object.keys(runtime.document.blocks).length;
  const virtualize =
    totalBlockCount > VIRTUALIZE_BLOCK_THRESHOLD && scrollContainerRef !== undefined;

  // Keep the Continuous canvas at least as wide as the widest top-level subtree
  // rendered so far under the current view settings, so virtualizing a wide
  // branch out of the viewport never shrinks the canvas or snaps scrollLeft.
  const continuousSettings = useSettingsStore((state) => state.app.continuous);
  const continuousSettingsKey = JSON.stringify(continuousSettings);
  const blockWidthsRef = useRef<Map<string, number>>(new Map());
  const [canvasMinWidth, setCanvasMinWidth] = useState(0);

  useEffect(() => {
    blockWidthsRef.current.clear();
    setCanvasMinWidth(0);
  }, [runtime.document.id, continuousSettingsKey]);

  useEffect(() => {
    const widths = blockWidthsRef.current;
    let pruned = false;
    for (const id of widths.keys()) {
      if (runtime.document.blocks[id] === undefined) {
        widths.delete(id);
        pruned = true;
      }
    }
    if (!pruned) return;
    let max = 0;
    for (const value of widths.values()) {
      if (value > max) max = value;
    }
    setCanvasMinWidth((prev) => (Math.abs(max - prev) >= 2 ? max : prev));
  }, [runtime.document.blocks]);

  const handleMeasureBlockWidths = useCallback(
    (updates: ReadonlyArray<readonly [string, number]>) => {
      const widths = blockWidthsRef.current;
      let changed = false;
      for (const [id, width] of updates) {
        if (Math.abs((widths.get(id) ?? 0) - width) >= 2) {
          widths.set(id, width);
          changed = true;
        }
      }
      if (!changed) return;
      let max = 0;
      for (const value of widths.values()) {
        if (value > max) max = value;
      }
      setCanvasMinWidth((prev) => (Math.abs(max - prev) >= 2 ? max : prev));
    },
    [],
  );

  const activeEditPath = useMemo<ReadonlySet<string>>(
    () =>
      activeEditBlockId === null
        ? EMPTY_PATH
        : new Set(ancestorPath(runtime.document, activeEditBlockId)),
    [runtime.document, activeEditBlockId],
  );

  const selectedPath = useMemo<ReadonlySet<string>>(
    () =>
      selectedBlockId === null
        ? EMPTY_PATH
        : new Set(ancestorPath(runtime.document, selectedBlockId)),
    [runtime.document, selectedBlockId],
  );

  const selectedAnchorPath = useMemo<ReadonlySet<string>>(
    () =>
      selectedAnchor === null
        ? EMPTY_PATH
        : new Set(ancestorPath(runtime.document, selectedAnchor.blockId)),
    [runtime.document, selectedAnchor],
  );

  const findCurrentBlockId = findHighlight?.currentBlockId ?? null;
  const findCurrentPath = useMemo<ReadonlySet<string>>(
    () =>
      findCurrentBlockId === null
        ? EMPTY_PATH
        : new Set(ancestorPath(runtime.document, findCurrentBlockId)),
    [runtime.document, findCurrentBlockId],
  );

  const multiSelectValue = useMemo<MultiSelectContextValue>(
    () => ({ ids: multiSelectedIds, onToggle: onToggleMultiSelect }),
    [multiSelectedIds, onToggleMultiSelect],
  );

  const estimatedChapterTops = useMemo(() => {
    const tops: number[] = [];
    let offset = 0;
    for (const chapter of runtime.document.chapters) {
      tops.push(offset);
      const rows = runtime.isChapterCollapsed(chapter.id)
        ? 0
        : chapter.topLevelBlockIds.length;
      offset += 64 + rows * DEFAULT_VIRTUAL_ROW_HEIGHT_PX;
    }
    return tops;
  }, [runtime, runtime.document.chapters]);

  return (
    <MultiSelectContext.Provider value={multiSelectValue}>
      <div
        className="nf-prosemirror nf-continuous-tree"
        data-continuous-tree="true"
        role="textbox"
        aria-multiline="true"
        aria-label={readOnly ? 'Document body, read mode' : 'Document body'}
        aria-readonly={readOnly ? 'true' : undefined}
        style={virtualize && canvasMinWidth > 0 ? { minWidth: canvasMinWidth } : undefined}
      >
        {runtime.document.chapters.map((chapter, index) => (
          <ChapterSection
            key={chapter.id}
            chapter={chapter}
            runtime={runtime}
            bindings={bindings}
            readOnly={readOnly}
            canAuthor={canAuthor}
            focusRequested={focusChapterId === chapter.id}
            collapsed={runtime.isChapterCollapsed(chapter.id)}
            virtualize={virtualize}
            estimatedChapterTop={estimatedChapterTops[index] ?? 0}
            scrollContainerRef={scrollContainerRef}
            onVisibleRangeChange={onVisibleRangeChange}
            onMeasureBlockWidths={handleMeasureBlockWidths}
            activeEditBlockId={activeEditBlockId}
            activeEditPath={activeEditPath}
            initialPlacement={initialPlacement}
            belowChildIds={belowChildIds}
            selectedBlockId={selectedBlockId}
            selectedPath={selectedPath}
            selectedAnchor={selectedAnchor}
            selectedAnchorPath={selectedAnchorPath}
            findHighlight={findHighlight}
            findCurrentPath={findCurrentPath}
            onActivateAnchor={onActivateAnchor}
            onActivateBlock={onActivateBlock}
            onDeactivateBlock={onDeactivateBlock}
            onEditorReady={onEditorReady}
            onEditorDestroy={onEditorDestroy}
            onContentChange={onContentChange}
            onClearChapterFocus={onClearChapterFocus}
          />
        ))}
      </div>
    </MultiSelectContext.Provider>
  );
}
