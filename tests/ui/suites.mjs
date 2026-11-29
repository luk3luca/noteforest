/**
 * UI suite list and surface groups.
 *
 * Pure data with no side effects: imported by `run.mjs` to schedule the pool and
 * by `apps/desktop/test/ui-suite-list.test.ts` to prove the list equals
 * `tests/ui/*.test.mjs` exactly. A new suite must be added here or the meta-test
 * fails; a removed suite must be removed here too.
 */

export const FILES = [
  'shell-core.test.mjs',
  'shell-frame.test.mjs',
  'ui-chrome.test.mjs',
  'editor-editing.test.mjs',
  'special-text.test.mjs',
  'anchor-callouts.test.mjs',
  'anchor-surfaces.test.mjs',
  'formula-anchors.test.mjs',
  'reference-edges.test.mjs',
  'document-health.test.mjs',
  'images.test.mjs',
  'image-anchors.test.mjs',
  'page-view.test.mjs',
  'page-scroll.test.mjs',
  'page-edit-overlay.test.mjs',
  'page-edges.test.mjs',
  'page-layout.test.mjs',
  'print-compositor.test.mjs',
  'pdf-export.test.mjs',
  'export-ui.test.mjs',
  'settings-layout.test.mjs',
  'settings-platform.test.mjs',
  'settings-page.test.mjs',
  'settings-advanced.test.mjs',
  'settings-shell-layout.test.mjs',
  'editor-shortcuts.test.mjs',
  'overlay-command-gate.test.mjs',
  'command-surface.test.mjs',
  'appearance.test.mjs',
  'document-status.test.mjs',
  'data-recovery.test.mjs',
  'editor-surfaces.test.mjs',
  'library-surface.test.mjs',
  'document-lifecycle.test.mjs',
  'markdown-file-view.test.mjs',
  'vault-library.test.mjs',
  'find-bar.test.mjs',
  'highlighter.test.mjs',
  'sidebar-system.test.mjs',
  'manual-breaks.test.mjs',
];

/**
 * Suites that launch enough Electron apps (six full app lifecycles, real OS
 * Trash) to be unreliable in the parallel pool. They run after the pool with
 * concurrency 1: ~15s, instead of a 600s pool timeout.
 */
export const SERIAL_FILES = new Set([
  'document-lifecycle.test.mjs',
  // Real OS Trash moves plus several app lifecycles: keep it off the pool.
  'vault-library.test.mjs',
  // Copy-as-rich-text owns the OS clipboard. `special-text` writes the same
  // clipboard in the pool, so running both at once pastes the other suite's
  // formula and fails a correct app (reproduced on 17 November 2026).
  'markdown-file-view.test.mjs',
  // The highlighter copy/paste scenarios write the OS clipboard too (copy a
  // highlighted phrase between blocks and between documents).
  'highlighter.test.mjs',
]);

function unique(values) {
  return [...new Set(values)];
}

export const GROUPS = {
  shell: [
    'shell-core.test.mjs',
    'shell-frame.test.mjs',
    'ui-chrome.test.mjs',
    'editor-editing.test.mjs',
    'special-text.test.mjs',
    'overlay-command-gate.test.mjs',
    'command-surface.test.mjs',
    'appearance.test.mjs',
    'document-status.test.mjs',
    'data-recovery.test.mjs',
    'editor-surfaces.test.mjs',
    'library-surface.test.mjs',
    'document-lifecycle.test.mjs',
    'settings-shell-layout.test.mjs',
    'markdown-file-view.test.mjs',
    'vault-library.test.mjs',
    'find-bar.test.mjs',
    'sidebar-system.test.mjs',
    'manual-breaks.test.mjs',
  ],
  settings: [
    'settings-layout.test.mjs',
    'settings-platform.test.mjs',
    'settings-page.test.mjs',
    'settings-advanced.test.mjs',
    'settings-shell-layout.test.mjs',
    'editor-shortcuts.test.mjs',
    'overlay-command-gate.test.mjs',
    'appearance.test.mjs',
    'document-status.test.mjs',
  ],
  anchors: [
    'anchor-callouts.test.mjs',
    'anchor-surfaces.test.mjs',
    'formula-anchors.test.mjs',
    'reference-edges.test.mjs',
    'document-health.test.mjs',
  ],
  images: [
    'images.test.mjs',
    'image-anchors.test.mjs',
  ],
  markdown: ['markdown-file-view.test.mjs'],
  page: [
    'page-view.test.mjs',
    'page-scroll.test.mjs',
    'page-edit-overlay.test.mjs',
    'page-edges.test.mjs',
    'page-layout.test.mjs',
    'print-compositor.test.mjs',
    'pdf-export.test.mjs',
    'export-ui.test.mjs',
    'appearance.test.mjs',
    // The bar spans both surfaces: it floats in Continuous and rings a block
    // on the Page, so the Page group runs it too.
    'find-bar.test.mjs',
    // A stored mark renders in both surfaces and prints: the Page group owns
    // the Page/PDF evidence.
    'highlighter.test.mjs',
  ],
};

GROUPS.all = FILES;
GROUPS.core = unique([...GROUPS.shell, ...GROUPS.settings]);

/**
 * Explicit timeout reason. A killed child reports `signal SIGKILL`, which says
 * nothing about why; the gate should say the suite timed out.
 */
export function formatTimeoutReason(timeoutMs) {
  const seconds = timeoutMs / 1000;
  return `timed out after ${Number.isInteger(seconds) ? seconds : seconds.toFixed(1)} s`;
}

/**
 * One summary line for a suite result. Pure: the runner passes the child's
 * exit code, signal, timeout flag, and duration.
 */
export function formatSuiteResult(result) {
  const seconds = (result.durationMs / 1000).toFixed(1);
  if (result.timedOut === true) {
    return `FAIL ${result.file} (${seconds}s, ${formatTimeoutReason(result.timeoutMs)})`;
  }
  if (result.code === 0) return `PASS ${result.file} (${seconds}s)`;
  const reason =
    result.signal === undefined || result.signal === null
      ? `exit ${result.code}`
      : `signal ${result.signal}`;
  return `FAIL ${result.file} (${seconds}s, ${reason})`;
}
