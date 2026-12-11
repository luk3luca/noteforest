/**
 * Pure find-and-replace over canonical `ContentNode` trees.
 *
 * Matches NoteForest's case-insensitive Find semantics (including optional
 * whole-word matching), replacing inside text nodes and formula `attrs.latex`
 * while preserving every mark, anchor binding, and unknown field.
 */

import type { ContentNode } from '@noteforest/core';

export interface ReplaceOptions {
  wholeWord?: boolean;
  /** Replace only the first match in this block. */
  once?: boolean;
}

export interface ReplaceResult {
  content: ContentNode;
  count: number;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildPattern(query: string, wholeWord: boolean): RegExp {
  const escaped = escapeRegExp(query);
  const source = wholeWord ? `\\b${escaped}\\b` : escaped;
  return new RegExp(source, 'gi');
}

function replaceInString(
  source: string,
  pattern: RegExp,
  replacement: string,
  once: boolean,
): { text: string; count: number } {
  if (once) {
    pattern.lastIndex = 0;
    const match = pattern.exec(source);
    if (match === null) return { text: source, count: 0 };
    const next =
      source.slice(0, match.index) +
      replacement +
      source.slice(match.index + match[0].length);
    return { text: next, count: 1 };
  }
  let count = 0;
  pattern.lastIndex = 0;
  const next = source.replace(pattern, () => {
    count += 1;
    return replacement;
  });
  return { text: next, count };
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
  let total = 0;

  function walk(current: ContentNode): ContentNode {
    if (once && total > 0) return current;
    let changed = false;
    let nextText = current.text;
    let nextAttrs = current.attrs;
    let nextChildren = current.children;

    if (typeof current.text === 'string' && current.text.length > 0) {
      const res = replaceInString(current.text, pattern, replacement, once);
      if (res.count > 0) {
        total += res.count;
        nextText = res.text;
        changed = true;
      }
    }

    if (
      (!once || total === 0) &&
      (current.type === 'inlineMath' || current.type === 'blockMath') &&
      typeof current.attrs?.['latex'] === 'string'
    ) {
      const res = replaceInString(current.attrs['latex'], pattern, replacement, once);
      if (res.count > 0) {
        total += res.count;
        nextAttrs = { ...current.attrs, latex: res.text };
        changed = true;
      }
    }

    if ((!once || total === 0) && Array.isArray(current.children) && current.children.length > 0) {
      const mapped = current.children.map((child) => walk(child));
      if (mapped.some((child, idx) => child !== current.children![idx])) {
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

  return { content: walk(node), count: total };
}
