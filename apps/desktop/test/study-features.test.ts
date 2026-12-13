import { describe, expect, it } from 'vitest';
import type { ContentNode, Document } from '@noteforest/core';
import {
  blockAccentFromContent,
  contentWithBlockAccent,
  stripCanonicalAnchors,
} from '../src/renderer/src/lib/block-accent';
import { chapterBlockIds, chapterStats } from '../src/renderer/src/lib/tree';

function sampleDoc(): Document {
  return {
    schemaVersion: 2,
    id: 'doc-1',
    title: 'Algorithms',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    chapters: [
      { id: 'ch-1', title: 'Graphs', topLevelBlockIds: ['b-1'] },
      { id: 'ch-2', title: 'DP', topLevelBlockIds: ['b-3'] },
    ],
    blocks: {
      'b-1': {
        id: 'b-1',
        content: {
          type: 'doc',
          children: [{ type: 'paragraph', children: [{ type: 'text', text: 'BFS traverses level by level' }] }],
        },
        collapsed: false,
      },
      'b-2': {
        id: 'b-2',
        content: {
          type: 'doc',
          children: [{ type: 'paragraph', children: [{ type: 'text', text: 'Uses a queue' }] }],
        },
        collapsed: false,
      },
      'b-3': {
        id: 'b-3',
        content: {
          type: 'doc',
          children: [{ type: 'paragraph', children: [{ type: 'text', text: 'Memoization' }] }],
        },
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
    },
    anchors: {},
    assets: {},
  };
}

describe('study power features', () => {
  it('sets, reads, and clears semantic block accent colors', () => {
    const base: ContentNode = {
      type: 'doc',
      children: [{ type: 'paragraph', children: [{ type: 'text', text: 'Theorem 1' }] }],
    };
    expect(blockAccentFromContent(base)).toBeNull();
    const purple = contentWithBlockAccent(base, 'purple');
    expect(blockAccentFromContent(purple)).toBe('purple');
    const cleared = contentWithBlockAccent(purple, null);
    expect(blockAccentFromContent(cleared)).toBeNull();
    expect(cleared.attrs).toBeUndefined();
  });

  it('strips anchor marks and anchorIds when duplicating content', () => {
    const content: ContentNode = {
      type: 'doc',
      attrs: { accent: 'blue' },
      children: [
        {
          type: 'paragraph',
          children: [
            {
              type: 'text',
              text: 'anchored',
              marks: [{ type: 'bold' }, { type: 'anchor', attrs: { anchorIds: ['an-1'] } }],
            },
          ],
        },
        {
          type: 'image',
          attrs: { assetId: 'img-1', anchorIds: ['an-2'] },
        },
      ],
    };
    const stripped = stripCanonicalAnchors(content);
    expect(stripped.attrs).toEqual({ accent: 'blue' });
    expect(stripped.children?.[0]?.children?.[0]?.marks).toEqual([{ type: 'bold' }]);
    expect(stripped.children?.[1]?.attrs).toEqual({ assetId: 'img-1' });
  });

  it('computes accurate block and word counts per chapter', () => {
    const doc = sampleDoc();
    expect(chapterBlockIds(doc, 'ch-1')).toEqual(['b-1', 'b-2']);
    expect(chapterStats(doc, 'ch-1')).toEqual({ blocks: 2, words: 8 });
    expect(chapterStats(doc, 'ch-2')).toEqual({ blocks: 1, words: 1 });
    expect(chapterStats(doc, 'missing')).toEqual({ blocks: 0, words: 0 });
  });
});
