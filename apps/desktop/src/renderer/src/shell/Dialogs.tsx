import { Button } from 'react-aria-components';
import { Details, DetailsDialog } from './Details';
import { Frame } from './DialogFrame';
import { HealthRepairDialog } from './HealthRepairDialog';
import { SettingsDialog } from './SettingsDialog';
import { TableSizeDialog } from './TableSizeDialog';
import { blockTitle } from '../lib/tree';
import { closeTab, renameChapter, renameDocument, report } from '../actions';
import { errorToast } from '../lib/toast-details';
import { getRuntime, useRuntime } from '../state/registry';
import { overwriteMarkdownFile, reloadMarkdownFromDisk } from '../markdown/markdown-save';
import { resolveDialogRuntime } from './dialog-target';
import { toast } from 'sonner';
import { useEffect } from 'react';
import { useShell } from '../state/shell';
import { NewLibraryDialog, UnusedImagesDialog, NewFolderDialog, RenameFolderDialog, MoveVaultEntryDialog } from './dialogs/library.js';
import { TrashDocumentDialog, OverwriteDialog, RestoreBackupDialog } from './dialogs/document.js';
import { LinkReferenceDialog, MoveDialog, DeleteBlockDialog, DeleteChapterDialog, RenameDialog } from './dialogs/block.js';
import { LinkDialog, MathDialog, ImageAltDialog } from './dialogs/editor.js';

function AutoCloseDialog({ onClose }: { onClose: () => void }): null {
  useEffect(() => {
    onClose();
  }, [onClose]);
  return null;
}

export function Dialogs(): JSX.Element | null {
  const dialog = useShell((state) => state.dialog);
  const close = useShell((state) => state.closeDialog);
  const activeTab = useShell((state) => state.activeTab);
  const { runtime } = useRuntime(activeTab);

  if (dialog === null) return null;
  // Settings is app-level (S2-1): it opens with zero documents, before the
  // per-document dialog gate. Document-only sections are disabled inside.
  if (dialog.kind === 'settings') {
    return <SettingsDialog onClose={close} initialPage={dialog.page} />;
  }
  // D25: the one-line technical surface for a toast (opened by the toast host,
  // batch C). It is a Frame dialog like every other.
  if (dialog.kind === 'details') {
    return <DetailsDialog value={dialog.value} onClose={close} />;
  }
  // Library creation is app-level and works with no document open.
  if (dialog.kind === 'new-library') {
    return <NewLibraryDialog onClose={close} />;
  }
  // Move to Trash targets a library row and may be opened for a closed or
  // missing package; it must not require an active document.
  if (dialog.kind === 'trash-document') {
    return <TrashDocumentDialog preflight={dialog.preflight} onClose={close} />;
  }
  // Vault entries (folders, guest files) are app-level: these dialogs work with
  // no document open and never need a runtime.
  if (dialog.kind === 'new-folder') {
    return <NewFolderDialog parentPath={dialog.parentPath} onClose={close} />;
  }
  if (dialog.kind === 'rename-folder') {
    return (
      <RenameFolderDialog
        folderPath={dialog.path}
        initial={dialog.name}
        onClose={close}
      />
    );
  }
  if (dialog.kind === 'move-vault-entry') {
    return (
      <MoveVaultEntryDialog
        path={dialog.path}
        name={dialog.name}
        entryKind={dialog.entryKind}
        onClose={close}
      />
    );
  }
  // A Markdown guest file has no runtime. A dirty close asks Save / Don't Save
  // / Cancel, exactly like a note; Save runs the atomic write before closing.
  if (dialog.kind === 'markdown-close') {
    const tab = useShell.getState().tabs.find((item) => item.packagePath === dialog.path);
    return (
      <Frame
        title="Close file?"
        description="This file has unsaved changes."
        focusSecondary
        actions={
          <>
            <Button className="nf-button" data-dialog-secondary="true" onPress={close}>Cancel</Button>
            <Button
              className="nf-button nf-button-danger"
              data-markdown-close-discard="true"
              onPress={() => {
                close();
                void closeTab(dialog.path, { force: true, save: false });
              }}
            >
              Don’t Save
            </Button>
            <Button
              className="nf-button nf-button-primary"
              data-markdown-close-save="true"
              onPress={() => {
                close();
                void closeTab(dialog.path, { force: true, save: true });
              }}
            >
              Save
            </Button>
          </>
        }
      >
        <p className="nf-dialog-text">{tab?.title ?? 'This Markdown file'}</p>
      </Frame>
    );
  }
  // The only destructive guest-file choice. Reload discards the local edits;
  // Overwrite keeps them and replaces the external version; Esc/Cancel writes
  // nothing and leaves the conflict flagged.
  if (dialog.kind === 'markdown-conflict') {
    const tab = useShell.getState().tabs.find((item) => item.packagePath === dialog.path);
    return (
      <Frame
        title="This file changed on disk"
        description="Another app wrote this file. Nothing has been overwritten."
        focusSecondary
        actions={
          <>
            <Button className="nf-button" data-dialog-secondary="true" onPress={close}>Cancel</Button>
            <Button
              className="nf-button"
              data-markdown-conflict-reload="true"
              onPress={() => {
                close();
                void reloadMarkdownFromDisk(dialog.path).then((outcome) => {
                  if (outcome.status === 'failed') toast.error(outcome.message);
                });
              }}
            >
              Reload
            </Button>
            <Button
              className="nf-button nf-button-danger"
              data-markdown-conflict-overwrite="true"
              onPress={() => {
                close();
                void overwriteMarkdownFile(dialog.path).then((outcome) => {
                  if (outcome.status === 'failed') {
                    errorToast(outcome.message, outcome.details);
                  } else if (outcome.status === 'missing') {
                    toast.error('This file is no longer on disk. Nothing was written.');
                  }
                });
              }}
            >
              Overwrite
            </Button>
          </>
        }
      >
        <p className="nf-dialog-text">{tab?.title ?? 'This Markdown file'}</p>
        <p className="nf-settings-help">
          Reload discards your edits. Overwrite keeps a backup of the version on disk.
        </p>
        <Details value={dialog.path} />
      </Frame>
    );
  }
  // The dialog reads the live store, so a target that disappeared (the tab was
  // closed behind it) is detected here. A dialog that cannot render its target
  // must close itself: returning null would keep `useShell.dialog` set and
  // deadlock every global shortcut and native menu command.
  const resolution = resolveDialogRuntime(dialog, runtime, getRuntime);
  if (resolution.status === 'missing') {
    return <AutoCloseDialog onClose={close} />;
  }
  const target = resolution.runtime;

  if (dialog.kind === 'close-tab') {
    // Not tied to the active document: closing a dirty note tab from a
    // Markdown or recovery tab must still work.
    const tab = useShell.getState().tabs.find((item) => item.packagePath === dialog.packagePath);
    return (
      <Frame
        title="Close tab?"
        description="This tab has unsaved changes."
        focusSecondary
        actions={
          <>
            <Button className="nf-button" data-dialog-secondary="true" onPress={close}>Cancel</Button>
            <Button
              className="nf-button nf-button-danger"
              onPress={() => {
                close();
                void closeTab(dialog.packagePath, { force: true, save: false });
              }}
            >
              Don’t Save
            </Button>
            <Button
              className="nf-button nf-button-primary"
              onPress={() => {
                close();
                void closeTab(dialog.packagePath, { force: true, save: true });
              }}
            >
              Save
            </Button>
          </>
        }
      >
        <p className="nf-dialog-text">{tab?.title ?? 'This note'}</p>
      </Frame>
    );
  }

  if (dialog.kind === 'health-issue') {
    if (target === null) return <AutoCloseDialog onClose={close} />;
    return (
      <HealthRepairDialog runtime={target} rowId={dialog.rowId} onClose={close} />
    );
  }

  if (dialog.kind === 'unused-images') {
    if (target === null) return <AutoCloseDialog onClose={close} />;
    return (
      <UnusedImagesDialog
        runtime={target}
        packagePath={dialog.packagePath}
        assetIds={dialog.assetIds}
        onClose={close}
      />
    );
  }

  if (dialog.kind === 'reload-from-disk') {
    // Pinned to its own package: it may be a background note tab while another
    // tab owns the screen.
    if (target === null) return <AutoCloseDialog onClose={close} />;
    return (
      <Frame
        title="Reload from disk?"
        description="Unsaved changes in this window are discarded. The file on disk is not changed."
        focusSecondary
        actions={
          <>
            <Button className="nf-button" data-dialog-secondary="true" onPress={close}>Cancel</Button>
            <Button
              className="nf-button nf-button-danger"
              onPress={() => {
                close();
                void target.reloadFromDisk().then((outcome) => {
                  if (!outcome.ok) {
                    errorToast(outcome.message ?? 'Couldn’t reload the note.', outcome.details);
                  }
                });
              }}
            >
              Reload from disk
            </Button>
          </>
        }
      >
        <p className="nf-dialog-text">“{target.document.title}”</p>
        <Details value={target.packagePath} />
      </Frame>
    );
  }

  if (dialog.kind === 'overwrite-external') {
    if (target === null) return <AutoCloseDialog onClose={close} />;
    return <OverwriteDialog runtime={target} onClose={close} />;
  }

  if (dialog.kind === 'restore-backup') {
    if (target === null) return <AutoCloseDialog onClose={close} />;
    return (
      <RestoreBackupDialog
        runtime={target}
        packagePath={dialog.packagePath}
        onClose={close}
      />
    );
  }

  if (target === null) {
    return (
      <Frame
        title="No note open"
        actions={<Button className="nf-button" onPress={close}>Close</Button>}
      >
        <p className="nf-dialog-text">Open a note first.</p>
      </Frame>
    );
  }

  const document = target.document;

  if (dialog.kind === 'move') {
    return (
      <MoveDialog
        runtime={target}
        blockId={dialog.blockId}
        onClose={close}
      />
    );
  }

  if (dialog.kind === 'delete-block') {
    return <DeleteBlockDialog runtime={target} blockId={dialog.blockId} onClose={close} />;
  }

  if (dialog.kind === 'link-reference') {
    return (
      <LinkReferenceDialog
        runtime={target}
        sourceBlockId={dialog.blockId}
        sourceAnchorId={dialog.anchorId}
        onClose={close}
      />
    );
  }

  if (dialog.kind === 'image-alt') {
    return (
      <ImageAltDialog
        runtime={target}
        blockId={dialog.blockId}
        path={dialog.path}
        alt={dialog.alt}
        onClose={close}
      />
    );
  }

  if (dialog.kind === 'delete-branch') {
    return (
      <Frame
        title="Detach from parent?"
        description="The block becomes top-level in its chapter. Its content is kept."
        actions={
          <>
            <Button className="nf-button" onPress={close}>Cancel</Button>
            <Button
              className="nf-button nf-button-primary"
              onPress={() => {
                close();
                report(target.deleteBranch(dialog.blockId));
              }}
            >
              Detach from parent
            </Button>
          </>
        }
      >
        <p className="nf-dialog-text">
          “{blockTitle(document.blocks[dialog.blockId])}”
        </p>
      </Frame>
    );
  }

  if (dialog.kind === 'rename-document') {
    return <RenameDialog title="Rename document" initial={document.title} onClose={close} onSave={(value) => void renameDocument(value)} />;
  }

  if (dialog.kind === 'rename-chapter') {
    const chapter = document.chapters.find((candidate) => candidate.id === dialog.chapterId);
    return (
      <RenameDialog
        title="Rename chapter"
        initial={chapter?.title ?? ''}
        onClose={close}
        onSave={(value) => void renameChapter(dialog.chapterId, value)}
      />
    );
  }

  if (dialog.kind === 'delete-chapter') {
    return <DeleteChapterDialog runtime={target} chapterId={dialog.chapterId} onClose={close} />;
  }

  if (dialog.kind === 'rename-block') {
    const block = document.blocks[dialog.blockId];
    return (
      <RenameDialog
        title="Rename block"
        initial={block?.label ?? ''}
        placeholder="Optional label"
        onClose={close}
        onSave={(value) => {
          report(
            target.applyStructural({
              type: 'block.rename',
              blockId: dialog.blockId,
              label: value.trim().length === 0 ? null : value.trim(),
            }),
          );
        }}
      />
    );
  }

  if (dialog.kind === 'link') {
    return <LinkDialog initial={dialog.href} onClose={close} />;
  }

  if (dialog.kind === 'math') {
    return <MathDialog mathKind={dialog.mathKind} latex={dialog.latex} pos={dialog.pos} onClose={close} />;
  }

  if (dialog.kind === 'table-size') {
    return <TableSizeDialog onClose={close} />;
  }

  // Unreachable for a known kind; a dialog must never keep the store open with
  // no surface, so it closes itself instead of returning a silent null.
  return <AutoCloseDialog onClose={close} />;
}

