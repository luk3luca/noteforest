/**
 * Lightweight `/` slash-command menu for inserting rich content nodes inside
 * an active block editor (`ActiveBlockEditor` and `PageBlockEditor`).
 */

import type { Editor } from '@tiptap/core';
import { NodeSelection } from '@tiptap/pm/state';
import {
  Code,
  Heading1,
  Heading2,
  Heading3,
  List,
  ListOrdered,
  Minus,
  Quote,
  Sigma,
  Table,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { markFormulaAutoEdit } from '../lib/formula-convert';
import { overlayOwnsCommands } from '../shell/overlay-owner';
import { convertListItemTypeTransaction, type MixedListTarget } from './lists';

export interface SlashTrigger {
  from: number;
  to: number;
  query: string;
}

/**
 * Extract an active `/query` trigger immediately before the caret, or null.
 * Only triggers at the start of a paragraph or immediately after whitespace,
 * outside code blocks and tables.
 */
export function findSlashTrigger(editor: Editor): SlashTrigger | null {
  if (!editor.isEditable || editor.isDestroyed) return null;
  if (editor.isActive('codeBlock') || editor.isActive('table') || editor.isActive('code')) {
    return null;
  }
  const { selection, doc } = editor.state;
  if (!selection.empty || selection instanceof NodeSelection) return null;
  const { $from } = selection;
  if ($from.parent.type.name !== 'paragraph') return null;
  const before = $from.parent.textBetween(0, $from.parentOffset, '\uFFFC');
  const match = /(?:^|\s)\/([a-z0-9]*)$/i.exec(before);
  if (match === null) return null;
  const query = match[1] ?? '';
  const slashLen = query.length + 1;
  return {
    from: selection.from - slashLen,
    to: selection.from,
    query: query.toLowerCase(),
  };
}

interface SlashCommandItem {
  id: string;
  label: string;
  hint: string;
  keywords: readonly string[];
  icon: JSX.Element;
  run: (editor: Editor, trigger: SlashTrigger) => void;
}

function applySlashListFamily(
  editor: Editor,
  trigger: SlashTrigger,
  target: MixedListTarget,
): void {
  editor
    .chain()
    .focus()
    .deleteRange({ from: trigger.from, to: trigger.to })
    .run();
  if (editor.isActive('listItem')) {
    const pos = editor.state.selection.from;
    const tr = convertListItemTypeTransaction(editor.state, pos, pos, target);
    if (tr !== null) {
      editor.view.dispatch(tr.scrollIntoView());
      return;
    }
  }
  if (target.kind === 'bullet') {
    editor.chain().focus().toggleBulletList().run();
    return;
  }
  editor
    .chain()
    .focus()
    .toggleOrderedList()
    .updateAttributes('orderedList', { type: target.listType ?? null })
    .run();
}

const SLASH_ITEMS: readonly SlashCommandItem[] = [
  {
    id: 'heading-1',
    label: 'Heading 1',
    hint: '#',
    keywords: ['h1', 'heading', 'title'],
    icon: <Heading1 size={14} strokeWidth={1.6} aria-hidden="true" />,
    run: (editor, trigger) => {
      if (!editor.can().setHeading({ level: 1 })) return;
      editor
        .chain()
        .focus()
        .deleteRange({ from: trigger.from, to: trigger.to })
        .setHeading({ level: 1 })
        .run();
    },
  },
  {
    id: 'heading-2',
    label: 'Heading 2',
    hint: '##',
    keywords: ['h2', 'heading', 'subtitle'],
    icon: <Heading2 size={14} strokeWidth={1.6} aria-hidden="true" />,
    run: (editor, trigger) => {
      if (!editor.can().setHeading({ level: 2 })) return;
      editor
        .chain()
        .focus()
        .deleteRange({ from: trigger.from, to: trigger.to })
        .setHeading({ level: 2 })
        .run();
    },
  },
  {
    id: 'heading-3',
    label: 'Heading 3',
    hint: '###',
    keywords: ['h3', 'heading'],
    icon: <Heading3 size={14} strokeWidth={1.6} aria-hidden="true" />,
    run: (editor, trigger) => {
      if (!editor.can().setHeading({ level: 3 })) return;
      editor
        .chain()
        .focus()
        .deleteRange({ from: trigger.from, to: trigger.to })
        .setHeading({ level: 3 })
        .run();
    },
  },
  {
    id: 'bullet-list',
    label: 'Bullet list',
    hint: '-',
    keywords: ['ul', 'bullet', 'list', 'elenco', 'simboli'],
    icon: <List size={14} strokeWidth={1.6} aria-hidden="true" />,
    run: (editor, trigger) => {
      applySlashListFamily(editor, trigger, { kind: 'bullet' });
    },
  },
  {
    id: 'ordered-list',
    label: 'Numbered list',
    hint: '1.',
    keywords: ['ol', 'ordered', 'number', 'list', 'numerato', 'numerati'],
    icon: <ListOrdered size={14} strokeWidth={1.6} aria-hidden="true" />,
    run: (editor, trigger) => {
      applySlashListFamily(editor, trigger, { kind: 'ordered', start: 1, listType: null });
    },
  },
  {
    id: 'lettered-list',
    label: 'Lettered list',
    hint: 'a.',
    keywords: ['ol', 'alpha', 'letter', 'lettered', 'list', 'lettere', 'elenco'],
    icon: <ListOrdered size={14} strokeWidth={1.6} aria-hidden="true" />,
    run: (editor, trigger) => {
      applySlashListFamily(editor, trigger, { kind: 'ordered', start: 1, listType: 'a' });
    },
  },
  {
    id: 'table',
    label: 'Table',
    hint: '3×3',
    keywords: ['table', 'tabella', 'grid'],
    icon: <Table size={14} strokeWidth={1.6} aria-hidden="true" />,
    run: (editor, trigger) => {
      editor
        .chain()
        .focus()
        .deleteRange({ from: trigger.from, to: trigger.to })
        .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
        .run();
    },
  },
  {
    id: 'inline-math',
    label: 'Inline math',
    hint: '$…$',
    keywords: ['math', 'formula', 'inline', 'latex', 'tex'],
    icon: <Sigma size={14} strokeWidth={1.6} aria-hidden="true" />,
    run: (editor, trigger) => {
      const inlineMath = editor.state.schema.nodes['inlineMath'];
      if (inlineMath === undefined) return;
      markFormulaAutoEdit(editor, trigger.from);
      const tr = editor.state.tr.replaceWith(
        trigger.from,
        trigger.to,
        inlineMath.create({ latex: '' }),
      );
      editor.view.dispatch(tr.scrollIntoView());
      editor.view.focus();
    },
  },
  {
    id: 'block-math',
    label: 'Block math',
    hint: '$$',
    keywords: ['blockmath', 'equation', 'math', 'formula', 'display', 'latex'],
    icon: <Sigma size={14} strokeWidth={1.6} aria-hidden="true" />,
    run: (editor, trigger) => {
      const blockMath = editor.state.schema.nodes['blockMath'];
      if (blockMath === undefined) return;
      const $from = editor.state.doc.resolve(trigger.from);
      const paragraphEmpty =
        $from.parent.type.name === 'paragraph' &&
        trigger.from === $from.start() &&
        trigger.to === $from.end();
      const canReplace =
        paragraphEmpty &&
        $from.depth > 0 &&
        $from.node(-1).canReplaceWith($from.index(-1), $from.indexAfter(-1), blockMath);
      if (canReplace) {
        const from = $from.before();
        markFormulaAutoEdit(editor, from);
        const tr = editor.state.tr.replaceWith(
          from,
          $from.after(),
          blockMath.create({ latex: '' }),
        );
        editor.view.dispatch(tr.scrollIntoView());
        editor.view.focus();
        return;
      }
      // Mid-paragraph or inside a listItem: delete only `/query` and insert
      // the block formula right after the current paragraph.
      const tr = editor.state.tr.delete(trigger.from, trigger.to);
      const insertPos = tr.mapping.map($from.after());
      const $insert = tr.doc.resolve(insertPos);
      if ($insert.parent.canReplaceWith($insert.index(), $insert.index(), blockMath)) {
        markFormulaAutoEdit(editor, insertPos);
        tr.insert(insertPos, blockMath.create({ latex: '' }));
        editor.view.dispatch(tr.scrollIntoView());
        editor.view.focus();
      }
    },
  },
  {
    id: 'code-block',
    label: 'Code block',
    hint: '```',
    keywords: ['code', 'codice', 'fence', 'snippet'],
    icon: <Code size={14} strokeWidth={1.6} aria-hidden="true" />,
    run: (editor, trigger) => {
      editor
        .chain()
        .focus()
        .deleteRange({ from: trigger.from, to: trigger.to })
        .toggleCodeBlock()
        .run();
    },
  },
  {
    id: 'blockquote',
    label: 'Quote',
    hint: '>',
    keywords: ['quote', 'blockquote', 'callout', 'citazione'],
    icon: <Quote size={14} strokeWidth={1.6} aria-hidden="true" />,
    run: (editor, trigger) => {
      editor
        .chain()
        .focus()
        .deleteRange({ from: trigger.from, to: trigger.to })
        .toggleBlockquote()
        .run();
    },
  },
  {
    id: 'divider',
    label: 'Divider',
    hint: '---',
    keywords: ['hr', 'divider', 'rule', 'line', 'separatore'],
    icon: <Minus size={14} strokeWidth={1.6} aria-hidden="true" />,
    run: (editor, trigger) => {
      editor
        .chain()
        .focus()
        .deleteRange({ from: trigger.from, to: trigger.to })
        .setHorizontalRule()
        .run();
    },
  },
];

export function filterSlashItems(query: string): readonly SlashCommandItem[] {
  if (query.length === 0) return SLASH_ITEMS;
  const q = query.toLowerCase();
  return SLASH_ITEMS.filter(
    (item) =>
      item.label.toLowerCase().includes(q) ||
      item.keywords.some((kw) => kw.includes(q)),
  );
}

export function SlashMenu({ editor }: { editor: Editor }): JSX.Element | null {
  const [trigger, setTrigger] = useState<SlashTrigger | null>(null);
  const [coords, setCoords] = useState<{ left: number; top: number } | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const dismissedAtRef = useRef<number | null>(null);

  const items = useMemo(
    () => (trigger === null ? [] : filterSlashItems(trigger.query)),
    [trigger],
  );

  useEffect(() => {
    setSelectedIndex(0);
  }, [trigger?.query]);

  useEffect(() => {
    const update = (): void => {
      if (overlayOwnsCommands()) {
        setTrigger(null);
        return;
      }
      const next = findSlashTrigger(editor);
      if (next === null) {
        dismissedAtRef.current = null;
        setTrigger(null);
        return;
      }
      if (dismissedAtRef.current === next.from) {
        setTrigger(null);
        return;
      }
      setTrigger(next);
      try {
        const rect = editor.view.coordsAtPos(next.to);
        const menuWidth = 224;
        const menuHeight = 280;
        const left = Math.max(8, Math.min(rect.left, window.innerWidth - menuWidth - 8));
        const top =
          rect.bottom + 6 + menuHeight > window.innerHeight
            ? Math.max(8, rect.top - menuHeight - 6)
            : rect.bottom + 6;
        setCoords({ left, top });
      } catch {
        setTrigger(null);
      }
    };

    const handleBlur = (): void => setTrigger(null);
    const handleScrollOrResize = (): void => setTrigger(null);
    editor.on('selectionUpdate', update);
    editor.on('update', update);
    editor.on('blur', handleBlur);
    window.addEventListener('scroll', handleScrollOrResize, true);
    window.addEventListener('resize', handleScrollOrResize);
    return () => {
      editor.off('selectionUpdate', update);
      editor.off('update', update);
      editor.off('blur', handleBlur);
      window.removeEventListener('scroll', handleScrollOrResize, true);
      window.removeEventListener('resize', handleScrollOrResize);
    };
  }, [editor]);

  const execute = useCallback(
    (item: SlashCommandItem) => {
      if (trigger === null) return;
      setTrigger(null);
      item.run(editor, trigger);
    },
    [editor, trigger],
  );

  useEffect(() => {
    if (trigger === null || items.length === 0) return undefined;
    let dom: HTMLElement;
    try {
      dom = editor.view.dom;
    } catch {
      return undefined;
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        event.stopImmediatePropagation();
        setSelectedIndex((prev) => (prev + 1) % items.length);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        event.stopImmediatePropagation();
        setSelectedIndex((prev) => (prev - 1 + items.length) % items.length);
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        event.stopImmediatePropagation();
        const item = items[selectedIndex];
        if (item !== undefined) execute(item);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        dismissedAtRef.current = trigger.from;
        setTrigger(null);
      }
    };
    dom.addEventListener('keydown', onKeyDown, true);
    return () => dom.removeEventListener('keydown', onKeyDown, true);
  }, [editor, trigger, items, selectedIndex, execute]);

  if (trigger === null || coords === null || items.length === 0) return null;

  return createPortal(
    <div
      className="nf-slash-menu"
      role="listbox"
      aria-label="Insert block"
      data-testid="slash-menu"
      style={{ left: `${coords.left}px`, top: `${coords.top}px` }}
      onMouseDown={(event) => event.preventDefault()}
    >
      {items.map((item, index) => (
        <button
          key={item.id}
          type="button"
          role="option"
          aria-selected={index === selectedIndex}
          className={`nf-slash-item${index === selectedIndex ? ' is-selected' : ''}`}
          onMouseEnter={() => setSelectedIndex(index)}
          onClick={() => execute(item)}
        >
          <span className="nf-slash-icon">{item.icon}</span>
          <span className="nf-slash-label">{item.label}</span>
          <span className="nf-slash-hint">{item.hint}</span>
        </button>
      ))}
    </div>,
    document.body,
  );
}
