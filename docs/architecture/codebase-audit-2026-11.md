# Codebase Audit — November 2026

**Date:** 20 November 2026
**Baseline:** `v0.1.3` (`dfa1cb4`) — 92,466 LOC TypeScript/TSX + 10,030 LOC CSS across 306 source files.
**Method:** Static metrics + five parallel deep-read audits covering `packages/core`, `packages/layout` + `packages/pdf`, `apps/desktop/src/{main,preload,shared}`, `renderer/src/{state,commands,editor,lib}`, and `renderer/src/{page,print,export,shell,settings,markdown,App,actions,styles.css}`, with direct source verification on Critical findings.
**Exclusions:** Ratified invariants in `AGENTS.md` and already-tracked items in `docs/plan.md` are excluded unless a deeper root cause was uncovered.
**Relation to `docs/architecture/survey-2026-11.md`:** Survey Candidates 1 (Command surface), 2 (Anchor resolution index), and 6 (UI test surface extraction) have already shipped; Candidates 3 (`main/library.ts`), 4 (`styles.css`), and 5 (Guest-file capabilities) remain open and are reflected below with the concrete bugs their coupling caused.

---

## Executive Summary

### Static Baseline
| Check | Result |
|---|---|
| `npm run check:boundaries` | Pass — 306 files, 1,495 imports, 16 rules |
| `npm run typecheck` | Pass across all 4 workspaces |
| `as any` / `: any` / `@ts-ignore` / `@ts-expect-error` / `TODO` / empty `catch` | **0** |
| `as unknown as` / non-null `!.` / `eslint-disable` | 11 / 3 / 3 |

Overall engineering discipline is genuinely high: package boundaries are clean, TypeScript strictness is maintained without `any` escape hatches, the command/shortcut manifest is unified, and asset/export pipelines are carefully engineered.

However, the audit uncovered **real, reproducible defects** concentrated in six areas:
1. **Electron security boundaries:** two IPC privilege escalations (`library:reveal` → `shell.openPath`, unconfined `markdown:read`/`markdown:save` with symlink bypass) and bare `ws:` in production CSP.
2. **Core math & pagination edge cases:** `fractional-order.ts` crashes after 7 insertions in one gap; `paginator.ts` can emit blank pages (`fragments: []`) after inter-block gaps and rejects valid breaks within `0.25 px`.
3. **Persistence & lock concurrency:** missing lock/store teardown in `renameVaultFolder`, duplicate-package race in `ensureDraftMaterialized`, `close()` vs heartbeat `refreshLock()` race, `path.resolve` vs macOS `realpath`/case lock bypass, and `saveInternal` sticking dirty after revision bumps.
4. **Editor, undo & UI state bugs:** Read-mode mutation in `ChapterView`, `captureTextHistory` wiping undo/redo after an undo + resize, PDF print measurement ignoring `System Mono`, stale pages in `usePageModel`, `Dialogs.tsx` overlay deadlocks, dead `ExportSheet` focus restore, and non-functional Outline block rename.
5. **1,000-block scalability:** compounding $O(N^2)$ loops in `paginator.ts`, `structure.ts`, `BlockViews.tsx`, `find-decorations.ts`, `page-routing.ts`, and `AnchorIndex.update`.
6. **Monolith sprawl:** 6 files account for ~24,500 LOC (`styles.css` 10,030; `library.ts` 4,388; `anchors.ts` 3,163; `runtime.ts` 2,725; `actions.ts` 2,572; `layout.ts` 1,834), driving real copy-paste drift bugs.

### Finding Counts
| Severity | Count | Focus |
|---|---:|---|
| **Critical** (`C-01`–`C-08`) | 8 | Security, crashes, blank PDF pages, Read-mode violation, undo loss, Print font parity |
| **High** (`H-01`–`H-31`) | 31 | Real bugs, lock/async races, layout/routing/PDF defects, $O(N^2)$ performance |
| **Medium** (`M-01`–`M-20`) | 20 | Edge cases, error classification, UX polish, test-bundle hygiene |
| **Refactor** (`R-01`–`R-08`) | 8 | Monolith decomposition, shared primitives, Page/Print deduplication |

---

## 1. Critical Findings (Fix First)

### - [x] `C-01` Arbitrary file/app execution via unvalidated `library:reveal` → `shell.openPath()`
- **Area:** Electron Main / Security
- **Location:** `apps/desktop/src/main/index.ts:853-863`
- **Evidence:** Unlike `document:reveal` (`index.ts:846`) and `vault:reveal` (`index.ts:542`), `library:reveal` accepts any renderer-supplied `libraryPath` string without checking `knownLibraryCanonicalPaths()` or `pathIsDirectory()`, and calls `shell.openPath(target)`. On macOS, `shell.openPath()` **executes** `.app` bundles, `.command` scripts, and executables.
- **Fix:** Restrict `target` to `knownLibraryCanonicalPaths()` and verify `pathIsDirectory(target)` before `shell.openPath(target)` (or switch to `shell.showItemInFolder`).

### - [x] `C-02` Unconfined `.md` read/write and symlink bypass in `markdown:read` / `markdown:save`
- **Area:** Electron Main / Security
- **Location:** `apps/desktop/src/main/index.ts:659-725`; `apps/desktop/src/main/markdown-file.ts:114-134, 283-361`
- **Evidence:**
  1. `markdown:read` and `markdown:save` accept any absolute `*.md` path from the renderer with no main-process allowlist, register its parent directory in `markdownRoots` (exposing sibling images via `noteforest-md://`), and can overwrite any `.md` file on disk (`overwriteExternal: true`).
  2. Both `readMarkdownFile` (`:116-121`) and `saveMarkdownFile` (`:290-303`) check `isMarkdownFileName(inputPath)` **before** `fs.realpath(inputPath)` without checking `lstat().isSymbolicLink()` or `isMarkdownFileName(realPath)`. A symlink named `x.md` pointing to any non-Markdown file bypasses the extension filter completely.
- **Fix:** Maintain a main-process authorized Markdown path set (populated only by `markdown:open`, session restore, and files inside `knownLibraryPaths()`). Reject symlinks via `lstat` (or re-verify `isMarkdownFileName(realPath)` and reject cross-boundary symlinks). Apply the same allowlist to `markdown:reveal`.

### - [x] `C-03` `fractional-order.ts` crashes with `internal-invariant` after 7 insertions in one gap
- **Area:** Core / Data Model
- **Location:** `packages/core/src/fractional-order.ts:17-60`; `packages/core/src/commands/shared.ts:311-400`
- **Evidence:** `orderBetween('a', 'a1')` returns `'a0i'` (line 59: `'0' + midpoint('', null)`), which passes `isValidOrderKey('a0i')`. On the very next insert between `'a'` and `'a0i'`, `midpoint('', '0i')` computes `lowDigit = 0`, `highDigit = 0`, hits `lowDigit >= highDigit` (line 49), and throws `invalid order key interval:  .. 0i` — caught by `executeCommand` as `internal-invariant` because `portOrdersAreSane` returned `true`. Inserting 7 times in the same gap (`'ai'` → `'a9'` → `'a4'` → `'a2'` → `'a1'` → `'a0i'` → crash) permanently breaks that gap. Six prepends at index 0 also produce `'0i'`, which fails `isValidOrderKey`'s `startsWith('0')` check.
- **Fix:** In `midpoint`, when `low.length === 0` and `highDigit === 0`, recurse as `'0' + midpoint('', high.slice(1))`. Update `isValidOrderKey` to forbid only trailing `'0'` (`!key.endsWith('0')`). Add regression tests for 50+ repeated prepends and 50+ mid-gap insertions.

### - [x] `C-04` Paginator emits blank pages (`fragments: []`) and breaks manual hints after inter-block gaps
- **Area:** Layout / Paginator
- **Location:** `packages/layout/src/paginator.ts:187-382, 451-470`
- **Evidence:** After a page ends at `pageEnd = block1.y + block1.height`, line 380 sets `yStart = pageEnd` without advancing past the inter-block `chapterGap`/`siblingGap`. When the next atomic block (`block2`) starts at `yStart + gap` and exceeds `contentHeight - gap`, `validInRange` contains `[block2.y]` and emits an **entirely empty page (`fragments: []`)**. Even when `block2` fits, it shifts down by `gap` px on the new page; if `block2` carries a manual break hint, `contentBetween(yStart, nextHint, blocks)` returns `false`, emitting duplicate bogus `impossible-hint` warnings and dropping subsequent manual hints on that page (`validHints.find` short-circuits).
- **Fix:** At the top of the page loop (when no block spans `yStart`), advance `yStart` to `min(block.y)` of remaining blocks when `minBlockY > yStart + EPSILON`. Iterate past empty manual hints rather than stopping at the first `.find()` match.

### - [x] `C-05` `isValidBreakAt` falsely rejects valid breaks within `0.25 px` and runs in $O(P \cdot (P + B))$ per chapter
- **Area:** Layout / Paginator (Correctness + Perf)
- **Location:** `packages/layout/src/paginator.ts:38-70, 201-215`
- **Evidence:** `candidatePoints` keys points at `0.001 px`, while `isValidBreakAt` calls `points.find(c => Math.abs(c.y - y) < EPSILON)` (`0.25 px`). If Block B's outer edge at `100.000` sits `< 0.25 px` before Block A's internal break at `100.125`, `points.find` returns `100.000` (whose `internal` map lacks A) and wrongly rejects the break — causing spurious early breaks or blocking `no-safe-break` export failures. Performance-wise, `points.filter` invokes `isValidBreakAt` (`O(P + B)`) on every page (~40M inner iterations at 1,000 blocks, run twice on PDF export via `buildPrintModel`).
- **Fix:** Merge/query `internal` break candidates across all points within `EPSILON` (or check each spanning block's sorted `breakCandidates` directly), precompute valid break points once per chapter with an $O((B + P)\log P)$ sweep-line, and advance a monotonic index across pages.

### - [x] `C-06` PDF print window measures with JetBrains Mono when user chose `System Mono`
- **Area:** Renderer / Print Parity
- **Location:** `apps/desktop/src/renderer/src/print/entry.tsx:435-471`; `page/measurement.ts:184-198`; `print/PrintDocument.tsx:203-212`; `styles.css:38`
- **Evidence:** `print/entry.tsx` calls `createDomPageMeasurement(...)` and `computePageModel(..., snapshot.codeFont)` while `:root` still has `styles.css`'s hardcoded `--mono-font: "JetBrains Mono", ...`. `PrintDocument.tsx:210` only sets `--mono-font: codeFontStack(model.codeFont)` at render time — *after* pagination. Code blocks are measured in JetBrains Mono and printed in System Mono, breaking Page↔PDF parity and risking code overflow/clipping.
- **Fix:** Pass `codeFont` into `createDomPageMeasurement` and set `--mono-font` on the measurement host (and on `document.documentElement` in `print/entry.tsx` before `measurement.prepare()`).

### - [x] `C-07` `ChapterView` "+ Add top-level block" mutates documents in Continuous Read mode (ADR-0007 violation)
- **Area:** Renderer / Editor
- **Location:** `apps/desktop/src/renderer/src/editor/views/BlockViews.tsx:66, 153-163, 217-227`
- **Evidence:** `ChapterView` derives `readOnly = ui.interactionMode === 'read'` for chapter titles and context menus, but neither `addTopLevel` nor `<button className="nf-chapter-add">` checks `readOnly` or `bindings.runtime.editable`. Clicking it in Continuous Read mode mutates the canonical document and triggers autosave.
- **Fix:** Guard `addTopLevel` with `if (readOnly || !bindings.runtime.editable) return;` and hide/disable `.nf-chapter-add` when read-only (matching `+ Add chapter` in `DocumentEditor.tsx:843`).

### - [x] `C-08` `captureTextHistory` replays past the current state into redo, wiping text undo/redo on placement rebuilds
- **Area:** Renderer / Undo History
- **Location:** `apps/desktop/src/renderer/src/state/text-history.ts:61-84`; `state/editor-projection.ts:267-328`
- **Evidence:** After counting `undos` backward to baseline, `captureTextHistory` runs `while (true)` with `redo` until exhausted — collecting undone redo events past the current state. When a window resize or wrap triggers a placement rebuild after an undo, `replayTextHistory` replays past the current document, fails `reachedExpected` (`editor-projection.ts:313`), and hits the `catch` fallback that clears the entire text undo/redo history.
- **Fix:** Cap forward replay at `undos` (and capture/replay remaining redo events followed by `redoCount` undos to preserve both undo and redo stacks).

---

## 2. High-Priority Findings

### Security & Electron Main/IPC

- [x] **`H-01` Production CSP allows bare `ws:` to any remote host; `harden()` misses `will-redirect` and runs twice**
  - **Location:** `apps/desktop/src/renderer/index.html:5-8`; `apps/desktop/src/main/index.ts:151-159, 352, 1155-1157`
  - **Details:** `connect-src 'self' ws: http://localhost:*` ships in production builds (`ws:` matches any external host). `harden()` omits `will-redirect` and is called twice on `mainWindow` (line 352 + `web-contents-created` line 1155), stacking listeners and overwriting `session.setPermissionRequestHandler` on every print window.
  - **Fix:** Ship `connect-src 'self'` in production `index.html`, inject dev WebSocket/localhost origins only in dev, add `will-redirect` prevention to `harden()`, remove duplicate call at `index.ts:352`, and register `setPermissionRequestHandler` once in `app.whenReady()`.

- [x] **`H-02` Overly broad IPC privilege surface on `export:pdf`, `export:open`, and `library:scan`**
  - **Location:** `apps/desktop/src/main/index.ts:437-439, 1054-1092`; `apps/desktop/src/main/export-job.ts:205-238`
  - **Details:** `export:pdf` accepts any absolute `outputPath` (no `.pdf` check, no authorized-folder allowlist, and lexical-only package containment bypassed by `/var` vs `/private/var`); `export:open` runs `shell.openPath` on any `.pdf` path; `library:scan` passes arbitrary `root` strings to `repository.scanVault` without checking `knownLibraryPaths()`.
  - **Fix:** Track authorized export folders and completed export outputs in main; enforce `.pdf` and `realpath`-based source-package containment in `export-job.ts`; confine `library:scan` `root` to `knownLibraryPaths()`.

### Persistence, Locks & Concurrency

- [x] **`H-03` `renameVaultFolder` skips unsaved-note, live-lock, and open-store teardown checks**
  - **Location:** `apps/desktop/src/main/library.ts:3447-3492` (compare `moveVaultEntry` at `:3557-3593`)
  - **Details:** Calls `fs.rename` directly without checking `vaultNotesUnder`, `hasUnsavedChanges`, `noteLiveLock`, or closing open stores. Leaves open `DocumentStore` instances registered at nonexistent paths with running lock heartbeats; quit flush then fails with `ENOENT`.
  - **Fix:** Extract the shared pre-mutation guard from `moveVaultEntry` and run it in `renameVaultFolder` before `fs.rename`.

- [x] **`H-04` Race in `ensureDraftMaterialized()` creates duplicate packages with identical `document.id`**
  - **Location:** `apps/desktop/src/main/library.ts:799-813, 975-1030`
  - **Details:** No in-flight promise deduplication on `DraftSession`; two concurrent IPC calls on `draft:<id>` both create packages (`Untitled` and `Untitled 2`) sharing the same `document.id`, splitting edits across two stores and permanently breaking move-reconciliation. Also fails to invalidate `vaultScanCache`.
  - **Fix:** Store an in-flight `materializing` promise on `DraftSession` (cleared in `finally` on failure) and call `invalidateLibraryScanFor(session.libraryPath)` on success.

- [x] **`H-05` Lock lifecycle races: `DocumentStore.close()` vs `refreshLock()`, unverified `saveInternal`, `lock.ts` TOCTOU**
  - **Location:** `packages/core/src/node/store.ts:368-371, 546-601`; `packages/core/src/node/lock.ts:144-166, 191-211`
  - **Details:** Untracked `setInterval` heartbeat (`void this.refreshLock()`) can finish its `writeFileAtomic` *after* `close()` unlinks the lock, recreating a live lock with the running PID. `saveInternal` checks only the cached `lockLostFlag` (10 s stale window) instead of verifying `lockHandle.isHeld()` before writing. `lock.ts` does check-then-act on `refresh`/`release`/`breakStale`.
  - **Fix:** Serialize `refreshLock` and `close` on a per-store lock queue re-checking `closedFlag`; verify `lockHandle.isHeld()` inside `saveInternal` before `writeFileAtomic`; pass `options.now` into `createHandle`.

- [x] **`H-06` Locks, backups, and `NodeDocumentRepository.stores` key on `path.resolve` without `realpath`/case canonicalization**
  - **Location:** `packages/core/src/node/paths.ts:83-88`; `lock.ts:71-74, 184-187`; `repository.ts:205-207, 237`; `store.ts:615-619`
  - **Details:** On macOS (case-insensitive APFS + `/var`→`/private/var`), opening a note via different case or symlink produces distinct lock hashes, distinct backup directories, and duplicate `DocumentStore` instances — bypassing the single-writer lock.
  - **Fix:** Add a shared `canonicalPackagePath` helper using `fs.realpath` (resolving nearest existing ancestor on `ENOENT`) and use it for locks, backups, and `stores`.

- [x] **`H-07` `DocumentStore.saveInternal` leaves the store permanently dirty when `document.revision` bumps above `documentValue.revision`**
  - **Location:** `packages/core/src/node/store.ts:372, 430-435, 480-489`
  - **Details:** Line 433 computes `document.revision = Math.max(document.revision, this.lastSaved.revision + 1)`, then line 482 checks `current.revision === document.revision`. When `overwriteExternal: true` runs on an otherwise clean store, that comparison is always `false`, leaving `dirtyFlag = true` permanently. Also mutates `current.updatedAt` in place on the exposed `Document`.
  - **Fix:** Capture `const startDoc = this.documentValue`; after write, compare `this.documentValue === startDoc` and replace `this.documentValue = { ...startDoc, revision: document.revision, updatedAt: document.updatedAt }`.

- [x] **`H-08` `NodeDocumentRepository.open` concurrent-open race leaks an editable store's lock and heartbeat**
  - **Location:** `packages/core/src/node/repository.ts:233-249`
  - **Details:** Two concurrent `open(path)` calls both run `openDocumentPackage`. Call 1 wins the lock (`editable`); Call 2 gets `read-only` (`locked`) and overwrites `this.stores.set(resolved, result.store)`, leaking Call 1's lock and heartbeat timer.
  - **Fix:** Coalesce concurrent opens in a `Map<string, Promise<OpenDocumentResult>>` keyed by canonical path.

- [x] **`H-09` `backupAssetReferences` fails open on I/O errors and truncates at 50 backups (GC data loss risk)**
  - **Location:** `packages/core/src/node/recovery.ts:194-225`
  - **Details:** Swallows `manager.list()` and `fs.readFile` errors as zero references and caps inspection at 50 backups even though `BackupManager.rotate` never deletes `manual` backups — allowing asset GC to delete assets still referenced by retained backups.
  - **Fix:** Inspect all retained backups by default and return a discriminated failure/incomplete result so GC refuses to reclaim when any backup is unreadable.

- [x] **`H-10` `restoreCandidateToPackage` mutates target `assets/` before checking `overwrite`; unconfined `fs.cp` in `recovery.ts` & `copy.ts`**
  - **Location:** `packages/core/src/node/recovery.ts:308-365`; `packages/core/src/node/copy.ts:102-116`
  - **Details:** `recovery.ts` creates/copies `assets/` before checking `overwrite !== true`, and writes unmigrated raw `text` instead of `stringifyDocument(parsed.document)`. Both `recovery.ts` and `copy.ts` use recursive `fs.cp` without symlink or SHA-256 filename checks.
  - **Fix:** Check `overwrite` before touching disk; serialize `parsed.document`; extract a confined `copyPackageAssets` helper rejecting symlinks and non-`/^[0-9a-f]{64}$/` files.

- [x] **`H-11` `documentSettingsRemoval` has a mathematically unreachable removal branch**
  - **Location:** `apps/desktop/src/shared/document-settings.ts:219-256`
  - **Details:** `idShared` is `true` whenever any entry has `entry.documentId === id && path !== targetPath`, which is the exact condition required to reach line 245. Thus `removed.push(entry)` at line 249 is dead code: overrides for externally moved notes are never cleaned up and trigger false ambiguity warnings.
  - **Fix:** Set `idShared` from `sharedIdPaths` or `entries.filter(e => e.documentId === id).length > 1`.

### Core Commands & Anchors

- [x] **`H-12` `applyBranchMoveHere`, `applyBranchDemote`, and `applyBlockMerge` mutate role/source before re-keying at destination port**
  - **Location:** `packages/core/src/commands/branch.ts:546-548, 592-598`; `commands/block.ts:828-850`; `commands/shared.ts:403-450`
  - **Details:** Violates `appendOrderKeyAtPort`'s documented precondition (`shared.ts:431-434`), causing self-collisions (especially on default key `'m'`) that unnecessarily renormalize unrelated siblings and drift keys toward `'z'`.
  - **Fix:** Compute `appendOrderKeyAtPort` before mutating `branch.role`, and exclude moved branches (or defer `branch.source.blockId` mutation) in `applyBlockMerge`.

- [x] **`H-13` `applyAnchorRepair` skips `assertFormulaTermSelection` and never clears `anchor.repairFlags`; missing image-anchor validation**
  - **Location:** `packages/core/src/commands/anchor.ts:434-435, 679-680, 753-786`
  - **Details:** Formula repairs skip term validation; `split-inside-anchor` in `repairFlags` stays stuck after repair; image anchors do not validate `selector.assetId`/`rect`/`crop`/`point` against the bound image node on create or repair.
  - **Fix:** Run `assertFormulaTermSelection` + new `assertImageSelection` in create/ensure/repair; delete `anchor.repairFlags` and call `mergeAdjacentTextChildren` on repair.

- [x] **`H-14` `plainTextProjection` lacks closing barriers for `tableCell`/`tableHeader` and block-level `image`**
  - **Location:** `packages/core/src/anchors.ts:1088-1096, 1118-1126, 1554-1557`
  - **Details:** Barriers are emitted only on entry; an anchor starting at offset 0 of a leading cell or block image and spanning into prose after the table/image passes with `crossesBarrier: false`.
  - **Fix:** Emit a closing `addBarrier` after `TABLE_CELL_TYPES` children and after block-level `image` alt text.

- [x] **`H-15` `resolveTextFallback` cannot disambiguate boundary anchors and can return `resolved` with `ranges: []`**
  - **Location:** `packages/core/src/anchors.ts:1800-1806, 1930-1936, 2379-2429`
  - **Details:** Boundary anchors omit `prefix` or `suffix`, causing `contextMatches` (`:1934`) to unconditionally return `false` and degrading them to `ambiguous`. Matches inside `inlineMath` LaTeX or `image` alt text yield `ranges: []` yet return `state: 'resolved'`.
  - **Fix:** Match present context sides (or persist `''` on boundary selectors) and filter out candidates with `ranges.length === 0` in `resolveTextFallback`.

### Layout, Routing & PDF Verification

- [x] **`H-16` Stacked anchored callouts are never clamped to `rightLimit`**
  - **Location:** `packages/layout/src/layout.ts:585, 931-965, 1630-1640, 1660`
  - **Details:** In stacked mode (`children.length === 0` or Mode A/B2 fallback), `calloutX = attachment?.calloutX ?? warningPoint.x` has no upper bound against `rightLimit`. Right-side anchors crush callouts below `minContentWidth` and emit blocking `content-too-wide`/`layout-overflow` defects that block PDF export.
  - **Fix:** Clamp `calloutX` to `[laneX, Math.max(laneX, context.rightLimit - requiredCalloutWidth)]`, default missing attachment to `x + calloutCardIndent`, and use clamped `width` for `warningPoint.x`.

- [x] **`H-17` Wrapped `groupWidth` ignores `minContentWidth`/`inlineFormulaWidth` and `effectiveIndent` inverts `min`/`max`**
  - **Location:** `packages/layout/src/layout.ts:388-403, 775-810`
  - **Details:** `groupWidth` caps at `maxContentWidth + chrome` even when a child contains a wider table/code/inline-formula (`minContentWidth > maxContentWidth`), preventing `wrapOriginX` from shifting left into unused width and causing spurious blocking `content-too-wide` defects. Also `effectiveIndent` at `:788-791` inverts `min`/`max` relative to `wrapOriginX` at `:395-398`.
  - **Fix:** Compute `groupWidth` with `resolveBlockBox`'s width rule and share one `effectiveWrapIndent()` helper.

- [x] **`H-18` `routePageEdge` skips obstacle check on `[exit, searchStart]`, allows diagonal snaps/dropped tips, breaks fallback stubs, and runs $O(K^3)$**
  - **Location:** `packages/layout/src/page-routing.ts:212, 415-694, 756-806`; `packages/layout/src/edge-path.ts:32-56`
  - **Details:** `searchStart` (`laneMin + 4 * laneIndex` or `pageClearance + 1`) is forced valid without checking `segmentFree(exit, searchStart, finalObstacles)`, routing through neighbor cards at `laneIndex >= 4` or `gap === 0` with `blocked: false`. `0.1 px` grid snap vs `0.01 px` orthogonality produces diagonal ends; `simplifyPath` can drop the final arrowhead point; `fallbackRoute` drops anchor stubs and emits mismatched `direction: 'down'` on horizontal ends; grid rebuilds in $O(W \cdot H \cdot K)$ per edge.
  - **Fix:** Validate `[exit, searchStart]` against obstacles, preserve exact endpoints in `simplifyPath`, pass `from` to `fallbackRoute` and derive arrowhead direction from the final segment, and add a 2-turn fast path + cached per-page obstacle grid.

- [x] **`H-19` `verifyPdf.ts` verification blind spots**
  - **Location:** `packages/pdf/src/verifyPdf.ts:47-154`
  - **Details:** `textContains` falls back to a global non-contiguous subsequence across the whole PDF; `normalizeText` splits `3.14`/`p.2`; whitespace-only strings increment `textItemCount`; clip-only `OPS.constructPath` inflates `pathCount`; `missingGlyphCount` checks only `\uFFFD` (missing `\u0000`); `data` is passed to pdfjs without `.slice()`.
  - **Fix:** Require contiguous/bounded-gap matching in `textContains`, `str.trim().length > 0` for `textItemCount`, painted path ops (`stroke`/`fill`/`eoFill`/`fillStroke`) for `pathCount`, `\u0000` detection for missing glyphs, and `data.slice()`.

### Editor, State & Renderer UI

- [x] **`H-20` `Shift+Backquote` runs before modifier and `codeBlock` guards (swallows `⌘⇧~`, blocks `~` in code blocks; UX trade-off on US keyboards)**
  - **Location:** `apps/desktop/src/renderer/src/editor/inline-code.ts:74-85` (note: `tests/ui/special-text.test.mjs:578` tests `Shift+Backquote` as literal backtick in prose)
  - **Details:** Runs before `metaKey || ctrlKey || altKey` (swallowing macOS `⌘⇧~` window cycling and inserting `` ` ``) and before the `codeBlock` guard (making it impossible to type `~` inside code blocks where `` ` `` is already literal). Also worth a product decision on whether prose literal-backtick should move off `Shift+Backquote` so US-layout users can type `~`.
  - **Fix:** Immediately move `metaKey/ctrlKey/altKey` and `codeBlock` guards above line 74; confirm with Luca whether to keep `Shift+Backquote` in prose or move it (e.g. `Alt+Backquote` / `\` escape). *(Product owner decision: keep `Shift+Backquote` in prose, fixed modifier and `codeBlock` guards.)*

- [x] **`H-21` `useAllDirty()` and `useRuntime()` miss updates for runtimes registered after mount**
  - **Location:** `apps/desktop/src/renderer/src/state/registry.ts:117-156`
  - **Details:** `useAllDirty` subscribes once with `[]` deps to only the runtimes existing at mount; `useRuntime` binds `unsubscribeRuntime` once per `[packagePath]` so a runtime registered after mount (or reopened) is never subscribed, and `runtime?.seq ?? registrySeq` can numerically collide on transition.
  - **Fix:** Dynamically sync per-runtime subscriptions inside the `subscribeRegistry` callback in both hooks, and use a tagged snapshot (`runtime ? runtime.seq : -registrySeq - 1`).

- [x] **`H-22` Table & formula paste/conversion bugs (`tables.ts`, `formula-paste.ts`, `formulas.ts`, `formula-convert.ts`, `table-commands.ts`)**
  - **Location:** `editor/tables.ts:49-75, 137-143`; `lib/formula-paste.ts:35-40`; `editor/formulas.ts:134-148`; `lib/formula-convert.ts:63-65`; `editor/table-commands.ts:144-146, 215-217`
  - **Details:**
    1. `tables.ts`: `event.preventDefault()` runs unconditionally before checking if clipboard text is a GFM table; pasting onto an empty last paragraph resolves `after + 1` out of bounds (`RangeError` in Page Edit, escapes block in Continuous); `textContent.length === 0` deletes paragraphs containing only an `inlineMath` atom.
    2. `formula-paste.ts` & `formulas.ts`: same `textContent.length === 0` atom-deletion bug, plus missing `canReplaceWith` guard breaks `$$` paste and `$$`+Enter inside table cells.
    3. `formula-convert.ts:65` & `table-commands.ts:144-146, 215-217`: hardcoded `type.name !== 'blockBody'` disables Inline→Block formula conversion (with a false "inside a table cell" toast) and typed GFM table conversion in Page Edit and Markdown guest files.
  - **Fix:** Guard `preventDefault()` on `insertPastedTable` returning `true`, check `content.size === 0` instead of `textContent.length === 0`, enforce `canReplaceWith`, ensure safe trailing paragraph/selection resolution, and allow both `blockBody` and `doc` containers.

- [x] **`H-23` `runtime.ts` stale reads outside queue, unguarded `undoStructural`/`redoStructural`, and fast DOM surgery drift**
  - **Location:** `apps/desktop/src/renderer/src/state/runtime.ts:131-146, 998-1010, 1546-1570, 2306-2325, 2484-2492, 2555-2574, 2647-2695`
  - **Details:**
    1. `setImageAlt` and `stripOrphanAnchor` read `this.document.blocks[blockId]` outside `queue.run` and before `commitEditor()`, clobbering uncommitted typing within the 220 ms debounce window.
    2. `undoStructural`/`redoStructural` skip `this.editable`, pop history *before* awaiting `commitContentInternal()` (ignoring `false`), and omit `mergeAvailability()` + `validateSelectedAnchor()`.
    3. `moveBlockNodeToNewParent` and `removeBlockNodeInEditor` omit `childCount: 0` when removing an empty `branchChildren` wrapper; `withBlockLevel` leaves stale `depth` attrs on descendants; `deleteBlock` calls `chapterIdOf` after deletion (dead code).
  - **Fix:** Move reads inside `queue.run` after `commitContentInternal()`; guard `editable`, commit-before-pop, `mergeAvailability`, and `validateSelectedAnchor` in structural undo/redo; update `childCount: 0` and recursive `depth` (or fallback to `rebuildEditor`), and remove dead `chapterIdOf`.

- [x] **`H-24` Cross-document image clipboard loses images on Cut (`⌘X`), fails on Drafts, doubles undo, misses `editor.isDestroyed`**
  - **Location:** `apps/desktop/src/renderer/src/lib/image-clipboard.ts:94-150`; `editor/DocumentEditor.tsx:352-358`
  - **Details:** Only `copy` is hooked (not `cut`); `copyImageAsset` is called with `draft:<id>` without `ensureMaterialized()`; async repair transaction misses `editor.isDestroyed` check and omits `tr.setMeta('addToHistory', false)`.
  - **Fix:** Hook `cut` alongside `copy`, call `await runtime.ensureMaterialized()`, guard `if (editor.isDestroyed) return;`, and set `addToHistory: false` on the repair transaction.

- [x] **`H-25` `usePageModel` omits document identity from `completedKey`, serving stale pages in `BreaksSection` and `PageSettingsPreview`**
  - **Location:** `apps/desktop/src/renderer/src/page/usePageModel.ts:95, 108-111`; `shell/BreaksSection.tsx:59, 158`; `settings/PageSettingsPreview.tsx:333, 526`
  - **Details:** `key` is `${revision}:${reloadToken}:${settingsFingerprint}` without `runtime.packagePath`/`runtime.document.id`. Switching between two tabs at the same revision and settings serves Note A's pages/layout for Note B.
  - **Fix:** Include `${runtime.packagePath}:${runtime.document.id}` in `key` (clearing stale `model` on identity change) and pass `key={runtime.packagePath}` to `BreaksList` and `DocumentPreview`.

- [x] **`H-26` `Dialogs.tsx` breaks closing an inactive dirty Note tab from Markdown/Recovery tabs and can deadlock global shortcuts**
  - **Location:** `apps/desktop/src/renderer/src/shell/Dialogs.tsx:833-861, 978-1068`; `shell/overlay-owner.ts:19-32`
  - **Details:** `close-tab` sits below `if (runtime === null) return <Frame title="No note open" />`, breaking tab close when a Markdown/Recovery tab is active. Five path-scoped dialogs return `null` on runtime mismatch without clearing `useShell.getState().dialog`, permanently blocking all global shortcuts/menus via `overlay-owner.ts`.
  - **Fix:** Move `close-tab` above the `runtime === null` guard, resolve `getRuntime(dialog.packagePath)` for path-scoped dialogs, and auto-close stale dialogs in an effect instead of returning `null`.

- [x] **`H-27` `ExportSheet` focus-restoration effect is completely dead**
  - **Location:** `apps/desktop/src/renderer/src/App.tsx:382`; `export/ExportSheet.tsx:98-148`; `export/export-flow.ts:184-198`
  - **Details:** `<ExportSheet />` stays mounted permanently in `App.tsx` and returns `null` at line 148 *after* its `useRef` capture and `useEffect(..., [])` cleanup — so focus capture runs once at app startup (always `null`) and cleanup never runs on dismiss (leaking detached DOM refs in `export-flow.ts`).
  - **Fix:** Split `ExportSheet` into a gate (`if (status === 'idle') return null; return <ExportSheetModal />;`).

- [x] **`H-28` Markdown `conflictPaths` is never cleared on tab close/trash/move, permanently disabling autosave**
  - **Location:** `apps/desktop/src/renderer/src/markdown/markdown-save.ts:50-52, 85, 137`; `actions.ts:676-681, 1224-1226, 1359-1376`
  - **Details:** Closing a conflicted Markdown tab with "Don't Save", trashing, or moving only cancels the timer and leaves `path` in `conflictPaths` forever; reopening that file silently disables autosave for the rest of the session.
  - **Fix:** Export `clearMarkdownSaveState(path)` (timer + `conflictPaths` + `chains`) and invoke it on close/trash/move/fresh open.

- [x] **`H-29` Outline block rename (`onDoubleClick` / `F2`) sets state with no rendered `<input>`**
  - **Location:** `apps/desktop/src/renderer/src/shell/Sidebar.tsx:801-882, 1078-1102, 1167-1195`
  - **Details:** `BlockTreeItem` triggers `onRename({ kind: 'block', ... })` on double-click/`F2` and `TopicSection.commitRename` implements `block.rename`, but `BlockTreeItem` never receives `renaming`/`commitRename` and always renders a static `<span>`.
  - **Fix:** Pass rename props (or a shared inline rename input) into `BlockTreeItem`.

- [x] **`H-30` Page Edit overlay anchors to stale pre-re-pagination coordinates and keeps global listeners active when hidden**
  - **Location:** `apps/desktop/src/renderer/src/page/PageView.tsx:373-377, 616-678, 1009-1019`; `page/PageBlockEditor.tsx:197-226`; `editor/DocumentEditor.tsx:254-260`
  - **Details:** `editBlock` reads stale pre-await `model.pages` from closure and freezes that `fragment` in state even after the 150 ms debounced re-pagination shifts the block. When a background tab stays mounted with a failed commit, its hidden `PageBlockEditor` keeps capture `document` `pointerdown` and `window` `nf:page-edit-commit` listeners active. Switching `pageEditing` to `false` without clearing `editSession` resurrects the stale overlay later.
  - **Fix:** Derive active fragment coordinates live from `model.pages`, gate `PageBlockEditor` global listeners on `active`, and clear `editSession` when `!pageEditing`.

### Performance & 1,000-Block Scalability

- [x] **`H-31` Compounding $O(N^2)$ scans and unnecessary full-document work across Core and Renderer**
  - **Locations:**
    - `packages/core/src/anchor-index.ts:206-234`: `update()` fails to reuse cached blocks when `blockKeys` is omitted, and `structuredClone` in `executeCommand` breaks `cached.content === block.content`, forcing `JSON.stringify` on every cached block (and `wanted` grows monotonically with lazy lookups).
    - `packages/core/src/structure.ts:27-160`: `directChildBranches`, `anchoredChildBranches` (calls `resolveAnchor` inside `.sort()`!), `primaryParentBranch`, `subtreeBlockIds`, and `isDescendantOf` linearly scan `Object.values(document.branches)` per call.
    - `packages/core/src/validation.ts:124-126` & `commands/restore.ts:57-89`: full-doc `JSON.stringify` per block on every `validateDocument` and full-doc `canonicalJson` in `captureStructuralDelta`.
    - `packages/core/src/anchors.ts:1888-1928, 2200-2308, 2392`: `Array.from(text)` allocated 2–4× per match occurrence; `occurrences.findIndex` inside `occurrences.map` ($O(M^2)$).
    - `renderer/src/editor/views/BlockViews.tsx:597-716, 1141-1205, 401-402`: Every `BlockBodyView` subscribes to whole `useEditorUi` (re-rendering all 1,000 blocks on click/selection) and `useRuntimeVersion` (6 linear branch scans per block); `CalloutLaneView` observes `subtree: true, characterData: true` on the whole `.nf-block-node` triggering `getBoundingClientRect()` on descendant typing.
    - `renderer/src/editor/find-decorations.ts:104-202` + `DocumentEditor.tsx:536-548`: synchronously runs `body.toJSON()` → `pmToContent` → `buildBlockAnchorIndex` on **every block** on **every keystroke** while Find is open, across **all open tabs** (missing `active` guard), compiling a fresh `RegExp` per unit.
    - `renderer/src/lib/adapter.ts:449-454`, `editor/useBelowStackPlacement.ts:67-85`, `lib/tree.ts:212-257, 374-445`, `editor/edges/EdgeLayer.tsx:187-244`, `editor/edges/useBlockRects.ts:63-138`: redundant $O(N B)$ scans, `result.includes(id)` $O(N^2)$, nested `.some`/`.find`, and `useBlockRects` running `ResizeObserver`/`MutationObserver` on hidden tabs and hidden Continuous containers in Page layout.
  - **Fix:** Add a WeakMap/session-cached per-document branch adjacency index; replace whole `useEditorUi` subscriptions in `BlockBodyView` with narrow selectors; cache `find-decorations` per `ProseNode` reference and gate dispatch on `active`; use `Set` in `tree.ts`, map-index `EdgeLayer`, gate `useBlockRects` on `active && visible`, scope `captureStructuralDelta` to `changes`, and fix `AnchorIndex.update` + `anchoredChildBranches` precomputation.
  - **Result:** A cached `createStructureIndex`/`structureIndexFor` adjacency index now backs the adapter, outline, node views and edge pairs (1,080-block projection 312 ms → 2.3 ms; edge pairs 153 ms → 0.1 ms in the scratch benchmark). `BlockBodyView` uses narrow editor-UI selectors and the `document.blocks` snapshot instead of the whole runtime version; active edge styling is a class toggle over memoized SVG; `useBlockRects` stops on hidden tabs; find decorations cache per body node and dispatch only on the active tab; `captureStructuralDelta` scopes canonical serialization to the command's change set; `AnchorIndex.update` reuses by content identity and stops growing its lazy set; callout lanes no longer observe descendant text. The new `performance-mixed` seed (1,093 blocks: 28 tables, 82 formulas, 74 code, 93 callouts, 99 anchors), the 2,000-block scaling run and the budgets live in [`docs/architecture/performance.md`](performance.md).

---

## 3. Medium-Priority Findings

### Electron Main & IPC
- [x] **`M-01` Unserialized `shell-session.json` writes & unqueued legacy settings migration:** `writeSession()` has no write queue (6 main-process RMW paths race with `session:save`, which can clobber `activeLibrary`); `followMovedPaths` unconditionally rewrites session even when no expanded path changed; `migrateLegacySessionOverrides` reads outside `enqueue()`. (`main/library.ts:287-291, 3324-3347`, `main/document-settings.ts:451-472`)
- [x] **`M-02` Corrupt config files spawn `.corrupt-<timestamp>` copies on every read & leak `libraryRuntimeWarnings`:** Reading a corrupt `libraries.json`, `settings.json`, or `document-settings.json` re-copies it on every scan/read and appends unboundedly to module-global `libraryRuntimeWarnings`. Preserve once per `(path, mtimeMs, size)` and rebuild warnings per read. (`main/library-roots.ts:107-159`, `main/document-settings.ts:117-189`, `main/library.ts:212-417`)
- [x] **`M-03` Window lifecycle & menu glitches:** `attemptClose()` leaves `quitting = true` on early return/error (causing `⌘W` on a later macOS window to quit the app); `menu-template.ts:78` exposes `reload`/`forceReload`/`toggleDevTools` in production bypassing `requestRendererFlush`; `window:set-state` omits `setRepresentedFilename('')` when `representedPath === null`. (`main/index.ts:252-340, 915-923`, `main/menu-template.ts:78`)
- [x] **`M-04` `validateProducedPdf` fails valid image-only notes; `PrintWindowSession.load()` misses crash race:** `export-preflight.ts:337-343` hard-fails `text.trim().length === 0` even when pages have valid image ink (`hasInk`); `export-window.ts:181-198` only races `crash` against `executeJavaScript`, not `load()` (30 s hang on load crash).
- [x] **`M-05` `removeRecentLibraryRoot` uses lexical path comparison instead of `canonicalLibraryPath`:** Fails on symlinked paths (`/var` vs `/private/var`), immediately re-activating the library just removed. (`main/library.ts:612-634`)

### Core & Node Persistence
- [x] **`M-06` `applyBlockMove` inconsistencies:** Rejects anchored `siblingBlockId` despite `resolvePlacement` supporting it; ignores `atIndex` on same-parent anchored moves; can create duplicate reference+primary edge on `(parent -> blockId)`; `isLegalMove` returns `true` for moves `applyBlockMove` rejects. (`packages/core/src/commands/block.ts:113-122, 559-660, 867-876`)
- [x] **`M-07` `openDocumentPackage` misclassifies non-`ENOENT` I/O errors as `'missing'` and drops migration metadata; `DocumentStore.readLock()` ignores `lockDir`:** Check `errno === 'ENOENT'` for `'missing'` vs `'io-error'`, store `lockDir`, and forward `migratedFrom`/`migrationsApplied`. (`packages/core/src/node/store.ts:65, 563-567, 686-829`)
- [x] **`M-08` `vault.ts` swallows `document.json` read errors & leaks global/descendant warnings onto ancestor folders; `repository.list` misses VH1 table-cell guard:** Return `unreadable` row on non-`ENOENT`, scope folder warnings to direct `readdir`, and share package summarization between `vault.ts` and `repository.list`. (`packages/core/src/node/vault.ts:190-196, 328-380`, `repository.ts:359-439`)
- [x] **`M-09` `recent.ts` RMW race & silent manifest wipe on transient read failure:** Queue updates per `manifestPath` and bail out on non-`ENOENT` read error instead of overwriting with 1 entry. (`packages/core/src/node/recent.ts:67-152`)
- [x] **`M-10` Small core defensive bugs:**
  - `commands/chapter.ts:109-143`: unknown `blockHandling.kind` falls into destructive `delete-blocks` instead of rejecting.
  - `validation.ts:710-733`: emits duplicate `top-level-block-has-parent` error for the same block.
  - `commands/block.ts:701-703`: `applyBlockSplit` strips anchors without `mergeAdjacentTextChildren`.
  - `commands/asset.ts:30-37`: `isSafeAssetPath` accepts `'assets/'`, `'assets/.'`, `'assets//x'`, backslashes.
  - `duplicate.ts:295-307`: `allocateId` outside `try/catch` and `...branch.source` shares nested unknown refs with original.
  - `node/assets.ts:394-403`: `lstat`→`readFile` TOCTOU (use `O_RDONLY | O_NOFOLLOW` on POSIX).

### Layout & PDF
- [x] **`M-11` Shared below-trunk `trunkInset` depends on arbitrary `branch.id` alphabetical order:** Compute `group.trunkInset` deterministically after collecting entries (`calloutTrunkInset` iff `group.isCallout`, else `Math.min`). (`packages/layout/src/page-edges.ts:573-600`)
- [x] **`M-12` Continued unlabeled blocks leak raw `blockId` into `continuedFrom` header; `contentBlockTitle` drops formulas/code/images:** Use `contentBlockTitle` consistently in `paginator.ts:441-442` and `page-chrome.ts:129`, backed by `inlineText`/`blockPlainText`. (`packages/layout/src/document.ts:138-166`)
- [x] **`M-13` `normalizePageSettingsOverride` corrupts valid portrait margins; `effectivePageTheme` skips invariants at `density === 1`; key-order sensitive fingerprints:** Clamp override fields independently of landscape defaults, always enforce invariants/`density: 1` in `effectivePageTheme`, canonicalize keys in `pageSettingsFingerprint`/`sameJson`, and reject one-sided missing revisions in `assertDocumentIdentity`. (`layout/src/page-settings.ts:456-613, 948-1009`, `pdf/src/printModel.ts:197-199, 294-303`)
- [x] **`M-14` Multi-chapter duplicate `manualBreakWarnings`, dead `fragmentPages` allocation, $O(N^2)$ cycle check in `validateDocument`, linear defect dedupe:** Validate unknown hints once before chapter loop, use `primaryParentMap`, memoize verified nodes in `validateDocument`, use `Set` for defect dedupe. (`layout/src/paginator.ts:112-158, 386-432`, `document.ts:223-240`, `layout.ts:213-221`)
- [x] **`M-15` Page chrome bands & stacked cross-page edge labels overlap at small margins:** Enforce minimum vertical separation/collapse in `pageChromeLayout` and nudge colliding `pageEdgeLabelLayout` entries. (`packages/layout/src/page-chrome.ts:49-61, 226-261`)

### Renderer State, Editor & UI
- [x] **`M-16` `SaveCoordinator.markContentCommitted()` clobbers `'saving'` phase mid-write:** Preserve `status: 'saving'` when already saving (updating only `dirty: true`). (`state/save-coordinator.ts:167-174, 216-222, 324-327`)
- [x] **`M-17` `lib/find.ts` `primaryChildrenIndex` does not sort branches by `(order, id)`:** Sort `byAnchor` and `direct` via `sortedBranches` so `⌘G` follows visual order after sibling reorders. (`lib/find.ts:550-583`)
- [x] **`M-18` Editor/View defensive fixes:**
  - `state/editor-projection.ts:409-412, 448-452`: `captureFocusContext`/`restoreFocus` clamp to `branchBlock.nodeSize` instead of `blockBody.nodeSize` (caret can jump into a child block).
  - `editor/views/BlockViews.tsx:1060-1116, 1317`: whole-formula highlight check should use `selected !== null && termIds.has(selected)`; callout quote button should use `effectiveAnchorState`; block drag needs `pointercancel`/`blur`/unmount cleanup.
  - `editor/table-commands.ts:59-68`: replace throwing `row.child(table.cellIndex)` with `row.maybeChild(table.cellIndex)`.
  - `layout/src/estimate.ts:129, 211, 228, 358, 382`: `listSegments` records filtered `nestedIndex` instead of actual child index; replace `Math.max(...arr)` spreads with loops.
- [x] **`M-19` Shell/Export/Tab state glitches:**
  - `export/export-flow.ts:215-242, 396-437, 520-568`: reset `useExportUi` before failing in `openExportSheet` so Retry doesn't inherit a prior note's destination; handle Cancel clicked before `jobId` arrives.
  - `App.tsx:332-343`: add `activeTabInfo?.kind` and `activeTabInfo?.packagePath` to `setWindowState` effect deps.
  - `actions.ts:683-715`: `closeTab` shouldn't commit Page Edit on "Don't Save" (`save: false`), and should prompt when Page Edit has uncommitted text on an otherwise clean note.
  - `shell/PagePosition.tsx:50, 65-85`: clear `requested.current` on matched or rejected jumps.
  - `shell/CommandPalette.tsx:50-134` & `shell/BreaksSection.tsx:59, 92`: gate `CommandPalette` before subscribing to `useRuntime` / flattening blocks; gate `BreaksList` `usePageModel` on `stored.length > 0` (and reuse active Page snapshot when matching).
- [x] **`M-20` `window.__noteforestTest` & print CSS ship unconditionally in production main-window bundles:** Gate `test-surface.ts` behind a dev/test flag from preload with dynamic `import('./test-surface')`, keeping `@noteforest/pdf`, `PrintDocument`, `print.css`, and `setFlushMode` hooks out of production main renderer bundles. (`App.tsx:45, 291-298, 367-372`, `main.tsx:7`, `test-surface.ts`)

---

## 4. Structural Refactoring Opportunities

- [x] **`R-01` Decompose `apps/desktop/src/main/library.ts` and unify main-process helpers**
  - Carve along existing section seams into `library-roots-runtime.ts`, `drafts.ts`, `vault-ops.ts`, `document-ops.ts`, `asset-ops.ts`, `settings-store.ts`, `session-store.ts`, and `seed-fixtures.ts`.
  - Consolidate 5 copies of `isPathInside`/`isStrictlyInside`, 6 copies of `isRecord`, 8+ copies of `errorMessage`/`messageOf`, 2 async write queues, and the shared pre-mutation note guard across `renameVaultFolder`/`moveVaultEntry`/`trashVaultFolder`.
  - **Slice 1 landed:** `library.ts` 4,736 → 3,212 LOC; `session-store`, `settings-store`, `library-roots-runtime`, `seed-fixtures`, `path-utils`, `json-utils`; the remaining document/asset/vault seams stay for slice 2.
  - **Slice 2 landed:** `library.ts` 3,212 → 194 LOC (barrel + `bootstrap` + document-settings wrappers). `drafts.ts` (422), `document-ops.ts` (1,005), `asset-ops.ts` (438), `vault-ops.ts` (1,077) and the shared `library-helpers.ts` (36, owns the `repository` and the three cross-family helpers). All 54 original explicit exports remain reachable; no duplicate export names and no import cycle. Copy audit reads the aggregate sources. Typecheck, boundaries, unit, build, e2e and recovery pass.

- [ ] **`R-02` Split `apps/desktop/src/main/index.ts` `registerIpc()` (~700 LOC) with uniform sender/argument validation**
  - Extract `ipc/{library,document,markdown,settings}.ts` behind a single `handleFromMainWindow()` wrapper enforcing `event.sender.id === mainWindow.webContents.id` and runtime argument guards.
  - **Result:** `index.ts` 1,242 → 423 LOC; six IPC modules (`library`, `document`, `markdown`, `settings`, `shell`, `handle`) register all 49 channels; the two renderer→main `on` listeners and export-service install stay in the entry point. The wrapper's sender check is now explicit (the old inline handlers had no check); all real invocations come from the main-window preload and unit/e2e/recovery pass.

- [x] **`R-03` Split `apps/desktop/src/renderer/src/styles.css` by surface**
  - Extract `page-paper.css` (so `print/entry.tsx` stops loading ~8,000 lines of shell/editor/settings CSS) and per-surface partials (`tokens`, `shell`, `sidebar`, `editor`, `dialogs`, `settings`, `markdown`).
  - Remove concrete duplicates: `.nf-tab[data-active="true"]` (`653-657` vs `664-668`), duplicated 10-rule `hljs-*` blocks (`9231-9323` vs `9333-9407`), duplicated `.tableWrapper` scrollbars (`9551-9577` vs `9868-9892`), and hardcoded hex colors duplicated between `.nf-page-scope` and `.nf-page-edit-prose`.
  - **Result:** `styles.css` is now a 9-line manifest over `styles/{tokens,shell,sidebar,editor,dialogs,settings,page-paper,page,markdown}.css`; the print entry loads only tokens + page-paper + print.css; the named duplicates are gone. CSS guard tests read the ordered aggregate via `apps/desktop/test/styles-source.ts`.

- [x] **`R-04` Decompose `packages/core/src/anchors.ts` + deduplicate core primitives + structural sharing**
  - Split `anchors.ts` into `packages/core/src/anchors/{selectors,bindings,projection,index,resolve,shared}.ts` with a thin barrel re-export.
  - Extract shared `guards.ts` (`isRecord` duplicated in 10 files), merge `orderKeyForIndex`/`orderKeyForPortIndex` and `samePort`/`portBranches`, reuse `writeFileAtomic` in `NodeAssetStore.writeAssetFile`, share `vault.ts` scanning with `repository.list`, and consider structural sharing in `executeCommand` instead of whole-document `structuredClone`.
  - **Result:** `anchors.ts` 3,172 → 149-line barrel over six modules; 99/99 exports preserved. The six other named duplicates are now closed: `guards.ts` is the single `isRecord` (8 more files migrated), `samePort`/`portBranches` are shared with `block-ops.ts`, the order-key low/high + interval helpers are shared by the three insertion helpers, `writeAssetFile` uses `writeFileAtomic`, and `repository.list` already shares `summarizePackageRow` with the vault scan. Structural sharing in `executeCommand` is deliberately **not** applied: replacing the whole-document clone changes purity/undo semantics and needs an ADR + Sentinel, not a refactor.

- [ ] **`R-05` Decompose `packages/layout/src/layout.ts` (1,834 LOC) & consolidate geometry utilities**
  - Extract `layout-compaction.ts` (~350 LOC), `layout-beside-legacy.ts` (~80 LOC), and `anchor-resolution.ts`; consolidate `Rect`/`right`/`bottom`/`clamp`/`round`/`isRecord` in `geometry.ts`.
  - **Result:** `layout.ts` 1,834 → 1,054 LOC over `layout-compaction.ts` (381), `anchor-resolution.ts` (192), `layout-internal.ts` (177) and `layout-beside-legacy.ts` (110); `isRecord` consolidated in `geometry.ts` (also migrated out of `page-settings.ts`/`continuous-settings.ts`). Page-token guard reads both layout sources. Unit, page-view, print-compositor and PDF-export suites pass.

- [ ] **`R-06` Extract ProseMirror DOM surgery from `state/runtime.ts` (2,725 LOC) into `EditorProjection`**
  - Move ~400 lines of direct transaction surgery (`insertCreatedBlock`, `moveBlockNode*`, `removeBlockNodeInEditor`) into `EditorProjection` behind shared `branchChildren` wrapper helpers; deduplicate `blockIdAtSelection` (3 copies) and `locateBlock` (6 copies).
  - **Result:** `runtime.ts` 2,820 → 2,353 LOC; `insertCreatedBlock`, `moveBlockNodeToNewParent`, `moveBlockNodeInEditor` and `removeBlockNodeInEditor` now live on `EditorProjection`; one `blockIdAtSelection` export and one `locateBlockNode` helper remain. Desktop unit, critical e2e and boundary checks pass.

- [ ] **`R-07` Deduplicate Page/Print/Preview fragment and sheet rendering**
  - Extract shared `PageFragmentBox` + `DefectBadge` (`page/PageFragment.tsx`), unify `PageSurface` and `PrintSheet`, and share `usePageProjection` across `PageView` and `PageSettingsPreview`.
  - **Result:** `PageFragmentBox` + `DefectBadge` now own the measured fragment box and defect chip for Page Read/Edit, the print compositor and the settings preview; `usePageProjection` is shared by `PageView` and `PageSettingsPreview`. `PageSurface` remains the shared sheet wrapper; the print sheet keeps its own root markup. Page/print/settings UI and visual suites pass.

- [x] **`R-08` Split remaining renderer UI monoliths**
  - `actions.ts` (2,572 LOC) → `tabs`, `vault`, `view`, `menus`.
  - **Result:** `actions.ts` 2,586 → 9-line barrel over `actions/{shared,tabs,vault,view,menus}.ts`; all 86 original exports preserved (3 small helpers became shared/cross-module exports). Copy audit reads the five family sources as one text. Typecheck, boundaries, unit, build and the three named UI suites pass.
  - `SettingsDialog.tsx` (1,563 LOC) → extract `PageSettingsPage`, `EditorSettingsPage`, `DataSettingsPage`; collapse ~15 repeated `runImmediate` wrappers in `usePageSettingsController.ts` (1,388 LOC).
  - **R-08b1 result:** `SettingsDialog.tsx` 1,563 → 504 LOC; the three pages live in `settings/pages/`; all immediate writes go through one `applyImmediate` helper (controller 1,388 → 1,371 LOC, less than the estimate because the repeated wrappers were already thin). Rendered DOM/ARIA/`data-*` for General/Page/Editor/Data is identical before/after after normalizing React Aria ids and temp paths; copy audit reads the four sources as one text. Settings UI suites pass.
  - `Sidebar.tsx` (1,318 LOC) → extract `LibrarySection` and `OutlineSection`; split dialog families out of `Dialogs.tsx` (1,911 LOC).
  - **R-08b2 result:** `Sidebar.tsx` 1,390 → 279 LOC (`LibrarySection` 525, `OutlineSection` 512, `sidebar-parts` 60); `Dialogs.tsx` 1,935 → 416 LOC with four families in `shell/dialogs/{library,document,block,editor}.tsx`. Dialog kinds, `data-dialog` selectors and overlay gating are unchanged; source-level copy/CSS guards read the aggregate sources. Typecheck, boundaries, unit, build and the six named UI suites pass.

---

## 5. Suggested Remediation Batches

Ordered by **impact × blast radius**, following `AGENTS.md` (one batch = one surface; fresh Sentinel review on risky batches):

| Batch | Scope | Items | Sentinel? |
|---|---|---|---|
| **Batch 1 — Security & IPC Hardening** | `main/`, `preload/`, `renderer/index.html` | `C-01`, `C-02`, `H-01`, `H-02`, `M-03`, `M-05` | Yes |
| **Batch 2 — Core Order, Commands & Anchor Correctness** | `packages/core/src/` (pure) | `C-03`, `H-12`, `H-13`, `H-14`, `H-15`, `M-06`, `M-10` | Yes |
| **Batch 3 — Persistence, Locks, Recovery & Config Queues** | `packages/core/src/node/`, `main/library.ts`, `shared/document-settings.ts` | `H-03`, `H-04`, `H-05`, `H-06`, `H-07`, `H-08`, `H-09`, `H-10`, `H-11`, `M-01`, `M-02`, `M-07`, `M-08`, `M-09` | Yes |
| **Batch 4 — Paginator, Layout, Routing & PDF Parity** | `packages/layout/`, `packages/pdf/`, `print/`, `main/export-*` | `C-04`, `C-05`, `C-06`, `H-16`, `H-17`, `H-18`, `H-19`, `M-04`, `M-11`, `M-12`, `M-13`, `M-14`, `M-15` | Yes |
| **Batch 5 — Editor, Undo, State & Clipboard Bugs** | `renderer/src/{state,editor,lib}/` | `C-07`, `C-08`, `H-20`, `H-21`, `H-22`, `H-23`, `H-24`, `M-16`, `M-17`, `M-18` | Yes |
| **Batch 6 — Shell, Page View, Dialogs, Export & Markdown UI** | `renderer/src/{page,shell,export,markdown,App,actions}` | `H-25`, `H-26`, `H-27`, `H-28`, `H-29`, `H-30`, `M-19`, `M-20` | Recommended |
| **Batch 7 — 1,000-Block Performance Pass** | `core/` + `renderer/` (benchmarked via `npm run test:perf`) | `H-31` | Yes |
| **Batch 8+ — Targeted Structural Refactors** | One monolith per PR, after bugs above are closed | `R-01` → `R-08` (pick highest-churn first: `R-01`, `R-03`, `R-04`, `R-07`) | Per surface |

---

## 6. Calibration: What Is Already Solidly Built

Preserve these strengths during fixes and refactors:
- **Strict architecture boundaries & pure domain cores:** `packages/core`, `packages/layout`, and `packages/pdf` have zero React/Electron leakage, verified automatically by `check:boundaries`, with open-JSON forward compatibility across parsing, migrations, and commands.
- **Asset protocol & atomic writes:** `noteforest-asset://` (`asset-protocol*.ts` + `NodeAssetStore`) enforces strict 64-hex SHA-256 parsing, MIME allowlisting, symlink rejection, hash verification, and OS-Trash cleanup; `writeFileAtomic` uses `wx` + `fsync` + `rename` + dir `fsync`.
- **Sandboxed PDF print window & fail-loud print identity:** Zero-preload disposable `BrowserWindow`, strict runtime guards, `PrintModelIdentityError` fingerprint verification, and atomic no-clobber PDF output.
- **Single-source command/shortcut manifest & modal ownership:** `shared/commands.ts`, `shared/shortcuts.ts`, `renderer/src/commands/`, and `shell/overlay-owner.ts` cleanly unify menu, palette, keyboard routing, and modal arbitration.
- **Per-document serialization & save-failure state machine:** `SerialQueue` + `SaveCoordinator`'s discriminated `SavePhase` and `editEpoch` guards prevent saves from claiming "Saved" over concurrent edits.
