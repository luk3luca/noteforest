/**
 * Inline code range detection for the live-preview delimiters.
 *
 * The `code` mark stays canonical: no backtick is ever stored in the document.
 * While the caret is inside one contiguous marked range, the editor renders a
 * widget backtick at each end; when the caret leaves, the widgets disappear and
 * the range renders as the normal chip. The range calculation is pure so it is
 * unit-tested without a DOM.
 */

import type { MarkType, Node as PMNode } from '@tiptap/pm/model';

export interface InlineCodeRange {
  /** ProseMirror position immediately before the first marked character. */
  from: number;
  /** ProseMirror position immediately after the last marked character. */
  to: number;
}

/**
 * What a backtick key press should do:
 *
 * - `native`: leave the event alone (modifier chord, code block, other key);
 * - `literal`: insert one literal backtick (`⇧`` on a US layout handles `~`'s
 *   physical key without letting the shifted character reach the document);
 * - `toggle`: toggle/wrap the stored `code` mark.
 */
export type BacktickIntent = 'native' | 'literal' | 'toggle';

/** The keyboard fields the backtick rule reads; a DOM KeyboardEvent fits. */
export interface BacktickKeyEvent {
  key: string;
  code: string;
  shiftKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
}

/**
 * Classify one key press for the inline-code backtick extension.
 *
 * Guard order matters (H-20): a modifier chord is never ours (`⇧⌘~` is the
 * macOS window-cycling shortcut on a US layout), and inside a code block every
 * backtick/tilde is literal text, so neither may fall into the Shift+Backquote
 * branch below them.
 */
export function backtickKeyIntent(
  event: BacktickKeyEvent,
  parentTypeName: string,
): BacktickIntent {
  if (event.metaKey || event.ctrlKey || event.altKey) return 'native';
  if (parentTypeName === 'codeBlock') return 'native';
  // `⇧`` is the literal character on a US layout (the shifted key is `~`); the
  // physical code keeps the shortcut layout-independent.
  if (event.code === 'Backquote' && event.shiftKey) return 'literal';
  if (event.key !== '`') return 'native';
  return 'toggle';
}

/**
 * The contiguous `code`-marked range that contains `caret`, inside one
 * textblock. `contentStart` is the position of the block's first character
 * (`$from.start()`).
 */
export function codeMarkRangeIn(
  parent: PMNode,
  contentStart: number,
  caret: number,
  code: MarkType,
): InlineCodeRange | null {
  if (!parent.isTextblock || parent.type.name === 'codeBlock') return null;
  const contentEnd = contentStart + parent.content.size;
  if (caret < contentStart || caret > contentEnd) return null;

  let found: InlineCodeRange | null = null;
  let rangeStart: number | null = null;
  let rangeEnd: number | null = null;

  const flush = (): void => {
    if (found === null && rangeStart !== null && rangeEnd !== null) {
      if (caret >= rangeStart && caret <= rangeEnd) found = { from: rangeStart, to: rangeEnd };
    }
    rangeStart = null;
    rangeEnd = null;
  };

  parent.forEach((child, offset) => {
    const from = contentStart + offset;
    if (child.isText && child.marks.some((mark) => mark.type === code)) {
      if (rangeStart === null) rangeStart = from;
      rangeEnd = from + child.nodeSize;
      return;
    }
    flush();
  });
  flush();
  return found;
}
