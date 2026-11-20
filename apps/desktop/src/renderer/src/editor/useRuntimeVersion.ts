import { useCallback, useSyncExternalStore } from 'react';
import type { ContentBlock } from '@noteforest/core';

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
