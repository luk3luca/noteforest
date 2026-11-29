import { useCallback, useSyncExternalStore } from 'react';
import type { Editor } from '@tiptap/core';
import type { ImageAuthoringMode } from '../lib/image-anchor';
import type { InteractionMode } from '../../../shared/view-state';

/** Anchor-focused view state; never part of the canonical document. */
export interface EditorAnchorSelection {
  blockId: string;
  anchorId: string;
  branchId: string;
  targetBlockId: string;
}

/**
 * One image node waiting for a region/point drag. This is view state only:
 * opening or cancelling the authoring surface never touches the document.
 */
export interface EditorImageAuthoring {
  blockId: string;
  path: number[];
  mode: ImageAuthoringMode | 'crop';
  /** Present when re-picking the region/point of an existing image anchor. */
  anchorId?: string;
}

interface UiState {
  selectedBlockId: string | null;
  /** True while the block's prose owns a text caret, not a block selection. */
  editing: boolean;
  /** Edit/read interaction mode for the continuous editor (ADR-0007). */
  interactionMode: InteractionMode;
  selectedAnchor: EditorAnchorSelection | null;
  imageAuthoring: EditorImageAuthoring | null;
  /** One-shot request to start inline chapter-title editing. */
  focusChapterId: string | null;
  version: number;
}

const states = new WeakMap<Editor, { state: UiState; listeners: Set<() => void> }>();

function stateFor(editor: Editor): { state: UiState; listeners: Set<() => void> } {
  let entry = states.get(editor);
  if (entry === undefined) {
    entry = {
      state: {
        selectedBlockId: null,
        editing: false,
        interactionMode: 'edit',
        selectedAnchor: null,
        imageAuthoring: null,
        focusChapterId: null,
        version: 0,
      },
      listeners: new Set(),
    };
    states.set(editor, entry);
  }
  return entry;
}

function update(editor: Editor, patch: Partial<Omit<UiState, 'version'>>): void {
  const entry = stateFor(editor);
  let changed = false;
  for (const key of Object.keys(patch) as Array<keyof typeof patch>) {
    if (entry.state[key] !== patch[key]) changed = true;
  }
  if (!changed) return;
  entry.state = { ...entry.state, ...patch, version: entry.state.version + 1 };
  for (const listener of entry.listeners) listener();
}

export function setEditorSelectedBlock(
  editor: Editor,
  blockId: string | null,
  editing = false,
): void {
  update(editor, { selectedBlockId: blockId, editing: blockId === null ? false : editing });
}

export function setEditorSelectedAnchor(
  editor: Editor,
  selectedAnchor: EditorAnchorSelection | null,
): void {
  update(editor, { selectedAnchor });
}

/** Mirror the shell interaction mode into node views that own editing chrome. */
export function setEditorInteractionMode(editor: Editor, interactionMode: InteractionMode): void {
  update(editor, { interactionMode });
}

/**
 * Subscribe a plain DOM node view to the editor UI state. React node views use
 * `useEditorUi`; the code and formula node views are plain DOM and need the
 * same signal to close their own editors when the shell leaves Edit (F1).
 */
export function subscribeEditorUi(editor: Editor, listener: () => void): () => void {
  const entry = stateFor(editor);
  entry.listeners.add(listener);
  return () => {
    entry.listeners.delete(listener);
  };
}

export function setEditorImageAuthoring(
  editor: Editor,
  imageAuthoring: EditorImageAuthoring | null,
): void {
  update(editor, { imageAuthoring });
}

export function clearEditorImageAuthoring(editor: Editor): void {
  const entry = stateFor(editor);
  if (entry.state.imageAuthoring === null) return;
  update(editor, { imageAuthoring: null });
}

export function setEditorChapterFocus(editor: Editor, chapterId: string | null): void {
  update(editor, { focusChapterId: chapterId });
}

export function clearEditorChapterFocus(editor: Editor, chapterId: string): void {
  const entry = stateFor(editor);
  if (entry.state.focusChapterId !== chapterId) return;
  update(editor, { focusChapterId: null });
}

export function useEditorUi(editor: Editor): UiState {
  const subscribe = useCallback(
    (listener: () => void) => {
      const entry = stateFor(editor);
      entry.listeners.add(listener);
      return () => entry.listeners.delete(listener);
    },
    [editor],
  );
  const version = useSyncExternalStore(
    subscribe,
    () => stateFor(editor).state.version,
    () => 0,
  );
  const state = stateFor(editor).state;
  void version;
  return state;
}

/**
 * Subscribe to one derived slice of the editor UI state. A node view that only
 * needs "is this block selected" or the interaction mode must not re-render on
 * every unrelated selection, anchor or image-authoring change: at 1,000 blocks
 * a whole-state subscription repaints the entire canvas on one click.
 */
function useEditorUiValue<T>(editor: Editor, select: (state: UiState) => T): T {
  const subscribe = useCallback(
    (listener: () => void) => {
      const entry = stateFor(editor);
      entry.listeners.add(listener);
      return () => entry.listeners.delete(listener);
    },
    [editor],
  );
  const snapshot = useCallback(() => select(stateFor(editor).state), [editor, select]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** Edit/read interaction mode for a node view. */
export function useEditorInteractionMode(editor: Editor): InteractionMode {
  return useEditorUiValue(editor, (state) => state.interactionMode);
}

/** Whether this exact block owns the block selection. */
export function useEditorBlockSelected(editor: Editor, blockId: string): boolean {
  return useEditorUiValue(editor, (state) => state.selectedBlockId === blockId);
}

/** True while the selected block's prose owns a text caret. */
export function useEditorEditing(editor: Editor): boolean {
  return useEditorUiValue(editor, (state) => state.editing);
}

/** Combined selection + editing mode for a single block (1 subscription instead of 2). */
export function useEditorBlockMode(
  editor: Editor,
  blockId: string,
): 'none' | 'selected' | 'editing' {
  return useEditorUiValue(editor, (state) =>
    state.selectedBlockId === blockId ? (state.editing ? 'editing' : 'selected') : 'none',
  );
}

/** The selected anchor when it belongs to this block, else null. */
export function useEditorSelectedAnchor(
  editor: Editor,
  blockId: string,
): EditorAnchorSelection | null {
  return useEditorUiValue(editor, (state) =>
    state.selectedAnchor !== null && state.selectedAnchor.blockId === blockId
      ? state.selectedAnchor
      : null,
  );
}

/** One-shot chapter-title focus request for this chapter. */
export function useEditorChapterFocus(editor: Editor, chapterId: string): boolean {
  return useEditorUiValue(editor, (state) => state.focusChapterId === chapterId);
}
