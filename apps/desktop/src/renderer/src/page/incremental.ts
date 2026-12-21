/**
 * Incremental per-chapter Page model computation.
 *
 * Every chapter in NoteForest starts at `cursorY = 0` in layout and on a fresh
 * page in the paginator, with continuations scoped strictly inside a single
 * block. Unchanged chapters can therefore reuse their measured layout and
 * derived pages verbatim, shifting only page numbers and chapter indices by
 * the cumulative delta of preceding chapters.
 *
 * Parity invariant: for any valid document, `computePageModelIncremental` must
 * produce the exact same pages, fragments, continuations, edges, anchors, and
 * defects as a full `computePageModel` run. Any structural anomaly (such as a
 * duplicate primary block shared across chapters or orphan blocks) falls back
 * to a full compute.
 */

import type {
  AnchorRecord,
  AnchorResolutionView,
  BranchRecord,
  ChapterLayout,
  CodeFontId,
  ContentBlock,
  ContentNode,
  ContinuousLayout,
  DerivedPage,
  LayoutBlock,
  LayoutDefect,
  MeasurementPort,
  NoteDocument,
  PageFragment,
  PageSettings,
} from '@noteforest/layout';
import {
  DEFAULT_CODE_FONT,
  layoutDocument,
  pageLayoutOptions,
  pageSettingsFingerprint,
  paginate,
} from '@noteforest/layout';
import { pageSetupOf } from './adapter';
import { computePageModel, type PageModelData } from './model';

export interface CachedChapterModel {
  readonly fingerprint: string;
  readonly chapterLayout: ChapterLayout;
  readonly blocks: readonly LayoutBlock[];
  readonly anchors: ContinuousLayout['anchors'];
  readonly edges: ContinuousLayout['edges'];
  readonly anchorGeometryFallbacks: readonly string[];
  /** Local 1-based pages for this chapter alone. */
  readonly pages: readonly DerivedPage[];
  readonly defects: readonly LayoutDefect[];
  readonly manualBreakWarnings: readonly LayoutDefect[];
}

export type ChapterModelCache = Map<string, CachedChapterModel>;

export interface ChapterSlice {
  readonly chapterId: string;
  readonly fingerprint: string;
  readonly blockIds: readonly string[];
  readonly blocks: readonly ContentBlock[];
  readonly singleChapterDoc: NoteDocument;
  readonly manualBreakIds: readonly string[];
  readonly cached: CachedChapterModel | null;
}

export interface IncrementalChapterPlan {
  readonly canUseIncremental: boolean;
  readonly slices: readonly ChapterSlice[];
  /** Only blocks belonging to chapters that missed the cache. */
  readonly dirtyBlocks: readonly ContentBlock[];
}

function collectImageAssetIds(node: ContentNode, out: Set<string>): void {
  if (node.type === 'image') {
    const id = node.attrs?.['assetId'];
    if (typeof id === 'string' && id.length > 0) out.add(id);
  }
  for (const child of node.children ?? []) {
    collectImageAssetIds(child, out);
  }
}

function buildPrimaryChildrenIndex(
  document: NoteDocument,
): Map<string, BranchRecord[]> {
  const map = new Map<string, BranchRecord[]>();
  for (const branch of Object.values(document.branches)) {
    if (branch.role === 'reference') continue;
    const list = map.get(branch.source.blockId) ?? [];
    list.push(branch);
    map.set(branch.source.blockId, list);
  }
  for (const list of map.values()) {
    list.sort((a, b) =>
      (a.order ?? '').localeCompare(b.order ?? '') || a.id.localeCompare(b.id),
    );
  }
  return map;
}

function collectChapterBlockIds(
  document: NoteDocument,
  topLevelIds: readonly string[],
  childrenByParent: ReadonlyMap<string, readonly BranchRecord[]>,
): string[] {
  const result: string[] = [];
  const visited = new Set<string>();
  const walk = (blockId: string): void => {
    if (visited.has(blockId) || document.blocks[blockId] === undefined) return;
    visited.add(blockId);
    result.push(blockId);
    const children = childrenByParent.get(blockId);
    if (children === undefined) return;
    for (const branch of children) {
      walk(branch.targetBlockId);
    }
  };
  for (const id of topLevelIds) walk(id);
  return result;
}

function computeChapterFingerprint(input: {
  chapterId: string;
  title: string;
  topLevelBlockIds: readonly string[];
  blocks: readonly ContentBlock[];
  branches: readonly BranchRecord[];
  anchors: readonly AnchorRecord[];
  manualBreakIds: readonly string[];
  assetUrls: Readonly<Record<string, string>>;
  anchorView?: AnchorResolutionView;
}): string {
  const assetIds = new Set<string>();
  const blockEntries = input.blocks.map((block) => {
    collectImageAssetIds(block.content, assetIds);
    const resolvedAnchors = input.anchorView?.byBlock[block.id]?.map((entry) => ({
      id: entry.anchorId,
      state: entry.state,
    }));
    return {
      id: block.id,
      label: block.label ?? null,
      border: block.border ?? null,
      content: block.content,
      resolvedAnchors: resolvedAnchors ?? null,
    };
  });
  const sortedAssetEntries = [...assetIds]
    .sort()
    .map((id) => [id, input.assetUrls[id] ?? null]);
  return JSON.stringify({
    id: input.chapterId,
    title: input.title,
    top: input.topLevelBlockIds,
    blocks: blockEntries,
    branches: input.branches,
    anchors: input.anchors,
    breaks: input.manualBreakIds,
    assets: sortedAssetEntries,
  });
}

/**
 * Partition `document` into independent chapter slices and match each against
 * `previousCache`. Returns `canUseIncremental: false` if any block is shared
 * across chapters (corrupt/duplicate-primary document) or orphaned so the
 * caller falls back to a full `computePageModel` run.
 */
export function planIncrementalChapters(
  document: NoteDocument,
  settings: PageSettings,
  anchorView: AnchorResolutionView | undefined,
  assetUrls: Readonly<Record<string, string>>,
  previousCache: ChapterModelCache | null,
): IncrementalChapterPlan {
  if (document.chapters.length === 0) {
    return { canUseIncremental: false, slices: [], dirtyBlocks: Object.values(document.blocks) };
  }

  const childrenByParent = buildPrimaryChildrenIndex(document);
  const manualBreakSet = new Set(settings.manualBreakBeforeBlockIds);
  const seenGlobal = new Set<string>();
  const slices: ChapterSlice[] = [];
  const dirtyBlocks: ContentBlock[] = [];

  for (const chapter of document.chapters) {
    const blockIds = collectChapterBlockIds(
      document,
      chapter.topLevelBlockIds,
      childrenByParent,
    );
    const blockIdSet = new Set(blockIds);
    for (const id of blockIds) {
      if (seenGlobal.has(id)) {
        return {
          canUseIncremental: false,
          slices: [],
          dirtyBlocks: Object.values(document.blocks),
        };
      }
      seenGlobal.add(id);
    }

    const blocks: ContentBlock[] = [];
    const blocksRecord: Record<string, ContentBlock> = {};
    for (const id of blockIds) {
      const block = document.blocks[id];
      if (block !== undefined) {
        blocks.push(block);
        blocksRecord[id] = block;
      }
    }

    const chapterBranches: BranchRecord[] = [];
    const branchesRecord: Record<string, BranchRecord> = {};
    for (const branch of Object.values(document.branches)) {
      if (branch.role === 'reference') continue;
      if (
        blockIdSet.has(branch.source.blockId) ||
        blockIdSet.has(branch.targetBlockId)
      ) {
        chapterBranches.push(branch);
        branchesRecord[branch.id] = branch;
      }
    }
    chapterBranches.sort((a, b) => a.id.localeCompare(b.id));

    const chapterAnchors: AnchorRecord[] = [];
    const anchorsRecord: Record<string, AnchorRecord> = {};
    for (const anchor of Object.values(document.anchors)) {
      if (blockIdSet.has(anchor.blockId)) {
        chapterAnchors.push(anchor);
        anchorsRecord[anchor.id] = anchor;
      }
    }
    chapterAnchors.sort((a, b) => a.id.localeCompare(b.id));

    const manualBreakIds = blockIds.filter((id) => manualBreakSet.has(id));
    const fingerprint = computeChapterFingerprint({
      chapterId: chapter.id,
      title: chapter.title,
      topLevelBlockIds: chapter.topLevelBlockIds,
      blocks,
      branches: chapterBranches,
      anchors: chapterAnchors,
      manualBreakIds,
      assetUrls,
      anchorView,
    });

    const cachedEntry = previousCache?.get(chapter.id) ?? null;
    const hit = cachedEntry !== null && cachedEntry.fingerprint === fingerprint ? cachedEntry : null;

    const singleChapterDoc: NoteDocument = {
      schemaVersion: document.schemaVersion,
      id: document.id,
      ...(document.revision === undefined ? {} : { revision: document.revision }),
      title: document.title,
      chapters: [chapter],
      blocks: blocksRecord,
      branches: branchesRecord,
      anchors: anchorsRecord,
      assets: document.assets,
    };

    slices.push({
      chapterId: chapter.id,
      fingerprint,
      blockIds,
      blocks,
      singleChapterDoc,
      manualBreakIds,
      cached: hit,
    });
    if (hit === null) {
      dirtyBlocks.push(...blocks);
    }
  }

  if (seenGlobal.size !== Object.keys(document.blocks).length) {
    return {
      canUseIncremental: false,
      slices: [],
      dirtyBlocks: Object.values(document.blocks),
    };
  }

  return { canUseIncremental: true, slices, dirtyBlocks };
}

function shiftFragment(fragment: PageFragment, offset: number): PageFragment {
  if (offset === 0) return fragment;
  return {
    ...fragment,
    continuesToPage:
      fragment.continuesToPage === null ? null : fragment.continuesToPage + offset,
    continuedFromPage:
      fragment.continuedFromPage === null ? null : fragment.continuedFromPage + offset,
  };
}

function shiftPage(page: DerivedPage, offset: number, chapterIndex: number): DerivedPage {
  if (offset === 0 && page.chapterIndex === chapterIndex) return page;
  return {
    ...page,
    pageNumber: page.pageNumber + offset,
    chapterIndex,
    fragments: page.fragments.map((fragment) => shiftFragment(fragment, offset)),
    continuationOut: page.continuationOut.map((item) => ({
      ...item,
      fromPage: item.fromPage + offset,
      toPage: item.toPage + offset,
    })),
    continuationIn: page.continuationIn.map((item) => ({
      ...item,
      fromPage: item.fromPage + offset,
      toPage: item.toPage + offset,
    })),
  };
}

function shiftDefect(defect: LayoutDefect, offset: number): LayoutDefect {
  if (offset === 0 || defect.pageNumber === undefined) return defect;
  return {
    ...defect,
    pageNumber: defect.pageNumber + offset,
  };
}

export interface IncrementalPageModelResult {
  readonly model: PageModelData;
  readonly chapterCache: ChapterModelCache;
  readonly reusedChapters: number;
  readonly recomputedChapters: number;
}

/**
 * Compute the derived Page model incrementally per chapter.
 * Unchanged chapters reuse their cached layout and pages; dirty chapters are
 * laid out and paginated independently and merged with shifted page numbers.
 */
export function computePageModelIncremental(
  document: NoteDocument,
  port: MeasurementPort,
  settings: PageSettings,
  codeFont: CodeFontId = DEFAULT_CODE_FONT,
  anchorView: AnchorResolutionView | undefined,
  assetUrls: Readonly<Record<string, string>>,
  previousCache: ChapterModelCache | null,
  precomputedPlan?: IncrementalChapterPlan,
): IncrementalPageModelResult {
  const plan =
    precomputedPlan ??
    planIncrementalChapters(document, settings, anchorView, assetUrls, previousCache);

  if (!plan.canUseIncremental) {
    const model = computePageModel(document, port, settings, codeFont, anchorView);
    return {
      model,
      chapterCache: new Map(),
      reusedChapters: 0,
      recomputedChapters: document.chapters.length,
    };
  }

  const options = pageLayoutOptions(settings.theme);
  const setup = pageSetupOf(settings);
  const nextCache: ChapterModelCache = new Map();

  const mergedChapters: ChapterLayout[] = [];
  const mergedBlocks: LayoutBlock[] = [];
  const mergedBlockById: Record<string, LayoutBlock> = {};
  const mergedAnchors: ContinuousLayout['anchors'] = [];
  const mergedEdges: ContinuousLayout['edges'] = [];
  const mergedAnchorFallbacks: string[] = [];
  const mergedPages: DerivedPage[] = [];
  const mergedDefects: LayoutDefect[] = [];
  const mergedWarnings: LayoutDefect[] = [];

  let totalMeasurementCalls = 0;
  let reusedChapters = 0;
  let recomputedChapters = 0;
  let pageOffset = 0;
  let geometry: ContinuousLayout['geometry'] | null = null;
  let resolvedLayoutOptions: ContinuousLayout['layoutOptions'] | undefined;

  for (let chapterIndex = 0; chapterIndex < plan.slices.length; chapterIndex += 1) {
    const slice = plan.slices[chapterIndex]!;
    let entry: CachedChapterModel;

    if (slice.cached !== null) {
      entry = slice.cached;
      reusedChapters += 1;
    } else {
      const chLayout = layoutDocument(
        slice.singleChapterDoc,
        port,
        options,
        setup,
        anchorView,
      );
      const chPaginated = paginate(chLayout, slice.singleChapterDoc, {
        manualBreakBeforeBlockIds: [...slice.manualBreakIds],
      });
      totalMeasurementCalls += chLayout.measurementCalls;
      geometry = chLayout.geometry;
      resolvedLayoutOptions = chLayout.layoutOptions;

      const chapterLayout: ChapterLayout = chLayout.chapters[0] ?? {
        id: slice.chapterId,
        title: slice.singleChapterDoc.chapters[0]?.title ?? '',
        index: chapterIndex,
        topLevelBlockIds: slice.singleChapterDoc.chapters[0]?.topLevelBlockIds ?? [],
        height: 0,
      };
      entry = {
        fingerprint: slice.fingerprint,
        chapterLayout,
        blocks: chLayout.blocks,
        anchors: chLayout.anchors,
        edges: chLayout.edges,
        anchorGeometryFallbacks: chLayout.anchorGeometryFallbacks,
        pages: chPaginated.pages,
        defects: chPaginated.defects,
        manualBreakWarnings: chPaginated.manualBreakWarnings,
      };
      recomputedChapters += 1;
    }

    nextCache.set(slice.chapterId, entry);
    mergedChapters.push({ ...entry.chapterLayout, index: chapterIndex });
    for (const block of entry.blocks) {
      mergedBlocks.push(block);
      mergedBlockById[block.blockId] = block;
    }
    mergedAnchors.push(...entry.anchors);
    mergedEdges.push(...entry.edges);
    mergedAnchorFallbacks.push(...entry.anchorGeometryFallbacks);

    for (const page of entry.pages) {
      mergedPages.push(shiftPage(page, pageOffset, chapterIndex));
    }
    for (const defect of entry.defects) {
      mergedDefects.push(shiftDefect(defect, pageOffset));
    }
    for (const warning of entry.manualBreakWarnings) {
      mergedWarnings.push(shiftDefect(warning, pageOffset));
    }
    pageOffset += entry.pages.length;
  }

  if (geometry === null) {
    const stub = layoutDocument(
      {
        schemaVersion: document.schemaVersion,
        id: document.id,
        title: document.title,
        chapters: [],
        blocks: {},
        branches: {},
        anchors: {},
        assets: {},
      },
      port,
      options,
      setup,
    );
    geometry = stub.geometry;
    resolvedLayoutOptions = stub.layoutOptions;
  }

  const mergedLayout: ContinuousLayout = {
    documentId: document.id,
    ...(document.revision === undefined ? {} : { revision: document.revision }),
    title: document.title,
    pageSetup: setup,
    ...(resolvedLayoutOptions === undefined ? {} : { layoutOptions: resolvedLayoutOptions }),
    geometry,
    chapters: mergedChapters,
    blocks: mergedBlocks,
    blockById: mergedBlockById,
    anchors: mergedAnchors,
    edges: mergedEdges,
    defects: mergedDefects,
    measurementCalls: totalMeasurementCalls,
    anchorGeometryFallbacks: mergedAnchorFallbacks,
  };

  const model: PageModelData = {
    document,
    layout: mergedLayout,
    pages: mergedPages,
    pageCount: mergedPages.length,
    defects: mergedDefects,
    manualBreakWarnings: mergedWarnings,
    measurementCalls: totalMeasurementCalls,
    empty: mergedPages.length === 0,
    settingsFingerprint: pageSettingsFingerprint(settings, codeFont),
  };

  return {
    model,
    chapterCache: nextCache,
    reusedChapters,
    recomputedChapters,
  };
}
