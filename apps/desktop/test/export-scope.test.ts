import { describe, expect, it } from 'vitest';
import type { NoteDocument } from '@noteforest/layout';
import {
  filterDocumentToChapter,
  isExportScope,
  parsePageRanges,
} from '../src/shared/export';

function sampleDoc(): NoteDocument {
  return {
    schemaVersion: 2,
    id: 'doc-1',
    title: 'Study Notes',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    chapters: [
      { id: 'ch-1', title: 'Intro', topLevelBlockIds: ['b-1'] },
      { id: 'ch-2', title: 'Logic', topLevelBlockIds: ['b-3'] },
      { id: 'ch-3', title: 'Empty', topLevelBlockIds: [] },
    ],
    blocks: {
      'b-1': {
        id: 'b-1',
        content: { type: 'doc', children: [{ type: 'paragraph', children: [{ type: 'text', text: 'Root 1' }] }] },
        collapsed: false,
      },
      'b-2': {
        id: 'b-2',
        content: { type: 'doc', children: [{ type: 'paragraph', children: [{ type: 'text', text: 'Child 1' }] }] },
        collapsed: false,
      },
      'b-3': {
        id: 'b-3',
        content: { type: 'doc', children: [{ type: 'paragraph', children: [{ type: 'text', text: 'Root 2' }] }] },
        collapsed: false,
      },
    },
    branches: {
      'br-1': {
        id: 'br-1',
        role: 'primary',
        source: { blockId: 'b-1' },
        targetBlockId: 'b-2',
        order: 'a0',
      },
      'br-ref': {
        id: 'br-ref',
        role: 'reference',
        source: { blockId: 'b-2' },
        targetBlockId: 'b-3',
        order: 'a1',
      },
    },
    anchors: {
      'an-1': {
        id: 'an-1',
        kind: 'text',
        blockId: 'b-1',
        selector: { kind: 'text', exact: 'Root' },
        quote: 'Root',
      },
      'an-2': {
        id: 'an-2',
        kind: 'text',
        blockId: 'b-3',
        selector: { kind: 'text', exact: 'Root' },
        quote: 'Root',
      },
    },
    assets: {},
  };
}

describe('PDF export scope helpers', () => {
  it('validates ExportScope payloads', () => {
    expect(isExportScope({ kind: 'all' })).toBe(true);
    expect(isExportScope({ kind: 'chapter', chapterId: 'ch-1' })).toBe(true);
    expect(isExportScope({ kind: 'pages', range: '1-3, 5' })).toBe(true);
    expect(isExportScope({ kind: 'chapter', chapterId: '' })).toBe(false);
    expect(isExportScope({ kind: 'pages', range: '   ' })).toBe(false);
    expect(isExportScope({ kind: 'unknown' })).toBe(false);
    expect(isExportScope(null)).toBe(false);
  });

  it('parses 1-based page ranges with deduplication and validation', () => {
    expect(parsePageRanges('1-3, 5, 2', 10)).toEqual({ ok: true, pages: [1, 2, 3, 5] });
    expect(parsePageRanges(' 4 ', 4)).toEqual({ ok: true, pages: [4] });
    expect(parsePageRanges('2-4', null)).toEqual({ ok: true, pages: [2, 3, 4] });
    expect(parsePageRanges('', 5).ok).toBe(false);
    expect(parsePageRanges('0-2', 5).ok).toBe(false);
    expect(parsePageRanges('4-2', 5).ok).toBe(false);
    expect(parsePageRanges('1-6', 5).ok).toBe(false);
    expect(parsePageRanges('1, , 3', 5).ok).toBe(false);
    expect(parsePageRanges('abc', 5).ok).toBe(false);
  });

  it('filters a document down to one chapter, its descendants, internal branches, and anchors', () => {
    const doc = sampleDoc();
    const ch1 = filterDocumentToChapter(doc, 'ch-1');
    expect(ch1).not.toBeNull();
    expect(ch1!.chapters.map((c) => c.id)).toEqual(['ch-1']);
    expect(Object.keys(ch1!.blocks).sort()).toEqual(['b-1', 'b-2']);
    expect(Object.keys(ch1!.branches)).toEqual(['br-1']); // cross-chapter ref excluded
    expect(Object.keys(ch1!.anchors)).toEqual(['an-1']);

    const ch2 = filterDocumentToChapter(doc, 'ch-2');
    expect(Object.keys(ch2!.blocks)).toEqual(['b-3']);
    expect(Object.keys(ch2!.branches)).toEqual([]);
    expect(Object.keys(ch2!.anchors)).toEqual(['an-2']);

    expect(filterDocumentToChapter(doc, 'ch-3')).toBeNull();
    expect(filterDocumentToChapter(doc, 'missing')).toBeNull();
  });
});
