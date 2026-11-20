import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PAGE_CHROME,
  PAGE_CHROME_MIN_BAND_GAP,
  PAGE_EDGE_LABEL_MIN_GAP,
  pageChromeContent,
  pageChromeLabel,
  pageChromeLayout,
  pageChromeText,
  pageEdgeLabelLayout,
  pageGeometry,
  type DerivedPage,
  type NoteDocument,
  type PageChrome,
  type PageEdge,
  type PageSetup,
} from '../src/index.js';

/**
 * F3: one chrome geometry and one edge-label layout shared by Page Read and
 * print. These values previously lived as magic fractions inside the renderer.
 */

const A4_LANDSCAPE: PageSetup = {
  size: 'A4',
  orientation: 'landscape',
  margins: { top: 12, right: 12, bottom: 12, left: 12 },
};
const A5_STACKED: PageSetup = {
  size: 'A5',
  orientation: 'portrait',
  margins: { top: 46, right: 46, bottom: 46, left: 46 },
};

function edge(overrides: Partial<PageEdge>): PageEdge {
  const from = overrides.from ?? { x: 0, y: 0 };
  const to = overrides.to ?? { x: 10, y: 10 };
  return {
    branchId: 'branch-1',
    role: 'primary',
    fromBlockId: 'a',
    toBlockId: 'b',
    from,
    to,
    direction: 'same-page',
    targetPage: null,
    trunk: null,
    trunkSegment: null,
    route: {
      points: [from, to],
      tip: to,
      direction: 'right',
      entry: 'left',
      stem: 10,
      blocked: false,
    },
    ...overrides,
  };
}

function document(): NoteDocument {
  return {
    schemaVersion: 2,
    id: 'chrome',
    title: 'Chrome fixture',
    blocks: {
      a: {
        id: 'a',
        label: 'Labeled block',
        content: { type: 'doc', children: [] },
      },
      b: {
        id: 'b',
        content: {
          type: 'doc',
          children: [
            {
              type: 'paragraph',
              children: [{ type: 'text', text: 'First unlabeled block text' }],
            },
          ],
        },
      },
    },
    anchors: {},
    branches: {},
    chapters: [{ id: 'chapter-1', title: 'Chapter 1', topLevelBlockIds: ['a', 'b'] }],
    assets: {},
  };
}

function page(): DerivedPage {
  return {
    pageNumber: 2,
    chapterId: 'chapter-1',
    chapterIndex: 0,
    chapterTitle: 'Chapter 1',
    yStart: 100,
    yEnd: 700,
    isChapterStart: false,
    fragments: [],
    continuationOut: [
      { blockId: 'a', fromPage: 2, toPage: 3, startSegment: 0, endSegment: 1 },
    ],
    continuationIn: [
      {
        blockId: 'b',
        fromPage: 1,
        toPage: 2,
        startSegment: 2,
        endSegment: 3,
        ghostParent: {
          parentBlockId: 'a',
          parentLabel: 'Parent label',
          blockLabel: 'Paginator fallback',
          anchorQuote: 'quote',
        },
      },
    ],
    overflow: false,
  };
}

describe('pageChromeLayout', () => {
  it('uses the documented margin fractions for A4 and A5', () => {
    for (const setup of [A4_LANDSCAPE, A5_STACKED]) {
      const geometry = pageGeometry(setup);
      const layout = pageChromeLayout(geometry);
      const margins = geometry.marginsPx;
      expect(layout.left).toBe(margins.left);
      expect(layout.right).toBe(margins.right);
      expect(layout.headerTop).toBeCloseTo(margins.top * 0.3, 10);
      expect(layout.ghostTop).toBeCloseTo(margins.top * 0.62, 10);
      expect(layout.footerBottom).toBeCloseTo(margins.bottom * 0.3, 10);
      expect(layout.continuesBottom).toBeCloseTo(margins.bottom * 0.6, 10);
    }
  });

  it('enforces a minimum separation between the two top and two bottom bands', () => {
    // 4 mm margins are too small for the raw 0.3/0.62 and 0.3/0.6 fractions.
    const small: PageSetup = {
      size: 'A5',
      orientation: 'portrait',
      margins: { top: 4, right: 10, bottom: 4, left: 10 },
    };
    const layout = pageChromeLayout(pageGeometry(small));
    expect(layout.headerTop).toBeGreaterThanOrEqual(0);
    expect(layout.ghostTop - layout.headerTop).toBeGreaterThanOrEqual(
      PAGE_CHROME_MIN_BAND_GAP - 0.001,
    );
    expect(layout.footerBottom).toBeGreaterThanOrEqual(0);
    expect(layout.continuesBottom - layout.footerBottom).toBeGreaterThanOrEqual(
      PAGE_CHROME_MIN_BAND_GAP - 0.001,
    );
  });

  it('centers the page number on the paper with asymmetric margins', () => {
    // Symmetric margins keep today's output exactly.
    expect(pageChromeLayout(pageGeometry(A4_LANDSCAPE)).pageNumberShift).toBe(0);
    expect(pageChromeLayout(pageGeometry(A5_STACKED)).pageNumberShift).toBe(0);

    const asymmetric: PageSetup = {
      size: 'A4',
      orientation: 'portrait',
      margins: { top: 20, right: 10, bottom: 20, left: 30 },
    };
    const geometry = pageGeometry(asymmetric);
    const layout = pageChromeLayout(geometry);
    const shift = layout.pageNumberShift;
    expect(shift).toBeCloseTo((geometry.marginsPx.right - geometry.marginsPx.left) / 2, 10);
    expect(shift).toBeCloseTo(-(asymmetric.margins.left - asymmetric.margins.right) * (96 / 25.4) / 2, 10);

    // Band center + shift = paper center.
    const bandCenter = layout.left + (geometry.pageWidthPx - layout.left - layout.right) / 2;
    expect(bandCenter + shift).toBeCloseTo(geometry.pageWidthPx / 2, 6);
  });
});

describe('pageChromeContent', () => {
  it('derives the page label, titles, and both continuation lists from the document', () => {
    const content = pageChromeContent({
      document: document(),
      page: page(),
      documentTitle: 'Chrome fixture',
      pageCount: 5,
      chrome: DEFAULT_PAGE_CHROME,
    });
    expect(content.documentTitle).toBe('Chrome fixture');
    expect(content.chapterTitle).toBe('Chapter 1');
    expect(content.headerText).toBe('Chrome fixture');
    expect(content.footerText).toBe('Chapter 1');
    expect(content.pageLabel).toBe('Page 2 of 5');
    expect(content.continuedFrom).toEqual([
      {
        blockId: 'b',
        fromPage: 1,
        toPage: 2,
        // M-12: the canonical content title wins over the paginator's raw
        // fallback for an unlabeled continuation block.
        blockLabel: 'First unlabeled block text',
        parentLabel: 'Parent label',
        anchorQuote: 'quote',
      },
    ]);
    expect(content.continuesOn).toEqual([
      { blockId: 'a', fromPage: 2, toPage: 3, blockLabel: 'Labeled block' },
    ]);
  });

  it('resolves every header/footer source and the page-number switch', () => {
    const sources = ['none', 'document', 'chapter'] as const;
    for (const header of sources) {
      for (const footer of sources) {
        for (const pageNumber of [true, false]) {
          const chrome: PageChrome = { header, footer, pageNumber };
          const content = pageChromeContent({
            document: document(),
            page: page(),
            documentTitle: 'Chrome fixture',
            pageCount: 5,
            chrome,
          });
          expect(content.headerText).toBe(
            pageChromeText(header, 'Chrome fixture', 'Chapter 1'),
          );
          expect(content.footerText).toBe(
            pageChromeText(footer, 'Chrome fixture', 'Chapter 1'),
          );
          expect(content.pageLabel).toBe(pageNumber ? 'Page 2 of 5' : null);
          // Ghost/continues labels never depend on the chrome sources.
          expect(content.continuedFrom).toHaveLength(1);
          expect(content.continuesOn).toHaveLength(1);
        }
      }
    }
    expect(pageChromeText('none', 'Document', 'Chapter')).toBeNull();
    expect(pageChromeText('document', 'Document', 'Chapter')).toBe('Document');
    expect(pageChromeText('chapter', 'Document', 'Chapter')).toBe('Chapter');
    expect(pageChromeLabel({ ...DEFAULT_PAGE_CHROME, pageNumber: false }, 1, 1)).toBeNull();
    expect(pageChromeLabel(DEFAULT_PAGE_CHROME, 3, 9)).toBe('Page 3 of 9');
  });

  it('falls back to the first content text for an unlabeled continuation block', () => {
    const content = pageChromeContent({
      document: document(),
      page: {
        ...page(),
        continuationIn: [],
        continuationOut: [
          { blockId: 'b', fromPage: 2, toPage: 3, startSegment: 0, endSegment: 1 },
        ],
      },
      documentTitle: 'Chrome fixture',
      pageCount: 5,
      chrome: DEFAULT_PAGE_CHROME,
    });
    expect(content.continuesOn[0]!.blockLabel).toBe('First unlabeled block text');
  });
});

describe('pageEdgeLabelLayout', () => {
  it('places to-edge labels in the right margin and from-edge labels in the left', () => {
    const geometry = pageGeometry(A4_LANDSCAPE);
    const margins = geometry.marginsPx;
    const labels = pageEdgeLabelLayout(
      [
        edge({
          branchId: 'to',
          direction: 'to-edge',
          targetPage: 4,
          from: { x: 900, y: 120 },
          to: { x: 900, y: 120 },
        }),
        edge({
          branchId: 'from',
          direction: 'from-edge',
          targetPage: 2,
          from: { x: 0, y: 80 },
          to: { x: 40, y: 80 },
          role: 'reference',
        }),
        edge({ branchId: 'same', direction: 'same-page' }),
        edge({ branchId: 'missing', direction: 'to-edge', targetPage: null }),
      ],
      geometry,
    );
    expect(labels).toHaveLength(2);
    const to = labels.find((label) => label.edge.branchId === 'to')!;
    expect(to.direction).toBe('to-edge');
    expect(to.text).toBe('→ p.4');
    expect(to.left).toBeNull();
    expect(to.right).toBe(-margins.right + 2);
    expect(to.top).toBe(120);
    expect(to.maxWidth).toBe(Math.max(18, margins.right - 4));
    expect(to.accessibleLabel).toBe('Branch · continues on page 4');

    const from = labels.find((label) => label.edge.branchId === 'from')!;
    expect(from.direction).toBe('from-edge');
    expect(from.text).toBe('← p.2');
    expect(from.left).toBe(-margins.left + 2);
    expect(from.right).toBeNull();
    expect(from.top).toBe(80);
    expect(from.maxWidth).toBe(Math.max(18, margins.left - 4));
    expect(from.accessibleLabel).toBe('Reference · continued from page 2');
  });

  it('stacks crossing labels on one margin side instead of overprinting them', () => {
    const geometry = pageGeometry(A4_LANDSCAPE);
    const labels = pageEdgeLabelLayout(
      [
        edge({
          branchId: 'a',
          direction: 'to-edge',
          targetPage: 3,
          from: { x: 900, y: 120 },
          to: { x: 900, y: 120 },
        }),
        edge({
          branchId: 'b',
          direction: 'to-edge',
          targetPage: 4,
          from: { x: 900, y: 121 },
          to: { x: 900, y: 121 },
        }),
        edge({
          branchId: 'c',
          direction: 'from-edge',
          targetPage: 2,
          from: { x: 0, y: 120 },
          to: { x: 10, y: 120 },
        }),
      ],
      geometry,
    );
    const toEdge = labels
      .filter((label) => label.direction === 'to-edge')
      .sort((left, right) => left.top - right.top);
    expect(toEdge).toHaveLength(2);
    expect(toEdge[0]!.top).toBe(120);
    expect(toEdge[1]!.top - toEdge[0]!.top).toBeGreaterThanOrEqual(
      PAGE_EDGE_LABEL_MIN_GAP - 0.001,
    );
    // The opposite margin side is independent.
    expect(labels.find((label) => label.direction === 'from-edge')!.top).toBe(120);
  });
});
