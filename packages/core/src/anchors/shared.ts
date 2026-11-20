/**
 * Shared constants, pure helpers, and cross-module types for the anchor model.
 *
 * Everything here is used by more than one of the `anchors/` modules, which is
 * why it lives outside any single one of them. Nothing here mutates its inputs.
 * The helpers exported below that are *not* listed in `anchors.ts` are internal
 * to the `anchors/` family and are not part of the public `@noteforest/core`
 * surface.
 */

import type { AnchorKind, ContentNode, JsonObject } from '../types.js';
import { isRecord, isString } from '../guards.js';

export const ANCHOR_MARK_TYPE = 'anchor';
export const ANCHOR_IDS_ATTR = 'anchorIds';
export const LEGACY_ANCHOR_ID_ATTR = 'anchorId';
export const IMAGE_PLACEHOLDER = '\uFFFC';

export const ANCHOR_KINDS: readonly AnchorKind[] = ['text', 'formula', 'code', 'image'];
export const ATOMIC_ANCHOR_NODE_TYPES = ['mathBlock', 'inlineMath', 'codeBlock', 'image'] as const;
export const FORMULA_NODE_TYPES = ['mathBlock', 'inlineMath'] as const;
export const BLOCK_PARENT_TYPES = new Set([
  'doc',
  'blockquote',
  'listItem',
  'bulletList',
  'orderedList',
  'table',
  'tableRow',
  'tableCell',
  'tableHeader',
]);
export const TABLE_CELL_TYPES = new Set(['tableCell', 'tableHeader']);
export const BLOCK_LEAF_TYPES = new Set([
  'paragraph',
  'heading',
  'mathBlock',
  'codeBlock',
  'image',
  'horizontalRule',
]);

export function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function isKnownAnchorKind(value: unknown): value is AnchorKind {
  return typeof value === 'string' && (ANCHOR_KINDS as readonly string[]).includes(value);
}

export function isFormulaNodeType(nodeType: string): boolean {
  return (FORMULA_NODE_TYPES as readonly string[]).includes(nodeType);
}

/** Valid child nodes with their original indices; malformed children are skipped. */
export function childEntries(node: ContentNode): Array<[number, ContentNode]> {
  if (!Array.isArray(node.children)) return [];
  const entries: Array<[number, ContentNode]> = [];
  for (const [index, child] of node.children.entries()) {
    if (isRecord(child) && isString(child.type)) entries.push([index, child as ContentNode]);
  }
  return entries;
}

export function textValue(node: ContentNode): string {
  return typeof node.text === 'string' ? node.text : '';
}

/** Unicode code point length, never UTF-16 code units. */
export function codePointLength(value: string): number {
  let length = 0;
  for (const _ of value) length += 1;
  return length;
}

/** Slice by Unicode code point offsets. */
export function codePointSlice(value: string, start: number, end?: number): string {
  const points = Array.from(value);
  const from = Math.max(0, start);
  const to = end === undefined ? points.length : Math.max(from, end);
  return points.slice(from, to).join('');
}

// ---------------------------------------------------------------------------
// Cross-module types
// ---------------------------------------------------------------------------

export interface AnchorRect extends JsonObject {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TextNodeRange extends JsonObject {
  nodePath: number[];
  /** Unicode code point offset, inclusive. */
  start: number;
  /** Unicode code point offset, exclusive. */
  end: number;
}

/** Transient binding input union (design §2.3; not stored). */
export type AnchorBinding =
  | { kind: 'text'; ranges: TextNodeRange[] }
  | { kind: 'formula'; form: 'whole'; nodePath: number[] }
  | {
      kind: 'formula';
      form: 'term';
      nodePath: number[];
      latex: string;
      occurrence: number;
    }
  | { kind: 'code'; nodePath: number[]; startOffset: number; endOffset: number }
  | {
      kind: 'image';
      nodePath: number[];
      assetId: string;
      rect: AnchorRect;
      crop?: AnchorRect;
      point: boolean;
    };
