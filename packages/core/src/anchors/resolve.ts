/**
 * Anchor resolution and content-order comparison.
 *
 * Resolution reads only canonical content plus the anchor record and never
 * mutates anything. `lastKnown` is deliberately never read here; it is a repair
 * hint, not a resolution input. This module owns the resolution contract —
 * `block-missing` → `idle` → binding/fallback precedence, repair flags,
 * grouping, and ordering — so no index implementation can restate it.
 */

import type { AssetAvailabilityIndex } from '../assets.js';
import type { Anchor, ContentBlock, Document, JsonObject } from '../types.js';
import { isRecord, isString } from '../guards.js';
import {
  compareStrings,
  isKnownAnchorKind,
  type AnchorRect,
  type TextNodeRange,
} from './shared.js';
import {
  FULL_RECT,
  codeLineRange,
  compareNodePaths,
  findProjectionQuoteCandidates,
  findQuoteOccurrences,
  nodePathKey,
  projectionContext,
  rectsEqual,
  textContext,
  textRangesForProjectionRange,
} from './projection.js';
import {
  checkAnchorBindingKind,
  inspectAnchorBinding,
  type AnchorBindingInspection,
} from './bindings.js';
import {
  buildBlockAnchorIndex,
  type BlockAnchorIndex,
  type CodeNodeInfo,
  type FormulaNodeInfo,
  type ImageNodeInfo,
} from './index.js';
import {
  anchorSelectorMirrorIssues,
  validateAnchorSelector,
  type AnchorSelectorIssue,
  type ImageAnchorSelector,
} from './selectors.js';

// ---------------------------------------------------------------------------
// Content-order keys
// ---------------------------------------------------------------------------

/** Deterministic, lexicographically sortable key for an anchor start position. */
export function contentOrderKey(
  nodePath: readonly number[],
  offset = 0,
  anchorId = '',
): string {
  const path = nodePath.map((value) => String(value).padStart(8, '0')).join('.');
  const key = `${path}:${String(offset).padStart(8, '0')}`;
  return anchorId.length === 0 ? key : `${key}:${anchorId}`;
}

// ---------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------

export type AnchorState = 'resolved' | 'ambiguous' | 'broken' | 'idle' | 'block-missing';

export type AnchorResolutionReason =
  | 'exact-binding'
  | 'unique-quote'
  | 'unique-context'
  | 'multiple-candidates'
  | 'candidate-requires-confirmation'
  | 'duplicate-binding'
  | 'not-contiguous'
  | 'crosses-barrier'
  | 'empty-binding'
  | 'kind-mismatch'
  | 'invalid-selector'
  | 'quote-missing'
  | 'node-missing'
  | 'asset-changed'
  | 'crop-changed'
  | 'asset-missing'
  | 'unsupported-kind'
  | 'block-missing'
  | 'anchor-missing'
  | 'no-outgoing-branch';

export type AnchorResolutionIssueCode =
  | 'invalid-selector'
  | 'selector-mismatch'
  | 'legacy-conflict'
  | 'kind-mismatch'
  | 'duplicate-binding'
  | 'not-contiguous'
  | 'crosses-barrier'
  | 'empty-binding'
  | 'unsupported-kind';

export interface AnchorResolutionIssue extends JsonObject {
  code: AnchorResolutionIssueCode;
  message: string;
  path?: string;
}

export interface AnchorCandidateContext extends JsonObject {
  prefix?: string;
  suffix?: string;
}

export interface TextResolvedRange extends JsonObject {
  kind: 'text';
  /** Unicode code point offsets in the block projection. */
  projectionStart: number;
  projectionEnd: number;
  ranges: TextNodeRange[];
}

export interface FormulaResolvedRange extends JsonObject {
  kind: 'formula';
  nodePath: number[];
  form: 'whole' | 'term';
  latexStart?: number;
  latexEnd?: number;
  occurrence?: number;
}

export interface CodeResolvedRange extends JsonObject {
  kind: 'code';
  nodePath: number[];
  /** Unicode code point offsets in the code text. */
  start: number;
  end: number;
  lineStart?: number;
  lineEnd?: number;
}

export interface ImageResolvedRange extends JsonObject {
  kind: 'image';
  nodePath: number[];
  assetId: string;
  rect: AnchorRect;
  crop?: AnchorRect;
  point: boolean;
}

export type AnchorResolvedRange =
  | TextResolvedRange
  | FormulaResolvedRange
  | CodeResolvedRange
  | ImageResolvedRange;

export interface AnchorCandidate extends JsonObject {
  range: AnchorResolvedRange;
  /** UI ranking score only; never used to auto-resolve. */
  score: number;
  context?: AnchorCandidateContext;
  occurrence?: number;
}

export interface AnchorResolution extends JsonObject {
  anchorId: string;
  blockId: string;
  state: AnchorState;
  reason: AnchorResolutionReason;
  candidates: AnchorCandidate[];
  resolved: AnchorCandidate | null;
  binding: 'none' | 'text' | 'atomic' | 'mixed';
  orderKey: string | null;
  issues: AnchorResolutionIssue[];
  /** Stored repair hints (`split-inside-anchor`, …), sorted. */
  repairFlags?: string[];
}

function emptyResolution(
  anchorId: string,
  blockId: string,
  state: AnchorState,
  reason: AnchorResolutionReason,
): AnchorResolution {
  return {
    anchorId,
    blockId,
    state,
    reason,
    candidates: [],
    resolved: null,
    binding: 'none',
    orderKey: null,
    issues: [],
  };
}

function selectorRecord(anchor: Anchor): Record<string, unknown> | null {
  return isRecord(anchor.selector) ? anchor.selector : null;
}

function selectorText(
  selector: Record<string, unknown> | null,
  key: string,
  mirror: string | undefined,
): string | undefined {
  if (selector !== null) {
    const value = selector[key];
    if (typeof value === 'string') return value;
    if (value !== undefined) return undefined;
  }
  return mirror;
}

function selectorNumber(
  selector: Record<string, unknown> | null,
  key: string,
  mirror: number | undefined,
): number | undefined {
  if (selector !== null) {
    const value = selector[key];
    if (typeof value === 'number') return value;
    if (value !== undefined) return undefined;
  }
  return mirror;
}

function contextMatches(
  candidate: { prefix?: string; suffix?: string },
  selector: { prefix?: string; suffix?: string },
): boolean {
  const hasPrefix = selector.prefix !== undefined;
  const hasSuffix = selector.suffix !== undefined;
  if (!hasPrefix && !hasSuffix) return false;
  if (hasPrefix && candidate.prefix !== selector.prefix) return false;
  if (hasSuffix && candidate.suffix !== selector.suffix) return false;
  return true;
}

function scoreCandidate(
  candidate: AnchorCandidate,
  selector: Record<string, unknown> | null,
  occurrence: number | undefined,
): number {
  let score = 0;
  const context = candidate.context;
  if (context !== undefined && selector !== null) {
    if (
      contextMatches(context, {
        prefix: typeof selector['prefix'] === 'string' ? selector['prefix'] : undefined,
        suffix: typeof selector['suffix'] === 'string' ? selector['suffix'] : undefined,
      })
    ) {
      score += 4;
    }
    if (
      contextMatches(context, {
        prefix: typeof selector['latexPrefix'] === 'string' ? selector['latexPrefix'] : undefined,
        suffix: typeof selector['latexSuffix'] === 'string' ? selector['latexSuffix'] : undefined,
      })
    ) {
      score += 4;
    }
  }
  const hint = selectorNumber(selector, 'occurrenceHint', undefined);
  if (hint !== undefined && occurrence !== undefined && hint === occurrence) score += 2;
  return score;
}

function candidateStart(candidate: AnchorCandidate): number {
  const range = candidate.range;
  if (range.kind === 'text') return range.projectionStart;
  if (range.kind === 'formula') return range.latexStart ?? 0;
  if (range.kind === 'code') return range.start;
  return 0;
}

function compareCandidates(left: AnchorCandidate, right: AnchorCandidate): number {
  if (left.score !== right.score) return right.score - left.score;
  const startOrder = candidateStart(left) - candidateStart(right);
  if (startOrder !== 0) return startOrder;
  const leftPath =
    left.range.kind === 'text'
      ? (left.range.ranges[0]?.nodePath ?? [])
      : left.range.nodePath;
  const rightPath =
    right.range.kind === 'text'
      ? (right.range.ranges[0]?.nodePath ?? [])
      : right.range.nodePath;
  return compareNodePaths(leftPath, rightPath);
}

function resolvedOrderKey(anchorId: string, candidate: AnchorCandidate | null): string | null {
  if (candidate === null) return null;
  const range = candidate.range;
  if (range.kind === 'text') {
    return contentOrderKey(
      range.ranges[0]?.nodePath ?? [],
      range.ranges[0]?.start ?? 0,
      anchorId,
    );
  }
  return contentOrderKey(range.nodePath, 0, anchorId);
}

interface ResolutionOutcome {
  state: AnchorState;
  reason: AnchorResolutionReason;
  candidates: AnchorCandidate[];
  resolved: AnchorCandidate | null;
}

function outcomeFromMatches(
  candidates: AnchorCandidate[],
  resolvedReason: AnchorResolutionReason,
): ResolutionOutcome {
  const sorted = [...candidates].sort(compareCandidates);
  if (sorted.length === 0) {
    return { state: 'broken', reason: 'quote-missing', candidates: [], resolved: null };
  }
  if (sorted.length === 1) {
    return { state: 'resolved', reason: resolvedReason, candidates: sorted, resolved: sorted[0] ?? null };
  }
  return { state: 'ambiguous', reason: 'multiple-candidates', candidates: sorted, resolved: null };
}

function formulaMatches(
  index: BlockAnchorIndex,
  query: string,
  restrictPath?: readonly number[],
): Array<{ candidate: AnchorCandidate; occurrence: number }> {
  const matches: Array<{ candidate: AnchorCandidate; occurrence: number }> = [];
  const nodes =
    restrictPath === undefined
      ? index.formulaNodes
      : index.formulaNodes.filter(
          (node) => nodePathKey(node.nodePath) === nodePathKey(restrictPath),
        );
  for (const node of nodes) {
    const occurrences = findQuoteOccurrences(node.latex, query);
    for (const [position, occurrence] of occurrences.entries()) {
      const context = textContext(node.latex, occurrence.start, occurrence.end);
      matches.push({
        candidate: {
          range: {
            kind: 'formula',
            nodePath: [...node.nodePath],
            form: 'term',
            latexStart: occurrence.start,
            latexEnd: occurrence.end,
            occurrence: position + 1,
          },
          score: 0,
          context,
          occurrence: position + 1,
        },
        occurrence: position + 1,
      });
    }
  }
  return matches;
}

function formulaWholeMatches(
  index: BlockAnchorIndex,
  latex: string,
  restrictPath?: readonly number[],
): AnchorCandidate[] {
  const nodes =
    restrictPath === undefined
      ? index.formulaNodes
      : index.formulaNodes.filter(
          (node) => nodePathKey(node.nodePath) === nodePathKey(restrictPath),
        );
  const candidates: AnchorCandidate[] = [];
  for (const node of nodes) {
    if (node.latex !== latex) continue;
    candidates.push({
      range: { kind: 'formula', nodePath: [...node.nodePath], form: 'whole' },
      score: 0,
    });
  }
  return candidates;
}

function codeMatches(
  index: BlockAnchorIndex,
  quote: string,
  restrictPath?: readonly number[],
): AnchorCandidate[] {
  const nodes =
    restrictPath === undefined
      ? index.codeNodes
      : index.codeNodes.filter((node) => nodePathKey(node.nodePath) === nodePathKey(restrictPath));
  const candidates: AnchorCandidate[] = [];
  for (const node of nodes) {
    const occurrences = findQuoteOccurrences(node.text, quote);
    for (const [position, occurrence] of occurrences.entries()) {
      const context = textContext(node.text, occurrence.start, occurrence.end);
      const lines = codeLineRange(node.text, occurrence.start, occurrence.end);
      candidates.push({
        range: {
          kind: 'code',
          nodePath: [...node.nodePath],
          start: occurrence.start,
          end: occurrence.end,
          lineStart: lines.lineStart,
          lineEnd: lines.lineEnd,
        },
        score: 0,
        context,
        occurrence: position + 1,
      });
    }
  }
  return candidates;
}

function imageCandidates(index: BlockAnchorIndex, assetId: string): AnchorCandidate[] {
  return index.imageNodes
    .filter((node) => node.assetId === assetId)
    .map((node) => ({
      range: {
        kind: 'image',
        nodePath: [...node.nodePath],
        assetId,
        rect: { x: 0, y: 0, width: 1, height: 1 },
        point: false,
      },
      score: 0,
    }));
}

function boundFormulaNode(
  index: BlockAnchorIndex,
  inspection: AnchorBindingInspection,
): FormulaNodeInfo | null {
  const occurrence = inspection.occurrences[0];
  if (occurrence === undefined) return null;
  return (
    index.formulaNodes.find(
      (node) => nodePathKey(node.nodePath) === nodePathKey(occurrence.nodePath),
    ) ?? null
  );
}

function boundCodeNode(
  index: BlockAnchorIndex,
  inspection: AnchorBindingInspection,
): CodeNodeInfo | null {
  const occurrence = inspection.occurrences[0];
  if (occurrence === undefined) return null;
  return (
    index.codeNodes.find((node) => nodePathKey(node.nodePath) === nodePathKey(occurrence.nodePath)) ??
    null
  );
}

function boundImageNode(
  index: BlockAnchorIndex,
  inspection: AnchorBindingInspection,
): ImageNodeInfo | null {
  const occurrence = inspection.occurrences[0];
  if (occurrence === undefined) return null;
  return (
    index.imageNodes.find(
      (node) => nodePathKey(node.nodePath) === nodePathKey(occurrence.nodePath),
    ) ?? null
  );
}

function resolveTextFallback(
  anchor: Anchor,
  index: BlockAnchorIndex,
  selector: Record<string, unknown> | null,
  issues: AnchorResolutionIssue[],
): ResolutionOutcome {
  const quote = selectorText(selector, 'quote', anchor.quote);
  if (quote === undefined || quote.length === 0) {
    issues.push({ code: 'invalid-selector', message: 'text anchor has no selector quote' });
    return { state: 'broken', reason: 'invalid-selector', candidates: [], resolved: null };
  }
  const prefix = selectorText(selector, 'prefix', anchor.prefix);
  const suffix = selectorText(selector, 'suffix', anchor.suffix);
  const occurrences = findProjectionQuoteCandidates(index.projection, quote).filter(
    (candidate) => !candidate.crossesBarrier,
  );
  const candidates: AnchorCandidate[] = occurrences
    .map((occurrence, occurrenceIndex) => ({
      range: {
        kind: 'text' as const,
        projectionStart: occurrence.start,
        projectionEnd: occurrence.end,
        ranges: textRangesForProjectionRange(index.projection, occurrence.start, occurrence.end),
      },
      score: 0,
      context: { prefix: occurrence.prefix, suffix: occurrence.suffix },
      occurrence: occurrenceIndex + 1,
    }))
    .filter((candidate) => candidate.range.ranges.length > 0);
  for (const candidate of candidates) {
    candidate.score = scoreCandidate(
      candidate,
      selector === null ? null : { ...selector, prefix, suffix },
      candidate.occurrence,
    );
  }
  const sorted = [...candidates].sort(compareCandidates);
  if (sorted.length === 0) {
    return { state: 'broken', reason: 'quote-missing', candidates: [], resolved: null };
  }
  if (sorted.length === 1) {
    return { state: 'resolved', reason: 'unique-quote', candidates: sorted, resolved: sorted[0] ?? null };
  }
  const contextual = sorted.filter((candidate) =>
    contextMatches(candidate.context ?? {}, {
      prefix,
      suffix,
    }),
  );
  if (contextual.length === 1) {
    return {
      state: 'resolved',
      reason: 'unique-context',
      candidates: sorted,
      resolved: contextual[0] ?? null,
    };
  }
  return {
    state: 'ambiguous',
    reason: 'multiple-candidates',
    candidates: sorted,
    resolved: null,
  };
}

function resolveTextBinding(
  anchor: Anchor,
  index: BlockAnchorIndex,
  inspection: AnchorBindingInspection,
  selector: Record<string, unknown> | null,
): ResolutionOutcome {
  if (inspection.textRange === null) {
    return { state: 'broken', reason: 'empty-binding', candidates: [], resolved: null };
  }
  const range = inspection.textRange;
  const context = projectionContext(index.projection, range.start, range.end);
  const candidate: AnchorCandidate = {
    range: {
      kind: 'text',
      projectionStart: range.start,
      projectionEnd: range.end,
      ranges: range.ranges,
    },
    score: 0,
    context,
  };
  candidate.score = scoreCandidate(candidate, selector, 1);
  return {
    state: 'resolved',
    reason: 'exact-binding',
    candidates: [candidate],
    resolved: candidate,
  };
}

function resolveFormulaBinding(
  index: BlockAnchorIndex,
  inspection: AnchorBindingInspection,
  anchor: Anchor,
  selector: Record<string, unknown> | null,
  issues: AnchorResolutionIssue[],
): ResolutionOutcome {
  const node = boundFormulaNode(index, inspection);
  if (node === null) {
    return { state: 'broken', reason: 'node-missing', candidates: [], resolved: null };
  }
  const form = selector?.['form'];
  if (form !== undefined && form !== 'whole' && form !== 'term') {
    issues.push({ code: 'invalid-selector', message: 'formula selector.form is invalid' });
    return { state: 'broken', reason: 'invalid-selector', candidates: [], resolved: null };
  }
  if (form === 'term') {
    const latex = selectorText(selector, 'latex', anchor.quote);
    if (latex === undefined || latex.length === 0) {
      issues.push({ code: 'invalid-selector', message: 'formula term anchor has no latex term' });
      return { state: 'broken', reason: 'invalid-selector', candidates: [], resolved: null };
    }
    const matches = formulaMatches(index, latex, node.nodePath);
    if (matches.length === 0) {
      return { state: 'broken', reason: 'quote-missing', candidates: [], resolved: null };
    }
    const candidates = matches.map((match) => match.candidate);
    for (const candidate of candidates) {
      candidate.score = scoreCandidate(candidate, selector, candidate.occurrence);
    }
    const sorted = [...candidates].sort(compareCandidates);
    if (sorted.length === 1) {
      return {
        state: 'resolved',
        reason: 'exact-binding',
        candidates: sorted,
        resolved: sorted[0] ?? null,
      };
    }
    return {
      state: 'ambiguous',
      reason: 'multiple-candidates',
      candidates: sorted,
      resolved: null,
    };
  }

  // M2-compatible formula records without `form` resolve as a whole formula.
  const candidate: AnchorCandidate = {
    range: { kind: 'formula', nodePath: [...node.nodePath], form: 'whole' },
    score: 1000,
  };
  return {
    state: 'resolved',
    reason: 'exact-binding',
    candidates: [candidate],
    resolved: candidate,
  };
}

function resolveFormulaFallback(
  index: BlockAnchorIndex,
  anchor: Anchor,
  selector: Record<string, unknown> | null,
  issues: AnchorResolutionIssue[],
): ResolutionOutcome {
  const form = selector?.['form'];
  if (form !== undefined && form !== 'whole' && form !== 'term') {
    issues.push({ code: 'invalid-selector', message: 'formula selector.form is invalid' });
    return { state: 'broken', reason: 'invalid-selector', candidates: [], resolved: null };
  }
  const latex = selectorText(selector, 'latex', anchor.quote);
  if (latex === undefined || (form === 'term' && latex.length === 0)) {
    issues.push({ code: 'invalid-selector', message: 'formula anchor has no latex selector' });
    return { state: 'broken', reason: 'invalid-selector', candidates: [], resolved: null };
  }
  if (form === 'whole' || form === undefined) {
    const candidates = formulaWholeMatches(index, latex);
    for (const candidate of candidates) candidate.score = 1000;
    return outcomeFromMatches(candidates, 'unique-quote');
  }
  const matches = formulaMatches(index, latex);
  const candidates = matches.map((match) => match.candidate);
  for (const candidate of candidates) {
    candidate.score = scoreCandidate(candidate, selector, candidate.occurrence);
  }
  return outcomeFromMatches(candidates, 'unique-quote');
}

function resolveCodeBinding(
  index: BlockAnchorIndex,
  inspection: AnchorBindingInspection,
  anchor: Anchor,
  selector: Record<string, unknown> | null,
  issues: AnchorResolutionIssue[],
): ResolutionOutcome {
  const node = boundCodeNode(index, inspection);
  if (node === null) {
    return { state: 'broken', reason: 'node-missing', candidates: [], resolved: null };
  }
  const quote = selectorText(selector, 'quote', anchor.quote);
  if (quote === undefined || quote.length === 0) {
    issues.push({ code: 'invalid-selector', message: 'code anchor has no selector quote' });
    return { state: 'broken', reason: 'invalid-selector', candidates: [], resolved: null };
  }
  const candidates = codeMatches(index, quote, node.nodePath);
  for (const candidate of candidates) {
    candidate.score = scoreCandidate(candidate, selector, candidate.occurrence);
  }
  if (candidates.length === 0) {
    return { state: 'broken', reason: 'quote-missing', candidates: [], resolved: null };
  }
  const sorted = [...candidates].sort(compareCandidates);
  if (sorted.length === 1) {
    return {
      state: 'resolved',
      reason: 'exact-binding',
      candidates: sorted,
      resolved: sorted[0] ?? null,
    };
  }
  // Multiple quote occurrences stay ambiguous even when the offset/context hint
  // points at one of them; hints rank candidates only (spec §8.2).
  return {
    state: 'ambiguous',
    reason: 'multiple-candidates',
    candidates: sorted,
    resolved: null,
  };
}

function resolveCodeFallback(
  index: BlockAnchorIndex,
  anchor: Anchor,
  selector: Record<string, unknown> | null,
  issues: AnchorResolutionIssue[],
): ResolutionOutcome {
  const quote = selectorText(selector, 'quote', anchor.quote);
  if (quote === undefined || quote.length === 0) {
    issues.push({ code: 'invalid-selector', message: 'code anchor has no selector quote' });
    return { state: 'broken', reason: 'invalid-selector', candidates: [], resolved: null };
  }
  const candidates = codeMatches(index, quote);
  for (const candidate of candidates) {
    candidate.score = scoreCandidate(candidate, selector, candidate.occurrence);
  }
  const sorted = [...candidates].sort(compareCandidates);
  if (sorted.length === 0) {
    return { state: 'broken', reason: 'quote-missing', candidates: [], resolved: null };
  }
  if (sorted.length === 1) {
    return {
      state: 'resolved',
      reason: 'unique-quote',
      candidates: sorted,
      resolved: sorted[0] ?? null,
    };
  }
  return {
    state: 'ambiguous',
    reason: 'multiple-candidates',
    candidates: sorted,
    resolved: null,
  };
}

function imageSelector(anchor: Anchor): ImageAnchorSelector | null {
  const validation = validateAnchorSelector(anchor.selector, 'image');
  if (validation.selector === null || validation.selector.kind !== 'image') return null;
  if (validation.issues.length > 0) return null;
  return validation.selector as ImageAnchorSelector;
}

function resolveImageBinding(
  document: Document,
  index: BlockAnchorIndex,
  inspection: AnchorBindingInspection,
  selector: ImageAnchorSelector,
  issues: AnchorResolutionIssue[],
  assetAvailability: AssetAvailabilityIndex | undefined,
): ResolutionOutcome {
  const node = boundImageNode(index, inspection);
  if (node === null) {
    return { state: 'broken', reason: 'node-missing', candidates: [], resolved: null };
  }
  if (node.assetId === null) {
    issues.push({ code: 'invalid-selector', message: 'image node has no asset id' });
    return { state: 'broken', reason: 'asset-missing', candidates: [], resolved: null };
  }
  if (node.assetId !== selector.assetId) {
    return { state: 'broken', reason: 'asset-changed', candidates: [], resolved: null };
  }
  // File integrity is session state supplied by the runtime. A missing file or
  // a hash mismatch is a broken anchor even though the canonical record exists;
  // the branch, target, and alt text are never removed.
  const unavailable = assetAvailability?.[selector.assetId];
  if (unavailable === 'asset-changed') {
    return { state: 'broken', reason: 'asset-changed', candidates: [], resolved: null };
  }
  if (unavailable === 'asset-missing') {
    return { state: 'broken', reason: 'asset-missing', candidates: [], resolved: null };
  }
  if (document.assets[selector.assetId] === undefined) {
    return { state: 'broken', reason: 'asset-missing', candidates: [], resolved: null };
  }
  const expectedCrop = selector.crop ?? FULL_RECT;
  const actualCrop = node.crop ?? FULL_RECT;
  if (!rectsEqual(expectedCrop, actualCrop)) {
    return { state: 'broken', reason: 'crop-changed', candidates: [], resolved: null };
  }
  const candidate: AnchorCandidate = {
    range: {
      kind: 'image',
      nodePath: [...node.nodePath],
      assetId: selector.assetId,
      rect: selector.rect,
      ...(selector.crop === undefined ? {} : { crop: selector.crop }),
      point: selector.point,
    },
    score: 1000,
  };
  return {
    state: 'resolved',
    reason: 'exact-binding',
    candidates: [candidate],
    resolved: candidate,
  };
}

function resolveImageFallback(
  document: Document,
  index: BlockAnchorIndex,
  selector: ImageAnchorSelector,
  assetAvailability: AssetAvailabilityIndex | undefined,
): ResolutionOutcome {
  const unavailable = assetAvailability?.[selector.assetId];
  if (unavailable === 'asset-changed') {
    return { state: 'broken', reason: 'asset-changed', candidates: [], resolved: null };
  }
  if (unavailable === 'asset-missing') {
    return { state: 'broken', reason: 'asset-missing', candidates: [], resolved: null };
  }
  if (document.assets[selector.assetId] === undefined) {
    return { state: 'broken', reason: 'asset-missing', candidates: [], resolved: null };
  }
  const candidates = imageCandidates(index, selector.assetId).map((candidate) => ({
    ...candidate,
    range: {
      ...candidate.range,
      assetId: selector.assetId,
      rect: selector.rect,
      ...(selector.crop === undefined ? {} : { crop: selector.crop }),
      point: selector.point,
    },
  }));
  if (candidates.length === 0) {
    return { state: 'broken', reason: 'node-missing', candidates: [], resolved: null };
  }
  return {
    state: 'ambiguous',
    reason: 'candidate-requires-confirmation',
    candidates,
    resolved: null,
  };
}

function resolutionIssues(
  anchor: Anchor,
  inspection: AnchorBindingInspection,
  selectorValidationIssues: AnchorSelectorIssue[],
): AnchorResolutionIssue[] {
  const issues: AnchorResolutionIssue[] = [];
  for (const selectorIssue of selectorValidationIssues) {
    issues.push({
      code: selectorIssue.code === 'unsupported-anchor-kind' ? 'unsupported-kind' : 'invalid-selector',
      message: selectorIssue.message,
    });
  }
  for (const mirrorIssue of anchorSelectorMirrorIssues(anchor)) {
    issues.push({ code: 'selector-mismatch', message: mirrorIssue.message });
  }
  if (inspection.occurrences.some((occurrence) => occurrence.legacyConflict)) {
    issues.push({
      code: 'legacy-conflict',
      message: 'anchorIds wins but does not include the legacy anchorId',
    });
  }
  return issues;
}

function applyOutcome(
  anchor: Anchor,
  binding: AnchorResolution['binding'],
  outcome: ResolutionOutcome,
  issues: AnchorResolutionIssue[],
): AnchorResolution {
  const unique = new Map<string, AnchorResolutionIssue>();
  for (const issue of issues) {
    unique.set(`${issue.code}\u0000${issue.message}`, issue);
  }
  return {
    anchorId: anchor.id,
    blockId: anchor.blockId,
    state: outcome.state,
    reason: outcome.reason,
    candidates: outcome.candidates,
    resolved: outcome.resolved,
    binding,
    orderKey: resolvedOrderKey(anchor.id, outcome.resolved),
    issues: [...unique.values()],
  };
}

export interface AnchorResolutionOptions {
  /**
   * Session asset availability, keyed by asset id. Only image assets not
   * confirmed available are listed. Absent ids keep canonical-record behavior.
   */
  assetAvailability?: AssetAvailabilityIndex;
}

function resolveAnchorWithIndex(
  document: Document,
  anchor: Anchor,
  index: BlockAnchorIndex,
  options: AnchorResolutionOptions = {},
): AnchorResolution {
  const kind = anchor.kind;
  if (!isKnownAnchorKind(kind)) {
    return {
      anchorId: anchor.id,
      blockId: anchor.blockId,
      state: 'broken',
      reason: 'unsupported-kind',
      candidates: [],
      resolved: null,
      binding: 'none',
      orderKey: null,
      issues: [{ code: 'unsupported-kind', message: `unknown anchor kind "${String(kind)}"` }],
    };
  }

  const selectorValidation = validateAnchorSelector(anchor.selector, kind);
  const selector = selectorRecord(anchor);
  const inspection = inspectAnchorBinding(index, anchor.id);
  const issues = resolutionIssues(anchor, inspection, selectorValidation.issues);

  if (inspection.presence !== 'none') {
    const kindCheck = checkAnchorBindingKind(inspection, kind);
    if (!kindCheck.ok) {
      return applyOutcome(
        anchor,
        inspection.presence,
        { state: 'broken', reason: 'kind-mismatch', candidates: [], resolved: null },
        [
          ...issues,
          {
            code: 'kind-mismatch',
            message: `anchor "${anchor.id}" is bound to the wrong content node kind`,
          },
        ],
      );
    }
    if (inspection.reason === 'duplicate-binding' || inspection.reason === 'mixed-binding') {
      return applyOutcome(
        anchor,
        inspection.presence,
        { state: 'broken', reason: 'duplicate-binding', candidates: [], resolved: null },
        issues,
      );
    }
    if (inspection.reason === 'not-contiguous') {
      return applyOutcome(
        anchor,
        inspection.presence,
        { state: 'broken', reason: 'not-contiguous', candidates: [], resolved: null },
        issues,
      );
    }
    if (inspection.reason === 'crosses-barrier') {
      return applyOutcome(
        anchor,
        inspection.presence,
        { state: 'broken', reason: 'crosses-barrier', candidates: [], resolved: null },
        issues,
      );
    }
    if (inspection.reason === 'empty-binding' || inspection.reason === 'invalid-binding') {
      return applyOutcome(
        anchor,
        inspection.presence,
        {
          state: 'broken',
          reason: inspection.reason === 'empty-binding' ? 'empty-binding' : 'invalid-selector',
          candidates: [],
          resolved: null,
        },
        issues,
      );
    }

    if (kind === 'text') {
      return applyOutcome(
        anchor,
        inspection.presence,
        resolveTextBinding(anchor, index, inspection, selector),
        issues,
      );
    }
    if (kind === 'formula') {
      return applyOutcome(
        anchor,
        inspection.presence,
        resolveFormulaBinding(index, inspection, anchor, selector, issues),
        issues,
      );
    }
    if (kind === 'code') {
      return applyOutcome(
        anchor,
        inspection.presence,
        resolveCodeBinding(index, inspection, anchor, selector, issues),
        issues,
      );
    }
    const image = imageSelector(anchor);
    if (image === null) {
      return applyOutcome(
        anchor,
        inspection.presence,
        { state: 'broken', reason: 'invalid-selector', candidates: [], resolved: null },
        issues,
      );
    }
    return applyOutcome(
      anchor,
      inspection.presence,
      resolveImageBinding(
        document,
        index,
        inspection,
        image,
        issues,
        options.assetAvailability,
      ),
      issues,
    );
  }

  const selectorKind = selector?.['kind'];
  if (isString(selectorKind) && selectorKind !== kind) {
    issues.push({
      code: 'invalid-selector',
      message: `selector.kind "${selectorKind}" does not match anchor.kind "${kind}"`,
    });
    return applyOutcome(
      anchor,
      'none',
      { state: 'broken', reason: 'invalid-selector', candidates: [], resolved: null },
      issues,
    );
  }

  if (kind === 'text') {
    return applyOutcome(
      anchor,
      'none',
      resolveTextFallback(anchor, index, selector, issues),
      issues,
    );
  }
  if (kind === 'formula') {
    return applyOutcome(
      anchor,
      'none',
      resolveFormulaFallback(index, anchor, selector, issues),
      issues,
    );
  }
  if (kind === 'code') {
    return applyOutcome(
      anchor,
      'none',
      resolveCodeFallback(index, anchor, selector, issues),
      issues,
    );
  }
  const image = imageSelector(anchor);
  if (image === null) {
    return applyOutcome(
      anchor,
      'none',
      { state: 'broken', reason: 'invalid-selector', candidates: [], resolved: null },
      issues,
    );
  }
  return applyOutcome(
    anchor,
    'none',
    resolveImageFallback(document, index, image, options.assetAvailability),
    issues,
  );
}

function hasOutgoingBranch(document: Document, anchorId: string): boolean {
  return Object.values(document.branches).some(
    (branch) => branch.source.anchorId === anchorId,
  );
}

function outgoingAnchorIds(document: Document): Set<string> {
  const ids = new Set<string>();
  for (const branch of Object.values(document.branches)) {
    if (branch.source.anchorId !== undefined) ids.add(branch.source.anchorId);
  }
  return ids;
}

/**
 * Resolve one anchor.
 *
 * - `block-missing` wins over every other state.
 * - `idle` wins when the anchor has no outgoing branch: the marker is hidden
 *   and the anchor is not listed in health until a branch exists.
 * - exact binding or a unique fallback is required to resolve; everything else
 *   is ambiguous or broken. `lastKnown` is never read.
 */
export function resolveAnchor(
  document: Document,
  anchorOrId: Anchor | string,
  options: AnchorResolutionOptions = {},
): AnchorResolution {
  const anchor =
    typeof anchorOrId === 'string' ? document.anchors[anchorOrId] : anchorOrId;
  if (anchor === undefined) {
    return emptyResolution(
      typeof anchorOrId === 'string' ? anchorOrId : '',
      '',
      'broken',
      'anchor-missing',
    );
  }
  const block = document.blocks[anchor.blockId];
  if (block === undefined) {
    return withRepairFlags(
      anchor,
      emptyResolution(anchor.id, anchor.blockId, 'block-missing', 'block-missing'),
    );
  }
  if (!hasOutgoingBranch(document, anchor.id)) {
    return withRepairFlags(
      anchor,
      emptyResolution(anchor.id, anchor.blockId, 'idle', 'no-outgoing-branch'),
    );
  }
  const index = buildBlockAnchorIndex(anchor.blockId, block.content);
  return withRepairFlags(anchor, resolveAnchorWithIndex(document, anchor, index, options));
}

/** Attach stored repair hints to a resolution without changing its state. */
function withRepairFlags(anchor: Anchor, resolution: AnchorResolution): AnchorResolution {
  const flags = Array.isArray(anchor.repairFlags)
    ? anchor.repairFlags.filter((flag): flag is string => typeof flag === 'string' && flag.length > 0)
    : [];
  if (flags.length === 0) return resolution;
  return { ...resolution, repairFlags: [...new Set(flags)].sort() };
}

function stateRank(state: AnchorState): number {
  if (state === 'resolved') return 0;
  if (state === 'ambiguous') return 1;
  if (state === 'broken') return 2;
  if (state === 'idle') return 3;
  return 4;
}

export function compareAnchorResolutions(
  left: AnchorResolution,
  right: AnchorResolution,
): number {
  if (left.orderKey !== null && right.orderKey !== null) {
    const order = compareStrings(left.orderKey, right.orderKey);
    if (order !== 0) return order;
  } else if (left.orderKey !== null) {
    return -1;
  } else if (right.orderKey !== null) {
    return 1;
  }
  const rank = stateRank(left.state) - stateRank(right.state);
  if (rank !== 0) return rank;
  return compareStrings(left.anchorId, right.anchorId);
}

/** Resolve every anchor belonging to one block, in content order. */
export function resolveBlockAnchors(
  document: Document,
  blockId: string,
  options: AnchorResolutionOptions = {},
): AnchorResolution[] {
  const block = document.blocks[blockId];
  if (block === undefined) return [];
  const anchors = Object.values(document.anchors).filter(
    (anchor) => anchor.blockId === blockId,
  );
  if (anchors.length === 0) return [];
  const index = buildBlockAnchorIndex(blockId, block.content);
  const outgoing = outgoingAnchorIds(document);
  return anchors
    .map((anchor) => {
      if (!outgoing.has(anchor.id)) {
        return withRepairFlags(
          anchor,
          emptyResolution(anchor.id, anchor.blockId, 'idle', 'no-outgoing-branch'),
        );
      }
      return withRepairFlags(anchor, resolveAnchorWithIndex(document, anchor, index, options));
    })
    .sort(compareAnchorResolutions);
}

export interface DocumentAnchorResolutions extends JsonObject {
  byId: Record<string, AnchorResolution>;
  byBlock: Record<string, AnchorResolution[]>;
  anchorIds: string[];
  counts: Record<AnchorState, number>;
}

/**
 * Resolve every anchor against already-built block indexes.
 *
 * The caller owns the block indexes (the session's `AnchorIndex` keeps them
 * across revisions). This function owns the resolution contract itself —
 * `block-missing` → `idle` → binding/fallback precedence, repair flags,
 * grouping and ordering — so no index implementation can restate it.
 */
export function resolveDocumentAnchorsWithIndexes(
  document: Document,
  indexes: ReadonlyMap<string, BlockAnchorIndex>,
  options: AnchorResolutionOptions = {},
): DocumentAnchorResolutions {
  const byId: Record<string, AnchorResolution> = {};
  const byBlock: Record<string, AnchorResolution[]> = {};
  const counts: Record<AnchorState, number> = {
    resolved: 0,
    ambiguous: 0,
    broken: 0,
    idle: 0,
    'block-missing': 0,
  };
  const outgoing = outgoingAnchorIds(document);
  const anchorIds = Object.keys(document.anchors).sort(compareStrings);
  for (const anchorId of anchorIds) {
    const anchor = document.anchors[anchorId];
    if (anchor === undefined) continue;
    let resolution: AnchorResolution;
    const index = indexes.get(anchor.blockId);
    if (index === undefined) {
      resolution = withRepairFlags(
        anchor,
        emptyResolution(anchor.id, anchor.blockId, 'block-missing', 'block-missing'),
      );
    } else if (!outgoing.has(anchor.id)) {
      resolution = withRepairFlags(
        anchor,
        emptyResolution(anchor.id, anchor.blockId, 'idle', 'no-outgoing-branch'),
      );
    } else {
      resolution = withRepairFlags(anchor, resolveAnchorWithIndex(document, anchor, index, options));
    }
    byId[anchorId] = resolution;
    const list = byBlock[anchor.blockId] ?? [];
    list.push(resolution);
    byBlock[anchor.blockId] = list;
    counts[resolution.state] += 1;
  }
  for (const list of Object.values(byBlock)) list.sort(compareAnchorResolutions);
  return { byId, byBlock, anchorIds, counts };
}

/**
 * Resolve every anchor in the document. Each block index is built once, so
 * document load stays linear in content size plus anchors.
 */
export function resolveDocumentAnchors(
  document: Document,
  options: AnchorResolutionOptions = {},
): DocumentAnchorResolutions {
  const indexes = new Map<string, BlockAnchorIndex>();
  const anchorBlockIds = new Set(
    Object.values(document.anchors).map((anchor) => anchor.blockId),
  );
  for (const [blockId, block] of Object.entries(document.blocks)) {
    if (!anchorBlockIds.has(blockId)) continue;
    indexes.set(blockId, buildBlockAnchorIndex(blockId, block.content));
  }
  return resolveDocumentAnchorsWithIndexes(document, indexes, options);
}

/** Content block helper used by callers that already hold the block. */
export function buildBlockIndexFor(block: ContentBlock): BlockAnchorIndex {
  return buildBlockAnchorIndex(block.id, block.content);
}
