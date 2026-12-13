import { describe, expect, it } from 'vitest';
import { canDropVaultEntry } from '../src/renderer/src/shell/LibrarySection';

describe('Library tree drag-and-drop guards', () => {
  it('allows dropping notes and folders into other folders or library root', () => {
    expect(canDropVaultEntry('/lib/note.noteforest', '/lib/Course')).toBe(true);
    expect(canDropVaultEntry('/lib/Course/note.noteforest', '/lib')).toBe(true);
    expect(canDropVaultEntry('/lib/Course/note.noteforest', '/lib/Other')).toBe(true);
    expect(canDropVaultEntry('C:\\lib\\Course\\note.noteforest', 'C:\\lib')).toBe(true);
  });

  it('rejects self-drops, same-parent no-ops, and descendant drops', () => {
    expect(canDropVaultEntry('/lib/Course', '/lib/Course')).toBe(false);
    expect(canDropVaultEntry('/lib/Course/', '/lib/Course')).toBe(false);
    expect(canDropVaultEntry('/lib/Course/note.noteforest', '/lib/Course')).toBe(false);
    expect(canDropVaultEntry('/lib/Course', '/lib/Course/Sub')).toBe(false);
    expect(canDropVaultEntry('C:\\lib\\Course', 'C:\\lib\\Course\\Sub')).toBe(false);
    expect(canDropVaultEntry('', '/lib')).toBe(false);
  });
});
