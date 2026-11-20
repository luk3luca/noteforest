/**
 * Wave 3 audit — renderer state regressions.
 *
 * Covers C-08 (text history redo tail), H-21 (registry subscriptions), H-23
 * (runtime undo guard, structural depth rebase, childCount repair) and M-16
 * (saving phase). The editor double keeps an EditorState and applies
 * dispatched transactions, exactly what commit/reconcile/surgery read; a real
 * ProseMirror view is covered by the UI suite.
 */

import { getSchema, type Editor } from '@tiptap/core';
import {
  closeHistory,
  history,
  redo,
  redoDepth,
  undo,
  undoDepth,
} from '@tiptap/pm/history';
import type { Node as ProseNode } from '@tiptap/pm/model';
import {
  EditorState,
  NodeSelection,
  TextSelection,
  type Transaction,
} from '@tiptap/pm/state';
import {
  createDocument,
  executeCommand,
  type ContentBlock,
  type Document,
  type DocumentCommand,
} from '@noteforest/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEditorExtensions } from '../src/renderer/src/editor/extensions';
import { buildEditorDocument } from '../src/renderer/src/lib/adapter';
import { createSerialQueue } from '../src/renderer/src/lib/serial-queue';
import {
  rememberCopiedImages,
  runImageClipboardRepair,
} from '../src/renderer/src/lib/image-clipboard';
import {
  projectWithEditorBodies,
  replayTextHistory,
  type EditorSurface,
} from '../src/renderer/src/state/editor-projection';
import {
  RuntimeSubscriptionSet,
  runtimeSnapshotTagFor,
} from '../src/renderer/src/state/registry';
import { DocumentRuntime, withBlockLevel } from '../src/renderer/src/state/runtime';
import { SaveCoordinator } from '../src/renderer/src/state/save-coordinator';
import { captureTextHistory } from '../src/renderer/src/state/text-history';
import type {
  ApplyResult,
  OpenDocumentSnapshot,
  SaveResult,
  SaveRequestOptions,
} from '../src/shared/api';

const editorSchema = getSchema(createEditorExtensions());

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function contentBlock(id: string, text: string): ContentBlock {
  return {
    id,
    content: { type: 'doc', children: [{ type: 'paragraph', children: [{ type: 'text', text }] }] },
  };
}

/** A with two direct primary children B and C (C wraps below in replay tests). */
function fixture(): Document {
  return {
    schemaVersion: 2,
    id: 'doc',
    title: 'Wave 3',
    createdAt: '2026-11-20T10:00:00.000Z',
    updatedAt: '2026-11-20T10:00:00.000Z',
    revision: 1,
    chapters: [{ id: 'c1', title: 'One', topLevelBlockIds: ['A'] }],
    blocks: {
      A: contentBlock('A', 'Parent'),
      B: contentBlock('B', 'Short'),
      C: contentBlock('C', 'Long'),
    },
    anchors: {},
    branches: {
      ab: {
        id: 'ab',
        source: { blockId: 'A' },
        targetBlockId: 'B',
        role: 'primary',
        order: 'a',
      },
      ac: {
        id: 'ac',
        source: { blockId: 'A' },
        targetBlockId: 'C',
        role: 'primary',
        order: 'b',
      },
    },
    assets: {},
    annotations: [],
  };
}

function editorState(
  document: Document,
  below: ReadonlySet<string> = new Set(),
): EditorState {
  return EditorState.create({
    doc: editorSchema.nodeFromJSON(buildEditorDocument(document, new Set(), below)),
    plugins: [history()],
  });
}

/** Insert at the end of the first text node inside one block body. */
function endOfBlock(doc: ProseNode, blockId: string): number {
  let position: number | null = null;
  doc.descendants((node, pos) => {
    if (node.type.name !== 'blockBody' || node.attrs['blockId'] !== blockId) return true;
    node.descendants((child, childPos) => {
      if (position !== null) return false;
      if (child.isText) {
        position = pos + 1 + childPos + child.nodeSize;
        return false;
      }
      return true;
    });
    // An empty block body has no text node: its first paragraph still starts
    // at body position + 2, and its content at +3.
    if (position === null) position = pos + 3;
    return false;
  });
  if (position === null) throw new Error(`No text in block ${blockId}`);
  return position;
}

function applyText(
  state: EditorState,
  blockId: string,
  text: string,
  close = true,
): EditorState {
  const transaction = state.tr.insertText(text, endOfBlock(state.doc, blockId));
  if (close) closeHistory(transaction);
  return state.apply(transaction);
}

function applyHistory(
  state: EditorState,
  command: typeof undo,
): EditorState {
  let next = state;
  command(next, (transaction) => {
    next = next.apply(transaction);
  });
  return next;
}

function surfaceFor(state: EditorState): {
  surface: EditorSurface;
  current: () => EditorState;
} {
  let current = state;
  return {
    surface: {
      state: () => current,
      dispatch: (transaction: Transaction) => {
        current = current.apply(transaction);
      },
    },
    current: () => current,
  };
}

/**
 * Minimal TipTap editor double. Only the members runtime commit, reconcile,
 * surgery and focus read are implemented; `chain()` really applies the
 * selection so focus restoration is observable.
 */
class StateEditor {
  state: EditorState;

  destroyed = false;

  readonly transactions: Transaction[] = [];

  readonly view: {
    dispatch(transaction: Transaction): void;
    dom: { querySelectorAll(selector: string): never[] };
  };

  constructor(state: EditorState) {
    this.state = state;
    this.view = {
      dispatch: (transaction) => {
        if (this.destroyed) throw new Error('dispatch after destroy');
        this.transactions.push(transaction);
        this.state = this.state.apply(transaction);
      },
      dom: { querySelectorAll: () => [] },
    };
  }

  get schema(): EditorState['schema'] {
    return this.state.schema;
  }

  get isFocused(): boolean {
    return false;
  }

  get isDestroyed(): boolean {
    return this.destroyed;
  }

  chain(): {
    focus(): unknown;
    setTextSelection(position: number): unknown;
    setNodeSelection(position: number): unknown;
    scrollIntoView(): unknown;
    run(): boolean;
  } {
    const editor = this;
    let pending: ((transaction: Transaction) => void) | null = null;
    const chain = {
      focus: () => chain,
      setTextSelection: (position: number) => {
        pending = (transaction) => {
          transaction.setSelection(TextSelection.create(transaction.doc, position));
        };
        return chain;
      },
      setNodeSelection: (position: number) => {
        pending = (transaction) => {
          transaction.setSelection(NodeSelection.create(transaction.doc, position));
        };
        return chain;
      },
      scrollIntoView: () => chain,
      run: () => {
        if (pending !== null) {
          const transaction = editor.state.tr;
          pending(transaction);
          editor.state = editor.state.apply(transaction);
          pending = null;
        }
        return true;
      },
    };
    return chain;
  }
}

function attach(runtime: DocumentRuntime, state: EditorState): StateEditor {
  const editor = new StateEditor(state);
  runtime.attachEditor(editor as unknown as Editor);
  return editor;
}

interface StubOptions {
  failWhen?: (command: DocumentCommand) => boolean;
}

function stubBridge(
  document: Document,
  options: StubOptions = {},
): { applied: DocumentCommand[]; current: () => Document } {
  let current = document;
  const applied: DocumentCommand[] = [];
  vi.stubGlobal('window', {
    noteforest: {
      apply: async (_packagePath: string, command: DocumentCommand): Promise<ApplyResult> => {
        applied.push(command);
        if (options.failWhen?.(command) === true) {
          return { ok: false, message: 'simulated command failure', code: 'unknown' };
        }
        const result = executeCommand(current, command);
        if (!result.ok) return { ok: false, message: result.message, code: result.code };
        current = result.document;
        return {
          ok: true,
          document: current,
          revision: result.revision,
          created: result.created,
          inverse: result.inverse,
        };
      },
      save: async (): Promise<SaveResult> => ({
        ok: true,
        changed: true,
        revision: current.revision,
      }),
    },
  });
  return { applied, current: () => current };
}

function snapshot(document: Document, status: OpenDocumentSnapshot['status'] = 'editable'): OpenDocumentSnapshot {
  return {
    packagePath: '/tmp/noteforest-test/library/wave3',
    document,
    status,
    errors: [],
    warnings: [],
  };
}

/** createDocument + one top-level block, the runtime undo fixture. */
function baseDocument(): { document: Document } {
  const created = createDocument({
    title: 'Wave 3',
    chapterId: 'chapter-one',
    chapterTitle: 'One',
  });
  const first = executeCommand(created, {
    type: 'block.create',
    blockId: 'first',
    placement: { kind: 'top-level', chapterId: 'chapter-one' },
  });
  if (!first.ok) throw new Error(first.message);
  return { document: first.document };
}

// ---------------------------------------------------------------------------
// C-08 — text history capture keeps the redo tail redoable
// ---------------------------------------------------------------------------

describe('C-08 text history capture', () => {
  it('caps the forward replay at the current state and records the redo tail', () => {
    const document = fixture();
    const state = applyText(
      applyText(editorState(document), 'B', ' one'),
      'C',
      ' two',
    );
    expect(undoDepth(state)).toBe(2);

    const undone = applyHistory(state, undo);
    expect(undoDepth(undone)).toBe(1);
    expect(redoDepth(undone)).toBe(1);

    const captured = captureTextHistory(undone);
    expect(captured.undoCount).toBe(1);
    expect(captured.redoCount).toBe(1);
    // `final` is the document the user is looking at, not the tip of history.
    expect(captured.final.eq(undone.doc)).toBe(true);
    expect(captured.final.textContent).toContain('Short one');
    expect(captured.final.textContent).not.toContain('Long two');
    // The redo event is still captured for the replay.
    expect(captured.events).toHaveLength(2);
    expect(captured.events[1]?.after.textContent).toContain('Long two');
  });

  it('replays a placement rebuild with both undo and redo intact', () => {
    const document = fixture();
    const state = applyText(
      applyText(editorState(document), 'B', ' one'),
      'C',
      ' two',
    );
    const undone = applyHistory(state, undo);
    const below = new Set(['C']);
    const expected = projectWithEditorBodies(
      document,
      new Set(),
      below,
      undone.doc,
    );
    const harness = surfaceFor(undone);

    replayTextHistory(
      harness.surface,
      (editorDocument) =>
        projectWithEditorBodies(document, new Set(), below, editorDocument),
      expected,
    );

    const rebuilt = harness.current();
    // The rebuild lands on the current document, not past it.
    expect(rebuilt.doc.textContent).toContain('Short one');
    expect(rebuilt.doc.textContent).not.toContain('Long two');
    expect(undoDepth(rebuilt)).toBe(1);
    expect(redoDepth(rebuilt)).toBe(1);

    // Undo still reaches the baseline; redo restores the second edit.
    const baseline = applyHistory(rebuilt, undo);
    expect(baseline.doc.textContent).not.toContain('one');
    const redone = applyHistory(rebuilt, redo);
    expect(redone.doc.textContent).toContain('Long two');
    expect(undoDepth(redone)).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// H-21 — registry subscriptions follow runtimes registered after mount
// ---------------------------------------------------------------------------

interface FakeRuntime {
  subscribe(listener: () => void): () => void;
  emit(): void;
  listeners: Set<() => void>;
}

function fakeRuntime(): FakeRuntime {
  const listeners = new Set<() => void>();
  return {
    listeners,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit: () => {
      for (const listener of [...listeners]) listener();
    },
  };
}

describe('H-21 runtime subscriptions', () => {
  it('binds runtimes registered later and rebinds a replaced instance', () => {
    let calls = 0;
    const subscriptions = new RuntimeSubscriptionSet(() => {
      calls += 1;
    });
    const first = fakeRuntime();
    subscriptions.sync([first]);

    first.emit();
    expect(calls).toBe(1);
    expect(first.listeners.size).toBe(1);

    // A registry change adds a second runtime; the first keeps one binding.
    const second = fakeRuntime();
    subscriptions.sync([first, second]);
    expect(first.listeners.size).toBe(1);
    expect(second.listeners.size).toBe(1);
    second.emit();
    expect(calls).toBe(2);

    // Reopening the same path replaces the runtime instance.
    const reopened = fakeRuntime();
    subscriptions.sync([first, reopened]);
    expect(second.listeners.size).toBe(0);
    expect(reopened.listeners.size).toBe(1);

    subscriptions.dispose();
    expect(first.listeners.size).toBe(0);
    expect(reopened.listeners.size).toBe(0);
    expect(subscriptions.size).toBe(0);
  });

  it('tags the no-runtime snapshot so it cannot collide with a fresh seq', () => {
    const runtime = { subscribe: () => () => undefined, seq: 0 };
    const empty = runtimeSnapshotTagFor(null, 0);
    expect(empty).toBe(-1);
    expect(runtimeSnapshotTagFor(null, 3)).toBe(-4);

    const bound = runtimeSnapshotTagFor(runtime, 0);
    expect(bound).not.toBe(empty);
    // A registry bump alone must not change a bound runtime's snapshot.
    expect(runtimeSnapshotTagFor(runtime, 9)).toBe(bound);
    // Its own seq bumps do change it.
    runtime.seq = 4;
    expect(runtimeSnapshotTagFor(runtime, 9)).toBe(bound + 4);

    // A new runtime at the same path with the same seq is a new identity.
    const replacement = { subscribe: () => () => undefined, seq: 0 };
    expect(runtimeSnapshotTagFor(replacement, 9)).not.toBe(runtimeSnapshotTagFor(runtime, 9));
  });
});

// ---------------------------------------------------------------------------
// H-23 — structural undo guard, depth rebase and childCount repair
// ---------------------------------------------------------------------------

describe('H-23 structural undo', () => {
  it('refuses undo and redo on a read-only runtime without consuming history', async () => {
    const { document } = baseDocument();
    const bridge = stubBridge(document);
    const runtime = new DocumentRuntime(snapshot(document), [], null);

    const added = await runtime.addTopLevel('chapter-one');
    expect(added.ok).toBe(true);
    expect(runtime.canUndoStructural).toBe(true);
    const appliedBefore = bridge.applied.length;

    runtime.status = 'read-only';
    const undone = await runtime.undoStructural();
    expect(undone).toEqual({ ok: false, message: 'This note is open read-only.' });
    expect(runtime.canUndoStructural).toBe(true);
    expect(bridge.applied).toHaveLength(appliedBefore);
    expect(Object.keys(runtime.document.blocks)).toHaveLength(2);

    const redone = await runtime.redoStructural();
    expect(redone).toEqual({ ok: false, message: 'This note is open read-only.' });
    runtime.dispose();
  });

  it('does not pop the undo stack when the pre-undo content commit fails', async () => {
    const { document } = baseDocument();
    const bridge = stubBridge(document, {
      failWhen: (command) => command.type === 'block.editContent',
    });
    const runtime = new DocumentRuntime(snapshot(document), [], null);
    expect((await runtime.addTopLevel('chapter-one')).ok).toBe(true);
    expect(runtime.canUndoStructural).toBe(true);

    // Typed but uncommitted text: the commit inside undo must fail first.
    const editor = attach(runtime, applyText(editorState(runtime.document), 'first', ' typed'));
    const undone = await runtime.undoStructural();

    expect(undone.ok).toBe(false);
    expect(undone.message).toMatch(/simulated command failure/);
    expect(runtime.canUndoStructural).toBe(true);
    expect(Object.keys(runtime.document.blocks)).toHaveLength(2);
    expect(bridge.applied.some((command) => command.type === 'block.delete')).toBe(false);
    expect(editor.state.doc.textContent).toContain('typed');
    runtime.dispose();
  });

  it('rebases the depth of every descendant when a branch moves level', () => {
    const paragraph = editorSchema.node('paragraph', null, [editorSchema.text('body')]);
    const body = (id: string, depth: number): ProseNode =>
      editorSchema.node('blockBody', { blockId: id, depth }, [paragraph]);
    const block = (id: string, depth: number, children: ProseNode[] = []): ProseNode =>
      editorSchema.node('branchBlock', { blockId: id, depth, topLevel: depth === 0 }, [
        body(id, depth),
        ...(children.length === 0
          ? []
          : [
              editorSchema.node(
                'branchChildren',
                { parentId: id, depth },
                children,
              ),
            ]),
      ]);

    const moved = block('A', 2, [block('B', 3, [block('C', 4)])]);
    const next = withBlockLevel(moved, false, 5);
    expect(next.attrs['depth']).toBe(5);
    expect(next.firstChild?.attrs['depth']).toBe(5);

    const wrapper = next.child(1);
    expect(wrapper.attrs['depth']).toBe(5);
    const child = wrapper.child(0);
    expect(child.attrs['depth']).toBe(6);
    expect(child.firstChild?.attrs['depth']).toBe(6);
    expect(child.firstChild?.textContent).toBe('body');
    const grandchild = child.child(1).child(0);
    expect(grandchild.attrs['depth']).toBe(7);
    expect(grandchild.firstChild?.attrs['depth']).toBe(7);
    expect(grandchild.firstChild?.textContent).toBe('body');

    // Promoting to the top level clears every recorded depth.
    const promoted = withBlockLevel(moved, true, 0);
    expect(promoted.attrs['depth']).toBe(0);
    expect(promoted.child(1).child(0).attrs['depth']).toBe(1);
    expect(promoted.child(1).child(0).firstChild?.textContent).toBe('body');
    expect(promoted.child(1).child(0).child(1).child(0).attrs['depth']).toBe(2);
    expect(promoted.child(1).child(0).child(1).child(0).firstChild?.textContent).toBe('body');
  });

  it('clears the old parent child count when its last child branch is removed', async () => {
    const document: Document = {
      schemaVersion: 2,
      id: 'surgery',
      title: 'Surgery',
      createdAt: '2026-11-20T10:00:00.000Z',
      updatedAt: '2026-11-20T10:00:00.000Z',
      revision: 1,
      chapters: [{ id: 'c1', title: 'One', topLevelBlockIds: ['A'] }],
      blocks: {
        A: contentBlock('A', 'Parent'),
        B: contentBlock('B', 'Only child'),
      },
      anchors: {},
      branches: {
        ab: {
          id: 'ab',
          source: { blockId: 'A' },
          targetBlockId: 'B',
          role: 'primary',
          order: 'a',
        },
      },
      assets: {},
      annotations: [],
    };
    const bridge = stubBridge(document);
    const runtime = new DocumentRuntime(snapshot(document), [], null);
    const editor = attach(runtime, editorState(document));

    const detached = await runtime.deleteBranch('B');
    expect(detached.ok).toBe(true);

    const seen: ProseNode[] = [];
    editor.state.doc.descendants((node) => {
      if (node.type.name === 'branchBlock' && node.attrs['blockId'] === 'A') seen.push(node);
      return true;
    });
    const parent = seen[0];
    if (parent === undefined) throw new Error('parent block missing');
    expect(parent.firstChild?.attrs['childCount']).toBe(0);
    let wrappers = 0;
    parent.forEach((child) => {
      if (child.type.name === 'branchChildren') wrappers += 1;
    });
    expect(wrappers).toBe(0);
    expect(bridge.current().blocks['B']).toBeDefined();
    runtime.dispose();
  });

  it('clears the old parent child count when its last child is deleted', async () => {
    const document: Document = {
      schemaVersion: 2,
      id: 'surgery-delete',
      title: 'Surgery delete',
      createdAt: '2026-11-20T10:00:00.000Z',
      updatedAt: '2026-11-20T10:00:00.000Z',
      revision: 1,
      chapters: [{ id: 'c1', title: 'One', topLevelBlockIds: ['A'] }],
      blocks: {
        A: contentBlock('A', 'Parent'),
        B: contentBlock('B', 'Only child'),
      },
      anchors: {},
      branches: {
        ab: {
          id: 'ab',
          source: { blockId: 'A' },
          targetBlockId: 'B',
          role: 'primary',
          order: 'a',
        },
      },
      assets: {},
      annotations: [],
    };
    stubBridge(document);
    const runtime = new DocumentRuntime(snapshot(document), [], null);
    const editor = attach(runtime, editorState(document));

    const deleted = await runtime.deleteBlock('B', 'promote');
    expect(deleted.ok).toBe(true);

    let parent: ProseNode | null = null;
    editor.state.doc.descendants((node) => {
      if (node.type.name === 'branchBlock' && node.attrs['blockId'] === 'A') {
        parent = node;
        return false;
      }
      return true;
    });
    if (parent === null) throw new Error('parent block missing');
    expect(parent.firstChild?.attrs['childCount']).toBe(0);
    runtime.dispose();
  });
});

// ---------------------------------------------------------------------------
// H-24 — cross-document image clipboard repair
// ---------------------------------------------------------------------------

function imageEditorDocument(attrs: Record<string, unknown>): PMNode {
  return editorSchema.node('doc', null, [
    editorSchema.node('chapter', { chapterId: 'c1', title: 'One' }, [
      editorSchema.node('branchBlock', { blockId: 'A' }, [
        editorSchema.node('blockBody', { blockId: 'A' }, [
          editorSchema.node('image', attrs),
        ]),
      ]),
    ]),
  ]);
}

function plainDocument(): Document {
  return {
    schemaVersion: 2,
    id: 'images',
    title: 'Images',
    createdAt: '2026-11-20T10:00:00.000Z',
    updatedAt: '2026-11-20T10:00:00.000Z',
    revision: 1,
    chapters: [{ id: 'c1', title: 'One', topLevelBlockIds: ['A'] }],
    blocks: { A: contentBlock('A', 'Image block') },
    anchors: {},
    branches: {},
    assets: {},
    annotations: [],
  };
}

async function flushRepair(): Promise<void> {
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
}

describe('H-24 image clipboard repair', () => {
  it('materializes the target first, records the asset, and never adds an undo entry', async () => {
    const initial = plainDocument();
    const sourceDoc = editorSchema.node('doc', null, [
      editorSchema.node('image', { assetId: 'asset-1', alt: 'pic' }),
    ]);
    const sourceEditor = new StateEditor(
      EditorState.create({
        schema: editorSchema,
        doc: sourceDoc,
        selection: NodeSelection.create(sourceDoc, 0),
      }),
    );
    rememberCopiedImages(sourceEditor as unknown as Editor, '/tmp/source');

    const order: string[] = [];
    let current = initial;
    vi.stubGlobal('window', {
      noteforest: {
        apply: async (_packagePath: string, command: DocumentCommand): Promise<ApplyResult> => {
          const result = executeCommand(current, command);
          if (!result.ok) return { ok: false, message: result.message, code: result.code };
          current = result.document;
          return {
            ok: true,
            document: result.document,
            revision: result.revision,
            inverse: result.inverse,
          };
        },
        save: async (): Promise<SaveResult> => ({ ok: true, changed: true, revision: 1 }),
        copyImageAsset: async (
          source: string,
          target: string,
          id: string,
        ): Promise<{
          ok: true;
          asset: { id: string; path: string; mime: string; bytes: number };
        }> => {
          order.push(`copy:${source}:${target}:${id}`);
          return {
            ok: true,
            asset: { id: 'asset-1', path: 'assets/hash.png', mime: 'image/png', bytes: 8 },
          };
        },
      },
    });
    const destination = new StateEditor(
      EditorState.create({
        schema: editorSchema,
        doc: imageEditorDocument({
          assetId: null,
          clipboardAssetId: 'asset-1',
          alt: 'pic',
        }),
      }),
    );
    const runtime = new DocumentRuntime(snapshot(initial), [], null);
    vi.spyOn(runtime, 'ensureMaterialized').mockImplementation(async () => {
      order.push('materialize');
      return { ok: true };
    });

    await runImageClipboardRepair(runtime, destination as unknown as Editor);

    expect(order).toEqual([
      'materialize',
      'copy:/tmp/source:/tmp/noteforest-test/library/wave3:asset-1',
    ]);
    let image: ProseNode | null = null;
    destination.state.doc.descendants((node) => {
      if (node.type.name === 'image') image = node;
      return true;
    });
    if (image === null) throw new Error('image missing');
    expect(image.attrs['assetId']).toBe('asset-1');
    expect(image.attrs['clipboardAssetId']).toBeNull();
    const repair = destination.transactions.at(-1);
    expect(repair?.getMeta('addToHistory')).toBe(false);
    runtime.dispose();
  });

  it('never dispatches into a destroyed editor', async () => {
    const document = plainDocument();
    let release: (value: { ok: true; asset: { id: string; path: string; mime: string } }) => void =
      () => undefined;
    vi.stubGlobal('window', {
      noteforest: {
        apply: async (_packagePath: string, command: DocumentCommand): Promise<ApplyResult> => {
          const result = executeCommand(document, command);
          if (!result.ok) return { ok: false, message: result.message, code: result.code };
          return { ok: true, document: result.document, revision: result.revision };
        },
        save: async (): Promise<SaveResult> => ({ ok: true, changed: true, revision: 1 }),
        copyImageAsset: () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      },
    });
    const sourceDoc = editorSchema.node('doc', null, [
      editorSchema.node('image', { assetId: 'asset-1', alt: 'pic' }),
    ]);
    const sourceEditor = new StateEditor(
      EditorState.create({
        schema: editorSchema,
        doc: sourceDoc,
        selection: NodeSelection.create(sourceDoc, 0),
      }),
    );
    rememberCopiedImages(sourceEditor as unknown as Editor, '/tmp/source');

    const destination = new StateEditor(
      EditorState.create({
        schema: editorSchema,
        doc: imageEditorDocument({
          assetId: null,
          clipboardAssetId: 'asset-1',
          alt: 'pic',
        }),
      }),
    );
    const runtime = new DocumentRuntime(snapshot(document), [], null);
    const repair = runImageClipboardRepair(runtime, destination as unknown as Editor);
    await flushRepair();

    destination.destroyed = true;
    release({ ok: true, asset: { id: 'asset-1', path: 'assets/hash.png', mime: 'image/png' } });
    await repair;

    expect(destination.transactions).toHaveLength(0);
    runtime.dispose();
  });
});

// ---------------------------------------------------------------------------
// M-16 — a content commit inside a write keeps the saving phase
// ---------------------------------------------------------------------------

interface CoordinatorHarness {
  coordinator: SaveCoordinator;
  saveResponses: Array<SaveResult | Promise<SaveResult>>;
}

function coordinatorHarness(commit: () => Promise<boolean>): CoordinatorHarness {
  const saveResponses: Array<SaveResult | Promise<SaveResult>> = [];
  const coordinator = new SaveCoordinator({
    queue: createSerialQueue(),
    isEditable: () => true,
    commit,
    write: async (_options?: SaveRequestOptions) => {
      const response = saveResponses.shift();
      if (response === undefined) throw new Error('unscripted save');
      return await response;
    },
    saveCopy: async () => ({ ok: false, message: 'unsupported' }),
    applyRevision: () => undefined,
    changed: () => undefined,
  });
  return { coordinator, saveResponses };
}

describe('M-16 saving phase', () => {
  it('keeps the saving phase when the content commit lands mid-write', async () => {
    vi.useFakeTimers();
    try {
      let harness: CoordinatorHarness | null = null;
      let release: (result: SaveResult) => void = () => undefined;
      harness = coordinatorHarness(async () => {
        // Exactly what `saveNowLocked` -> commit -> session.commitContent does.
        harness?.coordinator.markContentCommitted();
        return true;
      });
      harness.saveResponses.push(
        new Promise<SaveResult>((resolve) => {
          release = resolve;
        }),
      );

      const saving = harness.coordinator.saveNow();
      await vi.advanceTimersByTimeAsync(0);
      expect(harness.coordinator.saveState).toBe('saving');
      expect(harness.coordinator.dirty).toBe(true);

      release({ ok: true, changed: true, revision: 2 });
      await saving;
      expect(harness.coordinator.saveState).toBe('saved');
      expect(harness.coordinator.dirty).toBe(false);
      harness.coordinator.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});
