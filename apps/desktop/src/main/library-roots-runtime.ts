/**
 * Active library, library roots, and recent-library runtime.
 *
 * This module owns the process-wide "which library is open" state and every
 * mutation of the recent-libraries manifest. The active library is persisted in
 * the shell session (`activeLibrary`) and the recents list in
 * `libraries.json`; both caches are keyed by the seed/support paths so an
 * isolated test environment (or a worktree launch) never reuses another
 * environment's active library.
 *
 * The higher-level actions here (open/create/switch/remove/locate) return a
 * scanned `LibraryView`, so they import the scan from `library.ts`; the
 * remaining `library.ts` surface imports this module's path/cache helpers.
 */

import { constants as fsConstants, promises as fs } from 'node:fs';
import path from 'node:path';
import {
  documentJsonPath,
  pathExists,
  readRecentDocuments,
  recentManifestPath,
  writeFileAtomic,
  type RecentDocumentsManifest,
} from '@noteforest/core/node';
import type {
  CreateLibraryInput,
  LibraryActionResult,
  LibraryView,
  RecentLibraryView,
  SessionTabState,
} from '../shared/api.js';
import {
  duplicateLibraryBasenames,
  libraryBasename,
  normalizeLibraryPath,
  readLibraryRoots,
  replaceLibraryRecent,
  upsertLibraryRecent,
  writeLibraryRoots,
  type LibraryRootEntry,
} from './library-roots.js';
import { isDraftKey } from '../shared/drafts.js';
import { errorMessage } from './json-utils.js';
import { appSupportDir, isPathInside, libraryDir } from './path-utils.js';
import {
  enqueueSessionWrite,
  readSession,
  writeSessionFile,
} from './session-store.js';
import {
  scanLibrary,
  scanLibraryAfterChange,
} from './library.js';

/**
 * Active library and recents are session/app-support state. The cache is keyed
 * by the seed/support paths so an isolated test environment (or a worktree
 * launch) never reuses another environment's active library.
 */
let activeLibraryCache: string | null | undefined;
let knownLibrariesCache: string[] | null = null;
let knownLibraryCanonicalCache: string[] | null = null;
let libraryCacheKey = '';

export function currentLibraryCacheKey(): string {
  return `${libraryDir()}\0${appSupportDir()}`;
}

export function ensureLibraryCacheScope(): void {
  const key = currentLibraryCacheKey();
  if (key === libraryCacheKey) return;
  libraryCacheKey = key;
  activeLibraryCache = undefined;
  knownLibrariesCache = null;
  knownLibraryCanonicalCache = null;
}

export async function pathIsDirectory(target: string): Promise<boolean> {
  try {
    return (await fs.stat(target)).isDirectory();
  } catch {
    return false;
  }
}

export async function canonicalLibraryPath(target: string): Promise<string> {
  const resolved = path.resolve(target);
  try {
    return await fs.realpath(resolved);
  } catch {
    const parent = path.dirname(resolved);
    if (parent === resolved) return resolved;
    return path.join(await canonicalLibraryPath(parent), path.basename(resolved));
  }
}

export async function persistActiveLibrary(next: string | null): Promise<void> {
  await enqueueSessionWrite(async () => {
    const session = await readSession();
    if (session.activeLibrary === next) return;
    await writeSessionFile({ ...session, activeLibrary: next });
  });
}

export async function addRecentLibrary(
  chosen: string,
  lastOpenedAt: string,
): Promise<LibraryRootEntry[]> {
  const roots = await readLibraryRoots(appSupportDir());
  const chosenCanonical = await canonicalLibraryPath(chosen);
  const kept: LibraryRootEntry[] = [];
  for (const entry of roots.libraries) {
    if ((await canonicalLibraryPath(entry.path)) === chosenCanonical) continue;
    kept.push(entry);
  }
  const next = upsertLibraryRecent(kept, {
    path: normalizeLibraryPath(chosen),
    lastOpenedAt,
  });
  await writeLibraryRoots(appSupportDir(), next);
  knownLibrariesCache = null;
  knownLibraryCanonicalCache = null;
  return next;
}

/**
 * Resolve the active library from the session. A missing stored library is
 * returned as-is (never recreated). Only a session with no `activeLibrary`
 * field and no recents seeds the default `~/Documents/NoteForest`; an explicit
 * `null` means the user removed the last library and stays empty.
 */
export async function activeLibraryPath(): Promise<string | null> {
  ensureLibraryCacheScope();
  if (activeLibraryCache !== undefined) return activeLibraryCache;

  const session = await readSession();
  if (session.activeLibrary !== undefined) {
    activeLibraryCache =
      session.activeLibrary === null
        ? null
        : normalizeLibraryPath(session.activeLibrary);
    if (activeLibraryCache !== null) {
      const roots = await readLibraryRoots(appSupportDir());
      const present = roots.libraries.some(
        (entry) => normalizeLibraryPath(entry.path) === activeLibraryCache,
      );
      if (!present) {
        await addRecentLibrary(activeLibraryCache, new Date().toISOString());
      }
    }
    return activeLibraryCache;
  }

  const roots = await readLibraryRoots(appSupportDir());
  if (roots.libraries.length > 0) {
    activeLibraryCache = roots.libraries[0]?.path ?? null;
    await persistActiveLibrary(activeLibraryCache);
    return activeLibraryCache;
  }

  // First run (or a pre-L2 session with no recents): create the seed/default
  // library once and record it. This is the only path that creates a root.
  const seed = normalizeLibraryPath(libraryDir());
  await fs.mkdir(seed, { recursive: true });
  activeLibraryCache = seed;
  await addRecentLibrary(seed, new Date().toISOString());
  await persistActiveLibrary(seed);
  return seed;
}

export async function knownLibraryPaths(): Promise<string[]> {
  ensureLibraryCacheScope();
  if (knownLibrariesCache !== null) return knownLibrariesCache;
  const active = await activeLibraryPath();
  const roots = await readLibraryRoots(appSupportDir());
  const candidates = [
    ...(active === null ? [] : [active]),
    ...roots.libraries.map((entry) => entry.path),
  ];
  const paths: string[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const normalized = normalizeLibraryPath(candidate);
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    paths.push(normalized);
  }
  knownLibrariesCache = paths;
  knownLibraryCanonicalCache = null;
  return paths;
}

export async function knownLibraryCanonicalPaths(): Promise<string[]> {
  if (knownLibraryCanonicalCache !== null) return knownLibraryCanonicalCache;
  const paths = await knownLibraryPaths();
  const canonical: string[] = [];
  const seen = new Set<string>();
  for (const candidate of paths) {
    const real = await canonicalLibraryPath(candidate);
    if (seen.has(real)) continue;
    seen.add(real);
    canonical.push(real);
  }
  knownLibraryCanonicalCache = canonical;
  return canonical;
}

/** True when `target` is one of the known library roots (active or recent). */
export async function isKnownLibraryRoot(target: string): Promise<boolean> {
  if (typeof target !== 'string' || target.length === 0 || !path.isAbsolute(target)) {
    return false;
  }
  const canonical = await canonicalLibraryPath(target);
  return (await knownLibraryCanonicalPaths()).includes(canonical);
}

/** True when `target` is an existing directory for one of the known library roots. */
export async function isKnownLibraryDirectory(target: string): Promise<boolean> {
  if (!(await isKnownLibraryRoot(target))) return false;
  return pathIsDirectory(await canonicalLibraryPath(target));
}

/** Commands and opens are limited to the active library plus known recents. */
export async function isInsideKnownLibrary(candidate: string): Promise<boolean> {
  if (isDraftKey(candidate)) return false;
  return (await libraryRootForPath(candidate)) !== null;
}

/** The known library root that contains `candidate`, or null. */
export async function libraryRootForPath(candidate: string): Promise<string | null> {
  const real = await canonicalLibraryPath(candidate);
  for (const root of await knownLibraryPaths()) {
    if (isPathInside(await canonicalLibraryPath(root), real)) return root;
  }
  return null;
}

export async function recentLibraryViews(
  active: string | null,
): Promise<{ views: RecentLibraryView[]; warnings: string[] }> {
  const roots = await readLibraryRoots(appSupportDir());
  const duplicates = duplicateLibraryBasenames(roots.libraries);
  const activeCanonical = active === null ? null : await canonicalLibraryPath(active);
  const views: RecentLibraryView[] = [];
  for (const entry of roots.libraries) {
    const name = libraryBasename(entry.path);
    const missing = !(await pathIsDirectory(entry.path));
    const canonical = await canonicalLibraryPath(entry.path);
    views.push({
      path: entry.path,
      name,
      lastOpenedAt: entry.lastOpenedAt,
      missing,
      active: activeCanonical !== null && canonical === activeCanonical,
      ...(duplicates.has(name) ? { parentPath: path.dirname(entry.path) } : {}),
    });
  }
  return { views, warnings: roots.warnings };
}

export async function activateLibraryPath(next: string): Promise<LibraryView> {
  ensureLibraryCacheScope();
  const normalized = normalizeLibraryPath(next);
  activeLibraryCache = normalized;
  knownLibrariesCache = null;
  knownLibraryCanonicalCache = null;
  await addRecentLibrary(normalized, new Date().toISOString());
  await persistActiveLibrary(normalized);
  // Opening a library always sees the current disk state.
  return scanLibraryAfterChange(normalized);
}

interface LibraryValidation {
  ok: boolean;
  path?: string;
  /** Short outcome, safe for the dialog line. */
  message?: string;
  /** Technical line (a path or an OS error), shown only in Details. */
  details?: string;
}

/**
 * A library root is a real directory, not a document package, and not nested
 * with another known library. `ignorePath` is the missing path being located:
 * it is removed from the known set so its replacement can be validated.
 */
export async function validateLibraryRoot(
  candidate: string,
  ignorePath?: string,
): Promise<LibraryValidation> {
  if (typeof candidate !== 'string' || candidate.trim().length === 0) {
    return { ok: false, message: 'No folder was chosen.' };
  }
  const resolved = normalizeLibraryPath(candidate);
  if (!(await pathIsDirectory(resolved))) {
    return { ok: false, message: 'That folder doesn’t exist.', details: resolved };
  }
  try {
    await fs.access(resolved, fsConstants.R_OK);
  } catch {
    return { ok: false, message: 'That folder can’t be opened.', details: resolved };
  }
  if (await pathExists(documentJsonPath(resolved))) {
    return {
      ok: false,
      message:
        'This is a document, not a library. Choose the folder that contains NoteForest notes.',
    };
  }

  const canonical = await canonicalLibraryPath(resolved);
  const ignoreCanonical =
    ignorePath === undefined ? null : await canonicalLibraryPath(ignorePath);
  for (const root of await knownLibraryPaths()) {
    const rootCanonical = await canonicalLibraryPath(root);
    if (rootCanonical === canonical || rootCanonical === ignoreCanonical) continue;
    if (isPathInside(rootCanonical, canonical)) {
      return { ok: false, message: 'That folder is inside a library. Choose another parent.' };
    }
    if (isPathInside(canonical, rootCanonical)) {
      return {
        ok: false,
        message: 'A library already exists in that folder. Choose another parent.',
      };
    }
  }
  return { ok: true, path: resolved };
}

export async function validateNewLibraryTarget(target: string): Promise<LibraryValidation> {
  const parent = path.dirname(target);
  if (!(await pathIsDirectory(parent))) {
    return { ok: false, message: 'Choose a parent folder that exists.' };
  }
  if (await pathExists(target)) {
    return {
      ok: false,
      message: `A folder named “${path.basename(target)}” already exists there.`,
    };
  }
  const canonical = await canonicalLibraryPath(target);
  for (const root of await knownLibraryPaths()) {
    const rootCanonical = await canonicalLibraryPath(root);
    if (isPathInside(rootCanonical, canonical)) {
      return { ok: false, message: 'That folder is inside a library. Choose another parent.' };
    }
    if (isPathInside(canonical, rootCanonical)) {
      return {
        ok: false,
        message: 'A library already exists in that parent. Choose another.',
      };
    }
  }
  return { ok: true, path: target };
}

export async function openLibraryPath(candidate: string): Promise<LibraryActionResult> {
  const validation = await validateLibraryRoot(candidate);
  if (!validation.ok || validation.path === undefined) {
    return {
      ok: false,
      message: validation.message ?? 'That folder cannot be a library.',
      ...(validation.details === undefined ? {} : { details: validation.details }),
    };
  }
  const library = await activateLibraryPath(validation.path);
  const reconciliation = library.missing
    ? { tabs: [], recentChanged: false }
    : await reconcileMovedDocuments(validation.path, library.documents);
  const refreshed = reconciliation.tabs.length > 0 || reconciliation.recentChanged;
  return {
    ok: true,
    library: refreshed ? await scanLibrary(validation.path) : library,
    ...(reconciliation.tabs.length === 0 ? {} : { reconciledTabs: reconciliation.tabs }),
  };
}

export async function createLibraryRoot(
  input: CreateLibraryInput,
): Promise<LibraryActionResult> {
  const name = typeof input?.name === 'string' ? input.name.trim() : '';
  if (name.length === 0) return { ok: false, message: 'Enter a library name.' };
  if (name === '.' || name === '..' || /[\\/]/.test(name)) {
    return { ok: false, message: 'The library name cannot contain a path separator.' };
  }
  if (typeof input?.parentPath !== 'string' || input.parentPath.trim().length === 0) {
    return { ok: false, message: 'Choose a parent folder.' };
  }
  const target = path.join(normalizeLibraryPath(input.parentPath), name);
  const validation = await validateNewLibraryTarget(target);
  if (!validation.ok || validation.path === undefined) {
    return {
      ok: false,
      message: validation.message ?? 'That library cannot be created.',
      ...(validation.details === undefined ? {} : { details: validation.details }),
    };
  }
  try {
    await fs.mkdir(validation.path);
  } catch (error) {
    return {
      ok: false,
      message: 'Couldn’t create the library.',
      details: errorMessage(error),
    };
  }
  const library = await activateLibraryPath(validation.path);
  return { ok: true, library };
}

export async function switchLibraryRoot(candidate: string): Promise<LibraryActionResult> {
  const resolved = normalizeLibraryPath(candidate);
  const canonical = await canonicalLibraryPath(resolved);
  let known = false;
  for (const root of await knownLibraryCanonicalPaths()) {
    if (root === canonical) {
      known = true;
      break;
    }
  }
  if (!known) {
    return { ok: false, message: 'That folder is not one of the known libraries.' };
  }
  const library = await activateLibraryPath(resolved);
  const reconciliation = library.missing
    ? { tabs: [], recentChanged: false }
    : await reconcileMovedDocuments(resolved, library.documents);
  const refreshed = reconciliation.tabs.length > 0 || reconciliation.recentChanged;
  return {
    ok: true,
    library: refreshed ? await scanLibrary(resolved) : library,
    ...(reconciliation.tabs.length === 0 ? {} : { reconciledTabs: reconciliation.tabs }),
  };
}

export async function removeRecentLibraryRoot(
  candidate: string,
): Promise<LibraryActionResult> {
  const resolved = normalizeLibraryPath(candidate);
  const removedCanonical = await canonicalLibraryPath(resolved);
  const roots = await readLibraryRoots(appSupportDir());
  const next: LibraryRootEntry[] = [];
  for (const entry of roots.libraries) {
    if ((await canonicalLibraryPath(entry.path)) === removedCanonical) continue;
    next.push(entry);
  }
  await writeLibraryRoots(appSupportDir(), next);
  knownLibrariesCache = null;
  knownLibraryCanonicalCache = null;

  const active = await activeLibraryPath();
  const activeCanonical = active === null ? null : await canonicalLibraryPath(active);
  if (activeCanonical !== null && activeCanonical === removedCanonical) {
    const fallback = next[0]?.path ?? null;
    activeLibraryCache = fallback;
    await persistActiveLibrary(fallback);
    knownLibrariesCache = null;
    knownLibraryCanonicalCache = null;
    return { ok: true, library: await scanLibrary(fallback ?? undefined) };
  }
  return { ok: true, library: await scanLibrary(active ?? undefined) };
}

export async function locateLibraryRoot(
  missingPath: string,
  chosenPath: string,
): Promise<LibraryActionResult> {
  const missing = normalizeLibraryPath(missingPath);
  const validation = await validateLibraryRoot(chosenPath, missing);
  if (!validation.ok || validation.path === undefined) {
    return { ok: false, message: validation.message ?? 'That folder cannot be the library.' };
  }
  const chosen = validation.path;
  const roots = await readLibraryRoots(appSupportDir());
  const next = replaceLibraryRecent(roots.libraries, missing, {
    path: chosen,
    lastOpenedAt: new Date().toISOString(),
  });
  await writeLibraryRoots(appSupportDir(), next);

  const active = await activeLibraryPath();
  const activeCanonical = active === null ? null : await canonicalLibraryPath(active);
  const missingCanonical = await canonicalLibraryPath(missing);
  const wasActive = activeCanonical !== null && activeCanonical === missingCanonical;
  if (wasActive) {
    activeLibraryCache = chosen;
    await persistActiveLibrary(chosen);
  }
  knownLibrariesCache = null;
  knownLibraryCanonicalCache = null;

  const scanned = await scanLibrary(chosen);
  const reconciliation = scanned.missing
    ? { tabs: [], recentChanged: false }
    : await reconcileMovedDocuments(chosen, scanned.documents);
  const refreshed = reconciliation.tabs.length > 0 || reconciliation.recentChanged;
  const view = wasActive
    ? refreshed
      ? await scanLibrary(chosen)
      : scanned
    : await scanLibrary(active ?? undefined);
  return {
    ok: true,
    library: view,
    ...(reconciliation.tabs.length === 0 ? {} : { reconciledTabs: reconciliation.tabs }),
  };
}

/**
 * Match missing session tabs and recent-document entries to a scanned document
 * by canonical `document.id`. Legacy path-only entries (no id) stay missing.
 *
 * `recentChanged` tells the caller that the recent-documents manifest was
 * rewritten (a moved recent with no open tab), so the pre-reconciliation
 * `LibraryView` is stale and must be replaced with a fresh scan.
 */
export async function reconcileMovedDocuments(
  root: string,
  documents: LibraryView['documents'],
): Promise<{
  tabs: Array<{ from: string; to: string; documentId: string }>;
  recentChanged: boolean;
}> {
  const byId = new Map<string, string>();
  const duplicateIds = new Set<string>();
  for (const document of documents) {
    if (document.status === 'ok' && document.documentId !== null) {
      if (byId.has(document.documentId)) duplicateIds.add(document.documentId);
      else byId.set(document.documentId, document.packagePath);
    }
  }
  // A duplicated document id (Save a copy / Finder duplicate) cannot identify
  // one package: never bind a missing tab or recent to the wrong copy.
  for (const id of duplicateIds) byId.delete(id);
  if (duplicateIds.size > 0) {
    console.warn(
      `[noteforest] left moved documents unresolved for ${duplicateIds.size} duplicated document id(s): ${[...duplicateIds].join(', ')}`,
    );
  }
  if (byId.size === 0) return { tabs: [], recentChanged: false };
  const reconciled: Array<{ from: string; to: string; documentId: string }> = [];
  let recentChanged = false;

  await enqueueSessionWrite(async () => {
    const session = await readSession();
    const tabs: SessionTabState[] = [];
    let sessionChanged = false;
    for (const tab of session.tabs) {
      const documentId = tab.documentId;
      if (documentId === undefined || documentId === null) {
        tabs.push(tab);
        continue;
      }
      if (await pathExists(documentJsonPath(tab.packagePath))) {
        tabs.push(tab);
        continue;
      }
      const next = byId.get(documentId);
      if (next === undefined) {
        tabs.push(tab);
        continue;
      }
      sessionChanged = true;
      reconciled.push({ from: tab.packagePath, to: next, documentId });
      tabs.push({ ...tab, packagePath: next });
    }
    if (sessionChanged) {
      await writeSessionFile({ ...session, tabs });
    }
  });

  try {
    const read = await readRecentDocuments(appSupportDir());
    let manifestChanged = false;
    const items: RecentDocumentsManifest['items'] = [];
    for (const item of read.manifest.items) {
      if (await pathExists(documentJsonPath(item.path))) {
        items.push(item);
        continue;
      }
      const next = byId.get(item.documentId);
      if (next === undefined) {
        items.push(item);
        continue;
      }
      const summary = documents.find((document) => document.packagePath === next);
      manifestChanged = true;
      items.push({
        ...item,
        path: next,
        title: summary?.title ?? item.title,
      });
    }
    if (manifestChanged) {
      recentChanged = true;
      const manifest: RecentDocumentsManifest = {
        version: read.manifest.version,
        items,
      };
      await fs.mkdir(appSupportDir(), { recursive: true });
      await writeFileAtomic(
        recentManifestPath(appSupportDir()),
        `${JSON.stringify(manifest, null, 2)}\n`,
      );
    }
  } catch {
    // Recent-document reconciliation is best-effort; tabs are the primary state.
  }
  void root;
  return { tabs: reconciled, recentChanged };
}
