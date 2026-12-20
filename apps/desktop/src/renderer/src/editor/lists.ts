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
 * Ordered-list `start` for the text before the caret, or null when the text is
 * not a paren marker. `0)` and negative-looking input clamp to 1 because an
 * `orderedList` start below 1 is meaningless.
 */
export function parenOrderedListStart(textBefore: string): number | null {
  const match = PAREN_ORDERED_LIST_INPUT.exec(textBefore);
  if (match === null) return null;
  return orderedListStart(match[1]);
}

function orderedListStart(digits: string | undefined): number {
  const typed = Number.parseInt(digits ?? '', 10);
  return Number.isFinite(typed) ? Math.max(1, typed) : 1;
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
    getAttributes: (match) => ({ start: parenOrderedListStart(match[0]) ?? 1 }),
    // Same join rule as the native `1. ` extension: typing the next number
    // continues the adjacent list instead of starting a second one.
    joinPredicate: (match, node) =>
      (!node.attrs['type'] || node.attrs['type'] === '1') &&
      node.childCount + node.attrs['start'] === (parenOrderedListStart(match[0]) ?? 1),
  });
}

const BULLET_MARKER_BEFORE_SPACE = /^[-*+]$/;
const ORDERED_MARKER_BEFORE_SPACE = /^(\d+)[.)]$/;
const mixedListSwitchKey = new PluginKey('nfMixedListSwitch');

export type MixedListTarget =
  | { kind: 'bullet' }
  | { kind: 'ordered'; start: number };

/**
 * Determine whether typing space after `textBefore` inside `listType` should
 * convert the current list level to the opposite list type.
 */
export function mixedListTarget(
  listType: string,
  textBefore: string,
): MixedListTarget | null {
  if (listType === 'orderedList' && BULLET_MARKER_BEFORE_SPACE.test(textBefore)) {
    return { kind: 'bullet' };
  }
  if (listType === 'bulletList') {
    const match = ORDERED_MARKER_BEFORE_SPACE.exec(textBefore);
    if (match !== null) {
      return { kind: 'ordered', start: orderedListStart(match[1]) };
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
  const targetAttrs = target.kind === 'ordered' ? { start: target.start } : null;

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

export const ParenOrderedListInput = Extension.create({
  name: 'parenOrderedListInput',

  addInputRules() {
    const orderedList = this.editor.schema.nodes['orderedList'];
    // A schema without lists (a future narrow surface) keeps the rule inert
    // instead of throwing at editor creation.
    if (orderedList === undefined) return [];
    return [parenOrderedListRule(orderedList)];
  },

  addProseMirrorPlugins() {
    const editor = this.editor;
    return [
      new Plugin({
        key: mixedListSwitchKey,
        props: {
          // Inside a list item (especially a nested sublist created by Tab),
          // typing `- ` inside an orderedList or `1. ` / `1) ` inside a
          // bulletList cannot trigger TipTap's wrappingInputRule because
          // listItem requires a leading paragraph. Convert the current list
          // item directly into the requested list type without lifting it.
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
            const target = mixedListTarget(listNode.type.name, before);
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
