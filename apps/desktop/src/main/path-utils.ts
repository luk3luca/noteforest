/**
 * Main-process path helpers shared across the library modules.
 *
 * `isPathInside` / `isStrictlyInside` deduplicate the containment checks that
 * previously lived in `backup-restore` and `unused-images`; `libraryDir` /
 * `appSupportDir` resolve the two process-wide roots every store keys its state
 * by. These are leaf helpers: they import nothing from the library modules.
 */

import os from 'node:os';
import path from 'node:path';
import { defaultAppSupportDir } from '@noteforest/core/node';

/** True when `candidate` is `root` itself or any path below it. */
export function isPathInside(root: string, candidate: string): boolean {
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(candidate);
  return resolved === resolvedRoot || resolved.startsWith(`${resolvedRoot}${path.sep}`);
}

/** Strict containment: `candidate` must be below `root`, not equal to it. */
export function isStrictlyInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative.length > 0 && !relative.startsWith('..') && !path.isAbsolute(relative);
}

export function libraryDir(): string {
  const override = process.env['NOTEFOREST_LIBRARY'];
  if (override !== undefined && override.length > 0) return path.resolve(override);
  return path.join(os.homedir(), 'Documents', 'NoteForest');
}

export function appSupportDir(): string {
  return process.env['NOTEFOREST_APP_SUPPORT'] ?? defaultAppSupportDir();
}
