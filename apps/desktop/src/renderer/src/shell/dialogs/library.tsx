// Dialog family extracted from Dialogs.tsx (R-08b2).

import { Button, Input } from 'react-aria-components';
import { Details } from '../Details';
import { type DocumentRuntime } from '../../state/runtime';
import { Frame } from '../DialogFrame';
import { UNUSED_IMAGES_CONFIRM_LIMIT, type UnusedImageView, unusedImageViews, unusedImagesMoreLine, unusedImagesSummaryLine, unusedImagesTotalBytes } from '../../lib/unused-images';
import { chooseLibraryParent, createLibrary, createVaultFolder, moveVaultEntryTo, renameVaultFolder } from '../../actions';
import { cleanUnusedImages } from '../../lib/unused-images-cleanup';
import { errorToast } from '../../lib/toast-details';
import { toast } from 'sonner';
import { useEffect, useMemo, useState } from 'react';
import { useShell } from '../../state/shell';

export function NewLibraryDialog({ onClose }: { onClose: () => void }): JSX.Element {
  const [name, setName] = useState('NoteForest');
  const [parentPath, setParentPath] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const chooseParent = async (): Promise<void> => {
    const chosen = await chooseLibraryParent();
    if (chosen !== null) {
      setParentPath(chosen);
      setError(null);
    }
  };

  const create = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const ok = await createLibrary(name, parentPath);
    setBusy(false);
    if (ok) onClose();
    else setError('Couldn’t create the library. Check the name and the parent folder.');
  };

  return (
    <Frame
      title="New library"
      description="Create a folder for a new set of notes."
      actions={
        <>
          <Button className="nf-button" onPress={onClose}>
            Cancel
          </Button>
          <Button
            className="nf-button nf-button-primary"
            data-new-library-create="true"
            isDisabled={busy || name.trim().length === 0 || parentPath.length === 0}
            onPress={() => void create()}
          >
            Create library
          </Button>
        </>
      }
    >
      <div data-new-library-dialog="true">
        <label className="nf-field">
          <span className="nf-field-label">Name</span>
          <Input
            className="nf-input"
            data-new-library-name="true"
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setError(null);
            }}
            autoFocus
          />
        </label>
        <div className="nf-new-library-parent">
          <Button
            className="nf-button"
            data-new-library-choose-parent="true"
            onPress={() => void chooseParent()}
          >
            Choose parent folder…
          </Button>
          <p className="nf-settings-help" data-new-library-parent="true">
            {parentPath.length === 0 ? 'No parent folder chosen.' : parentPath}
          </p>
        </div>
        {error === null ? null : (
          <p className="nf-field-error" role="alert" data-new-library-error="true">
            {error}
          </p>
        )}
      </div>
    </Frame>
  );
}

/**
 * Move to Trash confirmation (L4). The title and path are named explicitly, the
 * primary action is destructive, and Cancel is focused by default. A missing
 * package gets the cleanup-only Remove from recents variant; a newer-schema
 * package gets a stronger warning; a stale lock is cleared only here. Phase 3
 * adds the plain-folder and `.md` guest-file variants.
 */
export function UnusedImagesDialog({
  runtime,
  packagePath,
  assetIds,
  onClose,
}: {
  runtime: DocumentRuntime;
  packagePath: string;
  assetIds: string[];
  onClose: () => void;
}): JSX.Element {
  type PlanState =
    | { status: 'loading' }
    | { status: 'ready'; items: UnusedImageView[]; totalBytes: number }
    | { status: 'error'; message: string; details?: string };

  const [state, setState] = useState<PlanState>({ status: 'loading' });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setState({ status: 'loading' });
    const load = async (): Promise<void> => {
      const scan = await window.noteforest.backupAssetIds(packagePath);
      if (cancelled) return;
      if (!scan.ok) {
        setState({ status: 'error', message: scan.message, details: scan.details });
        return;
      }
      const requested = new Set(assetIds);
      const items = unusedImageViews(runtime.document, scan.assetIds).filter((item) =>
        requested.has(item.id),
      );
      setState({ status: 'ready', items, totalBytes: unusedImagesTotalBytes(items) });
    };
    void load().catch(() => {
      if (!cancelled) {
        setState({
          status: 'error',
          message: 'Couldn’t read the list of unused images.',
        });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [packagePath, assetIds, runtime]);

  const remove = async (): Promise<void> => {
    if (state.status !== 'ready' || state.items.length === 0 || busy) return;
    setBusy(true);
    try {
      const result = await cleanUnusedImages(
        state.items.map((item) => item.id),
        {
          backupAssetIds: () => window.noteforest.backupAssetIds(packagePath),
          document: () => runtime.document,
          trash: (assetId) => window.noteforest.trashUnusedImage(packagePath, assetId),
          removeRecord: (assetId) => runtime.removeUnusedAsset(assetId),
        },
      );
      // Persist the record removals now: the section is derived from the saved
      // document after a reload, and a slow autosave would leave it stale.
      if (result.moved.length > 0) await runtime.flush();
      onClose();
      if (result.ok) {
        if (result.message.length > 0) {
          if (result.moved.length > 0) toast.success(result.message);
          else toast.info(result.message);
        }
        return;
      }
      errorToast(result.message, result.details);
    } catch {
      // A rejected platform call after a partial pass: the handled count is in
      // the section, which re-plans from the canonical document.
      onClose();
      errorToast('The unused images couldn’t be cleaned up.');
    } finally {
      setBusy(false);
    }
  };

  const removable = state.status === 'ready' && state.items.length > 0;
  const listed = state.status === 'ready' ? state.items.slice(0, UNUSED_IMAGES_CONFIRM_LIMIT) : [];
  const hidden = state.status === 'ready' ? state.items.length - listed.length : 0;
  const more = unusedImagesMoreLine(hidden);

  return (
    <Frame
      title="Clean up unused images?"
      description="The files move to the Trash. You can restore them from there."
      size="records"
      focusSecondary
      actions={
        <>
          {/* The safe exit is always the same DOM node, so the frame's
              secondary focus survives the scan and the footer never reorders. */}
          <Button
            className="nf-button"
            data-dialog-secondary="true"
            isDisabled={busy}
            onPress={onClose}
          >
            {removable || busy ? 'Cancel' : 'Close'}
          </Button>
          {removable || busy ? (
            <Button
              className="nf-button nf-button-danger"
              data-unused-images-confirm="true"
              isDisabled={busy}
              onPress={() => void remove()}
            >
              {busy ? 'Removing…' : 'Remove'}
            </Button>
          ) : null}
        </>
      }
    >
      {state.status === 'loading' ? (
        <p className="nf-dialog-text" data-unused-images-loading="true">
          Checking unused images…
        </p>
      ) : null}

      {state.status === 'error' ? (
        <>
          <p className="nf-dialog-text nf-dialog-error" role="alert" data-unused-images-error="true">
            {state.message}
          </p>
          {state.details === undefined ? null : <Details value={state.details} />}
        </>
      ) : null}

      {state.status === 'ready' && !removable ? (
        <p className="nf-dialog-text" data-unused-images-empty="true">
          These images are in use again. Nothing was removed.
        </p>
      ) : null}

      {state.status === 'ready' && removable ? (
        <>
          <p className="nf-dialog-text" data-unused-images-summary="true">
            {unusedImagesSummaryLine(state.items.length, state.totalBytes)}
          </p>
          <ul className="nf-unused-images-list">
            {listed.map((item) => (
              <li
                key={item.id}
                className="nf-unused-images-item"
                data-unused-images-item={item.id}
              >
                <span className="nf-unused-images-name" title={item.name}>
                  {item.name}
                </span>
                <span className="nf-unused-images-meta">
                  {item.size.length === 0 ? item.mime : `${item.size} · ${item.mime}`}
                </span>
              </li>
            ))}
          </ul>
          {more.length === 0 ? null : (
            <p className="nf-dialog-note" data-unused-images-more="true">
              {more}
            </p>
          )}
        </>
      ) : null}
    </Frame>
  );
}

/**
 * New folder inside one library folder (phase 3). The parent path is named
 * explicitly; the main process validates the name and the library membership.
 */
export function NewFolderDialog({
  parentPath,
  onClose,
}: {
  parentPath: string;
  onClose: () => void;
}): JSX.Element {
  const [name, setName] = useState('New folder');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const create = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const ok = await createVaultFolder(parentPath, name);
    setBusy(false);
    if (ok) onClose();
    else setError('Couldn’t create the folder. Check the name and try again.');
  };

  return (
    <Frame
      title="New folder"
      description={`Inside ${parentPath}`}
      actions={
        <>
          <Button className="nf-button" onPress={onClose}>
            Cancel
          </Button>
          <Button
            className="nf-button nf-button-primary"
            data-new-folder-create="true"
            isDisabled={busy || name.trim().length === 0}
            onPress={() => void create()}
          >
            Create folder
          </Button>
        </>
      }
    >
      <div data-new-folder-dialog="true">
        <label className="nf-field">
          <span className="nf-field-label">Name</span>
          <Input
            className="nf-input"
            data-new-folder-name="true"
            autoFocus
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setError(null);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                void create();
              }
            }}
          />
        </label>
        {error === null ? null : (
          <p className="nf-field-error" role="alert" data-new-folder-error="true">
            {error}
          </p>
        )}
      </div>
    </Frame>
  );
}

/** Rename one library folder in place; descendants move with it. */
export function RenameFolderDialog({
  folderPath,
  initial,
  onClose,
}: {
  folderPath: string;
  initial: string;
  onClose: () => void;
}): JSX.Element {
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const ok = await renameVaultFolder(folderPath, name);
    setBusy(false);
    if (ok) onClose();
    else setError('Couldn’t rename the folder. Check the name and try again.');
  };

  return (
    <Frame
      title="Rename folder"
      description={folderPath}
      actions={
        <>
          <Button className="nf-button" onPress={onClose}>
            Cancel
          </Button>
          <Button
            className="nf-button nf-button-primary"
            data-rename-folder-save="true"
            isDisabled={busy || name.trim().length === 0}
            onPress={() => void save()}
          >
            Rename
          </Button>
        </>
      }
    >
      <div data-rename-folder-dialog="true">
        <label className="nf-field">
          <span className="nf-field-label">Name</span>
          <Input
            className="nf-input"
            data-rename-folder-name="true"
            autoFocus
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setError(null);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                void save();
              }
            }}
          />
        </label>
        {error === null ? null : (
          <p className="nf-field-error" role="alert" data-rename-folder-error="true">
            {error}
          </p>
        )}
      </div>
    </Frame>
  );
}

interface MoveTarget {
  path: string;
  label: string;
  depth: number;
}

/**
 * Destination folders for one move: the library root plus every folder except
 * the moved folder itself, its descendants, and its current parent (a no-op).
 */
function moveTargets(
  library: ReturnType<typeof useShell.getState>['library'],
  sourcePath: string,
  entryKind: 'folder' | 'note' | 'markdown',
): MoveTarget[] {
  if (library === null || library.libraryPath.length === 0) return [];
  const targets: MoveTarget[] = [
    { path: library.libraryPath, label: library.libraryName, depth: 0 },
  ];
  const currentParent = sourcePath.slice(0, sourcePath.lastIndexOf('/'));
  const walk = (nodes: typeof library.tree, depth: number): void => {
    for (const node of nodes) {
      if (node.kind !== 'folder') continue;
      const insideSource =
        entryKind === 'folder' &&
        (node.path === sourcePath || node.path.startsWith(`${sourcePath}/`));
      if (!insideSource && node.path !== currentParent) {
        targets.push({ path: node.path, label: node.name, depth });
      }
      walk(node.children, depth + 1);
    }
  };
  walk(library.tree, 1);
  // The root is the current parent when the entry is a direct child: moving
  // "here" is a no-op, so it is not offered.
  return targets.filter((target) => target.path !== currentParent);
}

/**
 * Move one note, Markdown file, or folder to another library folder. A dialog
 * (not drag-and-drop) keeps the operation keyboard reachable and testable; the
 * main process re-checks the destination and the library boundary.
 */
export function MoveVaultEntryDialog({
  path,
  name,
  entryKind,
  onClose,
}: {
  path: string;
  name: string;
  entryKind: 'folder' | 'note' | 'markdown';
  onClose: () => void;
}): JSX.Element {
  const library = useShell((state) => state.library);
  const targets = useMemo(
    () => moveTargets(library, path, entryKind),
    [library, path, entryKind],
  );
  const [target, setTarget] = useState(targets[0]?.path ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const move = async (): Promise<void> => {
    if (busy || target.length === 0) return;
    setBusy(true);
    setError(null);
    const ok = await moveVaultEntryTo(path, target);
    setBusy(false);
    if (ok) onClose();
    else setError('Couldn’t move the entry. Check the destination and try again.');
  };

  return (
    <Frame
      title={`Move “${name}”`}
      description="Choose a folder in this library."
      actions={
        <>
          <Button className="nf-button" onPress={onClose}>
            Cancel
          </Button>
          <Button
            className="nf-button nf-button-primary"
            data-move-confirm="true"
            isDisabled={busy || target.length === 0 || targets.length === 0}
            onPress={() => void move()}
          >
            Move
          </Button>
        </>
      }
    >
      <div data-move-dialog="true">
        {targets.length === 0 ? (
          <p className="nf-empty-line">There is no other folder to move this into.</p>
        ) : (
          <div className="nf-move-targets" role="radiogroup" aria-label="Destination folder">
            {targets.map((folder) => (
              <label
                key={folder.path}
                className="nf-move-target"
                data-move-target={folder.path}
                style={{ paddingInlineStart: 8 + folder.depth * 14 }}
              >
                <input
                  type="radio"
                  name="nf-move-target"
                  value={folder.path}
                  checked={target === folder.path}
                  onChange={() => setTarget(folder.path)}
                />
                <span>{folder.label}</span>
              </label>
            ))}
          </div>
        )}
        {error === null ? null : (
          <p className="nf-field-error" role="alert" data-move-error="true">
            {error}
          </p>
        )}
      </div>
    </Frame>
  );
}



/**
 * A dialog whose target disappeared (tab closed, runtime removed) closes
 * itself in an effect instead of rendering `null`: a silent null keeps
 * `useShell.dialog` set and therefore keeps every global shortcut and native
 * menu command blocked behind an invisible modal.
 */
