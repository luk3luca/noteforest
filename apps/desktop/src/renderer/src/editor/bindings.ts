import type { ContentNode } from '@noteforest/core';
import type { Editor } from '@tiptap/core';
import type { ApplyOutcome, DocumentRuntime } from '../state/runtime';

export interface MenuAnchor {
  x: number;
  y: number;
}

export interface EditorBindings {
  runtime: DocumentRuntime;
  openBlockMenu: (
    blockId: string,
    anchor: MenuAnchor,
    options?: { target?: Element | null },
  ) => void;
  openReferenceMenu: (branchId: string, anchor: MenuAnchor) => void;
  openChapterMenu: (chapterId: string, anchor: MenuAnchor) => void;
  openLinkDialog: () => void;
  focusRelative: (blockId: string, direction: -1 | 1) => void;
  focusHorizontal: (blockId: string, direction: -1 | 1) => void;
  reorder: (blockId: string, direction: -1 | 1) => void;
  canReorder: (sourceId: string, targetId: string) => boolean;
  canReparent: (sourceId: string, targetId: string) => boolean;
  dropOnBlock: (
    sourceId: string,
    targetId: string,
    mode: 'before' | 'after' | 'child',
  ) => void;
  setDragSource: (blockId: string | null) => void;
  dragSource: () => string | null;
  requestDelete: (blockId: string) => void;
  /** Create an anchored primary child from the editor's current text selection. */
  branchFromSelection: () => void;
  report: (outcome: Promise<ApplyOutcome | void>) => void;
  notify: (message: string, kind?: 'error' | 'info') => void;
}

const bindings = new WeakMap<Editor, EditorBindings>();

export function setEditorBindings(editor: Editor, value: EditorBindings): void {
  bindings.set(editor, value);
}

export function clearEditorBindings(editor: Editor): void {
  bindings.delete(editor);
}

export function getEditorBindings(editor: Editor): EditorBindings | null {
  return bindings.get(editor) ?? null;
}

const editorBlockIds = new WeakMap<Editor, string>();

/** Associate a single-block editor instance with its canonical block id. */
export function setEditorBlockId(editor: Editor, blockId: string | null): void {
  if (blockId === null) {
    editorBlockIds.delete(editor);
  } else {
    editorBlockIds.set(editor, blockId);
  }
}

/** Return the canonical block id bound to a single-block editor, or null. */
export function getEditorBlockId(editor: Editor): string | null {
  return editorBlockIds.get(editor) ?? null;
}

export type EditorCommitSync = (
  committed: ContentNode,
  options?: { recordUndo?: boolean },
) => void;

const editorCommitSyncs = new WeakMap<Editor, EditorCommitSync>();

/** Register a callback so runtime commits clear the active editor's dirty state. */
export function setEditorCommitSync(
  editor: Editor,
  sync: EditorCommitSync | null,
): void {
  if (sync === null) {
    editorCommitSyncs.delete(editor);
  } else {
    editorCommitSyncs.set(editor, sync);
  }
}

export function notifyEditorCommitSync(
  editor: Editor,
  committed: ContentNode,
  options?: { recordUndo?: boolean },
): void {
  editorCommitSyncs.get(editor)?.(committed, options);
}

let dragBlockId: string | null = null;

export function getDragBlockId(): string | null {
  return dragBlockId;
}

export function setDragBlockId(blockId: string | null): void {
  dragBlockId = blockId;
}
