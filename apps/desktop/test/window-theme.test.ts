import { describe, expect, it } from 'vitest';
import { resolveWindowTheme } from '../src/main/window-theme';

describe('resolveWindowTheme', () => {
  it('returns dark palette for dark theme regardless of OS preference', () => {
    expect(resolveWindowTheme('dark', false)).toEqual({
      theme: 'dark',
      backgroundColor: '#111316',
      titleBarOverlay: {
        color: '#0d0e11',
        symbolColor: '#aeb4bd',
        height: 30,
      },
    });
  });

  it('returns light palette for light theme regardless of OS preference', () => {
    expect(resolveWindowTheme('light', true)).toEqual({
      theme: 'light',
      backgroundColor: '#f5f6f8',
      titleBarOverlay: {
        color: '#f5f6f8',
        symbolColor: '#3d424b',
        height: 30,
      },
    });
  });

  it('resolves system theme using OS dark mode preference', () => {
    expect(resolveWindowTheme('system', false).theme).toBe('light');
    expect(resolveWindowTheme('system', false).backgroundColor).toBe('#f5f6f8');
    expect(resolveWindowTheme('system', true).theme).toBe('dark');
    expect(resolveWindowTheme('system', true).backgroundColor).toBe('#111316');
  });

  it('falls back to dark palette for unknown or missing values', () => {
    expect(resolveWindowTheme(null, false).theme).toBe('dark');
    expect(resolveWindowTheme(undefined, false).theme).toBe('dark');
    expect(resolveWindowTheme('sepia', false).theme).toBe('dark');
  });
});
