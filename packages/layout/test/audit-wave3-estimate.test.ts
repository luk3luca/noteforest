/**
 * Wave 3 audit — M-18 estimator regressions.
 *
 * The estimator records a segment's real node path so a nested list can be
 * addressed from the measured segment, and it computes table columns without
 * spreading one argument per row.
 */

import { describe, expect, it } from 'vitest';
import { createEstimatedMeasurement } from '../src/estimate.js';
import type { ContentNode, NoteDocument } from '../src/types.js';

function paragraph(text: string): ContentNode {
  return { type: 'paragraph', children: [{ type: 'text', text }] };
}

function documentWith(content: ContentNode): NoteDocument {
  return {
    schemaVersion: 2,
    id: 'estimate-wave3',
    title: 'Estimate wave 3',
    blocks: { block: { id: 'block', content } },
    anchors: {},
    branches: {},
    chapters: [{ id: 'chapter', title: 'One', topLevelBlockIds: ['block'] }],
    assets: {},
  };
}

describe('M-18 estimated segments', () => {
  it('records the nested list index inside its list item, not the filtered index', () => {
    const list: ContentNode = {
      type: 'bulletList',
      children: [
        {
          type: 'listItem',
          children: [
            paragraph('one'),
            {
              type: 'bulletList',
              children: [{ type: 'listItem', children: [paragraph('nested')] }],
            },
          ],
        },
      ],
    };
    const document = documentWith({ type: 'doc', children: [list] });
    const measurement = createEstimatedMeasurement(document).measure(
      document.blocks['block']!,
      { kind: 'max-content' },
    );
    const items = measurement.segments.filter((segment) => segment.kind === 'list-item');
    expect(items).toHaveLength(2);
    expect(items[0]?.nodePath).toEqual([0, 0]);
    // The nested list is the second child of the item (after the paragraph).
    expect(items[1]?.nodePath).toEqual([0, 0, 1, 0]);
  });

  it('sizes a ragged table from its widest row', () => {
    const table: ContentNode = {
      type: 'table',
      children: [
        {
          type: 'tableRow',
          children: [
            { type: 'tableHeader', children: [paragraph('a')] },
            { type: 'tableHeader', children: [paragraph('b')] },
          ],
        },
        {
          type: 'tableRow',
          children: [
            { type: 'tableCell', children: [paragraph('1')] },
            { type: 'tableCell', children: [paragraph('2')] },
            { type: 'tableCell', children: [paragraph('3')] },
          ],
        },
      ],
    };
    const document = documentWith({ type: 'doc', children: [paragraph('intro'), table] });
    const measurement = createEstimatedMeasurement(document).measure(
      document.blocks['block']!,
      { kind: 'max-content' },
    );
    const columns = measurement.tableColumns['1'];
    expect(columns).toHaveLength(3);
    expect(columns?.every((width) => width > 0)).toBe(true);
    const rows = measurement.segments.filter((segment) => segment.kind === 'table-row');
    expect(rows.map((row) => row.nodePath)).toEqual([
      [1, 0],
      [1, 1],
    ]);
    expect(rows.map((row) => row.rowIndex)).toEqual([0, 1]);
  });
});
