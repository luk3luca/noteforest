/**
 * Renderer selectors over the canonical block tree (primary branches).
 *
 * Structural traversal delegates to `@noteforest/core` (`structure.ts`) so the
 * sidebar, editor adapter, and keyboard navigation cannot drift from the
 * command layer. This module keeps only the renderer-facing projections
 * (chapter trees, titles, collapse-aware order, edge descriptors).
 */

import type {
  AnchorIndex,
  AnchorState,
  Branch,
  BranchRole,
  ContentBlock,
  ContentNode,
  Document,
} from '@noteforest/core';
import type { EdgePlacement as LayoutEdgePlacement } from '@noteforest/layout';
import {
  contentBlockTitle,
  type ContentNode as LayoutContentNode,
} from '@noteforest/layout';
import {
  sortedBranches,
} from '@noteforest/core';
import { structureIndexFor } from './structure-cache';

/** Direct primary children in branch order (cached adjacency). */
export function directChildBranches(document: Document, parentBlockId: string): Branch[] {
  return [...structureIndexFor(document).directChildren(parentBlockId)];
}

/** Anchored primary children in anchor content order (cached adjacency). */
export function anchoredChildBranches(document: Document, parentBlockId: string): Branch[] {
  return [...structureIndexFor(document).anchoredChildren(parentBlockId)];
}

/** Every primary child (anchored first, then direct) in outline order. */
export function directChildIds(document: Document, parentBlockId: string): string[] {
  return [...structureIndexFor(document).childIds(parentBlockId)];
}

export interface BlockNode {
  id: string;
  depth: number;
  topLevel: boolean;
  /** Incoming primary branch; null for a chapter root. */
  branchId: string | null;
  /** Anchor ID when the incoming primary branch starts at an anchor. */
  anchorId: string | null;
  children: BlockNode[];
}

export interface ChapterNode {
  id: string;
  title: string;
  blocks: BlockNode[];
}

/** Primary incoming branch (anchored sources included for M3 compatibility). */
export function incomingBranch(document: Document, blockId: string): Branch | undefined {
  return structureIndexFor(document).primaryParent(blockId);
}

/**
 * Outgoing reference branches from a block or any of its anchors. References
 * are associative: they never contribute outline rows, child groups, or
 * layout input (spec §7.7). Sorted by reference order, then branch ID.
 */
export function outgoingReferenceBranches(document: Document, blockId: string): Branch[] {
  return structureIndexFor(document)
    .outgoingReferences(blockId)
    .filter((branch) => document.blocks[branch.targetBlockId] !== undefined);
}

/** Incoming reference branches targeting a block; sorted by reference order. */
export function incomingReferenceBranches(document: Document, blockId: string): Branch[] {
  return structureIndexFor(document)
    .incomingReferences(blockId)
    .filter((branch) => document.blocks[branch.source.blockId] !== undefined);
}

export interface ExternalReferenceParent {
  branchId: string;
  sourceBlockId: string;
  sourceTitle: string;
  chapterId: string | null;
  chapterTitle: string;
  role: BranchRole;
  targetBlockId: string;
  targetTitle: string;
  anchorId?: string;
  label?: string;
}

function chapterTitleOfBlock(document: Document, blockId: string): {
  chapterId: string | null;
  chapterTitle: string;
} {
  const chapterId = chapterIdOf(document, blockId);
  if (chapterId === null) return { chapterId: null, chapterTitle: 'No chapter' };
  const chapter = document.chapters.find((candidate) => candidate.id === chapterId);
  return {
    chapterId,
    chapterTitle: chapter?.title?.trim() || 'Untitled chapter',
  };
}

/**
 * Reference edges whose source stays outside the deletion but whose target is
 * the deleted block (promote) or any block in its primary subtree
 * (delete-subtree). Primary edges and references sourced inside the deletion
 * are intentionally excluded: the confirmation lists external parents only.
 */
export function externalReferenceParents(
  document: Document,
  blockId: string,
  mode: 'promote' | 'delete-subtree',
): ExternalReferenceParent[] {
  const deleted = new Set(mode === 'delete-subtree' ? subtreeIds(document, blockId) : [blockId]);
  return Object.values(document.branches)
    .filter(
      (branch) =>
        branch.role === 'reference' &&
        deleted.has(branch.targetBlockId) &&
        !deleted.has(branch.source.blockId) &&
        document.blocks[branch.source.blockId] !== undefined,
    )
    .sort((left, right) => {
      const leftChapter = chapterTitleOfBlock(document, left.source.blockId).chapterTitle;
      const rightChapter = chapterTitleOfBlock(document, right.source.blockId).chapterTitle;
      const chapter = leftChapter < rightChapter ? -1 : leftChapter > rightChapter ? 1 : 0;
      if (chapter !== 0) return chapter;
      const leftSource = blockTitle(document.blocks[left.source.blockId]);
      const rightSource = blockTitle(document.blocks[right.source.blockId]);
      const source = leftSource < rightSource ? -1 : leftSource > rightSource ? 1 : 0;
      if (source !== 0) return source;
      const leftTarget = blockTitle(document.blocks[left.targetBlockId]);
      const rightTarget = blockTitle(document.blocks[right.targetBlockId]);
      const target = leftTarget < rightTarget ? -1 : leftTarget > rightTarget ? 1 : 0;
      if (target !== 0) return target;
      const order = left.order < right.order ? -1 : left.order > right.order ? 1 : 0;
      if (order !== 0) return order;
      return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
    })
    .map((branch) => {
      const chapter = chapterTitleOfBlock(document, branch.source.blockId);
      return {
        branchId: branch.id,
        sourceBlockId: branch.source.blockId,
        sourceTitle: blockTitle(document.blocks[branch.source.blockId]),
        chapterId: chapter.chapterId,
        chapterTitle: chapter.chapterTitle,
        role: branch.role,
        targetBlockId: branch.targetBlockId,
        targetTitle: blockTitle(document.blocks[branch.targetBlockId]),
        ...(branch.source.anchorId === undefined ? {} : { anchorId: branch.source.anchorId }),
        ...(branch.label === undefined ? {} : { label: branch.label }),
      };
    });
}

/**
 * A block delete needs the confirmation dialog when it has descendants or
 * incoming reference edges from outside the deletion. A leaf block with no
 * external references keeps the fast path (delete with one undo step and no
 * confirmation); a leaf with references must disclose them first (S3-8).
 */
export function deleteNeedsConfirmation(document: Document, blockId: string): boolean {
  if (directChildIds(document, blockId).length > 0) return true;
  return externalReferenceParents(document, blockId, 'promote').length > 0;
}

export interface ReferenceEdgePair {
  id: string;
  sourceId: string;
  targetId: string;
  anchorId?: string;
  label?: string;
}

/**
 * Reference edges for the SVG overlay. The renderer draws one dashed edge per
 * reference branch when both endpoint cards are visible; layout/pagination,
 * the primary edge list, and the outline never read this projection.
 */
export function referenceEdgePairs(document: Document): ReferenceEdgePair[] {
  return sortedBranches(
    Object.values(document.branches).filter(
      (branch) =>
        branch.role === 'reference' &&
        document.blocks[branch.source.blockId] !== undefined &&
        document.blocks[branch.targetBlockId] !== undefined,
    ),
  ).map((branch) => ({
    id: branch.id,
    sourceId: branch.source.blockId,
    targetId: branch.targetBlockId,
    ...(branch.source.anchorId === undefined ? {} : { anchorId: branch.source.anchorId }),
    ...(branch.label === undefined ? {} : { label: branch.label }),
  }));
}

export function parentIdOf(document: Document, blockId: string): string | null {
  return structureIndexFor(document).primaryParent(blockId)?.source.blockId ?? null;
}

export function subtreeIds(document: Document, blockId: string): string[] {
  return structureIndexFor(document).subtreeIds(blockId);
}

export function chapterIdOf(document: Document, blockId: string): string | null {
  return structureIndexFor(document).chapterIdFor(blockId);
}

function buildBlocks(
  document: Document,
  ids: readonly string[],
  depth: number,
  seen: Set<string>,
): BlockNode[] {
  const index = structureIndexFor(document);
  const nodes: BlockNode[] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    if (document.blocks[id] === undefined) continue;
    seen.add(id);
    const incoming = index.primaryParent(id);
    nodes.push({
      id,
      depth,
      topLevel: depth === 0,
      branchId: incoming?.id ?? null,
      anchorId: incoming?.source.anchorId ?? null,
      children: buildBlocks(document, index.childIds(id), depth + 1, seen),
    });
  }
  return nodes;
}

export function buildChapterTrees(document: Document): ChapterNode[] {
  const seen = new Set<string>();
  return document.chapters.map((chapter) => ({
    id: chapter.id,
    title: chapter.title ?? 'Untitled chapter',
    blocks: buildBlocks(document, chapter.topLevelBlockIds, 0, seen),
  }));
}

/** Depth-first block order; the canonical reading order. */
export function flattenBlocks(document: Document): string[] {
  const index = structureIndexFor(document);
  const result: string[] = [];
  const seen = new Set<string>();
  const walk = (ids: readonly string[]): void => {
    for (const id of ids) {
      if (seen.has(id)) continue;
      seen.add(id);
      result.push(id);
      walk(index.childIds(id));
    }
  };
  for (const chapter of document.chapters) walk(chapter.topLevelBlockIds);
  return result;
}

/** Root → … → block (inclusive). */
export function ancestorPath(document: Document, blockId: string): string[] {
  const index = structureIndexFor(document);
  const path: string[] = [];
  const seen = new Set<string>();
  let current: string | null = blockId;
  while (current !== null && !seen.has(current)) {
    seen.add(current);
    path.unshift(current);
    current = index.primaryParent(current)?.source.blockId ?? null;
  }
  return path;
}

export function siblingIds(document: Document, blockId: string): string[] {
  const index = structureIndexFor(document);
  const parent = index.primaryParent(blockId);
  if (parent !== undefined) return [...index.childIds(parent.source.blockId)];
  for (const chapter of document.chapters) {
    if (chapter.topLevelBlockIds.includes(blockId)) return [...chapter.topLevelBlockIds];
  }
  return [];
}

export function collectText(node: ContentNode, parts: string[] = []): string[] {
  if (typeof node.text === 'string' && node.text.length > 0) parts.push(node.text);
  for (const child of node.children ?? []) collectText(child, parts);
  return parts;
}

export function blockPlainText(block: ContentBlock | undefined): string {
  if (block === undefined) return '';
  return collectText(block.content).join(' ').replace(/\s+/g, ' ').trim();
}

const MAX_ANCHOR_QUOTE = 64;

function truncated(value: string): string {
  const clean = value.replace(/\s+/g, ' ').trim();
  return clean.length > MAX_ANCHOR_QUOTE ? `${clean.slice(0, MAX_ANCHOR_QUOTE - 1)}…` : clean;
}

function selectorString(selector: unknown, key: string): string {
  if (typeof selector !== 'object' || selector === null || Array.isArray(selector)) return '';
  const value = (selector as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : '';
}

/** Display quote for an anchor: stored quote first, then the selector fields. */
export function anchorQuote(document: Document, anchorId: string): string {
  const anchor = document.anchors[anchorId];
  if (anchor === undefined) return '';
  const stored = typeof anchor.quote === 'string' ? anchor.quote : '';
  if (stored.length > 0) return truncated(stored);
  for (const key of ['quote', 'latex', 'label']) {
    const value = selectorString(anchor.selector, key);
    if (value.length > 0) return truncated(value);
  }
  return '';
}

/**
 * One anchor's state from the session index. Missing records keep the resolver's
 * `anchor-missing` reading (broken); no surface resolves on its own.
 */
export function anchorState(anchorIndex: AnchorIndex, anchorId: string): AnchorState {
  return anchorIndex.entry(anchorId)?.state ?? 'broken';
}

export function anchorIsWarning(state: AnchorState): boolean {
  return state === 'broken' || state === 'ambiguous' || state === 'block-missing';
}

/**
 * Anchors with at least one live outgoing branch, of any role. The anchor
 * record and its text binding survive when every branch is deleted; this set
 * is the renderer's idle test so a stale marker never outlives its branch.
 */
export function linkedAnchorIds(document: Document): Set<string> {
  return new Set(structureIndexFor(document).linkedAnchorIds());
}

export function blockTitle(block: ContentBlock | undefined): string {
  if (block === undefined) return 'Untitled block';
  // One title helper for the sidebar, palette, Page chrome, and print (M4c2
  // R3): the renderer delegates to the shared layout function instead of
  // keeping a diverging copy. `border` is irrelevant to the title and core also
  // has a `strong` value the layout subset does not model, so it is omitted.
  return contentBlockTitle({
    id: block.id,
    content: block.content as unknown as LayoutContentNode,
    ...(typeof block.label === 'string' ? { label: block.label } : {}),
  });
}

export function countWords(document: Document): number {
  let words = 0;
  for (const block of Object.values(document.blocks)) {
    const text = blockPlainText(block);
    if (text.length === 0) continue;
    words += text.split(/\s+/).filter((word) => word.length > 0).length;
  }
  return words;
}

export function blockCount(document: Document): number {
  return Object.keys(document.blocks).length;
}

/** Visible ids honoring per-document block and chapter collapse state. */
export function visibleBlockIds(
  document: Document,
  collapsed: ReadonlySet<string>,
  collapsedChapters?: ReadonlySet<string>,
): string[] {
  const index = structureIndexFor(document);
  const result: string[] = [];
  const seen = new Set<string>();
  const walk = (ids: readonly string[]): void => {
    for (const id of ids) {
      if (seen.has(id)) continue;
      seen.add(id);
      result.push(id);
      if (!collapsed.has(id)) walk(index.childIds(id));
    }
  };
  for (const chapter of document.chapters) {
    if (collapsedChapters?.has(chapter.id) === true) continue;
    walk(chapter.topLevelBlockIds);
  }
  return result;
}

export type EdgeKind = 'callout' | 'direct';
/**
 * One definition for Continuous and Page/PDF: the layout package's
 * `EdgePlacement`. This alias keeps Page/PDF from growing a second topology.
 */
export type EdgePlacement = LayoutEdgePlacement;

export interface EdgePair {
  id: string;
  parentId: string;
  childId: string;
  index: number;
  count: number;
  kind: EdgeKind;
  placement: EdgePlacement;
  anchorId?: string;
}

export function edgePairs(
  document: Document,
  collapsed: ReadonlySet<string>,
  belowChildIds: ReadonlySet<string> = new Set(),
): EdgePair[] {
  const index = structureIndexFor(document);
  const edges: EdgePair[] = [];
  const walk = (parentId: string): void => {
    if (collapsed.has(parentId)) return;
    // Outline order (D3): anchored primary children first, then direct ones.
    // The editor projects the anchored group and any wrapped direct children
    // into the below stack; unanchored children that fit stay right.
    const branches = index.childBranches(parentId);
    for (const [indexInGroup, branch] of branches.entries()) {
      const anchorId = branch.source.anchorId;
      const kind: EdgeKind = anchorId === undefined ? 'direct' : 'callout';
      edges.push({
        id: branch.id,
        parentId,
        childId: branch.targetBlockId,
        index: indexInGroup,
        count: branches.length,
        kind,
        placement:
          kind === 'callout' || belowChildIds.has(branch.targetBlockId) ? 'below' : 'right',
        ...(anchorId === undefined ? {} : { anchorId }),
      });
      walk(branch.targetBlockId);
    }
  };
  for (const chapter of document.chapters) {
    for (const rootId of chapter.topLevelBlockIds) {
      if (document.blocks[rootId] !== undefined) walk(rootId);
    }
  }
  return edges;
}

/** All block IDs reachable inside one chapter (top-level + descendants). */
export function chapterBlockIds(document: Document, chapterId: string): string[] {
  const chapter = document.chapters.find((c) => c.id === chapterId);
  if (chapter === undefined) return [];
  const index = structureIndexFor(document);
  const out: string[] = [];
  const seen = new Set<string>();
  const walk = (blockId: string): void => {
    if (seen.has(blockId) || document.blocks[blockId] === undefined) return;
    seen.add(blockId);
    out.push(blockId);
    for (const childId of index.childIds(blockId)) walk(childId);
  };
  for (const rootId of chapter.topLevelBlockIds) walk(rootId);
  return out;
}

/** Total block count and word count for one chapter (including descendants). */
export function chapterStats(
  document: Document,
  chapterId: string,
): { blocks: number; words: number } {
  const ids = chapterBlockIds(document, chapterId);
  let words = 0;
  for (const id of ids) {
    const text = blockPlainText(document.blocks[id]);
    if (text.length > 0) words += text.split(/\s+/).length;
  }
  return { blocks: ids.length, words };
}
