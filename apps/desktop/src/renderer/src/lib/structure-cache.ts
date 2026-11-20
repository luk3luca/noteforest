/**
 * One structural adjacency index per document snapshot, shared by the editor
 * projection, the outline, node views and edge routing.
 *
 * The renderer never mutates a canonical `Document` in place: every command
 * returns a new snapshot and every node view reads the current one. A WeakMap
 * keyed by the document object is therefore a safe cache, and it keeps node
 * views from re-scanning every branch on each render.
 */

import { createStructureIndex, type Document, type StructureIndex } from '@noteforest/core';

const indexes = new WeakMap<Document, StructureIndex>();

export function structureIndexFor(document: Document): StructureIndex {
  let index = indexes.get(document);
  if (index === undefined) {
    index = createStructureIndex(document);
    indexes.set(document, index);
  }
  return index;
}
