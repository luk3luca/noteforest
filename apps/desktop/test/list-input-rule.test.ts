import { createChainableState, getSchema, type SingleCommands } from '@tiptap/core';
import type { Node as ProseNode, NodeType } from '@tiptap/pm/model';
import { EditorState } from '@tiptap/pm/state';
import { describe, expect, it } from 'vitest';
import { createEditorExtensions } from '../src/renderer/src/editor/extensions';
import { createSingleBlockExtensions } from '../src/renderer/src/editor/single-block-extensions';
import { formulaKindTransaction } from '../src/renderer/src/lib/formula-convert';
import {
  convertListItemTypeTransaction,
  mixedListTarget,
  PAREN_ORDERED_LIST_INPUT,
  ParenOrderedListInput,
  parenOrderedListRule,
  parenOrderedListStart,
} from '../src/renderer/src/editor/lists';

const schema = getSchema(createEditorExtensions());

function orderedListType(): NodeType {
  const type = schema.nodes['orderedList'];
  if (type === undefined) throw new Error('the editor schema has no orderedList node');
  return type;
}

/**
 * A document with one block whose body is the given paragraph text, plus the
 * document position where that text ends (where the input rule fires).
 */
function paragraphEndingWith(text: string): { state: EditorState; end: number } {
  const doc = schema.node('doc', null, [
    schema.node('chapter', { chapterId: 'c1', title: 'One' }, [
      schema.node('branchBlock', { blockId: 'A' }, [
        schema.node('blockBody', { blockId: 'A' }, [
          text.length === 0
            ? schema.node('paragraph', null)
            : schema.node('paragraph', null, [schema.text(text)]),
        ]),
      ]),
    ]),
  ]);
  let end: number | null = null;
  doc.descendants((node, position) => {
    if (end !== null) return false;
    if (node.type.name !== 'paragraph') return true;
    end = position + 1 + node.content.size;
    return false;
  });
  if (end === null) throw new Error('fixture has no paragraph');
  return { state: EditorState.create({ doc }), end };
}

interface MarkerResult {
  list: ProseNode | null;
  paragraphText: string;
}

/**
 * Runs the real input-rule handler over `typed` (already in the document, as
 * TipTap does after inserting the typed character) and returns the wrapped
 * list, if any. The rule never reads `commands`/`chain`/`can` (it keeps neither
 * marks nor attributes), so only the state, range, and match are meaningful.
 */
function applyMarker(typed: string): MarkerResult {
  const { state, end } = paragraphEndingWith(typed);
  const match = PAREN_ORDERED_LIST_INPUT.exec(typed);
  if (match === null) throw new Error(`${JSON.stringify(typed)} is not a paren marker`);
  const transaction = state.tr;
  const chainable = createChainableState({ state, transaction });
  parenOrderedListRule(orderedListType()).handler({
    state: chainable,
    range: { from: end - typed.length, to: end },
    match,
    commands: {} as SingleCommands,
    chain: () => {
      throw new Error('the paren ordered-list rule does not use the command chain');
    },
    can: () => {
      throw new Error('the paren ordered-list rule does not use the command chain');
    },
  });
  let list: ProseNode | null = null;
  transaction.doc.descendants((node) => {
    if (list !== null) return false;
    if (node.type.name !== 'orderedList') return true;
    list = node;
    return false;
  });
  let paragraphText = '';
  transaction.doc.descendants((node) => {
    if (node.type.name !== 'paragraph') return true;
    paragraphText = node.textContent;
    return false;
  });
  return { list, paragraphText };
}

describe('paren ordered-list input rule', () => {
  it('matches a number and a paren at the start of the text block', () => {
    expect(parenOrderedListStart('1) ')).toBe(1);
    expect(parenOrderedListStart('3) ')).toBe(3);
    expect(parenOrderedListStart('12) ')).toBe(12);
    expect(parenOrderedListStart('007) ')).toBe(7);
    // An ordered list starts at 1 or later; 0 is clamped, never negative.
    expect(parenOrderedListStart('0) ')).toBe(1);
  });

  it('does not match prose, the dot marker, or an incomplete marker', () => {
    // The native StarterKit rule owns the dot form; the two never overlap.
    expect(parenOrderedListStart('1. ')).toBeNull();
    expect(parenOrderedListStart('1)')).toBeNull();
    expect(parenOrderedListStart('1)x ')).toBeNull();
    expect(parenOrderedListStart('1)  ')).toBeNull();
    expect(parenOrderedListStart('(1) ')).toBeNull();
    expect(parenOrderedListStart('see 1) ')).toBeNull();
    expect(parenOrderedListStart('a) ')).toBeNull();
    expect(parenOrderedListStart('')).toBeNull();
  });

  it('wraps the text block in an ordered list with the typed start', () => {
    const first = applyMarker('1) ');
    expect(first.list?.attrs['start']).toBe(1);
    expect(first.paragraphText).toBe('');

    const third = applyMarker('3) ');
    expect(third.list?.attrs['start']).toBe(3);
    expect(third.paragraphText).toBe('');
    expect(third.list?.childCount).toBe(1);
    expect(third.list?.child(0).type.name).toBe('listItem');
  });

  it('clamps a 0) marker to start 1', () => {
    expect(applyMarker('0) ').list?.attrs['start']).toBe(1);
  });

  it('is registered once beside the native ordered-list rule', () => {
    const extensions = createEditorExtensions();
    const registered = extensions.filter(
      (extension) => extension.name === ParenOrderedListInput.name,
    );
    expect(registered).toHaveLength(1);
    expect(PAREN_ORDERED_LIST_INPUT.source).toBe('^(\\d+)\\)\\s$');
  });

  it('detects mixed nested list switches in both directions', () => {
    expect(mixedListTarget('orderedList', '-')).toEqual({ kind: 'bullet' });
    expect(mixedListTarget('orderedList', '*')).toEqual({ kind: 'bullet' });
    expect(mixedListTarget('orderedList', '+')).toEqual({ kind: 'bullet' });
    expect(mixedListTarget('orderedList', '1.')).toBeNull();

    expect(mixedListTarget('bulletList', '1.')).toEqual({ kind: 'ordered', start: 1 });
    expect(mixedListTarget('bulletList', '3)')).toEqual({ kind: 'ordered', start: 3 });
    expect(mixedListTarget('bulletList', '0.')).toEqual({ kind: 'ordered', start: 1 });
    expect(mixedListTarget('bulletList', '-')).toBeNull();
    expect(mixedListTarget('paragraph', '-')).toBeNull();
  });

  it('converts a nested orderedList item to a bulletList inside an orderedList without lifting', () => {
    const flatSchema = getSchema(createSingleBlockExtensions());
    const doc = flatSchema.nodeFromJSON({
      type: 'doc',
      content: [
        {
          type: 'orderedList',
          content: [
            {
              type: 'listItem',
              content: [
                { type: 'paragraph', content: [{ type: 'text', text: 'Parent' }] },
                {
                  type: 'orderedList',
                  content: [
                    {
                      type: 'listItem',
                      content: [{ type: 'paragraph', content: [{ type: 'text', text: '-' }] }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });
    // Locate the `-` inside the nested orderedList item.
    let markerPos = -1;
    doc.descendants((node, pos) => {
      if (node.isText && node.text === '-') markerPos = pos;
    });
    expect(markerPos).toBeGreaterThan(0);

    const state = EditorState.create({ doc });
    const tr = convertListItemTypeTransaction(state, markerPos + 1, markerPos, { kind: 'bullet' });
    expect(tr).not.toBeNull();
    const outer = tr!.doc.firstChild!;
    expect(outer.type.name).toBe('orderedList');
    const parentItem = outer.firstChild!;
    expect(parentItem.childCount).toBe(2);
    expect(parentItem.child(1).type.name).toBe('bulletList');
    expect(parentItem.child(1).textContent).toBe('');
  });

  it('converts inlineMath to blockMath inside a listItem (both after prose and at start)', () => {
    const flatSchema = getSchema(createSingleBlockExtensions());
    const doc = flatSchema.nodeFromJSON({
      type: 'doc',
      content: [
        {
          type: 'orderedList',
          content: [
            {
              type: 'listItem',
              content: [
                {
                  type: 'paragraph',
                  content: [
                    { type: 'text', text: 'dove: ' },
                    { type: 'inlineMath', attrs: { latex: 'N = \\frac{H \\cdot W}{P^2}' } },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });
    let formulaPos = -1;
    doc.descendants((node, pos) => {
      if (node.type.name === 'inlineMath') formulaPos = pos;
    });
    expect(formulaPos).toBeGreaterThan(0);

    const state = EditorState.create({ doc });
    const plan = formulaKindTransaction(state, formulaPos, 'blockMath', 'N = \\frac{H \\cdot W}{P^2}');
    expect(plan).not.toBeNull();
    const listItem = plan!.tr.doc.firstChild!.firstChild!;
    expect(listItem.childCount).toBe(2);
    expect(listItem.child(0).type.name).toBe('paragraph');
    expect(listItem.child(1).type.name).toBe('blockMath');

    // Converting an inline formula that followed a hardBreak strips the trailing
    // hardBreak so no phantom blank line stays above the blockMath.
    const withBreak = flatSchema.nodeFromJSON({
      type: 'doc',
      content: [
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [
                {
                  type: 'paragraph',
                  content: [
                    { type: 'text', text: 'u_t:' },
                    { type: 'hardBreak' },
                    { type: 'inlineMath', attrs: { latex: 'S_{i,t} = v_i \\cdot u_t' } },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });
    let breakFormulaPos = -1;
    withBreak.descendants((node, pos) => {
      if (node.type.name === 'inlineMath') breakFormulaPos = pos;
    });
    const breakPlan = formulaKindTransaction(
      EditorState.create({ doc: withBreak }),
      breakFormulaPos,
      'blockMath',
      'S_{i,t} = v_i \\cdot u_t',
    );
    expect(breakPlan).not.toBeNull();
    const cleanedPara = breakPlan!.tr.doc.firstChild!.firstChild!.child(0);
    expect(cleanedPara.childCount).toBe(1);
    expect(cleanedPara.child(0).text).toBe('u_t:');
  });
});
