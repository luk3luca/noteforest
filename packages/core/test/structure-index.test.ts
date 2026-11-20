/**
 * Structural adjacency parity (H-31).
 *
 * The cached index is a read-only projection of one immutable snapshot. Every
 * answer must match the pure helpers in `structure.ts`; this test pins that
 * equivalence on a tree with direct children, anchored children, references
 * and a second chapter.
 */

import { describe, expect, it } from 'vitest';
import { createStructureIndex } from '../src/structure-index.js';
import {
  anchoredChildBranches,
  chapterIdForBlock,
  directChildBranches,
  directChildIds,
  isDescendantOf,
  primaryBranches,
  primaryParentBranch,
  subtreeBlockIds,
  topLevelAncestorId,
} from '../src/structure.js';
import type { Anchor, Branch, Document } from '../src/types.js';
import { addChild, addTopLevel, deterministicContext, newDocument } from './helpers.js';

interface Fixture {
  document: Document;
  a: string;
  b: string;
  c: string;
  d: string;
  e: string;
  f: string;
}

function fixture(): Fixture {
  const context = deterministicContext();
  let document = newDocument(context);
  const a = addTopLevel(document, 'A', context);
  document = a.document;
  const b = addChild(document, a.blockId, 'B', context);
  document = b.document;
  const c = addChild(document, b.blockId, 'C', context);
  document = c.document;
  const d = addTopLevel(document, 'D', context);
  document = d.document;
  const e = addChild(document, d.blockId, 'E', context);
  document = e.document;

  const f = addTopLevel(document, 'F', context);
  document = f.document;
  const secondChapterId = deterministicContext(5000).newId();
  document.chapters.push({ id: secondChapterId, title: 'Second', topLevelBlockIds: [] });
  const second = document.chapters[1];
  const secondRoot = f.blockId;
  if (second !== undefined) {
    const first = document.chapters[0];
    if (first !== undefined) {
      const index = first.topLevelBlockIds.indexOf(secondRoot);
      if (index >= 0) first.topLevelBlockIds.splice(index, 1);
    }
    second.topLevelBlockIds.push(secondRoot);
  }

  // Two anchors on A, each with a primary child: outline order is anchor
  // content order, then branch order inside the anchor.
  const anchors: Anchor[] = [
    {
      id: 'anchor-late',
      blockId: a.blockId,
      kind: 'text',
      selector: { kind: 'text', quote: 'late', occurrenceHint: 1 },
      quote: 'late',
      occurrenceHint: 1,
    },
    {
      id: 'anchor-early',
      blockId: a.blockId,
      kind: 'text',
      selector: { kind: 'text', quote: 'alpha', occurrenceHint: 1 },
      quote: 'alpha',
      occurrenceHint: 1,
    },
  ];
  for (const anchor of anchors) document.anchors[anchor.id] = anchor;
  const anchored: Branch[] = [
    {
      id: 'branch-late',
      source: { blockId: a.blockId, anchorId: 'anchor-late' },
      targetBlockId: d.blockId,
      role: 'primary',
      order: 'm',
    },
    {
      id: 'branch-early-b',
      source: { blockId: a.blockId, anchorId: 'anchor-early' },
      targetBlockId: e.blockId,
      role: 'primary',
      order: 'b',
    },
    {
      id: 'branch-early-a',
      source: { blockId: a.blockId, anchorId: 'anchor-early' },
      targetBlockId: c.blockId,
      role: 'primary',
      order: 'a',
    },
  ];
  for (const branch of anchored) document.branches[branch.id] = branch;
  document.branches['reference-b-c'] = {
    id: 'reference-b-c',
    source: { blockId: b.blockId },
    targetBlockId: c.blockId,
    role: 'reference',
    order: 'm',
  };
  document.branches['reference-c-a'] = {
    id: 'reference-c-a',
    source: { blockId: c.blockId, anchorId: 'anchor-early' },
    targetBlockId: a.blockId,
    role: 'reference',
    order: 'n',
  };
  // An orphan pointer must not keep an idle anchor alive.
  document.branches['reference-orphan'] = {
    id: 'reference-orphan',
    source: { blockId: a.blockId, anchorId: 'anchor-late' },
    targetBlockId: 'missing',
    role: 'reference',
    order: 'z',
  };
  return {
    document,
    a: a.blockId,
    b: b.blockId,
    c: c.blockId,
    d: d.blockId,
    e: e.blockId,
    f: f.blockId,
  };
}

describe('structure index parity', () => {
  it('matches every pure structural helper', () => {
    const { document } = fixture();
    const index = createStructureIndex(document);
    const ids = Object.keys(document.blocks);
    for (const id of ids) {
      expect(index.primaryParent(id)?.id).toBe(primaryParentBranch(document, id)?.id);
      expect(index.directChildren(id).map((branch) => branch.id)).toEqual(
        directChildBranches(document, id).map((branch) => branch.id),
      );
      expect(index.anchoredChildren(id).map((branch) => branch.id)).toEqual(
        anchoredChildBranches(document, id).map((branch) => branch.id),
      );
      expect([...index.childIds(id)]).toEqual(directChildIds(document, id));
      expect(index.subtreeIds(id)).toEqual(subtreeBlockIds(document, id));
      expect(index.topLevelAncestorId(id)).toBe(topLevelAncestorId(document, id));
      expect(index.chapterIdFor(id)).toBe(chapterIdForBlock(document, id));
      for (const candidate of ids) {
        expect(index.isDescendantOf(id, candidate)).toBe(
          subtreeBlockIds(document, id).includes(candidate),
        );
      }
    }
    const { b } = fixture();
    expect(index.outgoingReferences(b).map((branch) => branch.id)).toEqual(
      Object.values(document.branches)
        .filter(
          (branch) => branch.role === 'reference' && branch.source.blockId === b,
        )
        .sort((left, right) =>
          left.order !== right.order
            ? left.order < right.order
              ? -1
              : 1
            : left.id < right.id
              ? -1
              : left.id > right.id
                ? 1
                : 0,
        )
        .map((branch) => branch.id),
    );
  });

  it('keeps anchored children order and live-anchor membership', () => {
    const { document, a } = fixture();
    const index = createStructureIndex(document);
    const anchored = index.anchoredChildren(a).map((branch) => branch.id);
    expect(anchored).toEqual(['branch-early-a', 'branch-early-b', 'branch-late']);
    const branches = Object.values(document.branches).filter(
      (branch) =>
        branch.source.anchorId !== undefined &&
        document.blocks[branch.targetBlockId] !== undefined,
    );
    const expected = new Set(branches.map((branch) => branch.source.anchorId));
    expect([...index.linkedAnchorIds()].sort()).toEqual([...expected].sort());
    // The third anchored branch points at a block that also has a direct
    // parent, but the index never rewrites the branch; it only reads it.
    expect(primaryBranches(document)).toHaveLength(6);
  });
});
