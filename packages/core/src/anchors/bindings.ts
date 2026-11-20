/**
 * Anchor binding read/write/inspection and content binding merge/remove.
 *
 * Bindings follow `docs/adr/0005-anchor-binding-and-identity.md`:
 * - text: one `anchor` mark carrying a sorted `anchorIds` array per text node;
 * - formula/code/image: a sorted `attrs.anchorIds` array on the atomic node;
 * - legacy single `anchorId` strings are read for M2 compatibility only.
 *
 * Everything here is pure: no function mutates its inputs.
 */

import type { AnchorKind, ContentMark, ContentNode, JsonObject } from '../types.js';
import { isRecord, isString } from '../guards.js';
import {
  ANCHOR_IDS_ATTR,
  ANCHOR_MARK_TYPE,
  ATOMIC_ANCHOR_NODE_TYPES,
  LEGACY_ANCHOR_ID_ATTR,
  childEntries,
  codePointLength,
  compareStrings,
  isFormulaNodeType,
  textValue,
  type AnchorBinding,
  type TextNodeRange,
} from './shared.js';
import {
  compareNodePaths,
  getNodeAtPath,
  nodePathKey,
  splitTextNodeAt,
  withNodeAtPath,
  type PlainTextSegment,
  type ProjectionBarrier,
} from './projection.js';
import type { AnchorOccurrence, BlockAnchorIndex } from './index.js';

function isAtomicAnchorNodeType(nodeType: string): boolean {
  return (ATOMIC_ANCHOR_NODE_TYPES as readonly string[]).includes(nodeType);
}

// ---------------------------------------------------------------------------
// anchorIds binding helpers
// ---------------------------------------------------------------------------

export interface AnchorIdRead {
  ids: string[];
  legacyId?: string;
  usedLegacy: boolean;
  duplicateIds: string[];
  invalidEntries: number;
  legacyConflict: boolean;
  anchorMarkCount: number;
}

interface AttrAnchorIds {
  ids: string[];
  legacyId?: string;
  usedLegacy: boolean;
  duplicateIds: string[];
  invalidEntries: number;
  legacyConflict: boolean;
}

function emptyAttrRead(): AttrAnchorIds {
  return {
    ids: [],
    usedLegacy: false,
    duplicateIds: [],
    invalidEntries: 0,
    legacyConflict: false,
  };
}

function readAttrAnchorIds(attrs: JsonObject | undefined): AttrAnchorIds {
  if (!isRecord(attrs)) return emptyAttrRead();
  const result = emptyAttrRead();
  const legacy = attrs[LEGACY_ANCHOR_ID_ATTR];
  if (isString(legacy) && legacy.length > 0) result.legacyId = legacy;
  else if (legacy !== undefined) result.invalidEntries += 1;

  const value = attrs[ANCHOR_IDS_ATTR];
  if (value !== undefined) {
    if (Array.isArray(value)) {
      const seen = new Set<string>();
      for (const entry of value) {
        if (!isString(entry) || entry.length === 0) {
          result.invalidEntries += 1;
          continue;
        }
        result.ids.push(entry);
        if (seen.has(entry)) result.duplicateIds.push(entry);
        else seen.add(entry);
      }
      result.legacyConflict =
        result.legacyId !== undefined && !result.ids.includes(result.legacyId);
      return result;
    }
    result.invalidEntries += 1;
    if (result.legacyId !== undefined) {
      result.ids = [result.legacyId];
      result.usedLegacy = true;
    }
    return result;
  }

  if (result.legacyId !== undefined) {
    result.ids = [result.legacyId];
    result.usedLegacy = true;
  }
  return result;
}

/**
 * Read the raw binding from a text node, atomic node, or mark.
 *
 * Duplicate entries are reported rather than removed so A3 can flag them.
 */
export function readAnchorIdsRaw(target: ContentNode | ContentMark): AnchorIdRead {
  const empty: AnchorIdRead = {
    ids: [],
    usedLegacy: false,
    duplicateIds: [],
    invalidEntries: 0,
    legacyConflict: false,
    anchorMarkCount: 0,
  };

  if (target.type === 'text') {
    const textNode = target as ContentNode;
    const marks = Array.isArray(textNode.marks)
      ? textNode.marks.filter(
          (mark): mark is ContentMark =>
            isRecord(mark) && isString(mark.type) && mark.type === ANCHOR_MARK_TYPE,
        )
      : [];
    if (marks.length === 0) return empty;
    const aggregate: AnchorIdRead = {
      ids: [],
      usedLegacy: false,
      duplicateIds: [],
      invalidEntries: 0,
      legacyConflict: false,
      anchorMarkCount: marks.length,
    };
    for (const mark of marks) {
      const read = readAttrAnchorIds(mark.attrs);
      aggregate.ids.push(...read.ids);
      aggregate.duplicateIds.push(...read.duplicateIds);
      aggregate.invalidEntries += read.invalidEntries;
      aggregate.usedLegacy = aggregate.usedLegacy || read.usedLegacy;
      aggregate.legacyConflict = aggregate.legacyConflict || read.legacyConflict;
      if (read.legacyId !== undefined) aggregate.legacyId = read.legacyId;
    }
    return aggregate;
  }

  const read = readAttrAnchorIds(target.attrs);
  return {
    ids: read.ids,
    ...(read.legacyId === undefined ? {} : { legacyId: read.legacyId }),
    usedLegacy: read.usedLegacy,
    duplicateIds: read.duplicateIds,
    invalidEntries: read.invalidEntries,
    legacyConflict: read.legacyConflict,
    anchorMarkCount: target.type === ANCHOR_MARK_TYPE ? 1 : 0,
  };
}

/** Sorted and de-duplicated anchor IDs; empty arrays and empty strings removed. */
export function normalizeAnchorIds(anchorIds: readonly string[]): string[] {
  const unique = new Set<string>();
  for (const anchorId of anchorIds) {
    if (typeof anchorId === 'string' && anchorId.length > 0) unique.add(anchorId);
  }
  return [...unique].sort(compareStrings);
}

/** Read the effective binding: `anchorIds` wins over the legacy `anchorId`. */
export function readAnchorIds(target: ContentNode | ContentMark): string[] {
  return normalizeAnchorIds(readAnchorIdsRaw(target).ids);
}

export function hasAnchorId(target: ContentNode | ContentMark, anchorId: string): boolean {
  return readAnchorIds(target).includes(anchorId);
}

function cloneMark(mark: ContentMark): ContentMark {
  return structuredClone(mark);
}

/** Set an `anchorIds` array on an anchor mark. Empty arrays remove the attrs. */
export function withAnchorMarkIds(mark: ContentMark, anchorIds: readonly string[]): ContentMark {
  const next = cloneMark(mark);
  const ids = normalizeAnchorIds(anchorIds);
  if (ids.length === 0) {
    delete next[ANCHOR_IDS_ATTR];
    delete next[LEGACY_ANCHOR_ID_ATTR];
    if (next.attrs !== undefined) {
      delete next.attrs[ANCHOR_IDS_ATTR];
      delete next.attrs[LEGACY_ANCHOR_ID_ATTR];
      if (Object.keys(next.attrs).length === 0) delete next.attrs;
    }
    return next;
  }
  const attrs = next.attrs === undefined ? {} : { ...next.attrs };
  delete attrs[LEGACY_ANCHOR_ID_ATTR];
  attrs[ANCHOR_IDS_ATTR] = ids;
  next.attrs = attrs;
  delete next[ANCHOR_IDS_ATTR];
  delete next[LEGACY_ANCHOR_ID_ATTR];
  return next;
}

/**
 * Set the text-node binding. Exactly one anchor mark is kept; overlapping
 * anchor IDs share that mark's array. Other marks and unknown attrs survive.
 */
export function withTextAnchorIds(node: ContentNode, anchorIds: readonly string[]): ContentNode {
  if (node.type !== 'text') {
    throw new RangeError(`withTextAnchorIds expects a text node, got "${node.type}"`);
  }
  const next = structuredClone(node);
  const ids = normalizeAnchorIds(anchorIds);
  const marks = next.marks === undefined ? [] : next.marks.map(cloneMark);
  const anchorIndices: number[] = [];
  for (const [index, mark] of marks.entries()) {
    if (mark.type === ANCHOR_MARK_TYPE) anchorIndices.push(index);
  }

  if (ids.length === 0) {
    const filtered = marks.filter((mark) => mark.type !== ANCHOR_MARK_TYPE);
    if (filtered.length === 0) delete next.marks;
    else next.marks = filtered;
    return next;
  }

  const keepAt = anchorIndices[0];
  const kept = withAnchorMarkIds(
    keepAt === undefined ? { type: ANCHOR_MARK_TYPE, attrs: {} } : (marks[keepAt] as ContentMark),
    ids,
  );
  const filtered: ContentMark[] = [];
  for (const [index, mark] of marks.entries()) {
    if (mark.type !== ANCHOR_MARK_TYPE) filtered.push(mark);
    else if (index === keepAt) filtered.push(kept);
  }
  if (keepAt === undefined) filtered.push(kept);
  next.marks = filtered;
  return next;
}

/** Set `attrs.anchorIds` on an atomic anchor node; empty removes the attrs. */
export function withAtomicAnchorIds(node: ContentNode, anchorIds: readonly string[]): ContentNode {
  if (!isAtomicAnchorNodeType(node.type)) {
    throw new RangeError(`withAtomicAnchorIds expects an atomic anchor node, got "${node.type}"`);
  }
  const next = structuredClone(node);
  const ids = normalizeAnchorIds(anchorIds);
  if (ids.length === 0) {
    if (next.attrs !== undefined) {
      delete next.attrs[ANCHOR_IDS_ATTR];
      delete next.attrs[LEGACY_ANCHOR_ID_ATTR];
      if (Object.keys(next.attrs).length === 0) delete next.attrs;
    }
    return next;
  }
  const attrs = next.attrs === undefined ? {} : { ...next.attrs };
  delete attrs[LEGACY_ANCHOR_ID_ATTR];
  attrs[ANCHOR_IDS_ATTR] = ids;
  next.attrs = attrs;
  return next;
}

/** Dispatch to the text or atomic binding writer. */
export function withAnchorIds<T extends ContentNode | ContentMark>(
  target: T,
  anchorIds: readonly string[],
): T {
  if (target.type === 'text') {
    return withTextAnchorIds(target, anchorIds) as T;
  }
  if (target.type === ANCHOR_MARK_TYPE) {
    return withAnchorMarkIds(target as ContentMark, anchorIds) as T;
  }
  if (isAtomicAnchorNodeType(target.type)) {
    return withAtomicAnchorIds(target, anchorIds) as T;
  }
  throw new RangeError(`withAnchorIds cannot bind a "${target.type}" node`);
}

export function addAnchorId<T extends ContentNode | ContentMark>(target: T, anchorId: string): T {
  return withAnchorIds(target, [...readAnchorIds(target), anchorId]);
}

export function removeAnchorId<T extends ContentNode | ContentMark>(
  target: T,
  anchorId: string,
): T {
  return withAnchorIds(
    target,
    readAnchorIds(target).filter((id) => id !== anchorId),
  );
}

/** Remove one anchor binding from a whole content tree. Pure. */
export function removeAnchorBinding(content: ContentNode, anchorId: string): ContentNode {
  const next = structuredClone(content);

  const strip = (node: ContentNode): void => {
    if (node.type === 'text') {
      if (node.marks !== undefined) {
        const marks = node.marks
          .map((mark) => {
            if (mark.type !== ANCHOR_MARK_TYPE) return mark;
            const ids = readAnchorIds(mark).filter((id) => id !== anchorId);
            return withAnchorMarkIds(mark, ids);
          })
          .filter((mark) => mark.type !== ANCHOR_MARK_TYPE || readAnchorIds(mark).length > 0);
        if (marks.length === 0) delete node.marks;
        else node.marks = marks;
      }
      return;
    }
    if (isAtomicAnchorNodeType(node.type)) {
      const ids = readAnchorIds(node).filter((id) => id !== anchorId);
      const updated = withAtomicAnchorIds(node, ids);
      if (updated.attrs === undefined) delete node.attrs;
      else node.attrs = updated.attrs;
      return;
    }
    if (node.attrs !== undefined && hasAnchorId(node, anchorId)) {
      // Unknown containers keep unknown attrs, but a stale binding is removed.
      const attrs = { ...node.attrs };
      const ids = readAnchorIds(node).filter((id) => id !== anchorId);
      if (ids.length === 0) {
        delete attrs[ANCHOR_IDS_ATTR];
        delete attrs[LEGACY_ANCHOR_ID_ATTR];
      } else {
        attrs[ANCHOR_IDS_ATTR] = normalizeAnchorIds(ids);
        delete attrs[LEGACY_ANCHOR_ID_ATTR];
      }
      if (Object.keys(attrs).length === 0) delete node.attrs;
      else node.attrs = attrs;
    }
  };

  const walk = (node: ContentNode): void => {
    strip(node);
    for (const [, child] of childEntries(node)) walk(child);
  };
  walk(next);
  return next;
}

// ---------------------------------------------------------------------------
// Binding inspection (contiguity / duplicates / node kind)
// ---------------------------------------------------------------------------

export interface TextBindingRange extends JsonObject {
  /** Unicode code point offsets in the block projection. */
  start: number;
  end: number;
  ranges: TextNodeRange[];
}

export type BindingInspectionReason =
  | 'none'
  | 'duplicate-binding'
  | 'not-contiguous'
  | 'crosses-barrier'
  | 'mixed-binding'
  | 'empty-binding'
  | 'invalid-binding';

export interface AnchorBindingInspection {
  anchorId: string;
  presence: 'none' | 'text' | 'atomic' | 'mixed';
  occurrences: AnchorOccurrence[];
  duplicate: boolean;
  /** Text-only contiguity; null for atomic and no-binding cases. */
  contiguous: boolean | null;
  textRange: TextBindingRange | null;
  reason: BindingInspectionReason;
  barrier: ProjectionBarrier | null;
  unmarkedGap: TextNodeRange | null;
}

function textNodeOffset(index: BlockAnchorIndex, path: readonly number[]): {
  start: number;
  end: number;
  segment: PlainTextSegment | null;
} {
  const segment = index.segmentByPath.get(nodePathKey(path)) ?? null;
  if (segment !== null) return { start: segment.start, end: segment.end, segment };
  let start = 0;
  for (const candidate of index.projection.segments) {
    if (candidate.kind !== 'text') continue;
    if (compareNodePaths(candidate.nodePath, [...path]) < 0) start = candidate.end;
  }
  return { start, end: start, segment: null };
}

/** Inspect one anchor ID without reading the anchor record or mutating content. */
export function inspectAnchorBinding(
  index: BlockAnchorIndex,
  anchorId: string,
): AnchorBindingInspection {
  const occurrences = [...(index.occurrences.get(anchorId) ?? [])].sort((left, right) =>
    compareNodePaths(left.nodePath, right.nodePath),
  );
  if (occurrences.length === 0) {
    return {
      anchorId,
      presence: 'none',
      occurrences: [],
      duplicate: false,
      contiguous: null,
      textRange: null,
      reason: 'none',
      barrier: null,
      unmarkedGap: null,
    };
  }

  const textOccurrences = occurrences.filter((occurrence) => occurrence.nodeType === 'text');
  const atomicOccurrences = occurrences.filter((occurrence) => occurrence.nodeType !== 'text');
  const presence: AnchorBindingInspection['presence'] =
    textOccurrences.length === 0
      ? 'atomic'
      : atomicOccurrences.length === 0
        ? 'text'
        : 'mixed';

  const duplicateIds = occurrences.some(
    (occurrence) =>
      occurrence.duplicateIds ||
      occurrence.ids.length !== new Set(occurrence.ids).size ||
      occurrence.anchorMarkCount > 1,
  );

  if (presence === 'mixed') {
    return {
      anchorId,
      presence,
      occurrences,
      duplicate: true,
      contiguous: null,
      textRange: null,
      reason: 'mixed-binding',
      barrier: null,
      unmarkedGap: null,
    };
  }

  if (presence === 'atomic') {
    const multiple = atomicOccurrences.length > 1;
    return {
      anchorId,
      presence,
      occurrences,
      duplicate: duplicateIds || multiple,
      contiguous: null,
      textRange: null,
      reason: duplicateIds || multiple ? 'duplicate-binding' : 'none',
      barrier: null,
      unmarkedGap: null,
    };
  }

  const textIndexByPath = index.textNodeIndex;
  const markedIndices = textOccurrences
    .map((occurrence) => textIndexByPath.get(nodePathKey(occurrence.nodePath)))
    .filter((value): value is number => value !== undefined)
    .sort((left, right) => left - right);

  if (markedIndices.length !== textOccurrences.length || markedIndices.length === 0) {
    return {
      anchorId,
      presence,
      occurrences,
      duplicate: duplicateIds,
      contiguous: false,
      textRange: null,
      reason: 'invalid-binding',
      barrier: null,
      unmarkedGap: null,
    };
  }

  const firstIndex = markedIndices[0] as number;
  const lastIndex = markedIndices[markedIndices.length - 1] as number;
  const markedPaths = new Set(textOccurrences.map((occurrence) => nodePathKey(occurrence.nodePath)));
  let unmarkedGap: TextNodeRange | null = null;
  for (let position = firstIndex; position <= lastIndex; position += 1) {
    const entry = index.textNodes[position];
    if (entry === undefined) continue;
    if (textValue(entry.node).length === 0) continue;
    if (markedPaths.has(nodePathKey(entry.nodePath))) continue;
    const offset = textNodeOffset(index, entry.nodePath);
    unmarkedGap = { nodePath: [...entry.nodePath], start: offset.start, end: offset.end };
    break;
  }

  const firstNode = index.textNodes[firstIndex];
  const lastNode = index.textNodes[lastIndex];
  const firstOffset =
    firstNode === undefined
      ? { start: 0, end: 0, segment: null }
      : textNodeOffset(index, firstNode.nodePath);
  const lastOffset =
    lastNode === undefined
      ? { start: 0, end: 0, segment: null }
      : textNodeOffset(index, lastNode.nodePath);
  const start = firstOffset.start;
  const end = lastOffset.end;
  const barrier =
    index.projection.barriers.find(
      (candidate) => candidate.offset > start && candidate.offset < end,
    ) ?? null;

  const ranges: TextNodeRange[] = [];
  for (const position of markedIndices) {
    const entry = index.textNodes[position];
    if (entry === undefined) continue;
    const length = codePointLength(textValue(entry.node));
    if (length === 0) continue;
    ranges.push({ nodePath: [...entry.nodePath], start: 0, end: length });
  }

  let reason: BindingInspectionReason = 'none';
  if (duplicateIds) reason = 'duplicate-binding';
  else if (unmarkedGap !== null) reason = 'not-contiguous';
  else if (barrier !== null) reason = 'crosses-barrier';
  else if (start === end) reason = 'empty-binding';

  return {
    anchorId,
    presence,
    occurrences,
    duplicate: duplicateIds,
    contiguous: reason === 'none',
    textRange:
      reason === 'none'
        ? { start, end, ranges }
        : start === end
          ? null
          : { start, end, ranges },
    reason,
    barrier,
    unmarkedGap,
  };
}

export interface AnchorBindingKindCheck {
  ok: boolean;
  expectedNodeTypes: readonly string[];
  mismatched: AnchorOccurrence[];
}

export function expectedAnchorNodeTypes(kind: AnchorKind): readonly string[] {
  if (kind === 'text') return ['text'];
  if (kind === 'formula') return ['mathBlock', 'inlineMath'];
  if (kind === 'code') return ['codeBlock'];
  return ['image'];
}

/** A4: the content node kind must match the anchor kind. */
export function checkAnchorBindingKind(
  inspection: AnchorBindingInspection,
  kind: AnchorKind,
): AnchorBindingKindCheck {
  const expected = expectedAnchorNodeTypes(kind);
  const mismatched = inspection.occurrences.filter((occurrence) => {
    if (kind === 'text') {
      return occurrence.nodeType !== 'text' || occurrence.source !== 'text-mark';
    }
    return occurrence.nodeType === 'text' || !expected.includes(occurrence.nodeType);
  });
  return { ok: mismatched.length === 0, expectedNodeTypes: expected, mismatched };
}

// ---------------------------------------------------------------------------
// Content binding read / merge / remove
// ---------------------------------------------------------------------------

export interface ContentAnchorBinding extends JsonObject {
  anchorId: string;
  textRanges: TextNodeRange[];
  atomicNodes: Array<{ nodePath: number[]; nodeType: string }>;
  legacy: boolean;
}

/** Read the binding locations for an anchor ID from content. Pure. */
export function readContentAnchorBinding(
  content: ContentNode,
  anchorId: string,
): ContentAnchorBinding | null {
  const textRanges: TextNodeRange[] = [];
  const atomicNodes: Array<{ nodePath: number[]; nodeType: string }> = [];
  let legacy = false;

  const walk = (node: ContentNode, path: number[]): void => {
    const read = readAnchorIdsRaw(node);
    if (read.ids.includes(anchorId)) {
      legacy = legacy || read.usedLegacy;
      if (node.type === 'text') {
        const length = codePointLength(textValue(node));
        textRanges.push({ nodePath: [...path], start: 0, end: length });
      } else {
        atomicNodes.push({ nodePath: [...path], nodeType: node.type });
      }
    }
    if (node.type === 'codeBlock' || node.type === 'mathBlock') return;
    for (const [index, child] of childEntries(node)) {
      walk(child, [...path, index]);
    }
  };
  walk(content, []);

  if (textRanges.length === 0 && atomicNodes.length === 0) return null;
  return { anchorId, textRanges, atomicNodes, legacy };
}

function bindTextRange(
  content: ContentNode,
  anchorId: string,
  range: TextNodeRange,
): ContentNode {
  const node = getNodeAtPath(content, range.nodePath);
  if (node === null || node.type !== 'text') {
    throw new RangeError(`text binding path "${nodePathKey(range.nodePath)}" is not a text node`);
  }
  const length = codePointLength(textValue(node));
  if (
    !Number.isInteger(range.start) ||
    !Number.isInteger(range.end) ||
    range.start < 0 ||
    range.end > length ||
    range.start >= range.end
  ) {
    throw new RangeError(
      `text binding range ${range.start}–${range.end} is invalid for a ${length}-code-point text node`,
    );
  }

  let current = content;
  let path = [...range.nodePath];
  let start = range.start;
  let end = range.end;
  if (start > 0) {
    current = splitTextNodeAt(current, path, start);
    const parentPath = path.slice(0, -1);
    const last = path[path.length - 1];
    if (last === undefined) throw new RangeError('text binding path is empty');
    path = [...parentPath, last + 1];
    end -= start;
    start = 0;
  }
  const target = getNodeAtPath(current, path);
  if (target === null || target.type !== 'text') {
    throw new RangeError(`text binding path "${nodePathKey(path)}" is not a text node`);
  }
  const targetLength = codePointLength(target.text ?? '');
  if (end < targetLength) {
    current = splitTextNodeAt(current, path, end);
  }
  return withNodeAtPath(current, path, (textNode) => addAnchorId(textNode, anchorId));
}

/**
 * Merge an anchor ID into an existing or new content binding.
 *
 * Text ranges are code point offsets inside text nodes. The helper splits text
 * nodes at selection boundaries, adds the ID to every covered text node, and
 * keeps overlapping anchors in the same sorted mark array.
 */
export function mergeAnchorBinding(
  content: ContentNode,
  anchorId: string,
  binding: AnchorBinding,
): ContentNode {
  if (binding.kind === 'text') {
    if (binding.ranges.length === 0) {
      throw new RangeError('a text anchor needs at least one range');
    }
    const ordered = [...binding.ranges].sort((left, right) => {
      const pathOrder = compareNodePaths(left.nodePath, right.nodePath);
      if (pathOrder !== 0) return pathOrder;
      return left.start - right.start;
    });
    let current = content;
    // Descending order keeps earlier node paths stable when a later node splits.
    for (const range of [...ordered].reverse()) {
      current = bindTextRange(current, anchorId, range);
    }
    return current;
  }

  const node = getNodeAtPath(content, binding.nodePath);
  if (node === null) {
    throw new RangeError(`anchor binding path "${nodePathKey(binding.nodePath)}" does not exist`);
  }
  if (binding.kind === 'formula' && !isFormulaNodeType(node.type)) {
    throw new RangeError(`formula anchor cannot bind a "${node.type}" node`);
  }
  if (binding.kind === 'code' && node.type !== 'codeBlock') {
    throw new RangeError(`code anchor cannot bind a "${node.type}" node`);
  }
  if (binding.kind === 'image' && node.type !== 'image') {
    throw new RangeError(`image anchor cannot bind a "${node.type}" node`);
  }
  return withNodeAtPath(content, binding.nodePath, (target) => addAnchorId(target, anchorId));
}
