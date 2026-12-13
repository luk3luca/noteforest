import { getSchema } from '@tiptap/core';
import { EditorState } from '@tiptap/pm/state';
import { describe, expect, it } from 'vitest';
import { createSingleBlockExtensions } from '../src/renderer/src/editor/single-block-extensions';
import {
  buildExtractedChildDoc,
  deleteExtractedRange,
} from '../src/renderer/src/lib/extract-selection';

const schema = getSchema(createSingleBlockExtensions());

describe('extract selection to child block', () => {
  it('wraps extracted bullet list items in a bulletList and removes the dangling empty bullet from the parent', () => {
    const doc = schema.node('doc', null, [
      schema.node('paragraph', null, [schema.text('Intro text:')]),
      schema.node('bulletList', null, [
        schema.node('listItem', null, [schema.node('paragraph', null, [schema.text('First item')])]),
        schema.node('listItem', null, [schema.node('paragraph', null, [schema.text('Second item')])]),
      ]),
    ]);
    const state = EditorState.create({ doc });

    // Select from start of "First item" to end of "Second item" (inside the bulletList).
    const firstTextStart = doc.textBetween(0, doc.content.size, '\n').indexOf('First item');
    expect(firstTextStart).toBeGreaterThan(0);

    let from = -1;
    let to = -1;
    doc.descendants((node, pos) => {
      if (node.isText && node.text === 'First item') from = pos;
      if (node.isText && node.text === 'Second item') to = pos + node.nodeSize;
    });
    expect(from).toBeGreaterThan(0);
    expect(to).toBeGreaterThan(from);

    const childDoc = buildExtractedChildDoc(doc, from, to);
    expect(childDoc).not.toBeNull();
    // Child doc must wrap the two listItems in a valid bulletList (never orphan listItems under doc).
    expect(childDoc!.content).toHaveLength(1);
    expect(childDoc!.content![0]!.type).toBe('bulletList');
    expect(childDoc!.content![0]!.content).toHaveLength(2);
    expect(childDoc!.content![0]!.content![0]!.type).toBe('listItem');
    expect(childDoc!.content![0]!.content![1]!.type).toBe('listItem');
    // Must validate cleanly against the real ProseMirror schema.
    expect(() => schema.nodeFromJSON(childDoc)).not.toThrow();

    // Parent must have no dangling empty bullet left behind.
    const nextState = deleteExtractedRange(state, from, to);
    expect(nextState.doc.childCount).toBe(1);
    expect(nextState.doc.firstChild!.type.name).toBe('paragraph');
    expect(nextState.doc.firstChild!.textContent).toBe('Intro text:');
  });

  it('preserves orderedList type when extracting items from an ordered list', () => {
    const doc = schema.node('doc', null, [
      schema.node('orderedList', { start: 3 }, [
        schema.node('listItem', null, [schema.node('paragraph', null, [schema.text('Step A')])]),
        schema.node('listItem', null, [schema.node('paragraph', null, [schema.text('Step B')])]),
      ]),
    ]);
    let from = -1;
    let to = -1;
    doc.descendants((node, pos) => {
      if (node.isText && node.text === 'Step A') from = pos;
      if (node.isText && node.text === 'Step B') to = pos + node.nodeSize;
    });

    const childDoc = buildExtractedChildDoc(doc, from, to);
    expect(childDoc!.content![0]!.type).toBe('orderedList');
    expect(childDoc!.content![0]!.attrs?.['start']).toBe(3);
    expect(() => schema.nodeFromJSON(childDoc)).not.toThrow();

    // Deleting the only list in the block leaves a single valid empty paragraph.
    const nextState = deleteExtractedRange(EditorState.create({ doc }), from, to);
    expect(nextState.doc.childCount).toBe(1);
    expect(nextState.doc.firstChild!.type.name).toBe('paragraph');
  });

  it('wraps inline text selections in a paragraph as before', () => {
    const doc = schema.node('doc', null, [
      schema.node('paragraph', null, [schema.text('Hello world')]),
    ]);
    const childDoc = buildExtractedChildDoc(doc, 7, 12);
    expect(childDoc).toEqual({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'world' }] }],
    });
  });

  it('strips anchor marks and preserves codeBlock language when extracting from code', () => {
    const anchorMark = schema.marks['anchor']!.create({ anchorIds: ['a-1'] });
    const doc = schema.node('doc', null, [
      schema.node('paragraph', null, [schema.text('Anchored', [anchorMark])]),
      schema.node('codeBlock', { language: 'typescript' }, [schema.text('const x = 42;')]),
    ]);
    // Extract anchored text: anchor mark must be stripped in child.
    const anchoredChild = buildExtractedChildDoc(doc, 1, 9);
    expect(JSON.stringify(anchoredChild)).not.toContain('a-1');

    // Extract code snippet: enclosing codeBlock + language must be preserved.
    let codeFrom = -1;
    let codeTo = -1;
    doc.descendants((node, pos) => {
      if (node.isText && node.text === 'const x = 42;') {
        codeFrom = pos;
        codeTo = pos + node.nodeSize;
      }
    });
    const codeChild = buildExtractedChildDoc(doc, codeFrom, codeTo);
    expect(codeChild!.content![0]!.type).toBe('codeBlock');
    expect(codeChild!.content![0]!.attrs?.['language']).toBe('typescript');
  });
});
