import { describe, expect, it } from 'vitest';
import {
  createEstimatedMeasurement,
  DEFAULT_PAGE_SETTINGS,
  layoutDocument,
  pageLayoutOptions,
  type ContentBlock,
  type NoteDocument,
  type PageSetup,
} from '../src/index.js';

const LANDSCAPE_SETUP: PageSetup = {
  size: 'A4',
  orientation: 'landscape',
  margins: { top: 12, right: 12, bottom: 12, left: 12 },
};

function textBlock(id: string, text: string): ContentBlock {
  return {
    id,
    content: {
      type: 'doc',
      children: [{ type: 'paragraph', children: [{ type: 'text', text }] }],
    },
  };
}

function tableBlock(id: string, cols: number, cellText: string): ContentBlock {
  const row = (prefix: string) => ({
    type: 'tableRow',
    children: Array.from({ length: cols }, (_, index) => ({
      type: 'tableCell',
      children: [{ type: 'paragraph', children: [{ type: 'text', text: `${prefix}${index} ${cellText}` }] }],
    })),
  });
  return {
    id,
    content: {
      type: 'doc',
      children: [{ type: 'table', children: [row('H'), row('C')] }],
    },
  };
}

function makeDoc(
  blocks: Record<string, ContentBlock>,
  topLevelBlockIds: string[],
  branches: NoteDocument['branches'] = {},
): NoteDocument {
  return {
    schemaVersion: 2,
    id: 'width-fill-test',
    title: 'Width fill',
    chapters: [{ id: 'ch1', title: 'Chapter 1', topLevelBlockIds }],
    blocks,
    anchors: {},
    branches,
  };
}

function runLayout(doc: NoteDocument, density = 0.6) {
  const settings = {
    ...DEFAULT_PAGE_SETTINGS,
    setup: LANDSCAPE_SETUP,
    theme: { ...DEFAULT_PAGE_SETTINGS.theme, density, maxCardWidth: 420 },
  };
  const opts = pageLayoutOptions(settings.theme);
  const port = createEstimatedMeasurement(doc, opts);
  const byBlock: Record<string, Array<{ anchorId: string; state: 'resolved'; range: null }>> = {};
  for (const anchor of Object.values(doc.anchors)) {
    const list = byBlock[anchor.blockId] ?? [];
    list.push({ anchorId: anchor.id, state: 'resolved', range: null });
    byBlock[anchor.blockId] = list;
  }
  const anchorView =
    Object.keys(doc.anchors).length > 0
      ? { documentId: doc.id, byBlock }
      : undefined;
  return { layout: layoutDocument(doc, port, opts, settings.setup, anchorView), opts };
}

describe('page width fill & table sizing', () => {
  it('widens a lone long top-level block up to fillCap while keeping short blocks compact', () => {
    const longText = 'word '.repeat(60).trim();
    const doc = makeDoc(
      {
        long: textBlock('long', longText),
        short: textBlock('short', 'Short note'),
      },
      ['long', 'short'],
    );
    const { layout, opts } = runLayout(doc);
    const longBox = layout.blockById['long']!;
    const shortBox = layout.blockById['short']!;

    // Long block grows well past the density-scaled maxContentWidth (252 px).
    expect(longBox.contentWidth).toBeGreaterThan(opts.maxContentWidth + 100);
    // Capped at ~65% of page width / 2.4x maxContentWidth so prose stays readable.
    expect(longBox.width).toBeLessThanOrEqual(opts.maxContentWidth * 2.4 + 20);
    // Short block stays compact.
    expect(shortBox.contentWidth).toBeLessThan(opts.maxContentWidth);
  });

  it('widens a right-placed leaf child without changing x or forcing a wrap', () => {
    const doc = makeDoc(
      {
        p: textBlock('p', 'Parent'),
        c: textBlock('c', 'leaf content '.repeat(35).trim()),
      },
      ['p'],
      {
        b1: { id: 'b1', source: { blockId: 'p' }, targetBlockId: 'c', role: 'primary', order: 'a' },
      },
    );
    const { layout, opts } = runLayout(doc);
    const parent = layout.blockById['p']!;
    const child = layout.blockById['c']!;

    expect(child.placement).toBe('right');
    expect(child.x).toBeGreaterThan(parent.x + parent.width);
    expect(child.contentWidth).toBeGreaterThan(opts.maxContentWidth + 100);
  });

  it('balances row slack proportionally between a tall parent and a right child without wrapping', () => {
    const doc = makeDoc(
      {
        p: textBlock('p', 'long parent '.repeat(25).trim()),
        c: textBlock('c', 'long child '.repeat(15).trim()),
      },
      ['p'],
      {
        b1: { id: 'b1', source: { blockId: 'p' }, targetBlockId: 'c', role: 'primary', order: 'a' },
      },
    );
    const { layout, opts } = runLayout(doc);
    const parent = layout.blockById['p']!;
    const child = layout.blockById['c']!;

    expect(child.placement).toBe('right');
    expect(parent.contentWidth).toBeGreaterThan(opts.maxContentWidth + 50);
    expect(child.contentWidth).toBeGreaterThan(opts.maxContentWidth + 30);
    expect(parent.x + parent.width).toBeLessThan(child.x);
    expect(child.x + child.width).toBeLessThanOrEqual(layout.geometry.contentWidthPx + 0.5);
  });

  it('gives row slack to a tall parent table when its right child is a short 1-line block', () => {
    const doc = makeDoc(
      {
        t: tableBlock('t', 3, 'alpha beta gamma delta'),
        c: textBlock('c', 'Short 1-line note'),
      },
      ['t'],
      {
        b1: { id: 'b1', source: { blockId: 't' }, targetBlockId: 'c', role: 'primary', order: 'a' },
      },
    );
    const { layout, opts } = runLayout(doc);
    const table = layout.blockById['t']!;
    const child = layout.blockById['c']!;

    expect(child.placement).toBe('right');
    expect(table.contentWidth).toBeGreaterThan(opts.maxContentWidth + 150);
    expect(table.x + table.width).toBeLessThan(child.x);
    expect(child.x + child.width).toBeLessThanOrEqual(layout.geometry.contentWidthPx + 0.5);
  });

  it('gives a middle table the majority of row slack ahead of short right grandchildren', () => {
    const doc = makeDoc(
      {
        p: textBlock('p', 'Topic'),
        t: tableBlock('t', 3, 'long table cell content here'),
        g1: textBlock('g1', 'short grandchild note one'),
        g2: textBlock('g2', 'short grandchild note two'),
      },
      ['p'],
      {
        b1: { id: 'b1', source: { blockId: 'p' }, targetBlockId: 't', role: 'primary', order: 'a' },
        b2: { id: 'b2', source: { blockId: 't' }, targetBlockId: 'g1', role: 'primary', order: 'a' },
        b3: { id: 'b3', source: { blockId: 't' }, targetBlockId: 'g2', role: 'primary', order: 'b' },
      },
    );
    const { layout, opts } = runLayout(doc);
    const table = layout.blockById['t']!;
    const g1 = layout.blockById['g1']!;
    const g2 = layout.blockById['g2']!;

    expect(table.placement).toBe('right');
    expect(g1.placement).toBe('right');
    expect(g2.placement).toBe('right');
    expect(table.contentWidth).toBeGreaterThan(opts.maxContentWidth + 100);
    expect(table.x + table.width).toBeLessThan(g1.x);
    expect(g1.x + g1.width).toBeLessThanOrEqual(layout.geometry.contentWidthPx + 0.5);
    expect(g2.x + g2.width).toBeLessThanOrEqual(layout.geometry.contentWidthPx + 0.5);
  });

  it('weights stacked right children by combined height so a short wide table does not crowd them out', () => {
    const longChild = 'long explanation text '.repeat(14).trim();
    const doc = makeDoc(
      {
        t: tableBlock('t', 4, 'alpha beta gamma delta'),
        c1: textBlock('c1', longChild),
        c2: textBlock('c2', longChild),
        c3: textBlock('c3', longChild),
      },
      ['t'],
      {
        b1: { id: 'b1', source: { blockId: 't' }, targetBlockId: 'c1', role: 'primary', order: 'a' },
        b2: { id: 'b2', source: { blockId: 't' }, targetBlockId: 'c2', role: 'primary', order: 'b' },
        b3: { id: 'b3', source: { blockId: 't' }, targetBlockId: 'c3', role: 'primary', order: 'c' },
      },
    );
    const { layout, opts } = runLayout(doc);
    const table = layout.blockById['t']!;
    const c1 = layout.blockById['c1']!;
    const c2 = layout.blockById['c2']!;
    const c3 = layout.blockById['c3']!;

    expect(c1.placement).toBe('right');
    expect(c2.placement).toBe('right');
    expect(c3.placement).toBe('right');
    expect(c1.contentWidth).toBeGreaterThan(opts.maxContentWidth + 40);
    expect(table.x + table.width).toBeLessThan(c1.x);
    expect(c1.x + c1.width).toBeLessThanOrEqual(layout.geometry.contentWidthPx + 0.5);
  });

  it('widens a parent whose children wrapped below and pulls children up without overlap', () => {
    // Make c1 wide enough with a grandchild so the child group wraps below p.
    const doc = makeDoc(
      {
        p: textBlock('p', 'parent prose '.repeat(30).trim()),
        c1: textBlock('c1', 'child '.repeat(30).trim()),
        g1: textBlock('g1', 'grandchild '.repeat(30).trim()),
        g2: textBlock('g2', 'great-grandchild '.repeat(30).trim()),
        g3: textBlock('g3', 'deep '.repeat(30).trim()),
      },
      ['p'],
      {
        b1: { id: 'b1', source: { blockId: 'p' }, targetBlockId: 'c1', role: 'primary', order: 'a' },
        b2: { id: 'b2', source: { blockId: 'c1' }, targetBlockId: 'g1', role: 'primary', order: 'a' },
        b3: { id: 'b3', source: { blockId: 'g1' }, targetBlockId: 'g2', role: 'primary', order: 'a' },
        b4: { id: 'b4', source: { blockId: 'g2' }, targetBlockId: 'g3', role: 'primary', order: 'a' },
      },
    );
    const { layout, opts } = runLayout(doc);
    const parent = layout.blockById['p']!;
    const child = layout.blockById['c1']!;

    expect(child.placement).toBe('below');
    expect(parent.contentWidth).toBeGreaterThan(opts.maxContentWidth + 100);
    expect(child.y).toBeGreaterThanOrEqual(parent.y + parent.height + opts.siblingGap - 0.5);
  });

  it('expands a table whose minContentWidth fits maxContentWidth into free space up to tableCap', () => {
    const doc = makeDoc(
      {
        t: tableBlock('t', 4, 'alpha beta gamma delta'),
      },
      ['t'],
    );
    const { layout, opts } = runLayout(doc);
    const box = layout.blockById['t']!;
    const tableCap = layout.geometry.contentWidthPx * 0.72;

    expect(box.contentWidth).toBeGreaterThan(opts.maxContentWidth + 100);
    expect(box.width).toBeLessThanOrEqual(tableCap + 1);
    expect(layout.defects.filter((d) => d.severity === 'blocking')).toHaveLength(0);
  });

  it('caps a very wide table at tableCap without relaxing to 100% of page width', () => {
    const doc = makeDoc(
      {
        t: tableBlock('t', 6, 'very long column cell value here'),
      },
      ['t'],
    );
    const { layout } = runLayout(doc);
    const box = layout.blockById['t']!;
    const tableCap = layout.geometry.contentWidthPx * 0.72;

    expect(box.width).toBeLessThanOrEqual(tableCap + 1);
    expect(box.width).toBeLessThan(layout.geometry.contentWidthPx - 200);
    expect(layout.defects.filter((d) => d.severity === 'blocking')).toHaveLength(0);
  });

  it('keeps image blocks capped at maxContentWidth instead of widening them', () => {
    const imgBlock: ContentBlock = {
      id: 'img',
      content: {
        type: 'doc',
        children: [{ type: 'image', attrs: { assetId: 'a1', width: 640, height: 360 } }],
      },
    };
    const doc: NoteDocument = {
      ...makeDoc({ img: imgBlock }, ['img']),
      assets: {
        a1: {
          id: 'a1',
          relativePath: 'assets/a1.png',
          mimeType: 'image/png',
          byteLength: 100,
          sha256: '0'.repeat(64),
        },
      },
    };
    const { layout, opts } = runLayout(doc, 1.0);
    const box = layout.blockById['img']!;

    expect(box.contentWidth).toBeLessThanOrEqual(opts.maxContentWidth + 1);
  });

  it('widens a parent block whose anchored callout is placed below it', () => {
    const doc: NoteDocument = {
      ...makeDoc(
        {
          root: textBlock('root', 'Parent'),
          parent: textBlock(
            'parent',
            'L output di nn.LSTM restituisce una tupla dove il secondo elemento e a sua volta una tupla di due tensori (h_n, c_n)!',
          ),
          callout: textBlock(
            'callout',
            'necessari se si vuole salvare un checkpoint o inizializzare un decoder a valle',
          ),
        },
        ['root'],
        {
          'b-parent': {
            id: 'b-parent',
            source: { blockId: 'root' },
            targetBlockId: 'parent',
            role: 'primary',
            order: 'a',
          },
          'b-callout': {
            id: 'b-callout',
            source: { blockId: 'parent', anchorId: 'anc-1' },
            targetBlockId: 'callout',
            role: 'primary',
            order: 'a',
          },
        },
      ),
      anchors: {
        'anc-1': {
          id: 'anc-1',
          blockId: 'parent',
          kind: 'text',
          quote: '(h_n, c_n)',
        },
      },
    };
    const { layout, opts } = runLayout(doc);
    const parentBox = layout.blockById['parent']!;
    const calloutBox = layout.blockById['callout']!;

    expect(calloutBox.role).toBe('callout');
    expect(calloutBox.placement).toBe('below');
    expect(parentBox.contentWidth).toBeGreaterThan(opts.maxContentWidth + 20);
  });
});
