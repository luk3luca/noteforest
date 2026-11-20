/**
 * Wave 3 audit — renderer editor regressions.
 *
 * Covers C-07 (chapter authoring gate), H-20 (backtick guard order), H-22
 * (table and formula paste/conversion containers), M-17 (find order) and the
 * editor-projection half of M-18 (focus clamp).
 */

import { getSchema, type Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import {
  EditorState,
  Selection,
  TextSelection,
  type Transaction,
} from '@tiptap/pm/state';
import type { Mappable } from '@tiptap/pm/transform';
import type { Document } from '@noteforest/core';
import { describe, expect, it } from 'vitest';
import { createEditorExtensions } from '../src/renderer/src/editor/extensions';
import { formulaKindTransaction } from '../src/renderer/src/lib/formula-convert';
import { formulaPasteTransaction } from '../src/renderer/src/lib/formula-paste';
import {
  convertTableAtSelection,
  convertTableOnBlankParagraph,
} from '../src/renderer/src/editor/table-commands';
import { tablePasteTransaction } from '../src/renderer/src/editor/tables';
import { chapterAuthoringEnabled } from '../src/renderer/src/lib/editability';
import { wholeAnchorHighlighted } from '../src/renderer/src/lib/anchor-highlight';
import { findReadingOrder } from '../src/renderer/src/lib/find';
import { backtickKeyIntent } from '../src/renderer/src/lib/inline-code';
import { buildEditorDocument } from '../src/renderer/src/lib/adapter';
import {
  EditorProjection,
  type FocusContext,
} from '../src/renderer/src/state/editor-projection';

const schema = getSchema(createEditorExtensions());

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

function paragraph(text?: string, extra: PMNode[] = []): PMNode {
  return schema.node('paragraph', null, [
    ...(text === undefined ? [] : [schema.text(text)]),
    ...extra,
  ]);
}

function inlineFormula(latex: string): PMNode {
  return schema.node('inlineMath', { latex });
}

function table(): PMNode {
  return schema.node('table', null, [
    schema.node('tableRow', null, [
      schema.node('tableCell', null, [paragraph('a')]),
      schema.node('tableCell', null, [paragraph('b')]),
    ]),
  ]);
}

/** Page Edit / Markdown guest shape: block content directly inside `doc`. */
function flatDoc(children: PMNode[]): PMNode {
  return schema.node('doc', null, children);
}

/** Continuous shape: chapter > branchBlock > blockBody. */
function chapterDoc(children: PMNode[]): PMNode {
  return schema.node('doc', null, [
    schema.node('chapter', { chapterId: 'c1', title: 'One' }, [
      schema.node('branchBlock', { blockId: 'b1' }, [
        schema.node('blockBody', { blockId: 'b1' }, children),
      ]),
    ]),
  ]);
}

function state(doc: PMNode, selection?: EditorState['selection']): EditorState {
  return EditorState.create({
    schema,
    doc,
    selection: selection ?? Selection.atStart(doc),
  });
}

/** Double covering exactly the members the table commands read. */
class TableEditorDouble {
  state: EditorState;

  readonly view: {
    dispatch(transaction: Transaction): void;
    focus(): void;
  };

  constructor(state: EditorState) {
    this.state = state;
    this.view = {
      dispatch: (transaction) => {
        this.state = this.state.apply(transaction);
      },
      focus: () => undefined,
    };
  }
}

function tableEditor(state: EditorState): {
  editor: Editor;
  current: () => EditorState;
} {
  const double = new TableEditorDouble(state);
  return {
    editor: double as unknown as Editor,
    current: () => double.state,
  };
}

/** A selection that can sit on a block boundary, unlike TextSelection. */
class BoundarySelection extends Selection {
  constructor(doc: PMNode, position: number) {
    super(doc.resolve(position), doc.resolve(position));
  }

  eq(other: Selection): boolean {
    return other instanceof BoundarySelection && other.anchor === this.anchor;
  }

  map(_doc: PMNode, _mapping: Mappable): Selection {
    return this;
  }

  toJSON(): { type: string; anchor: number; head: number } {
    return { type: 'boundary', anchor: this.anchor, head: this.head };
  }
}

/** Minimal TipTap double for the projection focus paths. */
class ProjectionEditor {
  state: EditorState;

  readonly view: {
    dispatch(transaction: Transaction): void;
    dom: { querySelectorAll(selector: string): never[] };
  };

  constructor(state: EditorState) {
    this.state = state;
    this.view = {
      dispatch: (transaction) => {
        this.state = this.state.apply(transaction);
      },
      dom: { querySelectorAll: () => [] },
    };
  }

  get schema(): EditorState['schema'] {
    return this.state.schema;
  }

  get isFocused(): boolean {
    return false;
  }

  chain(): {
    focus(): unknown;
    setTextSelection(position: number): unknown;
    setNodeSelection(position: number): unknown;
    scrollIntoView(): unknown;
    run(): boolean;
  } {
    const editor = this;
    let pending: ((transaction: Transaction) => void) | null = null;
    const chain = {
      focus: () => chain,
      setTextSelection: (position: number) => {
        pending = (transaction) => {
          transaction.setSelection(TextSelection.create(transaction.doc, position));
        };
        return chain;
      },
      setNodeSelection: (position: number) => {
        pending = (transaction) => {
          transaction.setSelection(TextSelection.create(transaction.doc, position));
        };
        return chain;
      },
      scrollIntoView: () => chain,
      run: () => {
        if (pending !== null) {
          const transaction = editor.state.tr;
          pending(transaction);
          editor.state = editor.state.apply(transaction);
          pending = null;
        }
        return true;
      },
    };
    return chain;
  }
}

function locate(doc: PMNode, blockId: string): { position: number; node: PMNode } | null {
  let found: { position: number; node: PMNode } | null = null;
  doc.descendants((node, position) => {
    if (found !== null) return false;
    if (node.type.name === 'branchBlock' && node.attrs['blockId'] === blockId) {
      found = { position, node };
      return false;
    }
    return true;
  });
  return found;
}

function branchBlockAtSelection(editor: ProjectionEditor): string | null {
  const { $from } = editor.state.selection;
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const node = $from.node(depth);
    if (node.type.name === 'branchBlock') {
      const id = node.attrs['blockId'];
      return typeof id === 'string' ? id : null;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// C-07 — chapter structure authoring is Edit-only on a writable document
// ---------------------------------------------------------------------------

describe('C-07 chapter authoring gate', () => {
  it('requires Continuous Edit and a writable runtime', () => {
    expect(chapterAuthoringEnabled({ editable: true }, false)).toBe(true);
    expect(chapterAuthoringEnabled({ editable: true }, true)).toBe(false);
    expect(chapterAuthoringEnabled({ editable: false }, false)).toBe(false);
    expect(chapterAuthoringEnabled(null, false)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// H-20 — modifier and code-block guards run before Shift+Backquote
// ---------------------------------------------------------------------------

describe('H-20 backtick guard order', () => {
  const base = {
    key: '',
    code: 'Backquote',
    shiftKey: false,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
  };

  it('leaves modifier chords to the OS (`⇧⌘~` is not a literal backtick)', () => {
    expect(
      backtickKeyIntent({ ...base, key: '~', shiftKey: true, metaKey: true }, 'paragraph'),
    ).toBe('native');
    expect(
      backtickKeyIntent({ ...base, key: '~', shiftKey: true, ctrlKey: true }, 'paragraph'),
    ).toBe('native');
    expect(
      backtickKeyIntent({ ...base, key: '~', shiftKey: true, altKey: true }, 'paragraph'),
    ).toBe('native');
  });

  it('types literal text inside a code block, including `~`', () => {
    expect(backtickKeyIntent({ ...base, key: '~', shiftKey: true }, 'codeBlock')).toBe(
      'native',
    );
    expect(backtickKeyIntent({ ...base, key: '`' }, 'codeBlock')).toBe('native');
  });

  it('keeps Shift+Backquote as a literal backtick in prose', () => {
    expect(backtickKeyIntent({ ...base, key: '`', shiftKey: true }, 'paragraph')).toBe(
      'literal',
    );
    expect(backtickKeyIntent({ ...base, key: '`' }, 'paragraph')).toBe('toggle');
  });
});

// ---------------------------------------------------------------------------
// H-22 — table and formula paste/conversion
// ---------------------------------------------------------------------------

const GFM_TABLE = '| a | b |\n| --- | --- |\n| 1 | 2 |';

describe('H-22 table paste', () => {
  it('replaces an empty last paragraph in a flat doc and keeps the caret inside', () => {
    const doc = flatDoc([paragraph('before'), paragraph()]);
    const before = state(doc, TextSelection.create(doc, doc.child(0).nodeSize + 1));
    const tr = tablePasteTransaction(before, GFM_TABLE);
    expect(tr).not.toBeNull();

    const next = before.apply(tr!);
    // "before", the table, and a trailing paragraph for the caret.
    expect(next.doc.childCount).toBe(3);
    expect(next.doc.child(0).textContent).toBe('before');
    expect(next.doc.child(1).type.name).toBe('table');
    expect(next.doc.child(2).type.name).toBe('paragraph');
    expect(next.selection.$from.parent.type.name).toBe('paragraph');
    expect(next.doc.resolve(next.selection.from).parent).toBe(next.doc.child(2));
  });

  it('replaces an empty last paragraph inside a blockBody and adds a trailing paragraph', () => {
    const doc = chapterDoc([paragraph()]);
    let caret = -1;
    doc.descendants((node, pos) => {
      if (caret >= 0) return false;
      if (node.type.name === 'paragraph') {
        caret = pos + 1;
        return false;
      }
      return true;
    });
    const before = state(doc, TextSelection.create(doc, caret));
    const tr = tablePasteTransaction(before, GFM_TABLE);
    expect(tr).not.toBeNull();

    const next = before.apply(tr!);
    const body = next.doc.child(0).child(0).child(0);
    expect(body.child(0).type.name).toBe('table');
    expect(body.child(1).type.name).toBe('paragraph');
  });

  it('never deletes a paragraph that only holds an inline formula atom', () => {
    const doc = flatDoc([paragraph(undefined, [inlineFormula('x^2')])]);
    const before = state(doc, TextSelection.create(doc, 2));
    const tr = tablePasteTransaction(before, GFM_TABLE);
    expect(tr).not.toBeNull();

    const next = before.apply(tr!);
    expect(next.doc.child(0).type.name).toBe('paragraph');
    expect(next.doc.child(0).child(0).type.name).toBe('inlineMath');
    expect(next.doc.child(0).child(0).attrs['latex']).toBe('x^2');
    expect(next.doc.child(1).type.name).toBe('table');
  });

  it('rejects table cells, code blocks and non-table text', () => {
    const inCell = flatDoc([table()]);
    let cellPos = -1;
    inCell.descendants((node, pos) => {
      if (cellPos >= 0) return false;
      if (node.type.name === 'tableCell') {
        cellPos = pos + 2;
        return false;
      }
      return true;
    });
    expect(tablePasteTransaction(state(inCell, TextSelection.create(inCell, cellPos)), GFM_TABLE)).toBeNull();

    const code = flatDoc([schema.node('codeBlock', null, [schema.text('x')])]);
    expect(tablePasteTransaction(state(code, TextSelection.create(code, 2)), GFM_TABLE)).toBeNull();
    const plain = flatDoc([paragraph('plain')]);
    expect(tablePasteTransaction(state(plain, TextSelection.create(plain, 2)), 'plain text')).toBeNull();
  });
});

describe('H-22 formula paste', () => {
  it('keeps an inline formula atom when a block formula is pasted at its end', () => {
    const doc = flatDoc([paragraph(undefined, [inlineFormula('x')])]);
    const end = doc.child(0).nodeSize - 1;
    const before = state(doc, TextSelection.create(doc, end));
    const tr = formulaPasteTransaction(before, '$$y$$');
    expect(tr).not.toBeNull();

    const next = before.apply(tr!);
    expect(next.doc.child(0).type.name).toBe('paragraph');
    expect(next.doc.child(0).child(0).type.name).toBe('inlineMath');
    expect(next.doc.child(1).type.name).toBe('blockMath');
    expect(next.doc.child(2).type.name).toBe('paragraph');
  });

  it('refuses a block formula inside a table cell instead of throwing', () => {
    const emptyCell = schema.node('tableCell', null, [paragraph()]);
    const doc = flatDoc([
      schema.node('table', null, [schema.node('tableRow', null, [emptyCell])]),
    ]);
    let cellPos = -1;
    doc.descendants((node, pos) => {
      if (cellPos >= 0) return false;
      if (node.type.name === 'tableCell') {
        cellPos = pos + 2;
        return false;
      }
      return true;
    });
    const before = state(doc, TextSelection.create(doc, cellPos));
    expect(() => formulaPasteTransaction(before, '$$E=mc^2$$')).not.toThrow();
    expect(formulaPasteTransaction(before, '$$E=mc^2$$')).toBeNull();
  });
});

describe('H-22 inline → block formula conversion', () => {
  it('works in a flat doc (Page Edit and Markdown guest)', () => {
    const doc = flatDoc([paragraph(undefined, [inlineFormula('x^2')])]);
    const before = state(doc, TextSelection.create(doc, 2));
    const plan = formulaKindTransaction(before, 1, 'blockMath', 'x^2');
    expect(plan).not.toBeNull();

    const next = before.apply(plan!.tr);
    expect(next.doc.child(0).type.name).toBe('blockMath');
    expect(next.doc.child(0).attrs['latex']).toBe('x^2');
  });

  it('still rejects a table cell', () => {
    const doc = flatDoc([table()]);
    let formulaPos = -1;
    const inCell = schema.node('paragraph', null, [inlineFormula('x')]);
    const cellTable = schema.node('table', null, [
      schema.node('tableRow', null, [schema.node('tableCell', null, [inCell])]),
    ]);
    const cellDoc = flatDoc([cellTable]);
    cellDoc.descendants((node, pos) => {
      if (formulaPos >= 0) return false;
      if (node.type.name === 'inlineMath') {
        formulaPos = pos;
        return false;
      }
      return true;
    });
    const before = state(cellDoc);
    expect(formulaKindTransaction(before, formulaPos, 'blockMath', 'x')).toBeNull();
    expect(tablePasteTransaction(state(doc, TextSelection.create(doc, 2)), GFM_TABLE)).toBeNull();
  });
});

describe('H-22 typed table conversion', () => {
  const lines = ['| a | b |', '| --- | --- |', '| 1 | 2 |'];

  function runDoc(): PMNode {
    return flatDoc([paragraph(lines[0]), paragraph(lines[1]), paragraph(lines[2]), paragraph()]);
  }

  it('converts a typed run in a flat doc from the blank paragraph', () => {
    const doc = runDoc();
    const caret = doc.child(0).nodeSize + doc.child(1).nodeSize + doc.child(2).nodeSize + 1;
    const harness = tableEditor(state(doc, TextSelection.create(doc, caret)));
    expect(convertTableOnBlankParagraph(harness.editor)).toBe(true);
    const next = harness.current();
    expect(next.doc.child(0).type.name).toBe('table');
    expect(next.doc.child(1).type.name).toBe('paragraph');
    expect(next.selection.$from.parent.type.name).toBe('paragraph');
  });

  it('converts the paragraph run around the caret in a flat doc', () => {
    const doc = runDoc();
    const caret =
      doc.child(0).nodeSize + doc.child(1).nodeSize + 2 + lines[2].length - 1;
    const harness = tableEditor(state(doc, TextSelection.create(doc, caret)));
    expect(convertTableAtSelection(harness.editor)).toBe(true);
    const next = harness.current();
    expect(next.doc.child(0).type.name).toBe('table');
    expect(next.doc.child(1).type.name).toBe('paragraph');
  });

  it('still requires a blockBody or doc container', () => {
    const doc = flatDoc([paragraph(lines[0]), paragraph(lines[1]), paragraph(lines[2]), paragraph()]);
    const caret = doc.child(0).nodeSize + doc.child(1).nodeSize + doc.child(2).nodeSize + 1;
    // A table cell paragraph never converts: it is not a blockBody/doc child.
    const cellTable = schema.node('table', null, [
      schema.node('tableRow', null, [
        schema.node('tableCell', null, [paragraph(lines[0])]),
      ]),
    ]);
    const cellDoc = flatDoc([cellTable]);
    let cellPos = -1;
    cellDoc.descendants((node, pos) => {
      if (cellPos >= 0) return false;
      if (node.type.name === 'tableCell') {
        cellPos = pos + 2;
        return false;
      }
      return true;
    });
    const harness = tableEditor(state(cellDoc, TextSelection.create(cellDoc, cellPos)));
    expect(convertTableOnBlankParagraph(harness.editor)).toBe(false);
    expect(convertTableAtSelection(harness.editor)).toBe(false);
    expect(tablePasteTransaction(state(doc, TextSelection.create(doc, caret)), GFM_TABLE)).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------
// M-17 — find follows branch order, not object insertion order
// ---------------------------------------------------------------------------

function findDocument(): Document {
  return {
    schemaVersion: 2,
    id: 'find-order',
    title: 'Find order',
    createdAt: '2026-11-20T10:00:00.000Z',
    updatedAt: '2026-11-20T10:00:00.000Z',
    revision: 1,
    chapters: [{ id: 'c1', title: 'One', topLevelBlockIds: ['A'] }],
    blocks: {
      A: { id: 'A', content: { type: 'doc', children: [{ type: 'paragraph', children: [{ type: 'text', text: 'Parent' }] }] } },
      B: { id: 'B', content: { type: 'doc', children: [{ type: 'paragraph', children: [{ type: 'text', text: 'Bee' }] }] } },
      C: { id: 'C', content: { type: 'doc', children: [{ type: 'paragraph', children: [{ type: 'text', text: 'See' }] }] } },
    },
    anchors: {},
    branches: {
      // Insertion order is b, then a: the visual order is a, then b.
      bc: {
        id: 'bc',
        source: { blockId: 'A' },
        targetBlockId: 'C',
        role: 'primary',
        order: 'b',
      },
      bb: {
        id: 'bb',
        source: { blockId: 'A' },
        targetBlockId: 'B',
        role: 'primary',
        order: 'a',
      },
    },
    assets: {},
    annotations: [],
  };
}

describe('M-17 find reading order', () => {
  it('sorts direct children by (order, id), not branch insertion order', () => {
    expect(findReadingOrder(findDocument())).toEqual(['A', 'B', 'C']);
  });
});

describe('M-18 section and anchor highlights', () => {
  it('highlights a whole formula even when a term anchor shares the node', () => {
    const markIds = ['whole', 'term'];
    const termIds = new Set(['term']);
    // Selecting the whole formula is not suppressed by its own term anchor.
    expect(wholeAnchorHighlighted('whole', markIds, termIds)).toBe(true);
    // Selecting the term keeps only the term highlight.
    expect(wholeAnchorHighlighted('term', markIds, termIds)).toBe(false);
    expect(wholeAnchorHighlighted(null, markIds, termIds)).toBe(false);
    expect(wholeAnchorHighlighted('other', markIds, termIds)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// M-18 — focus context clamps to the block body, not the whole branchBlock
// ---------------------------------------------------------------------------

function projectionDocument(): Document {
  return {
    schemaVersion: 2,
    id: 'focus-clamp',
    title: 'Focus clamp',
    createdAt: '2026-11-20T10:00:00.000Z',
    updatedAt: '2026-11-20T10:00:00.000Z',
    revision: 1,
    chapters: [{ id: 'c1', title: 'One', topLevelBlockIds: ['A'] }],
    blocks: {
      A: { id: 'A', content: { type: 'doc', children: [{ type: 'paragraph', children: [{ type: 'text', text: 'Parent' }] }] } },
      B: { id: 'B', content: { type: 'doc', children: [{ type: 'paragraph', children: [{ type: 'text', text: 'Child' }] }] } },
    },
    anchors: {},
    branches: {
      ab: {
        id: 'ab',
        source: { blockId: 'A' },
        targetBlockId: 'B',
        role: 'primary',
        order: 'a',
      },
    },
    assets: {},
    annotations: [],
  };
}

describe('M-18 focus context', () => {
  it('caps the caret offset at the block body size', () => {
    const document = projectionDocument();
    const pmDocument = schema.nodeFromJSON(buildEditorDocument(document, new Set(), new Set()));
    const located = locate(pmDocument, 'A');
    if (located === null) throw new Error('missing A');
    const body = located.node.firstChild;
    if (body === null) throw new Error('missing body');
    // A gap between the body and its child group: the resolved position is
    // inside A's branchBlock but beyond its own body.
    const boundary = located.position + 1 + body.nodeSize;
    const editor = new ProjectionEditor(
      state(pmDocument, new BoundarySelection(pmDocument, boundary)),
    );
    const target = new EditorProjection({
      document: () => document,
      collapsed: () => new Set<string>(),
      selectedBlockId: () => 'A',
      reveal: () => undefined,
      setRepairNotice: () => undefined,
    });
    target.attach(editor as unknown as Editor);

    const context = target.captureFocusContext();
    expect(context.blockId).toBe('A');
    expect(context.offset).toBe(body.nodeSize - 2);
    expect(context.offset).toBeLessThan(body.nodeSize - 1);
  });

  it('restores an oversized offset inside the body, never in a child block', () => {
    const document = projectionDocument();
    const pmDocument = schema.nodeFromJSON(buildEditorDocument(document, new Set(), new Set()));
    const located = locate(pmDocument, 'A');
    if (located === null) throw new Error('missing A');
    const body = located.node.firstChild;
    if (body === null) throw new Error('missing body');
    const editor = new ProjectionEditor(state(pmDocument));
    const target = new EditorProjection({
      document: () => document,
      collapsed: () => new Set<string>(),
      selectedBlockId: () => 'A',
      reveal: () => undefined,
      setRepairNotice: () => undefined,
    });
    target.attach(editor as unknown as Editor);

    const context: FocusContext = {
      blockId: 'A',
      ancestors: ['A'],
      chapterId: 'c1',
      offset: body.nodeSize + 2,
      nodeSelected: false,
    };
    target.rebuild('A', { restore: context });
    expect(branchBlockAtSelection(editor)).toBe('A');
  });
});
