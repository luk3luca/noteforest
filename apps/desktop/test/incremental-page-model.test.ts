import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PAGE_SETTINGS,
  DEFAULT_CODE_FONT,
  type BlockMeasurement,
  type ContentBlock,
  type MeasurementMode,
  type MeasurementPort,
  type NoteDocument,
} from '@noteforest/layout';
import { computePageModel, pageNumberForBlock } from '../src/renderer/src/page/model';
import {
  computePageModelIncremental,
  planIncrementalChapters,
} from '../src/renderer/src/page/incremental';

function paragraphBlock(id: string, paragraphs: string[]): ContentBlock {
  return {
    id,
    content: {
      type: 'doc',
      children: paragraphs.map((text) => ({
        type: 'paragraph',
        children: [{ type: 'text', text }],
      })),
    },
  };
}

/** Deterministic synthetic measurement port for exact parity testing. */
function makePort(): { port: MeasurementPort; measuredIds: string[] } {
  const measuredIds: string[] = [];
  const port: MeasurementPort = {
    measure(block: ContentBlock, mode: MeasurementMode): BlockMeasurement {
      measuredIds.push(block.id);
      const paras = block.content.children ?? [];
      const lineHeight = 40;
      const contentWidth = mode.kind === 'fixed' ? mode.contentWidth : 260;
      const segments = paras.map((_, index) => ({
        index,
        kind: 'paragraph' as const,
        nodePath: [index],
        y: index * lineHeight,
        height: lineHeight,
        breakableBefore: index > 0,
      }));
      const contentHeight = Math.max(lineHeight, paras.length * lineHeight);
      return {
        blockId: block.id,
        mode,
        cardWidth: contentWidth + 24,
        contentWidth,
        contentHeight,
        contentTop: 12,
        labelHeight: 0,
        cardHeight: contentHeight + 24,
        maxContentWidth: 260,
        minContentWidth: 120,
        segments,
        anchors: [],
        missingAssetIds: [],
        overflow: false,
      };
    },
  };
  return { port, measuredIds };
}

function makeThreeChapterDoc(ch2ParagraphCount: number): NoteDocument {
  const longParas = (prefix: string, count: number): string[] =>
    Array.from({ length: count }, (_, i) => `${prefix} paragraph ${i + 1}`);

  return {
    schemaVersion: 2,
    id: 'doc-inc-1',
    revision: ch2ParagraphCount,
    title: 'Incremental Parity Doc',
    chapters: [
      { id: 'ch-1', title: 'Chapter 1', topLevelBlockIds: ['b-1', 'b-2'] },
      { id: 'ch-2', title: 'Chapter 2', topLevelBlockIds: ['b-3'] },
      { id: 'ch-3', title: 'Chapter 3', topLevelBlockIds: ['b-4'] },
    ],
    blocks: {
      'b-1': paragraphBlock('b-1', longParas('c1-a', 4)),
      'b-1-child': paragraphBlock('b-1-child', longParas('c1-child', 3)),
      'b-2': paragraphBlock('b-2', longParas('c1-b', 4)),
      'b-3': paragraphBlock('b-3', longParas('c2', ch2ParagraphCount)),
      // 30 paragraphs × 40px = 1200px → forces a multi-page continuation in Chapter 3!
      'b-4': paragraphBlock('b-4', longParas('c3', 30)),
    },
    branches: {
      'br-1': {
        id: 'br-1',
        role: 'primary',
        source: { blockId: 'b-1' },
        targetBlockId: 'b-1-child',
        order: '0',
      },
    },
    anchors: {},
    assets: {},
  };
}

describe('incremental per-chapter page model', () => {
  it('matches full computePageModel bit-for-bit after editing a middle chapter that shifts page numbers', () => {
    const docV1 = makeThreeChapterDoc(4);
    const port1 = makePort();
    const initial = computePageModelIncremental(
      docV1,
      port1.port,
      DEFAULT_PAGE_SETTINGS,
      DEFAULT_CODE_FONT,
      undefined,
      {},
      null,
    );
    expect(initial.reusedChapters).toBe(0);
    expect(initial.recomputedChapters).toBe(3);

    // Grow Chapter 2 from 4 paragraphs to 30 paragraphs so it spans 2 pages,
    // shifting Chapter 3's page numbers and continuation links by +1.
    const docV2 = makeThreeChapterDoc(30);
    const plan = planIncrementalChapters(
      docV2,
      DEFAULT_PAGE_SETTINGS,
      undefined,
      {},
      initial.chapterCache,
    );
    expect(plan.canUseIncremental).toBe(true);
    expect(plan.dirtyBlocks.map((b) => b.id)).toEqual(['b-3']);

    const portInc = makePort();
    const incremental = computePageModelIncremental(
      docV2,
      portInc.port,
      DEFAULT_PAGE_SETTINGS,
      DEFAULT_CODE_FONT,
      undefined,
      {},
      initial.chapterCache,
      plan,
    );

    const portFull = makePort();
    const full = computePageModel(
      docV2,
      portFull.port,
      DEFAULT_PAGE_SETTINGS,
      DEFAULT_CODE_FONT,
      undefined,
    );

    expect(incremental.reusedChapters).toBe(2);
    expect(incremental.recomputedChapters).toBe(1);
    // Only Chapter 2's block ('b-3') was measured!
    expect(new Set(portInc.measuredIds)).toEqual(new Set(['b-3']));

    // Exact structural parity with a full from-scratch compute:
    expect(incremental.model.pageCount).toBe(full.pageCount);
    expect(incremental.model.pages).toEqual(full.pages);
    expect(incremental.model.layout.chapters).toEqual(full.layout.chapters);
    expect(incremental.model.layout.blocks).toEqual(full.layout.blocks);
    expect(incremental.model.layout.edges).toEqual(full.layout.edges);
    expect(incremental.model.defects).toEqual(full.defects);
    expect(incremental.model.manualBreakWarnings).toEqual(full.manualBreakWarnings);
  });

  it('reuses all chapters with zero measurements when nothing changed', () => {
    const doc = makeThreeChapterDoc(6);
    const first = computePageModelIncremental(
      doc,
      makePort().port,
      DEFAULT_PAGE_SETTINGS,
      DEFAULT_CODE_FONT,
      undefined,
      {},
      null,
    );

    const portSecond = makePort();
    const second = computePageModelIncremental(
      doc,
      portSecond.port,
      DEFAULT_PAGE_SETTINGS,
      DEFAULT_CODE_FONT,
      undefined,
      {},
      first.chapterCache,
    );

    expect(second.reusedChapters).toBe(3);
    expect(second.recomputedChapters).toBe(0);
    expect(portSecond.measuredIds).toEqual([]);
    expect(second.model.pages).toEqual(first.model.pages);
  });

  it('matches full compute when a chapter is deleted and subsequent chapters shift back', () => {
    const docV1 = makeThreeChapterDoc(30);
    const first = computePageModelIncremental(
      docV1,
      makePort().port,
      DEFAULT_PAGE_SETTINGS,
      DEFAULT_CODE_FONT,
      undefined,
      {},
      null,
    );

    const { 'b-3': _removed, ...remainingBlocks } = docV1.blocks;
    const docV2: NoteDocument = {
      ...docV1,
      revision: 99,
      chapters: docV1.chapters.filter((ch) => ch.id !== 'ch-2'),
      blocks: remainingBlocks,
    };

    const portInc = makePort();
    const incremental = computePageModelIncremental(
      docV2,
      portInc.port,
      DEFAULT_PAGE_SETTINGS,
      DEFAULT_CODE_FONT,
      undefined,
      {},
      first.chapterCache,
    );
    const full = computePageModel(
      docV2,
      makePort().port,
      DEFAULT_PAGE_SETTINGS,
      DEFAULT_CODE_FONT,
      undefined,
    );

    expect(incremental.reusedChapters).toBe(2);
    expect(incremental.recomputedChapters).toBe(0);
    expect(portInc.measuredIds).toEqual([]);
    expect(incremental.model.pages).toEqual(full.pages);
    expect(incremental.model.layout.chapters).toEqual(full.layout.chapters);
  });

  it('resolves the first page containing a selected block for Page view open', () => {
    const doc = makeThreeChapterDoc(30);
    const computed = computePageModel(
      doc,
      makePort().port,
      DEFAULT_PAGE_SETTINGS,
      DEFAULT_CODE_FONT,
      undefined,
    );
    expect(pageNumberForBlock(computed.pages, 'b-1')).toBe(1);
    expect(pageNumberForBlock(computed.pages, 'b-3')).toBe(2);
    expect(pageNumberForBlock(computed.pages, 'b-4')).toBeGreaterThan(2);
    expect(pageNumberForBlock(computed.pages, 'non-existent')).toBeNull();
    expect(pageNumberForBlock(computed.pages, null)).toBeNull();
  });
});
