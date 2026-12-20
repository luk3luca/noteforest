/**
 * Table extension set (special-text editing, area D).
 *
 * - Cells are inline-only: exactly one paragraph of inline content. A canonical
 *   document whose cell holds block content is refused at load by the table-cell
 *   guard (VH1), never flattened.
 * - Keyboard: Tab/Shift+Tab move cells, Tab on the last cell appends a row,
 *   Enter is a hard break, arrows stay inside the cell.
 * - Typed GFM table conversion on a blank paragraph or Mod-Enter, and GFM
 *   table paste conversion (one undo for the typed path).
 * - The table wrapper is overflow-scrolled by CSS; page/PDF are untouched.
 */

import { Extension, type Editor } from '@tiptap/core';
import {
  Table,
  TableCell,
  TableHeader,
  TableRow,
} from '@tiptap/extension-table';
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import { parseGfmTable } from '../lib/gfm-table';
import {
  convertTableAtSelection,
  convertTableOnBlankParagraph,
} from './table-commands';
import { tableNodeFromGfm } from './table-node';

/** One paragraph of inline content only. */
export const InlineTableCell = TableCell.extend({ content: 'paragraph' });
export const InlineTableHeader = TableHeader.extend({ content: 'paragraph' });

export const TableExtensions = [
  Table.configure({ resizable: false }),
  TableRow,
  InlineTableCell,
  InlineTableHeader,
];

function insideTable(state: EditorState): boolean {
  const { $from } = state.selection;
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    if ($from.node(depth).type.name === 'table') return true;
  }
  return false;
}

/**
 * The one transaction that turns pasted GFM text into a table, or null when
 * the text is not a table or the caret's container cannot hold one. Pure so the
 * paste plan is unit-tested without a view.
 *
 * Two shape rules matter:
 * - an empty paragraph is recognized by `content.size === 0`, so a paragraph
 *   holding only an `inlineMath` atom is not silently deleted;
 * - replacing the last paragraph of a container inserts a trailing paragraph,
 *   so the caret never resolves past the container and `⌘V` in Page Edit or a
 *   Markdown guest file cannot throw on a last-block selection.
 */
export function tablePasteTransaction(state: EditorState, text: string): Transaction | null {
  const data = parseGfmTable(text);
  if (data === null) return null;
  const { $from } = state.selection;
  if ($from.parent.type.name === 'codeBlock') return null;
  if (insideTable(state)) return null;
  const table = tableNodeFromGfm(state.schema, data);
  if (table === null) return null;
  const tr = state.tr;
  const paragraph = state.schema.nodes['paragraph'];
  if ($from.parent.type.name === 'paragraph' && $from.parent.content.size === 0) {
    if ($from.depth < 1) return null;
    const container = $from.node(-1);
    if (!container.canReplaceWith($from.index(-1), $from.indexAfter(-1), table.type)) {
      return null;
    }
    const start = $from.before();
    tr.replaceWith(start, $from.after(), table);
    const after = start + table.nodeSize;
    if ($from.index(-1) === container.childCount - 1) {
      const filler = paragraph?.createAndFill();
      if (filler !== null && filler !== undefined) tr.insert(after, filler);
    }
    tr.setSelection(
      TextSelection.near(tr.doc.resolve(Math.min(after, tr.doc.content.size)), 1),
    );
    return tr;
  }
  if ($from.depth < 1) return null;
  const container = $from.node(-1);
  const index = $from.index(-1);
  if (!container.canReplaceWith(index + 1, index + 1, table.type)) return null;
  const at = $from.after();
  tr.insert(at, table);
  const filler = paragraph?.createAndFill();
  if (filler !== null && filler !== undefined) tr.insert(at + table.nodeSize, filler);
  tr.setSelection(
    TextSelection.near(tr.doc.resolve(Math.min(at + table.nodeSize, tr.doc.content.size)), 1),
  );
  return tr;
}

function insertPastedTable(view: EditorView, text: string): boolean {
  const tr = tablePasteTransaction(view.state, text);
  if (tr === null) return false;
  view.dispatch(tr.scrollIntoView());
  return true;
}

export const TableEditing = Extension.create({
  name: 'tableEditing',
  priority: 1100,

  addKeyboardShortcuts() {
    const canEdit = (): boolean => this.editor.isEditable;
    const inTable = (): boolean => this.editor.isActive('table');

    return {
      // Cells are one inline paragraph: Enter is a hard break, never a new
      // block. Typed GFM conversion only applies to a blank block paragraph.
      Enter: () => {
        if (!canEdit()) return false;
        if (inTable()) {
          // Only skip multi-cell CellSelection; a single-cell TextSelection
          // (empty or non-empty) replaces with a hard break inside the cell.
          if (this.editor.state.selection.toJSON().type === 'cell') return false;
          return this.editor.commands.setHardBreak();
        }
        if (this.editor.isActive('codeBlock')) return false;
        if (this.editor.isActive('listItem') || this.editor.isActive('blockquote')) return false;
        return convertTableOnBlankParagraph(this.editor);
      },

      Tab: () => {
        if (!canEdit() || !inTable()) return false;
        if (this.editor.can().goToNextCell()) return this.editor.commands.goToNextCell();
        return this.editor.chain().addRowAfter().goToNextCell().run();
      },

      'Shift-Tab': () => {
        if (!canEdit() || !inTable()) return false;
        this.editor.commands.goToPreviousCell();
        return true;
      },

      ArrowUp: () => {
        if (!canEdit() || !inTable()) return false;
        const { selection, schema } = this.editor.state;
        if (!selection.empty) return false;
        const { $from } = selection;
        if ($from.parentOffset !== 0) return false;
        let tableDepth = -1;
        let rowDepth = -1;
        for (let d = $from.depth; d > 0; d -= 1) {
          const name = $from.node(d).type.name;
          if (name === 'tableRow' && rowDepth < 0) rowDepth = d;
          if (name === 'table') {
            tableDepth = d;
            break;
          }
        }
        if (tableDepth < 1 || rowDepth < 1) return false;
        const containerDepth = tableDepth - 1;
        if ($from.index(containerDepth) !== 0 || $from.index(tableDepth) !== 0) return false;
        const paragraph = schema.nodes['paragraph'];
        if (paragraph === undefined) return false;
        const inserted = paragraph.createAndFill();
        if (
          inserted === null ||
          !$from.node(containerDepth).canReplaceWith(0, 0, inserted.type)
        ) {
          return false;
        }
        const insertAt = $from.before(tableDepth);
        const tr = this.editor.state.tr.insert(insertAt, inserted);
        tr.setSelection(TextSelection.create(tr.doc, insertAt + 1));
        this.editor.view.dispatch(tr.scrollIntoView());
        return true;
      },

      ArrowDown: () => {
        if (!canEdit() || !inTable()) return false;
        const { selection, schema } = this.editor.state;
        if (!selection.empty) return false;
        const { $from } = selection;
        if ($from.parentOffset !== $from.parent.content.size) return false;
        let tableDepth = -1;
        let rowDepth = -1;
        for (let d = $from.depth; d > 0; d -= 1) {
          const name = $from.node(d).type.name;
          if (name === 'tableRow' && rowDepth < 0) rowDepth = d;
          if (name === 'table') {
            tableDepth = d;
            break;
          }
        }
        if (tableDepth < 1 || rowDepth < 1) return false;
        const tableNode = $from.node(tableDepth);
        const containerDepth = tableDepth - 1;
        const containerNode = $from.node(containerDepth);
        if (
          $from.indexAfter(containerDepth) !== containerNode.childCount ||
          $from.index(tableDepth) !== tableNode.childCount - 1
        ) {
          return false;
        }
        const paragraph = schema.nodes['paragraph'];
        if (paragraph === undefined) return false;
        const inserted = paragraph.createAndFill();
        if (
          inserted === null ||
          !containerNode.canReplaceWith(
            containerNode.childCount,
            containerNode.childCount,
            inserted.type,
          )
        ) {
          return false;
        }
        const tableEnd = $from.after(tableDepth);
        const tr = this.editor.state.tr.insert(tableEnd, inserted);
        tr.setSelection(TextSelection.create(tr.doc, tableEnd + 1));
        this.editor.view.dispatch(tr.scrollIntoView());
        return true;
      },

      ArrowLeft: () => {
        if (!canEdit() || !inTable()) return false;
        const { selection } = this.editor.state;
        if (!selection.empty) return false;
        if (selection.$from.parentOffset !== 0) return false;
        if (!this.editor.can().goToPreviousCell()) return false;
        this.editor.commands.goToPreviousCell();
        const { $to } = this.editor.state.selection;
        this.editor.view.dispatch(
          this.editor.state.tr.setSelection(TextSelection.create(this.editor.state.doc, $to.pos)),
        );
        return true;
      },

      ArrowRight: () => {
        if (!canEdit() || !inTable()) return false;
        const { selection } = this.editor.state;
        if (!selection.empty) return false;
        if (selection.$from.parentOffset !== selection.$from.parent.content.size) return false;
        if (!this.editor.can().goToNextCell()) return false;
        this.editor.commands.goToNextCell();
        const { $from } = this.editor.state.selection;
        this.editor.view.dispatch(
          this.editor.state.tr.setSelection(TextSelection.create(this.editor.state.doc, $from.pos)),
        );
        return true;
      },

      'Mod-Enter': () => {
        if (!canEdit()) return false;
        if (this.editor.isActive('codeBlock')) return false;
        return convertTableAtSelection(this.editor);
      },
    };
  },

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey('gfmTablePaste'),
        props: {
          handlePaste: (view, event) => {
            if (!view.editable) return false;
            const text = event.clipboardData?.getData('text/plain') ?? '';
            if (text.trim().length === 0) return false;
            // Only consume the paste when it actually becomes a table; plain
            // text and an unconvertible container keep the native paste path.
            if (!insertPastedTable(view, text)) return false;
            event.preventDefault();
            return true;
          },
        },
      }),
    ];
  },
});
