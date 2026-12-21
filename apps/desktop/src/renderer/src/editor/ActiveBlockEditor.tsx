import type { ContentNode } from '@noteforest/core';
import type { Editor } from '@tiptap/core';
import { DOMSerializer, Fragment, Slice, type Node as ProseMirrorNode } from '@tiptap/pm/model';
import { NodeSelection, TextSelection } from '@tiptap/pm/state';
import { EditorContent, useEditor } from '@tiptap/react';
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import {
  blockBodyContent,
  knownImageAssets,
  markCrossDocumentImages,
  stripAnchorBindings,
  stripUnbackedImages,
  type PMNode,
} from '../lib/adapter';
import { imageFilesFromDataTransfer } from '../lib/image';
import { writeClipboardHtml } from '../lib/clipboard';
import { rememberCopiedImages, scheduleImageClipboardRepair } from '../lib/image-clipboard';
import { insertImagesFromFiles } from '../lib/image-insert';
import { blockContentFromEditorJson } from '../lib/page-edit';
import type { DocumentRuntime } from '../state/runtime';
import {
  clearEditorBindings,
  setEditorBindings,
  setEditorBlockId,
  setEditorCommitSync,
  type EditorBindings,
} from './bindings';
import { setEditorInteractionMode, setEditorSelectedBlock } from './editor-ui';
import { SelectionToolbar } from './SelectionToolbar';
import { SlashMenu } from './SlashMenu';
import { useSpellcheck } from '../lib/spellcheck';
import { createSingleBlockExtensions } from './single-block-extensions';
import { BranchKeymap } from './keymap';
import { TableToolbar } from './TableToolbar';

const COMMIT_DEBOUNCE_MS = 220;

/** Block nodes whose paste should leave a text caret, not a NodeSelection. */
const PASTED_BLOCK_NODE_TYPES = new Set(['blockMath', 'codeBlock', 'table']);

/** Find a real text caret near a position that may sit next to atomic nodes. */
function textCaretNear(
  doc: ProseMirrorNode,
  pos: number,
  preferForward = false,
): TextSelection | null {
  const limit = doc.content.size;
  for (let distance = 0; distance <= 256; distance += 1) {
    const candidates = preferForward
      ? [pos + distance, pos - distance]
      : [pos - distance, pos + distance];
    for (const candidate of candidates) {
      if (candidate < 0 || candidate > limit) continue;
      const caret = TextSelection.near(doc.resolve(candidate), preferForward ? 1 : -1);
      if (caret instanceof TextSelection) return caret;
    }
  }
  return null;
}

export type InitialCaretPlacement =
  | { kind: 'coords'; x: number; y: number; fallbackPath?: readonly number[] }
  | { kind: 'rangeCoords'; fromX: number; fromY: number; toX: number; toY: number }
  | { kind: 'node'; path: readonly number[] }
  | { kind: 'start' }
  | { kind: 'end' }
  | { kind: 'offset'; pos: number };

export interface ActiveBlockEditorProps {
  runtime: DocumentRuntime;
  blockId: string;
  bindings: EditorBindings;
  editable: boolean;
  initialPlacement?: InitialCaretPlacement | null;
  onEditorReady?: (editor: Editor) => void;
  onEditorDestroy?: (editor: Editor) => void;
  onContentChange: (blockId: string, content: ContentNode) => void;
  onBlur?: (blockId: string, caretPos?: number) => void;
}

function applyInitialPlacement(
  editor: Editor,
  placement: InitialCaretPlacement | null | undefined,
): void {
  if (!editor.isEditable || editor.isDestroyed) return;
  const { view } = editor;
  if (placement === undefined || placement === null || placement.kind === 'start') {
    view.dispatch(
      view.state.tr.setSelection(TextSelection.atStart(view.state.doc)).setMeta('addToHistory', false),
    );
    view.dom.focus({ preventScroll: true });
    return;
  }
  if (placement.kind === 'end') {
    // `atEnd` can resolve to a NodeSelection when the last block is atomic
    // (formula, image). Keep a text caret so the next keystroke or paste does
    // not silently replace that node.
    const caret = TextSelection.near(view.state.doc.resolve(view.state.doc.content.size), -1);
    view.dispatch(view.state.tr.setSelection(caret).setMeta('addToHistory', false));
    view.dom.focus({ preventScroll: true });
    return;
  }
  if (placement.kind === 'offset') {
    const maxPos = view.state.doc.content.size;
    const pos = Math.max(0, Math.min(placement.pos, maxPos));
    const tr = view.state.tr
      .setSelection(TextSelection.near(view.state.doc.resolve(pos)))
      .setMeta('addToHistory', false);
    view.dispatch(tr);
    view.dom.focus({ preventScroll: true });
    return;
  }
  if (placement.kind === 'node') {
    placeCaretAtNodePath(editor, placement.path);
    return;
  }
  if (placement.kind === 'rangeCoords') {
    view.dom.focus({ preventScroll: true });
    const fromHit = view.posAtCoords({ left: placement.fromX, top: placement.fromY });
    const toHit = view.posAtCoords({ left: placement.toX, top: placement.toY });
    if (fromHit !== null && toHit !== null) {
      const tr = view.state.tr
        .setSelection(TextSelection.create(view.state.doc, fromHit.pos, toHit.pos))
        .setMeta('addToHistory', false);
      view.dispatch(tr);
      return;
    }
    const singleHit = toHit ?? fromHit;
    if (singleHit !== null) {
      const tr = view.state.tr
        .setSelection(TextSelection.near(view.state.doc.resolve(singleHit.pos)))
        .setMeta('addToHistory', false);
      view.dispatch(tr);
      return;
    }
    editor.commands.focus('end', { scrollIntoView: false });
    return;
  }
  view.dom.focus({ preventScroll: true });
  const hit = view.posAtCoords({ left: placement.x, top: placement.y });
  if (hit !== null) {
    // Use backward bias (-1) when inside a node so clicking at the trailing
    // edge of a line or right after an inline formula/code node stays on that
    // line instead of snapping forward into the next paragraph.
    const bias = hit.inside >= 0 ? -1 : 1;
    const tr = view.state.tr
      .setSelection(TextSelection.near(view.state.doc.resolve(hit.pos), bias))
      .setMeta('addToHistory', false);
    view.dispatch(tr);
  } else if (placement.fallbackPath !== undefined && placement.fallbackPath.length > 0) {
    placeCaretAtNodePath(editor, placement.fallbackPath);
  } else {
    editor.commands.focus('end', { scrollIntoView: false });
  }
}

function placeCaretAtNodePath(editor: Editor, path: readonly number[]): void {
  const { view } = editor;
  // Static blocks and the live editor project the same canonical child tree,
  // so a path captured from the clicked DOM maps to the same editor node
  // without depending on layout settling or viewport coordinates.
  let pos = 0;
  let node = view.state.doc;
  for (let depth = 0; depth < path.length; depth += 1) {
    const index = path[depth]!;
    if (index >= node.childCount) break;
    if (depth > 0) pos += 1;
    for (let sibling = 0; sibling < index; sibling += 1) {
      pos += node.child(sibling).nodeSize;
    }
    node = node.child(index);
  }
  const atEnd = Math.max(pos, pos + node.nodeSize - 1);
  view.dispatch(
    view.state.tr
      .setSelection(
        TextSelection.near(
          view.state.doc.resolve(Math.min(atEnd, view.state.doc.content.size)),
          -1,
        ),
      )
      .setMeta('addToHistory', false),
  );
  view.dom.focus({ preventScroll: true });
}

/**
 * Single-block TipTap editor mounted only for the currently active block in
 * Continuous mode. Inactive blocks render through `StaticBlockContent`.
 */
export function ActiveBlockEditor({
  runtime,
  blockId,
  bindings,
  editable,
  initialPlacement,
  onEditorReady,
  onEditorDestroy,
  onContentChange,
  onBlur,
}: ActiveBlockEditorProps): JSX.Element {
  const block = runtime.document.blocks[blockId];
  const baseContentRef = useRef<ContentNode>(block?.content ?? { type: 'doc', children: [] });
  const sessionStartContentRef = useRef<ContentNode>(block?.content ?? { type: 'doc', children: [] });
  const editorRef = useRef<Editor | null>(null);
  const bindingsRef = useRef(bindings);
  bindingsRef.current = bindings;
  const editableRef = useRef(editable);
  editableRef.current = editable;
  const initialPlacementRef = useRef(initialPlacement);
  initialPlacementRef.current = initialPlacement;
  const onContentChangeRef = useRef(onContentChange);
  onContentChangeRef.current = onContentChange;
  const onBlurRef = useRef(onBlur);
  onBlurRef.current = onBlur;

  const dirtyRef = useRef(false);
  const hasUserEditedRef = useRef(false);
  const latestJsonRef = useRef<PMNode | null>(null);
  const commitTimerRef = useRef<number | null>(null);

  const initialContentRef = useRef<{ blockId: string; content: PMNode[] } | null>(null);
  if (initialContentRef.current === null || initialContentRef.current.blockId !== blockId) {
    const base = block?.content ?? { type: 'doc', children: [] };
    baseContentRef.current = base;
    sessionStartContentRef.current = base;
    hasUserEditedRef.current = false;
    initialContentRef.current = {
      blockId,
      content: blockBodyContent(
        base,
        knownImageAssets(runtime.document, runtime.assetAvailability),
      ),
    };
  }

  const clearCommitTimer = useCallback((): void => {
    if (commitTimerRef.current !== null) {
      window.clearTimeout(commitTimerRef.current);
      commitTimerRef.current = null;
    }
  }, []);

  const flushCommit = useCallback((): void => {
    clearCommitTimer();
    if (!dirtyRef.current) return;
    const currentEditor = editorRef.current;
    const json =
      currentEditor !== null && !currentEditor.isDestroyed
        ? (currentEditor.getJSON() as PMNode)
        : latestJsonRef.current;
    if (json === null) return;
    dirtyRef.current = false;
    const nextContent = blockContentFromEditorJson(baseContentRef.current, json);
    baseContentRef.current = nextContent;
    onContentChangeRef.current(blockId, nextContent);
  }, [blockId, clearCommitTimer]);

  const scheduleCommit = useCallback((): void => {
    clearCommitTimer();
    commitTimerRef.current = window.setTimeout(() => {
      commitTimerRef.current = null;
      flushCommit();
    }, COMMIT_DEBOUNCE_MS);
  }, [clearCommitTimer, flushCommit]);

  const spellcheck = useSpellcheck();
  const editor = useEditor(
    {
      extensions: [...createSingleBlockExtensions(), BranchKeymap],
      content: { type: 'doc', content: initialContentRef.current.content },
      editable,
      editorProps: {
        attributes: {
          class: 'nf-single-block-prosemirror',
          spellcheck: spellcheck ? 'true' : 'false',
          'aria-label': 'Block body',
          role: 'textbox',
          'aria-multiline': 'true',
        },
        transformPasted: (slice, view) => {
          const stripped = stripAnchorBindings({
            type: 'doc',
            content: slice.content.toJSON() as PMNode[],
          });
          const backed = stripUnbackedImages(stripped);
          const crossDocument = markCrossDocumentImages(
            backed ?? { type: 'doc' },
            new Set(Object.keys(runtime.document.assets)),
          );
          const fragment = Fragment.fromJSON(
            view.state.schema,
            crossDocument.content ?? [],
          );
          return new Slice(fragment, slice.openStart, slice.openEnd);
        },
        handlePaste: (view, event) => {
          if (!view.editable) return false;
          const files = imageFilesFromDataTransfer(event.clipboardData);
          if (files.length > 0) {
            event.preventDefault();
            void insertImagesFromFiles(runtime, blockId, files);
            return true;
          }
          // A NodeSelection on an atomic block would be replaced by the pasted
          // nodes. Convert it to a text caret before the native paste runs.
          const selected = view.state.selection;
          if (
            selected instanceof NodeSelection &&
            PASTED_BLOCK_NODE_TYPES.has(selected.node.type.name)
          ) {
            const caret = textCaretNear(view.state.doc, selected.from);
            if (caret !== null) view.dispatch(view.state.tr.setSelection(caret));
          }
          queueMicrotask(() => {
            const current = editorRef.current;
            if (current !== null && !current.isDestroyed) {
              scheduleImageClipboardRepair(runtime, current);
            }
          });
          return false;
        },
        handleDOMEvents: {
          keydown: (_view, event) => {
            if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey) {
              const lowerKey = event.key.toLowerCase();
              if (lowerKey === 'c' || lowerKey === 'x') {
                const target = event.target;
                if (
                  target instanceof Element &&
                  target.closest('input, textarea, select, [data-formula-source], [data-code-language-input]')
                ) {
                  return false;
                }
                const current = editorRef.current;
                if (current !== null && current.state.selection instanceof NodeSelection) {
                  event.preventDefault();
                  rememberCopiedImages(current, runtime.packagePath);
                  const slice = current.state.selection.content();
                  const div = document.createElement('div');
                  div.appendChild(
                    DOMSerializer.fromSchema(current.state.schema).serializeFragment(slice.content),
                  );
                  const html = div.innerHTML;
                  const text = slice.content.textBetween(0, slice.content.size, '\n\n');
                  writeClipboardHtml(html, text);
                  if (lowerKey === 'x' && current.isEditable) {
                    current.commands.deleteSelection();
                  }
                  return true;
                }
              }
            }
            if (event.key !== 'Escape') return false;
            const target = event.target;
            if (
              target instanceof Element &&
              target.closest('input, textarea, [data-formula-source], [data-code-language-input]')
            ) {
              return false;
            }
            // A backtick may have armed the inline-code mark, or the user may
            // have text selected; let the editor keymap clear that first instead
            // of immediately exiting the block.
            if (!_view.state.selection.empty) return false;
            const stored = _view.state.storedMarks;
            if (stored?.some((mark) => mark.type.name === 'code') === true) return false;
            onBlurRef.current?.(blockId, editorRef.current?.state.selection.from);
            return false;
          },
          copy: () => {
            const current = editorRef.current;
            if (current !== null) rememberCopiedImages(current, runtime.packagePath);
            return false;
          },
          cut: () => {
            const current = editorRef.current;
            if (current !== null) rememberCopiedImages(current, runtime.packagePath);
            return false;
          },
          mousedown: (view, event) => {
            if (!view.editable || event.button !== 0 || event.target !== view.dom) return false;
            const lastChild = view.dom.lastElementChild;
            if (!(lastChild instanceof HTMLElement)) return false;
            if (event.clientY <= lastChild.getBoundingClientRect().bottom - 2) return false;
            const lastNode = view.state.doc.lastChild;
            if (
              lastNode === null ||
              (lastNode.type.name !== 'blockMath' && lastNode.type.name !== 'image')
            ) {
              return false;
            }
            const paragraph = view.state.schema.nodes['paragraph'];
            if (paragraph === undefined) return false;
            const endPos = view.state.doc.content.size;
            const tr = view.state.tr.insert(endPos, paragraph.create());
            tr.setSelection(TextSelection.create(tr.doc, endPos + 1));
            view.dispatch(tr.scrollIntoView());
            view.focus();
            event.preventDefault();
            return true;
          },
        },
        handleDrop: (view, event, _slice, moved) => {
          if (!view.editable || moved) return false;
          const files = imageFilesFromDataTransfer(event.dataTransfer);
          if (files.length === 0) return false;
          event.preventDefault();
          void insertImagesFromFiles(runtime, blockId, files);
          return true;
        },
      },
      onCreate: ({ editor: created }) => {
        editorRef.current = created;
        setEditorBlockId(created, blockId);
        setEditorBindings(created, bindingsRef.current);
        setEditorInteractionMode(created, editableRef.current ? 'edit' : 'read');
        setEditorSelectedBlock(created, blockId, editableRef.current);
      },
      onUpdate: ({ editor: updated, transaction }) => {
        if (!transaction.docChanged) return;
        if (!editableRef.current) return;
        // Pasting a block node leaves ProseMirror with a NodeSelection on it;
        // the next paste or keystroke would replace that node instead of
        // inserting after it. Move to a text caret right after the insertion.
        const selection = updated.state.selection;
        if (
          selection instanceof NodeSelection &&
          PASTED_BLOCK_NODE_TYPES.has(selection.node.type.name)
        ) {
          queueMicrotask(() => {
            if (updated.isDestroyed) return;
            const current = updated.state.selection;
            if (!(current instanceof NodeSelection)) return;
            const caret = textCaretNear(updated.state.doc, current.to, true);
            if (caret !== null) updated.view.dispatch(updated.state.tr.setSelection(caret));
          });
        }
        dirtyRef.current = true;
        hasUserEditedRef.current = true;
        latestJsonRef.current = updated.getJSON() as PMNode;
        runtime.noteEditorUpdate();
        scheduleCommit();
      },
    },
    [runtime, blockId],
  );

  useLayoutEffect(() => {
    if (editor === null) return undefined;
    editorRef.current = editor;
    setEditorBlockId(editor, blockId);
    setEditorBindings(editor, bindings);
    setEditorCommitSync(editor, (committed, syncOptions) => {
      clearCommitTimer();
      dirtyRef.current = false;
      baseContentRef.current = committed;
      if (syncOptions?.recordUndo && hasUserEditedRef.current) {
        runtime.recordBlockEditUndo(
          blockId,
          sessionStartContentRef.current,
          committed,
        );
        sessionStartContentRef.current = committed;
        hasUserEditedRef.current = false;
      }
    });
    setEditorInteractionMode(editor, editable ? 'edit' : 'read');
    setEditorSelectedBlock(editor, blockId, editable);
    onEditorReady?.(editor);
    let focusFrame = 0;
    if (editableRef.current) {
      let connected = false;
      try {
        connected = !editor.isDestroyed && editor.view.dom.isConnected;
      } catch {
        connected = false;
      }
      if (connected) {
        applyInitialPlacement(editor, initialPlacementRef.current);
      } else {
        focusFrame = requestAnimationFrame(() => {
          focusFrame = 0;
          if (editor.isDestroyed || !editableRef.current) return;
          try {
            if (editor.view.dom.isConnected) {
              applyInitialPlacement(editor, initialPlacementRef.current);
            }
          } catch {
            // View was not mounted or was torn down before the frame fired.
          }
        });
      }
    }

    const handleBlur = (): void => {
      flushCommit();
    };

    const clearAnchorOnInteraction = (event: Event): void => {
      if (event.target instanceof Element && event.target.closest('.nf-block-prose') !== null) {
        runtime.markSelectionExplicit();
        runtime.clearAnchorSelection();
      }
    };

    const editorDom = (() => {
      try {
        return editor.isDestroyed ? null : editor.view.dom;
      } catch {
        return null;
      }
    })();
    editor.on('blur', handleBlur);
    editorDom?.addEventListener('pointerdown', clearAnchorOnInteraction, true);
    editorDom?.addEventListener('keydown', clearAnchorOnInteraction, true);

    return () => {
      if (focusFrame !== 0) cancelAnimationFrame(focusFrame);
      editor.off('blur', handleBlur);
      editorDom?.removeEventListener('pointerdown', clearAnchorOnInteraction, true);
      editorDom?.removeEventListener('keydown', clearAnchorOnInteraction, true);
      flushCommit();
      if (hasUserEditedRef.current) {
        runtime.recordBlockEditUndo(
          blockId,
          sessionStartContentRef.current,
          baseContentRef.current,
        );
      }
      hasUserEditedRef.current = false;
      sessionStartContentRef.current = baseContentRef.current;
      clearEditorBindings(editor);
      setEditorCommitSync(editor, null);
      onEditorDestroy?.(editor);
      if (editorRef.current === editor) editorRef.current = null;
    };
  }, [editor, runtime, blockId, bindings, editable, flushCommit, onEditorReady, onEditorDestroy]);

  useEffect(() => {
    if (editor === null || editor.isDestroyed) return;
    if (editor.isEditable !== editable) {
      editor.setEditable(editable, false);
    }
    setEditorInteractionMode(editor, editable ? 'edit' : 'read');
    setEditorSelectedBlock(editor, blockId, editable);
  }, [editor, blockId, editable]);

  // Sync external canonical updates (e.g. structural undo/redo or reload) into
  // the mounted editor when it is not the origin of the change.
  const externalContent = block?.content;
  useEffect(() => {
    if (editor === null || editor.isDestroyed || externalContent === undefined) return;
    if (
      JSON.stringify(externalContent) === JSON.stringify(baseContentRef.current) ||
      dirtyRef.current
    ) {
      return;
    }
    baseContentRef.current = externalContent;
    sessionStartContentRef.current = externalContent;
    // A canonical update arriving after a tab/block switch must not discard a
    // selection the user has already made in the freshly mounted editor.
    const { from, to } = editor.state.selection;
    editor.commands.setContent(
      {
        type: 'doc',
        content: blockBodyContent(
          externalContent,
          knownImageAssets(runtime.document, runtime.assetAvailability),
        ),
      },
      { emitUpdate: false },
    );
    const limit = editor.state.doc.content.size;
    const restoredFrom = Math.min(from, limit);
    const restoredTo = Math.min(to, limit);
    try {
      editor.view.dispatch(
        editor.state.tr
          .setSelection(TextSelection.create(editor.state.doc, restoredFrom, restoredTo))
          .setMeta('addToHistory', false),
      );
    } catch {
      // View unmounted before selection restore.
    }
  }, [editor, externalContent, runtime]);

  return (
    <>
      <EditorContent editor={editor} className="nf-block-prose" />
      {editor === null ? null : (
        <>
          <TableToolbar editor={editor} />
          <SelectionToolbar editor={editor} />
          <SlashMenu editor={editor} />
        </>
      )}
    </>
  );
}
