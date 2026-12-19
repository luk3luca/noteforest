import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { Editor } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import type { ContentNode } from '@noteforest/core';
import {
  alignFromImageAttrs,
  IMAGE_SCALE_MAX,
  IMAGE_SCALE_MIN,
  scaleFromImageAttrs,
  snapImageScale,
} from '../src/renderer/src/lib/image-anchor';
import {
  contentWithImageAlign,
  contentWithImageScale,
  imageClipboardHtml,
  imagesInContent,
} from '../src/renderer/src/lib/image';
import { buildSegments } from '../src/renderer/src/page/segments';
import { StaticBlockContent } from '../src/renderer/src/editor/StaticBlockContent';
import { createSingleBlockExtensions } from '../src/renderer/src/editor/single-block-extensions';
import {
  isInsideBlockquote,
  unwrapEnclosingBlockquote,
} from '../src/renderer/src/lib/blockquote';

describe('image display scale helpers', () => {
  it('normalizes image scale attributes and falls back to 1', () => {
    expect(scaleFromImageAttrs(undefined)).toBe(1);
    expect(scaleFromImageAttrs({})).toBe(1);
    expect(scaleFromImageAttrs({ scale: '0.5' })).toBe(1);
    expect(scaleFromImageAttrs({ scale: Number.NaN })).toBe(1);
    expect(scaleFromImageAttrs({ scale: 0.05 })).toBe(IMAGE_SCALE_MIN);
    expect(scaleFromImageAttrs({ scale: 0.5 })).toBe(0.5);
    expect(scaleFromImageAttrs({ scale: 0.666 })).toBe(0.67);
    expect(scaleFromImageAttrs({ scale: 0.996 })).toBe(1);
    expect(scaleFromImageAttrs({ scale: 1.25 })).toBe(1.25);
    expect(scaleFromImageAttrs({ scale: 1.5 })).toBe(IMAGE_SCALE_MAX);
    expect(scaleFromImageAttrs({ scale: 2.2 })).toBe(IMAGE_SCALE_MAX);
  });

  it('snaps dragged ratios softly to standard presets and clamps bounds', () => {
    expect(snapImageScale(0.24)).toBe(0.25);
    expect(snapImageScale(0.515)).toBe(0.5);
    expect(snapImageScale(0.76)).toBe(0.75);
    expect(snapImageScale(0.985)).toBe(1);
    expect(snapImageScale(1.24)).toBe(1.25);
    expect(snapImageScale(1.49)).toBe(1.5);
    expect(snapImageScale(0.62)).toBe(0.62);
    expect(snapImageScale(1.37)).toBe(1.37);
    expect(snapImageScale(0.02)).toBe(IMAGE_SCALE_MIN);
    expect(snapImageScale(1.9)).toBe(IMAGE_SCALE_MAX);
  });

  it('sets and clears scale in canonical block content while preserving other attrs', () => {
    const doc: ContentNode = {
      type: 'doc',
      children: [
        {
          type: 'image',
          attrs: {
            assetId: 'asset-1',
            alt: 'diagram',
            width: 800,
            height: 600,
            crop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
          },
        },
      ],
    };

    const scaled = contentWithImageScale(doc, [0], 0.5);
    expect(scaled.children?.[0]?.attrs).toEqual({
      assetId: 'asset-1',
      alt: 'diagram',
      width: 800,
      height: 600,
      crop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
      scale: 0.5,
    });

    const reset = contentWithImageScale(scaled, [0], 1);
    expect(reset.children?.[0]?.attrs).not.toHaveProperty('scale');

    const upscaled = contentWithImageScale(doc, [0], 1.5);
    expect(upscaled.children?.[0]?.attrs?.['scale']).toBe(1.5);

    const cleared = contentWithImageScale(scaled, [0], null);
    expect(cleared.children?.[0]?.attrs).not.toHaveProperty('scale');

    expect(alignFromImageAttrs(undefined)).toBe('left');
    expect(alignFromImageAttrs({ align: 'center' })).toBe('center');
    const centered = contentWithImageAlign(scaled, [0], 'center');
    expect(centered.children?.[0]?.attrs?.['align']).toBe('center');
    const leftAligned = contentWithImageAlign(centered, [0], 'left');
    expect(leftAligned.children?.[0]?.attrs).not.toHaveProperty('align');

    const imgForCopy = imagesInContent(
      contentWithImageAlign(contentWithImageScale(doc, [0], 1.5), [0], 'center'),
    )[0]!;
    const copiedHtml = imageClipboardHtml(imgForCopy);
    expect(copiedHtml).toContain('data-asset-id="asset-1"');
    expect(copiedHtml).toContain('alt="diagram"');
    expect(copiedHtml).toContain('width="800"');
    expect(copiedHtml).toContain('height="600"');
    expect(copiedHtml).toContain('data-scale="1.5"');
    expect(copiedHtml).toContain('data-align="center"');
    expect(copiedHtml).toContain('data-crop=');
  });
});

describe('scaled image rendering across StaticBlockContent and Page/PDF segments', () => {
  it('renders scaled uncropped and cropped images in Page/PDF segments', () => {
    const uncropped: ContentNode = {
      type: 'doc',
      children: [
        {
          type: 'image',
          attrs: { assetId: 'img-1', alt: 'Chart', width: 800, height: 400, scale: 0.5, align: 'center' },
        },
      ],
    };
    const segs = buildSegments(
      { id: 'blk-1', content: uncropped },
      { assets: { 'img-1': 'noteforest-asset://img-1' } },
    );
    expect(segs).toHaveLength(1);
    expect(segs[0]!.html).toContain('data-image-scale="0.5"');
    expect(segs[0]!.html).toContain('data-image-align="center"');
    expect(segs[0]!.html).toContain(
      'width:calc(min(800px, var(--nf-page-max-card-width) - 2 * var(--nf-page-card-padding)) * 0.5);height:auto;',
    );

    const cropped: ContentNode = {
      type: 'doc',
      children: [
        {
          type: 'image',
          attrs: {
            assetId: 'img-1',
            alt: 'Chart',
            width: 800,
            height: 400,
            crop: { x: 0.25, y: 0, width: 0.5, height: 1 },
            scale: 0.75,
          },
        },
      ],
    };
    const croppedSegs = buildSegments(
      { id: 'blk-1', content: cropped },
      { assets: { 'img-1': 'noteforest-asset://img-1' } },
    );
    expect(croppedSegs).toHaveLength(1);
    expect(croppedSegs[0]!.html).toContain('data-image-cropped="true"');
    expect(croppedSegs[0]!.html).toContain('data-image-scale="0.75"');
    expect(croppedSegs[0]!.html).toContain(
      'width:calc(min(800px, var(--nf-page-max-card-width) - 2 * var(--nf-page-card-padding)) * 0.75);',
    );

    const upscaled: ContentNode = {
      type: 'doc',
      children: [
        {
          type: 'image',
          attrs: { assetId: 'img-1', alt: 'Chart', width: 800, height: 400, scale: 1.5 },
        },
      ],
    };
    const upscaledSegs = buildSegments(
      { id: 'blk-1', content: upscaled },
      { assets: { 'img-1': 'noteforest-asset://img-1' } },
    );
    expect(upscaledSegs[0]!.html).toContain('data-image-scale="1.5"');
    expect(upscaledSegs[0]!.html).toContain('data-image-upscaled="true"');
    expect(upscaledSegs[0]!.html).toContain(
      'width:calc(min(800px, var(--nf-page-max-card-width) - 2 * var(--nf-page-card-padding)) * 1.5);height:auto;',
    );
  });

  it('renders scaled image frame width in StaticBlockContent and omits it at 100%', () => {
    const scaledContent: ContentNode = {
      type: 'doc',
      children: [
        {
          type: 'image',
          attrs: { assetId: 'img-1', alt: 'Photo', width: 600, height: 400, scale: 0.5 },
        },
      ],
    };
    const html = renderToStaticMarkup(
      createElement(StaticBlockContent, {
        content: scaledContent,
        blockId: 'blk-1',
        assets: { 'img-1': { id: 'img-1', mime: 'image/png', filename: 'a.png', sha256: 'abc', bytes: 10 } },
      }),
    );
    expect(html).toContain('data-image-scale="0.5"');
    expect(html).toContain('calc(min(600px, var(--nf-image-base-width)) * 0.5)');

    const fullContent: ContentNode = {
      type: 'doc',
      children: [
        {
          type: 'image',
          attrs: { assetId: 'img-1', alt: 'Photo', width: 600, height: 400 },
        },
      ],
    };
    const fullHtml = renderToStaticMarkup(
      createElement(StaticBlockContent, {
        content: fullContent,
        blockId: 'blk-1',
        assets: { 'img-1': { id: 'img-1', mime: 'image/png', filename: 'a.png', sha256: 'abc', bytes: 10 } },
      }),
    );
    expect(fullHtml).not.toContain('data-image-scale');
    expect(fullHtml).not.toContain('data-image-upscaled');

    const upscaledContent: ContentNode = {
      type: 'doc',
      children: [
        {
          type: 'image',
          attrs: { assetId: 'img-1', alt: 'Photo', width: 600, height: 400, scale: 1.25 },
        },
      ],
    };
    const upscaledHtml = renderToStaticMarkup(
      createElement(StaticBlockContent, {
        content: upscaledContent,
        blockId: 'blk-1',
        assets: { 'img-1': { id: 'img-1', mime: 'image/png', filename: 'a.png', sha256: 'abc', bytes: 10 } },
      }),
    );
    expect(upscaledHtml).toContain('data-image-scale="1.25"');
    expect(upscaledHtml).toContain('data-image-upscaled="true"');
    expect(upscaledHtml).toContain('calc(min(600px, var(--nf-image-base-width)) * 1.25)');
  });
});

describe('table cell arrow navigation smoothness', () => {
  it('moves across adjacent table cells on ArrowRight at cell end and ArrowLeft at cell start', () => {
    const editor = new Editor({
      extensions: createSingleBlockExtensions(),
      content: {
        type: 'doc',
        content: [
          {
            type: 'table',
            content: [
              {
                type: 'tableRow',
                content: [
                  { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'One' }] }] },
                  { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Two' }] }] },
                ],
              },
            ],
          },
        ],
      },
    });

    try {
      // Find end of first cell ("One")
      let firstCellEnd = -1;
      let secondCellStart = -1;
      editor.state.doc.descendants((node, pos) => {
        if (node.isText && node.text === 'One') firstCellEnd = pos + node.text.length;
        if (node.isText && node.text === 'Two') secondCellStart = pos;
      });
      expect(firstCellEnd).toBeGreaterThan(0);
      expect(secondCellStart).toBeGreaterThan(firstCellEnd);

      // Put caret at end of cell 1 -> ArrowRight moves to start of cell 2
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, firstCellEnd)),
      );
      const tableExt = editor.extensionManager.extensions.find((e) => e.name === 'tableEditing');
      const shortcuts = tableExt?.config.addKeyboardShortcuts?.call({
        name: 'tableEditing',
        options: {},
        storage: {},
        editor,
        type: null,
        parent: null,
      }) as Record<string, () => boolean>;

      expect(shortcuts['ArrowRight']!()).toBe(true);
      expect(editor.state.selection.empty).toBe(true);
      expect(editor.state.selection.from).toBe(secondCellStart);

      // Put caret at start of cell 2 -> ArrowLeft moves back to end of cell 1
      expect(shortcuts['ArrowLeft']!()).toBe(true);
      expect(editor.state.selection.empty).toBe(true);
      expect(editor.state.selection.from).toBe(firstCellEnd);
    } finally {
      editor.destroy();
    }
  });

  it('exits an inline code span at the start of a paragraph on ArrowLeft so plain text can be typed before it', () => {
    const editor = new Editor({
      extensions: createSingleBlockExtensions(),
      content: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [{ type: 'text', text: 'parola', marks: [{ type: 'code' }] }],
          },
        ],
      },
    });

    try {
      editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 1)));
      const ext = editor.extensionManager.extensions.find((e) => e.name === 'inlineCodeBacktick');
      const shortcuts = ext?.config.addKeyboardShortcuts?.call({
        name: 'inlineCodeBacktick',
        options: {},
        storage: {},
        editor,
        type: null,
        parent: null,
      }) as Record<string, () => boolean>;

      // First ArrowLeft exits the `code` mark at position 1.
      expect(shortcuts['ArrowLeft']!()).toBe(true);
      expect(editor.state.storedMarks).toEqual([]);
      // Second ArrowLeft returns false so normal caret navigation resumes.
      expect(shortcuts['ArrowLeft']!()).toBe(false);
    } finally {
      editor.destroy();
    }
  });

  it('inserts a paragraph above a leading codeBlock on ArrowUp and below a trailing table on ArrowDown', () => {
    const codeEditor = new Editor({
      extensions: createSingleBlockExtensions(),
      content: {
        type: 'doc',
        content: [{ type: 'codeBlock', content: [{ type: 'text', text: 'const x = 1;' }] }],
      },
    });
    try {
      codeEditor.view.dispatch(
        codeEditor.state.tr.setSelection(TextSelection.create(codeEditor.state.doc, 1)),
      );
      const codeKeys = codeEditor.extensionManager.extensions.find((e) => e.name === 'codeBlockKeys');
      const shortcuts = codeKeys?.config.addKeyboardShortcuts?.call({
        name: 'codeBlockKeys',
        options: {},
        storage: {},
        editor: codeEditor,
        type: null,
        parent: null,
      }) as Record<string, () => boolean>;
      expect(shortcuts['ArrowUp']!()).toBe(true);
      expect(codeEditor.state.doc.firstChild?.type.name).toBe('paragraph');
      expect(codeEditor.state.selection.from).toBe(1);
    } finally {
      codeEditor.destroy();
    }

    const tableEditor = new Editor({
      extensions: createSingleBlockExtensions(),
      content: {
        type: 'doc',
        content: [
          {
            type: 'table',
            content: [
              {
                type: 'tableRow',
                content: [
                  { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'A' }] }] },
                ],
              },
            ],
          },
        ],
      },
    });
    try {
      let cellStart = -1;
      let cellEnd = -1;
      tableEditor.state.doc.descendants((node, pos) => {
        if (node.isText && node.text === 'A') {
          cellStart = pos;
          cellEnd = pos + 1;
        }
      });
      const tableExt = tableEditor.extensionManager.extensions.find((e) => e.name === 'tableEditing');
      const shortcuts = tableExt?.config.addKeyboardShortcuts?.call({
        name: 'tableEditing',
        options: {},
        storage: {},
        editor: tableEditor,
        type: null,
        parent: null,
      }) as Record<string, () => boolean>;

      tableEditor.view.dispatch(
        tableEditor.state.tr.setSelection(TextSelection.create(tableEditor.state.doc, cellEnd)),
      );
      expect(shortcuts['ArrowDown']!()).toBe(true);
      expect(tableEditor.state.doc.lastChild?.type.name).toBe('paragraph');

      tableEditor.view.dispatch(
        tableEditor.state.tr.setSelection(TextSelection.create(tableEditor.state.doc, cellStart)),
      );
      expect(shortcuts['ArrowUp']!()).toBe(true);
      expect(tableEditor.state.doc.firstChild?.type.name).toBe('paragraph');
    } finally {
      tableEditor.destroy();
    }
  });

  it('unwraps an entire multi-node blockquote (paragraph + nested bulletList) in one step', () => {
    const editor = new Editor({
      extensions: createSingleBlockExtensions(),
      content: {
        type: 'doc',
        content: [
          {
            type: 'blockquote',
            content: [
              {
                type: 'paragraph',
                content: [{ type: 'text', text: 'Confronto:', marks: [{ type: 'bold' }] }],
              },
              {
                type: 'bulletList',
                content: [
                  {
                    type: 'listItem',
                    content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Forward' }] }],
                  },
                  {
                    type: 'listItem',
                    content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Backward' }] }],
                  },
                ],
              },
            ],
          },
        ],
      },
    });
    try {
      // Place caret deep inside the nested list item.
      let backwardPos = -1;
      editor.state.doc.descendants((node, pos) => {
        if (node.isText && node.text === 'Backward') backwardPos = pos;
      });
      expect(backwardPos).toBeGreaterThan(0);
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, backwardPos)),
      );
      expect(isInsideBlockquote(editor)).toBe(true);
      expect(unwrapEnclosingBlockquote(editor)).toBe(true);
      expect(isInsideBlockquote(editor)).toBe(false);
      expect(editor.state.doc.childCount).toBe(2);
      expect(editor.state.doc.child(0).type.name).toBe('paragraph');
      expect(editor.state.doc.child(1).type.name).toBe('bulletList');
    } finally {
      editor.destroy();
    }
  });
});
