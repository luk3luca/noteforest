

/** Shared inline rename input for sidebar sections (R-08b2). */

export interface RenameTarget {
  kind: 'chapter' | 'block';
  id: string;
  value: string;
}

/** Shared inline rename state, threaded through the outline tree rows. */
export interface RenameControls {
  renaming: RenameTarget | null;
  setRenaming: (target: RenameTarget | null) => void;
  commitRename: () => void;
}

/**
 * The one inline rename field, used by chapters and blocks. Enter commits,
 * Escape cancels, blur commits (the long-standing outline behavior); clicks
 * inside the field never re-trigger the row's rename/double-click handlers.
 */
export function InlineRenameInput({
  value,
  ariaLabel,
  onChange,
  onCommit,
  onCancel,
}: {
  value: string;
  ariaLabel: string;
  onChange: (value: string) => void;
  onCommit: () => void;
  onCancel: () => void;
}): JSX.Element {
  return (
    <input
      className="nf-tree-rename"
      autoFocus
      value={value}
      aria-label={ariaLabel}
      data-tree-rename={ariaLabel}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onChange={(event) => onChange(event.target.value)}
      onBlur={onCommit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          onCommit();
        }
        if (event.key === 'Escape') {
          event.preventDefault();
          onCancel();
        }
      }}
    />
  );
}

