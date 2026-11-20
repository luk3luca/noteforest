import { describe, expect, it } from 'vitest';
import {
  buildBlockAnchorIndex,
  createContext,
  createDocument,
  executeCommand,
  inspectAnchorBinding,
  isLegalMove,
  plainTextProjection,
  planDuplicateSubtree,
  resolveAnchor,
  validateDocument,
  type Branch,
  type ContentNode,
  type Document,
  type DocumentCommand,
} from '../src/index.js';
import { isSafeAssetPath } from '../src/commands/asset.js';

function paragraph(text: string): ContentNode {
  return {
    type: 'doc',
    children: [{ type: 'paragraph', children: [{ type: 'text', text }] }],
  };
}

function run(document: Document, command: DocumentCommand, context = createContext()) {
  const result = executeCommand(document, command, { context });
  if (!result.ok) throw new Error(`${result.code}: ${result.message}`);
  return result.document;
}

describe('Wave 1 audit: commands, anchors, and validation', () => {
  it('H-12: branch moveHere/demote and block merge do not self-collide on destination port', () => {
    const context = createContext();
    let doc = createDocument({ title: 'H-12' }, context);
    const ch = doc.chapters[0]?.id ?? '';
    doc = run(doc, {
      type: 'block.create',
      blockId: 'p1',
      content: paragraph('Parent 1'),
      placement: { kind: 'top-level', chapterId: ch },
    }, context);
    doc = run(doc, {
      type: 'block.create',
      blockId: 'p2',
      content: paragraph('Parent 2'),
      placement: { kind: 'top-level', chapterId: ch },
    }, context);
    doc = run(doc, {
      type: 'block.create',
      blockId: 'c1',
      content: paragraph('Child 1'),
      placement: { kind: 'child', parentBlockId: 'p1' },
    }, context);
    doc = run(doc, {
      type: 'block.create',
      blockId: 'c2',
      content: paragraph('Child 2'),
      placement: { kind: 'child', parentBlockId: 'p2' },
    }, context);
    // p1 -> c2 reference branch has order 'm', p1 -> c1 primary branch also has order 'm'.
    doc = run(doc, {
      type: 'branch.create',
      branchId: 'ref-p1-c2',
      sourceBlockId: 'p1',
      targetBlockId: 'c2',
      role: 'reference',
    }, context);

    const branches = (d: Document): Branch[] => Object.values(d.branches);
    const existingPrimaryOrder = branches(doc).find(
      (b) => b.source.blockId === 'p1' && b.targetBlockId === 'c1',
    )?.order;
    expect(existingPrimaryOrder).toBe('m');

    // Promote ref-p1-c2 via moveHere: must NOT renormalize p1 -> c1 from 'm' to 'i'.
    const moved = run(doc, { type: 'branch.moveHere', branchId: 'ref-p1-c2' }, context);
    const afterMoveHere = branches(moved).find(
      (b) => b.source.blockId === 'p1' && b.targetBlockId === 'c1',
    )?.order;
    expect(afterMoveHere).toBe('m');

    // Demote primary back to reference when a reference already has 'm': must NOT renormalize.
    let doc2 = run(doc, {
      type: 'branch.create',
      branchId: 'ref-p2-c1',
      sourceBlockId: 'p2',
      targetBlockId: 'c1',
      role: 'reference',
    }, context);
    const p2PrimaryId =
      branches(doc2).find(
        (b) => b.source.blockId === 'p2' && b.targetBlockId === 'c2' && b.role === 'primary',
      )?.id ?? '';
    doc2 = run(doc2, { type: 'branch.demote', branchId: p2PrimaryId }, context);
    expect(doc2.branches['ref-p2-c1']?.order).toBe('m');
    expect(doc2.branches[p2PrimaryId]?.order).not.toBe('m');

    // Block merge: p1 (with c1 at 'm') + p2 (with c2 at 'm') -> c1 keeps 'm', c2 appends after 'm'.
    const merged = run(doc, { type: 'block.merge', blockId: 'p2', intoBlockId: 'p1' }, context);
    const c1Order = branches(merged).find((b) => b.targetBlockId === 'c1')?.order;
    const c2Order = branches(merged).find((b) => b.targetBlockId === 'c2')?.order ?? '';
    expect(c1Order).toBe('m');
    expect(c2Order > 'm').toBe(true);
  });

  it('H-13: validates formula/image selections and clears repairFlags on anchor repair', () => {
    const context = createContext();
    let doc = createDocument({ title: 'H-13' }, context);
    const ch = doc.chapters[0]?.id ?? '';
    const assetId = 'a'.repeat(64);
    doc = run(doc, {
      type: 'asset.add',
      asset: { id: assetId, path: `assets/${assetId}`, mime: 'image/png', sizeBytes: 10 },
    }, context);
    doc = run(doc, {
      type: 'block.create',
      blockId: 'b1',
      content: {
        type: 'doc',
        children: [
          { type: 'paragraph', children: [{ type: 'text', text: 'hello world' }] },
          { type: 'mathBlock', attrs: { latex: 'x + y' } },
          { type: 'image', attrs: { assetId } },
        ],
      },
      placement: { kind: 'top-level', chapterId: ch },
    }, context);

    // Invalid image assetId rejected on create.
    const badImg = executeCommand(doc, {
      type: 'anchor.create',
      blockId: 'b1',
      kind: 'image',
      selector: {
        kind: 'image',
        assetId: 'b'.repeat(64),
        rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
        point: false,
      },
      binding: {
        kind: 'image',
        nodePath: [2],
        assetId: 'b'.repeat(64),
        rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
        point: false,
      },
    }, { context });
    expect(badImg.ok).toBe(false);

    // Valid text anchor with stale repairFlags + split text nodes gets cleaned on repair.
    doc = run(doc, {
      type: 'anchor.create',
      anchorId: 'anc-1',
      blockId: 'b1',
      kind: 'text',
      selector: { kind: 'text', quote: 'hello' },
      binding: { kind: 'text', ranges: [{ nodePath: [0, 0], start: 0, end: 5 }] },
    }, context);
    doc.anchors['anc-1']!.repairFlags = ['split-inside-anchor'];
    doc = run(doc, {
      type: 'anchor.repair',
      anchorId: 'anc-1',
      selector: { kind: 'text', quote: 'world', prefix: 'hello ' },
      binding: { kind: 'text', ranges: [{ nodePath: [0, 1], start: 1, end: 6 }] },
    }, context);
    expect(doc.anchors['anc-1']?.repairFlags).toBeUndefined();
    expect(doc.blocks['b1']?.content.children?.[0]?.children).toHaveLength(2);
  });

  it('H-14: plainTextProjection emits closing barriers for tableCell and block-level image', () => {
    const content: ContentNode = {
      type: 'doc',
      children: [
        {
          type: 'table',
          children: [
            {
              type: 'tableRow',
              children: [
                {
                  type: 'tableCell',
                  children: [{ type: 'paragraph', children: [{ type: 'text', text: 'cell' }] }],
                },
              ],
            },
          ],
        },
        { type: 'image', attrs: { assetId: 'a'.repeat(64), alt: 'diagram' } },
        { type: 'paragraph', children: [{ type: 'text', text: 'after' }] },
      ],
    };
    const projection = plainTextProjection(content);
    const cellBarriers = projection.barriers.filter((b) => b.kind === 'table-cell');
    const imageBarriers = projection.barriers.filter((b) => b.kind === 'block-atomic');
    expect(cellBarriers.length).toBe(2);
    expect(cellBarriers[1]!.offset).toBeGreaterThan(cellBarriers[0]!.offset);
    expect(imageBarriers.length).toBe(2);
    expect(imageBarriers[1]!.offset).toBeGreaterThan(imageBarriers[0]!.offset);

    // Binding across cell into paragraph triggers crosses-barrier.
    const bound: ContentNode = structuredClone(content);
    bound.children![0]!.children![0]!.children![0]!.children![0]!.children![0]!.marks = [
      { type: 'anchor', attrs: { anchorId: 'a1' } },
    ];
    bound.children![2]!.children![0]!.marks = [{ type: 'anchor', attrs: { anchorId: 'a1' } }];
    const inspection = inspectAnchorBinding(buildBlockAnchorIndex('b1', bound), 'a1');
    expect(inspection.reason).toBe('crosses-barrier');
  });

  it('H-15: resolveTextFallback disambiguates boundary anchors and skips non-text ranges', () => {
    const context = createContext();
    let doc = createDocument({ title: 'H-15' }, context);
    const ch = doc.chapters[0]?.id ?? '';
    doc = run(doc, {
      type: 'block.create',
      blockId: 'b1',
      content: {
        type: 'doc',
        children: [
          {
            type: 'paragraph',
            children: [
              { type: 'text', text: 'alpha middle ' },
              { type: 'inlineMath', attrs: { latex: 'alpha' } },
              { type: 'text', text: ' alpha' },
            ],
          },
        ],
      },
      placement: { kind: 'top-level', chapterId: ch },
    }, context);

    doc = run(doc, {
      type: 'block.create',
      blockId: 'target1',
      content: paragraph('Target'),
      placement: { kind: 'top-level', chapterId: ch },
    }, context);

    // Boundary anchor at start: prefix omitted, suffix present -> resolves uniquely via suffix.
    const boundaryAnchor = {
      id: 'anc-boundary',
      blockId: 'b1',
      kind: 'text' as const,
      selector: { kind: 'text', quote: 'alpha', suffix: ' middle alpha alpha' },
      createdAt: context.now(),
    };
    doc.anchors['anc-boundary'] = boundaryAnchor;
    doc.branches['br-boundary'] = {
      id: 'br-boundary',
      source: { blockId: 'b1', anchorId: 'anc-boundary' },
      targetBlockId: 'target1',
      role: 'reference',
      order: 'm',
    };
    const res1 = resolveAnchor(doc, boundaryAnchor);
    expect(res1.state).toBe('resolved');
    expect(res1.resolved?.range.kind).toBe('text');
    if (res1.resolved?.range.kind === 'text') {
      expect(res1.resolved.range.ranges.length).toBeGreaterThan(0);
    }

    // Quote that only exists inside inlineMath LaTeX must NOT resolve with ranges: [].
    const mathOnlyAnchor = {
      id: 'anc-math-only',
      blockId: 'b1',
      kind: 'text' as const,
      selector: { kind: 'text', quote: 'gamma' },
      createdAt: context.now(),
    };
    doc.anchors['anc-math-only'] = mathOnlyAnchor;
    doc.branches['br-math'] = {
      id: 'br-math',
      source: { blockId: 'b1', anchorId: 'anc-math-only' },
      targetBlockId: 'target1',
      role: 'reference',
      order: 'n',
    };
    doc.blocks['b1']!.content.children![0]!.children![1]!.attrs = { latex: 'gamma' };
    const res2 = resolveAnchor(doc, mathOnlyAnchor);
    expect(res2.state).toBe('broken');
  });

  it('M-06: applyBlockMove aligns with resolvePlacement, honors atIndex, dedupes refs, and aligns isLegalMove', () => {
    const context = createContext();
    let doc = createDocument({ title: 'M-06' }, context);
    const ch = doc.chapters[0]?.id ?? '';
    doc = run(doc, {
      type: 'block.create',
      blockId: 'p1',
      content: paragraph('Parent'),
      placement: { kind: 'top-level', chapterId: ch },
    }, context);
    doc = run(doc, {
      type: 'block.create',
      blockId: 'p2',
      content: paragraph('Other'),
      placement: { kind: 'top-level', chapterId: ch },
    }, context);
    doc = run(doc, {
      type: 'anchor.create',
      anchorId: 'a1',
      blockId: 'p1',
      kind: 'text',
      selector: { kind: 'text', quote: 'Parent' },
      binding: { kind: 'text', ranges: [{ nodePath: [0, 0], start: 0, end: 6 }] },
    }, context);
    doc = run(doc, {
      type: 'branch.createFromSelection',
      blockId: 'p1',
      kind: 'text',
      binding: { kind: 'text', ranges: [{ nodePath: [0, 0], start: 0, end: 6 }] },
      target: { kind: 'new', blockId: 'c1', content: paragraph('Anchored 1') },
    }, context);
    doc = run(doc, {
      type: 'branch.createFromSelection',
      blockId: 'p1',
      kind: 'text',
      binding: { kind: 'text', ranges: [{ nodePath: [0, 0], start: 0, end: 6 }] },
      target: { kind: 'new', blockId: 'c2', content: paragraph('Anchored 2') },
    }, context);

    const branches = (d: Document): Branch[] => Object.values(d.branches);

    // Move p2 relative to anchored sibling c1 -> succeeds (places under p1 direct children).
    doc = run(doc, {
      type: 'block.move',
      blockId: 'p2',
      to: { kind: 'sibling', siblingBlockId: 'c1', after: true },
    }, context);
    expect(branches(doc).find((b) => b.targetBlockId === 'p2')?.source).toEqual({
      blockId: 'p1',
    });

    // Honor atIndex on same-parent anchored move: move c2 to index 0 before c1.
    doc = run(doc, {
      type: 'block.move',
      blockId: 'c2',
      to: { kind: 'child', parentBlockId: 'p1', atIndex: 0 },
    }, context);
    const c1Order = branches(doc).find((b) => b.targetBlockId === 'c1')?.order ?? '';
    const c2Order = branches(doc).find((b) => b.targetBlockId === 'c2')?.order ?? '';
    expect(c2Order < c1Order).toBe(true);

    // isLegalMove rejects empty-chapter move of sole root p1.
    expect(isLegalMove(doc, 'p1', { kind: 'child', parentBlockId: 'p2' })).toBe(false);
    // isLegalMove rejects cross-port sibling move (p2 direct child vs c1 anchored child).
    expect(isLegalMove(doc, 'p2', { kind: 'sibling', siblingBlockId: 'c1' })).toBe(false);

    // Moving a block under a parent that already has a reference edge to it dedupes the reference.
    doc = run(doc, {
      type: 'block.create',
      blockId: 'p3',
      content: paragraph('Third'),
      placement: { kind: 'top-level', chapterId: ch },
    }, context);
    doc = run(doc, {
      type: 'branch.create',
      branchId: 'ref-p1-p3',
      sourceBlockId: 'p1',
      targetBlockId: 'p3',
      role: 'reference',
    }, context);
    doc = run(doc, {
      type: 'block.move',
      blockId: 'p3',
      to: { kind: 'child', parentBlockId: 'p1' },
    }, context);
    expect(doc.branches['ref-p1-p3']).toBeUndefined();
    expect(validateDocument(doc).ok).toBe(true);
  });

  it('M-10: chapter.delete, validation, asset path, and planDuplicateSubtree hardening', () => {
    const context = createContext();
    let doc = createDocument({ title: 'M-10' }, context);
    const ch1 = doc.chapters[0]?.id ?? '';
    doc = run(doc, { type: 'chapter.create', chapterId: 'ch2', title: 'Two' }, context);

    // Unknown blockHandling.kind rejected.
    const badChapter = executeCommand(
      doc,
      {
        type: 'chapter.delete',
        chapterId: 'ch2',
        blockHandling: { kind: 'bogus' } as unknown as { kind: 'delete-blocks' },
      },
      { context },
    );
    expect(badChapter.ok).toBe(false);

    // Single top-level-block-has-parent error in validation.ts.
    doc = run(doc, {
      type: 'block.create',
      blockId: 'b1',
      content: paragraph('Root'),
      placement: { kind: 'top-level', chapterId: ch1 },
    }, context);
    doc = run(doc, {
      type: 'block.create',
      blockId: 'b2',
      content: paragraph('Child'),
      placement: { kind: 'child', parentBlockId: 'b1' },
    }, context);
    const invalid = structuredClone(doc);
    invalid.chapters[0]!.topLevelBlockIds.push('b2');
    const report = validateDocument(invalid);
    const dupErrors = report.errors.filter((e) => e.code === 'top-level-block-has-parent');
    expect(dupErrors).toHaveLength(1);

    // isSafeAssetPath rejects trailing slash, dot, double slash, backslash.
    expect(isSafeAssetPath('assets/abc')).toBe(true);
    expect(isSafeAssetPath('assets/')).toBe(false);
    expect(isSafeAssetPath('assets/.')).toBe(false);
    expect(isSafeAssetPath('assets//x')).toBe(false);
    expect(isSafeAssetPath('assets\\x')).toBe(false);

    // planDuplicateSubtree catches throwing newId during branch allocation.
    let count = 0;
    const dup = planDuplicateSubtree(doc, 'b1', {
      newId: () => {
        count += 1;
        if (count > 2) throw new Error('id factory exploded');
        return `id-${count}`;
      },
    });
    expect(dup.ok).toBe(false);
  });
});
