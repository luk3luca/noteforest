# Status

**Release:** 0.2.5, 21 December 2026.

- Tag `v0.2.5`; dmg `dist/NoteForest-0.2.5-arm64.dmg`; Windows x64 NSIS + portable built via
  `.github/workflows/build-windows.yml`.
- Distribution: local unsigned build, ad-hoc signed by the `afterPack` hook. No Developer ID, no
  notarization, no auto-update.
- Repo: public on GitHub, MIT. Bundle id `com.github.luk3luca.noteforest`.
- Shipped: 5.5× faster cold startup (lazy background tabs, single-pass store open, parallel
  bootstrap, chapter-top virtualization), instant Continuous ↔ Page toggle with LRU cache &
  per-chapter incremental pagination + auto-focus on selected block's page, three distinct list
  families (numbered `1.`, lettered `a.`, bullet symbols) with unlimited cross-family nesting &
  CanvasFormatBar controls, smooth `blockMath` cursor placement / 4-way arrow navigation / clean
  list paste, collapsible chapters persisted across sessions, Health Empty blocks section, Find
  scroll across virtualized chapters & no-jump on edit, `AppErrorBoundary` with fallback flush &
  Quit Anyway escape hatch, image `125%`/`150%` upscaling + Copy image, block drag ghost + edge
  auto-scroll + direct cross-parent drop, and Windows `Ctrl+Y` redo.

## 0.2.4 — 13 December 2026

**Release:** 0.2.4, 13 December 2026.

- Tag `v0.2.4`; dmg `dist/NoteForest-0.2.4-arm64.dmg`; Windows x64 NSIS + portable built via
  `.github/workflows/build-windows.yml`.
- Distribution: local unsigned build, ad-hoc signed by the `afterPack` hook. No Developer ID, no
  notarization, no auto-update.
- Repo: public on GitHub, MIT. Bundle id `com.github.luk3luca.noteforest`.
- Shipped: PDF chapter & page-range export, extract chapter to new note (with referenced assets only),
  Library tree drag & drop, multi-block selection & bulk actions, compound single-step undo, Page Edit
  toolbars & image paste/drop, Windows `titleBarOverlay` theme sync, image `Left`/`Center` alignment,
  collapse/expand all branches, semantic block accent colors, duplicate block/subtree, and per-chapter
  block & word counts.

## 0.2.3 — 13 December 2026

**Release:** 0.2.3, 13 December 2026.

- Tag `v0.2.3`; dmg `dist/NoteForest-0.2.3-arm64.dmg`; Windows x64 NSIS + portable built via
  `.github/workflows/build-windows.yml`.
- Distribution: local unsigned build, ad-hoc signed by the `afterPack` hook. No Developer ID, no
  notarization, no auto-update.
- Repo: public on GitHub, MIT. Bundle id `com.github.luk3luca.noteforest`.
- Shipped: Windows cross-platform support + bundled Inter font, image display scaling (`15%–100%`
  drag handle + presets across Continuous/Page/PDF), exact click & drag-select on inactive blocks,
  free table cell arrow navigation, consistent `\t` rendering, Continuous virtualization zoom/gap fix,
  `Move selection to child block` list fix, and extensive editor/Find/Page/PDF edge-case fixes.

## 0.2.2 — 11 December 2026

**Release:** 0.2.2, 11 December 2026.

- Tag `v0.2.2`; dmg `dist/NoteForest-0.2.2-arm64.dmg`.
- Distribution: local unsigned build, ad-hoc signed by the `afterPack` hook. No Developer ID, no
  notarization, no auto-update.
- Repo: public on GitHub, MIT. Bundle id `com.github.luk3luca.noteforest`.
- Shipped: compact canonical JSON & `.json.gz` backups, Page/PDF table alignment & no trailing blank
  line, mixed nested lists, text-level `Tab`, formula caret & single-click/Enter open, `⌘←`/`⌘→`
  block navigation, auto-pair/wrap, `/` slash menu, smart Markdown/URL paste, inline Find & Replace,
  fuzzy Quick Switcher with chapters, Spellcheck toggle, Continuous top-level gap, and dark/light
  card contrast + active border polish.

## 0.2.1 — 29 November 2026

**Release:** 0.2.1, 29 November 2026.

- Tag `v0.2.1`; dmg `dist/NoteForest-0.2.1-arm64.dmg`.
- Distribution: local unsigned build, ad-hoc signed by the `afterPack` hook. No Developer ID, no
  notarization, no auto-update.
- Repo: public on GitHub, MIT. Bundle id `com.github.luk3luca.noteforest`.
- Verified at release: 199 unit files / 2,096 tests, e2e 16, recovery 14, UI 71/71 at concurrency 4.
- Shipped: row-level Page width fill, tight table columns, Continuous wide tables, originating
  sibling undo focus & isolated text history, package folder rename on disk, dark mode
  `--selection-bg`, and `Move selection to child block`.

## 0.2.0 — 23 November 2026

**Release:** 0.2.0, 23 November 2026.

- Tag `v0.2.0`; dmg `dist/NoteForest-0.2.0-arm64.dmg`.
- Distribution: local unsigned build, ad-hoc signed by the `afterPack` hook. No Developer ID, no
  notarization, no auto-update.
- Repo: public on GitHub, MIT. Bundle id `com.github.luk3luca.noteforest`.
- Shipped: grouped block context menu submenus (`Insert`, `Organize`, `Links & Anchors`), fast
  leaf block delete, formula symbol/template palette with `…` expansion and local `⌘Z`/`⇧⌘Z`,
  image crop & anchor `Re-pick region…`, Find & Replace + library-wide content search, Page inline
  formula width fitting, and post-`0.1.4` bug fixes.

## 0.1.4 — 21 November 2026

**Release:** 0.1.4, 21 November 2026.

- Tag `v0.1.4`; dmg `dist/NoteForest-0.1.4-arm64.dmg`.
- Distribution: local unsigned build, ad-hoc signed by the `afterPack` hook. No Developer ID, no
  notarization, no auto-update.
- Repo: public on GitHub, MIT. Bundle id `com.github.luk3luca.noteforest`.
- Verified at release: full `npm run verify` green — 198 unit files / 2,077 tests, e2e 16,
  recovery 14, UI 71/71 at concurrency 4 (368.5 s).
- Shipped: full November 2026 codebase audit fixes (`C-01`–`C-08`, `H-01`–`H-31`, `M-01`–`M-20`)
  and structural refactoring (`R-01`–`R-08`).
- Verified by product owner: visual, VoiceOver and PDF pass on the installed app completed.

## 0.1.3 — 19 November 2026

**Release:** 0.1.3, 19 November 2026.

- Tag `v0.1.3` at `1d73c13`; dmg `dist/NoteForest-0.1.3-arm64.dmg`, installed at
  `/Applications/NoteForest.app` (0.1.3).
- Distribution: local unsigned build, ad-hoc signed by the `afterPack` hook. No Developer ID, no
  notarization, no auto-update.
- Repo: public on GitHub, MIT. Bundle id `com.github.luk3luca.noteforest`.
- Verified at release: full `npm run verify` green — 184 unit files / 1,933 tests, e2e 16,
  recovery 14, UI 71/71 at concurrency 4 (364.2 s).
- Shipped: mixed-polarity code-theme chrome and the palette Read-reason tooltip.
- Open gate: the product owner's visual, VoiceOver and PDF pass on the installed app.

## 0.1.2 — 19 November 2026

**Release:** 0.1.2, 19 November 2026.

- Tag `v0.1.2` at `2f4b3a9`; dmg `dist/NoteForest-0.1.2-arm64.dmg`.
- Install: NoteForest was running when the dmg was built; quit it and run `npm run install:local`
  (or install the dmg) to replace `/Applications/NoteForest.app`.
- Distribution: local unsigned build, ad-hoc signed by the `afterPack` hook. No Developer ID, no
  notarization, no auto-update.
- Repo: public on GitHub, MIT. Bundle id `com.github.luk3luca.noteforest`.
- Verified at release: full `npm run verify` green — 184 unit files / 1,930 tests, e2e 16,
  recovery 14, UI 71/71 at concurrency 4 (364.6 s).
- Shipped: long inline-formula card growth, the visual-line/atom arrow boundary, Page selection ink
  and the Library header refresh.
- Open gate: the product owner's visual, VoiceOver and PDF pass on the installed app.

## 0.1.1 — 19 November 2026

**Release:** 0.1.1, 19 November 2026.

- Tag `v0.1.1` at `c2bdf55`; dmg `dist/NoteForest-0.1.1-arm64.dmg`.
- Install: NoteForest was running when the dmg was built; quit it and run `npm run install:local`
  (or install the dmg) to replace `/Applications/NoteForest.app`.
- Distribution: local unsigned build, ad-hoc signed by the `afterPack` hook. No Developer ID, no
  notarization, no auto-update.
- Repo: public on GitHub, MIT. Bundle id `com.github.luk3luca.noteforest`.
- Verified at release: full `npm run verify` green — 183 unit files / 1,909 tests, e2e 16,
  recovery 14, UI 71/71 at concurrency 4.
- Shipped: anchor resolution index, three Page vertical gaps, table-cell marks/formulas with GFM
  round-trip, heading and formula toggles, HTML math paste.
- Two legacy UI assertions were updated at integration: the stacked callout lane (38) and the guest
  `.md` heading marker strip. Test-only; the product behavior is the ratified one.
- Open gate: the product owner's visual, VoiceOver and PDF pass on the installed app.

## 0.1.0 — 18 November 2026

**Release:** 0.1.0, 18 November 2026.

- Tag `v0.1.0` at `00a6e6c`; packaging, icon and dev-isolation commits follow it on `main`.
- dmg: `dist/NoteForest-0.1.0-arm64.dmg`, installed at `/Applications/NoteForest.app`.
- Distribution: local unsigned build, ad-hoc signed by the `afterPack` hook. No Developer ID, no
  notarization, no auto-update.
- Repo: public on GitHub, MIT. Bundle id `com.github.luk3luca.noteforest`.

**Verified at release:** full `npm run verify` green — 171 unit files / 1,756 tests, e2e 16,
recovery 14, UI 69/69 at concurrency 4. The packaged smoke opened a fixture, rendered Page Read,
and exported a 2-page PDF with real text and no missing glyphs.

**Post-release (18 November 2026):** the command-surface refactor is merged (`fba93d4`): one command
manifest, four adapters, one owner per chord, the 120 ms throttle gone. Full verify green — 174 unit
files / 1,795 tests, e2e 16, UI **70/70** at concurrency 4. The workspace versions and the lockfile were
synced (`11591b1`); a clean `npm ci` from a fresh archive now installs and typechecks.

**Test-surface extraction (18 November 2026):** the `window.__noteforestTest` bridge moved from
`App.tsx` to `renderer/src/test-surface.ts` (`826ced1`); `App.tsx` is 391 lines, the interface is
unchanged and all 70 UI suites pass. Full verify green.

**Dependency audit (18 November 2026):** 6 moderate advisories, all in electron-builder's build
toolchain (`@electron/universal`, `app-builder-lib`, `dmg-builder`, `minimatch`); `npm audit
--omit=dev` is clean. Upgrade electron-builder with the next packaging change.

**Open gate:** the product owner's visual, VoiceOver and PDF pass on the installed app, plus the manual
chord pass for the command surface (menu open, after refocusing).

**Dev isolation:** `npm run dev` uses the "NoteForest Dev" app-support folder and library, so dev
work never touches the installed app's data.

**Distribution note:** a downloaded dmg needs right-click → Open on another Mac. Publishing signed
binaries or auto-update would need a Developer ID (paid), which is not planned.
