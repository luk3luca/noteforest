/**
 * Apply the shell appearance contract (R3, B2).
 *
 * The theme is a data attribute on the root (`html[data-theme]`) and so is the
 * resolved code theme (`html[data-code-theme]`); the accent scale plus UI
 * fonts/scale are root custom properties from the registry. This is the only
 * writer of those values: no component declares a color.
 *
 * `system` resolves against `prefers-color-scheme`; the caller re-applies on a
 * media change. Page and print never read `--ui-*`; only `--mono-font` (the code
 * font) reaches the paper, and the code theme never does.
 */

import {
  DEFAULT_APPEARANCE,
  appearanceCssVariables,
  normalizeAppearance,
  resolveTheme,
  type AppearanceSettings,
  type ResolvedTheme,
} from '@noteforest/layout';
import { resolveCodeTheme } from './code-themes';

export interface AppearanceTarget {
  style: {
    setProperty(name: string, value: string): void;
  };
  dataset: Record<string, string | undefined>;
}

export interface AppearanceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface CachedAppearanceSnapshot {
  theme: ResolvedTheme;
  codeTheme: string;
  cssVars: Record<string, string>;
}

export const APPEARANCE_CACHE_KEY = 'noteforest:appearance-cache';

export const DARK_MEDIA_QUERY = '(prefers-color-scheme: dark)';

export function prefersDarkNow(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return true;
  }
  return window.matchMedia(DARK_MEDIA_QUERY).matches;
}

/**
 * Write one appearance to the root. Returns the resolved theme so callers can
 * mirror it (`color-scheme`, toast theme) without reading it back.
 *
 * The root gets two attributes: `data-theme` (the shell) and `data-code-theme`
 * (the resolved code theme, `auto` included). They are written in one call so
 * the first paint already has the right code palette, and the stylesheet blocks
 * are the only rendering of the registry values.
 */
export function applyAppearance(
  appearance: AppearanceSettings,
  options: { prefersDark: boolean; target?: AppearanceTarget },
): ResolvedTheme {
  const normalized = normalizeAppearance(appearance);
  const resolved = resolveTheme(normalized.theme, options.prefersDark);
  const target = options.target ?? document.documentElement;
  target.dataset['theme'] = resolved;
  target.dataset['codeTheme'] = resolveCodeTheme(normalized.codeTheme, resolved).id;
  for (const [name, value] of Object.entries(
    appearanceCssVariables(normalized, resolved),
  )) {
    target.style.setProperty(name, value);
  }
  return resolved;
}

function defaultAppearanceStorage(): AppearanceStorage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function cacheAppearance(
  snapshot: CachedAppearanceSnapshot,
  storage: AppearanceStorage | null = defaultAppearanceStorage(),
): void {
  if (storage === null) return;
  try {
    storage.setItem(APPEARANCE_CACHE_KEY, JSON.stringify(snapshot));
  } catch {
    // Restricted storage contexts simply skip the startup cache.
  }
}

export function readCachedAppearance(
  storage: AppearanceStorage | null = defaultAppearanceStorage(),
): CachedAppearanceSnapshot | null {
  if (storage === null) return null;
  try {
    const raw = storage.getItem(APPEARANCE_CACHE_KEY);
    if (raw === null || raw.length === 0) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    const record = parsed as Record<string, unknown>;
    const theme = record['theme'];
    const codeTheme = record['codeTheme'];
    const rawVars = record['cssVars'];
    if (theme !== 'light' && theme !== 'dark') return null;
    if (typeof codeTheme !== 'string' || codeTheme.length === 0) return null;
    if (typeof rawVars !== 'object' || rawVars === null || Array.isArray(rawVars)) {
      return null;
    }
    const cssVars: Record<string, string> = {};
    for (const [key, value] of Object.entries(rawVars as Record<string, unknown>)) {
      if (key.startsWith('--') && typeof value === 'string') {
        cssVars[key] = value;
      }
    }
    return { theme, codeTheme, cssVars };
  } catch {
    return null;
  }
}

/**
 * Synchronously apply the last cached appearance before the first React paint.
 * Falls back to `DEFAULT_APPEARANCE` when no valid cache entry exists; every
 * baseline custom property is populated first so a partial cache never leaves
 * a variable undefined.
 */
export function applyCachedAppearance(options: {
  prefersDark: boolean;
  target?: AppearanceTarget;
  storage?: AppearanceStorage | null;
}): ResolvedTheme {
  const target = options.target ?? document.documentElement;
  const fallbackTheme = applyAppearance(DEFAULT_APPEARANCE, {
    prefersDark: options.prefersDark,
    target,
  });
  const cached = readCachedAppearance(options.storage);
  if (cached === null) return fallbackTheme;
  target.dataset['theme'] = cached.theme;
  target.dataset['codeTheme'] = cached.codeTheme;
  for (const [name, value] of Object.entries(cached.cssVars)) {
    target.style.setProperty(name, value);
  }
  return cached.theme;
}
