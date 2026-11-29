import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Anchor, ContentNode } from '@noteforest/core';
import {
  StaticBlockContent,
  type StaticBlockContentProps,
} from '../src/renderer/src/editor/StaticBlockContent';

function renderStatic(props: StaticBlockContentProps): string {
  return renderToStaticMarkup(createElement(StaticBlockContent, props));
}

function doc(...children: ContentNode[]): ContentNode {
  return { type: 'doc', children };
}

describe('StaticBlockContent', () => {
  it('renders paragraphs, headings h1-h3, lists, blockquotes, horizontal rules, and hard breaks', () => {
    const html = renderStatic({
      content: doc(
        { type: 'heading', attrs: { level: 1 }, children: [{ type: 'text', text: 'H1' }] },
        { type: 'heading', attrs: { level: 2 }, children: [{ type: 'text', text: 'H2' }] },
        { type: 'heading', attrs: { level: 3 }, children: [{ type: 'text', text: 'H3' }] },
        {
          type: 'paragraph',
          children: [
            { type: 'text', text: 'Line 1' },
            { type: 'hardBreak' },
            { type: 'text', text: 'Line 2' },
          ],
        },
        {
          type: 'bulletList',
          children: [
            {
              type: 'listItem',
              children: [{ type: 'paragraph', children: [{ type: 'text', text: 'Bullet' }] }],
            },
          ],
        },
        {
          type: 'orderedList',
          attrs: { start: 3 },
          children: [
            {
              type: 'listItem',
              children: [{ type: 'paragraph', children: [{ type: 'text', text: 'Third' }] }],
            },
          ],
        },
        {
          type: 'blockquote',
          children: [{ type: 'paragraph', children: [{ type: 'text', text: 'Quoted' }] }],
        },
        { type: 'horizontalRule' },
      ),
    });

    expect(html).toContain('<div class="nf-block-prose">');
    expect(html).toContain('<h1 data-nf-path="0">H1</h1>');
    expect(html).toContain('<h2 data-nf-path="1">H2</h2>');
    expect(html).toContain('<h3 data-nf-path="2">H3</h3>');
    expect(html).toContain('<p data-nf-path="3">Line 1<br/>Line 2</p>');
    expect(html).toContain('<ul><li data-nf-path="4.0"><p data-nf-path="4.0.0">Bullet</p></li></ul>');
    expect(html).toContain('<ol start="3"><li data-nf-path="5.0"><p data-nf-path="5.0.0">Third</p></li></ol>');
    expect(html).toContain('<blockquote data-nf-path="6"><p data-nf-path="6.0">Quoted</p></blockquote>');
    expect(html).toContain('<hr/>');
  });

  it('renders inline marks including safe/unsafe links, highlights, and single comma-separated anchor spans', () => {
    const html = renderStatic({
      content: doc({
        type: 'paragraph',
        children: [
          { type: 'text', text: 'b', marks: [{ type: 'bold' }] },
          { type: 'text', text: 's', marks: [{ type: 'strong' }] },
          { type: 'text', text: 'i', marks: [{ type: 'italic' }] },
          { type: 'text', text: 'e', marks: [{ type: 'em' }] },
          { type: 'text', text: 'c', marks: [{ type: 'code' }] },
          { type: 'text', text: 'x', marks: [{ type: 'strike' }] },
          { type: 'text', text: 'u', marks: [{ type: 'underline' }] },
          {
            type: 'text',
            text: 'safe',
            marks: [{ type: 'link', attrs: { href: 'https://example.com' } }],
          },
          {
            type: 'text',
            text: 'unsafe',
            marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }],
          },
          {
            type: 'text',
            text: 'tinted',
            marks: [{ type: 'highlight', attrs: { tone: 'green' } }],
          },
          {
            type: 'text',
            text: 'anchored',
            marks: [
              { type: 'anchor', attrs: { anchorIds: ['a-2', 'a-1'] } },
              { type: 'anchor', attrs: { anchorId: 'a-3' } },
            ],
          },
        ],
      }),
    });

    expect(html).toContain('<strong>b</strong>');
    expect(html).toContain('<strong>s</strong>');
    expect(html).toContain('<em>i</em>');
    expect(html).toContain('<em>e</em>');
    expect(html).toContain('<code>c</code>');
    expect(html).toContain('<s>x</s>');
    expect(html).toContain('<u>u</u>');
    expect(html).toContain('<a href="https://example.com" rel="noopener noreferrer">safe</a>');
    expect(html).toContain('<span title="javascript:alert(1)">unsafe</span>');
    expect(html).not.toContain('javascript:alert(1)" href');
    expect(html).toContain('<mark class="nf-highlight" data-highlight-tone="green">tinted</mark>');
    expect(html).toContain(
      '<span class="nf-anchor-mark" data-anchor-mark="true" data-anchor-ids="a-1,a-2,a-3">anchored</span>',
    );
  });

  it('renders inlineMath and blockMath formulas with KaTeX HTML and anchor attributes', () => {
    const html = renderStatic({
      content: doc(
        {
          type: 'paragraph',
          children: [
            {
              type: 'inlineMath',
              attrs: { latex: 'x^2', anchorIds: ['f-1'] },
            },
          ],
        },
        {
          type: 'blockMath',
          attrs: { latex: '\\sum_{i=1}^n i' },
        },
      ),
    });

    expect(html).toContain(
      'class="tiptap-mathematics-render nf-formula-node nf-formula-anchor" data-type="inline-math" data-anchor-kind="formula" data-latex="x^2" data-anchor-ids="f-1"',
    );
    expect(html).toContain('class="nf-formula-render"><span class="katex">');
    expect(html).toContain(
      '<div class="tiptap-mathematics-render nf-formula-node" data-type="block-math" data-anchor-kind="formula" data-latex="\\sum_{i=1}^n i"',
    );
    expect(html).toContain('katex-display');
  });

  it('renders code blocks with language label, anchor attributes, and lowlight highlighting', () => {
    const html = renderStatic({
      content: doc(
        {
          type: 'codeBlock',
          attrs: { language: 'typescript', anchorIds: ['c-1'] },
          children: [{ type: 'text', text: 'const x = 42;' }],
        },
        {
          type: 'codeBlock',
          attrs: { language: 'plaintext' },
          children: [{ type: 'text', text: 'plain' }],
        },
      ),
    });

    expect(html).toContain('class="nf-code-block" data-nf-path="0" data-code-block="true" data-code-language="typescript"');
    expect(html).toContain('data-code-label="true">typescript</span>');
    expect(html).toContain(
      '<pre class="nf-code-pre" data-anchor-kind="code" data-anchor-ids="c-1">',
    );
    expect(html).toContain('hljs-keyword');
    expect(html).toContain('data-code-language="plaintext"');
    expect(html).toContain('data-code-label="true" hidden=""');
  });

  it('renders tables with colspan, rowspan, and alignment inside .nf-table-scroll', () => {
    const html = renderStatic({
      content: doc({
        type: 'table',
        children: [
          {
            type: 'tableRow',
            children: [
              {
                type: 'tableHeader',
                attrs: { colspan: 2, align: 'center' },
                children: [{ type: 'paragraph', children: [{ type: 'text', text: 'Header' }] }],
              },
            ],
          },
          {
            type: 'tableRow',
            children: [
              {
                type: 'tableCell',
                attrs: { rowspan: 2, textAlign: 'right' },
                children: [{ type: 'paragraph', children: [{ type: 'text', text: 'Cell' }] }],
              },
              {
                type: 'tableCell',
                children: [{ type: 'paragraph', children: [{ type: 'text', text: 'Other' }] }],
              },
            ],
          },
        ],
      }),
    });

    expect(html).toContain('<div class="nf-table-scroll"><table><tbody>');
    expect(html).toMatch(/<th data-nf-path="0\.0\.0" colSpan="2" style="text-align:center"><p data-nf-path="0\.0\.0\.0">Header<\/p><\/th>/i);
    expect(html).toMatch(/<td data-nf-path="0\.1\.0" rowSpan="2" style="text-align:right"><p data-nf-path="0\.1\.0\.0">Cell<\/p><\/td>/i);
    expect(html).toContain('<td data-nf-path="0.1.1"><p data-nf-path="0.1.1.0">Other</p></td>');
  });

  it('renders cropped images, region markers, and missing image placeholders', () => {
    const anchors: Anchor[] = [
      {
        id: 'img-a1',
        blockId: 'b-1',
        kind: 'image',
        quote: 'Peak',
        selector: {
          kind: 'image',
          assetId: 'asset-1',
          rect: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 },
          crop: { x: 0, y: 0, width: 0.5, height: 0.5 },
          point: false,
          label: 'Peak',
        },
        createdAt: '2026-11-29T10:00:00Z',
      },
    ];

    const html = renderStatic({
      blockId: 'b-1',
      assets: { 'asset-1': {} },
      anchors,
      content: doc(
        {
          type: 'image',
          attrs: {
            assetId: 'asset-1',
            alt: 'Diagram',
            width: 800,
            height: 400,
            crop: { x: 0, y: 0, width: 0.5, height: 0.5 },
            anchorIds: ['img-a1'],
          },
        },
        {
          type: 'image',
          attrs: {
            assetId: 'missing-1',
            alt: 'Lost chart',
          },
        },
      ),
    });

    expect(html).toContain(
      'class="nf-image-node" data-image-node="asset-1" data-image-asset="asset-1" data-image-alt="Diagram"',
    );
    expect(html).toContain('class="nf-image-frame" data-image-frame="asset-1"');
    expect(html).toContain('class="nf-image-crop-box" data-image-cropped="true"');
    expect(html).toContain('src="noteforest-asset://asset/asset-1"');
    expect(html).toContain('class="nf-image-regions" data-image-region-layer="asset-1"');
    expect(html).toContain('data-image-region-anchor="img-a1"');
    expect(html).toContain('data-image-region-marker="img-a1"');

    expect(html).toContain('class="nf-image-node nf-image-node-missing"');
    expect(html).toContain('data-image-missing="true"');
    expect(html).toContain('Image not found');
    expect(html).toContain('Lost chart');
  });

  it('wraps findHighlight matches in .nf-find-hit and marks currentOccurrence', () => {
    const html = renderStatic({
      content: doc(
        {
          type: 'paragraph',
          children: [{ type: 'text', text: 'Eigen value and eigen vector' }],
        },
        {
          type: 'codeBlock',
          attrs: { language: 'plaintext' },
          children: [{ type: 'text', text: 'const eigen = 1;' }],
        },
      ),
      findHighlight: {
        query: 'eigen',
        wholeWord: true,
        currentOccurrence: 1,
      },
    });

    expect(html).toContain('<span class="nf-find-hit">Eigen</span>');
    expect(html).toContain(
      '<span class="nf-find-hit nf-find-hit-current" data-find-current="true">eigen</span>',
    );
    expect(html).toContain('const <span class="nf-find-hit">eigen</span> = 1;');
  });
});
