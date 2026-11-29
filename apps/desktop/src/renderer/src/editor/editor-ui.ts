import { useCallback, useSyncExternalStore } from 'react';
import type { ImageAuthoringMode } from '../lib/image-anchor';
import type { InteractionMode } from '../../../shared/view-state';

/**
 * Key for per-surface UI state. Accepts either a TipTap `Editor` or a
 * `DocumentRuntime` so React tree components can subscribe without a mounted
 * editor instance.
 */
export type UiOwner = object;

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

const states = new WeakMap<UiOwner, { state: UiState; listeners: Set<() => void> }>();

function stateFor(owner: UiOwner): { state: UiState; listeners: Set<() => void> } {
  let entry = states.get(owner);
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
    states.set(owner, entry);
  }
  return entry;
}

function update(owner: UiOwner, patch: Partial<Omit<UiState, 'version'>>): void {
  const entry = stateFor(owner);
  let changed = false;
  for (const key of Object.keys(patch) as Array<keyof typeof patch>) {
    if (entry.state[key] !== patch[key]) changed = true;
  }
  if (!changed) return;
  entry.state = { ...entry.state, ...patch, version: entry.state.version + 1 };
  for (const listener of entry.listeners) listener();
}

export function setEditorSelectedBlock(
  owner: UiOwner,
  blockId: string | null,
  editing = false,
): void {
  update(owner, { selectedBlockId: blockId, editing: blockId === null ? false : editing });
}

export function setEditorSelectedAnchor(
  owner: UiOwner,
  selectedAnchor: EditorAnchorSelection | null,
): void {
  update(owner, { selectedAnchor });
}

/** Mirror the shell interaction mode into node views that own editing chrome. */
export function setEditorInteractionMode(owner: UiOwner, interactionMode: InteractionMode): void {
  update(owner, { interactionMode });
}

/**
 * Subscribe a plain DOM node view to the editor UI state. React node views use
 * `useEditorUi`; the code and formula node views are plain DOM and need the
 * same signal to close their own editors when the shell leaves Edit (F1).
 */
export function subscribeEditorUi(owner: UiOwner, listener: () => void): () => void {
  const entry = stateFor(owner);
  entry.listeners.add(listener);
  return () => {
    entry.listeners.delete(listener);
  };
}

export function setEditorImageAuthoring(
  owner: UiOwner,
  imageAuthoring: EditorImageAuthoring | null,
): void {
  update(owner, { imageAuthoring });
}

export function clearEditorImageAuthoring(owner: UiOwner): void {
  const entry = stateFor(owner);
  if (entry.state.imageAuthoring === null) return;
  update(owner, { imageAuthoring: null });
}

export function setEditorChapterFocus(owner: UiOwner, chapterId: string | null): void {
  update(owner, { focusChapterId: chapterId });
}

export function clearEditorChapterFocus(owner: UiOwner, chapterId: string): void {
  const entry = stateFor(owner);
  if (entry.state.focusChapterId !== chapterId) return;
  update(owner, { focusChapterId: null });
}

export function useEditorUi(owner: UiOwner): UiState {
  const subscribe = useCallback(
    (listener: () => void) => {
      const entry = stateFor(owner);
      entry.listeners.add(listener);
      return () => entry.listeners.delete(listener);
    },
    [owner],
  );
  const version = useSyncExternalStore(
    subscribe,
    () => stateFor(owner).state.version,
    () => 0,
  );
  const state = stateFor(owner).state;
  void version;
  return state;
}

/**
 * Subscribe to one derived slice of the editor UI state. A node view that only
 * needs "is this block selected" or the interaction mode must not re-render on
 * every unrelated selection, anchor or image-authoring change: at 1,000 blocks
 * a whole-state subscription repaints the entire canvas on one click.
 */
function useEditorUiValue<T>(owner: UiOwner, select: (state: UiState) => T): T {
  const subscribe = useCallback(
    (listener: () => void) => {
      const entry = stateFor(owner);
      entry.listeners.add(listener);
      return () => entry.listeners.delete(listener);
    },
    [owner],
  );
  const snapshot = useCallback(() => select(stateFor(owner).state), [owner, select]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** Edit/read interaction mode for a node view. */
export function useEditorInteractionMode(owner: UiOwner): InteractionMode {
  return useEditorUiValue(owner, (state) => state.interactionMode);
}

/** Whether this exact block owns the block selection. */
export function useEditorBlockSelected(owner: UiOwner, blockId: string): boolean {
  return useEditorUiValue(owner, (state) => state.selectedBlockId === blockId);
}

/** True while the selected block's prose owns a text caret. */
export function useEditorEditing(owner: UiOwner): boolean {
  return useEditorUiValue(owner, (state) => state.editing);
}

/** Combined selection + editing mode for a single block (1 subscription instead of 2). */
export function useEditorBlockMode(
  owner: UiOwner,
  blockId: string,
): 'none' | 'selected' | 'editing' {
  return useEditorUiValue(owner, (state) =>
    state.selectedBlockId === blockId ? (state.editing ? 'editing' : 'selected') : 'none',
  );
}

/** The selected anchor when it belongs to this block, else null. */
export function useEditorSelectedAnchor(
  owner: UiOwner,
  blockId: string,
): EditorAnchorSelection | null {
  return useEditorUiValue(owner, (state) =>
    state.selectedAnchor !== null && state.selectedAnchor.blockId === blockId
      ? state.selectedAnchor
      : null,
  );
}

/** One-shot chapter-title focus request for this chapter. */
export function useEditorChapterFocus(owner: UiOwner, chapterId: string): boolean {
  return useEditorUiValue(owner, (state) => state.focusChapterId === chapterId);
}

/** Current chapter ID with a pending inline title focus request. */
export function useEditorFocusChapterId(owner: UiOwner): string | null {
  return useEditorUiValue(owner, (state) => state.focusChapterId);
}
