import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ContentNode } from '@noteforest/core';
import {
  dedentMarkdownPaste,
  isPasteableUrl,
  looksLikeRichMarkdown,
  shouldPreferMarkdownOverHtml,
} from '../src/renderer/src/editor/auto-pair';
import { parseMarkdown } from '../src/renderer/src/markdown/markdown-parse';
import { filterSlashItems } from '../src/renderer/src/editor/SlashMenu';
import { replaceInContentNode } from '../src/renderer/src/lib/find-replace';
import { fuzzyMatchScore } from '../src/renderer/src/shell/CommandPalette';

describe('Obsidian writing UX helpers', () => {
  it('recognizes pasteable HTTP(S) URLs and rejects prose or invalid schemes', () => {
    expect(isPasteableUrl('https://example.com/path?a=1')).toBe('https://example.com/path?a=1');
    expect(isPasteableUrl('  http://localhost:3000  ')).toBe('http://localhost:3000/');
    expect(isPasteableUrl('not a url')).toBeNull();
    expect(isPasteableUrl('https://a.com https://b.com')).toBeNull();
    expect(isPasteableUrl('javascript:alert(1)')).toBeNull();
  });

  it('detects rich Markdown paste without intercepting plain prose or GFM tables', () => {
    expect(looksLikeRichMarkdown('## Eigenvalues\nSome text')).toBe(true);
    expect(looksLikeRichMarkdown('This has **bold** text')).toBe(true);
    expect(looksLikeRichMarkdown('- first\n- second')).toBe(true);
    expect(looksLikeRichMarkdown('1. first\n2. second')).toBe(true);
    expect(looksLikeRichMarkdown('> quote line')).toBe(true);
    expect(looksLikeRichMarkdown('```ts\nconst x = 1;\n```')).toBe(true);
    expect(looksLikeRichMarkdown('See [docs](https://example.com)')).toBe(true);
    expect(looksLikeRichMarkdown('Il costo è $O(n \\log n)$ in media.')).toBe(true);
    expect(looksLikeRichMarkdown('$$\nx^2 + y^2 = z^2\n$$')).toBe(true);

    expect(looksLikeRichMarkdown('Just ordinary plain prose.')).toBe(false);
    expect(looksLikeRichMarkdown('| A | B |\n| --- | --- |\n| 1 | 2 |')).toBe(false);
  });

  it('dedents copied indented bullet lists so they parse as bulletList, not codeBlock', () => {
    const tabIndented = '\t- Forward: costo A\n\t- Backward: costo B';
    expect(looksLikeRichMarkdown(tabIndented)).toBe(true);
    const parsedTab = parseMarkdown(dedentMarkdownPaste(tabIndented));
    expect(parsedTab.content[0]?.type).toBe('bulletList');

    const spaceIndented = '    - Parent\n        - Child 1\n        - Child 2';
    const dedented = dedentMarkdownPaste(spaceIndented);
    expect(dedented).toBe('- Parent\n    - Child 1\n    - Child 2');
    const parsedNested = parseMarkdown(dedented);
    expect(parsedNested.content[0]?.type).toBe('bulletList');

    // Obsidian Live Preview / CodeMirror wraps raw Markdown in <pre>/<div> HTML.
    expect(
      shouldPreferMarkdownOverHtml('<meta charset="utf-8"><pre><code>\t- Forward</code></pre>'),
    ).toBe(true);
    expect(shouldPreferMarkdownOverHtml('<div class="cm-line"><span>- Forward</span></div>')).toBe(
      true,
    );
    // Real rich HTML or internal ProseMirror slices stay on the HTML paste path.
    expect(shouldPreferMarkdownOverHtml('<ul><li>Forward</li></ul>')).toBe(false);
    expect(shouldPreferMarkdownOverHtml('<p data-pm-slice="1 1 []">- Forward</p>')).toBe(false);

    // Indented prose followed immediately by a single-line $$ block formula.
    const indentedMath = [
      '  tale che',
      '  $$Result(S, \\langle o \\rangle) = \\begin{cases} (S \\cup add(o) \\setminus del(o)) & pre(o) \\subseteq S \\\\ undefined & otherwise \\end{cases}$$',
    ].join('\n');
    expect(looksLikeRichMarkdown(indentedMath)).toBe(true);
    const parsedMath = parseMarkdown(dedentMarkdownPaste(indentedMath));
    expect(parsedMath.content.map((n) => n.type)).toEqual(['paragraph', 'blockMath']);
    expect(parsedMath.content[1]?.attrs?.['latex']).toContain('\\begin{cases}');
    expect(parsedMath.content[1]?.attrs?.['latex']).toContain('\\\\ undefined');
  });

  it('filters slash menu items by label and keyword', () => {
    expect(filterSlashItems('').length).toBeGreaterThanOrEqual(10);
    expect(filterSlashItems('tab').some((i) => i.id === 'table')).toBe(true);
    expect(filterSlashItems('latex').some((i) => i.id === 'inline-math')).toBe(true);
    expect(filterSlashItems('h2').some((i) => i.id === 'heading-2')).toBe(true);
    expect(filterSlashItems('zzzzzz')).toHaveLength(0);
  });

  it('scores fuzzy palette queries in priority order (prefix > substring > fuzzy > none)', () => {
    expect(fuzzyMatchScore('Linear algebra', 'lin')).toBe(3);
    expect(fuzzyMatchScore('Linear algebra', 'alg')).toBe(2);
    expect(fuzzyMatchScore('Linear algebra', 'lnrg')).toBe(1);
    expect(fuzzyMatchScore('Linear algebra', 'xyz')).toBe(0);
  });

  it('replaces matches in text and formula LaTeX while preserving marks and whole-word option', () => {
    const doc: ContentNode = {
      type: 'doc',
      children: [
        {
          type: 'paragraph',
          children: [
            {
              type: 'text',
              text: 'alpha and alphabet',
              marks: [{ type: 'bold' }, { type: 'anchor', attrs: { anchorIds: ['a1'] } }],
            },
            { type: 'inlineMath', attrs: { latex: '\\alpha + \\beta' } },
          ],
        },
      ],
    };

    const once = replaceInContentNode(doc, 'alpha', 'gamma', { wholeWord: true, once: true });
    expect(once.count).toBe(1);
    expect(once.content.children![0]!.children![0]!.text).toBe('gamma and alphabet');
    expect(once.content.children![0]!.children![0]!.marks).toEqual(
      doc.children![0]!.children![0]!.marks,
    );
    expect(once.content.children![0]!.children![1]!.attrs!['latex']).toBe('\\alpha + \\beta');

    const all = replaceInContentNode(doc, 'alpha', 'gamma', { wholeWord: true, once: false });
    expect(all.count).toBe(2);
    expect(all.content.children![0]!.children![0]!.text).toBe('gamma and alphabet');
    expect(all.content.children![0]!.children![1]!.attrs!['latex']).toBe('\\gamma + \\beta');

    // Targeting a specific occurrence replaces only that match.
    const secondOnly = replaceInContentNode(doc, 'alpha', 'delta', {
      wholeWord: true,
      once: true,
      targetOccurrence: 1,
    });
    expect(secondOnly.count).toBe(1);
    expect(secondOnly.content.children![0]!.children![0]!.text).toBe('alpha and alphabet');
    expect(secondOnly.content.children![0]!.children![1]!.attrs!['latex']).toBe('\\delta + \\beta');

    // Replacing with empty string prunes empty text nodes (no illegal empty text nodes).
    const deleteAllDoc: ContentNode = {
      type: 'doc',
      children: [{ type: 'paragraph', children: [{ type: 'text', text: 'perché' }] }],
    };
    const deleted = replaceInContentNode(deleteAllDoc, 'perché', '', { wholeWord: true });
    expect(deleted.count).toBe(1);
    expect(deleted.content.children![0]!.children).toEqual([]);
  });

  it('aligns inline formulas on the text baseline in Continuous (matching Page)', () => {
    const css = readFileSync(
      resolve(__dirname, '../src/renderer/src/styles/editor.css'),
      'utf8',
    );
    const match = /\.nf-formula-node\[data-type="inline-math"\]\s*\{([^}]*)\}/.exec(css);
    expect(match).not.toBeNull();
    expect(match![1]).toContain('vertical-align: baseline;');
    expect(match![1]).not.toContain('vertical-align: middle;');
  });
});
