import { describe, expect, it } from 'vitest';
import type { Document } from '@noteforest/core';
import {
  bulkMoveOrder,
  nextMultiSelection,
  prunedRootBlockIds,
} from '../src/renderer/src/lib/multi-select';

function sampleDoc(): Document {
  return {
    schemaVersion: 2,
    id: 'doc-1',
    title: 'Notes',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    chapters: [{ id: 'ch-1', title: 'Ch 1', topLevelBlockIds: ['b-1', 'b-3', 'b-4'] }],
    blocks: {
      'b-1': { id: 'b-1', content: { type: 'doc', children: [] }, collapsed: false },
      'b-2': { id: 'b-2', content: { type: 'doc', children: [] }, collapsed: false },
      'b-3': { id: 'b-3', content: { type: 'doc', children: [] }, collapsed: false },
      'b-4': { id: 'b-4', content: { type: 'doc', children: [] }, collapsed: false },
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

describe('multi-block selection helpers', () => {
  it('toggles individual blocks with meta-click and seeds from anchor block', () => {
    const order = ['b-1', 'b-2', 'b-3', 'b-4'];
    const first = nextMultiSelection(new Set(), 'b-1', 'b-3', {
      meta: true,
      shift: false,
      visibleOrder: order,
    });
    expect([...first].sort()).toEqual(['b-1', 'b-3']);

    const toggledOff = nextMultiSelection(first, 'b-1', 'b-3', {
      meta: true,
      shift: false,
      visibleOrder: order,
    });
    expect([...toggledOff]).toEqual(['b-1']);
  });

  it('selects contiguous ranges with shift-click', () => {
    const order = ['b-1', 'b-2', 'b-3', 'b-4'];
    const range = nextMultiSelection(new Set(), 'b-1', 'b-3', {
      meta: false,
      shift: true,
      visibleOrder: order,
    });
    expect([...range]).toEqual(['b-1', 'b-2', 'b-3']);

    const reverseRange = nextMultiSelection(new Set(), 'b-4', 'b-2', {
      meta: false,
      shift: true,
      visibleOrder: order,
    });
    expect([...reverseRange]).toEqual(['b-2', 'b-3', 'b-4']);
  });

  it('prunes selected descendants when their ancestor is also selected', () => {
    const doc = sampleDoc();
    const pruned = prunedRootBlockIds(doc, new Set(['b-1', 'b-2', 'b-4']));
    expect(pruned).toEqual(['b-1', 'b-4']);
  });

  it('orders bulk moves top-to-bottom for up and bottom-to-top for down', () => {
    const doc = sampleDoc();
    const sel = new Set(['b-1', 'b-3', 'b-4']);
    expect(bulkMoveOrder(doc, sel, -1)).toEqual(['b-1', 'b-3', 'b-4']);
    expect(bulkMoveOrder(doc, sel, 1)).toEqual(['b-4', 'b-3', 'b-1']);
  });
});
