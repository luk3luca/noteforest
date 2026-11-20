/**
 * Node paths, text-node splitting, plain-text projection, and quote search.
 *
 * Everything here is pure and reads canonical content. The projection is the
 * single searchable text used by text selectors and the fallback quote search;
 * code and display-math source are excluded from that text and appear only as
 * barriers, so a text quote cannot silently span a block-level atomic node.
 */

import type { ContentNode, JsonObject } from '../types.js';
import { isFiniteNumber, isRecord, isString } from '../guards.js';
import {
  BLOCK_LEAF_TYPES,
  BLOCK_PARENT_TYPES,
  IMAGE_PLACEHOLDER,
  TABLE_CELL_TYPES,
  childEntries,
  codePointLength,
  codePointSlice,
  isFormulaNodeType,
  textValue,
  type AnchorRect,
  type TextNodeRange,
} from './shared.js';

// ---------------------------------------------------------------------------
// Node paths and text-node splitting
// ---------------------------------------------------------------------------

export function compareNodePaths(left: readonly number[], right: readonly number[]): number {
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const leftValue = left[index];
    const rightValue = right[index];
    if (leftValue === undefined) return -1;
    if (rightValue === undefined) return 1;
    if (leftValue !== rightValue) return leftValue < rightValue ? -1 : 1;
  }
  return 0;
}

export function nodePathKey(path: readonly number[]): string {
  return path.join('.');
}

export function getNodeAtPath(content: ContentNode, path: readonly number[]): ContentNode | null {
  let current = content;
  for (const index of path) {
    const children = current.children;
    if (!Array.isArray(children)) return null;
    const next = children[index];
    if (next === undefined) return null;
    current = next;
  }
  return current;
}

/** Replace the node at `path` with the updater result. Pure. */
export function withNodeAtPath(
  content: ContentNode,
  path: readonly number[],
  update: (node: ContentNode) => ContentNode,
): ContentNode {
  const next = structuredClone(content);
  if (path.length === 0) return update(next);
  let parent = next;
  for (let index = 0; index < path.length - 1; index += 1) {
    const childIndex = path[index];
    const children = parent.children;
    const child = childIndex === undefined ? undefined : children?.[childIndex];
    if (child === undefined) {
      throw new RangeError(`node path "${nodePathKey(path)}" does not exist`);
    }
    parent = child;
  }
  const last = path[path.length - 1];
  const children = parent.children;
  const target = last === undefined ? undefined : children?.[last];
  if (target === undefined || last === undefined || children === undefined) {
    throw new RangeError(`node path "${nodePathKey(path)}" does not exist`);
  }
  children[last] = update(target);
  return next;
}

/**
 * Split a text node at a code point offset. Returns null when the offset is at
 * a boundary. Marks and attrs are cloned onto both halves.
 */
export function splitTextNode(
  node: ContentNode,
  offset: number,
): [ContentNode, ContentNode] | null {
  if (node.type !== 'text') {
    throw new RangeError(`splitTextNode expects a text node, got "${node.type}"`);
  }
  const text = textValue(node);
  const length = codePointLength(text);
  if (!Number.isInteger(offset) || offset <= 0 || offset >= length) return null;
  const left = structuredClone(node);
  const right = structuredClone(node);
  left.text = codePointSlice(text, 0, offset);
  right.text = codePointSlice(text, offset);
  return [left, right];
}

/** Split a text node at `path` in place on a cloned tree. Pure. */
export function splitTextNodeAt(
  content: ContentNode,
  path: readonly number[],
  offset: number,
): ContentNode {
  if (path.length === 0) throw new RangeError('cannot split the content root');
  const next = structuredClone(content);
  let parent = next;
  for (let index = 0; index < path.length - 1; index += 1) {
    const childIndex = path[index];
    const child = childIndex === undefined ? undefined : parent.children?.[childIndex];
    if (child === undefined) throw new RangeError(`node path "${nodePathKey(path)}" does not exist`);
    parent = child;
  }
  const last = path[path.length - 1];
  const children = parent.children;
  const target = last === undefined ? undefined : children?.[last];
  if (children === undefined || last === undefined || target === undefined) {
    throw new RangeError(`node path "${nodePathKey(path)}" does not exist`);
  }
  const split = splitTextNode(target, offset);
  if (split === null) return next;
  children.splice(last, 1, split[0], split[1]);
  return next;
}

// ---------------------------------------------------------------------------
// Plain-text projection
// ---------------------------------------------------------------------------

export interface PlainTextSegment extends JsonObject {
  kind: 'text' | 'inlineMath' | 'image' | 'hardBreak';
  nodePath: number[];
  nodeType: string;
  /** Unicode code point offset in the projection. */
  start: number;
  end: number;
  text: string;
}

export interface ProjectionBarrier extends JsonObject {
  /** Unicode code point offset in the projection. */
  offset: number;
  kind: 'block-atomic' | 'table-cell';
  nodePath: number[];
}

export interface PlainTextProjection extends JsonObject {
  text: string;
  length: number;
  segments: PlainTextSegment[];
  barriers: ProjectionBarrier[];
}

interface ProjectionBuilder {
  text: string;
  offset: number;
  segments: PlainTextSegment[];
  barriers: ProjectionBarrier[];
}

function appendProjectionText(
  builder: ProjectionBuilder,
  text: string,
  kind: PlainTextSegment['kind'],
  nodePath: number[],
  nodeType: string,
): void {
  if (typeof text !== 'string' || text.length === 0) return;
  const length = codePointLength(text);
  builder.segments.push({
    kind,
    nodePath: [...nodePath],
    nodeType,
    start: builder.offset,
    end: builder.offset + length,
    text,
  });
  builder.text += text;
  builder.offset += length;
}

function appendProjectionBoundary(builder: ProjectionBuilder): void {
  if (builder.text.length === 0 || builder.text.endsWith('\n')) return;
  builder.text += '\n';
  builder.offset += 1;
}

function addBarrier(
  builder: ProjectionBuilder,
  kind: ProjectionBarrier['kind'],
  nodePath: number[],
): void {
  const previous = builder.barriers[builder.barriers.length - 1];
  if (
    previous !== undefined &&
    previous.offset === builder.offset &&
    previous.kind === kind &&
    nodePathKey(previous.nodePath) === nodePathKey(nodePath)
  ) {
    return;
  }
  builder.barriers.push({ offset: builder.offset, kind, nodePath: [...nodePath] });
}

function projectionForInline(
  node: ContentNode,
  path: number[],
  parentType: string | null,
  builder: ProjectionBuilder,
): void {
  if (node.type === 'text') {
    appendProjectionText(builder, textValue(node), 'text', path, node.type);
    return;
  }
  if (node.type === 'inlineMath') {
    appendProjectionText(builder, formulaLatex(node), 'inlineMath', path, node.type);
    return;
  }
  if (node.type === 'image') {
    appendProjectionText(builder, imageAltText(node), 'image', path, node.type);
    return;
  }
  if (node.type === 'hardBreak') {
    appendProjectionText(builder, '\n', 'hardBreak', path, node.type);
    return;
  }
  if (node.type === 'mathBlock' || node.type === 'codeBlock') {
    appendProjectionBoundary(builder);
    addBarrier(builder, 'block-atomic', path);
    return;
  }
  for (const [index, child] of childEntries(node)) {
    projectionForInline(child, [...path, index], parentType ?? node.type, builder);
  }
}

/** Code block text: `attrs.text` when present, otherwise its text children. */
export function codeBlockText(node: ContentNode): string {
  const attr = isRecord(node.attrs) ? node.attrs['text'] : undefined;
  if (isString(attr)) return attr;
  const collect = (current: ContentNode): string => {
    if (current.type === 'text') return textValue(current);
    return childEntries(current).map(([, child]) => collect(child)).join('');
  };
  return collect(node);
}

export function formulaLatex(node: ContentNode): string {
  const latex = isRecord(node.attrs) ? node.attrs['latex'] : undefined;
  return isString(latex) ? latex : '';
}

export function imageAssetId(node: ContentNode): string | null {
  const assetId = isRecord(node.attrs) ? node.attrs['assetId'] : undefined;
  return isString(assetId) && assetId.length > 0 ? assetId : null;
}

export function imageAltText(node: ContentNode): string {
  const alt = isRecord(node.attrs) ? node.attrs['alt'] : undefined;
  return isString(alt) && alt.length > 0 ? alt : IMAGE_PLACEHOLDER;
}

export function imageCrop(node: ContentNode): AnchorRect | null {
  const crop = isRecord(node.attrs) ? node.attrs['crop'] : undefined;
  if (!isRecord(crop)) return null;
  const x = crop['x'];
  const y = crop['y'];
  const width = crop['width'];
  const height = crop['height'];
  if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(width) || !isFiniteNumber(height)) {
    return null;
  }
  return { x, y, width, height };
}

export function rectsEqual(left: AnchorRect | null, right: AnchorRect | null): boolean {
  if (left === null || right === null) return left === right;
  return (
    left.x === right.x &&
    left.y === right.y &&
    left.width === right.width &&
    left.height === right.height
  );
}

export const FULL_RECT: AnchorRect = { x: 0, y: 0, width: 1, height: 1 };

/** Full-image crop used when the selector or node omits crop. */
export function normalizedCrop(node: ContentNode): AnchorRect {
  return imageCrop(node) ?? FULL_RECT;
}

/**
 * Plain-text projection used by text selectors and fallback quote search.
 *
 * Text contributes its text, inline math its LaTeX, an image its alt text or
 * U+FFFC, and hard breaks/block boundaries newlines. Code and display-math
 * source are excluded from the searchable text; their boundary is a barrier, so
 * a text quote cannot silently span a block-level atomic node.
 */
export function plainTextProjection(content: ContentNode): PlainTextProjection {
  const builder: ProjectionBuilder = { text: '', offset: 0, segments: [], barriers: [] };

  const walk = (node: ContentNode, path: number[], parentType: string | null): void => {
    if (node.type === 'text') {
      appendProjectionText(builder, textValue(node), 'text', path, node.type);
      return;
    }
    if (isFormulaNodeType(node.type) && node.type === 'inlineMath') {
      appendProjectionText(builder, formulaLatex(node), 'inlineMath', path, node.type);
      return;
    }
    if (node.type === 'image') {
      const blockLevel = parentType === null || BLOCK_PARENT_TYPES.has(parentType);
      if (blockLevel) {
        appendProjectionBoundary(builder);
        addBarrier(builder, 'block-atomic', path);
      }
      appendProjectionText(builder, imageAltText(node), 'image', path, node.type);
      if (blockLevel) {
        addBarrier(builder, 'block-atomic', path);
      }
      return;
    }
    if (node.type === 'hardBreak') {
      appendProjectionText(builder, '\n', 'hardBreak', path, node.type);
      return;
    }
    if (node.type === 'mathBlock' || node.type === 'codeBlock') {
      appendProjectionBoundary(builder);
      addBarrier(builder, 'block-atomic', path);
      return;
    }
    if (node.type === 'horizontalRule') {
      appendProjectionBoundary(builder);
      addBarrier(builder, 'block-atomic', path);
      return;
    }
    if (node.type === 'paragraph' || node.type === 'heading') {
      appendProjectionBoundary(builder);
      for (const [index, child] of childEntries(node)) {
        projectionForInline(child, [...path, index], node.type, builder);
      }
      return;
    }
    if (TABLE_CELL_TYPES.has(node.type)) {
      addBarrier(builder, 'table-cell', path);
    }
    if (BLOCK_LEAF_TYPES.has(node.type)) {
      appendProjectionBoundary(builder);
    }
    for (const [index, child] of childEntries(node)) {
      walk(child, [...path, index], node.type);
    }
    if (TABLE_CELL_TYPES.has(node.type)) {
      addBarrier(builder, 'table-cell', path);
    }
  };

  walk(content, [], null);
  return {
    text: builder.text,
    length: builder.offset,
    segments: builder.segments,
    barriers: builder.barriers,
  };
}

/** Actual context around a projection range, up to 32 code points per side. */
export function projectionContext(
  projection: PlainTextProjection,
  start: number,
  end: number,
  contextLength = 32,
): { prefix: string; suffix: string } {
  const prefix = codePointSlice(projection.text, Math.max(0, start - contextLength), start);
  const suffix = codePointSlice(projection.text, end, end + contextLength);
  return { prefix, suffix };
}

/** Map a projection range to the text-node ranges the editor can mark. */
export function textRangesForProjectionRange(
  projection: PlainTextProjection,
  start: number,
  end: number,
): TextNodeRange[] {
  const ranges: TextNodeRange[] = [];
  for (const segment of projection.segments) {
    if (segment.kind !== 'text') continue;
    const overlapStart = Math.max(start, segment.start);
    const overlapEnd = Math.min(end, segment.end);
    if (overlapEnd <= overlapStart) continue;
    ranges.push({
      nodePath: [...segment.nodePath],
      start: overlapStart - segment.start,
      end: overlapEnd - segment.start,
    });
  }
  return ranges;
}

// ---------------------------------------------------------------------------
// Quote search
// ---------------------------------------------------------------------------

export interface QuoteCandidate extends JsonObject {
  start: number;
  end: number;
  prefix: string;
  suffix: string;
  crossesBarrier: boolean;
}

export function findQuoteOccurrences(haystack: string, needle: string): Array<{ start: number; end: number }> {
  if (needle.length === 0) return [];
  const hay = Array.from(haystack);
  const pin = Array.from(needle);
  if (pin.length > hay.length) return [];
  const result: Array<{ start: number; end: number }> = [];
  for (let start = 0; start <= hay.length - pin.length; start += 1) {
    let matches = true;
    for (let offset = 0; offset < pin.length; offset += 1) {
      if (hay[start + offset] !== pin[offset]) {
        matches = false;
        break;
      }
    }
    if (matches) result.push({ start, end: start + pin.length });
  }
  return result;
}

export function findProjectionQuoteCandidates(
  projection: PlainTextProjection,
  quote: string,
  contextLength = 32,
): QuoteCandidate[] {
  return findQuoteOccurrences(projection.text, quote).map((occurrence) => {
    const { prefix, suffix } = projectionContext(
      projection,
      occurrence.start,
      occurrence.end,
      contextLength,
    );
    return {
      ...occurrence,
      prefix,
      suffix,
      crossesBarrier: projection.barriers.some(
        (barrier) => barrier.offset > occurrence.start && barrier.offset < occurrence.end,
      ),
    };
  });
}

/** Bounded context around a code/text range, up to 32 code points per side. */
export function textContext(
  text: string,
  start: number,
  end: number,
  contextLength = 32,
): { prefix: string; suffix: string } {
  return {
    prefix: codePointSlice(text, Math.max(0, start - contextLength), start),
    suffix: codePointSlice(text, end, end + contextLength),
  };
}

function lineNumberAt(text: string, offset: number): number {
  let line = 1;
  const points = Array.from(text);
  const limit = Math.max(0, Math.min(offset, points.length));
  for (let index = 0; index < limit; index += 1) {
    if (points[index] === '\n') line += 1;
  }
  return line;
}

/** 1-based line range covered by a code range. Offsets are code points. */
export function codeLineRange(
  text: string,
  start: number,
  end: number,
): { lineStart: number; lineEnd: number } {
  const lineStart = lineNumberAt(text, start);
  const lineEnd = lineNumberAt(text, Math.max(start, end - 1));
  return { lineStart, lineEnd };
}
