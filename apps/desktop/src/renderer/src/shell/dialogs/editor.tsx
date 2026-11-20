// Dialog family extracted from Dialogs.tsx (R-08b2).

import { Button, Input, TextArea } from 'react-aria-components';
import { type DocumentRuntime } from '../../state/runtime';
import { formulaNodeAt, formulaTermBinding, formulaTermSelection, formulaTermSelector, type FormulaTermSelection } from '../../lib/anchor-selection';
import { Frame } from '../DialogFrame';
import { activeRuntime, report } from '../../actions';
import { errorToast } from '../../lib/toast-details';
import { toast } from 'sonner';
import { useRef, useState } from 'react';

export function LinkDialog({ initial, onClose }: { initial: string; onClose: () => void }): JSX.Element {
  const [href, setHref] = useState(initial);
  const apply = (): void => {
    const target = activeRuntime()?.editor;
    if (target !== null && target !== undefined) {
      const value = href.trim();
      if (value.length === 0) target.chain().focus().extendMarkRange('link').unsetLink().run();
      else target.chain().focus().extendMarkRange('link').setLink({ href: value }).run();
    }
    onClose();
  };
  return (
    <Frame
      title="Link"
      description="Add a link to the selected text."
      actions={
        <>
          <Button className="nf-button" onPress={onClose}>Cancel</Button>
          <Button className="nf-button nf-button-primary" onPress={apply}>Apply</Button>
        </>
      }
    >
      <label className="nf-field">
        <span className="nf-field-label">URL</span>
        <Input
          className="nf-input"
          autoFocus
          value={href}
          placeholder="https://…"
          onChange={(event) => setHref(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              apply();
            }
          }}
        />
      </label>
    </Frame>
  );
}

export function MathDialog({
  mathKind,
  latex,
  pos,
  onClose,
}: {
  mathKind: 'inline' | 'block';
  latex: string;
  pos: number | null;
  onClose: () => void;
}): JSX.Element {
  const [kind, setKind] = useState(mathKind);
  const [value, setValue] = useState(latex);
  const [termSelection, setTermSelection] = useState<FormulaTermSelection | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const readTermSelection = (source: string): FormulaTermSelection | null => {
    const element = textareaRef.current;
    if (element === null) return null;
    return formulaTermSelection(source, element.selectionStart, element.selectionEnd);
  };

  const syncTermSelection = (source: string): void => {
    setTermSelection(readTermSelection(source));
  };

  /** Write the current formula into the editor; false when it cannot apply. */
  const writeFormula = (next: string): boolean => {
    const editor = activeRuntime()?.editor;
    if (editor === null || editor === undefined || pos === null) return false;
    if (next.trim().length === 0) return false;
    return kind === 'inline'
      ? editor.chain().focus().updateInlineMath({ latex: next, pos }).run()
      : editor.chain().focus().updateBlockMath({ latex: next, pos }).run();
  };

  const apply = (): void => {
    const clean = value.trim();
    if (clean.length > 0) {
      if (pos !== null) {
        writeFormula(clean);
      } else {
        const editor = activeRuntime()?.editor;
        if (editor !== null && editor !== undefined) {
          if (kind === 'inline') editor.chain().focus().insertInlineMath({ latex: clean }).run();
          else editor.chain().focus().insertBlockMath({ latex: clean }).run();
        }
      }
    }
    onClose();
  };

  const branchFromTerm = (): void => {
    const element = textareaRef.current;
    const selected =
      element === null
        ? termSelection
        : formulaTermSelection(value, element.selectionStart, element.selectionEnd);
    if (pos === null || selected === null || selected.term.trim().length === 0) return;
    const runtime = activeRuntime();
    const editor = runtime?.editor ?? null;
    if (runtime === null || editor === null) {
      toast.error('Open a note before branching from a term.');
      onClose();
      return;
    }
    const location = formulaNodeAt(editor, pos);
    if (location === null) {
      toast.error('The formula isn’t in the note any more. Close the dialog and try again.');
      onClose();
      return;
    }
    // Branch from exactly what the user sees. If the dialog source changed,
    // apply it first so the selected term exists in the canonical formula.
    if (value !== location.latex) {
      if (!writeFormula(value)) {
        toast.error('The formula wasn’t updated. Check the LaTeX and try again.');
        return;
      }
    }
    const updated = formulaNodeAt(editor, pos) ?? location;
    const selection = {
      kind: 'formula' as const,
      blockId: updated.blockId,
      binding: formulaTermBinding(updated.nodePath, selected),
      selector: formulaTermSelector(selected),
    };
    onClose();
    report(runtime.branchFromSelection(selection));
  };

  const showTermAction =
    pos !== null && termSelection !== null && termSelection.term.trim().length > 0;

  return (
    <Frame
      title={pos === null ? 'Insert math' : 'Edit math'}
      description="LaTeX only. Nothing is loaded from the web."
      actions={
        <>
          <Button className="nf-button" onPress={onClose}>Cancel</Button>
          {showTermAction ? (
            <Button
              className="nf-button"
              data-testid="branch-from-term"
              onPress={branchFromTerm}
            >
              Branch from term
            </Button>
          ) : null}
          <Button className="nf-button nf-button-primary" onPress={apply}>Apply</Button>
        </>
      }
    >
      <label className="nf-field">
        <span className="nf-field-label">LaTeX</span>
        <TextArea
          ref={textareaRef}
          className="nf-input nf-textarea"
          autoFocus
          value={value}
          placeholder="\\lambda^2 + \\mu^2"
          onChange={(event) => {
            setValue(event.target.value);
            syncTermSelection(event.target.value);
          }}
          onSelect={() => syncTermSelection(value)}
          onKeyUp={() => syncTermSelection(value)}
          onMouseUp={() => syncTermSelection(value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              apply();
            }
          }}
        />
      </label>
      <div className="nf-inline-radios">
        <label className="nf-radio">
          <input type="radio" checked={kind === 'inline'} onChange={() => setKind('inline')} /> Inline
        </label>
        <label className="nf-radio">
          <input type="radio" checked={kind === 'block'} onChange={() => setKind('block')} /> Display
        </label>
      </div>
      {pos !== null ? (
        <p className="nf-dialog-note">
          Select part of the LaTeX to branch from that term.
        </p>
      ) : null}
    </Frame>
  );
}

export function ImageAltDialog({
  runtime,
  blockId,
  path,
  alt,
  onClose,
}: {
  runtime: DocumentRuntime;
  blockId: string;
  path: number[];
  alt: string;
  onClose: () => void;
}): JSX.Element {
  const [value, setValue] = useState(alt);
  const [saving, setSaving] = useState(false);

  const save = (): void => {
    setSaving(true);
    void runtime
      .setImageAlt(blockId, path, value)
      .then((outcome) => {
        if (outcome.ok) {
          onClose();
          return;
        }
        errorToast(outcome.message ?? 'Couldn’t save the alt text.', outcome.details);
        setSaving(false);
      })
      .catch((error: unknown) => {
        toast.error(error instanceof Error ? error.message : 'Couldn’t save the alt text.');
        setSaving(false);
      });
  };

  return (
    <Frame
      title="Image alt text"
      description="Describe the image. Leave it empty if it is decorative."
      actions={
        <>
          <Button className="nf-button" onPress={onClose} isDisabled={saving}>
            Cancel
          </Button>
          <Button
            className="nf-button nf-button-primary"
            onPress={save}
            isDisabled={saving}
          >
            Save
          </Button>
        </>
      }
    >
      <Input
        className="nf-input"
        aria-label="Alt text"
        value={value}
        autoFocus
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            save();
          }
        }}
      />
    </Frame>
  );
}
