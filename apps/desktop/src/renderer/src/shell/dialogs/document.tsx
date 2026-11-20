// Dialog family extracted from Dialogs.tsx (R-08b2).

import { type BackupCandidateView, type TrashPreflight } from '../../../../shared/api';
import { Button } from 'react-aria-components';
import { Details } from '../Details';
import { type DocumentRuntime } from '../../state/runtime';
import { Frame } from '../DialogFrame';
import { backupMetadataLine } from '../../lib/backup-restore';
import { confirmRemoveMissingDocument, confirmTrashDocument } from '../../actions';
import { overwriteConfirmation } from '../../lib/save-failure';
import { registerRuntime } from '../../state/registry';
import { toast } from 'sonner';
import { useEffect, useState } from 'react';
import { useShell } from '../../state/shell';

export function TrashDocumentDialog({
  preflight,
  onClose,
}: {
  preflight: TrashPreflight;
  onClose: () => void;
}): JSX.Element {
  const missing = preflight.status === 'missing';
  const folder = preflight.kind === 'folder';
  const markdown = preflight.kind === 'markdown';
  const contained = preflight.contained;
  const title = missing
    ? 'Remove from recents?'
    : folder
      ? 'Move folder to Trash?'
      : markdown
        ? 'Move file to Trash?'
        : 'Move to Trash?';
  const description = missing
    ? 'This entry has no note folder. It is removed from the list; no files are deleted.'
    : folder
      ? 'The folder and everything inside it move to the Trash. You can restore them from there.'
      : markdown
        ? 'The file moves to the Trash. You can restore it from there.'
        : 'The note moves to the Trash. You can restore it from there.';
  return (
    <Frame
      title={title}
      description={description}
      size="records"
      focusSecondary
      actions={
        <>
          <Button className="nf-button" data-dialog-secondary="true" onPress={onClose}>
            Cancel
          </Button>
          <Button
            className="nf-button nf-button-danger"
            data-trash-confirm="true"
            onPress={() => {
              onClose();
              if (missing) void confirmRemoveMissingDocument(preflight);
              else void confirmTrashDocument(preflight);
            }}
          >
            {missing ? 'Remove' : 'Move to Trash'}
          </Button>
        </>
      }
    >
      <div
        className="nf-trash-summary"
        data-trash-dialog="true"
        data-trash-status={preflight.status}
        data-trash-kind={preflight.kind ?? 'note'}
      >
        <p className="nf-dialog-text" data-trash-title="true">
          “{preflight.title}”
        </p>
        {folder && contained !== undefined ? (
          <p className="nf-settings-help" data-trash-contained="true">
            {contained.notes} {contained.notes === 1 ? 'note' : 'notes'}, {contained.markdown}{' '}
            Markdown {contained.markdown === 1 ? 'file' : 'files'}, and {contained.folders}{' '}
            {contained.folders === 1 ? 'folder' : 'folders'} inside.
          </p>
        ) : null}
        {preflight.status === 'newer-schema' ? (
          <p className="nf-field-error" data-trash-newer-schema="true" role="alert">
            This note comes from a newer NoteForest. Trashing it is safe, but this version
            can’t read it.
          </p>
        ) : null}
        {preflight.liveLock ? (
          <p className="nf-field-error" data-trash-live-lock="true" role="alert">
            Another window is writing this note. Close it there and try again.
          </p>
        ) : null}
        {preflight.lock !== null ? (
          <p className="nf-settings-help" data-trash-stale-lock="true">
            A lock from an earlier session is cleared first.
          </p>
        ) : null}
        <Details value={preflight.packagePath} />
      </div>
    </Frame>
  );
}

/**
 * Unused images (DR1b): one confirm that moves the bytes to the OS Trash.
 *
 * The dialog is the preview: it re-reads the backup scan and re-plans on open,
 * so the count and the total it states are current. `Remove` moves the files
 * first and removes each record after it; a failure stops the pass and the
 * toast names how many images were handled. The files are recoverable from the
 * Trash, which is why the button is outlined danger and Cancel has focus.
 */
export function OverwriteDialog({
  runtime,
  onClose,
}: {
  runtime: DocumentRuntime;
  onClose: () => void;
}): JSX.Element {
  const confirm = overwriteConfirmation(runtime.packagePath);
  return (
    <Frame
      title={confirm.title}
      description={confirm.description}
      focusSecondary
      actions={
        <>
          <Button className="nf-button" data-dialog-secondary="true" onPress={onClose}>
            Cancel
          </Button>
          <Button
            className="nf-button nf-button-danger"
            onPress={() => {
              onClose();
              void runtime.overwriteExternal().then((outcome) => {
                if (!outcome.ok) {
                  toast.error(outcome.message ?? 'Couldn’t overwrite the file on disk.');
                }
              });
            }}
          >
            {confirm.confirmLabel}
          </Button>
        </>
      }
    >
      <p className="nf-dialog-text">“{runtime.document.title}”</p>
      <Details value={confirm.path} />
    </Frame>
  );
}

export function RestoreBackupDialog({
  runtime,
  packagePath,
  onClose,
}: {
  runtime: DocumentRuntime;
  packagePath: string;
  onClose: () => void;
}): JSX.Element {
  type ListState =
    | { status: 'loading' }
    | { status: 'ready'; backups: BackupCandidateView[] }
    | { status: 'error'; message: string; details?: string };

  const [state, setState] = useState<ListState>({ status: 'loading' });
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setState({ status: 'loading' });
    setSelected(null);
    void window.noteforest
      .listBackups(packagePath)
      .then((result) => {
        if (cancelled) return;
        if (!result.ok) {
          setState({ status: 'error', message: result.message, details: result.details });
          return;
        }
        setState({ status: 'ready', backups: result.backups });
        setSelected(result.backups.find((backup) => backup.valid)?.sourcePath ?? null);
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        setState({
          status: 'error',
          message: cause instanceof Error ? cause.message : String(cause),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [packagePath]);

  const usable =
    state.status === 'ready' ? state.backups.filter((backup) => backup.valid) : [];

  const restore = async (): Promise<void> => {
    if (selected === null) return;
    setBusy(true);
    setError(null);
    try {
      const result = await runtime.restoreBackup(selected);
      if (!result.ok) {
        if (result.canceled !== true) {
          setError(result.message ?? 'Could not restore the backup.');
        }
        return;
      }
      onClose();
      const shell = useShell.getState();
      shell.setLibrary(result.library);
      if (result.snapshot !== undefined) {
        registerRuntime(result.snapshot, undefined, undefined);
        shell.openTab({
          packagePath: result.snapshot.packagePath,
          title: result.snapshot.document.title,
        });
        toast.success('Restored a backup.');
      } else {
        toast.success(`Restored a backup to ${result.packagePath}`);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Frame
      title="Restore backup"
      description="Restores a copy. The current file is not changed."
      size="records"
      actions={
        <>
          <Button className="nf-button" onPress={onClose} isDisabled={busy}>
            Cancel
          </Button>
          {usable.length > 0 ? (
            <Button
              className="nf-button nf-button-primary"
              isDisabled={busy || selected === null}
              onPress={() => void restore()}
            >
              {busy ? 'Restoring…' : 'Restore copy…'}
            </Button>
          ) : null}
        </>
      }
    >
      {state.status === 'loading' ? (
        <p className="nf-dialog-text">Reading backups…</p>
      ) : null}

      {state.status === 'error' ? (
        <>
          <p className="nf-dialog-text" role="alert" data-restore-error="true">
            {state.message}
          </p>
          {state.details === undefined ? null : <Details value={state.details} />}
        </>
      ) : null}

      {state.status === 'ready' && usable.length === 0 ? (
        <div className="nf-backup-empty" data-backup-empty="true">
          <p className="nf-backup-empty-title">No usable backups</p>
          <p className="nf-dialog-note">
            No backup yet. Save the note as a copy instead.
          </p>
        </div>
      ) : null}

      {state.status === 'ready' && usable.length > 0 ? (
        <fieldset className="nf-fieldset" data-restore-backup="true">
          <legend className="nf-legend">Backups, newest first</legend>
          <div className="nf-backup-list">
            {state.backups.map((backup) => (
              <label
                key={backup.sourcePath}
                className={`nf-backup-row${backup.valid ? '' : ' nf-backup-row-invalid'}`}
                data-backup-row="true"
                data-backup-valid={backup.valid ? 'true' : 'false'}
                data-backup-kind={backup.kind}
                data-backup-created={backup.createdAt}
                data-backup-revision={String(backup.revision)}
                data-backup-blocks={String(backup.blockCount)}
                data-backup-title={backup.title}
                data-backup-source={backup.sourcePath}
              >
                <input
                  type="radio"
                  name="restore-backup"
                  data-backup-select="true"
                  checked={selected === backup.sourcePath}
                  disabled={!backup.valid || busy}
                  onChange={() => setSelected(backup.sourcePath)}
                />
                <span className="nf-backup-copy">
                  <span className="nf-backup-title">
                    {backup.title.length > 0 ? backup.title : 'Untitled'}
                  </span>
                  <span className="nf-backup-meta">{backupMetadataLine(backup)}</span>
                  {backup.valid ? null : (
                    <span className="nf-backup-invalid">
                      Unusable: {backup.error ?? 'invalid backup'}
                    </span>
                  )}
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}

      {error !== null ? (
        <p className="nf-dialog-text nf-dialog-error" role="alert" data-restore-error="true">
          {error}
        </p>
      ) : null}
    </Frame>
  );
}

