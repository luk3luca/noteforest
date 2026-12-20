import { Bold, Code, Eraser, GitBranch, Italic, Link2, Quote, RemoveFormatting, Sigma, Strikethrough } from 'lucide-react';
import { useEditorState } from '@tiptap/react';
import { BubbleMenu } from '@tiptap/react/menus';
import type { Editor } from '@tiptap/core';
import { NodeSelection } from '@tiptap/pm/state';
import { HIGHLIGHT_TONES, type HighlightTone } from '@noteforest/core';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { getEditorBindings } from './bindings';
import { highlightAttrs } from './highlight-mark';
import { toggleWholeBlockquote } from '../lib/blockquote';
import { HIGHLIGHT_TONE_LABELS, lastHighlightTone, rememberHighlightTone } from '../lib/highlight';
import { ariaKeyshortcuts, shortcutHint } from '../../../shared/shortcuts';
import { useShell } from '../state/shell';
import { overlayOwnsCommands, useOverlayOwnsCommands } from '../shell/overlay-owner';

interface ToolbarProps {
  editor: Editor;
  /**
   * `markdown` hides forest-only actions (branch from selection) and the math
   * dialog, which targets a NoteForest block. The formatting/link controls and
   * the bubble behavior are the same surface.
   */
  variant?: 'forest' | 'markdown';
}

export function SelectionToolbar({ editor, variant = 'forest' }: ToolbarProps): JSX.Element | null {
  const [linkOpen, setLinkOpen] = useState(false);
  const [href, setHref] = useState('');
  // A modal surface owns the command channel (Settings/dialog, palette, Export
  // sheet). Subscribing here is what re-renders the bubble when that changes:
  // the check in `shouldShow` runs on an editor transaction, and opening a
  // dialog dispatches none.
  const overlayOpen = useOverlayOwnsCommands();

  const resetLink = useCallback((): void => {
    setLinkOpen(false);
    setHref('');
  }, []);

  // A new selection always starts from the buttons: the previous link form is
  // stale target state and must not survive the bubble hiding or a move.
  useEffect(() => {
    editor.on('selectionUpdate', resetLink);
    return () => {
      editor.off('selectionUpdate', resetLink);
    };
  }, [editor, resetLink]);

  const menuOptions = useMemo(() => ({ onHide: resetLink }), [resetLink]);

  const openLink = (): void => {
    setHref(String(editor.getAttributes('link')['href'] ?? ''));
    setLinkOpen(true);
  };

  const applyLink = (): void => {
    const raw = href.trim();
    if (raw.length === 0) {
      editor.chain().focus().extendMarkRange('link').unsetLink().run();
    } else {
      // Prepend https:// for bare domains (e.g. `example.com`) so saved links
      // pass `isSafeHref` in StaticBlockContent and Page/PDF instead of degrading
      // into inert spans.
      const normalized = /^[a-zA-Z][a-zA-Z\d+.-]*:/.test(raw) ? raw : `https://${raw}`;
      editor.chain().focus().extendMarkRange('link').setLink({ href: normalized }).run();
    }
    setLinkOpen(false);
  };

  // The tone the whole selection already carries (TipTap's `isActive` with
  // attributes is `rangeHasMark` for a range). Mixed or absent → none pressed.
  // A selector subscription is required: TipTap v3 does not re-render on every
  // transaction, so a stored mark change would otherwise leave a stale row.
  const toolbarState = useEditorState({
    editor,
    selector: ({ editor: current }) => ({
      activeTone:
        HIGHLIGHT_TONES.find((tone) => current.isActive('highlight', highlightAttrs(tone))) ?? null,
      bold: current.isActive('bold'),
      italic: current.isActive('italic'),
      strike: current.isActive('strike'),
      code: current.isActive('code'),
      link: current.isActive('link'),
      blockquote: current.isActive('blockquote'),
    }),
  });
  const activeTone = toolbarState.activeTone;

  const applyHighlight = (tone: HighlightTone): void => {
    rememberHighlightTone(tone);
    editor.chain().focus().setMark('highlight', highlightAttrs(tone)).run();
  };

  const removeHighlight = (): void => {
    editor.chain().focus().unsetMark('highlight').run();
  };

  // Behind a modal the bubble is not a surface the user can reach: its buttons
  // would stay in the tree, invisible and still reachable by VoiceOver and by a
  // strict locator. Leaving the tree (not just hiding) is what the store
  // subscription above buys; the live check in `shouldShow` covers any
  // evaluation that arrives before this render.
  if (overlayOpen) return null;

  return (
    <BubbleMenu
      editor={editor}
      className="nf-bubble"
      data-testid="selection-toolbar"
      options={menuOptions}
      // The formatting surface, inside and outside a table cell: the table
      // management bar is a separate surface and never formats. The default
      // "non-empty selection" rule stays. A formula NodeSelection is owned by
      // the formula action row, and an open formula source editor must keep the
      // textarea focus and its caret.
      shouldShow={({ editor: current, state }) => {
        if (overlayOwnsCommands()) return false;
        if (!current.isEditable || state.selection.empty) return false;
        const selection = state.selection;
        if (selection instanceof NodeSelection) {
          return false;
        }
        try {
          if (current.isDestroyed || current.view.dom.querySelector('.nf-formula-node-editing') !== null) {
            return false;
          }
        } catch {
          return false;
        }
        return true;
      }}
    >
      {linkOpen ? (
        <form
          className="nf-bubble-link"
          onSubmit={(event) => {
            event.preventDefault();
            applyLink();
          }}
        >
          <input
            className="nf-bubble-input"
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
          <button type="submit" className="nf-bubble-button">
            Apply
          </button>
        </form>
      ) : (
        <div
          className="nf-bubble-row"
          onMouseDown={(event) => {
            if (!(event.target instanceof HTMLInputElement)) event.preventDefault();
          }}
        >
          {variant === 'markdown' ? null : (
            <button
              type="button"
              className="nf-bubble-button nf-bubble-branch"
              aria-label="Branch from selection"
              title={`Branch from selection (${shortcutHint('branch-from-selection')})`}
              data-action="branch-from-selection"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => getEditorBindings(editor)?.branchFromSelection()}
            >
              <GitBranch size={14} strokeWidth={1.5} aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            className="nf-bubble-button"
            aria-label="Bold"
            aria-pressed={toolbarState.bold}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => editor.chain().focus().toggleBold().run()}
          >
            <Bold size={14} strokeWidth={1.5} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="nf-bubble-button"
            aria-label="Italic"
            aria-pressed={toolbarState.italic}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => editor.chain().focus().toggleItalic().run()}
          >
            <Italic size={14} strokeWidth={1.5} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="nf-bubble-button"
            aria-label="Strikethrough"
            aria-pressed={toolbarState.strike}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => editor.chain().focus().toggleStrike().run()}
          >
            <Strikethrough size={14} strokeWidth={1.5} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="nf-bubble-button"
            aria-label="Inline code"
            aria-pressed={toolbarState.code}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => editor.chain().focus().toggleCode().run()}
          >
            <Code size={14} strokeWidth={1.5} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="nf-bubble-button"
            aria-label="Link"
            aria-pressed={toolbarState.link}
            onMouseDown={(event) => event.preventDefault()}
            onClick={openLink}
          >
            <Link2 size={14} strokeWidth={1.5} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="nf-bubble-button"
            aria-label={toolbarState.blockquote ? 'Remove quote' : 'Quote'}
            title={toolbarState.blockquote ? 'Remove quote' : 'Quote'}
            aria-pressed={toolbarState.blockquote}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => toggleWholeBlockquote(editor)}
          >
            <Quote size={14} strokeWidth={1.5} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="nf-bubble-button"
            aria-label="Clear formatting"
            title="Clear formatting"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => editor.chain().focus().unsetAllMarks().run()}
          >
            <RemoveFormatting size={14} strokeWidth={1.5} aria-hidden="true" />
          </button>
          {variant === 'markdown' ? null : (
            <button
              type="button"
              className="nf-bubble-button"
              aria-label="Insert math"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() =>
                useShell.getState().openDialog({ kind: 'math', mathKind: 'inline', latex: '', pos: null })
              }
            >
              <Sigma size={14} strokeWidth={1.5} aria-hidden="true" />
            </button>
          )}
          {variant === 'markdown' ? null : (
            <>
              <span className="nf-bubble-divider" aria-hidden="true" />
              <div
                className="nf-bubble-highlights"
                role="group"
                aria-label="Highlight"
                data-highlight-swatches="true"
              >
                {activeTone === null ? null : (
                  <button
                    type="button"
                    className="nf-bubble-button"
                    aria-label="Remove highlight"
                    title="Remove highlight"
                    data-highlight-remove="true"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={removeHighlight}
                  >
                    <Eraser size={14} strokeWidth={1.5} aria-hidden="true" />
                  </button>
                )}
                {HIGHLIGHT_TONES.map((tone) => {
                  const label = HIGHLIGHT_TONE_LABELS[tone];
                  const isLast = tone === lastHighlightTone();
                  return (
                    <button
                      key={tone}
                      type="button"
                      className="nf-bubble-swatch"
                      data-highlight-swatch={tone}
                      aria-label={`${label} highlight`}
                      aria-pressed={activeTone === tone}
                      aria-keyshortcuts={isLast ? ariaKeyshortcuts(['highlight']) : undefined}
                      title={isLast ? `${label} highlight (${shortcutHint('highlight')})` : `${label} highlight`}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => applyHighlight(tone)}
                    />
                  );
                })}
              </div>
            </>
          )}
        </div>
      )}
    </BubbleMenu>
  );
}
