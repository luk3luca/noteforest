/**
 * Formula DOM node view (special-text editing, area C).
 *
 * Single click keeps the existing anchor workflow (NodeSelection); double
 * click opens an in-place source editor instead of the modal math dialog.
 * Enter/blur commits `attrs.latex`, Escape cancels, and a KaTeX preview follows
 * the draft.
 *
 * In Page Edit the source is a body-mounted, viewport-clamped panel: ⌘⏎ commits
 * the formula source and the block overlay in one structural undo, while Escape
 * closes the source first and leaves the overlay open.
 *
 * A plain DOM node view is used because the source textarea must keep native
 * caret navigation: a React node view re-render reset it. While the source
 * editor is open one stable action row offers Branch from term, Copy formula
 * and Inline/Block; the row never reflows when a term selection appears.
 */

import type { Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { NodeSelection, TextSelection } from '@tiptap/pm/state';
import { toast } from 'sonner';
import { renderKatexInto } from '../../lib/katex-cache';
import { formulaTermSelection } from '../../lib/anchor-selection';
import { writeClipboardText } from '../../lib/clipboard';
import { formulaCopySource, formulaKindTarget, type FormulaKind } from '../../lib/formula-clipboard';
import {
  consumeFormulaAutoEdit,
  convertFormulaKind,
  hasPendingFormulaAutoEdit,
} from '../../lib/formula-convert';
import { unwrapFormulaSource } from '../../lib/formula-input';
import { branchFromFormulaTerm } from '../../lib/formula-term-branch';
import { isFlatMarkdownEditor } from '../../markdown/markdown-editor-registry';
import { getEditorBindings } from '../bindings';
import { subscribeEditorUi } from '../editor-ui';
import { installLocalTextKeys } from '../../lib/local-text-keys';
import { PAGE_EDIT_SHORTCUT_COMMIT_EVENT } from '../../page/page-edit-state';
import {
  openTextOnlyContextMenu,
  rememberTextControlSelection,
} from '../../lib/editor-context-menu';

const COPIED_FEEDBACK_MS = 1000;

export interface FormulaNodeViewOptions {
  editor: Editor;
  node: PMNode;
  getPos: () => number | undefined;
}

export class FormulaNodeView {
  readonly dom: HTMLElement;

  private readonly editor: Editor;
  private readonly getPos: () => number | undefined;
  private readonly block: boolean;
  private node: PMNode;
  private editing = false;
  private readonly renderHost: HTMLElement;
  private textarea: HTMLTextAreaElement | null = null;
  private preview: HTMLElement | null = null;
  private termButton: HTMLButtonElement | null = null;
  private copyButton: HTMLButtonElement | null = null;
  private copiedTimer: number | null = null;
  /** Cleanup for the current source textarea's local key handling. */
  private cleanupTextKeys: (() => void) | null = null;
  private cleanupEditorUi: (() => void) | null = null;
  /** True while the clipboard helper (which steals DOM focus) is running. */
  private copying = false;
  /**
   * True while the editor context menu owns focus. A blur caused by the menu
   * is not a commit: the source stays open with its value and selection.
   */
  private suppressBlur = false;
  /** Page Edit mounts the source as viewport-clamped chrome, not inline text. */
  private pagePanel: HTMLElement | null = null;
  /** The Page Edit overlay root the panel belongs to; null outside Page Edit. */
  private pageOverlay: HTMLElement | null = null;
  private panelFrame: number | null = null;
  private cleanupPagePanel: (() => void) | null = null;

  constructor(options: FormulaNodeViewOptions) {
    this.editor = options.editor;
    this.node = options.node;
    this.getPos = options.getPos;
    this.block = options.node.type.name === 'blockMath';
    this.dom = document.createElement(this.block ? 'div' : 'span');
    this.dom.className = 'tiptap-mathematics-render nf-formula-node';
    this.dom.dataset['type'] = this.block ? 'block-math' : 'inline-math';
    this.dom.dataset['anchorKind'] = 'formula';
    this.dom.contentEditable = 'false';
    this.renderHost = document.createElement('span');
    this.renderHost.className = 'nf-formula-render';
    this.dom.appendChild(this.renderHost);
    this.dom.addEventListener('click', this.handleClick);
    this.dom.addEventListener('nf-open-formula', this.handleOpenEvent);
    this.render();
    // An Inline/Block conversion replaces the node type, so ProseMirror mounts
    // a fresh node view. Only schedule the auto-edit check when a conversion
    // actually marked this editor, avoiding 1,000+ idle rAF callbacks on mount.
    if (hasPendingFormulaAutoEdit(this.editor)) {
      requestAnimationFrame(() => {
        if (this.editing || !this.dom.isConnected || !this.editor.isEditable) return;
        const pos = this.getPos();
        if (typeof pos === 'number' && consumeFormulaAutoEdit(this.editor, pos)) {
          this.openSource();
        }
      });
    }
  }

  update(node: PMNode): boolean {
    if (node.type.name !== this.node.type.name) return false;
    this.node = node;
    this.render();
    return true;
  }

  selectNode(): void {
    this.dom.classList.add('ProseMirror-selectednode');
  }

  deselectNode(): void {
    this.dom.classList.remove('ProseMirror-selectednode');
  }

  stopEvent(): boolean {
    return true;
  }

  ignoreMutation(): boolean {
    return true;
  }

  destroy(): void {
    this.dom.removeEventListener('click', this.handleClick);
    this.dom.removeEventListener('nf-open-formula', this.handleOpenEvent);
    this.cleanupEditorUi?.();
    this.cleanupEditorUi = null;
    this.cleanupTextKeys?.();
    this.cleanupTextKeys = null;
    this.detachPagePanel();
    if (this.copiedTimer !== null) {
      window.clearTimeout(this.copiedTimer);
      this.copiedTimer = null;
    }
  }

  /**
   * Read mode closes the in-place source editor without committing its draft.
   * The node view is the only surface outside the shell gates that owns a
   * writable text control (F1).
   */
  private syncEditMode(): void {
    if (!this.editor.isEditable && this.editing) this.closeSource();
  }

  private render(): void {
    const latex = this.latex();
    this.dom.dataset['latex'] = latex;
    const anchorIds = Array.isArray(this.node.attrs['anchorIds'])
      ? (this.node.attrs['anchorIds'] as string[])
      : [];
    if (anchorIds.length > 0) this.dom.dataset['anchorIds'] = anchorIds.join(',');
    else delete this.dom.dataset['anchorIds'];
    this.dom.classList.toggle('nf-formula-anchor', anchorIds.length > 0);
    this.dom.classList.toggle('nf-formula-node-editing', this.editing);
    if (!this.editing) renderKatexInto(this.renderHost, latex, this.block);
  }

  private latex(): string {
    const value = this.node.attrs['latex'];
    return typeof value === 'string' ? value : '';
  }

  private handleOpenEvent = (): void => {
    if (this.editing || !this.editor.isEditable) return;
    this.openSource();
  };

  private handleClick = (event: MouseEvent): void => {
    if (this.editing) return;
    const target = event.target;
    if (target instanceof Element && target.closest('.nf-formula-source-editor') !== null) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const pos = this.getPos();
    if (typeof pos !== 'number') return;
    if (this.editor.isEditable) {
      // For a full-width display formula (`blockMath`), clicking the empty
      // gutter to the right or left of the rendered KaTeX box places a real
      // blinking text caret after/before the formula (inserting a paragraph
      // when needed) instead of opening the LaTeX source editor.
      if (this.block) {
        const katexEl = this.renderHost.querySelector('.katex');
        if (katexEl instanceof HTMLElement) {
          const rect = katexEl.getBoundingClientRect();
          if (rect.width > 0) {
            if (event.clientX > rect.right + 12) {
              this.placeCaretAfterFormula(pos, true);
              this.editor.view.focus();
              return;
            }
            if (event.clientX < rect.left - 12) {
              this.placeCaretBeforeFormula(pos);
              this.editor.view.focus();
              return;
            }
          }
        }
      }
      this.openSource();
      return;
    }
    const current = this.editor.state.doc.nodeAt(pos);
    if (current === null) return;
    this.editor.view.dispatch(
      this.editor.state.tr.setSelection(NodeSelection.create(this.editor.state.doc, pos)),
    );
    this.editor.view.focus();
  };

  private openSource(): void {
    if (!this.editor.isEditable) return;
    if (this.cleanupEditorUi === null) {
      this.cleanupEditorUi = subscribeEditorUi(this.editor, () => this.syncEditMode());
    }
    this.editing = true;
    this.render();
    const source = this.buildSourceEditor();
    const overlay = this.dom.closest<HTMLElement>('.nf-page-edit-overlay');
    if (overlay !== null) {
      // Page Edit: the inline formula sits in one fragment-sized block, which
      // is far too narrow for the action row. The source is editor chrome, so
      // it becomes a viewport-clamped panel anchored to the formula instead of
      // widening or scrolling the page overlay.
      this.pageOverlay = overlay;
      this.mountPagePanel(source);
    } else {
      this.dom.replaceChildren(source);
    }
    const textarea = this.textarea;
    if (textarea !== null) {
      textarea.focus({ preventScroll: true });
      const end = textarea.value.length;
      textarea.setSelectionRange(end, end);
      const preview = this.preview;
      if (preview !== null) {
        renderKatexInto(preview, unwrapFormulaSource(textarea.value), this.block);
      }
      this.syncTerm();
      this.repositionPagePanel();
    }
  }

  private closeSource(): void {
    this.cleanupEditorUi?.();
    this.cleanupEditorUi = null;
    this.editing = false;
    this.suppressBlur = false;
    this.textarea = null;
    this.preview = null;
    this.termButton = null;
    this.copyButton = null;
    this.cleanupTextKeys?.();
    this.cleanupTextKeys = null;
    this.detachPagePanel();
    this.pageOverlay = null;
    if (this.copiedTimer !== null) {
      window.clearTimeout(this.copiedTimer);
      this.copiedTimer = null;
    }
    this.dom.replaceChildren(this.renderHost);
    this.render();
  }

  /** Page Edit formula panel: fixed and clamped to the viewport. */
  private mountPagePanel(panel: HTMLElement): void {
    panel.classList.add('nf-formula-panel-page');
    panel.dataset['pageEditExtension'] = 'true';
    document.body.appendChild(panel);
    this.pagePanel = panel;
    const request = (): void => this.requestPagePanelPosition();
    window.addEventListener('scroll', request, true);
    window.addEventListener('resize', request);
    this.cleanupPagePanel = () => {
      window.removeEventListener('scroll', request, true);
      window.removeEventListener('resize', request);
    };
    this.repositionPagePanel();
  }

  private requestPagePanelPosition(): void {
    if (this.panelFrame !== null) return;
    this.panelFrame = requestAnimationFrame(() => {
      this.panelFrame = null;
      this.repositionPagePanel();
    });
  }

  private repositionPagePanel(): void {
    const panel = this.pagePanel;
    if (panel === null || !panel.isConnected) return;
    const anchor = this.dom.getBoundingClientRect();
    const margin = 8;
    const width = Math.min(420, Math.max(280, window.innerWidth - margin * 2));
    panel.style.width = `${width}px`;
    const height = panel.offsetHeight;
    const left = Math.min(Math.max(margin, anchor.left), window.innerWidth - width - margin);
    let top = anchor.bottom + 6;
    if (top + height > window.innerHeight - margin) {
      const above = anchor.top - height - 6;
      top =
        above >= margin
          ? above
          : Math.max(margin, window.innerHeight - height - margin);
    }
    if (top < margin) top = margin;
    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;
  }

  private detachPagePanel(): void {
    if (this.panelFrame !== null) {
      cancelAnimationFrame(this.panelFrame);
      this.panelFrame = null;
    }
    this.cleanupPagePanel?.();
    this.cleanupPagePanel = null;
    const panel = this.pagePanel;
    this.pagePanel = null;
    panel?.remove();
  }

  private actionButton(label: string, testId: string): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'nf-button nf-formula-action';
    button.dataset['testid'] = testId;
    button.textContent = label;
    // Keep the textarea focused: the action row is editor chrome, not a focus
    // target of its own.
    button.addEventListener('mousedown', (event) => event.preventDefault());
    return button;
  }

  private buildSourceEditor(): HTMLElement {
    const editor = document.createElement('span');
    editor.className = 'nf-formula-source-editor';
    editor.dataset['formulaSourceEditor'] = 'true';
    editor.dataset['nfFormulaChrome'] = 'true';
    editor.addEventListener('mousedown', (event) => event.stopPropagation());

    const open = document.createElement('span');
    open.className = 'nf-formula-source-delim';
    open.setAttribute('aria-hidden', 'true');
    open.textContent = this.block ? '$$' : '$';

    const textarea = document.createElement('textarea');
    textarea.className = 'nf-textarea nf-formula-source';
    textarea.dataset['formulaSource'] = 'true';
    textarea.setAttribute('aria-label', 'Formula LaTeX source');
    textarea.spellcheck = false;
    textarea.rows = this.block ? 2 : 1;
    textarea.value = this.latex();
    this.cleanupTextKeys = installLocalTextKeys(textarea);

    interface DraftSnapshot {
      value: string;
      start: number;
      end: number;
    }
    const endPos = textarea.value.length;
    let lastSnapshot: DraftSnapshot = { value: textarea.value, start: endPos, end: endPos };
    const undoStack: DraftSnapshot[] = [];
    const redoStack: DraftSnapshot[] = [];
    const syncPreviewAndTerm = (): void => {
      if (this.preview !== null) {
        renderKatexInto(this.preview, unwrapFormulaSource(textarea.value), this.block);
      }
      this.syncTerm();
    };
    const recordDraftChange = (): void => {
      const next: DraftSnapshot = {
        value: textarea.value,
        start: textarea.selectionStart ?? textarea.value.length,
        end: textarea.selectionEnd ?? textarea.value.length,
      };
      if (next.value !== lastSnapshot.value) {
        undoStack.push(lastSnapshot);
        redoStack.length = 0;
      }
      lastSnapshot = next;
      syncPreviewAndTerm();
    };
    const applyDraftHistory = (action: 'undo' | 'redo'): void => {
      const source = action === 'undo' ? undoStack : redoStack;
      const target = action === 'undo' ? redoStack : undoStack;
      const snapshot = source.pop();
      if (snapshot === undefined) return;
      target.push({
        value: textarea.value,
        start: textarea.selectionStart ?? textarea.value.length,
        end: textarea.selectionEnd ?? textarea.value.length,
      });
      textarea.value = snapshot.value;
      textarea.setSelectionRange(snapshot.start, snapshot.end);
      lastSnapshot = snapshot;
      syncPreviewAndTerm();
    };

    textarea.addEventListener('input', recordDraftChange);
    textarea.addEventListener('nf-formula-history', (event) => {
      const action = (event as CustomEvent<{ action?: 'undo' | 'redo' }>).detail?.action;
      if (action === 'undo' || action === 'redo') applyDraftHistory(action);
    });
    textarea.addEventListener('select', () => this.syncTerm());
    textarea.addEventListener('keyup', () => this.syncTerm());
    textarea.addEventListener('mouseup', () => this.syncTerm());
    textarea.addEventListener('mousedown', (event) => {
      if (event.button === 2) rememberTextControlSelection(textarea);
    });
    textarea.addEventListener('focus', () => {
      // Returning from the menu is not a new commit condition.
      this.suppressBlur = false;
    });
    // The custom menu owns the right-click inside the source. It must neither
    // close the source nor commit the draft: the value and selection stay.
    textarea.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.suppressBlur = true;
      openTextOnlyContextMenu(
        textarea,
        { x: event.clientX, y: event.clientY },
        { onClose: () => { this.suppressBlur = false; } },
      );
    });
    textarea.addEventListener('blur', () => {
      // The menu temporarily owns focus; the draft must survive it. The
      // clipboard fallback also focuses a temporary textarea for a moment.
      if (this.copying || this.suppressBlur) return;
      this.commitSource(false);
    });
    textarea.addEventListener('keydown', (event) => {
      const mod = event.metaKey || event.ctrlKey;
      if (mod && !event.altKey && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        event.stopPropagation();
        applyDraftHistory(event.shiftKey ? 'redo' : 'undo');
        return;
      }
      const commitChord = event.key === 'Enter' && mod;
      if (commitChord && this.pageOverlay !== null) {
        // Page Edit hint: “Esc or ⌘⏎ commits”. One ⌘⏎ commits the formula
        // source and the block overlay in one structural undo. The panel is
        // body-mounted, so it forwards the chord to the overlay instead of
        // committing only the source (F3).
        event.preventDefault();
        event.stopPropagation();
        const overlay = this.pageOverlay;
        this.commitSource(false);
        overlay.dispatchEvent(new CustomEvent(PAGE_EDIT_SHORTCUT_COMMIT_EVENT));
        return;
      }
      if (event.key === 'Enter' && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        event.stopPropagation();
        this.commitSource(true);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.cancelSource();
      }
    });

    const close = document.createElement('span');
    close.className = 'nf-formula-source-delim';
    close.setAttribute('aria-hidden', 'true');
    close.textContent = this.block ? '$$' : '$';

    const actions = document.createElement('span');
    actions.className = 'nf-formula-actions';
    actions.dataset['formulaActions'] = 'true';
    actions.contentEditable = 'false';

    const termButton = isFlatMarkdownEditor(this.editor)
      ? null
      : this.actionButton('Branch from term', 'branch-from-term');
    if (termButton !== null) {
      termButton.disabled = true;
      termButton.addEventListener('click', () => this.branch());
    }
    const copyButton = this.actionButton('Copy formula', 'copy-formula');
    copyButton.addEventListener('click', () => this.copyFormula());
interface FormulaPaletteItem {
  label: string;
  title: string;
  latex: string;
  caretBack?: number;
}

const FORMULA_PALETTE_ITEMS: ReadonlyArray<FormulaPaletteItem> = [
  { label: 'a/b', title: 'Fraction', latex: '\\frac{}{}', caretBack: 3 },
  { label: '√x', title: 'Square root', latex: '\\sqrt{}', caretBack: 1 },
  { label: 'xⁿ', title: 'Superscript', latex: '^{}', caretBack: 1 },
  { label: 'xₙ', title: 'Subscript', latex: '_{}', caretBack: 1 },
  { label: '∑', title: 'Sum', latex: '\\sum_{i=1}^{n} ', caretBack: 0 },
  { label: '∫', title: 'Integral', latex: '\\int_{a}^{b} ', caretBack: 0 },
  { label: 'v⃗', title: 'Vector', latex: '\\vec{}', caretBack: 1 },
  { label: 'α', title: 'alpha', latex: '\\alpha ' },
  { label: 'β', title: 'beta', latex: '\\beta ' },
  { label: 'θ', title: 'theta', latex: '\\theta ' },
  { label: 'λ', title: 'lambda', latex: '\\lambda ' },
  { label: 'μ', title: 'mu', latex: '\\mu ' },
  { label: 'π', title: 'pi', latex: '\\pi ' },
  { label: 'σ', title: 'sigma', latex: '\\sigma ' },
  { label: '∂', title: 'Partial derivative', latex: '\\partial ' },
  { label: '∇', title: 'Nabla', latex: '\\nabla ' },
  { label: '∞', title: 'Infinity', latex: '\\infty ' },
  { label: '≤', title: 'Less or equal', latex: '\\le ' },
  { label: '≥', title: 'Greater or equal', latex: '\\ge ' },
  { label: '≠', title: 'Not equal', latex: '\\ne ' },
  { label: '≈', title: 'Approximately', latex: '\\approx ' },
  { label: '∈', title: 'Element of', latex: '\\in ' },
  { label: '→', title: 'Right arrow', latex: '\\to ' },
  { label: '⇒', title: 'Implies', latex: '\\Rightarrow ' },
];

const FORMULA_PALETTE_MORE_GROUPS: ReadonlyArray<{
  label: string;
  items: ReadonlyArray<FormulaPaletteItem>;
}> = [
  {
    label: 'Greek',
    items: [
      { label: 'γ', title: 'gamma', latex: '\\gamma ' },
      { label: 'δ', title: 'delta', latex: '\\delta ' },
      { label: 'ε', title: 'epsilon', latex: '\\varepsilon ' },
      { label: 'η', title: 'eta', latex: '\\eta ' },
      { label: 'ρ', title: 'rho', latex: '\\rho ' },
      { label: 'τ', title: 'tau', latex: '\\tau ' },
      { label: 'φ', title: 'phi', latex: '\\varphi ' },
      { label: 'ψ', title: 'psi', latex: '\\psi ' },
      { label: 'ω', title: 'omega', latex: '\\omega ' },
      { label: 'Γ', title: 'Gamma', latex: '\\Gamma ' },
      { label: 'Δ', title: 'Delta', latex: '\\Delta ' },
      { label: 'Θ', title: 'Theta', latex: '\\Theta ' },
      { label: 'Λ', title: 'Lambda', latex: '\\Lambda ' },
      { label: 'Σ', title: 'Sigma', latex: '\\Sigma ' },
      { label: 'Φ', title: 'Phi', latex: '\\Phi ' },
      { label: 'Ω', title: 'Omega', latex: '\\Omega ' },
    ],
  },
  {
    label: 'Calculus',
    items: [
      { label: '∏', title: 'Product', latex: '\\prod_{i=1}^{n} ', caretBack: 0 },
      { label: 'lim', title: 'Limit', latex: '\\lim_{x \\to } ', caretBack: 2 },
      { label: '∂/∂x', title: 'Partial fraction', latex: '\\frac{\\partial }{\\partial }', caretBack: 12 },
      { label: 'ⁿ√x', title: 'nth root', latex: '\\sqrt[]{}', caretBack: 3 },
      { label: '·', title: 'Dot product', latex: '\\cdot ' },
      { label: '×', title: 'Cross / times', latex: '\\times ' },
      { label: '÷', title: 'Divide', latex: '\\div ' },
      { label: '±', title: 'Plus-minus', latex: '\\pm ' },
      { label: '∓', title: 'Minus-plus', latex: '\\mp ' },
    ],
  },
  {
    label: 'Logic',
    items: [
      { label: '≡', title: 'Equivalent', latex: '\\equiv ' },
      { label: '≅', title: 'Congruent', latex: '\\cong ' },
      { label: '∝', title: 'Proportional', latex: '\\propto ' },
      { label: '≪', title: 'Much less', latex: '\\ll ' },
      { label: '≫', title: 'Much greater', latex: '\\gg ' },
      { label: '∀', title: 'For all', latex: '\\forall ' },
      { label: '∃', title: 'Exists', latex: '\\exists ' },
      { label: '¬', title: 'Negation', latex: '\\neg ' },
      { label: '∧', title: 'Logical AND', latex: '\\land ' },
      { label: '∨', title: 'Logical OR', latex: '\\lor ' },
      { label: '⇔', title: 'If and only if', latex: '\\iff ' },
    ],
  },
  {
    label: 'Sets & Wrap',
    items: [
      { label: '∉', title: 'Not element of', latex: '\\notin ' },
      { label: '⊂', title: 'Subset', latex: '\\subset ' },
      { label: '⊆', title: 'Subset or equal', latex: '\\subseteq ' },
      { label: '∪', title: 'Union', latex: '\\cup ' },
      { label: '∩', title: 'Intersection', latex: '\\cap ' },
      { label: '∅', title: 'Empty set', latex: '\\emptyset ' },
      { label: 'ℝ', title: 'Reals', latex: '\\mathbb{R}' },
      { label: 'ℕ', title: 'Naturals', latex: '\\mathbb{N}' },
      { label: 'ℤ', title: 'Integers', latex: '\\mathbb{Z}' },
      { label: 'ℂ', title: 'Complex', latex: '\\mathbb{C}' },
      { label: '←', title: 'Left arrow', latex: '\\leftarrow ' },
      { label: '↔', title: 'Left-right arrow', latex: '\\leftrightarrow ' },
      { label: 'x̂', title: 'Hat', latex: '\\hat{}', caretBack: 1 },
      { label: 'x̄', title: 'Bar', latex: '\\bar{}', caretBack: 1 },
      { label: 'x̃', title: 'Tilde', latex: '\\tilde{}', caretBack: 1 },
      { label: '( )', title: 'Scaled parens', latex: '\\left(  \\right)', caretBack: 8 },
      { label: 'matrix', title: '2×2 matrix', latex: '\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}', caretBack: 0 },
    ],
  },
];

    const kindButton = this.actionButton(this.block ? 'Inline' : 'Block', 'toggle-formula-kind');
    kindButton.dataset['formulaKindTarget'] = this.block ? 'inline' : 'block';
    kindButton.setAttribute(
      'aria-label',
      this.block ? 'Convert to inline formula' : 'Convert to block formula',
    );
    kindButton.title = this.block ? 'Convert to inline formula' : 'Convert to block formula';
    kindButton.addEventListener('click', () => this.toggleKind());
    const paletteButton = this.actionButton('Symbols', 'toggle-palette');
    paletteButton.setAttribute('aria-expanded', 'false');
    paletteButton.title = 'Toggle symbol and template palette';

    const palette = document.createElement('div');
    palette.className = 'nf-formula-palette';
    palette.dataset['formulaPalette'] = 'true';
    palette.hidden = true;

    const appendPaletteChip = (container: HTMLElement, item: FormulaPaletteItem): void => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'nf-formula-palette-chip';
      chip.textContent = item.label;
      chip.title = `${item.title} (${item.latex.trim()})`;
      chip.dataset['formulaSnippet'] = item.latex;
      chip.addEventListener('mousedown', (event) => event.preventDefault());
      chip.addEventListener('click', () => {
        const start = textarea.selectionStart;
        const end = textarea.selectionEnd;
        const selected = textarea.value.slice(start, end);
        let insert = item.latex;
        let nextCaret = start + insert.length - (item.caretBack ?? 0);
        if (selected.length > 0 && insert.includes('{}')) {
          const brace = insert.indexOf('{}');
          insert = `${insert.slice(0, brace + 1)}${selected}${insert.slice(brace + 1)}`;
          nextCaret = start + brace + 1 + selected.length;
        }
        textarea.setRangeText(insert, start, end, 'end');
        textarea.setSelectionRange(nextCaret, nextCaret);
        textarea.focus();
        recordDraftChange();
      });
      container.append(chip);
    };

    for (const item of FORMULA_PALETTE_ITEMS) {
      appendPaletteChip(palette, item);
    }

    const moreButton = document.createElement('button');
    moreButton.type = 'button';
    moreButton.className = 'nf-formula-palette-chip';
    moreButton.textContent = '…';
    moreButton.title = 'More symbols';
    moreButton.dataset['testid'] = 'toggle-more-symbols';
    moreButton.setAttribute('aria-expanded', 'false');
    moreButton.addEventListener('mousedown', (event) => event.preventDefault());

    const moreContainer = document.createElement('div');
    moreContainer.className = 'nf-formula-palette-more';
    moreContainer.dataset['formulaPaletteMore'] = 'true';
    moreContainer.hidden = true;
    for (const group of FORMULA_PALETTE_MORE_GROUPS) {
      const row = document.createElement('div');
      row.className = 'nf-formula-palette-group';
      const label = document.createElement('span');
      label.className = 'nf-formula-palette-group-label';
      label.textContent = group.label;
      row.append(label);
      for (const item of group.items) {
        appendPaletteChip(row, item);
      }
      moreContainer.append(row);
    }

    moreButton.addEventListener('click', () => {
      const nextOpen = moreContainer.hidden;
      moreContainer.hidden = !nextOpen;
      moreButton.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
      textarea.focus();
      this.repositionPagePanel();
    });

    palette.append(moreButton, moreContainer);
    paletteButton.addEventListener('click', () => {
      const nextOpen = palette.hidden;
      palette.hidden = !nextOpen;
      paletteButton.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
      textarea.focus();
      this.repositionPagePanel();
    });

    if (termButton === null) {
      // A Markdown guest file has no blocks or anchors, so "Branch from term"
      // would be a dead control. The row keeps Copy formula and Inline/Block.
      actions.dataset['formulaNoBranch'] = 'true';
      actions.title = 'Markdown files have no block anchors or branches.';
      actions.append(copyButton, kindButton, paletteButton);
    } else {
      actions.append(termButton, copyButton, kindButton, paletteButton);
    }
    this.termButton = termButton;
    this.copyButton = copyButton;

    const preview = document.createElement('span');
    preview.className = 'nf-formula-preview';
    preview.setAttribute('aria-hidden', 'true');

    editor.append(open, textarea, close, actions, palette, preview);
    this.textarea = textarea;
    this.preview = preview;
    return editor;
  }

  private syncTerm(): void {
    const textarea = this.textarea;
    if (textarea === null) return;
    const selected = formulaTermSelection(
      textarea.value,
      textarea.selectionStart,
      textarea.selectionEnd,
    );
    const ready = selected !== null && selected.term.trim().length > 0;
    if (this.termButton !== null) this.termButton.disabled = !ready;
  }

  private copyFormula(): void {
    const textarea = this.textarea;
    if (this.copying || textarea === null) return;
    const selectionStart = textarea.selectionStart;
    const selectionEnd = textarea.selectionEnd;
    const latex = unwrapFormulaSource(textarea.value);
    const kind: FormulaKind = this.block ? 'blockMath' : 'inlineMath';
    this.copying = true;
    void writeClipboardText(formulaCopySource(latex, kind))
      .then((ok) => {
        if (!ok || this.copyButton === null) return;
        this.copyButton.textContent = 'Copied';
        if (this.copiedTimer !== null) window.clearTimeout(this.copiedTimer);
        this.copiedTimer = window.setTimeout(() => {
          this.copiedTimer = null;
          if (this.copyButton !== null) this.copyButton.textContent = 'Copy formula';
        }, COPIED_FEEDBACK_MS);
      })
      .finally(() => {
        this.copying = false;
        // Restore the source caret after the temporary clipboard element.
        if (!this.editing || this.textarea === null) return;
        this.textarea.focus();
        this.textarea.setSelectionRange(selectionStart, selectionEnd);
        this.syncTerm();
      });
  }

  private toggleKind(): void {
    if (!this.editor.isEditable) return;
    const pos = this.getPos();
    if (typeof pos !== 'number') return;
    const current = this.editor.state.doc.nodeAt(pos);
    if (current === null) return;
    const target = formulaKindTarget(current.type.name);
    if (target === null) return;
    const latex = unwrapFormulaSource(this.textarea?.value ?? this.latex());
    // One transaction covers type, latex and selection: one undo entry. The new
    // node view reopens the source editor at the marked position.
    const converted = convertFormulaKind(this.editor, pos, target, latex);
    if (!converted.ok) {
      // The only legitimate inline-only container is a table cell; a flat
      // `doc` (Page Edit, Markdown guest) now accepts a block formula, so any
      // other rejection must not claim a table reason.
      const $pos = this.editor.state.doc.resolve(pos);
      let insideTable = false;
      for (let depth = $pos.depth; depth > 0; depth -= 1) {
        if ($pos.node(depth).type.name === 'table') {
          insideTable = true;
          break;
        }
      }
      // The Page Edit overlay mounts this node view without registering
      // bindings (R3), so the reason goes through the shared toast helper.
      toast.info(
        insideTable
          ? 'A formula inside a table cell stays inline. Move it out of the table for a block formula.'
          : 'This formula could not be converted.',
      );
    }
  }

  /** Place a real blinking text caret right before this block formula node. */
  private placeCaretBeforeFormula(pos: number | undefined): void {
    if (typeof pos !== 'number' || this.editor.isDestroyed) return;
    const { state } = this.editor;
    const prev = TextSelection.near(state.doc.resolve(pos), -1);
    if (prev instanceof TextSelection && prev.from < pos) {
      this.editor.view.dispatch(state.tr.setSelection(prev).scrollIntoView());
      return;
    }
    const $before = state.doc.resolve(pos);
    const paragraph = state.schema.nodes['paragraph'];
    if (
      paragraph !== undefined &&
      $before.parent.canReplaceWith($before.index(), $before.index(), paragraph)
    ) {
      const tr = state.tr.insert(pos, paragraph.create());
      tr.setSelection(TextSelection.create(tr.doc, pos + 1));
      this.editor.view.dispatch(tr.scrollIntoView());
    }
  }

  /** Place a real blinking text caret right after this formula node. */
  private placeCaretAfterFormula(pos: number | undefined, allowInsert = true): void {
    if (typeof pos !== 'number' || this.editor.isDestroyed) return;
    const { state } = this.editor;
    const current = state.doc.nodeAt(pos);
    if (current === null) return;
    const afterPos = pos + current.nodeSize;
    if (this.block) {
      // If a block formula is the last node in its container (doc, blockquote,
      // or listItem) or directly followed by another non-textblock atom, insert
      // a paragraph so the user lands on a visible blinking text caret.
      const $after = state.doc.resolve(afterPos);
      const paragraph = state.schema.nodes['paragraph'];
      if (
        allowInsert &&
        ($after.nodeAfter === null || !$after.nodeAfter.isTextblock) &&
        paragraph !== undefined &&
        $after.parent.canReplaceWith($after.index(), $after.index(), paragraph)
      ) {
        const tr = state.tr.insert(afterPos, paragraph.create());
        tr.setSelection(TextSelection.create(tr.doc, afterPos + 1));
        this.editor.view.dispatch(tr.scrollIntoView());
        return;
      }
      const next = TextSelection.near(state.doc.resolve(afterPos), 1);
      this.editor.view.dispatch(state.tr.setSelection(next).scrollIntoView());
      return;
    }
    const next = TextSelection.near(state.doc.resolve(afterPos), 1);
    this.editor.view.dispatch(state.tr.setSelection(next).scrollIntoView());
  }

  private commitSource(refocus: boolean): void {
    // Read mode never writes the source editor, even if a pending blur fires.
    if (!this.editor.isEditable) {
      this.closeSource();
      return;
    }
    const pos = this.getPos();
    const textarea = this.textarea;
    const next = unwrapFormulaSource(textarea?.value ?? this.latex());
    if (typeof pos === 'number' && next !== this.latex()) {
      const current = this.editor.state.doc.nodeAt(pos);
      if (current !== null && current.type.name === this.node.type.name) {
        this.editor.view.dispatch(
          this.editor.state.tr.setNodeMarkup(pos, undefined, {
            ...current.attrs,
            latex: next,
          }),
        );
      }
    }
    this.closeSource();
    if (refocus) {
      this.placeCaretAfterFormula(pos, true);
      this.editor.view.focus();
    }
  }

  private cancelSource(): void {
    const pos = this.getPos();
    this.closeSource();
    // Cancelling with Escape must not mutate the document by inserting a new
    // trailing paragraph.
    this.placeCaretAfterFormula(pos, false);
    this.editor.view.focus();
  }

  private branch(): void {
    if (!this.editor.isEditable) return;
    const pos = this.getPos();
    const textarea = this.textarea;
    const bindings = getEditorBindings(this.editor);
    if (typeof pos !== 'number' || textarea === null || bindings === null) return;
    const branched = branchFromFormulaTerm(
      bindings.runtime,
      this.editor,
      pos,
      textarea.value,
      textarea.selectionStart,
      textarea.selectionEnd,
    );
    if (branched) this.closeSource();
  }
}
