import type { ContentNode } from '@noteforest/core';

export type BlockAccent = 'blue' | 'green' | 'amber' | 'rose' | 'purple';

export const BLOCK_ACCENTS: ReadonlyArray<{
  readonly id: BlockAccent;
  readonly label: string;
}> = [
  { id: 'blue', label: 'Blue — Definition' },
  { id: 'green', label: 'Green — Example' },
  { id: 'amber', label: 'Amber — Note' },
  { id: 'rose', label: 'Rose — Warning' },
  { id: 'purple', label: 'Purple — Theorem' },
];

const VALID_ACCENTS = new Set<string>(BLOCK_ACCENTS.map((item) => item.id));

/** Read the optional semantic accent color from a block's canonical content root. */
export function blockAccentFromContent(
  content: { attrs?: Record<string, unknown> } | undefined,
): BlockAccent | null {
  const raw = content?.attrs?.['accent'];
  return typeof raw === 'string' && VALID_ACCENTS.has(raw) ? (raw as BlockAccent) : null;
}

/** Return canonical block content with `accent` set or cleared on its root attrs. */
export function contentWithBlockAccent(
  content: ContentNode,
  accent: BlockAccent | null,
): ContentNode {
  const attrs = { ...(content.attrs ?? {}) };
  if (accent === null || !VALID_ACCENTS.has(accent)) {
    delete attrs['accent'];
  } else {
    attrs['accent'] = accent;
  }
  const hasAttrs = Object.keys(attrs).length > 0;
  if (!hasAttrs) {
    const { attrs: _dropped, ...rest } = content;
    return rest;
  }
  return { ...content, attrs };
}

/** Recursively strip canonical `anchor` marks and `anchorIds` attrs when duplicating a block. */
export function stripCanonicalAnchors(node: ContentNode): ContentNode {
  const next: ContentNode = { ...node };
  if (node.attrs !== undefined) {
    const attrs = { ...node.attrs };
    delete attrs['anchorIds'];
    delete attrs['anchorId'];
    if (Object.keys(attrs).length > 0) next.attrs = attrs;
    else delete next.attrs;
  }
  if (Array.isArray(node.marks)) {
    const marks = node.marks.filter((mark) => mark.type !== 'anchor');
    if (marks.length > 0) next.marks = marks;
    else delete next.marks;
  }
  if (Array.isArray(node.children)) {
    next.children = node.children.map(stripCanonicalAnchors);
  }
  return next;
}
