/**
 * Shared bounded KaTeX HTML cache for formula node views and static block
 * content. Keeps repeated formula renders across Continuous blocks O(1).
 */

import katex from 'katex';

const KATEX_HTML_CACHE_LIMIT = 2000;
const katexHtmlCache = new Map<string, string>();

/**
 * Render LaTeX to a KaTeX HTML string, caching up to 2,000 entries.
 * Returns `''` for blank input and `null` only if KaTeX throws unexpectedly.
 */
export function renderKatexToHtml(latex: string, block: boolean): string | null {
  if (latex.trim().length === 0) return '';
  const key = `${block ? 'B' : 'I'}:${latex}`;
  let html = katexHtmlCache.get(key);
  if (html === undefined) {
    try {
      html = katex.renderToString(latex, {
        displayMode: block,
        throwOnError: false,
        output: 'html',
        strict: 'ignore',
        trust: false,
      });
    } catch {
      return null;
    }
    if (katexHtmlCache.size >= KATEX_HTML_CACHE_LIMIT) {
      const oldest = katexHtmlCache.keys().next().value;
      if (oldest !== undefined) katexHtmlCache.delete(oldest);
    }
    katexHtmlCache.set(key, html);
  }
  return html;
}

/** Render LaTeX into a DOM element using the shared bounded KaTeX cache. */
export function renderKatexInto(element: HTMLElement, latex: string, block: boolean): void {
  if (latex.trim().length === 0) {
    element.replaceChildren();
    return;
  }
  const html = renderKatexToHtml(latex, block);
  if (html === null) {
    element.textContent = latex;
    return;
  }
  element.innerHTML = html;
}
