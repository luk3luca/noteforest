/**
 * Which runtime a dialog needs before it can render.
 *
 * Dialogs are a single global surface: opening one makes it the owner of the
 * command channel (`overlay-owner.ts`), so a dialog that returns `null` without
 * clearing the store deadlocks every shortcut and native menu command. This
 * module classifies each dialog once:
 *
 * - `none`: app-level or renderer-only surfaces (Settings, Details, vault and
 *   library dialogs, a Markdown guest close, and the tab close prompt, which
 *   reads the tab list instead of a document runtime);
 * - `active`: the active document's runtime (Health);
 * - `path`: the runtime pinned by `dialog.packagePath`, which may be another
 *   open tab while the active tab is a Markdown file or a recovery surface;
 * - `document`: an active-document dialog that can fall back to the
 *   "No note open" frame.
 *
 * Missing targets (`missing`) must auto-close instead of rendering `null`: the
 * user closes the tab behind the dialog, and the dialog must never outlive it.
 */

import type { DialogState } from '../state/shell';
import type { DocumentRuntime } from '../state/runtime';

export type DialogTargetStatus = 'none' | 'ready' | 'missing' | 'no-note';

export interface DialogRuntimeResolution {
  status: DialogTargetStatus;
  runtime: DocumentRuntime | null;
  /** The path a path-scoped dialog targets, for diagnostics and tests. */
  packagePath: string | null;
}

type DialogKind = DialogState['kind'];

/** Dialogs that own a package/tab path but need no document runtime. */
const RENDERER_ONLY: ReadonlySet<DialogKind> = new Set<DialogKind>([
  'settings',
  'details',
  'new-library',
  'trash-document',
  'new-folder',
  'rename-folder',
  'move-vault-entry',
  'markdown-close',
  'markdown-conflict',
  'close-tab',
]);

/** Dialogs that render the active document and can never use another one. */
const ACTIVE_DOCUMENT: ReadonlySet<DialogKind> = new Set<DialogKind>([
  'health-issue',
  'move',
  'delete-block',
  'delete-branch',
  'link-reference',
  'image-alt',
  'rename-document',
  'rename-chapter',
  'delete-chapter',
  'rename-block',
  'link',
  'math',
  'table-size',
]);

/** Dialogs pinned to one package path, resolved even when it is not active. */
function pathScopedPackagePath(dialog: DialogState): string | null {
  switch (dialog.kind) {
    case 'unused-images':
    case 'reload-from-disk':
    case 'overwrite-external':
    case 'restore-backup':
      return dialog.packagePath;
    default:
      return null;
  }
}

/** Health auto-closes when no document is active; the others show a frame. */
function missingBehaviour(kind: DialogKind): DialogTargetStatus {
  return kind === 'health-issue' ? 'missing' : 'no-note';
}

export function resolveDialogRuntime(
  dialog: DialogState,
  activeRuntime: DocumentRuntime | null,
  getRuntime: (packagePath: string) => DocumentRuntime | null,
): DialogRuntimeResolution {
  const path = pathScopedPackagePath(dialog);
  if (path !== null) {
    const target = getRuntime(path);
    return target === null
      ? { status: 'missing', runtime: null, packagePath: path }
      : { status: 'ready', runtime: target, packagePath: path };
  }
  if (RENDERER_ONLY.has(dialog.kind)) {
    return { status: 'none', runtime: null, packagePath: null };
  }
  if (ACTIVE_DOCUMENT.has(dialog.kind)) {
    return activeRuntime === null
      ? {
          status: missingBehaviour(dialog.kind),
          runtime: null,
          packagePath: null,
        }
      : {
          status: 'ready',
          runtime: activeRuntime,
          packagePath: activeRuntime.packagePath,
        };
  }
  // An unknown kind cannot render anything; closing is the safe outcome.
  return { status: 'missing', runtime: null, packagePath: null };
}
