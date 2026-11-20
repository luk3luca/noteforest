/**
 * Anchor selector shapes, validation, mirror checks, and selector derivation.
 *
 * Selectors are the durable descriptors an anchor stores for repair. Validation
 * is warning-only: a bad selector is flagged, never rewritten. The
 * `*SelectorForBinding` helpers derive a durable selector from a transient
 * binding so the caller can reject the change before mutating the document.
 */

import type { Anchor, AnchorKind, ContentNode, JsonObject } from '../types.js';
import { isFiniteNumber, isInteger, isRecord, isString } from '../guards.js';
import {
  codePointLength,
  codePointSlice,
  isKnownAnchorKind,
  type AnchorBinding,
  type AnchorRect,
} from './shared.js';
import {
  codeBlockText,
  codeLineRange,
  findQuoteOccurrences,
  getNodeAtPath,
  projectionContext,
  textContext,
} from './projection.js';
import {
  inspectAnchorBinding,
  mergeAnchorBinding,
  readContentAnchorBinding,
} from './bindings.js';
import { buildBlockAnchorIndex } from './index.js';

// ---------------------------------------------------------------------------
// Selector shapes (spec §4.4, ADR-0005 §2, design §2.4)
// ---------------------------------------------------------------------------

export interface TextAnchorSelector extends JsonObject {
  kind: 'text';
  quote: string;
  prefix?: string;
  suffix?: string;
  occurrenceHint?: number;
}

export interface FormulaWholeAnchorSelector extends JsonObject {
  kind: 'formula';
  form: 'whole';
  latex: string;
}

export interface FormulaTermAnchorSelector extends JsonObject {
  kind: 'formula';
  form: 'term';
  latex: string;
  latexStart?: number;
  occurrenceHint?: number;
  latexPrefix?: string;
  latexSuffix?: string;
}

export type FormulaAnchorSelector = FormulaWholeAnchorSelector | FormulaTermAnchorSelector;

export interface CodeAnchorSelector extends JsonObject {
  kind: 'code';
  quote: string;
  form?: 'whole' | 'range';
  prefix?: string;
  suffix?: string;
  occurrenceHint?: number;
  /** Unicode code point offset, inclusive. */
  startOffset?: number;
  /** Unicode code point offset, exclusive. */
  endOffset?: number;
  lineStart?: number;
  lineEnd?: number;
}

export interface ImageAnchorSelector extends JsonObject {
  kind: 'image';
  assetId: string;
  rect: AnchorRect;
  crop?: AnchorRect;
  point: boolean;
  label?: string;
}

/** Unknown kinds are preserved by A12 and flagged, never dropped. */
export interface UnknownAnchorSelector extends JsonObject {
  kind: string;
}

export type AnchorSelector =
  | TextAnchorSelector
  | FormulaAnchorSelector
  | CodeAnchorSelector
  | ImageAnchorSelector
  | UnknownAnchorSelector;

export interface AnchorSelectorIssue {
  code: 'invalid-anchor-selector' | 'unsupported-anchor-kind';
  message: string;
}

export interface AnchorSelectorValidation {
  selector: AnchorSelector | null;
  issues: AnchorSelectorIssue[];
}

function issue(
  code: AnchorSelectorIssue['code'],
  message: string,
): AnchorSelectorIssue {
  return { code, message };
}

function validateRectValue(
  value: unknown,
  label: string,
  issues: AnchorSelectorIssue[],
): boolean {
  if (!isRecord(value)) {
    issues.push(issue('invalid-anchor-selector', `${label} must be a normalized rect`));
    return false;
  }
  let ok = true;
  for (const key of ['x', 'y', 'width', 'height'] as const) {
    const entry = value[key];
    if (!isFiniteNumber(entry)) {
      issues.push(issue('invalid-anchor-selector', `${label}.${key} must be a finite number`));
      ok = false;
    } else if (entry < 0 || entry > 1) {
      issues.push(issue('invalid-anchor-selector', `${label}.${key} must be within 0–1`));
      ok = false;
    }
  }
  if (!ok) return false;
  const x = value['x'] as number;
  const y = value['y'] as number;
  const width = value['width'] as number;
  const height = value['height'] as number;
  if (x + width > 1 + 1e-9 || y + height > 1 + 1e-9) {
    issues.push(issue('invalid-anchor-selector', `${label} must fit inside 0–1`));
    ok = false;
  }
  return ok;
}

/**
 * Validate a selector independently of its anchor record.
 *
 * Selector problems are warnings in `validateDocument` (A5): the record is
 * preserved, flagged for repair, and never silently rewritten.
 */
export function validateAnchorSelector(
  value: unknown,
  expectedKind?: AnchorKind,
): AnchorSelectorValidation {
  const issues: AnchorSelectorIssue[] = [];
  if (!isRecord(value)) {
    issues.push(issue('invalid-anchor-selector', 'selector must be an object'));
    return { selector: null, issues };
  }
  const kindValue = value['kind'];
  if (!isString(kindValue) || kindValue.length === 0) {
    issues.push(issue('invalid-anchor-selector', 'selector.kind must be a string'));
    return { selector: null, issues };
  }
  if (expectedKind !== undefined && kindValue !== expectedKind) {
    issues.push(
      issue(
        'invalid-anchor-selector',
        `selector.kind "${kindValue}" does not match anchor.kind "${expectedKind}"`,
      ),
    );
  }
  if (!isKnownAnchorKind(kindValue)) {
    issues.push(issue('unsupported-anchor-kind', `unknown anchor selector kind "${kindValue}"`));
    return { selector: value as UnknownAnchorSelector, issues };
  }

  if (kindValue === 'text') {
    const quote = value['quote'];
    if (!isString(quote) || quote.length === 0) {
      issues.push(issue('invalid-anchor-selector', 'text selector.quote must be a non-empty string'));
    }
    for (const key of ['prefix', 'suffix'] as const) {
      if (value[key] !== undefined && !isString(value[key])) {
        issues.push(issue('invalid-anchor-selector', `text selector.${key} must be a string`));
      }
    }
    const hint = value['occurrenceHint'];
    if (hint !== undefined && (!isInteger(hint) || hint < 1)) {
      issues.push(issue('invalid-anchor-selector', 'occurrenceHint must be a positive integer'));
    }
    return { selector: value as TextAnchorSelector, issues };
  }

  if (kindValue === 'formula') {
    const form = value['form'];
    if (form !== 'whole' && form !== 'term') {
      issues.push(issue('invalid-anchor-selector', 'formula selector.form must be "whole" or "term"'));
    }
    const latex = value['latex'];
    if (!isString(latex)) {
      issues.push(issue('invalid-anchor-selector', 'formula selector.latex must be a string'));
    } else if (form === 'term' && latex.length === 0) {
      issues.push(issue('invalid-anchor-selector', 'formula term selector.latex must not be empty'));
    }
    for (const key of ['latexPrefix', 'latexSuffix'] as const) {
      if (value[key] !== undefined && !isString(value[key])) {
        issues.push(issue('invalid-anchor-selector', `formula selector.${key} must be a string`));
      }
    }
    if (value['latexStart'] !== undefined && (!isInteger(value['latexStart']) || value['latexStart'] < 0)) {
      issues.push(issue('invalid-anchor-selector', 'formula selector.latexStart must be a non-negative integer'));
    }
    if (
      value['occurrenceHint'] !== undefined &&
      (!isInteger(value['occurrenceHint']) || value['occurrenceHint'] < 1)
    ) {
      issues.push(issue('invalid-anchor-selector', 'occurrenceHint must be a positive integer'));
    }
    return { selector: value as FormulaAnchorSelector, issues };
  }

  if (kindValue === 'code') {
    const quote = value['quote'];
    if (!isString(quote) || quote.length === 0) {
      issues.push(issue('invalid-anchor-selector', 'code selector.quote must be a non-empty string'));
    }
    if (value['form'] !== undefined && value['form'] !== 'whole' && value['form'] !== 'range') {
      issues.push(issue('invalid-anchor-selector', 'code selector.form must be "whole" or "range"'));
    }
    for (const key of ['prefix', 'suffix'] as const) {
      if (value[key] !== undefined && !isString(value[key])) {
        issues.push(issue('invalid-anchor-selector', `code selector.${key} must be a string`));
      }
    }
    if (
      value['occurrenceHint'] !== undefined &&
      (!isInteger(value['occurrenceHint']) || value['occurrenceHint'] < 1)
    ) {
      issues.push(issue('invalid-anchor-selector', 'occurrenceHint must be a positive integer'));
    }
    const start = value['startOffset'];
    const end = value['endOffset'];
    if (start !== undefined && (!isInteger(start) || start < 0)) {
      issues.push(issue('invalid-anchor-selector', 'code selector.startOffset must be a non-negative integer'));
    }
    if (end !== undefined && (!isInteger(end) || end < 0)) {
      issues.push(issue('invalid-anchor-selector', 'code selector.endOffset must be a non-negative integer'));
    }
    if ((start === undefined) !== (end === undefined)) {
      issues.push(issue('invalid-anchor-selector', 'code offsets must be present together'));
    } else if (isInteger(start) && isInteger(end) && start > end) {
      issues.push(issue('invalid-anchor-selector', 'code startOffset must not exceed endOffset'));
    }
    const lineStart = value['lineStart'];
    const lineEnd = value['lineEnd'];
    if (lineStart !== undefined && (!isInteger(lineStart) || lineStart < 1)) {
      issues.push(issue('invalid-anchor-selector', 'code selector.lineStart must be a positive integer'));
    }
    if (lineEnd !== undefined && (!isInteger(lineEnd) || lineEnd < 1)) {
      issues.push(issue('invalid-anchor-selector', 'code selector.lineEnd must be a positive integer'));
    }
    if ((lineStart === undefined) !== (lineEnd === undefined)) {
      issues.push(issue('invalid-anchor-selector', 'code line hints must be present together'));
    } else if (isInteger(lineStart) && isInteger(lineEnd) && lineStart > lineEnd) {
      issues.push(issue('invalid-anchor-selector', 'code lineStart must not exceed lineEnd'));
    }
    return { selector: value as CodeAnchorSelector, issues };
  }

  // Image selector.
  const assetId = value['assetId'];
  if (!isString(assetId) || assetId.length === 0) {
    issues.push(issue('invalid-anchor-selector', 'image selector.assetId must be a non-empty string'));
  }
  const rectOk = validateRectValue(value['rect'], 'image selector.rect', issues);
  const crop = value['crop'];
  if (crop !== undefined) {
    validateRectValue(crop, 'image selector.crop', issues);
  }
  const point = value['point'];
  if (typeof point !== 'boolean') {
    issues.push(issue('invalid-anchor-selector', 'image selector.point must be a boolean'));
  } else if (rectOk && isRecord(value['rect'])) {
    const width = value['rect']['width'] as number;
    const height = value['rect']['height'] as number;
    const zero = width === 0 && height === 0;
    if (point !== zero) {
      issues.push(
        issue(
          'invalid-anchor-selector',
          'image selector.point must be true exactly when width and height are zero',
        ),
      );
    }
  }
  if (value['label'] !== undefined && !isString(value['label'])) {
    issues.push(issue('invalid-anchor-selector', 'image selector.label must be a string'));
  }
  return { selector: value as ImageAnchorSelector, issues };
}

export interface AnchorMirrorIssue {
  field: 'quote' | 'prefix' | 'suffix' | 'occurrenceHint';
  message: string;
}

/**
 * Compare the canonical selector with the optional top-level compatibility
 * mirrors. On read the selector wins; a disagreement is flagged for repair,
 * never rewritten.
 */
export function anchorSelectorMirrorIssues(anchor: Anchor): AnchorMirrorIssue[] {
  if (!isRecord(anchor.selector)) return [];
  const selector = anchor.selector;
  const kind = anchor.kind;
  const issues: AnchorMirrorIssue[] = [];

  const compare = (
    field: AnchorMirrorIssue['field'],
    selectorValue: unknown,
    mirrorValue: unknown,
    label: string,
  ): void => {
    if (selectorValue === undefined || mirrorValue === undefined) return;
    if (selectorValue !== mirrorValue) {
      issues.push({
        field,
        message: `anchor.${label} does not match selector.${field}`,
      });
    }
  };

  if (kind === 'text' || kind === 'code') {
    compare('quote', selector['quote'], anchor.quote, 'quote');
    compare('prefix', selector['prefix'], anchor.prefix, 'prefix');
    compare('suffix', selector['suffix'], anchor.suffix, 'suffix');
    compare('occurrenceHint', selector['occurrenceHint'], anchor.occurrenceHint, 'occurrenceHint');
  } else if (kind === 'formula') {
    compare('quote', selector['latex'], anchor.quote, 'quote');
    compare('prefix', selector['latexPrefix'], anchor.prefix, 'prefix');
    compare('suffix', selector['latexSuffix'], anchor.suffix, 'suffix');
    compare('occurrenceHint', selector['occurrenceHint'], anchor.occurrenceHint, 'occurrenceHint');
  } else if (kind === 'image') {
    compare('quote', selector['label'], anchor.quote, 'quote');
  }
  return issues;
}

// ---------------------------------------------------------------------------
// Selector derivation from a binding
// ---------------------------------------------------------------------------

/**
 * Derive a durable text-anchor selector from a text binding.
 *
 * The binding is truth; the selector is the repair descriptor. The helper
 * applies the binding to a copy with a probe ID, inspects the resulting
 * contiguous run, and reads quote/context/occurrence from the plain-text
 * projection. Returns null when the binding is not one contiguous text run
 * (crosses a barrier, empty, disjoint, or wrong kind) so the caller can reject
 * before mutating the document.
 */
export function textAnchorSelectorForBinding(
  content: ContentNode,
  binding: AnchorBinding,
  contextLength = 32,
): TextAnchorSelector | null {
  if (binding.kind !== 'text') return null;
  let probeId = '__noteforest_text_anchor_probe__';
  let suffix = 0;
  while (readContentAnchorBinding(content, probeId) !== null) {
    suffix += 1;
    probeId = `__noteforest_text_anchor_probe_${suffix}__`;
  }

  let merged: ContentNode;
  try {
    merged = mergeAnchorBinding(content, probeId, binding);
  } catch {
    return null;
  }
  const index = buildBlockAnchorIndex('probe', merged);
  const inspection = inspectAnchorBinding(index, probeId);
  if (inspection.reason !== 'none' || inspection.textRange === null) return null;

  const { start, end } = inspection.textRange;
  const quote = codePointSlice(index.projection.text, start, end);
  if (quote.length === 0) return null;
  const { prefix, suffix: after } = projectionContext(
    index.projection,
    start,
    end,
    contextLength,
  );
  const occurrences = findQuoteOccurrences(index.projection.text, quote);
  const occurrence = occurrences.findIndex(
    (candidate) => candidate.start === start && candidate.end === end,
  );

  return {
    kind: 'text',
    quote,
    ...(prefix.length === 0 ? {} : { prefix }),
    ...(after.length === 0 ? {} : { suffix: after }),
    occurrenceHint: occurrence >= 0 ? occurrence + 1 : 1,
  };
}

/**
 * Derive a durable code-anchor selector from a code binding.
 *
 * The binding is truth for the content change; the selector stores the exact
 * code quote, bounded context, and code-point offsets/line hints. Offset and
 * line values are hints: resolution uses the quote and treats repeated quotes
 * as ambiguous. Returns null when the binding is not one non-empty range
 * inside one code block.
 */
export function codeAnchorSelectorForBinding(
  content: ContentNode,
  binding: AnchorBinding,
  contextLength = 32,
): CodeAnchorSelector | null {
  if (binding.kind !== 'code') return null;
  const node = getNodeAtPath(content, binding.nodePath);
  if (node === null || node.type !== 'codeBlock') return null;
  const text = codeBlockText(node);
  const length = codePointLength(text);
  const { startOffset, endOffset } = binding;
  if (
    !Number.isInteger(startOffset) ||
    !Number.isInteger(endOffset) ||
    startOffset < 0 ||
    endOffset > length ||
    startOffset >= endOffset
  ) {
    return null;
  }
  const quote = codePointSlice(text, startOffset, endOffset);
  if (quote.length === 0) return null;
  const occurrences = findQuoteOccurrences(text, quote);
  const occurrence = occurrences.findIndex(
    (candidate) => candidate.start === startOffset && candidate.end === endOffset,
  );
  if (occurrence < 0) return null;
  const { prefix, suffix } = textContext(text, startOffset, endOffset, contextLength);
  const lines = codeLineRange(text, startOffset, endOffset);
  return {
    kind: 'code',
    quote,
    form: startOffset === 0 && endOffset === length ? 'whole' : 'range',
    ...(prefix.length === 0 ? {} : { prefix }),
    ...(suffix.length === 0 ? {} : { suffix }),
    occurrenceHint: occurrence + 1,
    startOffset,
    endOffset,
    lineStart: lines.lineStart,
    lineEnd: lines.lineEnd,
  };
}
