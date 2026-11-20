import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const rendererRoot = resolve(import.meta.dirname, '../src/renderer/src');

/**
 * The renderer stylesheet as one string.
 *
 * `styles.css` is an ordered manifest of per-surface partials after R-03. CSS
 * guard tests still assert selector blocks and token usage across the whole
 * renderer, so they read the manifest and concatenate its imports in order.
 */
export function readRendererStyles(): string {
  const manifest = readFileSync(resolve(rendererRoot, 'styles.css'), 'utf8');
  const parts = [...manifest.matchAll(/@import\s+["']\.\/styles\/([^"']+)["'];?/g)].map(
    (match) => match[1] as string,
  );
  return parts
    .map((part) => readFileSync(resolve(rendererRoot, 'styles', part), 'utf8'))
    .join('\n');
}

export const rendererStyles = readRendererStyles();
