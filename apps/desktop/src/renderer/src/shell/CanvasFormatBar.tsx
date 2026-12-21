import {
  Bold,
  Code,
  Eraser,
  Italic,
  Link2,
  List,
  ListOrdered,
  Quote,
  RemoveFormatting,
  Sigma,
  Strikethrough,
} from 'lucide-react';
import { useEditorState } from '@tiptap/react';
import type { Editor } from '@tiptap/core';
import { HIGHLIGHT_TONES, type HighlightTone } from '@noteforest/core';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { highlightAttrs } from '../editor/highlight-mark';
import { convertListItemTypeTransaction, type MixedListTarget } from '../editor/lists';
import { toggleWholeBlockquote } from '../lib/blockquote';
import { HIGHLIGHT_TONE_LABELS, rememberHighlightTone } from '../lib/highlight';
import type { DocumentRuntime } from '../state/runtime';
import { useShell } from '../state/shell';

function useActiveEditor(runtime: DocumentRuntime | null): Editor | null {
  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      runtime === null ? () => undefined : runtime.subscribeActiveEditor(onStoreChange),
    [runtime],
  );
  const getSnapshot = useCallback((): Editor | null => {
    const editor = runtime?.editor ?? null;
    return editor !== null && !editor.isDestroyed ? editor : null;
  }, [runtime]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

interface FormatState {
  bold: boolean;
  italic: boolean;
  strike: boolean;
  code: boolean;
  link: boolean;
  blockquote: boolean;
  listFamily: 'bullet' | 'ordered' | 'alpha' | null;
  activeTone: HighlightTone | null;
}

const IDLE_STATE: FormatState = {
  bold: false,
  italic: false,
  strike: false,
  code: false,
  link: false,
  blockquote: false,
  listFamily: null,
  activeTone: null,
};

function FormatButtons({
  editor,
  state,
}: {
  editor: Editor | null;
  state: FormatState;
}): JSX.Element {
  const [linkOpen, setLinkOpen] = useState(false);
  const [href, setHref] = useState('');
  const disabled = editor === null || !editor.isEditable;

  useEffect(() => {
    setLinkOpen(false);
    setHref('');
  }, [disabled, editor]);

  const keepFocus = (event: React.MouseEvent): void => {
    event.preventDefault();
  };

  const openLink = (): void => {
    if (editor === null) return;
    setHref(String(editor.getAttributes('link')['href'] ?? ''));
    setLinkOpen(true);
  };

  const applyLink = (): void => {
    if (editor === null) return;
    const raw = href.trim();
    if (raw.length === 0) {
      editor.chain().focus().extendMarkRange('link').unsetLink().run();
    } else {
      const normalized = /^[a-zA-Z][a-zA-Z\d+.-]*:/.test(raw) ? raw : `https://${raw}`;
      editor.chain().focus().extendMarkRange('link').setLink({ href: normalized }).run();
    }
    setLinkOpen(false);
  };

  const applyHighlight = (tone: HighlightTone): void => {
    if (editor === null) return;
    rememberHighlightTone(tone);
    if (state.activeTone === tone) {
      editor.chain().focus().unsetMark('highlight').run();
      return;
    }
    editor.chain().focus().setMark('highlight', highlightAttrs(tone)).run();
  };

  if (linkOpen && editor !== null) {
    return (
      <form
        className="nf-header-format-link"
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            setLinkOpen(false);
          }
        }}
        onSubmit={(event) => {
          event.preventDefault();
          applyLink();
        }}
      >
        <input
          className="nf-header-link-input"
          autoFocus
          value={href}
          placeholder="https://…"
          aria-label="Link URL"
          onChange={(event) => setHref(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              setLinkOpen(false);
              editor.commands.focus();
            }
          }}
        />
        <button type="submit" className="nf-header-link-apply">
          Apply
        </button>
        <button
          type="button"
          className="nf-header-link-apply"
          onMouseDown={keepFocus}
          onClick={() => {
            setLinkOpen(false);
            editor.commands.focus();
          }}
        >
          Cancel
        </button>
      </form>
    );
  }

  return (
    <div
      className="nf-header-format"
      role="group"
      aria-label="Formatting"
      data-canvas-format-bar="true"
      onMouseDown={keepFocus}
    >
      <button
        type="button"
        className="nf-header-button"
        aria-label="Bold"
        title="Bold"
        aria-pressed={state.bold}
        disabled={disabled}
        onMouseDown={keepFocus}
        onClick={() => editor?.chain().focus().toggleBold().run()}
      >
        <Bold size={13.5} strokeWidth={1.6} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="nf-header-button"
        aria-label="Italic"
        title="Italic"
        aria-pressed={state.italic}
        disabled={disabled}
        onMouseDown={keepFocus}
        onClick={() => editor?.chain().focus().toggleItalic().run()}
      >
        <Italic size={13.5} strokeWidth={1.6} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="nf-header-button"
        aria-label="Strikethrough"
        title="Strikethrough"
        aria-pressed={state.strike}
        disabled={disabled}
        onMouseDown={keepFocus}
        onClick={() => editor?.chain().focus().toggleStrike().run()}
      >
        <Strikethrough size={13.5} strokeWidth={1.6} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="nf-header-button"
        aria-label="Inline code"
        title="Inline code"
        aria-pressed={state.code}
        disabled={disabled}
        onMouseDown={keepFocus}
        onClick={() => editor?.chain().focus().toggleCode().run()}
      >
        <Code size={13.5} strokeWidth={1.6} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="nf-header-button"
        aria-label="Link"
        title="Link"
        aria-pressed={state.link}
        disabled={disabled}
        onMouseDown={keepFocus}
        onClick={openLink}
      >
        <Link2 size={13.5} strokeWidth={1.6} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="nf-header-button"
        aria-label={state.blockquote ? 'Remove quote' : 'Quote'}
        title={state.blockquote ? 'Remove quote' : 'Quote'}
        aria-pressed={state.blockquote}
        disabled={disabled}
        onMouseDown={keepFocus}
        onClick={() => {
          if (editor !== null) toggleWholeBlockquote(editor);
        }}
      >
        <Quote size={13.5} strokeWidth={1.6} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="nf-header-button"
        aria-label="Clear formatting"
        title="Clear formatting"
        disabled={disabled}
        onMouseDown={keepFocus}
        onClick={() => editor?.chain().focus().unsetAllMarks().run()}
      >
        <RemoveFormatting size={13.5} strokeWidth={1.6} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="nf-header-button"
        aria-label="Insert math"
        title="Insert math"
        disabled={disabled}
        onMouseDown={keepFocus}
        onClick={() =>
          useShell.getState().openDialog({ kind: 'math', mathKind: 'inline', latex: '', pos: null })
        }
      >
        <Sigma size={13.5} strokeWidth={1.6} aria-hidden="true" />
      </button>
      <span className="nf-header-divider" aria-hidden="true" />
      <button
        type="button"
        className="nf-header-button"
        aria-label="Bullet list"
        title="Bullet list (-)"
        aria-pressed={state.listFamily === 'bullet'}
        disabled={disabled}
        onMouseDown={keepFocus}
        onClick={() => {
          if (editor === null) return;
          if (state.listFamily === 'bullet') {
            editor.chain().focus().toggleBulletList().run();
            return;
          }
          if (editor.isActive('listItem')) {
            const pos = editor.state.selection.from;
            const tr = convertListItemTypeTransaction(editor.state, pos, pos, { kind: 'bullet' });
            if (tr !== null) {
              editor.view.dispatch(tr.scrollIntoView());
              editor.view.focus();
              return;
            }
          }
          editor.chain().focus().toggleBulletList().run();
        }}
      >
        <List size={13.5} strokeWidth={1.6} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="nf-header-button"
        aria-label="Numbered list"
        title="Numbered list (1.)"
        aria-pressed={state.listFamily === 'ordered'}
        disabled={disabled}
        onMouseDown={keepFocus}
        onClick={() => {
          if (editor === null) return;
          if (state.listFamily === 'ordered') {
            editor.chain().focus().toggleOrderedList().run();
            return;
          }
          const target: MixedListTarget = { kind: 'ordered', start: 1, listType: null };
          if (editor.isActive('listItem')) {
            const pos = editor.state.selection.from;
            const tr = convertListItemTypeTransaction(editor.state, pos, pos, target);
            if (tr !== null) {
              editor.view.dispatch(tr.scrollIntoView());
              editor.view.focus();
              return;
            }
          }
          editor.chain().focus().toggleOrderedList().updateAttributes('orderedList', { type: null }).run();
        }}
      >
        <ListOrdered size={13.5} strokeWidth={1.6} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="nf-header-button"
        aria-label="Lettered list"
        title="Lettered list (a.)"
        aria-pressed={state.listFamily === 'alpha'}
        disabled={disabled}
        onMouseDown={keepFocus}
        onClick={() => {
          if (editor === null) return;
          if (state.listFamily === 'alpha') {
            editor.chain().focus().toggleOrderedList().run();
            return;
          }
          const target: MixedListTarget = { kind: 'ordered', start: 1, listType: 'a' };
          if (editor.isActive('listItem')) {
            const pos = editor.state.selection.from;
            const tr = convertListItemTypeTransaction(editor.state, pos, pos, target);
            if (tr !== null) {
              editor.view.dispatch(tr.scrollIntoView());
              editor.view.focus();
              return;
            }
          }
          editor.chain().focus().toggleOrderedList().updateAttributes('orderedList', { type: 'a' }).run();
        }}
      >
        <span style={{ fontSize: '11.5px', fontWeight: 600, lineHeight: 1 }} aria-hidden="true">
          a.
        </span>
      </button>
      <span className="nf-header-divider" aria-hidden="true" />
      <div className="nf-header-swatches" role="group" aria-label="Highlight">
        {HIGHLIGHT_TONES.map((tone) => {
          const label = HIGHLIGHT_TONE_LABELS[tone];
          return (
            <button
              key={tone}
              type="button"
              className="nf-header-swatch"
              data-highlight-swatch={tone}
              aria-label={`Highlight ${label}`}
              title={`Highlight ${label}`}
              aria-pressed={state.activeTone === tone}
              disabled={disabled}
              onMouseDown={keepFocus}
              onClick={() => applyHighlight(tone)}
            >
              <span className="nf-header-swatch-dot" data-highlight-tone={tone} aria-hidden="true" />
            </button>
          );
        })}
        {state.activeTone === null ? null : (
          <button
            type="button"
            className="nf-header-button"
            aria-label="Remove highlight"
            title="Remove highlight"
            disabled={disabled}
            onMouseDown={keepFocus}
            onClick={() => editor?.chain().focus().unsetMark('highlight').run()}
          >
            <Eraser size={13} strokeWidth={1.6} aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}

function ActiveFormatButtons({ editor }: { editor: Editor }): JSX.Element {
  const state = useEditorState({
    editor,
    selector: ({ editor: current }): FormatState => ({
      bold: current.isActive('bold'),
      italic: current.isActive('italic'),
      strike: current.isActive('strike'),
      code: current.isActive('code'),
      link: current.isActive('link'),
      blockquote: current.isActive('blockquote'),
      listFamily: (() => {
        const $from = current.state.selection.$from;
        for (let d = $from.depth; d >= 1; d -= 1) {
          const node = $from.node(d);
          if (node.type.name === 'bulletList') return 'bullet' as const;
          if (node.type.name === 'orderedList') {
            return node.attrs['type'] === 'a' ? ('alpha' as const) : ('ordered' as const);
          }
        }
        return null;
      })(),
      activeTone:
        HIGHLIGHT_TONES.find((tone) => current.isActive('highlight', highlightAttrs(tone))) ?? null,
    }),
  });
  return <FormatButtons editor={editor} state={state} />;
}

export function CanvasFormatBar({
  runtime,
  editingEnabled,
}: {
  runtime: DocumentRuntime | null;
  editingEnabled: boolean;
}): JSX.Element | null {
  const findOpen = useShell((state) => state.findOpen);
  const editor = useActiveEditor(runtime);
  if (findOpen || !editingEnabled || runtime === null) return null;
  if (editor === null) {
    return <FormatButtons editor={null} state={IDLE_STATE} />;
  }
  return <ActiveFormatButtons editor={editor} />;
}
