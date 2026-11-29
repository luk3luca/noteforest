import { Extension, type AnyExtension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { createEditorExtensions, type EditorExtensionOptions } from './extensions';

/**
 * Tree wrapper extensions from `createEditorExtensions` that only exist in the
 * legacy whole-document ProseMirror projection.
 */
const EXCLUDED_WRAPPER_EXTENSIONS = new Set([
  'chapter',
  'branchBlock',
  'blockBody',
  'branchChildren',
  'calloutLane',
  'placeholder',
]);

const singleBlockPlaceholderKey = new PluginKey('nfSingleBlockPlaceholder');

/**
 * O(1) placeholder plugin for a single-block editor: only inspects `doc.firstChild`
 * when `doc.childCount === 1`, avoiding any `doc.descendants` traversal.
 */
function createSingleBlockPlaceholder(placeholder: string): Extension {
  return Extension.create({
    name: 'singleBlockPlaceholder',
    addProseMirrorPlugins() {
      const editor = this.editor;
      return [
        new Plugin({
          key: singleBlockPlaceholderKey,
          props: {
            decorations: (state) => {
              if (!editor.isEditable) return null;
              if (state.doc.childCount !== 1) return null;
              const first = state.doc.firstChild;
              if (first === null || first.type.name !== 'paragraph' || first.content.size !== 0) {
                return null;
              }
              return DecorationSet.create(state.doc, [
                Decoration.node(0, first.nodeSize, {
                  class: 'is-empty is-editor-empty',
                  'data-placeholder': placeholder,
                }),
              ]);
            },
          },
        }),
      ];
    },
  });
}

/**
 * Extensions for a single-block TipTap editor (`ActiveBlockEditor`): reuses all
 * rich-text, formula, code, table, image, anchor, highlight, and find extensions
 * from `extensions.ts` without the 5 tree wrapper nodes, and replaces TipTap's
 * `Placeholder` with an O(1) single-block placeholder plugin.
 */
export function createSingleBlockExtensions(
  options: EditorExtensionOptions = {},
): AnyExtension[] {
  const base = createEditorExtensions({ ...options, trailingNode: false }).filter(
    (extension) => !EXCLUDED_WRAPPER_EXTENSIONS.has(extension.name),
  );
  return [
    ...base,
    createSingleBlockPlaceholder(options.placeholder ?? 'Type something, or press /'),
  ];
}
