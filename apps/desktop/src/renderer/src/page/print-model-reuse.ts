/**
 * Reuse an already completed Page run for a sidebar reader.
 *
 * Page Read/Edit registers its model for the print surface. While it is
 * mounted, the Breaks list needs the same pages and warnings; measuring the
 * document a second time would spend a full markup pass for numbers that are
 * already exact. The snapshot is reused only when it describes the same
 * document revision under the same resolved settings fingerprint — anything
 * else is a different page result and the caller must run its own model.
 */

import type { DocumentRuntime } from '../state/runtime';
import type { PrintPageModelSnapshot } from './print-model-registry';

export function reusablePrintPageModel(
  snapshot: PrintPageModelSnapshot | null,
  packagePath: string,
  runtime: Pick<DocumentRuntime, 'document'>,
  settingsFingerprint: string,
): PrintPageModelSnapshot | null {
  if (snapshot === null) return null;
  if (snapshot.packagePath !== packagePath) return null;
  if (snapshot.document.id !== runtime.document.id) return null;
  if (snapshot.document.revision !== runtime.document.revision) return null;
  if (snapshot.settingsFingerprint !== settingsFingerprint) return null;
  return snapshot;
}
