# Batch — Structural refactor wave 1 (R-01, R-03, R-04)

**Role:** Builder (parallel worktrees)
**Base:** `a7af4e9` (main)
**Scope:** pure structural refactors. No behavior, schema, UX, or dependency changes.
**Integration:** the orchestrator merges each slice, runs the full gate once, and owns
`docs/architecture/codebase-audit-2026-11.md`.

Each slice is one commit on its own branch. Do not edit `docs/batch/`, the audit, `docs/plan.md`,
or another slice's files. Report the branch, commit, changed files and real command timings.

## Shared rules

- Read `AGENTS.md`, this brief, and only the linked files.
- Preserve every public export and every observable behavior. A refactor that changes output,
  ordering, error types, IPC channels or DOM classes is out of scope.
- No new dependencies. No destructive git commands. No secrets.
- Do not run `npm run verify` or the full UI suite; the orchestrator does that once after integration.
  Run the targeted checks named below.
- If `node_modules` is missing in the worktree, symlink the main checkout's
  `/Users/luca/Coding/Personal/noteforest/node_modules` into it; do not reinstall.
- Stop and report if the refactor would need a behavior change, a public contract change, or an ADR.

## R-01 — Decompose `apps/desktop/src/main/library.ts` (first coherent slice)

**Goal:** remove at least ~1,200 LOC from `library.ts` without changing behavior.

**In scope:**
- Extract `seed-fixtures.ts`: `seedDocument`, `demoDocument`, `performanceDocument`,
  `performanceMixedDocument`, `withAnchoredBranches`, and the small content/branch seed helpers.
  `main/index.ts` keeps importing `seedDocument` from `library.ts`; re-export it there.
- Extract `session-store.ts`: session read/write, the serialized write queue, legacy override
  migration, and the types/functions that only serve the session file.
- Extract `settings-store.ts`: settings read/write/defaults and the app-settings queue.
- Extract `library-roots-runtime.ts`: active library path, library roots, recent-library
  read/write/remove, and their write queue.
- Add `main/path-utils.ts` for the duplicated `isPathInside`/`isStrictlyInside` and
  `main/json-utils.ts` for `isRecord`/`errorMessage`/`messageOf` when those helpers are used by
  more than one extracted module; update call sites in `library.ts` only.
- Keep `library.ts` as the public barrel for the main process: existing imports from
  `../src/main/library` must keep working.

**Out of scope:** `document-ops`, `asset-ops`, `vault-ops`, the seed document shapes, IPC channels,
lock semantics, save ordering, and any logic change. Those remain for a later slice.

**Read:** `apps/desktop/src/main/library.ts`, `apps/desktop/src/main/index.ts`,
`apps/desktop/src/shared/api.ts`, `apps/desktop/test/{library-roots,document-lifecycle-main,backup-restore,recovery-library,vault-main,library-rich-cell,settings,markdown-files}.test.ts`.

**Acceptance:**
- `library.ts` loses at least ~1,200 LOC, with the extracted modules owning the listed seams.
- No public export removed from `library.ts`.
- `npm run typecheck` passes.
- `npm run check:boundaries` passes.
- `npx vitest run apps/desktop/test` passes (same count as before the slice).
- `rg` shows no leftover duplicate `isPathInside`/`isStrictlyInside`/`errorMessage` copies in the
  extracted modules.

## R-03 — Split `apps/desktop/src/renderer/src/styles.css` by surface

**Goal:** one CSS manifest plus per-surface partials, with the same computed cascade, and a print
entry that no longer loads the shell/editor/settings CSS.

**In scope:**
- Create `src/renderer/src/styles/` partials: `tokens`, `shell`, `sidebar`, `editor`, `page`,
  `dialogs`, `settings`, `markdown`, `print`. Keep `styles.css` as the import manifest in the
  **exact original order** (or a single ordered `@import` list). Vite must bundle the same order.
- Extract `page-paper.css` (page + print paper/sheet/fragment rules) and make the print entry
  import only what it needs: `print.css`, `page-paper.css`, tokens, and any shared primitive it
  actually uses. Do not import the shell/editor/settings partials in the print entry.
- Remove only the proven duplicates named in R-03: the duplicated
  `.nf-tab[data-active="true"]` rule, the duplicated `hljs-*` block, the duplicated
  `.tableWrapper` scrollbar block, and the hardcoded page colors shared between `.nf-page-scope`
  and `.nf-page-edit-prose` (replace with the existing token).
- Do not rename selectors, change specificity, reorder rules inside a surface, or change tokens
  unless the duplicate removal requires it.

**Out of scope:** visual redesign, token changes beyond deduplication, print layout logic.

**Read:** `apps/desktop/src/renderer/src/styles.css`, `apps/desktop/src/renderer/src/print/`,
`apps/desktop/src/renderer/index.html` / print entry, `tests/visual/`, `tests/ui/m4b1-page-view.test.mjs`,
`tests/ui/m4c1-print-compositor.test.mjs`, `tests/ui/m4c2-pdf-export.test.mjs`.

**Acceptance:**
- `npm run build` passes.
- `node --test tests/ui/m4b1-page-view.test.mjs` passes.
- `node --test tests/ui/m4c1-print-compositor.test.mjs` passes.
- `node --test tests/ui/m4c2-pdf-export.test.mjs` passes.
- `node --test tests/visual/m4b1-page-view.test.mjs` passes (build first).
- The print entry's CSS imports do not include `sidebar`, `editor`, `settings` or `dialogs`
  partials. Show the import list in the report.
- `styles.css` no longer contains the named duplicate blocks.

## R-04 — Decompose `packages/core/src/anchors.ts`

**Goal:** a thin `anchors.ts` barrel over `packages/core/src/anchors/` modules, with the same
exports and behavior.

**In scope:**
- Split into `anchors/{shared,selectors,bindings,projection,index,resolve}.ts`:
  - `shared`: small pure helpers/types used by more than one module;
  - `selectors`: selector validation, mirror checks, selector-shaped helpers;
  - `bindings`: binding read/write/inspection, `anchor` marks, atomic `anchorIds`;
  - `projection`: plain-text projection, occurrences, ranges, node paths;
  - `index`: `buildBlockAnchorIndex` and the per-block index types;
  - `resolve`: `resolveAnchor`, document resolution, compare/order.
- `anchors.ts` becomes a barrel that re-exports every current public symbol. Internal imports point
  at the new modules; no behavior changes.
- Add `packages/core/src/guards.ts` with `isRecord` (and only the guards needed by the new modules),
  and use it in the split modules and `structure-index.ts`/`validation.ts` where the local copy is
  identical. Do not rewrite unrelated core files.

**Out of scope:** structural sharing in `executeCommand`, order-key helper merges, asset/vault
deduplication, changes to resolution rules or selector formats.

**Read:** `packages/core/src/anchors.ts`, `packages/core/src/index.ts`,
`packages/core/src/{block-ops.ts,duplicate.ts,validation.ts,anchor-index.ts,structure-index.ts}`,
`packages/core/test/{anchors,anchor-commands,anchor-index,fixtures,split-merge}.test.ts`.

**Acceptance:**
- All current `anchors.ts` named exports still exist from `@noteforest/core` (the barrel).
- `npm run typecheck` passes.
- `npm run check:boundaries` passes.
- `npx vitest run packages/core` passes (432 tests before the slice).
- No import cycle; the modules may import `shared`/`guards` but not the barrel.
- `anchors.ts` is at most a thin re-export file (no implementation blocks).

## R-05 — Decompose `packages/layout/src/layout.ts`

**Goal:** remove the compaction/legacy-beside/anchor-resolution blocks from `layout.ts` without
changing any layout or pagination result.

**In scope:**
- Extract `layout-compaction.ts`, `layout-beside-legacy.ts` and `anchor-resolution.ts` from
  `packages/layout/src/layout.ts`; keep `layout.ts` as the orchestrator and preserve its public
  exports/types.
- Consolidate `Rect`/`right`/`bottom`/`clamp`/`round`/`isRecord` copies into
  `packages/layout/src/geometry.ts` where they are identical; update imports in `layout.ts` and the
  extracted modules only.
- No change to page packing, gaps, indents, anchor geometry, pagination or defects.

**Read:** `packages/layout/src/layout.ts`, `geometry.ts`, `packages/layout/test/`,
`packages/pdf/test/`, `tests/ui/m4b1-page-view.test.mjs`, `tests/ui/m4c1-print-compositor.test.mjs`.

**Acceptance:**
- `npm run typecheck` and `npm run check:boundaries` pass.
- `npx vitest run packages/layout packages/pdf` passes.
- `node --test tests/ui/m4b1-page-view.test.mjs` and `tests/ui/m4c1-print-compositor.test.mjs` pass.
- `layout.ts` loses at least ~350 LOC and keeps the same public exports.

## R-06 — Move runtime ProseMirror surgery into `EditorProjection`

**Goal:** `state/runtime.ts` stops owning direct transaction surgery; one shared helper set owns
block location, branchChildren insertion/move/removal.

**In scope:**
- Move `insertCreatedBlock`, `moveBlockNodeToNewParent`, `moveBlockNodeInEditor`,
  `removeBlockNodeInEditor` and the private locate/position helpers into
  `state/editor-projection.ts` behind methods on `EditorProjection`; `DocumentRuntime` delegates.
- Deduplicate `blockIdAtSelection` (currently in `DocumentEditor`, `editor-projection`, and
  `runtime`) into one exported helper; deduplicate `locateBlock` copies into one helper scoped to
  the projection.
- Preserve current selection restoration, history behavior, fallback rebuilds and return values.

**Read:** `apps/desktop/src/renderer/src/state/runtime.ts`,
`state/editor-projection.ts`, `editor/DocumentEditor.tsx`, `state/text-history.ts`,
`tests/e2e/m2-editor.test.mjs`, `apps/desktop/test/audit-wave3-state.test.ts`.

**Acceptance:**
- `npm run typecheck`, `npm run check:boundaries`, `npx vitest run apps/desktop/test` pass.
- `npm run e2e` passes (16/16).
- `runtime.ts` loses at least ~350 LOC and has no direct `state.tr` block surgery left for these
  operations.

## R-07 — Deduplicate Page/Print/Preview fragment and sheet rendering

**Goal:** one fragment box, one defect badge, one page projection hook; Page Read/Edit, the print
compositor and the settings preview render the same boxes.

**In scope:**
- Add `page/PageFragment.tsx` exporting the shared `PageFragmentBox` and `DefectBadge`.
- Use it from `page/PageView.tsx`, the print sheet (`print/`), and remove the duplicate fragment
  markup; keep the public DOM classes/attributes the UI tests select.
- Share `usePageProjection` (or the existing projection hook) between `PageView` and
  `settings/PageSettingsPreview.tsx`.
- No change to layout, pagination, print model, styles or page settings.

**Read:** `apps/desktop/src/renderer/src/page/{PageView,PageFragment}.tsx`,
`print/` sheet components, `settings/PageSettingsPreview.tsx`,
`tests/ui/{m4b1-page-view,m4b1b1-page-edit-overlay,m4c1-print-compositor,m4c2-pdf-export,m4d1-page-density}.test.mjs`,
`tests/visual/m4b1-page-view.test.mjs`.

**Acceptance:**
- `npm run typecheck`, `npm run check:boundaries`, `npm run build` pass.
- `node --test tests/ui/m4b1-page-view.test.mjs`, `m4b1b1-page-edit-overlay`, `m4c1-print-compositor`,
  `m4c2-pdf-export`, `m4d1-page-density` pass.
- `node --test tests/visual/m4b1-page-view.test.mjs` passes.
- No duplicate fragment markup remains in `PageView`/`PrintSheet`; the shared component is the only
  owner of page-fragment box and defect badge classes.

## R-02 — Split `main/index.ts` IPC registration

**Goal:** move the `registerIpc()` handlers into `apps/desktop/src/main/ipc/` modules behind one
sender/guard wrapper, without changing a channel, payload or response.

**In scope:**
- Extract `ipc/library.ts`, `ipc/document.ts`, `ipc/markdown.ts`, `ipc/settings.ts` (split by the
  existing channel families).
- Add `ipc/handle.ts` with `handleFromMainWindow(channel, handler)` that preserves the current
  `event.sender.id === mainWindow.webContents.id` check and performs the same runtime argument
  guards each handler already had. Do not add stricter validation that changes accepted input.
- `registerIpc()` remains the single registration entry; it delegates to the family modules.
- Preserve channel names, return shapes, error mapping, ordering and listener counts. No preload or
  renderer API change.

**Read:** `apps/desktop/src/main/index.ts`, `apps/desktop/src/preload/index.ts`,
`apps/desktop/src/shared/api.ts`, `tests/e2e/m2-editor.test.mjs`,
`tests/recovery/m2f-recovery.test.mjs`.

**Acceptance:**
- `npm run typecheck`, `npm run check:boundaries`, `npm run build` pass.
- `npx vitest run apps/desktop/test` passes.
- `node --test tests/e2e/m2-editor.test.mjs` passes (16/16; build first).
- `node --test tests/recovery/m2f-recovery.test.mjs tests/recovery/m2f-backup-restore.test.mjs`
  passes.
- `index.ts` loses at least ~500 LOC and `registerIpc` is a short delegation function.

## R-08a — Decompose `renderer/src/actions.ts`

**Goal:** `actions.ts` becomes a public barrel over `actions/{tabs,vault,view,menus}.ts`; every
current export keeps its name and behavior.

**In scope:**
- `tabs`: open/close/activate tabs, open document/Markdown/library paths, create/rename/save/close,
  draft materialization and recent-tab helpers.
- `vault`: library roots, vault folder/file operations, trash/remove/missing-document flows and
  their confirmation dialogs.
- `view`: layout, interaction mode, zoom, page navigation, find and focus/reveal helpers.
- `menus`: block/chapter/context menu entry points and health/details dialog opening.
- `actions.ts` re-exports all current symbols; internal imports point at the new modules. Preserve
  command IDs, dialogs and return values. No behavior changes.

**Out of scope:** `SettingsDialog`, `Sidebar`, `Dialogs.tsx` (R-08b), state/runtime, page/print.

**Read:** `apps/desktop/src/renderer/src/actions.ts`, `commands/`,
`apps/desktop/src/renderer/src/state/{shell,runtime}.ts`, `tests/ui/command-surface.test.mjs`,
`tests/ui/library-surface.test.mjs`, `tests/ui/ui-batch-a.test.mjs`.

**Acceptance:**
- `npm run typecheck`, `npm run check:boundaries`, `npm run build` pass.
- `npx vitest run apps/desktop/test` passes.
- `node --test tests/ui/command-surface.test.mjs`, `tests/ui/library-surface.test.mjs` and
  `tests/ui/ui-batch-a.test.mjs` pass.
- `actions.ts` loses at least ~1,500 LOC and remains a re-export barrel.

## R-08b1 — Split `SettingsDialog.tsx` and collapse page-settings wrappers

**Goal:** `SettingsDialog.tsx` becomes a thin navigation shell over three extracted pages, and the
~15 repeated `runImmediate` wrappers in `usePageSettingsController.ts` share one helper. Every
settings row, DOM attribute, ARIA label, dialog id and persistence behavior stays identical.

**In scope:**
- Create `settings/pages/PageSettingsPage.tsx`, `EditorSettingsPage.tsx`, `DataSettingsPage.tsx`
  under `apps/desktop/src/renderer/src/settings/`. Move the JSX and local helpers for each nav
  target (`page`, `appearance`/`editor`, `data`) into its page module; `SettingsDialog.tsx` keeps
  only the nav definition, active-page resolution, header/footer and the `<section
  className="nf-settings-pane">` switch.
- Keep the existing `NAV_ITEMS` ids and order, `data-page-setup-section`, `data-page-chrome-section`,
  `data-page-typography-section`, `data-page-density-section`, `data-shortcuts-section`,
  `data-settings-*`, `aria-label` strings and all option labels byte-identical.
- In `usePageSettingsController.ts`, replace the repeated `void runImmediate((target) => ...)`
  wrappers with one local helper (e.g. `applyImmediate(update)`) that calls
  `runImmediatePageSettingsWrite` with the same target/scope/error handling. Do not change when a
  write is immediate vs queued, and do not change any toast copy.
- `PageLayoutSection`, `PageSettingsPreview`, `usePageSettingsController` and the settings store
  keep their public imports; only consumers inside these files change.

**Out of scope:** settings *behavior*, storage format/schema, `PageSettingsPreview` (R-07 already
owns it), `Sidebar.tsx`, `Dialogs.tsx` (R-08b2), styles, and the app shell.

**Read:** `apps/desktop/src/renderer/src/shell/SettingsDialog.tsx`,
`settings/usePageSettingsController.ts`, `settings/PageLayoutSection.tsx`,
`settings/PageSettingsPreview.tsx`, `state/settings.ts`,
`tests/ui/{m4e1-settings-platform,ui-settings-advanced,settings-shell-layout,ui-appearance-v3,ui-dialog-frame}.test.mjs`,
`apps/desktop/test/settings.test.ts`.

**Acceptance:**
- `npm run typecheck`, `npm run check:boundaries`, `npm run build` pass.
- `npx vitest run apps/desktop/test` passes.
- `node --test tests/ui/m4e1-settings-platform.test.mjs`, `ui-settings-advanced.test.mjs`,
  `settings-shell-layout.test.mjs`, `ui-appearance-v3.test.mjs`, `ui-dialog-frame.test.mjs` pass.
- `SettingsDialog.tsx` loses at least ~900 LOC and contains no page-body JSX beyond the pane switch.
- A DOM/aria/data-attribute diff of the rendered settings dialog (before vs after) is empty for
  each nav target; show the comparison command in the report.
- `usePageSettingsController.ts` loses at least ~120 LOC and has one `runImmediate` helper.

## R-08b2 — Split `Sidebar.tsx` dialog families and `Dialogs.tsx`

**Goal:** `Sidebar.tsx` owns `LibrarySection` and `OutlineSection`; `Dialogs.tsx` becomes a thin
dispatcher over dialog-family modules. Dialog ids, `overlay-owner` arbitration and every
`data-dialog`/`data-testid` selector stay identical.

**In scope:**
- Extract `LibrarySection` (currently `Sidebar.tsx:481–765`) and `OutlineSection`
  (`Sidebar.tsx:827–1300`) into `shell/LibrarySection.tsx` and `shell/OutlineSection.tsx`; keep
  `InlineRenameInput` and shared row helpers in a small `shell/sidebar-parts.ts` module owned by
  both. `Sidebar.tsx` keeps the frame, activity bar and the two section mounts.
- Split `Dialogs.tsx` into `shell/dialogs/{library,document,block,editor}.tsx` by family:
  library/draft (`NewLibraryDialog`, `NewFolderDialog`, `RenameFolderDialog`,
  `MoveVaultEntryDialog`, `UnusedImagesDialog`), document/trash/restore (`TrashDocumentDialog`,
  `OverwriteDialog`, `RestoreBackupDialog`, `AutoCloseDialog`), block/reference (`DeleteBlockDialog`,
  `MoveDialog`, `LinkReferenceDialog`, `RenameDialog`), editor/special-text (`LinkDialog`,
  `MathDialog`, `ImageAltDialog`). `Dialogs.tsx` keeps the `dialog.kind` switch and all overlay
  gating.
- Do not change dialog `kind` strings, `data-dialog` attributes, focus management, initial focus,
  `dialog-target` helpers or `overlay-owner` calls.
- Do not change `AGENTS.md`, spec/UX/docs beyond `docs/architecture/codebase-audit-2026-11.md`.

**Out of scope:** R-08b1 settings, `actions.ts` (R-08a), runtime state, styles, save/lock lifecycle.

**Read:** `apps/desktop/src/renderer/src/shell/{Sidebar,Dialogs,dialog-target,overlay-owner}.ts`,
`actions.ts` barrel, `shell/useDocumentHealth.ts`,
`tests/ui/{ui-dialog-frame,ui-overlay-command-gate,library-surface,sidebar-system,m3h3-live-health,command-surface}.test.mjs`,
`apps/desktop/test/{dialogs,overlay-owner}*.test.ts` (if present).

**Acceptance:**
- `npm run typecheck`, `npm run check:boundaries`, `npm run build` pass.
- `npx vitest run apps/desktop/test` passes.
- `node --test tests/ui/ui-dialog-frame.test.mjs`, `ui-overlay-command-gate.test.mjs`,
  `library-surface.test.mjs`, `sidebar-system.test.mjs`, `m3h3-live-health.test.mjs`,
  `command-surface.test.mjs` pass.
- `Sidebar.tsx` loses at least ~700 LOC and `Dialogs.tsx` loses at least ~1,300 LOC.
- Every dialog kind still opens and closes through the same menu/palette/shortcut path; no new
  dialog is added and none is removed. Show a `data-dialog` selector inventory before/after.

## Execution note for R-08b1 / R-08b2

Run them as **two separate commits on the same branch**, in this order: b1 then b2. Both are
UI-heavy: do not run them in parallel worktrees, and do not run `npm run verify` inside a builder.
The orchestrator runs the full gate once after both are merged. Stop and report rather than
changing a dialog id, a settings label, a persistence path, or an overlay gating rule.

## R-01 slice 2 — Drain the remaining operations from `main/library.ts`

**Goal:** `library.ts` becomes a thin public barrel plus `bootstrap()` and the document-settings
wrappers; the document, asset, vault and draft operations move into four sibling modules. All 77
public exports and every persistence/lock behavior stay identical.

**Current state:** slice 1 already moved `session-store`, `settings-store`, `library-roots-runtime`,
`seed-fixtures`, `path-utils` and `json-utils`; `library.ts` is 3,212 LOC. Existing imports from
`../src/main/library` (main IPC modules, preload-facing code, tests) must keep working through the
barrel.

**In scope:**
- `drafts.ts` (~411 LOC): `DraftSession`, `draftSessions`, `draftSessionForPath`, `draftSnapshot`,
  `createDraftSession`, `materializeDraftSession`, `chooseDraftLibrary`,
  `discardAllDraftSessions`, `draftSessionPaths`.
- `document-ops.ts` (~968 LOC): `repository` (`NodeDocumentRepository`), `dedupeWarnings` (or move
  it to the shared helper below), `documentSummaryFromRow`, `libraryTreeFromVault`, `scanLibrary`,
  `scanLibraryAfterChange`, `refreshLibrary`, `recoveryViewForError`, `openStore`, `openDocument`,
  `takeOverStaleLock`, `createDocument`, `applyCommand`, `saveDocument`, `saveDocumentCopy`,
  `listBackups`, `defaultRestoreDestination`, `restoreBackup`, `restoreNewestBackup`,
  `reloadDocument`, `closeDocument`, `dirtyDocuments`, `saveAllDirty`, `closeAllStores`.
- `asset-ops.ts` (~429 LOC): `importImageFile`, `parseOptionalDimension`, `importImageBytes`,
  `imageRecordOf`, `copyImageAsset`, `assetIdsInBackups`, `trashUnusedImage`, `assetMissing`,
  `resolveStoreAsset`, `resolveOpenAsset`, `resolvePackageAssetPath`.
- `vault-ops.ts` (~1,059 LOC): `trashPreflight`, `trashDocument`, `removeMissingDocument`,
  `VAULT_NAME_MAX`, `vaultFailure`, `normalizeVaultFolderName`, `VaultEntryDescription`,
  `createVaultFolder`, `renameVaultFolder`, `moveVaultEntry`.
- Add `main/library-helpers.ts` for the helpers shared by more than one family — at minimum
  `dedupeWarnings`, `lockInfoView` and `parseOverwriteFlag`. The family modules import helpers from
  this module, **never** from the `library.ts` barrel, so the module graph stays acyclic.
- `library.ts` keeps: the re-export barrel, `bootstrap()` (it aggregates every family), and the
  document-settings wrappers (`readDocumentSettings`, `writeDocumentSettings`,
  `saveDocumentSettings`, `resetDocumentSettingsMap`, `restoreDocumentSettingsMap`). It should end
  at ~345 LOC.

**Out of scope:** any change to locks, stale-lock takeover, save/backup ordering, trash behavior,
schema/migrations, IPC channels, preload surface, spec/UX/docs beyond the audit result. Do not
"clean up" logic while moving it.

**Read:** `apps/desktop/src/main/library.ts`, `apps/desktop/src/main/index.ts`,
`apps/desktop/src/main/ipc/{library,document}.ts`, `packages/core/src/node/`,
`apps/desktop/test/{library-roots,document-lifecycle-main,backup-restore,recovery-library,vault-main,library-rich-cell,settings,markdown-files,asset-integrity,unused-images-main}.test.ts`.

**Acceptance:**
- `npm run typecheck`, `npm run check:boundaries`, `npm run build` pass.
- `npx vitest run apps/desktop/test` passes with the same count as before (2077 tests).
- `node --test tests/e2e/m2-editor.test.mjs` passes (16/16) and
  `npm run test:recovery:run` passes (14/14).
- `library.ts` is at most ~400 LOC and keeps all 77 original exports (`rg` export inventory before
  vs after; show it in the report).
- No import cycle: family modules import `library-helpers.ts`, types and ports — not the barrel.
  Verify with a module-graph check or by the build graph in the report.
- No behavior diff: show a before/after comparison of exported function signatures and of the
  typed results of `bootstrap`, `openStore` and `trashPreflight` on a seeded fixture.

**Execution note:** one commit on one branch, sequential (no parallel builders). This slice touches
persistence and locks, so run the named main-process suites before handing back. The orchestrator
runs the full `verify` once after the merge. Stop and report if a function cannot be moved without
changing a lock/save/trash rule.
