/**
 * Pure ProseMirror selection extraction helpers for "Move selection to child block".
 *
 * 1. `buildExtractedChildDoc`: turns a `[from, to]` slice into a valid canonical
 *    ProseMirror `doc` JSON:
 *    - strips anchor bindings so extracted text never duplicates parent anchors;
 *    - preserves enclosing `codeBlock` (with `language`) for intra-code selections;
 *    - wraps orphan `listItem` nodes back into their enclosing `bulletList`/`orderedList`;
 *    - wraps orphan `tableRow`/`tableCell`/`tableHeader` nodes into a valid `table`.
 * 2. `deleteExtractedRange`: deletes `[from, to]` from `state` and recursively
 *    prunes any dangling empty `listItem` / empty list / empty `blockquote` left
 *    behind, while ensuring the parent document keeps at least one valid block node.
 */

import type { Node as ProseNode } from '@tiptap/pm/model';
import type { EditorState } from '@tiptap/pm/state';
import { stripAnchorBindings, type PMNode } from './adapter';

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

function enclosingCodeBlockAt(
  doc: ProseNode,
  from: number,
  to: number,
): Record<string, unknown> | null {
  const $from = doc.resolve(from);
  const shared = $from.sharedDepth(to);
  for (let d = shared; d >= 1; d -= 1) {
    const node = $from.node(d);
    if (node.type.name === 'codeBlock') {
      const attrs = { ...(node.attrs as Record<string, unknown>) };
      delete attrs['anchorIds'];
      return attrs;
    }
  }
  return null;
}

function wrapOrphanNodes(
  nodes: PMNode[],
  listSpec: { type: 'bulletList' | 'orderedList'; attrs?: Record<string, unknown> } | null,
): PMNode[] {
  const listType = listSpec?.type ?? 'bulletList';
  const listAttrs = listSpec?.attrs;
  const out: PMNode[] = [];
  let pendingItems: PMNode[] = [];
  let pendingRows: PMNode[] = [];
  let pendingCells: PMNode[] = [];

  const flushItems = (): void => {
    if (pendingItems.length === 0) return;
    out.push({
      type: listType,
      ...(listAttrs !== undefined ? { attrs: { ...listAttrs } } : {}),
      content: pendingItems,
    });
    pendingItems = [];
  };

  const flushCells = (): void => {
    if (pendingCells.length === 0) return;
    pendingRows.push({ type: 'tableRow', content: pendingCells });
    pendingCells = [];
  };

  const flushRows = (): void => {
    flushCells();
    if (pendingRows.length === 0) return;
    out.push({ type: 'table', content: pendingRows });
    pendingRows = [];
  };

  for (const node of nodes) {
    if (node.type === 'listItem') {
      flushRows();
      pendingItems.push(node);
    } else if (node.type === 'tableCell' || node.type === 'tableHeader') {
      flushItems();
      pendingCells.push(node);
    } else if (node.type === 'tableRow') {
      flushItems();
      flushCells();
      pendingRows.push(node);
    } else {
      flushItems();
      flushRows();
      out.push(node);
    }
  }
  flushItems();
  flushRows();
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
  let childDoc: PMNode;
  if (first.isInline) {
    const codeAttrs = enclosingCodeBlockAt(doc, from, to);
    childDoc =
      codeAttrs !== null
        ? { type: 'doc', content: [{ type: 'codeBlock', attrs: codeAttrs, content: rawNodes }] }
        : { type: 'doc', content: [{ type: 'paragraph', content: rawNodes }] };
  } else {
    const hasOrphan = rawNodes.some(
      (node) =>
        node.type === 'listItem' ||
        node.type === 'tableRow' ||
        node.type === 'tableCell' ||
        node.type === 'tableHeader',
    );
    const content = hasOrphan
      ? wrapOrphanNodes(rawNodes, enclosingListAt(doc, from, to))
      : rawNodes;
    childDoc = { type: 'doc', content };
  }

  return stripAnchorBindings(childDoc) ?? childDoc;
}

function isEmptyContainer(node: ProseNode): boolean {
  if (node.childCount === 0) return true;
  if (node.childCount === 1) {
    const only = node.firstChild!;
    return only.type.name === 'paragraph' && only.content.size === 0;
  }
  return false;
}

/**
 * Delete `[from, to]` from `state` and recursively clean up any empty dangling
 * `listItem`, empty `bulletList`/`orderedList`, or empty `blockquote` left at
 * the deletion point.
 */
export function deleteExtractedRange(
  state: EditorState,
  from: number,
  to: number,
): EditorState {
  const deleteTr = state.tr.delete(from, to);
  let pos = Math.min(deleteTr.mapping.map(from), deleteTr.doc.content.size);
  let next = state.apply(deleteTr);

  // Iteratively prune empty innermost listItem / list / blockquote containers.
  for (let guard = 0; guard < 8; guard += 1) {
    pos = Math.min(pos, next.doc.content.size);
    const $pos = next.doc.resolve(pos);
    let pruned = false;

    for (let d = $pos.depth; d >= 1; d -= 1) {
      const node = $pos.node(d);
      if (node.type.name === 'listItem' && isEmptyContainer(node) && d >= 2) {
        const listDepth = d - 1;
        const listNode = $pos.node(listDepth);
        if (listNode.type.name === 'bulletList' || listNode.type.name === 'orderedList') {
          if (listNode.childCount === 1) {
            const listFrom = $pos.before(listDepth);
            const listTo = $pos.after(listDepth);
            const parent = $pos.node(listDepth - 1);
            if (parent.childCount === 1 && listDepth === 1) {
              const paragraph = next.schema.nodes['paragraph'];
              if (paragraph !== undefined) {
                const tr = next.tr.replaceWith(listFrom, listTo, paragraph.create());
                pos = Math.min(tr.mapping.map(listFrom), tr.doc.content.size);
                next = next.apply(tr);
              }
              return next;
            }
            const tr = next.tr.delete(listFrom, listTo);
            pos = Math.min(tr.mapping.map(listFrom), tr.doc.content.size);
            next = next.apply(tr);
            pruned = true;
            break;
          }
          const itemFrom = $pos.before(d);
          const tr = next.tr.delete(itemFrom, $pos.after(d));
          pos = Math.min(tr.mapping.map(itemFrom), tr.doc.content.size);
          next = next.apply(tr);
          pruned = true;
          break;
        }
      }
      if (node.type.name === 'blockquote' && isEmptyContainer(node)) {
        const bqFrom = $pos.before(d);
        const bqTo = $pos.after(d);
        const parent = $pos.node(d - 1);
        if (parent.childCount === 1 && d === 1) {
          const paragraph = next.schema.nodes['paragraph'];
          if (paragraph !== undefined) {
            next = next.apply(next.tr.replaceWith(bqFrom, bqTo, paragraph.create()));
          }
          return next;
        }
        const tr = next.tr.delete(bqFrom, bqTo);
        pos = Math.min(tr.mapping.map(bqFrom), tr.doc.content.size);
        next = next.apply(tr);
        pruned = true;
        break;
      }
    }

    if (!pruned) break;
  }

  return next;
}
