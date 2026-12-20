/**
 * Main-process BrowserWindow theme palette helper.
 *
 * Kept free of Electron imports so the startup theme resolution logic can be
 * unit-tested directly in Node.
 */

import {
  isAppearanceTheme,
  resolveTheme,
  type AppearanceTheme,
  type ResolvedTheme,
} from '@noteforest/layout';

export interface WindowTitleBarOverlay {
  color: string;
  symbolColor: string;
  height: number;
}

export interface WindowThemePalette {
  theme: ResolvedTheme;
  backgroundColor: string;
  titleBarOverlay: WindowTitleBarOverlay;
}

const DARK_WINDOW_THEME: WindowThemePalette = Object.freeze({
  theme: 'dark',
  backgroundColor: '#111316',
  titleBarOverlay: Object.freeze({
    color: '#0d0e11',
    symbolColor: '#aeb4bd',
    height: 30,
  }),
});

const LIGHT_WINDOW_THEME: WindowThemePalette = Object.freeze({
  theme: 'light',
  backgroundColor: '#f5f6f8',
  titleBarOverlay: Object.freeze({
    color: '#f5f6f8',
    symbolColor: '#3d424b',
    height: 30,
  }),
});

/**
 * Resolve the initial BrowserWindow background and Windows title-bar overlay
 * colors from the stored appearance theme and current OS dark-mode flag.
 */
export function resolveWindowTheme(
  theme: AppearanceTheme | string | null | undefined,
  systemPrefersDark: boolean,
): WindowThemePalette {
  const normalized: AppearanceTheme = isAppearanceTheme(theme) ? theme : 'dark';
  const resolved = resolveTheme(normalized, systemPrefersDark);
  return resolved === 'light' ? LIGHT_WINDOW_THEME : DARK_WINDOW_THEME;
}
