import { getSchema, type Editor } from '@tiptap/core';
import { Schema } from '@tiptap/pm/model';
import { EditorState, NodeSelection, TextSelection } from '@tiptap/pm/state';
import { describe, expect, it, vi } from 'vitest';
import { createEditorExtensions } from '../src/renderer/src/editor/extensions';
import { getEditorBlockId, setEditorBlockId } from '../src/renderer/src/editor/bindings';
import {
  clearEditorChapterFocus,
  clearEditorImageAuthoring,
  setEditorChapterFocus,
  setEditorImageAuthoring,
  setEditorInteractionMode,
  setEditorSelectedAnchor,
  setEditorSelectedBlock,
  subscribeEditorUi,
} from '../src/renderer/src/editor/editor-ui';
import {
  blockCaretLocation,
  branchSelectionAnchor,
  formulaNodeAt,
} from '../src/renderer/src/lib/anchor-selection';

const multiBlockSchema = getSchema(createEditorExtensions());
const flatSchema = new Schema({
  nodes: multiBlockSchema.spec.nodes.update('doc', { content: 'block+' }),
  marks: multiBlockSchema.spec.marks,
});

function fakeEditor(state: EditorState): Editor {
  return { state } as unknown as Editor;
}

describe('setEditorBlockId / getEditorBlockId', () => {
  it('stores, overwrites, and clears block ids per editor instance', () => {
    const state = EditorState.create({
      schema: flatSchema,
      doc: flatSchema.node('doc', null, [
        flatSchema.node('paragraph', null, [flatSchema.text('Hello')]),
      ]),
    });
    const editorA = fakeEditor(state);
    const editorB = fakeEditor(state);

    expect(getEditorBlockId(editorA)).toBeNull();
    setEditorBlockId(editorA, 'b1');
    setEditorBlockId(editorB, 'b2');
    expect(getEditorBlockId(editorA)).toBe('b1');
    expect(getEditorBlockId(editorB)).toBe('b2');

    setEditorBlockId(editorA, null);
    expect(getEditorBlockId(editorA)).toBeNull();
    expect(getEditorBlockId(editorB)).toBe('b2');
  });
});

describe('editor-ui with arbitrary UiOwner (e.g. DocumentRuntime)', () => {
  it('supports subscriptions and all state setters without an Editor instance', () => {
    const runtimeOwner = { id: 'runtime-1' };
    const otherOwner = { id: 'runtime-2' };
    const listener = vi.fn();
    const otherListener = vi.fn();

    const unsub = subscribeEditorUi(runtimeOwner, listener);
    const unsubOther = subscribeEditorUi(otherOwner, otherListener);

    setEditorSelectedBlock(runtimeOwner, 'b1', true);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(otherListener).toHaveBeenCalledTimes(0);

    // No-op update does not notify
    setEditorSelectedBlock(runtimeOwner, 'b1', true);
    expect(listener).toHaveBeenCalledTimes(1);

    setEditorInteractionMode(runtimeOwner, 'read');
    expect(listener).toHaveBeenCalledTimes(2);

    setEditorSelectedAnchor(runtimeOwner, {
      blockId: 'b1',
      anchorId: 'a1',
      branchId: 'br1',
      targetBlockId: 'b2',
    });
    expect(listener).toHaveBeenCalledTimes(3);

    setEditorImageAuthoring(runtimeOwner, {
      blockId: 'b1',
      path: [0],
      mode: 'region',
    });
    expect(listener).toHaveBeenCalledTimes(4);

    clearEditorImageAuthoring(runtimeOwner);
    expect(listener).toHaveBeenCalledTimes(5);
    clearEditorImageAuthoring(runtimeOwner);
    expect(listener).toHaveBeenCalledTimes(5);

    setEditorChapterFocus(runtimeOwner, 'ch1');
    expect(listener).toHaveBeenCalledTimes(6);

    clearEditorChapterFocus(runtimeOwner, 'other');
    expect(listener).toHaveBeenCalledTimes(6);
    clearEditorChapterFocus(runtimeOwner, 'ch1');
    expect(listener).toHaveBeenCalledTimes(7);

    unsub();
    unsubOther();
    setEditorSelectedBlock(runtimeOwner, null);
    expect(listener).toHaveBeenCalledTimes(7);
  });
});

describe('flat single-block anchor-selection helpers', () => {
  it('resolves text selection in branchSelectionAnchor relative to doc', () => {
    const doc = flatSchema.node('doc', null, [
      flatSchema.node('paragraph', null, [flatSchema.text('Alpha beta')]),
    ]);
    const state = EditorState.create({
      schema: flatSchema,
      doc,
      selection: TextSelection.create(doc, 1, 6),
    });
    const editor = fakeEditor(state);

    // Without blockId bound, fails with no-block
    const missing = branchSelectionAnchor(editor);
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.reason).toBe('no-block');

    setEditorBlockId(editor, 'b1');
    const result = branchSelectionAnchor(editor);
    expect(result).toEqual({
      ok: true,
      selection: {
        kind: 'text',
        blockId: 'b1',
        binding: {
          kind: 'text',
          ranges: [{ nodePath: [0, 0], start: 0, end: 5 }],
        },
      },
    });
  });

  it('resolves code selection in branchSelectionAnchor relative to doc', () => {
    const doc = flatSchema.node('doc', null, [
      flatSchema.node('paragraph', null, [flatSchema.text('Intro')]),
      flatSchema.node('codeBlock', { language: 'ts' }, [flatSchema.text('const x = 1;')]),
    ]);
    // paragraph('Intro') has size 7 (1 + 5 + 1); codeBlock starts at 7, text starts at 8.
    const state = EditorState.create({
      schema: flatSchema,
      doc,
      selection: TextSelection.create(doc, 8, 13),
    });
    const editor = fakeEditor(state);
    setEditorBlockId(editor, 'b1');

    const result = branchSelectionAnchor(editor);
    expect(result.ok).toBe(true);
    if (!result.ok || result.selection.kind !== 'code') return;
    expect(result.selection.blockId).toBe('b1');
    expect(result.selection.binding).toEqual({
      kind: 'code',
      nodePath: [1],
      startOffset: 0,
      endOffset: 5,
    });
  });

  it('resolves formula NodeSelection in branchSelectionAnchor and formulaNodeAt relative to doc', () => {
    const doc = flatSchema.node('doc', null, [
      flatSchema.node('paragraph', null, [
        flatSchema.text('Let '),
        flatSchema.node('inlineMath', { latex: '\\lambda' }),
      ]),
      flatSchema.node('blockMath', { latex: 'E = mc^2' }),
    ]);
    // paragraph open (1) + 'Let ' (4) = 5 -> inlineMath at pos 5
    const inlinePos = 5;
    // paragraph size = 1 + 4 + 1 + 1 = 7 -> blockMath at pos 7
    const blockPos = 7;

    const state = EditorState.create({
      schema: flatSchema,
      doc,
      selection: NodeSelection.create(doc, inlinePos),
    });
    const editor = fakeEditor(state);

    expect(formulaNodeAt(editor, inlinePos)).toBeNull();

    setEditorBlockId(editor, 'b1');

    expect(formulaNodeAt(editor, inlinePos)).toEqual({
      blockId: 'b1',
      nodePath: [0, 1],
      latex: '\\lambda',
    });
    expect(formulaNodeAt(editor, blockPos)).toEqual({
      blockId: 'b1',
      nodePath: [1],
      latex: 'E = mc^2',
    });

    const selectionResult = branchSelectionAnchor(editor);
    expect(selectionResult).toEqual({
      ok: true,
      selection: {
        kind: 'formula',
        blockId: 'b1',
        binding: { kind: 'formula', form: 'whole', nodePath: [0, 1] },
        selector: { kind: 'formula', form: 'whole', latex: '\\lambda' },
      },
    });
  });

  it('resolves blockCaretLocation relative to doc', () => {
    const doc = flatSchema.node('doc', null, [
      flatSchema.node('paragraph', null, [flatSchema.text('First')]),
      flatSchema.node('paragraph', null, [flatSchema.text('Second')]),
    ]);
    // First paragraph: 0..7. Second paragraph starts at 7, text starts at 8.
    const state = EditorState.create({
      schema: flatSchema,
      doc,
      selection: TextSelection.create(doc, 11),
    });
    const editor = fakeEditor(state);

    expect(blockCaretLocation(editor)).toBeNull();

    setEditorBlockId(editor, 'b1');
    expect(blockCaretLocation(editor)).toEqual({
      blockId: 'b1',
      nodePath: [1, 0],
      offset: 3,
    });
  });

  it('preserves multi-block branchBlock/blockBody resolution without setEditorBlockId', () => {
    const doc = multiBlockSchema.node('doc', null, [
      multiBlockSchema.node('chapter', { chapterId: 'c1', title: 'One' }, [
        multiBlockSchema.node('branchBlock', { blockId: 'b-multi' }, [
          multiBlockSchema.node('blockBody', { blockId: 'b-multi' }, [
            multiBlockSchema.node('paragraph', null, [
              multiBlockSchema.text('Hi '),
              multiBlockSchema.node('inlineMath', { latex: 'x' }),
            ]),
          ]),
        ]),
      ]),
    ]);
    // doc(0) -> chapter(1) -> branchBlock(2) -> blockBody(3) -> paragraph(4) -> 'Hi '(4..7) -> inlineMath(7)
    const state = EditorState.create({
      schema: multiBlockSchema,
      doc,
      selection: TextSelection.create(doc, 5),
    });
    const editor = fakeEditor(state);

    expect(blockCaretLocation(editor)).toEqual({
      blockId: 'b-multi',
      nodePath: [0, 0],
      offset: 1,
    });
    expect(formulaNodeAt(editor, 7)).toEqual({
      blockId: 'b-multi',
      nodePath: [0, 1],
      latex: 'x',
    });
  });
});
