/**
 * Pure ProseMirror selection extraction helpers for "Move selection to child block".
 *
 * 1. `buildExtractedChildDoc`: turns a `[from, to]` slice into a valid canonical
 *    ProseMirror `doc` JSON, wrapping orphan `listItem` nodes back into their
 *    enclosing `bulletList` or `orderedList` (preserving list type & `start`).
 * 2. `deleteExtractedRange`: deletes `[from, to]` from `state` and removes any
 *    dangling empty `listItem` / empty list left behind by extracting all items
 *    of a list, while ensuring the parent document always keeps at least one
 *    valid block node.
 */

import type { Node as ProseNode } from '@tiptap/pm/model';
import type { EditorState } from '@tiptap/pm/state';
import type { PMNode } from './adapter';

function enclosingListAt(
  doc: ProseNode,
  from: number,
  to: number,
): { type: 'bulletList' | 'orderedList'; attrs?: Record<string, unknown> } | null {
  const $from = doc.resolve(from);
  const shared = $from.sharedDepth(to);
  for (let d = shared; d >= 1; d -= 1) {
    const name = $from.node(d).type.name;
    if (name === 'bulletList' || name === 'orderedList') {
      const attrs = $from.node(d).attrs as Record<string, unknown>;
      return {
        type: name,
        ...(Object.keys(attrs).length > 0 ? { attrs: { ...attrs } } : {}),
      };
    }
  }
  // Fallback: check ancestors of `from` if selection crossed out of a list.
  for (let d = $from.depth; d >= 1; d -= 1) {
    const name = $from.node(d).type.name;
    if (name === 'bulletList' || name === 'orderedList') {
      const attrs = $from.node(d).attrs as Record<string, unknown>;
      return {
        type: name,
        ...(Object.keys(attrs).length > 0 ? { attrs: { ...attrs } } : {}),
      };
    }
  }
  return null;
}

/**
 * Wrap any contiguous top-level `listItem` runs in `nodes` into a `bulletList`
 * or `orderedList` node so the resulting `doc` is schema-valid and renders
 * with proper list indentation.
 */
function wrapOrphanListItems(
  nodes: PMNode[],
  listSpec: { type: 'bulletList' | 'orderedList'; attrs?: Record<string, unknown> } | null,
): PMNode[] {
  const listType = listSpec?.type ?? 'bulletList';
  const listAttrs = listSpec?.attrs;
  const out: PMNode[] = [];
  let pendingItems: PMNode[] = [];

  const flush = (): void => {
    if (pendingItems.length === 0) return;
    out.push({
      type: listType,
      ...(listAttrs !== undefined ? { attrs: { ...listAttrs } } : {}),
      content: pendingItems,
    });
    pendingItems = [];
  };

  for (const node of nodes) {
    if (node.type === 'listItem') {
      pendingItems.push(node);
    } else {
      flush();
      out.push(node);
    }
  }
  flush();
  return out;
}

/**
 * Build a schema-valid ProseMirror `doc` JSON from the `[from, to]` slice.
 * Returns `null` when the slice has no content.
 */
export function buildExtractedChildDoc(
  doc: ProseNode,
  from: number,
  to: number,
): PMNode | null {
  const slice = doc.slice(from, to);
  const rawNodes = (slice.content.toJSON() as PMNode[] | null) ?? [];
  if (rawNodes.length === 0) return null;

  const first = doc.type.schema.nodeFromJSON(rawNodes[0]);
  if (first.isInline) {
    return { type: 'doc', content: [{ type: 'paragraph', content: rawNodes }] };
  }

  const hasOrphanListItem = rawNodes.some((node) => node.type === 'listItem');
  const content = hasOrphanListItem
    ? wrapOrphanListItems(rawNodes, enclosingListAt(doc, from, to))
    : rawNodes;

  return { type: 'doc', content };
}

function isEmptyListItem(node: ProseNode): boolean {
  if (node.type.name !== 'listItem') return false;
  if (node.childCount === 0) return true;
  if (node.childCount === 1) {
    const only = node.firstChild!;
    return only.type.name === 'paragraph' && only.content.size === 0;
  }
  return false;
}

/**
 * Delete `[from, to]` from `state` and clean up any empty dangling `listItem`
 * (or entire empty `bulletList`/`orderedList`) left at the deletion point.
 */
export function deleteExtractedRange(
  state: EditorState,
  from: number,
  to: number,
): EditorState {
  const deleteTr = state.tr.delete(from, to);
  const mappedPos = Math.min(deleteTr.mapping.map(from), deleteTr.doc.content.size);
  let next = state.apply(deleteTr);

  // If the deletion collapsed inside an empty listItem, prune that empty item
  // (or its enclosing list if no other items remain).
  const $pos = next.doc.resolve(mappedPos);
  let itemDepth = -1;
  for (let d = $pos.depth; d >= 1; d -= 1) {
    if ($pos.node(d).type.name === 'listItem') {
      itemDepth = d;
      break;
    }
  }
  if (itemDepth < 2) return next;

  const itemNode = $pos.node(itemDepth);
  if (!isEmptyListItem(itemNode)) return next;

  const listDepth = itemDepth - 1;
  const listNode = $pos.node(listDepth);
  if (listNode.type.name !== 'bulletList' && listNode.type.name !== 'orderedList') {
    return next;
  }

  if (listNode.childCount === 1) {
    const listFrom = $pos.before(listDepth);
    const listTo = $pos.after(listDepth);
    const parent = $pos.node(listDepth - 1);
    if (parent.childCount === 1) {
      // Keep a single empty paragraph so the block body remains schema-valid.
      const paragraph = next.schema.nodes['paragraph'];
      if (paragraph !== undefined) {
        next = next.apply(next.tr.replaceWith(listFrom, listTo, paragraph.create()));
      }
    } else {
      next = next.apply(next.tr.delete(listFrom, listTo));
    }
  } else {
    next = next.apply(next.tr.delete($pos.before(itemDepth), $pos.after(itemDepth)));
  }

  return next;
}
