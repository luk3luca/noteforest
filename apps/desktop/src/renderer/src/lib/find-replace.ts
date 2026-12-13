/**
 * Pure find-and-replace over canonical `ContentNode` trees.
 *
 * Matches NoteForest's case-insensitive Find semantics (including Unicode-aware
 * whole-word matching), replacing inside text nodes and formula `attrs.latex`
 * while preserving every mark, anchor binding, and unknown field, and pruning
 * empty text nodes so ProseMirror never receives illegal empty text nodes.
 */

import type { ContentNode } from '@noteforest/core';

export interface ReplaceOptions {
  wholeWord?: boolean;
  /** Replace only a single match (default: replace all matches in the block). */
  once?: boolean;
  /**
   * 0-based occurrence index inside this block to replace when `once: true`
   * (defaults to `0`, i.e. the first match).
   */
  targetOccurrence?: number;
}

export interface ReplaceResult {
  content: ContentNode;
  count: number;
}

const FORMULA_TYPES = new Set(['inlineMath', 'blockMath', 'mathBlock']);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildPattern(query: string, wholeWord: boolean): RegExp {
  const escaped = escapeRegExp(query);
  // Unicode-aware word boundaries so accented words (`perché`, `città`) work
  // properly and non-ASCII terms match as whole words.
  const source = wholeWord
    ? `(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`
    : escaped;
  return new RegExp(source, 'giu');
}

export function replaceInContentNode(
  node: ContentNode,
  query: string,
  replacement: string,
  options: ReplaceOptions = {},
): ReplaceResult {
  if (query.length === 0) return { content: node, count: 0 };
  const pattern = buildPattern(query, options.wholeWord === true);
  const once = options.once === true;
  const targetOccurrence = Math.max(0, options.targetOccurrence ?? 0);
  let seen = 0;
  let replaced = 0;

  function replaceString(source: string): { text: string; didReplace: boolean } {
    pattern.lastIndex = 0;
    let didReplace = false;
    const next = source.replace(pattern, (match) => {
      const idx = seen;
      seen += 1;
      if (once) {
        if (replaced === 0 && idx === targetOccurrence) {
          replaced += 1;
          didReplace = true;
          return replacement;
        }
        return match;
      }
      replaced += 1;
      didReplace = true;
      return replacement;
    });
    return { text: next, didReplace };
  }

  function walk(current: ContentNode): ContentNode | null {
    if (once && replaced > 0) return current;
    let changed = false;
    let nextText = current.text;
    let nextAttrs = current.attrs;
    let nextChildren = current.children;

    if (typeof current.text === 'string' && current.text.length > 0) {
      const res = replaceString(current.text);
      if (res.didReplace) {
        // ProseMirror forbids empty text nodes (`RangeError: Empty text nodes are not allowed`).
        if (current.type === 'text' && res.text.length === 0) {
          return null;
        }
        nextText = res.text;
        changed = true;
      }
    }

    if (
      (!once || replaced === 0) &&
      FORMULA_TYPES.has(current.type) &&
      typeof current.attrs?.['latex'] === 'string'
    ) {
      const res = replaceString(current.attrs['latex']);
      if (res.didReplace) {
        nextAttrs = { ...current.attrs, latex: res.text };
        changed = true;
      }
    }

    if ((!once || replaced === 0) && Array.isArray(current.children) && current.children.length > 0) {
      const mapped: ContentNode[] = [];
      let childChanged = false;
      for (const child of current.children) {
        const nextChild = walk(child);
        if (nextChild === null) {
          childChanged = true;
          continue;
        }
        if (nextChild !== child) childChanged = true;
        mapped.push(nextChild);
      }
      if (childChanged) {
        nextChildren = mapped;
        changed = true;
      }
    }

    if (!changed) return current;
    return {
      ...current,
      ...(nextText === undefined ? {} : { text: nextText }),
      ...(nextAttrs === undefined ? {} : { attrs: nextAttrs }),
      ...(nextChildren === undefined ? {} : { children: nextChildren }),
    };
  }

  const out = walk(node);
  return { content: out ?? node, count: replaced };
}
