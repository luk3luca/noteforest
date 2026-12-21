import { describe, expect, it } from 'vitest';
import {
  ariaKeyshortcuts,
  display,
  matches,
  shortcutHint,
  shortcutsForList,
  type KeyEventLike,
} from '../src/shared/shortcuts';

function keyEvent(overrides: Partial<KeyEventLike> & { key: string }): KeyEventLike {
  return {
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    ...overrides,
  };
}

describe('cross-platform Windows shortcuts', () => {
  it('formats Windows display labels with Ctrl/Alt/Shift instead of macOS glyphs', () => {
    expect(shortcutHint('save', 'mac')).toBe('⌘S');
    expect(shortcutHint('save', 'win')).toBe('Ctrl+S');
    expect(shortcutHint('redo', 'mac')).toBe('⇧⌘Z');
    expect(shortcutHint('redo', 'win')).toBe('Ctrl+Shift+Z / Ctrl+Y');
    expect(shortcutHint('add-child', 'win')).toBe('Ctrl+Enter');
    expect(shortcutHint('add-sibling', 'win')).toBe('Alt+Enter');
    expect(display({ key: 'k', mod: true }, 'win')).toBe('Ctrl+K');
  });

  it('matches ctrlKey for mod shortcuts on Windows, including macOS ctrl:false chords', () => {
    // `toggle-mode` (⌘E) and `page-previous`/`page-next` (⌘↑/⌘↓) have `ctrl: false` on macOS
    // so they don't collide with macOS Control+E / Control+Arrow. On Windows they must match Ctrl.
    const ctrlE = keyEvent({ key: 'e', ctrlKey: true });
    expect(matches(ctrlE, 'toggle-mode', 'mac')).toBe(false);
    expect(matches(ctrlE, 'toggle-mode', 'win')).toBe(true);

    const ctrlUp = keyEvent({ key: 'ArrowUp', ctrlKey: true });
    expect(matches(ctrlUp, 'page-previous', 'mac')).toBe(false);
    expect(matches(ctrlUp, 'page-previous', 'win')).toBe(true);

    // Windows key (metaKey) must not trigger mod shortcuts on Windows.
    const winS = keyEvent({ key: 's', metaKey: true });
    expect(matches(winS, 'save', 'win')).toBe(false);
    expect(matches(keyEvent({ key: 's', ctrlKey: true }), 'save', 'win')).toBe(true);

    // Ctrl+Y triggers Redo on Windows but does not hijack macOS Control+Y.
    const ctrlY = keyEvent({ key: 'y', ctrlKey: true });
    expect(matches(ctrlY, 'redo', 'win')).toBe(true);
    expect(matches(ctrlY, 'redo', 'mac')).toBe(false);
  });

  it('produces Windows labels in Settings list and aria-keyshortcuts', () => {
    const winGroups = shortcutsForList('win');
    const allKeys = winGroups.flatMap((g) => g.rows.map((r) => r.keys)).join(' ');
    expect(allKeys).toContain('Ctrl+S');
    expect(allKeys).not.toContain('⌘');
    expect(ariaKeyshortcuts(['save', 'redo'], 'win')).toBe('Control+S Control+Shift+Z Control+Y');
    expect(ariaKeyshortcuts(['save', 'redo'], 'mac')).toBe('Meta+S Shift+Meta+Z');
  });
});
