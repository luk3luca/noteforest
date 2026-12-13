import type { Document } from '@noteforest/core';
import { ancestorPath, visibleBlockIds } from './tree';

export interface MultiSelectClickOptions {
  meta: boolean;
  shift: boolean;
  visibleOrder: readonly string[];
}

/**
 * Compute the next set of multi-selected block IDs after a modified click
 * (`⌘/Ctrl+Click` toggle or `Shift+Click` contiguous range).
 */
export function nextMultiSelection(
  current: ReadonlySet<string>,
  anchorId: string | null,
  clickedId: string,
  options: MultiSelectClickOptions,
): Set<string> {
  if (options.shift && anchorId !== null && options.visibleOrder.length > 0) {
    const startIdx = options.visibleOrder.indexOf(anchorId);
    const endIdx = options.visibleOrder.indexOf(clickedId);
    if (startIdx >= 0 && endIdx >= 0) {
      const low = Math.min(startIdx, endIdx);
      const high = Math.max(startIdx, endIdx);
      const next = options.meta ? new Set(current) : new Set<string>();
      for (let i = low; i <= high; i += 1) {
        next.add(options.visibleOrder[i]!);
      }
      return next;
    }
  }

  const next = new Set(current);
  if (next.size === 0 && anchorId !== null && anchorId !== clickedId) {
    next.add(anchorId);
  }
  if (next.has(clickedId)) {
    next.delete(clickedId);
  } else {
    next.add(clickedId);
  }
  return next;
}

/**
 * Return only the outermost selected block IDs in document traversal order,
 * dropping any selected block that is already a descendant of another selected
 * block so bulk move/indent/outdent/delete never double-operate on subtrees.
 */
export function prunedRootBlockIds(
  document: Document,
  selectedIds: ReadonlySet<string>,
): string[] {
  if (selectedIds.size === 0) return [];
  const ordered = visibleBlockIds(document, new Set<string>());
  const out: string[] = [];
  for (const id of ordered) {
    if (!selectedIds.has(id)) continue;
    const ancestors = ancestorPath(document, id);
    // `ancestorPath` includes `id` itself as the last entry.
    const hasSelectedAncestor = ancestors
      .slice(0, -1)
      .some((ancestorId) => selectedIds.has(ancestorId));
    if (!hasSelectedAncestor) out.push(id);
  }
  return out;
}

/**
 * Execution order for bulk sibling reorder: moving up (`-1`) processes top to
 * bottom; moving down (`+1`) processes bottom to top so adjacent selected
 * siblings shift cleanly together.
 */
export function bulkMoveOrder(
  document: Document,
  selectedIds: ReadonlySet<string>,
  direction: -1 | 1,
): string[] {
  const roots = prunedRootBlockIds(document, selectedIds);
  return direction < 0 ? roots : [...roots].reverse();
}
