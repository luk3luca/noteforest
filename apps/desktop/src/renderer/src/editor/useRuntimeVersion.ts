import { useCallback, useRef, useSyncExternalStore } from 'react';
import type { Anchor, Branch, ContentBlock } from '@noteforest/core';

/**
 * Subscribe a node view to the canonical runtime revision. ProseMirror only
 * re-renders a React node view when its node or decorations change, so a
 * content/asset commit that changes derived state would otherwise leave the
 * view one revision behind until an unrelated click.
 */
export function useRuntimeVersion(runtime: {
  subscribe: (listener: () => void) => () => void;
  version: number;
} | null): number {
  const subscribe = useCallback(
    (listener: () => void) => runtime?.subscribe(listener) ?? (() => undefined),
    [runtime],
  );
  return useSyncExternalStore(
    subscribe,
    () => runtime?.version ?? 0,
    () => 0,
  );
}

/**
 * The canonical block map as the snapshot.
 *
 * A block view derives anchor markers, callout state and reference chips from
 * the document, not from save status, selection or collapse state. Subscribing
 * to the whole runtime version re-rendered every block on a collapse toggle or
 * a disk-save revision bump. `document.blocks` keeps its identity across a
 * revision-only update (`applyRevision` spreads the document) and changes for
 * every command that can move an anchor or a reference, so it is the narrowest
 * snapshot that cannot go stale.
 */
export function useRuntimeDocumentBlocks(runtime: {
  subscribe: (listener: () => void) => () => void;
  document: { blocks: Record<string, ContentBlock> };
} | null): Record<string, ContentBlock> | null {
  const subscribe = useCallback(
    (listener: () => void) => runtime?.subscribe(listener) ?? (() => undefined),
    [runtime],
  );
  return useSyncExternalStore(
    subscribe,
    () => runtime?.document.blocks ?? null,
    () => null,
  );
}

/**
 * Per-block snapshot counter: bumps only when this block's own content,
 * document branches/anchors, or (if this block has reference branches)
 * `document.blocks` change. Typing in block A no longer re-renders the
 * remaining 900+ BlockBodyView instances.
 */
export function useRuntimeBlockSnapshot(
  runtime: {
    subscribe: (listener: () => void) => () => void;
    document: {
      blocks: Record<string, ContentBlock>;
      branches: Record<string, Branch>;
      anchors: Record<string, Anchor>;
    };
  } | null,
  blockId: string,
): number {
  const subscribe = useCallback(
    (listener: () => void) => runtime?.subscribe(listener) ?? (() => undefined),
    [runtime],
  );
  const cacheRef = useRef<{
    block: ContentBlock | undefined;
    branches: Record<string, Branch> | undefined;
    anchors: Record<string, Anchor> | undefined;
    blocks: Record<string, ContentBlock> | undefined;
    hasRefs: boolean;
    calloutParentId: string | null;
    calloutParentBlock: ContentBlock | undefined;
    token: number;
  }>({
    block: undefined,
    branches: undefined,
    anchors: undefined,
    blocks: undefined,
    hasRefs: false,
    calloutParentId: null,
    calloutParentBlock: undefined,
    token: 0,
  });

  return useSyncExternalStore(
    subscribe,
    () => {
      if (runtime === null) return 0;
      const doc = runtime.document;
      const block = doc.blocks[blockId];
      const prev = cacheRef.current;
      let changed =
        block !== prev.block ||
        doc.branches !== prev.branches ||
        doc.anchors !== prev.anchors;
      let hasRefs = prev.hasRefs;
      let calloutParentId = prev.calloutParentId;
      if (doc.branches !== prev.branches) {
        hasRefs = false;
        calloutParentId = null;
        for (const branch of Object.values(doc.branches)) {
          if (
            branch.role === 'reference' &&
            (branch.source.blockId === blockId || branch.targetBlockId === blockId)
          ) {
            hasRefs = true;
          }
          if (
            branch.role === 'primary' &&
            branch.targetBlockId === blockId &&
            branch.source.anchorId !== undefined
          ) {
            calloutParentId = branch.source.blockId;
          }
        }
      }
      const calloutParentBlock =
        calloutParentId !== null ? doc.blocks[calloutParentId] : undefined;
      if (!changed && hasRefs && doc.blocks !== prev.blocks) {
        changed = true;
      }
      if (!changed && calloutParentBlock !== prev.calloutParentBlock) {
        changed = true;
      }
      if (changed) {
        cacheRef.current = {
          block,
          branches: doc.branches,
          anchors: doc.anchors,
          blocks: doc.blocks,
          hasRefs,
          calloutParentId,
          calloutParentBlock,
          token: prev.token + 1,
        };
      }
      return cacheRef.current.token;
    },
    () => 0,
  );
}

/** O(1) per-block collapse subscription: toggling collapse re-renders only this block row. */
export function useRuntimeBlockCollapsed(
  runtime: {
    subscribe: (listener: () => void) => () => void;
    collapsed: ReadonlySet<string>;
  } | null,
  blockId: string,
): boolean {
  const subscribe = useCallback(
    (listener: () => void) => runtime?.subscribe(listener) ?? (() => undefined),
    [runtime],
  );
  return useSyncExternalStore(
    subscribe,
    () => runtime?.collapsed.has(blockId) ?? false,
    () => false,
  );
}
