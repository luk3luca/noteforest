import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createDocument, type Document } from '@noteforest/core';
import type { DerivedPage, PageFragment } from '@noteforest/layout';
import type { OpenDocumentSnapshot } from '../src/shared/api';
import { getRuntime, registerRuntime, removeRuntime } from '../src/renderer/src/state/registry';
import { useShell } from '../src/renderer/src/state/shell';
import {
  pageEditBlockId,
  pageEditHasUncommittedText,
  registerPageEdit,
} from '../src/renderer/src/page/page-edit-state';
import {
  pageModelIdentityKey,
  pageModelRunKey,
} from '../src/renderer/src/page/usePageModel';
import { locatePageEditFragment } from '../src/renderer/src/page/edit-location';
import { reusablePrintPageModel } from '../src/renderer/src/page/print-model-reuse';
import type { PrintPageModelSnapshot } from '../src/renderer/src/page/print-model-registry';
import { goToActivePage } from '../src/renderer/src/actions';

/**
 * Wave 3 audit regressions for the Page surface.
 *
 * - H-25: the page-model run key carries the document identity, so two open
 *   notes at the same revision never share a completed run.
 * - H-30: the Page Edit overlay derives its fragment from the current model
 *   instead of a frozen click box.
 * - M-19: the sidebar Breaks list reuses the Page Read model when it matches,
 *   and a page jump reports whether it moved.
 */

const packageA = '/tmp/noteforest-test/library/page-a';
const packageB = '/tmp/noteforest-test/library/page-b';
const rendererSrc = resolve(import.meta.dirname, '../src/renderer/src');

function readSource(relative: string): string {
  return readFileSync(resolve(rendererSrc, relative), 'utf8');
}

function documentFixture(id: string, title: string): Document {
  const document = createDocument({ id, title, chapterId: 'chapter-1', chapterTitle: 'One' });
  document.blocks['a'] = {
    id: 'a',
    label: 'Alpha',
    content: {
      type: 'doc',
      children: [{ type: 'paragraph', children: [{ type: 'text', text: 'Alpha' }] }],
    },
  };
  document.chapters[0]!.topLevelBlockIds = ['a'];
  return document;
}

function snapshot(packagePath: string, document: Document): OpenDocumentSnapshot {
  return {
    packagePath,
    document,
    status: 'editable',
    assetAvailability: [],
    errors: [],
    warnings: [],
  };
}

function runtimeFor(documentId: string, title: string): {
  packagePath: string;
  document: Document;
} {
  const document = documentFixture(documentId, title);
  return { packagePath: packageA, document };
}

function fragment(blockId: string, y: number): PageFragment {
  return {
    blockId,
    role: 'top-level',
    depth: 0,
    startSegment: 0,
    endSegment: 2,
    isFirst: true,
    isLast: true,
    page: { x: 0, y, width: 300, height: 80 },
  } as unknown as PageFragment;
}

function page(pageNumber: number, fragments: PageFragment[]): DerivedPage {
  return { pageNumber, fragments, continuationIn: [], continuationOut: [], overflow: false } as unknown as DerivedPage;
}

function openRuntime(): string {
  const packagePath = packageA;
  const document = documentFixture('doc-a', 'Page audit A');
  registerRuntime(snapshot(packagePath, document), undefined, undefined);
  useShell.getState().setTabs(
    [{ packagePath, tabKey: `${document.id}:${packagePath}`, title: document.title }],
    packagePath,
  );
  return packagePath;
}

afterEach(() => {
  for (const runtime of [packageA, packageB]) removeRuntime(runtime);
  useShell.getState().setTabs([], null);
  useShell.getState().closeDialog();
  vi.unstubAllGlobals();
});

describe('H-25 page-model identity key', () => {
  it('includes the package path and the canonical document id', () => {
    const first = runtimeFor('doc-a', 'Note A');
    const second = runtimeFor('doc-b', 'Note B');
    expect(pageModelIdentityKey(first)).toBe(`${packageA}:doc-a`);
    expect(pageModelIdentityKey(second)).toBe(`${packageA}:doc-b`);
  });

  it('never shares a completed run between two notes at the same revision and settings', () => {
    const first = pageModelRunKey({
      runtime: runtimeFor('doc-a', 'Note A'),
      revision: 7,
      reloadToken: 0,
      settingsFingerprint: 'same',
    });
    const second = pageModelRunKey({
      runtime: runtimeFor('doc-b', 'Note B'),
      revision: 7,
      reloadToken: 0,
      settingsFingerprint: 'same',
    });
    expect(first).not.toBe(second);
    expect(first).toContain('doc-a');
    expect(second).toContain('doc-b');
    expect(
      pageModelRunKey({
        runtime: runtimeFor('doc-a', 'Note A'),
        revision: 7,
        reloadToken: 0,
        settingsFingerprint: 'same',
      }),
    ).toBe(first);
  });

  it('serves no pages until the new identity has its own completed run', () => {
    const source = readFileSync(
      resolve(import.meta.dirname, '../src/renderer/src/page/usePageModel.ts'),
      'utf8',
    );
    expect(source).toContain('completed.identity === identity ? completed.model : null');
    expect(source).toContain('identityRef.current = identity;');
    // The sidebar list and the settings preview remount per path as a belt-and-braces guard.
    const breaks = readSource('shell/BreaksSection.tsx');
    expect(breaks).toContain('<BreaksList key={activePath}');
    const preview = readSource('settings/PageSettingsPreview.tsx');
    expect(preview).toContain('key={runtime.packagePath}');
  });
});

describe('H-30 Page Edit fragment derivation', () => {
  const pages = [
    page(1, [fragment('intro', 0)]),
    page(2, [fragment('alpha', 100)]),
    page(3, [fragment('alpha', 300), fragment('beta', 0)]),
  ];

  it('keeps the clicked page fragment while the model is unchanged', () => {
    expect(locatePageEditFragment(pages, 'alpha', 3)).toEqual({
      pageNumber: 3,
      fragment: pages[2]!.fragments[0],
    });
  });

  it('follows a block to its new page after re-pagination', () => {
    expect(locatePageEditFragment(pages, 'beta', 3)?.pageNumber).toBe(3);
    // The user opened beta on page 3; a re-pagination moved it to page 1 below.
    const moved = [page(1, [fragment('beta', 20)]), page(2, [fragment('alpha', 100)])];
    expect(locatePageEditFragment(moved, 'beta', 3)).toEqual({
      pageNumber: 1,
      fragment: moved[0]!.fragments[0],
    });
  });

  it('returns null when the block no longer has a fragment', () => {
    expect(locatePageEditFragment(pages, 'missing', 1)).toBeNull();
    expect(locatePageEditFragment([], 'alpha', 1)).toBeNull();
  });
});

describe('M-19.6 reuse the Page Read model for the Breaks list', () => {
  function snapshotFor(input: {
    packagePath?: string;
    documentId?: string;
    revision?: number;
    fingerprint?: string;
  }): PrintPageModelSnapshot {
    return {
      packagePath: input.packagePath ?? packageA,
      document: { id: input.documentId ?? 'doc-a', revision: input.revision ?? 0 },
      settingsFingerprint: input.fingerprint ?? 'fingerprint',
      pages: [page(1, [fragment('a', 0)])],
      layout: {},
      defects: [],
      manualBreakWarnings: [],
      assetUrls: {},
      failedAssetIds: new Set<string>(),
    } as unknown as PrintPageModelSnapshot;
  }
  const runtime = runtimeFor('doc-a', 'Note A');

  it('reuses a matching run', () => {
    const model = snapshotFor({});
    expect(reusablePrintPageModel(model, packageA, runtime, 'fingerprint')).toBe(model);
  });

  it('rejects a different path, document, revision, or settings', () => {
    const model = snapshotFor({});
    expect(reusablePrintPageModel(model, packageB, runtime, 'fingerprint')).toBeNull();
    expect(
      reusablePrintPageModel(
        snapshotFor({ documentId: 'doc-b' }),
        packageA,
        runtime,
        'fingerprint',
      ),
    ).toBeNull();
    expect(
      reusablePrintPageModel(snapshotFor({ revision: 5 }), packageA, runtime, 'fingerprint'),
    ).toBeNull();
    expect(reusablePrintPageModel(model, packageA, runtime, 'other')).toBeNull();
    expect(reusablePrintPageModel(null, packageA, runtime, 'fingerprint')).toBeNull();
  });
});

describe('M-19.4 page jumps report whether they moved', () => {
  it('resolves false and leaves the page when the Page Edit commit is rejected', async () => {
    const packagePath = openRuntime();
    const unregister = registerPageEdit(packagePath, {
      blockId: 'a',
      commit: async () => false,
    });
    await expect(goToActivePage(3)).resolves.toBe(false);
    expect(useShell.getState().viewByDoc[packagePath]?.currentPage ?? 1).toBe(1);
    unregister();
  });

  it('resolves true and moves once the commit accepts', async () => {
    const packagePath = openRuntime();
    const unregister = registerPageEdit(packagePath, {
      blockId: 'a',
      commit: async () => true,
    });
    await expect(goToActivePage(3)).resolves.toBe(true);
    expect(useShell.getState().viewByDoc[packagePath]?.currentPage).toBe(3);
    unregister();
  });

  it('resolves false with no active document', async () => {
    await expect(goToActivePage(2)).resolves.toBe(false);
  });
});

describe('M-19.3 Page Edit dirty detection', () => {
  it('reports uncommitted overlay text only through the registered handle', () => {
    const packagePath = openRuntime();
    expect(pageEditHasUncommittedText(packagePath)).toBe(false);
    expect(pageEditBlockId(packagePath)).toBeNull();
    const unregister = registerPageEdit(packagePath, {
      blockId: 'a',
      commit: async () => true,
      hasUncommittedText: () => true,
    });
    expect(pageEditBlockId(packagePath)).toBe('a');
    expect(pageEditHasUncommittedText(packagePath)).toBe(true);
    unregister();
    expect(pageEditHasUncommittedText(packagePath)).toBe(false);
  });
});

describe('H-30 Page Edit overlay wiring', () => {
  it('derives the overlay box from the current model and keeps it keyed by block', () => {
    const pageView = readSource('page/PageView.tsx');
    expect(pageView).toContain('locatePageEditFragment(model.pages');
    expect(pageView).toContain('active={active}');
    expect(pageView).toContain('key={editSession.blockId}');
    // Toggling Page Edit off drops the session instead of resurrecting it.
    expect(pageView).toMatch(
      /if \(pageEditing \|\| editSession === null\) return;[\s\S]{0,80}setEditSession\(null\);/,
    );
    expect(pageView).not.toContain('editSession.fragment');
  });

  it('gates the global pointer and commit listeners on the active tab', () => {
    const editor = readSource('page/PageBlockEditor.tsx');
    expect(editor).toContain('active: boolean;');
    const activeGuards = editor.match(/if \(!active\) return undefined;/g) ?? [];
    expect(activeGuards.length).toBeGreaterThanOrEqual(2);
    expect(editor).toContain("document.addEventListener('pointerdown', onPointerDown, true)");
    expect(editor).toContain("window.addEventListener('nf:page-edit-commit', onCommitRequest)");
  });
});
