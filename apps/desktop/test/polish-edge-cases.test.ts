import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ContentNode } from '@noteforest/core';
import {
  looksLikeRichMarkdown,
  shouldPreferMarkdownOverHtml,
} from '../src/renderer/src/editor/auto-pair';
import { buildSegments } from '../src/renderer/src/page/segments';

const stylesDir = path.resolve(
  __dirname,
  '../src/renderer/src/styles',
);

describe('paste pipeline edge cases', () => {
  it('yields to HtmlMathPaste when clipboard HTML carries foreign rendered math', () => {
    expect(
      shouldPreferMarkdownOverHtml(
        '<p>See <span class="katex"><span class="katex-mathml"><math><semantics><annotation encoding="application/x-tex">x^2</annotation></semantics></math></span></span></p>',
      ),
    ).toBe(false);
    expect(
      shouldPreferMarkdownOverHtml('<p><mjx-container>x</mjx-container></p>'),
    ).toBe(false);
    expect(
      shouldPreferMarkdownOverHtml('<p><script type="math/tex">E=mc^2</script></p>'),
    ).toBe(false);
    expect(
      shouldPreferMarkdownOverHtml('<pre><code>- item 1\n- item 2</code></pre>'),
    ).toBe(true);
  });

  it('does not treat indented # comment code snippets as Markdown headings', () => {
    const indentedPython = '    # compute sum\n    total = a + b\n    return total';
    expect(looksLikeRichMarkdown(indentedPython)).toBe(false);
    expect(looksLikeRichMarkdown('# Real Heading\nSome body')).toBe(true);
  });

  it('detects GFM tables embedded after introductory prose', () => {
    const proseThenTable = [
      'Comparison summary:',
      '| Method | Cost |',
      '| --- | --- |',
      '| A | 1 |',
    ].join('\n');
    expect(looksLikeRichMarkdown(proseThenTable)).toBe(true);
  });
});

describe('Page/PDF rendering parity', () => {
  it('wraps nested code blocks in lists with styled container chrome', () => {
    const content: ContentNode = {
      type: 'doc',
      children: [
        {
          type: 'bulletList',
          children: [
            {
              type: 'listItem',
              children: [
                { type: 'paragraph', children: [{ type: 'text', text: 'Example:' }] },
                {
                  type: 'codeBlock',
                  attrs: { language: 'python' },
                  children: [{ type: 'text', text: 'print(1)' }],
                },
              ],
            },
          ],
        },
      ],
    };
    const segments = buildSegments(
      { id: 'b1', content, label: null, accent: null },
      {
        listIndent: 18,
        resolveAssetUrl: () => null,
        tableColumns: {},
      },
    );
    expect(segments.some((seg) => seg.html.includes('nf-nested-code-block'))).toBe(true);
  });

  it('cycles nested bullet and ordered list markers across depths', () => {
    const content: ContentNode = {
      type: 'doc',
      children: [
        {
          type: 'orderedList',
          children: [
            {
              type: 'listItem',
              children: [
                { type: 'paragraph', children: [{ type: 'text', text: 'Level 0' }] },
                {
                  type: 'orderedList',
                  children: [
                    {
                      type: 'listItem',
                      children: [
                        { type: 'paragraph', children: [{ type: 'text', text: 'Level 1' }] },
                        {
                          type: 'orderedList',
                          children: [
                            {
                              type: 'listItem',
                              children: [
                                { type: 'paragraph', children: [{ type: 'text', text: 'Level 2' }] },
                              ],
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    const segments = buildSegments(
      { id: 'b1', content, label: null, accent: null },
      {
        listIndent: 18,
        resolveAssetUrl: () => null,
        tableColumns: {},
      },
    );
    expect(segments[0]?.html).toContain('>1.<');
    expect(segments[1]?.html).toContain('>a.<');
    expect(segments[2]?.html).toContain('>i.<');
  });
});

describe('CSS caret, table parity, and light-mode tokens', () => {
  const editorCss = fs.readFileSync(path.join(stylesDir, 'editor.css'), 'utf8');

  it('styles GapCursor and selected atomic nodes visibly on dark and light themes', () => {
    expect(editorCss).toContain('.ProseMirror-gapcursor:after');
    expect(editorCss).toContain('.nf-formula-node.ProseMirror-selectednode');
    expect(editorCss).toContain('.nf-image-node.ProseMirror-selectednode');
  });

  it('styles static .nf-table-scroll identically to TipTap .tableWrapper', () => {
    expect(editorCss).toContain('.nf-continuous-surface .nf-block-prose .nf-table-scroll');
    expect(editorCss).toContain('.nf-continuous-surface .nf-block-prose .nf-table-scroll > table');
  });

  it('does not reference undefined --surface-0 or --surface-hover tokens', () => {
    expect(editorCss).not.toContain('--surface-0');
    expect(editorCss).not.toContain('--surface-hover');
  });
});
