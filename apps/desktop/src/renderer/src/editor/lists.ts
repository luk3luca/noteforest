/**
 * Parenthesised ordered lists (`1) `, `2) `).
 *
 * TipTap's ordered-list input rule matches only the Markdown `1. ` form. The
 * GFM parse/paste path already accepts `1)` as an ordered-list marker, so a
 * typed `1) ` stayed literal text and Enter could not continue the numbering.
 * This extension adds the missing typed form with the same shape as the native
 * rule: it wraps the text block in the schema's `orderedList`, `start` is the
 * typed number (minimum 1), and a new marker joins an adjacent list when the
 * numbers line up exactly like `2. ` does.
 *
 * The extensions are shared by Continuous Edit and the Page Edit overlay, so
 * the rule works in both; Read never mounts an editable editor. The Markdown
 * file view has its own extension set and is out of scope here.
 */

import { Extension, wrappingInputRule, type InputRule } from '@tiptap/core';
import type { Node as PMNode, NodeType } from '@tiptap/pm/model';
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';

/**
 * `1)` + a single space at the start of a text block. The `^` anchor mirrors
 * TipTap's `^(\d+)\.\s$`: parentheses inside prose ("see 1) here") never match,
 * and the two rules cannot both match one input.
 */
export const PAREN_ORDERED_LIST_INPUT = /^(\d+)\)\s$/;

/**
 * Lowercase letter marker (`a. `, `a) `, `b. `, ...) at the start of a text
 * block for the lettered list family (`<ol type="a">`).
 */
export const ALPHA_ORDERED_LIST_INPUT = /^([a-z])[.)]\s$/;

/**
 * Ordered-list `start` for the text before the caret, or null when the text is
 * not a paren marker. `0)` and negative-looking input clamp to 1 because an
 * `orderedList` start below 1 is meaningless.
 */
export function parenOrderedListStart(textBefore: string): number | null {
  const match = PAREN_ORDERED_LIST_INPUT.exec(textBefore);
  if (match === null) return null;
  return orderedListStart(match[1]);
}

/**
 * Ordered-list `start` for a lowercase letter marker (`a.` -> 1, `b)` -> 2, …),
 * or null when the text is not a letter marker.
 */
export function alphaOrderedListStart(textBefore: string): number | null {
  const match = ALPHA_ORDERED_LIST_INPUT.exec(textBefore);
  if (match === null) return null;
  return alphaStart(match[1]);
}

function orderedListStart(digits: string | undefined): number {
  const typed = Number.parseInt(digits ?? '', 10);
  return Number.isFinite(typed) ? Math.max(1, typed) : 1;
}

function alphaStart(letter: string | undefined): number {
  if (letter === undefined || letter.length !== 1) return 1;
  const code = letter.charCodeAt(0) - 96;
  return code >= 1 && code <= 26 ? code : 1;
}

/**
 * The input rule itself, separate from the extension so a unit test can run the
 * real handler against a real `EditorState` without a DOM or a mounted editor.
 */
export function parenOrderedListRule(type: NodeType): InputRule {
  return wrappingInputRule({
    find: PAREN_ORDERED_LIST_INPUT,
    type,
    // `match[0]` is the whole marker, so the pure matcher is the single source
    // for the start value (the native rule uses `+match[1]`).
    getAttributes: (match) => ({ start: parenOrderedListStart(match[0]) ?? 1, type: null }),
    // Same join rule as the native `1. ` extension: typing the next number
    // continues the adjacent list instead of starting a second one.
    joinPredicate: (match, node) =>
      (!node.attrs['type'] || node.attrs['type'] === '1') &&
      node.childCount + node.attrs['start'] === (parenOrderedListStart(match[0]) ?? 1),
  });
}

/**
 * Input rule for the lettered list family (`a. `, `a) `, `b. `, …). Uses
 * TipTap's built-in `orderedList` `type: 'a'` attribute so it renders `<ol type="a">`
 * without changing the document schema version.
 */
export function alphaOrderedListRule(type: NodeType): InputRule {
  return wrappingInputRule({
    find: ALPHA_ORDERED_LIST_INPUT,
    type,
    getAttributes: (match) => ({
      start: alphaOrderedListStart(match[0]) ?? 1,
      type: 'a',
    }),
    joinPredicate: (match, node) =>
      node.attrs['type'] === 'a' &&
      node.childCount + node.attrs['start'] === (alphaOrderedListStart(match[0]) ?? 1),
  });
}

const BULLET_MARKER_BEFORE_SPACE = /^[-*+]$/;
const ORDERED_MARKER_BEFORE_SPACE = /^(\d+)[.)]$/;
const ALPHA_MARKER_BEFORE_SPACE = /^([a-z])[.)]$/;
const mixedListSwitchKey = new PluginKey('nfMixedListSwitch');

export type MixedListTarget =
  | { kind: 'bullet' }
  | { kind: 'ordered'; start: number; listType?: 'a' | null };

/**
 * Determine whether typing space after `textBefore` inside `listType` should
 * convert the current list item to a different list family (bullet, numbered,
 * or lettered).
 */
export function mixedListTarget(
  listType: string,
  textBefore: string,
  listAttrsType: string | null = null,
): MixedListTarget | null {
  if (listType !== 'bulletList' && listType !== 'orderedList') return null;
  const currentFamily =
    listType === 'bulletList' ? 'bullet' : listAttrsType === 'a' ? 'alpha' : 'ordered';

  if (currentFamily !== 'bullet' && BULLET_MARKER_BEFORE_SPACE.test(textBefore)) {
    return { kind: 'bullet' };
  }
  if (currentFamily !== 'ordered') {
    const match = ORDERED_MARKER_BEFORE_SPACE.exec(textBefore);
    if (match !== null) {
      return { kind: 'ordered', start: orderedListStart(match[1]), listType: null };
    }
  }
  if (currentFamily !== 'alpha') {
    const match = ALPHA_MARKER_BEFORE_SPACE.exec(textBefore);
    if (match !== null) {
      return { kind: 'ordered', start: alphaStart(match[1]), listType: 'a' };
    }
  }
  return null;
}

/**
 * Pure transaction that converts the list item at `from` into `target`
 * (`bulletList` or `orderedList`), removing the typed marker (`markerFrom..from`)
 * and splitting the enclosing list around this item if it has siblings.
 *
 * Works at any nesting depth (including a bullet list inside an ordered list
 * or an ordered list inside a bullet list) without lifting or outdenting.
 */
export function convertListItemTypeTransaction(
  state: EditorState,
  from: number,
  markerFrom: number,
  target: MixedListTarget,
): Transaction | null {
  const $from = state.doc.resolve(from);
  if ($from.parent.type.name !== 'paragraph' || $from.depth < 3) return null;
  const itemDepth = $from.depth - 1;
  const listDepth = $from.depth - 2;
  const itemNode = $from.node(itemDepth);
  const listNode = $from.node(listDepth);
  if (itemNode.type.name !== 'listItem') return null;
  if ($from.index(itemDepth) !== 0) return null;

  const targetType =
    target.kind === 'bullet'
      ? state.schema.nodes['bulletList']
      : state.schema.nodes['orderedList'];
  if (targetType === undefined) return null;
  const targetAttrs =
    target.kind === 'ordered'
      ? { start: target.start, type: target.listType ?? null }
      : null;

  const listPos = $from.before(listDepth);
  const listEnd = listPos + listNode.nodeSize;
  const itemIndex = $from.index(listDepth);

  // Build the cleaned listItem (marker text deleted from its leading paragraph).
  const firstPara = itemNode.firstChild;
  if (firstPara === null) return null;
  const deleteStartInPara = Math.max(0, markerFrom - $from.start());
  const deleteEndInPara = Math.max(deleteStartInPara, $from.parentOffset);
  const cleanedParaContent = firstPara.content
    .cut(0, deleteStartInPara)
    .append(firstPara.content.cut(deleteEndInPara));
  const cleanedPara = firstPara.type.create(firstPara.attrs, cleanedParaContent, firstPara.marks);
  const itemChildren: PMNode[] = [cleanedPara];
  for (let i = 1; i < itemNode.childCount; i += 1) {
    itemChildren.push(itemNode.child(i));
  }
  const cleanedItem = itemNode.type.create(itemNode.attrs, itemChildren, itemNode.marks);

  // Split the enclosing list into [before?, newTargetList(cleanedItem), after?].
  const beforeItems: PMNode[] = [];
  const afterItems: PMNode[] = [];
  for (let i = 0; i < listNode.childCount; i += 1) {
    if (i < itemIndex) beforeItems.push(listNode.child(i));
    else if (i > itemIndex) afterItems.push(listNode.child(i));
  }

  const replacement: PMNode[] = [];
  let beforeSize = 0;
  if (beforeItems.length > 0) {
    const beforeList = listNode.type.create(listNode.attrs, beforeItems);
    beforeSize = beforeList.nodeSize;
    replacement.push(beforeList);
  }
  const newList = targetType.create(targetAttrs, [cleanedItem]);
  replacement.push(newList);
  if (afterItems.length > 0) {
    const afterAttrs =
      listNode.type.name === 'orderedList'
        ? { ...listNode.attrs, start: 1 }
        : listNode.attrs;
    replacement.push(listNode.type.create(afterAttrs, afterItems));
  }

  const tr = state.tr.replaceWith(listPos, listEnd, replacement);
  // Position caret inside `cleanedPara` right where the marker was removed:
  // listPos + beforeSize + 1 (enter newList) + 1 (enter cleanedItem) + 1 (enter cleanedPara).
  const caretPos = listPos + beforeSize + 3 + deleteStartInPara;
  tr.setSelection(TextSelection.create(tr.doc, caretPos));
  return tr;
}

function isSameListFamily(a: PMNode, b: PMNode): boolean {
  if (a.type !== b.type) return false;
  if (a.type.name === 'orderedList') {
    return (a.attrs['type'] ?? null) === (b.attrs['type'] ?? null);
  }
  return true;
}

function nestedListAttrs(sourceList: PMNode): Record<string, unknown> | null {
  if (sourceList.type.name === 'orderedList') {
    return { start: 1, type: sourceList.attrs['type'] ?? null };
  }
  return null;
}

function appendItemToParentListItem(
  parentItem: PMNode,
  itemToAppend: PMNode,
  sourceList: PMNode,
): { node: PMNode; itemOffsetInParent: number } {
  const lastChild = parentItem.lastChild;
  if (lastChild !== null && isSameListFamily(lastChild, sourceList)) {
    let prefixSize = 0;
    const prefixChildren: PMNode[] = [];
    for (let i = 0; i < parentItem.childCount - 1; i += 1) {
      const child = parentItem.child(i);
      prefixChildren.push(child);
      prefixSize += child.nodeSize;
    }
    const existingItems: PMNode[] = [];
    for (let i = 0; i < lastChild.childCount; i += 1) {
      existingItems.push(lastChild.child(i));
    }
    existingItems.push(itemToAppend);
    const updatedSubList = lastChild.type.create(lastChild.attrs, existingItems, lastChild.marks);
    const itemOffsetInParent = prefixSize + 1 + lastChild.content.size + 1;
    return {
      node: parentItem.type.create(
        parentItem.attrs,
        [...prefixChildren, updatedSubList],
        parentItem.marks,
      ),
      itemOffsetInParent,
    };
  }

  const children: PMNode[] = [];
  for (let i = 0; i < parentItem.childCount; i += 1) {
    children.push(parentItem.child(i));
  }
  const newSubList = sourceList.type.create(nestedListAttrs(sourceList), [itemToAppend]);
  const itemOffsetInParent = parentItem.content.size + 1 + 1;
  return {
    node: parentItem.type.create(parentItem.attrs, [...children, newSubList], parentItem.marks),
    itemOffsetInParent,
  };
}

/**
 * Pure transaction that indents the current `listItem` one level deeper.
 *
 * Compared to ProseMirror's stock `sinkListItem`:
 * 1. Preserves `orderedList` `attrs.type` (so indenting inside `a.` stays `a.`
 *    instead of resetting to `1.`).
 * 2. Allows cross-family sinking when the current item is the first child of a
 *    list immediately preceded by another list (e.g. `1. Parent`, Enter, `- `,
 *    then Tab nests `•` inside `1. Parent` at any nesting depth).
 *
 * Returns `null` when the selection spans multiple list items (caller falls
 * back to `sinkListItem`) or when no preceding list item exists to sink into.
 */
export function indentListItemTransaction(state: EditorState): Transaction | null {
  const { $from, $to } = state.selection;
  let itemDepth = -1;
  for (let d = $from.depth; d >= 2; d -= 1) {
    if ($from.node(d).type.name === 'listItem') {
      itemDepth = d;
      break;
    }
  }
  if (itemDepth < 2) return null;
  if ($to.depth < itemDepth || $to.before(itemDepth) !== $from.before(itemDepth)) {
    return null;
  }

  const listDepth = itemDepth - 1;
  const listNode = $from.node(listDepth);
  if (listNode.type.name !== 'bulletList' && listNode.type.name !== 'orderedList') {
    return null;
  }

  const itemNode = $from.node(itemDepth);
  const itemIndex = $from.index(listDepth);
  const itemContentStart = $from.start(itemDepth);
  const relFrom = $from.pos - itemContentStart;
  const relTo = $to.pos - itemContentStart;

  if (itemIndex > 0) {
    const prevItem = listNode.child(itemIndex - 1);
    const prevItemPos = $from.before(itemDepth) - prevItem.nodeSize;
    const itemEnd = $from.after(itemDepth);
    const { node: updatedPrev, itemOffsetInParent } = appendItemToParentListItem(
      prevItem,
      itemNode,
      listNode,
    );
    const tr = state.tr.replaceWith(prevItemPos, itemEnd, updatedPrev);
    const newItemContentStart = prevItemPos + 1 + itemOffsetInParent;
    const maxPos = tr.doc.content.size;
    const nextFrom = Math.min(newItemContentStart + relFrom, maxPos);
    const nextTo = Math.min(newItemContentStart + relTo, maxPos);
    tr.setSelection(TextSelection.create(tr.doc, nextFrom, nextTo));
    return tr;
  }

  // First item of this list: check whether the immediately preceding sibling in
  // the parent container is another list (e.g. `1. Foo` followed by `- Bar`).
  if (listDepth < 1) return null;
  const parentDepth = listDepth - 1;
  const listIndex = $from.index(parentDepth);
  if (listIndex === 0) return null;
  const prevSibling = $from.node(parentDepth).child(listIndex - 1);
  if (
    (prevSibling.type.name !== 'bulletList' && prevSibling.type.name !== 'orderedList') ||
    prevSibling.childCount === 0
  ) {
    return null;
  }

  const prevListPos = $from.before(listDepth) - prevSibling.nodeSize;
  const listEnd = $from.after(listDepth);
  const lastTargetItem = prevSibling.lastChild!;
  const lastTargetOffset = prevSibling.content.size - lastTargetItem.nodeSize;
  const { node: updatedLastItem, itemOffsetInParent } = appendItemToParentListItem(
    lastTargetItem,
    itemNode,
    listNode,
  );

  const prevListChildren: PMNode[] = [];
  for (let i = 0; i < prevSibling.childCount - 1; i += 1) {
    prevListChildren.push(prevSibling.child(i));
  }
  prevListChildren.push(updatedLastItem);
  const updatedPrevList = prevSibling.type.create(
    prevSibling.attrs,
    prevListChildren,
    prevSibling.marks,
  );

  const replacement: PMNode[] = [updatedPrevList];
  if (listNode.childCount > 1) {
    const remaining: PMNode[] = [];
    for (let i = 1; i < listNode.childCount; i += 1) {
      remaining.push(listNode.child(i));
    }
    replacement.push(listNode.type.create(listNode.attrs, remaining, listNode.marks));
  }

  const tr = state.tr.replaceWith(prevListPos, listEnd, replacement);
  const newItemContentStart = prevListPos + 1 + lastTargetOffset + 1 + itemOffsetInParent;
  const maxPos = tr.doc.content.size;
  const nextFrom = Math.min(newItemContentStart + relFrom, maxPos);
  const nextTo = Math.min(newItemContentStart + relTo, maxPos);
  tr.setSelection(TextSelection.create(tr.doc, nextFrom, nextTo));
  return tr;
}

export const ParenOrderedListInput = Extension.create({
  name: 'parenOrderedListInput',

  addInputRules() {
    const orderedList = this.editor.schema.nodes['orderedList'];
    // A schema without lists (a future narrow surface) keeps the rule inert
    // instead of throwing at editor creation.
    if (orderedList === undefined) return [];
    return [parenOrderedListRule(orderedList), alphaOrderedListRule(orderedList)];
  },

  addProseMirrorPlugins() {
    const editor = this.editor;
    return [
      new Plugin({
        key: mixedListSwitchKey,
        props: {
          // Inside a list item (at any nesting depth), typing `- ` / `1. ` / `1) `
          // / `a. ` / `a) ` cannot trigger TipTap's wrappingInputRule because
          // listItem requires a leading paragraph. Convert the current list
          // item directly into the requested list family without lifting it.
          handleTextInput: (view, from, to, text) => {
            if (!editor.isEditable || text !== ' ' || from !== to) return false;
            const { state } = view;
            const $from = state.doc.resolve(from);
            if ($from.parent.type.name !== 'paragraph' || $from.depth < 3) return false;
            const itemNode = $from.node($from.depth - 1);
            const listNode = $from.node($from.depth - 2);
            if (itemNode.type.name !== 'listItem') return false;
            // Only match when the paragraph is the first child of the listItem.
            if ($from.index($from.depth - 1) !== 0) return false;
            const before = $from.parent.textBetween(0, $from.parentOffset, '\uFFFC');
            const listAttrsType =
              typeof listNode.attrs['type'] === 'string' ? listNode.attrs['type'] : null;
            const target = mixedListTarget(listNode.type.name, before, listAttrsType);
            if (target === null) return false;
            const markerFrom = from - before.length;
            const tr = convertListItemTypeTransaction(state, from, markerFrom, target);
            if (tr === null) return false;
            view.dispatch(tr.scrollIntoView());
            return true;
          },
        },
      }),
    ];
  },
});
