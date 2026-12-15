import type { Editor } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';

/** Depth of the nearest enclosing `blockquote` around the selection, or -1. */
function enclosingBlockquoteDepth(editor: Editor): number {
  const { $from } = editor.state.selection;
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    if ($from.node(depth).type.name === 'blockquote') return depth;
  }
  return -1;
}

/** True when the caret/selection is anywhere inside a `blockquote`. */
export function isInsideBlockquote(editor: Editor): boolean {
  return enclosingBlockquoteDepth(editor) > 0;
}

/**
 * Unwrap the entire enclosing `blockquote` (including all its paragraphs and
 * nested lists) in a single transaction, leaving the caret at the same text.
 */
export function unwrapEnclosingBlockquote(editor: Editor): boolean {
  if (editor.options.editable === false) return false;
  const depth = enclosingBlockquoteDepth(editor);
  if (depth <= 0) return false;
  const { state } = editor;
  const { $from } = state.selection;
  const bqNode = $from.node(depth);
  const start = $from.before(depth);
  const end = $from.after(depth);
  const previousFrom = state.selection.from;
  const previousTo = state.selection.to;
  const tr = state.tr.replaceWith(start, end, bqNode.content);
  const limit = tr.doc.content.size;
  const nextFrom = Math.max(0, Math.min(previousFrom - 1, limit));
  const nextTo = Math.max(nextFrom, Math.min(previousTo - 1, limit));
  try {
    tr.setSelection(TextSelection.create(tr.doc, nextFrom, nextTo));
  } catch {
    tr.setSelection(TextSelection.near(tr.doc.resolve(nextFrom)));
  }
  editor.view.dispatch(tr.scrollIntoView());
  return true;
}

/** Unwrap the enclosing `blockquote` if inside one, otherwise wrap in a `blockquote`. */
export function toggleWholeBlockquote(editor: Editor): boolean {
  if (isInsideBlockquote(editor)) {
    return unwrapEnclosingBlockquote(editor);
  }
  return editor.chain().focus().toggleBlockquote().run();
}
