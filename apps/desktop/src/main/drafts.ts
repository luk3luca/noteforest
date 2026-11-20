// Extracted from library.ts (R-01 slice 2).

import { createDocument as createCoreDocument, executeCommand, type AssetAvailability, type Document } from '@noteforest/core';
import { type CreateDraftInput, type CreateDraftResult, type DraftLibraryResult, type MaterializeDraftResult, type OpenDocumentSnapshot } from '../shared/api.js';
import { isVaultAssetDirName, isVaultBackupName, materializeDocumentPackage, type DocumentStore } from '@noteforest/core/node';
import { SUPPORTED_IMAGE_MIMES } from '../shared/images.js';
import { activateLibraryPath, activeLibraryPath, canonicalLibraryPath, pathIsDirectory, validateLibraryRoot } from './library-roots-runtime.js';
import { appSupportDir, isPathInside } from './path-utils.js';
import { draftIdFromKey, draftKey } from '../shared/drafts.js';
import path from 'node:path';
import { lockInfoView, repository } from './library-helpers.js';
import { invalidateLibraryScanFor, scanLibraryAfterChange } from './document-ops.js';
import { describeVaultEntry } from './vault-ops.js';

// ---------------------------------------------------------------------------
// Draft sessions (L3)
//
// A draft is a canonical document that exists only in memory: no package
// folder, no lock, and no recent entry. It keeps a stable `draftId`, a stable
// document id, and the library that was active at creation. The first real
// mutation materializes it into a normal package; the tab key/path changes but
// the renderer never remounts its editor.
// ---------------------------------------------------------------------------

interface DraftSession {
  draftId: string;
  document: Document;
  /** Library active at creation. A library switch never retargets it. */
  libraryPath: string;
  /**
   * Folder inside `libraryPath` where the package materializes; null for the
   * library root. "New note here" sets it, the global New note leaves it null.
   */
  targetFolderPath: string | null;
  /** Real package path after materialization; null while still in memory. */
  materializedPath: string | null;
  /** In-flight materialization promise to coalesce concurrent calls. */
  materializing: Promise<{ ok: true; packagePath: string } | DraftMaterializeFailure> | null;
}

const draftSessions = new Map<string, DraftSession>();

export function draftSessionForPath(documentKey: string): DraftSession | null {
  const draftId = draftIdFromKey(documentKey);
  if (draftId === null) return null;
  return draftSessions.get(draftId) ?? null;
}

export function draftSnapshot(session: DraftSession): OpenDocumentSnapshot {
  return {
    packagePath: draftKey(session.draftId),
    document: session.document,
    status: 'editable',
    assetAvailability: [],
    errors: [],
    warnings: [],
  };
}

/**
 * Validate one "New note here" target: an existing normal folder at or under
 * the library root. Note packages, Markdown guest files, asset/backup folders,
 * hidden folders, symlinks, and anything outside the library are refused, so a
 * draft can never materialize into a package's `assets/` or outside the vault.
 */
export async function resolveDraftTargetFolder(
  root: string,
  candidate: unknown,
): Promise<{ ok: true; path: string } | { ok: false; message: string; details?: string }> {
  if (typeof candidate !== 'string' || candidate.trim().length === 0) {
    return { ok: false, message: 'Choose a folder inside the library for this note.' };
  }
  const resolved = path.resolve(candidate);
  const rootCanonical = await canonicalLibraryPath(root);
  const resolvedCanonical = await canonicalLibraryPath(resolved);
  if (resolvedCanonical !== rootCanonical && !isPathInside(rootCanonical, resolvedCanonical)) {
    return {
      ok: false,
      message: 'That folder isn’t in this library. Choose a folder inside it.',
      details: `${resolved} · ${root}`,
    };
  }
  const relative = path.relative(rootCanonical, resolvedCanonical);
  const reservedSegment = (relative === '' ? [] : relative.split(path.sep)).find(
    (segment) => segment.startsWith('.') || isVaultAssetDirName(segment) || isVaultBackupName(segment),
  );
  if (reservedSegment !== undefined) {
    return {
      ok: false,
      message: 'That folder name is reserved. Choose another name.',
      details: reservedSegment,
    };
  }
  const description = await describeVaultEntry(resolved);
  if (description === null) {
    return {
      ok: false,
      message: 'That folder no longer exists. Choose another one.',
      details: resolved,
    };
  }
  if (description.kind !== 'folder') {
    return {
      ok: false,
      message:
        description.kind === 'note'
          ? `“${description.title}” is a note, not a folder. Choose a folder to create the note in.`
          : 'New notes can only be created inside a folder, not next to Markdown files.',
    };
  }
  // Keep the caller's path shape: the library scan builds rows from the library
  // root as the user opened it, and the new package must match that row.
  return { ok: true, path: resolved };
}

/** Open a new in-memory draft bound to the active library. Writes nothing. */
export async function createDraftSession(
  input: CreateDraftInput = {},
): Promise<CreateDraftResult> {
  const directory = await activeLibraryPath();
  if (directory === null || directory.length === 0) {
    return { ok: false, message: 'No library is open. Open a folder as a library first.' };
  }
  if (!(await pathIsDirectory(directory))) {
    return {
      ok: false,
      message: 'The library isn’t there any more. Locate it or open another.',
      details: directory,
    };
  }
  // Global New note has no target and stays root-bound; "New note here" passes
  // one folder and the first package appears inside it instead.
  let targetFolderPath: string | null = null;
  if (input.targetFolderPath !== undefined) {
    const target = await resolveDraftTargetFolder(directory, input.targetFolderPath);
    if (!target.ok) {
      return {
        ok: false,
        message: target.message,
        ...(target.details === undefined ? {} : { details: target.details }),
      };
    }
    targetFolderPath = target.path;
  }

  let document = createCoreDocument({ title: 'Untitled', chapterTitle: 'Chapter 1' });
  const chapterId = document.chapters[0]?.id;
  if (chapterId !== undefined) {
    const block = executeCommand(document, {
      type: 'block.create',
      // Match the editor's empty-body projection. Without this, the mount-time
      // normalization would be committed as a "first edit" and materialize an
      // untouched draft on close/quit.
      content: { type: 'doc', children: [{ type: 'paragraph' }] },
      placement: { kind: 'top-level', chapterId },
    });
    if (!block.ok) {
      return {
        ok: false,
        message: 'Couldn’t create the note.',
        details: block.message,
      };
    }
    document = block.document;
  }

  const draftId = crypto.randomUUID();
  const session: DraftSession = {
    draftId,
    document,
    libraryPath: directory,
    targetFolderPath,
    materializedPath: null,
    materializing: null,
  };
  draftSessions.set(draftId, session);
  return {
    ok: true,
    draft: {
      draftId,
      libraryPath: directory,
      targetFolderPath,
      snapshot: draftSnapshot(session),
    },
  };
}

type DraftMaterializeFailure = {
  ok: false;
  code: 'library-missing' | 'locked' | 'not-found' | 'unknown';
  message: string;
  details?: string;
};

/**
 * Write one draft into a real package. Idempotent: a draft that already
 * materialized returns its path. The package folder is allocated by the
 * existing title rules inside the draft's target folder (or the library root),
 * the lock is acquired with `breakStale: true` (the folder was just created by
 * this call, so only a stale/corrupt lock can exist there; a live lock still
 * fails), `document.json` is written atomically, and the recent list is updated
 * by the core writer.
 */
export async function materializeDraftOnce(
  session: DraftSession,
): Promise<{ ok: true; packagePath: string } | DraftMaterializeFailure> {
  if (!(await pathIsDirectory(session.libraryPath))) {
    return {
      ok: false,
      code: 'library-missing',
      message: 'The note’s library is offline.',
      details: session.libraryPath,
    };
  }
  // A folder deleted or replaced after "New note here" fails here instead of
  // silently writing the note somewhere else. Nothing is created.
  let targetDirectory = session.libraryPath;
  if (session.targetFolderPath !== null) {
    const target = await resolveDraftTargetFolder(session.libraryPath, session.targetFolderPath);
    if (!target.ok) {
      return {
        ok: false,
        code: 'not-found',
        message: target.message,
        ...(target.details === undefined ? {} : { details: target.details }),
      };
    }
    targetDirectory = target.path;
  }
  const created = await materializeDocumentPackage(targetDirectory, session.document, {
    appSupportDir: appSupportDir(),
    registerRecent: true,
  });
  if (!created.ok) {
    if (
      created.error.code === 'document-locked' ||
      created.error.code === 'stale-lock'
    ) {
      return {
        ok: false,
        code: 'locked',
        message: 'Another window has this note open. Close it there and try again.',
      };
    }
    return {
      ok: false,
      code: 'unknown',
      message: 'The note couldn’t be saved.',
      details: created.error.message,
    };
  }
  repository.adopt(created.store);
  session.materializedPath = created.packagePath;
  session.document = created.document;
  invalidateLibraryScanFor(session.libraryPath);
  return { ok: true, packagePath: created.packagePath };
}

export async function ensureDraftMaterialized(
  session: DraftSession,
): Promise<{ ok: true; packagePath: string } | DraftMaterializeFailure> {
  if (session.materializedPath !== null) {
    return { ok: true, packagePath: session.materializedPath };
  }
  if (session.materializing !== null) {
    return session.materializing;
  }
  const run = materializeDraftOnce(session).finally(() => {
    session.materializing = null;
  });
  session.materializing = run;
  return run;
}

/** Materialize one draft on demand (explicit IPC); never remounts the editor. */
export async function materializeDraftSession(
  documentKey: string,
): Promise<MaterializeDraftResult> {
  const session = draftSessionForPath(documentKey);
  if (session === null) {
    return {
      ok: false,
      code: 'not-found',
      message: 'This note isn’t open any more. Create a new one.',
    };
  }
  const target = await ensureDraftMaterialized(session);
  if (!target.ok) return target;
  return {
    ok: true,
    packagePath: target.packagePath,
    library: await scanLibraryAfterChange(),
  };
}

/** Materialize a draft before an operation that needs real package bytes. */
export async function materializedTargetPath(
  documentKey: string,
): Promise<{ ok: true; packagePath: string } | { ok: false; message: string; details?: string }> {
  const draft = draftSessionForPath(documentKey);
  if (draft === null) return { ok: true, packagePath: documentKey };
  const target = await ensureDraftMaterialized(draft);
  return target.ok
    ? { ok: true, packagePath: target.packagePath }
    : {
        ok: false,
        message: target.message,
        ...(target.details === undefined ? {} : { details: target.details }),
      };
}

/**
 * Rebind a draft whose creation library is missing to a library the user
 * chooses now. The library is validated and activated through the normal
 * library paths, then the draft retries materialization into it.
 */
export async function chooseDraftLibrary(
  documentKey: string,
  chosenPath: string,
): Promise<DraftLibraryResult> {
  const session = draftSessionForPath(documentKey);
  if (session === null) {
    return { ok: false, message: 'This note isn’t open any more.' };
  }
  const validation = await validateLibraryRoot(chosenPath);
  if (!validation.ok || validation.path === undefined) {
    return {
      ok: false,
      message: validation.message ?? 'That folder cannot be a library.',
      ...(validation.details === undefined ? {} : { details: validation.details }),
    };
  }
  session.libraryPath = validation.path;
  // The old target folder belonged to the missing library; the note restarts at
  // the chosen library's root rather than guessing a same-named folder.
  session.targetFolderPath = null;
  const library = await activateLibraryPath(validation.path);
  return { ok: true, libraryPath: validation.path, library };
}

/** Discard one draft session; a materialized draft's store is closed. */
export async function discardDraftSession(documentKey: string): Promise<void> {
  const session = draftSessionForPath(documentKey);
  if (session === null) return;
  draftSessions.delete(session.draftId);
  if (session.materializedPath !== null) {
    await repository.close(session.materializedPath, { save: false });
  }
}

/** Close/quit: drop every in-memory draft; materialized stores close too. */
export async function discardAllDraftSessions(): Promise<void> {
  const sessions = [...draftSessions.values()];
  draftSessions.clear();
  for (const session of sessions) {
    if (session.materializedPath !== null) {
      await repository.close(session.materializedPath, { save: false });
    }
  }
}

/** Test/diagnostic view of the in-memory drafts (no renderer exposure). */
export function draftSessionPaths(): Array<{
  draftId: string;
  documentKey: string;
  packagePath: string | null;
  libraryPath: string;
  targetFolderPath: string | null;
}> {
  return [...draftSessions.values()].map((session) => ({
    draftId: session.draftId,
    documentKey: draftKey(session.draftId),
    packagePath: session.materializedPath,
    libraryPath: session.libraryPath,
    targetFolderPath: session.targetFolderPath,
  }));
}

/**
 * Session availability for every asset record. A record whose MIME is not an
 * allowed image type is reported as unavailable (`asset-missing` with an
 * `unsupported-mime` detail) so a crafted document cannot make a non-image
 * response part of the health/export path.
 */
export async function assetAvailabilityFor(store: DocumentStore): Promise<AssetAvailability[]> {
  const document = store.document;
  if (document === null) return [];
  const entries: AssetAvailability[] = [];
  for (const asset of Object.values(document.assets)) {
    if (!SUPPORTED_IMAGE_MIMES.has(asset.mime)) {
      entries.push({
        id: asset.id,
        state: 'asset-missing',
        detail: 'unsupported-mime',
        message: `asset ${asset.id} has an unsupported MIME type`,
      });
      continue;
    }
    entries.push(await store.assets.availability(asset.id));
  }
  return entries;
}

export async function snapshot(store: DocumentStore): Promise<OpenDocumentSnapshot | null> {
  if (store.document === null) return null;
  const lock = lockInfoView(store);
  return {
    packagePath: store.packagePath,
    document: store.document,
    status: store.readOnly ? 'read-only' : 'editable',
    ...(store.readOnlyReason === undefined ? {} : { readOnlyReason: store.readOnlyReason }),
    ...(lock === undefined ? {} : { lock }),
    assetAvailability: await assetAvailabilityFor(store),
    errors: store.errors.map((error) => error.message),
    warnings: store.warnings.map((warning) => warning.message),
  };
}

/**
 * Map one core vault row onto the IPC contract. A Markdown row never gets a
 * fake block or chapter count, and a missing package keeps its missing status.
 */
