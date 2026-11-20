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
