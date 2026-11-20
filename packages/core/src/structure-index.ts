/**
 * Cached structural adjacency for one document snapshot.
 *
 * The pure helpers in `structure.ts` answer one question at a time and scan
 * every branch per call. Building a whole tree, outlining a 1,000-block
 * document, or projecting one node view per block therefore compounds to
 * $O(N^2)$ branch scans. This index derives the same answers from one pass over
 * the branch map and caches the sorted child lists.
 *
 * One index describes one immutable document snapshot. Command handlers mutate
 * their working clone in place, so they must keep using the pure helpers;
 * read-only consumers (the editor projection, outline, layout, diagnostics) may
 * create one index per snapshot and hold it for the whole build.
 */

import { compareAnchorResolutions, resolveAnchor, type AnchorResolution } from './anchors.js';
import { compareBranches } from './structure.js';
import type { Branch, Document } from './types.js';

const EMPTY_BRANCHES: readonly Branch[] = Object.freeze([]);
const EMPTY_IDS: readonly string[] = Object.freeze([]);

export interface StructureIndex {
  readonly document: Document;
  /** Primary incoming branch for a block, if any. */
  primaryParent(blockId: string): Branch | undefined;
  /** Direct primary children (source is the block itself), branch order. */
  directChildren(parentBlockId: string): readonly Branch[];
  /** Anchored primary children in anchor content order (D3). */
  anchoredChildren(parentBlockId: string): readonly Branch[];
  /** Anchored children first, then direct children: outline order (D3). */
  childBranches(parentBlockId: string): readonly Branch[];
  /** Target IDs of {@link childBranches}. */
  childIds(parentBlockId: string): readonly string[];
  /** Every block in the primary subtree rooted at `blockId`, in outline order. */
  subtreeIds(blockId: string): string[];
  /** True when `candidateBlockId` is the ancestor or inside its subtree. */
  isDescendantOf(ancestorBlockId: string, candidateBlockId: string): boolean;
  /** Root block of a block, following primary parents. */
  topLevelAncestorId(blockId: string): string;
  /** Chapter of a block, or null when it is not placed in one. */
  chapterIdFor(blockId: string): string | null;
  /** Outgoing reference branches, sorted by order then ID. */
  outgoingReferences(blockId: string): readonly Branch[];
  /** Incoming reference branches, sorted by order then ID. */
  incomingReferences(blockId: string): readonly Branch[];
  /** Anchors with at least one live outgoing branch, of any role. */
  linkedAnchorIds(): ReadonlySet<string>;
}

class StructureIndexImpl implements StructureIndex {
  private readonly parents = new Map<string, Branch>();

  private readonly direct = new Map<string, Branch[]>();

  private readonly anchored = new Map<string, Branch[]>();

  private readonly children = new Map<string, Branch[]>();

  private readonly childIdLists = new Map<string, string[]>();

  private readonly referencesOut = new Map<string, Branch[]>();

  private readonly referencesIn = new Map<string, Branch[]>();

  private readonly topLevelChapter = new Map<string, string>();

  private readonly linkedAnchors = new Set<string>();

  private subtreeCache: Map<string, string[]> | null = null;

  constructor(readonly document: Document) {
    const anchoredByParent = new Map<string, Map<string, Branch[]>>();
    for (const branch of Object.values(document.branches)) {
      if (branch.role === 'primary') {
        if (!this.parents.has(branch.targetBlockId)) {
          this.parents.set(branch.targetBlockId, branch);
        }
        const anchorId = branch.source.anchorId;
        if (anchorId === undefined) {
          const list = this.direct.get(branch.source.blockId) ?? [];
          list.push(branch);
          this.direct.set(branch.source.blockId, list);
        } else {
          let byAnchor = anchoredByParent.get(branch.source.blockId);
          if (byAnchor === undefined) {
            byAnchor = new Map();
            anchoredByParent.set(branch.source.blockId, byAnchor);
          }
          const list = byAnchor.get(anchorId) ?? [];
          list.push(branch);
          byAnchor.set(anchorId, list);
        }
      } else {
        const outgoing = this.referencesOut.get(branch.source.blockId) ?? [];
        outgoing.push(branch);
        this.referencesOut.set(branch.source.blockId, outgoing);
        const incoming = this.referencesIn.get(branch.targetBlockId) ?? [];
        incoming.push(branch);
        this.referencesIn.set(branch.targetBlockId, incoming);
      }
      const anchorId = branch.source.anchorId;
      if (anchorId !== undefined && document.blocks[branch.targetBlockId] !== undefined) {
        this.linkedAnchors.add(anchorId);
      }
    }

    for (const list of this.direct.values()) list.sort(compareBranches);
    for (const list of this.referencesOut.values()) list.sort(compareBranches);
    for (const list of this.referencesIn.values()) list.sort(compareBranches);

    // Resolve each anchored source once; the anchor-content comparator used to
    // call `resolveAnchor` for every comparison in the sort.
    for (const [parentId, byAnchor] of anchoredByParent) {
      const resolved = new Map<string, AnchorResolution>();
      for (const anchorId of byAnchor.keys()) {
        resolved.set(anchorId, resolveAnchor(document, anchorId));
      }
      const anchorIds = [...byAnchor.keys()].sort((left, right) => {
        const order = compareAnchorResolutions(
          resolved.get(left) as AnchorResolution,
          resolved.get(right) as AnchorResolution,
        );
        if (order !== 0) return order;
        return left < right ? -1 : left > right ? 1 : 0;
      });
      const list: Branch[] = [];
      for (const anchorId of anchorIds) {
        const branches = byAnchor.get(anchorId) ?? [];
        branches.sort(compareBranches);
        list.push(...branches);
      }
      this.anchored.set(parentId, list);
    }

    for (const chapter of document.chapters) {
      for (const blockId of chapter.topLevelBlockIds) {
        if (!this.topLevelChapter.has(blockId)) this.topLevelChapter.set(blockId, chapter.id);
      }
    }
  }

  primaryParent(blockId: string): Branch | undefined {
    return this.parents.get(blockId);
  }

  directChildren(parentBlockId: string): readonly Branch[] {
    return this.direct.get(parentBlockId) ?? EMPTY_BRANCHES;
  }

  anchoredChildren(parentBlockId: string): readonly Branch[] {
    return this.anchored.get(parentBlockId) ?? EMPTY_BRANCHES;
  }

  childBranches(parentBlockId: string): readonly Branch[] {
    let combined = this.children.get(parentBlockId);
    if (combined === undefined) {
      const anchored = this.anchored.get(parentBlockId);
      const direct = this.direct.get(parentBlockId);
      if (anchored === undefined && direct === undefined) return EMPTY_BRANCHES;
      combined = [...(anchored ?? []), ...(direct ?? [])];
      this.children.set(parentBlockId, combined);
    }
    return combined;
  }

  childIds(parentBlockId: string): readonly string[] {
    let ids = this.childIdLists.get(parentBlockId);
    if (ids === undefined) {
      const branches = this.childBranches(parentBlockId);
      if (branches.length === 0) return EMPTY_IDS;
      ids = branches.map((branch) => branch.targetBlockId);
      this.childIdLists.set(parentBlockId, ids);
    }
    return ids;
  }

  subtreeIds(blockId: string): string[] {
    if (this.subtreeCache === null) this.subtreeCache = new Map();
    const cached = this.subtreeCache.get(blockId);
    if (cached !== undefined) return [...cached];
    const result: string[] = [];
    const stack = [blockId];
    const seen = new Set<string>();
    while (stack.length > 0) {
      const current = stack.pop();
      if (current === undefined || seen.has(current)) continue;
      seen.add(current);
      result.push(current);
      const children = this.childIds(current);
      for (let index = children.length - 1; index >= 0; index -= 1) {
        const child = children[index];
        if (child !== undefined) stack.push(child);
      }
    }
    this.subtreeCache.set(blockId, result);
    return [...result];
  }

  isDescendantOf(ancestorBlockId: string, candidateBlockId: string): boolean {
    let current: string | undefined = candidateBlockId;
    const seen = new Set<string>();
    while (current !== undefined && !seen.has(current)) {
      if (current === ancestorBlockId) return true;
      seen.add(current);
      current = this.parents.get(current)?.source.blockId;
    }
    return false;
  }

  topLevelAncestorId(blockId: string): string {
    const seen = new Set<string>();
    let current = blockId;
    for (;;) {
      if (seen.has(current)) return blockId;
      seen.add(current);
      const parent = this.parents.get(current);
      if (parent === undefined) return current;
      current = parent.source.blockId;
    }
  }

  chapterIdFor(blockId: string): string | null {
    return this.topLevelChapter.get(this.topLevelAncestorId(blockId)) ?? null;
  }

  outgoingReferences(blockId: string): readonly Branch[] {
    return this.referencesOut.get(blockId) ?? EMPTY_BRANCHES;
  }

  incomingReferences(blockId: string): readonly Branch[] {
    return this.referencesIn.get(blockId) ?? EMPTY_BRANCHES;
  }

  linkedAnchorIds(): ReadonlySet<string> {
    return this.linkedAnchors;
  }
}

/** Build one adjacency index for an immutable document snapshot. */
export function createStructureIndex(document: Document): StructureIndex {
  return new StructureIndexImpl(document);
}
