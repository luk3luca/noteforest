import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createDocument, executeCommand, type ContentNode } from '@noteforest/core';
import {
  looksLikeRichMarkdown,
  shouldPreferMarkdownOverHtml,
} from '../src/renderer/src/editor/auto-pair';
import { visibleBlockIds } from '../src/renderer/src/lib/tree';
import { buildSegments } from '../src/renderer/src/page/segments';
import { useShell } from '../src/renderer/src/state/shell';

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

  it('keeps numbered lists decimal across depths and renders lettered lists with alpha markers', () => {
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
                          attrs: { type: 'a' },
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
    expect(segments[1]?.html).toContain('>1.<');
    expect(segments[2]?.html).toContain('>a.<');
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

  it('prevents spurious vertical scrollbars on display math blocks', () => {
    expect(editorCss).toMatch(/\[data-type="block-math"\][\s\S]*?overflow-y:\s*hidden;/);
  });
});

describe('Continuous writing flow & chapter collapse', () => {
  it('visibleBlockIds skips blocks inside collapsed chapters', () => {
    const doc = createDocument({ title: 'Collapse Test' });
    const ch1 = doc.chapters[0]!.id;
    const r1 = executeCommand(doc, {
      type: 'block.create',
      placement: { kind: 'top-level', chapterId: ch1 },
    });
    expect(r1.ok).toBe(true);
    const ch1Block = r1.created!.blockIds[0]!;
    const r2 = executeCommand(r1.document!, { type: 'chapter.create', title: 'Chapter 2' });
    expect(r2.ok).toBe(true);
    const ch2 = r2.document!.chapters[1]!.id;
    const r3 = executeCommand(r2.document!, {
      type: 'block.create',
      placement: { kind: 'top-level', chapterId: ch2 },
    });
    expect(r3.ok).toBe(true);
    const ch2Block = r3.created!.blockIds[0]!;

    expect(visibleBlockIds(r3.document!, new Set())).toEqual([ch1Block, ch2Block]);
    expect(visibleBlockIds(r3.document!, new Set(), new Set([ch1]))).toEqual([ch2Block]);
    expect(visibleBlockIds(r3.document!, new Set(), new Set([ch2]))).toEqual([ch1Block]);
  });

  it('FindBar declares all React hooks before its early return null', () => {
    const findBarSrc = fs.readFileSync(
      path.resolve(__dirname, '../src/renderer/src/shell/FindBar.tsx'),
      'utf8',
    );
    const earlyReturnIdx = findBarSrc.indexOf('if (!open) return null;');
    expect(earlyReturnIdx).toBeGreaterThan(0);
    const afterReturn = findBarSrc.slice(earlyReturnIdx);
    expect(afterReturn).not.toMatch(/\buse(Effect|LayoutEffect|State|Memo|Callback|Ref)\s*\(/);
  });

  it('setFindResults preserves current index on passive revision rescans', () => {
    const makeHit = (id: string) => ({
      id,
      blockId: id,
      chapterId: 'ch-1',
      field: 'body' as const,
      occurrence: 0,
      matchStart: 0,
      matchEnd: 4,
      snippet: 'test',
      blockTitle: id,
      chapterTitle: 'Chapter 1',
    });
    const hits = [makeHit('b-1'), makeHit('b-2'), makeHit('b-3')];
    const shell = useShell.getState();
    shell.setFindResults(hits, 3, false);
    shell.setFindIndex(2);
    expect(useShell.getState().findIndex).toBe(2);

    // Passive rescan after an edit adds a new hit at the top: preserve 'b-3'.
    const updatedHits = [makeHit('b-0'), ...hits];
    shell.setFindResults(updatedHits, 4, false, { preserveIndex: true });
    expect(useShell.getState().findIndex).toBe(3);

    // Explicit new search resets back to index 0.
    shell.setFindResults(updatedHits, 4, false);
    expect(useShell.getState().findIndex).toBe(0);
    shell.setFindResults([], 0, false);
  });
});
