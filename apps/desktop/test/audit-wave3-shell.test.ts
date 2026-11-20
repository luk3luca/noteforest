import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { DialogState } from '../src/renderer/src/state/shell';
import type { DocumentRuntime } from '../src/renderer/src/state/runtime';
import { resolveDialogRuntime } from '../src/renderer/src/shell/dialog-target';

/**
 * Wave 3 audit regressions for shell surfaces.
 *
 * - H-26: dialogs resolve the runtime they actually target, and a missing
 *   target auto-closes instead of keeping the global command channel blocked.
 * - H-29: the Outline renders and commits the inline block rename field.
 * - M-19: the palette gate runs before subscriptions, and the window-state
 *   effect follows the tab kind/path it paints.
 */

const rendererSrc = resolve(import.meta.dirname, '../src/renderer/src');

function read(relative: string): string {
  if (relative === 'shell/Sidebar.tsx') {
    return [
      'shell/Sidebar.tsx',
      'shell/LibrarySection.tsx',
      'shell/OutlineSection.tsx',
      'shell/sidebar-parts.tsx',
    ]
      .map((name) => readFileSync(resolve(rendererSrc, name), 'utf8'))
      .join('\n');
  }
  return readFileSync(resolve(rendererSrc, relative), 'utf8');
}

function fakeRuntime(packagePath: string): DocumentRuntime {
  return {
    packagePath,
    document: { id: `doc-${packagePath}`, title: packagePath, revision: 1 },
  } as unknown as DocumentRuntime;
}

const active = fakeRuntime('/notes/open-note');
const background = fakeRuntime('/notes/background-note');

function lookup(packagePath: string): DocumentRuntime | null {
  return packagePath === background.packagePath ? background : null;
}

describe('H-26 dialog runtime target', () => {
  it('treats app-level and renderer-only dialogs as needing no document', () => {
    const dialogs: DialogState[] = [
      { kind: 'settings' },
      { kind: 'details', value: 'line' },
      { kind: 'new-library' },
      { kind: 'new-folder', parentPath: '/notes' },
      { kind: 'rename-folder', path: '/notes', name: 'Notes' },
      { kind: 'move-vault-entry', path: '/notes/a', name: 'a', entryKind: 'note' },
      { kind: 'markdown-close', path: '/notes/a.md' },
      { kind: 'markdown-conflict', path: '/notes/a.md' },
      { kind: 'close-tab', packagePath: '/notes/open-note' },
    ];
    for (const dialog of dialogs) {
      expect(resolveDialogRuntime(dialog, null, lookup)).toEqual({
        status: 'none',
        runtime: null,
        packagePath: null,
      });
    }
  });

  it('resolves a path-scoped dialog against its own package, not the active tab', () => {
    const dialogs: DialogState[] = [
      { kind: 'unused-images', packagePath: background.packagePath, assetIds: ['asset-1'] },
      { kind: 'reload-from-disk', packagePath: background.packagePath },
      { kind: 'overwrite-external', packagePath: background.packagePath },
      { kind: 'restore-backup', packagePath: background.packagePath },
    ];
    for (const dialog of dialogs) {
      const resolved = resolveDialogRuntime(dialog, active, lookup);
      expect(resolved.status).toBe('ready');
      expect(resolved.runtime).toBe(background);
      expect(resolved.packagePath).toBe(background.packagePath);
    }
  });

  it('marks a path-scoped dialog missing when its runtime is gone', () => {
    const resolved = resolveDialogRuntime(
      { kind: 'reload-from-disk', packagePath: '/notes/closed-note' },
      active,
      lookup,
    );
    expect(resolved).toEqual({
      status: 'missing',
      runtime: null,
      packagePath: '/notes/closed-note',
    });
  });

  it('auto-closes Health without an active document and shows the frame elsewhere', () => {
    expect(
      resolveDialogRuntime({ kind: 'health-issue', rowId: 'row-1' }, null, lookup),
    ).toEqual({ status: 'missing', runtime: null, packagePath: null });
    expect(resolveDialogRuntime({ kind: 'move', blockId: 'a' }, null, lookup)).toEqual({
      status: 'no-note',
      runtime: null,
      packagePath: null,
    });
    expect(resolveDialogRuntime({ kind: 'move', blockId: 'a' }, active, lookup)).toEqual({
      status: 'ready',
      runtime: active,
      packagePath: active.packagePath,
    });
  });

  it('reads the tab list for close-tab, so it works with no runtime at all', () => {
    const dialogsSource = read('shell/Dialogs.tsx');
    const closeTabIndex = dialogsSource.indexOf("if (dialog.kind === 'close-tab')");
    const noNoteIndex = dialogsSource.indexOf('title="No note open"');
    expect(closeTabIndex).toBeGreaterThan(0);
    expect(noNoteIndex).toBeGreaterThan(closeTabIndex);
    // Every dialog that cannot render closes itself through an effect.
    expect(dialogsSource).toContain('function AutoCloseDialog');
    expect(dialogsSource).toContain('<AutoCloseDialog onClose={close} />');
    expect(dialogsSource).not.toMatch(/if \(runtime === null\) return null;/);
    expect(dialogsSource).not.toMatch(/return null;\s*\n\s*}\s*\n\s*if \(dialog\.kind === 'unused-images'/);
  });
});

describe('H-29 Outline block rename', () => {
  it('threads one rename field through chapter and block rows', () => {
    const source = read('shell/Sidebar.tsx');
    expect(source).toContain('interface RenameControls');
    expect(source).toContain('function InlineRenameInput');
    expect(source).toContain('rename: RenameControls;');
    // The block row renders the field when its own target is current.
    expect(source).toContain("rename.renaming?.kind === 'block' && rename.renaming.id === node.id");
    expect(source).toContain('ariaLabel={anchor === undefined ? \'Block label\' : \'Anchored block label\'}');
    // TopicSection owns the state and commits through the same path as chapters.
    expect(source).toContain('const rename: RenameControls = { renaming, setRenaming, commitRename };');
    expect(source).toContain('rename={rename}');
    expect(source).toContain('onCommit={rename.commitRename}');
  });
});

describe('M-19.5 command palette gate', () => {
  const source = read('shell/CommandPalette.tsx');

  it('returns before subscribing to the runtime or flattening blocks', () => {
    const gate = source.slice(
      source.indexOf('export function CommandPalette'),
      source.indexOf('function CommandPaletteModal'),
    );
    expect(gate).toContain('if (!open) return null;');
    expect(gate).toContain('return <CommandPaletteModal />;');
    expect(gate).not.toContain('useRuntime');
    expect(gate).not.toContain('flattenBlocks');
    // The modal still owns the subscriptions and the block list.
    const modal = source.slice(source.indexOf('function CommandPaletteModal'));
    expect(modal).toContain('useRuntime(activeTab)');
    expect(modal).toContain('flattenBlocks(runtime.document)');
  });
});

describe('M-19.2 window state follows the active tab', () => {
  it('depends on the tab kind and path it paints into the native title', () => {
    const appSource = read('App.tsx');
    const setWindowState = appSource.indexOf('window.noteforest.setWindowState');
    expect(setWindowState).toBeGreaterThan(0);
    const effect = appSource.slice(setWindowState, appSource.indexOf(']);', setWindowState));
    expect(effect).toContain('activeTabInfo?.kind');
    expect(effect).toMatch(
      /activeTabInfo\?\.kind,\s*activeTabInfo\?\.packagePath,/,
    );
  });
});
