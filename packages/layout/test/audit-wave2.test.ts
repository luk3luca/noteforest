/**
 * November 2026 codebase audit — Wave 2 layout, paginator and routing fixes.
 *
 * One focused regression per finding: C-04/C-05 (paginator), H-16/H-17
 * (stacked callouts and wrapped group width), H-18 (page routing), M-11..M-14
 * (trunk inset, continuation titles, settings, validation) and M-15 (chrome).
 */

import { describe, expect, it } from 'vitest';
import {
  blockRect,
  buildPageEdgeModel,
  contentBlockTitle,
  DEFAULT_PAGE_SETTINGS,
  effectivePageTheme,
  isOrthogonalRoute,
  layoutDocument,
  mergePageSettings,
  normalizePageSettings,
  normalizePageSettingsOverride,
  overlaps,
  PAGE_EDGE_LABEL_MIN_GAP,
  pageEdgeLabelLayout,
  pageGeometry,
  pageLayoutOptions,
  pageSettingsFingerprint,
  paginate,
  routeIntersectsRect,
  routePageEdge,
  simplifyPath,
  type BlockMeasurement,
  type BranchRecord,
  type ContentBlock,
  type ContentNode,
  type ContinuousLayout,
  type DerivedPage,
  type EdgeLayout,
  type LayoutOptions,
  type MeasurementMode,
  type MeasurementPort,
  type NoteDocument,
  type PageEdge,
  type PageFragment,
  type PageSetup,
  type SegmentKind,
} from '../src/index.js';
import { validateDocument } from '../src/document.js';
import { anchorViewFor } from './helpers.js';

interface SegmentSpec {
  height: number;
  breakable?: boolean;
  kind?: SegmentKind;
}

interface StubSpec {
  max: number;
  min: number;
  inline?: number;
  height?: number;
  segments?: readonly SegmentSpec[];
}

interface StubAnchor {
  anchorId: string;
  x: number;
  y?: number;
}

const THEME = DEFAULT_PAGE_SETTINGS.theme;
const CHROME = 2 * (THEME.cardPadding + THEME.cardBorder);
const CONTENT_TOP = THEME.cardPadding + THEME.cardBorder;

function stubMeasurement(
  specs: Record<string, StubSpec>,
  anchors: Record<string, StubAnchor[]> = {},
): MeasurementPort {
  return {
    measure(block: ContentBlock, mode: MeasurementMode): BlockMeasurement {
      const spec = specs[block.id] ?? { max: 100, min: 40 };
      const contentWidth =
        mode.kind === 'max-content'
          ? spec.max
          : mode.kind === 'min-content'
            ? spec.min
            : mode.contentWidth;
      const rawSegments: readonly SegmentSpec[] =
        spec.segments ?? [{ height: spec.height ?? 40 }];
      let y = 0;
      const segments = rawSegments.map((segment, index) => {
        const measured = {
          index,
          kind: segment.kind ?? 'paragraph',
          nodePath: [0],
          y,
          height: segment.height,
          breakableBefore: segment.breakable ?? index > 0,
        };
        y += segment.height;
        return measured;
      });
      const contentHeight = y;
      return {
        blockId: block.id,
        mode,
        cardWidth: contentWidth + CHROME,
        contentWidth,
        contentHeight,
        contentTop: CONTENT_TOP,
        labelHeight: 0,
        cardHeight: CONTENT_TOP + contentHeight + THEME.cardPadding + THEME.cardBorder,
        maxContentWidth: spec.max,
        minContentWidth: spec.min,
        inlineFormulaWidth: spec.inline ?? 0,
        segments,
        anchors: (anchors[block.id] ?? []).map((anchor) => ({
          anchorId: anchor.anchorId,
          x: anchor.x,
          y: anchor.y ?? 0,
          width: 20,
          height: 10,
          occurrence: 0,
        })),
        tableColumns: {},
        missingAssetIds: [],
      };
    },
  };
}

function makeDocument(input: {
  id?: string;
  specs: Record<string, StubSpec>;
  edges: Array<{ id?: string; from: string; to: string; anchorId?: string }>;
  anchors?: Record<string, StubAnchor[]>;
  topLevelBlockIds?: string[];
  blocks?: Record<string, ContentBlock>;
  omitAnchorRecords?: boolean;
}): { document: NoteDocument; port: MeasurementPort } {
  const anchors = input.anchors ?? {};
  const blocks: Record<string, ContentBlock> = {};
  for (const blockId of Object.keys(input.specs)) {
    if (input.blocks?.[blockId]) {
      blocks[blockId] = input.blocks[blockId];
      continue;
    }
    const children: ContentNode[] = [{ type: 'text', text: blockId }];
    for (const anchor of anchors[blockId] ?? []) {
      children.push({
        type: 'text',
        text: ` ${anchor.anchorId} `,
        marks: [{ type: 'anchor', attrs: { anchorIds: [anchor.anchorId] } }],
      });
    }
    blocks[blockId] = {
      id: blockId,
      content: { type: 'doc', children: [{ type: 'paragraph', children }] },
    };
  }
  const branches: Record<string, BranchRecord> = {};
  input.edges.forEach((edge, index) => {
    const id = edge.id ?? `e${String(index + 1).padStart(2, '0')}`;
    branches[id] = {
      id,
      source: { blockId: edge.from, ...(edge.anchorId ? { anchorId: edge.anchorId } : {}) },
      targetBlockId: edge.to,
      role: 'primary',
      order: id,
    };
  });
  const anchorRecords: NoteDocument['anchors'] = {};
  if (!input.omitAnchorRecords) {
    for (const [blockId, list] of Object.entries(anchors)) {
      for (const anchor of list) {
        anchorRecords[anchor.anchorId] = {
          id: anchor.anchorId,
          blockId,
          kind: 'text',
          selector: { kind: 'text', quote: anchor.anchorId },
          quote: anchor.anchorId,
        };
      }
    }
  }
  const topLevelBlockIds = input.topLevelBlockIds ?? [Object.keys(input.specs)[0]!];
  return {
    document: {
      schemaVersion: 2,
      id: input.id ?? 'audit-wave2',
      title: 'Audit Wave 2',
      blocks,
      anchors: anchorRecords,
      branches,
      chapters: [{ id: 'ch1', title: 'Chapter', topLevelBlockIds }],
      assets: {},
    },
    port: stubMeasurement(input.specs, anchors),
  };
}

function pageOptions(overrides: Partial<LayoutOptions> = {}): LayoutOptions {
  return { ...pageLayoutOptions(THEME), ...overrides };
}

function runLayout(
  document: NoteDocument,
  port: MeasurementPort,
  setup: PageSetup,
  overrides: Partial<LayoutOptions> = {},
): ContinuousLayout {
  return layoutDocument(document, port, pageOptions(overrides), setup, anchorViewFor(document));
}

function fatalDefects(layout: ContinuousLayout): string[] {
  return layout.defects
    .filter((defect) => defect.blocksExport)
    .map((defect) => `${defect.code}:${defect.blockId ?? ''}`);
}

const A5_LANDSCAPE: PageSetup = {
  size: 'A5',
  orientation: 'landscape',
  margins: { top: 12, right: 12, bottom: 12, left: 12 },
};
const A5_PORTRAIT: PageSetup = {
  size: 'A5',
  orientation: 'portrait',
  margins: { top: 12, right: 12, bottom: 12, left: 12 },
};
/** A5 portrait with 90 mm top/bottom margins: a 113 px content height. */
const A5_SHORT: PageSetup = {
  size: 'A5',
  orientation: 'portrait',
  margins: { top: 90, right: 10, bottom: 90, left: 10 },
};
const A4_PORTRAIT_WIDE: PageSetup = {
  size: 'A4',
  orientation: 'portrait',
  margins: { top: 40, right: 40, bottom: 40, left: 40 },
};

describe('C-04 paginator gap and manual-hint handling', () => {
  it('never emits a blank page after an inter-block gap', () => {
    const { document, port } = makeDocument({
      specs: {
        // Card height 450: the page (468.66 px) ends at the first block.
        first: { max: 200, min: 100, segments: [{ height: 432 }] },
        // The 32 px chapter gap puts this top at 482, beyond page 1.
        second: { max: 200, min: 100, segments: [{ height: 900 }] },
      },
      edges: [],
      topLevelBlockIds: ['first', 'second'],
    });
    const layout = runLayout(document, port, A5_LANDSCAPE, { chapterTitleHeight: 0 });
    const pages = paginate(layout, document);
    expect(pages.pages.every((page) => page.fragments.length > 0)).toBe(true);
    const firstPage = pages.pages[0]!;
    expect(firstPage.yEnd).toBeCloseTo(450, 6);
    const second = layout.blockById['second']!;
    const secondPage = pages.pages.find((page) =>
      page.fragments.some((fragment) => fragment.blockId === 'second'),
    )!;
    expect(secondPage.yStart).toBeCloseTo(second.y, 6);
    const fragment = secondPage.fragments.find((item) => item.blockId === 'second')!;
    expect(fragment.page.y).toBeCloseTo(0, 6);
    expect(fragment.isPageStart).toBe(true);
  });

  it('honors a hint on the first block after a gap instead of warning and shifting it', () => {
    const { document, port } = makeDocument({
      specs: {
        first: { max: 200, min: 100, segments: [{ height: 432 }] },
        second: {
          max: 200,
          min: 100,
          segments: Array.from({ length: 9 }, () => ({ height: 100 })),
        },
      },
      edges: [],
      topLevelBlockIds: ['first', 'second'],
    });
    const layout = runLayout(document, port, A5_LANDSCAPE, { chapterTitleHeight: 0 });
    const pages = paginate(layout, document, { manualBreakBeforeBlockIds: ['second'] });
    expect(pages.manualBreakWarnings).toEqual([]);
    expect(pages.defects.some((defect) => defect.code === 'impossible-hint')).toBe(false);
    const second = layout.blockById['second']!;
    const secondPage = pages.pages.find((page) => Math.abs(page.yStart - second.y) < 0.25)!;
    expect(secondPage).toBeDefined();
    const fragment = secondPage.fragments.find((item) => item.blockId === 'second')!;
    expect(fragment.page.y).toBeCloseTo(0, 6);
    expect(fragment.isPageStart).toBe(true);
  });
});

describe('C-05 subpixel break points', () => {
  it('accepts a safe internal break when a card edge sits within 0.25 px before it', () => {
    const { document, port } = makeDocument({
      specs: {
        parent: {
          max: 150,
          min: 100,
          segments: [
            { height: 91.125, breakable: false },
            { height: 80, breakable: true },
          ],
        },
        // Card height exactly 100, so its bottom edge is at 100 and the safe
        // internal break of the parent is at 100.125.
        child: { max: 100, min: 20, segments: [{ height: 82 }] },
      },
      edges: [{ from: 'parent', to: 'child' }],
    });
    const layout = runLayout(document, port, A5_SHORT, { chapterTitleHeight: 0 });
    const child = layout.blockById['child']!;
    expect(child.y).toBe(0);
    expect(child.y + child.height).toBeCloseTo(100, 6);
    const parent = layout.blockById['parent']!;
    expect(parent.y + parent.contentTop + parent.breakCandidates[0]!.y).toBeCloseTo(100.125, 6);
    const pages = paginate(layout, document);
    expect(pages.pages[0]!.yEnd).toBeCloseTo(100.125, 6);
    expect(pages.pages[0]!.overflow).toBe(false);
    expect(fatalDefects(layout)).toEqual([]);
    expect(pages.defects.filter((defect) => defect.blocksExport)).toEqual([]);
  });

  it('reserves the chapter title band on page 0 without emitting a blank page for tall first blocks', () => {
    const { document, port } = makeDocument({
      specs: {
        // 450 px card on a 468.66 px page + 34 px chapter title = 484 px > page height.
        first: { max: 200, min: 100, segments: [{ height: 432 }] },
      },
      edges: [],
      topLevelBlockIds: ['first'],
    });
    const layout = runLayout(document, port, A5_LANDSCAPE);
    const pages = paginate(layout, document);
    expect(pages.pages.every((page) => page.fragments.length > 0)).toBe(true);
    expect(pages.pages[0]!.isChapterStart).toBe(true);
    expect(pages.pages[0]!.yStart).toBe(0);
    expect(pages.pages[0]!.fragments[0]!.page.y).toBeCloseTo(34, 6);
  });
});

describe('H-16 stacked callout clamp', () => {
  it('clamps a far-right anchor into the readable lane instead of overflowing the card', () => {
    const { document, port } = makeDocument({
      specs: {
        root: { max: 420, min: 160 },
        callout: { max: 120, min: 120 },
      },
      edges: [{ from: 'root', to: 'callout', anchorId: 'a1' }],
      anchors: { root: [{ anchorId: 'a1', x: 400 }] },
    });
    const layout = runLayout(document, port, A5_PORTRAIT, {
      pagePacking: 'stacked',
      calloutModes: false,
    });
    const root = layout.blockById['root']!;
    const callout = layout.blockById['callout']!;
    const required = THEME.minContentWidth + CHROME;
    const maxX = Math.max(root.x + THEME.calloutCardIndent, layout.geometry.contentWidthPx - required);
    expect(callout.x).toBeCloseTo(maxX, 6);
    expect(callout.x).toBeLessThan(layout.anchors[0]!.calloutX);
    expect(callout.x + callout.width).toBeLessThanOrEqual(layout.geometry.contentWidthPx + 0.25);
    expect(fatalDefects(layout)).toEqual([]);
    expect(overlaps(blockRect(root), blockRect(callout))).toBe(false);
  });

  it('falls back to the callout indent when an anchored branch has no attachment', () => {
    const { document, port } = makeDocument({
      specs: {
        root: { max: 300, min: 120 },
        callout: { max: 120, min: 60 },
      },
      edges: [{ from: 'root', to: 'callout', anchorId: 'ghost' }],
      omitAnchorRecords: true,
    });
    const layout = runLayout(document, port, A4_PORTRAIT_WIDE, {
      pagePacking: 'stacked',
      calloutModes: false,
    });
    const root = layout.blockById['root']!;
    const callout = layout.blockById['callout']!;
    expect(callout.x).toBeCloseTo(root.x + THEME.calloutCardIndent, 6);
  });

  it('places a broken-anchor warning dot on the clamped card, not the measured width', () => {
    const block: ContentBlock = {
      id: 'root',
      content: {
        type: 'doc',
        children: [{ type: 'paragraph', children: [{ type: 'text', text: 'Host text' }] }],
      },
    };
    const { document, port } = makeDocument({
      specs: { root: { max: 600, min: 160 } },
      edges: [],
      blocks: { root: block },
    });
    document.anchors = {
      broken: {
        id: 'broken',
        blockId: 'root',
        kind: 'text',
        selector: { kind: 'text', quote: 'missing quote' },
        quote: 'missing quote',
      },
    };
    const layout = layoutDocument(
      document,
      port,
      pageOptions(),
      A5_PORTRAIT,
      {
        documentId: document.id,
        byBlock: {
          root: [{ anchorId: 'broken', state: 'broken', range: null }],
        },
      },
    );
    const root = layout.blockById['root']!;
    const attachment = layout.anchors.find((anchor) => anchor.anchorId === 'broken')!;
    expect(root.width).toBeLessThan(600 + CHROME);
    expect(attachment.warningPoint).not.toBeNull();
    expect(attachment.warningPoint!.x).toBeCloseTo(root.x + root.width - 16, 6);
    expect(attachment.warningPoint!.x).toBeLessThanOrEqual(layout.geometry.contentWidthPx);
  });
});

describe('H-17 wrapped group width and wrap indent', () => {
  it('uses the unbreakable minimum when the wrapped group width is resolved', () => {
    const { document, port } = makeDocument({
      specs: {
        root: { max: 300, min: 100 },
        child: { max: 440, min: 440 },
      },
      edges: [{ from: 'root', to: 'child' }],
    });
    const layout = runLayout(document, port, A5_PORTRAIT);
    const root = layout.blockById['root']!;
    const child = layout.blockById['child']!;
    const rightLimit = layout.geometry.contentWidthPx;
    // The old rule capped at `maxContentWidth + chrome` (438), left the group
    // origin at the child indent and produced a blocking width defect.
    expect(child.x).toBeCloseTo(Math.max(0, rightLimit - (440 + CHROME)), 6);
    expect(child.x).toBeLessThan(root.x + THEME.childIndent);
    expect(child.x + child.width).toBeLessThanOrEqual(rightLimit + 0.25);
    expect(fatalDefects(layout)).toEqual([]);
  });

  it('shares one effective wrap indent so a capped maxWrapIndent cannot hide the stem', () => {
    const { document, port } = makeDocument({
      specs: {
        root: { max: 120, min: 100 },
        parent: { max: 120, min: 100 },
        child: { max: 420, min: 380, inline: 420 },
      },
      edges: [
        { from: 'root', to: 'parent' },
        { from: 'parent', to: 'child' },
      ],
    });
    const layout = runLayout(document, port, A5_PORTRAIT, { maxWrapIndent: 12 });
    const parent = layout.blockById['parent']!;
    const child = layout.blockById['child']!;
    expect(parent.x).toBeCloseTo(26, 6);
    // New: stemOrigin = parent.x + 26 is reserved because the child is still
    // readable there. The old min/max inversion used 12 and shifted to 31.
    expect(child.x).toBeCloseTo(parent.x + THEME.childIndent, 6);
    expect(child.x + child.width).toBeLessThanOrEqual(layout.geometry.contentWidthPx + 0.25);
    expect(fatalDefects(layout)).toEqual([]);
  });
});

describe('H-18 page routing', () => {
  it('preserves a final segment shorter than 0.25 px', () => {
    const points = simplifyPath([
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10.1, y: 0 },
    ]);
    expect(points).toEqual([
      { x: 0, y: 0 },
      { x: 10.1, y: 0 },
    ]);
    expect(points.at(-1)).toEqual({ x: 10.1, y: 0 });
  });

  it('keeps orthogonal joins exactly 0.01 px consistent', () => {
    const source = { x: 0, y: 0, width: 100, height: 100 };
    const target = { x: 300.125, y: 200.375, width: 100.25, height: 100.5 };
    const route = routePageEdge({
      from: { x: 100, y: 50.125 },
      to: { x: 300.125, y: 250.375 },
      sourceRect: source,
      targetRect: target,
      obstacles: [],
      bounds: { width: 1000, height: 700 },
    });
    expect(isOrthogonalRoute(route.points)).toBe(true);
    expect(route.points.at(-1)).toEqual({ x: target.x, y: route.tip.y });
  });

  it('shortens the lane instead of forcing it through a neighboring card', () => {
    const source = { x: 0, y: 0, width: 100, height: 100 };
    const neighbor = { x: 110, y: 0, width: 100, height: 100 };
    const target = { x: 300, y: 200, width: 100, height: 100 };
    const route = routePageEdge({
      from: { x: 100, y: 50 },
      to: { x: 300, y: 250 },
      sourceRect: source,
      targetRect: target,
      obstacles: [neighbor],
      bounds: { width: 1000, height: 700 },
      laneIndex: 5,
    });
    expect(route.blocked).toBe(false);
    expect(route.points[1]!.x).toBeLessThan(neighbor.x);
    expect(routeIntersectsRect(route, neighbor)).toBe(false);
    expect(isOrthogonalRoute(route.points)).toBe(true);
  });

  it('keeps the anchor stub and derives the fallback arrowhead direction', () => {
    const source = { x: 0, y: 0, width: 200, height: 80 };
    // A target that fills the page leaves no valid entry approach, so the
    // router returns the visible fallback.
    const target = { x: 0, y: 0, width: 1000, height: 700 };
    const route = routePageEdge({
      from: { x: 80, y: 30 },
      to: { x: 0, y: 350 },
      sourceExit: { x: 200, y: 30 },
      sourceRect: source,
      targetRect: target,
      obstacles: [],
      bounds: { width: 1000, height: 700 },
      requiredEntry: 'left',
    });
    expect(route.blocked).toBe(true);
    expect(route.points[0]).toEqual({ x: 80, y: 30 });
    expect(route.entry).toBe('left');
    // The final run is right-to-left into the target left edge, so the head
    // must point left even though the generic fallback said right.
    expect(route.direction).toBe('left');
    expect(isOrthogonalRoute(route.points)).toBe(true);
    const before = route.points.at(-2)!;
    const tip = route.points.at(-1)!;
    expect(tip.x).toBeCloseTo(0, 6);
    expect(before.y).toBeCloseTo(tip.y, 6);
  });
});

describe('M-11 shared below-trunk inset', () => {
  function trunkFixture(branchOrder: 'callout-first' | 'child-first'): {
    layout: ContinuousLayout;
    pages: DerivedPage[];
  } {
    const parentFragment: PageFragment = {
      blockId: 'parent',
      chapterId: 'ch1',
      role: 'top-level',
      depth: 0,
      source: { x: 0, y: 0, width: 100, height: 100 },
      page: { x: 0, y: 0, width: 100, height: 100 },
      startSegment: 0,
      endSegment: 0,
      isFirst: true,
      isLast: true,
      isPageStart: true,
      continuesToPage: null,
      continuedFromPage: null,
    };
    const childFragment: PageFragment = {
      ...parentFragment,
      blockId: 'child',
      role: 'child',
      depth: 1,
      source: { x: 40, y: 200, width: 60, height: 60 },
      page: { x: 40, y: 200, width: 60, height: 60 },
    };
    const calloutFragment: PageFragment = {
      ...parentFragment,
      blockId: 'callout',
      role: 'callout',
      depth: 1,
      source: { x: 60, y: 300, width: 60, height: 60 },
      page: { x: 60, y: 300, width: 60, height: 60 },
    };
    const branches =
      branchOrder === 'callout-first'
        ? [
            { id: 'a-callout', target: 'callout' },
            { id: 'b-child', target: 'child' },
          ]
        : [
            { id: 'a-child', target: 'child' },
            { id: 'b-callout', target: 'callout' },
          ];
    const edges: EdgeLayout[] = branches.map((branch) => ({
      branchId: branch.id,
      role: 'primary',
      fromBlockId: 'parent',
      toBlockId: branch.target,
      anchorId: null,
      chapterId: 'ch1',
      from: { x: 100, y: 50 },
      to: { x: branch.target === 'child' ? 40 : 60, y: 230 },
      crossChapter: false,
    }));
    const page: DerivedPage = {
      pageNumber: 1,
      chapterId: 'ch1',
      chapterIndex: 0,
      chapterTitle: 'Chapter',
      yStart: 0,
      yEnd: 700,
      isChapterStart: true,
      fragments: [parentFragment, childFragment, calloutFragment],
      continuationOut: [],
      continuationIn: [],
      overflow: false,
    };
    const layout = {
      documentId: 'trunk-fixture',
      title: 'Trunk fixture',
      pageSetup: A5_LANDSCAPE,
      geometry: {
        pageWidthMm: 210,
        pageHeightMm: 148,
        pageWidthPx: 793.7,
        pageHeightPx: 559.37,
        contentWidthPx: 1000,
        contentHeightPx: 700,
        marginsPx: { top: 45.35, right: 45.35, bottom: 45.35, left: 45.35 },
      },
      chapters: [
        { id: 'ch1', title: 'Chapter', index: 0, topLevelBlockIds: ['parent'], height: 700 },
      ],
      blocks: [],
      blockById: {
        child: { blockId: 'child', placement: 'below', role: 'child', trunkInset: 12 },
        callout: { blockId: 'callout', placement: 'below', role: 'callout', trunkInset: 24 },
      },
      anchors: [],
      edges,
      defects: [],
      measurementCalls: 0,
    } as unknown as ContinuousLayout;
    return { layout, pages: [page] };
  }

  it('uses the minimum entry inset and does not depend on branch id order', () => {
    const first = trunkFixture('callout-first');
    const second = trunkFixture('child-first');
    const firstModel = buildPageEdgeModel(first.layout, first.pages);
    const secondModel = buildPageEdgeModel(second.layout, second.pages);
    const firstTrunk = firstModel.trunks[0]!.find((view) => view.trunk.id === 'parent:below')!;
    const secondTrunk = secondModel.trunks[0]!.find((view) => view.trunk.id === 'parent:below')!;
    expect(firstTrunk.trunk.x).toBeCloseTo(12, 6);
    expect(secondTrunk.trunk.x).toBeCloseTo(12, 6);
  });
});

describe('M-12 content titles', () => {
  it('uses a leading code block, math block, image or inline formula for the title', () => {
    const block = (children: ContentNode[]): ContentBlock => ({
      id: 'b',
      content: { type: 'doc', children },
    });
    expect(
      contentBlockTitle(
        block([
          { type: 'codeBlock', attrs: { text: 'const answer = 42' } },
          { type: 'paragraph', children: [{ type: 'text', text: 'later prose' }] },
        ]),
      ),
    ).toBe('const answer = 42');
    expect(contentBlockTitle(block([{ type: 'mathBlock', attrs: { latex: 'x^2 + y^2' } }]))).toBe(
      'x^2 + y^2',
    );
    expect(
      contentBlockTitle(block([{ type: 'image', attrs: { alt: 'an alt text' } }])),
    ).toBe('[image: an alt text]');
    expect(
      contentBlockTitle(
        block([
          {
            type: 'paragraph',
            children: [{ type: 'inlineMath', attrs: { latex: 'a+b' } }],
          },
        ]),
      ),
    ).toBe('a+b');
    expect(
      contentBlockTitle(
        block([
          {
            type: 'bulletList',
            children: [
              {
                type: 'listItem',
                children: [
                  { type: 'paragraph', children: [{ type: 'text', text: 'First item' }] },
                ],
              },
              {
                type: 'listItem',
                children: [
                  { type: 'paragraph', children: [{ type: 'text', text: 'Second item' }] },
                ],
              },
            ],
          },
        ]),
      ),
    ).toBe('First item Second item');
    expect(contentBlockTitle(block([{ type: 'image', attrs: {} }]))).toBe('[image]');
    expect(contentBlockTitle(block([]))).toBe('Empty block');
    expect(contentBlockTitle(undefined)).toBe('Untitled block');
  });

  it('uses the content title for an unlabeled continuation instead of a raw block id', () => {
    const code: ContentBlock = {
      id: 'long',
      content: {
        type: 'doc',
        children: [
          {
            type: 'codeBlock',
            attrs: { language: 'ts', text: 'const first = 1;\nconst second = 2;' },
          },
        ],
      },
    };
    const { document, port } = makeDocument({
      specs: {
        root: { max: 200, min: 100 },
        long: { max: 200, min: 100, segments: Array.from({ length: 8 }, () => ({ height: 120 })) },
      },
      edges: [{ from: 'root', to: 'long' }],
      blocks: { long: code },
    });
    const layout = runLayout(document, port, A5_LANDSCAPE, { chapterTitleHeight: 0 });
    const pages = paginate(layout, document);
    const continuation = pages.pages.flatMap((page) => page.continuationIn)[0]!;
    expect(continuation.blockId).toBe('long');
    expect(continuation.ghostParent.blockLabel).toBe('const first = 1;');
    expect(continuation.ghostParent.blockLabel).not.toBe('long');
  });
});

describe('M-13 page settings', () => {
  it('keeps a valid portrait margin pair and a custom card cap in an override', () => {
    expect(
      normalizePageSettingsOverride({
        setup: { size: 'A4', orientation: 'portrait', margins: { top: 100, bottom: 100 } },
      }),
    ).toEqual({
      setup: { size: 'A4', orientation: 'portrait', margins: { top: 100, bottom: 100 } },
    });
    const merged = mergePageSettings(DEFAULT_PAGE_SETTINGS, {
      setup: { size: 'A4', orientation: 'portrait', margins: { top: 100, bottom: 100 } },
    });
    expect(merged.setup.margins).toEqual({ top: 100, right: 12, bottom: 100, left: 12 });
    expect(normalizePageSettingsOverride({ theme: { maxCardWidth: 120 } })).toEqual({
      theme: { maxCardWidth: 120 },
    });
    expect(
      normalizePageSettingsOverride({ theme: { minContentWidth: 800, maxCardWidth: 500 } }),
    ).toEqual({ theme: { minContentWidth: 800, maxCardWidth: 500 } });
    // Cross-field order is still enforced by the merge, not by the override.
    expect(
      mergePageSettings(DEFAULT_PAGE_SETTINGS, {
        theme: { minContentWidth: 800, maxCardWidth: 500 },
      }).theme.maxCardWidth,
    ).toBe(800);
  });

  it('always normalizes density and enforces the theme invariants at density 1', () => {
    const base = normalizePageSettings({}).theme;
    const effective = effectivePageTheme({
      ...base,
      density: 1,
      wrapIndent: 12,
      maxWrapIndent: 4,
      minContentWidth: 160,
      maxCardWidth: 100,
      bodyPt: 9,
      heading1Pt: 9,
      heading2Pt: 9,
      heading3Pt: 9,
    });
    expect(effective.density).toBe(1);
    expect(effective.maxWrapIndent).toBe(12);
    expect(effective.maxCardWidth).toBe(160);
    expect(effective.heading1Pt).toBe(12);
    expect(effective.heading2Pt).toBe(10.5);
    expect(effective.heading3Pt).toBe(10);
    expect(effectivePageTheme({ ...base, density: 0.999 }).density).toBe(1);
  });

  it('canonicalizes object keys so key insertion order cannot change the fingerprint', () => {
    const settings = normalizePageSettings({});
    const reorderedTheme = Object.fromEntries(
      Object.entries(settings.theme).reverse(),
    ) as typeof settings.theme;
    const reorderedMargins = Object.fromEntries(
      Object.entries(settings.setup.margins).reverse(),
    ) as typeof settings.setup.margins;
    const reorderedChrome = Object.fromEntries(
      Object.entries(settings.chrome).reverse(),
    ) as typeof settings.chrome;
    const reordered = {
      ...settings,
      setup: { ...settings.setup, margins: reorderedMargins },
      theme: reorderedTheme,
      chrome: reorderedChrome,
    };
    expect(pageSettingsFingerprint(reordered)).toBe(pageSettingsFingerprint(settings));
  });
});

describe('M-14 validation and hint deduplication', () => {
  it('reports an unknown manual hint once across chapters', () => {
    const { document, port } = makeDocument({
      specs: {
        first: { max: 200, min: 100 },
        second: { max: 200, min: 100 },
        tail: { max: 200, min: 100 },
      },
      edges: [],
      topLevelBlockIds: ['first', 'second', 'tail'],
    });
    document.chapters.push({ id: 'ch2', title: 'Two', topLevelBlockIds: ['tail'] });
    document.chapters[0]!.topLevelBlockIds = ['first', 'second'];
    const layout = runLayout(document, port, A5_LANDSCAPE, { chapterTitleHeight: 0 });
    const pages = paginate(layout, document, {
      manualBreakBeforeBlockIds: ['nope', 'nope'],
    });
    expect(
      pages.manualBreakWarnings.filter((warning) => warning.message.includes('unknown block')),
    ).toHaveLength(1);
    expect(
      pages.defects.filter((defect) => defect.message.includes('unknown block')),
    ).toHaveLength(1);
  });

  it('detects a primary cycle once and memoizes verified nodes', () => {
    const { document } = makeDocument({
      specs: {
        a: { max: 100, min: 40 },
        b: { max: 100, min: 40 },
        c: { max: 100, min: 40 },
      },
      edges: [
        { from: 'a', to: 'b' },
        { from: 'b', to: 'c' },
        { from: 'c', to: 'a' },
      ],
      topLevelBlockIds: ['a'],
    });
    const defects = validateDocument(document);
    expect(defects.filter((defect) => defect.code === 'primary-cycle')).toHaveLength(1);
  });

  it('deduplicates repeated layout defects by identity', () => {
    const { document, port } = makeDocument({
      specs: {
        dup: { max: 200, min: 100 },
      },
      edges: [
        { id: 'p1', from: 'dup', to: 'dup' },
        { id: 'p2', from: 'dup', to: 'dup' },
      ],
    });
    const layout = runLayout(document, port, A5_LANDSCAPE, { chapterTitleHeight: 0 });
    const counts = new Map<string, number>();
    for (const defect of layout.defects) {
      const key = `${defect.code}\u0000${defect.blockId ?? ''}\u0000${defect.message}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    expect([...counts.values()].every((count) => count === 1)).toBe(true);
  });
});

describe('M-15 label stacking', () => {
  it('stacks crossing labels on the same margin side', () => {
    const edge = (branchId: string, y: number): PageEdge => ({
      branchId,
      role: 'primary',
      fromBlockId: 'a',
      toBlockId: 'b',
      from: { x: 900, y },
      to: { x: 900, y },
      direction: 'to-edge',
      targetPage: 4,
      trunk: null,
      trunkSegment: null,
      route: {
        points: [
          { x: 900, y },
          { x: 900, y },
        ],
        tip: { x: 900, y },
        direction: 'right',
        entry: 'left',
        stem: 0,
        blocked: false,
      },
    });
    const labels = pageEdgeLabelLayout(
      [edge('a', 120), edge('b', 121), edge('c', 122)],
      pageGeometry(A5_PORTRAIT),
    );
    expect(labels).toHaveLength(3);
    const tops = labels.map((label) => label.top).sort((left, right) => left - right);
    expect(tops[0]).toBe(120);
    expect(tops[1]! - tops[0]!).toBeGreaterThanOrEqual(PAGE_EDGE_LABEL_MIN_GAP - 0.001);
    expect(tops[2]! - tops[1]!).toBeGreaterThanOrEqual(PAGE_EDGE_LABEL_MIN_GAP - 0.001);
  });
});
