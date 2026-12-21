/**
 * Obsidian-like typing micro-interactions:
 *
 * - Auto-pairing `(`, `[`, `{`, `"` on collapsed carets, overtyping closing
 *   delimiters, and pair-backspace on empty pairs.
 * - Wrapping non-empty text selections with `(`, `[`, `{`, `"`, `` ` ``
 *   (inline code), or `$` (inline math).
 * - Pasting a URL onto a text selection applies a link mark instead of
 *   overwriting the selected words.
 * - Smart Markdown paste: plain-text clipboard payloads containing clear
 *   Markdown structure (headings, bold, lists, blockquotes, fenced code, links)
 *   convert into rich ProseMirror nodes while respecting existing table and
 *   formula paste handlers.
 */

import { Extension, type JSONContent } from '@tiptap/core';
import { NodeSelection, Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import { findInlineMathInput } from '../lib/formula-input';
import { parseMarkdown, type MarkdownNodeJson } from '../markdown/markdown-parse';

export const AUTO_PAIR_OPEN: Readonly<Record<string, string>> = {
  '(': ')',
  '[': ']',
  '{': '}',
  '"': '"',
};

const AUTO_PAIR_CLOSE = new Set<string>([')', ']', '}', '"']);
const AUTO_PAIR_NEXT_ALLOWED = /^$|[\s)\]},.;:!?]/;

const obsidianTypingKey = new PluginKey('nfObsidianTyping');

/** Return a normalized http(s) URL when `raw` is a single pasteable URL token. */
export function isPasteableUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || /\s/.test(trimmed)) return null;
  if (!/^https?:\/\//i.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.href;
  } catch {
    return null;
  }
}

/**
 * Strip the common leading indentation (spaces or tabs) across all non-empty
 * lines while preserving relative nesting. Prevents indented sub-lists copied
 * from Obsidian/editors (e.g. `\t- Item 1\n\t- Item 2`) from being parsed by
 * CommonMark as an indented code block.
 */
export function dedentMarkdownPaste(raw: string): string {
  const normalized = raw.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  let minIndent = Number.POSITIVE_INFINITY;
  const indents = lines.map((line) => {
    if (line.trim().length === 0) return -1;
    let cols = 0;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (ch === ' ') cols += 1;
      else if (ch === '\t') cols += 4;
      else break;
    }
    if (cols < minIndent) minIndent = cols;
    return cols;
  });
  if (!Number.isFinite(minIndent) || minIndent === 0) return normalized;
  return lines
    .map((line, index) => {
      if (indents[index]! < 0) return '';
      let remaining = minIndent;
      let i = 0;
      while (i < line.length && remaining > 0) {
        if (line[i] === ' ') {
          remaining -= 1;
          i += 1;
        } else if (line[i] === '\t') {
          if (remaining >= 4) {
            remaining -= 4;
            i += 1;
          } else {
            return ' '.repeat(4 - remaining) + line.slice(i + 1);
          }
        } else {
          break;
        }
      }
      return line.slice(i);
    })
    .join('\n');
}

/**
 * True when smart Markdown paste should parse `plain` instead of falling back
 * to ProseMirror's HTML parser. Obsidian Live Preview, CodeMirror, and code
 * editors often place `<pre>`/`<div>`/`<span>` HTML wrappers around raw
 * Markdown on the clipboard, which ProseMirror would otherwise turn into a
 * `codeBlock`.
 */
export function shouldPreferMarkdownOverHtml(html: string): boolean {
  const trimmed = html.trim();
  if (trimmed.length === 0) return true;
  if (/data-pm-slice|data-asset-id|data-type=["'](?:inline|block)-math["']/i.test(trimmed)) {
    return false;
  }
  // Preserve foreign rendered math HTML (KaTeX, MathJax, MathML, math/tex) so
  // HtmlMathPaste can recover real formula nodes instead of plain-text glyph soup.
  if (
    /(?:class\s*=\s*["'][^"']*\b(?:katex|math-inline|math-display|math-block|display-math|mathjax)\b|<mjx-container\b|<math\b|type\s*=\s*["']math\/tex)/i.test(
      trimmed,
    )
  ) {
    return false;
  }
  if (/<(ul|ol|li|table|h[1-6]|blockquote|img)\b/i.test(trimmed)) {
    return false;
  }
  return true;
}

const GFM_TABLE_SEPARATOR = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/;

/**
 * True when plain text looks like structured Markdown (not plain prose, not a
 * single GFM table which `TableEditing` handles, and not a lone math snippet).
 */
export function looksLikeRichMarkdown(raw: string): boolean {
  const normalized = raw.replace(/\r\n?/g, '\n');
  const nonEmptyRawLines = normalized.split('\n').filter((line) => line.trim().length > 0);
  const allIndentedCode =
    nonEmptyRawLines.length > 0 &&
    nonEmptyRawLines.every((line) => /^(?:\t| {4})/.test(line));
  const text = dedentMarkdownPaste(raw).trim();
  if (text.length === 0) return false;
  // Let TableEditing handle pure GFM tables (header + separator on lines 0-1).
  const lines = text.split('\n');
  if (
    lines.length >= 2 &&
    lines[0]!.includes('|') &&
    GFM_TABLE_SEPARATOR.test(lines[1]!)
  ) {
    return false;
  }
  // Detect a GFM table embedded after introductory prose.
  for (let i = 1; i < lines.length - 1; i += 1) {
    if (lines[i]!.includes('|') && GFM_TABLE_SEPARATOR.test(lines[i + 1]!)) {
      return true;
    }
  }
  // Avoid turning indented Python/shell/YAML `# comment` snippets into headings.
  if (!allIndentedCode && /^#{1,3}\s+\S/m.test(text)) return true;
  if (/^```/m.test(text)) return true;
  if (/^>\s+\S/m.test(text)) return true;
  if (/^[-*+]\s+\S/m.test(text)) return true;
  if (/^\d+[.)]\s+\S/m.test(text)) return true;
  if (/^a[.)]\s+\S/m.test(text)) return true;
  if (/^[a-z][.)]\s+\S.*\n[a-z][.)]\s+\S/m.test(text)) return true;
  if (/\*\*[^*\n]+\*\*/.test(text)) return true;
  if (/\[[^\]]+\]\(https?:\/\/[^)\s]+\)/.test(text)) return true;
  if (/^\$\$/m.test(text)) return true;
  if (findInlineMathInput(text) !== null) return true;
  return false;
}

function sanitizeParsedNodes(nodes: readonly MarkdownNodeJson[]): JSONContent[] {
  const out: JSONContent[] = [];
  for (const node of nodes) {
    // Strip frontmatter and unbacked local markdown images when pasting into a note block.
    if (node.type === 'frontmatter' || node.type === 'image') continue;
    const copy: JSONContent = { type: node.type };
    if (node.attrs !== undefined) {
      const attrs = { ...node.attrs };
      if (node.type === 'heading' && typeof attrs['level'] === 'number') {
        attrs['level'] = Math.min(3, Math.max(1, attrs['level']));
      }
      copy.attrs = attrs;
    }
    if (node.text !== undefined) copy.text = node.text;
    if (node.marks !== undefined) {
      copy.marks = node.marks.map((m) =>
        m.attrs === undefined ? { type: m.type } : { type: m.type, attrs: { ...m.attrs } },
      );
    }
    if (node.content !== undefined) {
      copy.content = sanitizeParsedNodes(node.content);
    }
    out.push(copy);
  }
  return out;
}

export const ObsidianTyping = Extension.create({
  name: 'obsidianTyping',

  addProseMirrorPlugins() {
    const editor = this.editor;

    return [
      new Plugin({
        key: obsidianTypingKey,
        props: {
          handleTextInput(view, from, to, text) {
            if (!editor.isEditable || text.length !== 1) return false;
            if (editor.isActive('codeBlock')) return false;
            const { state } = view;
            const { selection } = state;
            if (selection instanceof NodeSelection) return false;

            // 1. Wrap a non-empty text selection.
            if (from !== to) {
              if (text === '$') {
                const selected = state.doc.textBetween(from, to, ' ').trim();
                const inlineMath = state.schema.nodes['inlineMath'];
                if (inlineMath !== undefined && selected.length > 0 && !selected.includes('\n')) {
                  const node = inlineMath.create({ latex: selected });
                  const tr = state.tr.replaceRangeWith(from, to, node);
                  const after = Math.min(from + node.nodeSize, tr.doc.content.size);
                  tr.setSelection(TextSelection.near(tr.doc.resolve(after), 1));
                  view.dispatch(tr.scrollIntoView());
                  return true;
                }
              }
              if (text === '`') {
                editor.chain().toggleCode().run();
                return true;
              }
              const closing = AUTO_PAIR_OPEN[text];
              if (closing !== undefined) {
                const tr = state.tr;
                tr.insertText(closing, to);
                tr.insertText(text, from);
                tr.setSelection(TextSelection.create(tr.doc, from + 1, to + 1));
                view.dispatch(tr.scrollIntoView());
                return true;
              }
              return false;
            }

            // 2. Collapsed caret: overtype an existing closing delimiter.
            const $from = state.doc.resolve(from);
            const afterChar =
              $from.parentOffset < $from.parent.content.size
                ? state.doc.textBetween(from, from + 1)
                : '';

            if (AUTO_PAIR_CLOSE.has(text) && afterChar === text) {
              const tr = state.tr.setSelection(TextSelection.create(state.doc, from + 1));
              view.dispatch(tr);
              return true;
            }

            // 3. Collapsed caret: auto-pair opening delimiter when followed by
            // whitespace, end of block, or closing punctuation.
            const closing = AUTO_PAIR_OPEN[text];
            if (closing !== undefined && AUTO_PAIR_NEXT_ALLOWED.test(afterChar)) {
              // Avoid auto-pairing `"` immediately after a word char (Unicode-aware,
              // e.g. Italian `città"` or `perché"`).
              if (text === '"' && $from.parentOffset > 0) {
                const beforeChar = state.doc.textBetween(from - 1, from);
                if (/[\p{L}\p{N}_]/u.test(beforeChar)) return false;
              }
              const tr = state.tr.insertText(`${text}${closing}`, from, to);
              tr.setSelection(TextSelection.create(tr.doc, from + 1));
              view.dispatch(tr.scrollIntoView());
              return true;
            }

            return false;
          },

          handleKeyDown(view, event) {
            if (!editor.isEditable || event.key !== 'Backspace') return false;
            if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return false;
            if (editor.isActive('codeBlock')) return false;
            const { state } = view;
            const { selection } = state;
            if (!selection.empty || selection instanceof NodeSelection) return false;
            const { $from } = selection;
            if ($from.parentOffset === 0 || $from.parentOffset >= $from.parent.content.size) {
              return false;
            }
            const before = state.doc.textBetween(selection.from - 1, selection.from);
            const after = state.doc.textBetween(selection.from, selection.from + 1);
            if (AUTO_PAIR_OPEN[before] === after) {
              view.dispatch(state.tr.delete(selection.from - 1, selection.from + 1));
              return true;
            }
            return false;
          },

          handlePaste(view, event) {
            if (!view.editable || editor.isActive('codeBlock')) return false;
            const data = event.clipboardData;
            if (data === null) return false;
            const plain = data.getData('text/plain');
            if (plain.length === 0) return false;

            const { selection } = view.state;
            // 1. Pasting a URL onto selected text turns it into a link.
            if (!selection.empty && !(selection instanceof NodeSelection)) {
              const url = isPasteableUrl(plain);
              if (url !== null) {
                event.preventDefault();
                editor.chain().setLink({ href: url }).run();
                return true;
              }
            }

            // 2. Smart Markdown paste (outside tables), including editors like
            // Obsidian Live Preview that wrap raw Markdown in `<pre>`/`<div>` HTML.
            if (editor.isActive('table')) return false;
            const html = data.getData('text/html');
            if (!shouldPreferMarkdownOverHtml(html)) return false;
            if (!looksLikeRichMarkdown(plain)) return false;

            const parsed = parseMarkdown(dedentMarkdownPaste(plain));
            const nodes = sanitizeParsedNodes(parsed.content);
            if (nodes.length === 0) return false;
            event.preventDefault();
            // Pasting a single inline-Markdown paragraph (e.g. `**bold**` or
            // `[docs](https://...)`) mid-sentence should insert inline instead
            // of splitting the current paragraph into three.
            if (
              nodes.length === 1 &&
              nodes[0]!.type === 'paragraph' &&
              Array.isArray(nodes[0]!.content) &&
              selection.$from.parent.isTextblock &&
              selection.$from.parent.content.size > 0
            ) {
              editor.commands.insertContent(nodes[0]!.content);
              return true;
            }
            editor.commands.insertContent(nodes);
            return true;
          },
        },
      }),
    ];
  },
});
