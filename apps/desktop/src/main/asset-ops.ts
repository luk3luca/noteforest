// Extracted from library.ts (R-01 slice 2).

import { repository } from './library-helpers.js';
import { type Asset, type AssetReadResult, type Document } from '@noteforest/core';
import { type BackupAssetIdsResult, type ImportImageBytesInput, type ImportImageResult, type TrashUnusedImageResult } from '../shared/api.js';
import { MAX_IMAGE_BYTES, SUPPORTED_IMAGE_MIMES, imageMimeFromName } from '../shared/images.js';
import { NodeAssetStore, backupAssetReferences } from '@noteforest/core/node';
import { appSupportDir, isPathInside } from './path-utils.js';
import { errorMessage } from './json-utils.js';
import { promises as fs } from 'node:fs';
import { isDraftKey } from '../shared/drafts.js';
import { isInsideKnownLibrary } from './library-roots-runtime.js';
import path from 'node:path';
import { readImageDimensions } from './image-dimensions.js';
import { trashUnusedAsset } from './unused-images.js';

import { materializedTargetPath } from './drafts.js';
import { openStore } from './document-ops.js';
import type { TrashItem } from './vault-ops.js';

export async function importImageFile(
  packagePath: string,
  filePath: string,
): Promise<ImportImageResult> {
  const target = await materializedTargetPath(packagePath);
  if (!target.ok) return { ok: false, message: target.message };
  packagePath = target.packagePath;
  const opened = await openStore(packagePath);
  if ('error' in opened) return { ok: false, message: opened.error };
  if ('recovery' in opened) return { ok: false, message: opened.recovery.reason };
  const store = opened.store;
  if (store.document === null) return { ok: false, message: 'The document is not open.' };
  if (store.readOnly) {
    return { ok: false, message: 'This note is open read-only; the image wasn’t added.' };
  }

  const mime = imageMimeFromName(filePath);
  if (mime === undefined) {
    return { ok: false, message: 'That file type is not a supported image.' };
  }
  let stat;
  try {
    stat = await fs.stat(filePath);
  } catch (error) {
    return {
      ok: false,
      message: 'The image couldn’t be read.',
      details: error instanceof Error ? error.message : String(error),
    };
  }
  if (!stat.isFile()) return { ok: false, message: 'The selected path is not a file.' };
  if (stat.size === 0) return { ok: false, message: 'The selected image is empty.' };
  if (stat.size > MAX_IMAGE_BYTES) {
    return {
      ok: false,
      message: `That image is larger than ${Math.round(MAX_IMAGE_BYTES / (1024 * 1024))} MB.`,
    };
  }

  let bytes: Uint8Array;
  try {
    bytes = await fs.readFile(filePath);
  } catch (error) {
    return {
      ok: false,
      message: 'The image couldn’t be read.',
      details: error instanceof Error ? error.message : String(error),
    };
  }
  const inserted = await store.assets.insert({
    bytes,
    mime,
    originalName: path.basename(filePath),
    // Native-picker images must carry intrinsic dimensions: M4 layout/PDF
    // never falls back to the 220×120 estimator once the header is readable.
    ...(readImageDimensions(bytes) ?? {}),
  });
  if (!inserted.ok) return { ok: false, message: inserted.error.message };
  return { ok: true, asset: inserted.asset };
}

export function parseOptionalDimension(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;
}

export async function importImageBytes(
  packagePath: string,
  input: ImportImageBytesInput,
): Promise<ImportImageResult> {
  const target = await materializedTargetPath(packagePath);
  if (!target.ok) return { ok: false, message: target.message };
  packagePath = target.packagePath;
  const opened = await openStore(packagePath);
  if ('error' in opened) return { ok: false, message: opened.error };
  if ('recovery' in opened) return { ok: false, message: opened.recovery.reason };
  const store = opened.store;
  if (store.document === null) return { ok: false, message: 'The document is not open.' };
  if (store.readOnly) {
    return { ok: false, message: 'This note is open read-only; the image wasn’t added.' };
  }

  const rawBytes: unknown = input?.bytes;
  const bytes =
    rawBytes instanceof Uint8Array
      ? rawBytes
      : rawBytes instanceof ArrayBuffer
        ? new Uint8Array(rawBytes)
        : null;
  if (bytes === null) return { ok: false, message: 'No image bytes were provided.' };
  if (bytes.byteLength === 0) return { ok: false, message: 'The image is empty.' };
  if (bytes.byteLength > MAX_IMAGE_BYTES) {
    return {
      ok: false,
      message: `That image is larger than ${Math.round(MAX_IMAGE_BYTES / (1024 * 1024))} MB.`,
    };
  }
  const mime = typeof input.mime === 'string' ? input.mime : '';
  if (!SUPPORTED_IMAGE_MIMES.has(mime)) {
    return { ok: false, message: 'That file type is not a supported image.' };
  }
  const originalName =
    typeof input.originalName === 'string' && input.originalName.length > 0
      ? path.basename(input.originalName)
      : undefined;
  const width = parseOptionalDimension(input.width);
  const height = parseOptionalDimension(input.height);
  // Paste/drop normally supplies renderer-measured dimensions. When it cannot
  // (for example a format `createImageBitmap` refuses), decode the header here
  // so the canonical asset still has usable intrinsic dimensions.
  const decoded = width === undefined || height === undefined ? readImageDimensions(bytes) : null;
  const finalWidth = width ?? decoded?.width;
  const finalHeight = height ?? decoded?.height;
  const alt = typeof input.alt === 'string' ? input.alt : undefined;
  const inserted = await store.assets.insert({
    bytes,
    mime,
    ...(originalName === undefined ? {} : { originalName }),
    ...(finalWidth === undefined ? {} : { width: finalWidth }),
    ...(finalHeight === undefined ? {} : { height: finalHeight }),
    ...(alt === undefined ? {} : { alt }),
  });
  if (!inserted.ok) return { ok: false, message: inserted.error.message };
  return { ok: true, asset: inserted.asset };
}

export function imageRecordOf(document: Document | null, assetId: string): Asset | null {
  if (document === null) return null;
  const record = Object.hasOwn(document.assets, assetId) ? document.assets[assetId] : undefined;
  return record === undefined || record.id !== assetId ? null : record;
}

/**
 * Copy one content-addressed image from a source package into the destination
 * package. This is the cross-document clipboard path: the source package only
 * has to be open (or readable) so its verified bytes can be reused; the
 * renderer then records the returned canonical asset with `asset.add`.
 *
 * The id is the SHA-256 of the bytes, so deduplication is automatic when the
 * destination already holds the same image. Missing, changed, or non-image
 * source bytes return a typed failure; the destination is never modified.
 */
export async function copyImageAsset(
  sourcePackagePath: string,
  targetPackagePath: string,
  assetId: string,
): Promise<ImportImageResult> {
  if (!/^[0-9a-f]{64}$/.test(assetId)) {
    return { ok: false, message: 'That image can’t be copied.' };
  }
  const materialized = await materializedTargetPath(targetPackagePath);
  if (!materialized.ok) {
    return {
      ok: false,
      message: materialized.message,
      ...(materialized.details === undefined ? {} : { details: materialized.details }),
    };
  }
  targetPackagePath = materialized.packagePath;
  const source = path.resolve(sourcePackagePath);
  if (!(await isInsideKnownLibrary(source)) || isDraftKey(sourcePackagePath)) {
    return { ok: false, message: 'The source document is outside the known NoteForest libraries.' };
  }
  if (source === path.resolve(targetPackagePath)) {
    return { ok: false, message: 'The source and destination documents are the same.' };
  }

  // Prefer the open canonical document; fall back to a read-only validation so
  // a closed source tab can still paste from its package without taking a lock.
  const openSource = repository.get(source);
  let sourceDocument: Document | null = openSource?.document ?? null;
  if (sourceDocument === null) {
    const validated = await repository.validate(source);
    if (!validated.ok || validated.document === undefined) {
      return {
        ok: false,
        message: 'The source note couldn’t be read.',
        details: validated.ok ? 'no document' : validated.error.message,
      };
    }
    sourceDocument = validated.document;
  }
  const record = imageRecordOf(sourceDocument, assetId);
  if (record === null) {
    return { ok: false, message: 'The copied image is no longer in the source document.' };
  }
  if (!SUPPORTED_IMAGE_MIMES.has(record.mime)) {
    return { ok: false, message: 'The copied asset is not an allowed image type.' };
  }

  const opened = await openStore(targetPackagePath);
  if ('error' in opened) return { ok: false, message: opened.error };
  if ('recovery' in opened) return { ok: false, message: opened.recovery.reason };
  const target = opened.store;
  if (target.document === null) return { ok: false, message: 'The document is not open.' };
  if (target.readOnly) {
    return { ok: false, message: 'This note is open read-only; the image wasn’t added.' };
  }

  const sourceAssets = new NodeAssetStore({
    packagePath: source,
    assetRecord: (id) => {
      const value = Object.hasOwn(sourceDocument?.assets ?? {}, id)
        ? sourceDocument?.assets[id]
        : undefined;
      return value;
    },
  });
  const read = await sourceAssets.readVerified(assetId);
  if (!read.ok) {
    return {
      ok: false,
      message:
        read.reason === 'changed'
          ? 'The source image changed; it was not copied.'
          : 'The source image bytes are missing; it was not copied.',
    };
  }
  const inserted = await target.assets.insert({
    bytes: read.bytes,
    mime: record.mime,
    ...(record.originalName === undefined ? {} : { originalName: record.originalName }),
    ...(record.width === undefined ? {} : { width: record.width }),
    ...(record.height === undefined ? {} : { height: record.height }),
  });
  if (!inserted.ok) return { ok: false, message: inserted.error.message };
  return { ok: true, asset: inserted.asset };
}

/**
 * Asset ids that this note's valid backups still reference in their content
 * (DR1b, DR1c).
 *
 * `backupAssetReferences` reads `<appSupport>/backups/<note>` and parses up to
 * 50 `document.json` snapshots; it is off the save path and only runs on the
 * Health report refresh and once per cleanup pass. Retention is by content
 * reference — an image node or an image anchor, never an asset record alone —
 * so an image becomes reclaimable when the backups that reference it rotate
 * out. Unreadable or invalid backups retain nothing because they cannot be
 * restored.
 */
export async function assetIdsInBackups(packagePath: string): Promise<BackupAssetIdsResult> {
  if (typeof packagePath !== 'string' || packagePath.length === 0) {
    return { ok: false, message: 'No note was provided.' };
  }
  try {
    const references = await backupAssetReferences(packagePath, {
      appSupportDir: appSupportDir(),
    });
    return { ok: true, assetIds: references.assetIds };
  } catch (error) {
    return {
      ok: false,
      message: 'The backups couldn’t be checked.',
      details: errorMessage(error),
    };
  }
}

/**
 * Move one unused image file to the OS Trash, before its record is removed with
 * the guarded `asset.remove` command. The record must be unreferenced and the
 * file must be the content address inside this package's real `assets/`.
 */
export async function trashUnusedImage(
  packagePath: string,
  assetId: string,
  trashItem: TrashItem,
): Promise<TrashUnusedImageResult> {
  if (typeof packagePath !== 'string' || packagePath.length === 0) {
    return { ok: false, code: 'not-open', message: 'No note was provided.' };
  }
  const opened = await openStore(packagePath);
  if ('error' in opened) {
    return { ok: false, code: 'not-open', message: opened.error };
  }
  if ('recovery' in opened) {
    return {
      ok: false,
      code: 'not-open',
      message: 'This note can’t be opened, so its images can’t be cleaned up.',
      ...(opened.recovery.reasonDetails === undefined
        ? {}
        : { details: opened.recovery.reasonDetails }),
    };
  }
  return trashUnusedAsset(
    {
      packagePath: opened.store.packagePath,
      assetsPath: opened.store.assetsPath,
      document: opened.store.document,
      readOnly: opened.store.readOnly,
    },
    assetId,
    trashItem,
  );
}

export type OpenAssetFailureReason = 'asset-missing' | 'asset-changed' | 'asset-unsupported';

export type OpenAssetResolution =
  | { ok: true; id: string; mime: string; bytes: Uint8Array }
  | { ok: false; id: string; reason: OpenAssetFailureReason; message: string };

/** Minimal store shape needed to resolve one image asset; testable without IPC. */
export interface AssetResolutionStore {
  readonly packagePath: string;
  readonly assetsPath: string;
  readonly document: Document | null;
  readonly assets: { readVerified(id: string): Promise<AssetReadResult> };
}

export function assetMissing(id: string, message: string): OpenAssetResolution {
  return { ok: false, id, reason: 'asset-missing', message };
}

/**
 * Resolve and serve one content-addressed image from a specific package.
 *
 * The record must exist, its MIME must be an allowed image type, and the file
 * must stay inside a real (non-symlinked-out) `assets/` directory. Bytes come
 * from the verified read: a missing file or SHA-256 mismatch returns a typed
 * failure and never falls back to the changed bytes.
 */
export async function resolveStoreAsset(
  store: AssetResolutionStore,
  id: string,
): Promise<OpenAssetResolution> {
  if (!/^[0-9a-f]{64}$/.test(id)) return assetMissing(id, 'asset id is malformed');
  const document = store.document;
  if (document === null) return assetMissing(id, 'no document is open');
  const asset = document.assets[id];
  if (asset === undefined || asset.id !== id) {
    return assetMissing(id, `asset record ${id} is missing`);
  }
  if (!SUPPORTED_IMAGE_MIMES.has(asset.mime)) {
    return {
      ok: false,
      id,
      reason: 'asset-unsupported',
      message: `asset ${id} is not an allowed image type`,
    };
  }
  const lexicalPath = resolvePackageAssetPath(store.packagePath, store.assetsPath, asset.path);
  if (lexicalPath === null) return assetMissing(id, `asset ${id} has an invalid path`);
  // Content-addressed ids name exactly one file. A crafted record cannot map a
  // hash id to a different file inside the same assets directory.
  if (lexicalPath !== path.join(path.resolve(store.assetsPath), id)) {
    return assetMissing(id, `asset ${id} does not resolve to its content address`);
  }

  // Lexical containment is not enough: an `assets/` directory symlink can move
  // the root outside the package. Resolve both roots and the final file before
  // reading. This narrows (but cannot remove) the lstat/read TOCTOU window.
  const packageRoot = await fs.realpath(store.packagePath).catch(() => null);
  const assetsRoot = await fs.realpath(store.assetsPath).catch(() => null);
  if (packageRoot === null || assetsRoot === null || !isPathInside(packageRoot, assetsRoot)) {
    return assetMissing(id, `asset ${id} resolves outside the package`);
  }
  const fileRealPath = await fs.realpath(lexicalPath).catch(() => null);
  if (fileRealPath === null || !isPathInside(assetsRoot, fileRealPath)) {
    return assetMissing(id, `asset ${id} resolves outside the assets directory`);
  }
  try {
    const stat = await fs.lstat(lexicalPath);
    if (!stat.isFile()) return assetMissing(id, `asset ${id} is not a regular file`);
  } catch {
    return assetMissing(id, `asset ${id} is missing`);
  }

  const read = await store.assets.readVerified(id);
  if (!read.ok) {
    if (read.reason === 'changed') {
      return { ok: false, id, reason: 'asset-changed', message: read.message };
    }
    return assetMissing(id, read.message);
  }
  return { ok: true, id, mime: asset.mime, bytes: read.bytes };
}

/**
 * Resolve one content-addressed id against the open document packages. The
 * renderer's custom-protocol requests can only read an asset that a live
 * document actually records, and only from that package's `assets/` tree.
 */
export async function resolveOpenAsset(id: string): Promise<OpenAssetResolution> {
  if (!/^[0-9a-f]{64}$/.test(id)) return assetMissing(id, 'asset id is malformed');
  let firstFailure: OpenAssetResolution | null = null;
  for (const store of repository.openStores()) {
    const asset = store.document?.assets[id];
    if (asset === undefined || asset.id !== id) continue;
    const resolved = await resolveStoreAsset(store, id);
    if (resolved.ok) return resolved;
    firstFailure ??= resolved;
  }
  return firstFailure ?? assetMissing(id, `asset record ${id} is missing`);
}

/**
 * Lexical containment check for one recorded asset path. `path.resolve` makes
 * absolute paths, `..` segments, and drive-letter paths impossible to smuggle
 * past the `assets/` root; the caller still checks the file type and rejects
 * symlinks with `lstat`.
 */
export function resolvePackageAssetPath(
  packagePath: string,
  assetsPath: string,
  assetPath: unknown,
): string | null {
  if (typeof assetPath !== 'string' || assetPath.length === 0) return null;
  const assetsRoot = path.resolve(assetsPath);
  const filePath = path.resolve(packagePath, assetPath);
  const relative = path.relative(assetsRoot, filePath);
  if (relative.length === 0 || relative.startsWith('..') || path.isAbsolute(relative)) {
    return null;
  }
  return filePath;
}

