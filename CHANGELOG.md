# Changelog

## 0.2.4 — 13 December 2026

Tenth release. macOS (Apple silicon) and Windows (x64 NSIS + portable via GitHub Actions).

- **PDF export range (chapter & page range):** Export PDF now lets you export the whole document, a single chapter (measuring and printing only that chapter), or a 1-based page range (e.g. `1-3, 5`) with live validation.
- **Extract chapter to new note:** added `Extract chapter to new note` in chapter menus to split any chapter (with its blocks, branches, anchors, and only its referenced image assets) into a new sibling `.noteforest` package and open it immediately.
- **Library tree drag & drop:** drag notes, Markdown files, and folders directly into other folders or back to the library root with drop-target highlighting and cycle/no-op guards.
- **Multi-block selection & bulk actions:** `⌘/Ctrl+Click` and `Shift+Click` select multiple blocks in Continuous with a floating toolbar for bulk Outdent, Indent, Move up/down, and Delete.
- **Compound single-step undo:** `Replace All`, `Move selection to child block`, multi-block bulk operations, and `Duplicate subtree` now undo and redo in a single `⌘Z`/`⇧⌘Z` step.
- **Page Edit parity, Windows polish & image alignment:** mounted `SelectionToolbar`, `TableToolbar`, and image paste/drop inside the Page Edit overlay; added Windows `titleBarOverlay` light/dark theme sync and platform-aware `Alt` hints; added `Left`/`Center` alignment for scaled images across Continuous, Page, and PDF.
- **Study workflow features:** added `Collapse all branches` / `Expand all branches` (per chapter and in Command Palette), semantic block accent colors (`Blue — Definition`, `Green — Example`, `Amber — Note`, `Rose — Warning`, `Purple — Theorem`) across Continuous/Page/PDF, `Duplicate block` / `Duplicate subtree`, and per-chapter block & word counts in Continuous headers and the Outline.

Known limitations remain in `docs/plan.md`.

## 0.2.3 — 13 December 2026

Ninth release. macOS (Apple silicon) and Windows (x64 NSIS + portable via GitHub Actions).

- **Windows cross-platform support & bundled Inter font:** added platform-aware keyboard shortcuts and glyphs (`Ctrl`/`Alt` on Windows vs `⌘`/`⌥` on macOS, including `Alt+←`/`Alt+→` horizontal block navigation), bundled `@fontsource/inter` for identical Page and PDF pagination across macOS and Windows, Windows `titleBarOverlay` and `autoHideMenuBar`, NTFS `EPERM`/`EBUSY` retry in atomic writes, Windows app icon, `dist:win`, and `.github/workflows/build-windows.yml`.
- **Image display scaling:** added relative image scaling (`15%–100%`) with a right-edge drag resize handle, live percentage badge with soft preset snapping (`25% / 50% / 75% / 100%`), quick preset buttons in the image toolbar, single-step undo, and full parity across Continuous (with crop & image anchors), Page, and PDF.
- **Writing smoothness & click/selection UX:** clicking an inactive block now places the caret at the exact clicked character instead of jumping to the end of the paragraph; dragging to select text on an inactive block activates the editor with that selection preserved; `ArrowLeft`/`ArrowRight` now move freely across table cells; tabs (`\t`) render consistently across Edit and Static/Read blocks.
- **Extensive editor & parity fixes:** fixed Continuous virtualization zoom/gap pop-in at non-100% zoom, fixed `Move selection to child block` on bullet/ordered lists, fixed `Enter` + `ArrowUp` on an empty top line, fixed `Shift+Enter` and `Tab` in code blocks, fixed SlashMenu key capture, inline Markdown paste, Find & Replace occurrence targeting and Read-mode gating, `SelectionToolbar` Strikethrough and URL normalization, `CommandPalette` group ordering, and Page/PDF image crop, table `colspan`/`rowspan`, and empty paragraph height parity.

Known limitations remain in `docs/plan.md`.

## 0.2.2 — 11 December 2026

Eighth release. macOS (Apple silicon), local unsigned build.

- **Compact persistence & compressed backups:** canonical `document.json` is now serialized compactly by default (cutting file size ~50–60% while staying 100% compatible with existing notes) and backup snapshots are gzip-compressed (`.json.gz`) with full backward compatibility for legacy `.json` backups.
- **Page & PDF table parity:** preserved table column alignment (`text-align`) in Page view and PDF export, aligned `PageBlockEditor` with single-block extensions (`trailingNode: false`), and eliminated trailing blank lines below tables.
- **Writing & navigation UX:** added mixed nested list switching (`- ` inside ordered lists, `1. ` inside bullet lists), kept `Tab`/`Shift+Tab` text-level inside active block editors, fixed formula caret loss and enabled single-click/`Enter` opening for the expanded formula editor, added `⌘←`/`⌘→` horizontal block navigation, and made `SelectionToolbar` active states reactive.
- **Obsidian-style editing additions:** added auto-pairing and selection wrapping (`(`, `[`, `{`, `"`, `` ` ``, `$`), `/` slash command menu in Continuous and Page Edit, paste URL onto selection → link, smart Markdown paste, inline Find & Replace in `⌘F`, fuzzy Quick Switcher with chapters in `⌘K`, and a Spellcheck toggle in Settings.
- **Continuous spacing & theme contrast:** restored vertical gap between consecutive top-level blocks in Continuous, deepened the dark canvas and elevated dark note cards with crisp borders, removed the inner editor focus ring, and unified card borders + active accent outlines across dark and light themes.

Known limitations remain in `docs/plan.md`.

## 0.2.1 — 29 November 2026

Seventh release. macOS (Apple silicon), local unsigned build.

- **Page width fill & table layout:** added row-level Page width relaxation that reduces vertical height without causing sibling/child wraps, tighter intrinsic table columns (e.g. narrow Yes/No columns), and wide tables in Continuous view.
- **Undo & focus:** restored originating sibling focus on undo and isolated text history across structural commands.
- **Rename package folder on disk:** renaming a note now also renames its `.noteforest` package folder on disk to the slugged title (with collision suffix handling) and updates open paths and tabs.
- **Extract selection to child block:** added `Move selection to child block` in the prose block context menu to extract the selected content into a new direct child block.
- **Dark mode selection contrast:** added `--selection-bg` token for legible text selection in dark mode.
- **Verify:** 199 unit files / 2,096 tests, e2e 16, recovery 14, UI 71/71 at concurrency 4.

Known limitations remain in `docs/plan.md`.

## 0.2.0 — 23 November 2026

Sixth release. macOS (Apple silicon), local unsigned build.

- **Block context menu & fast delete:** grouped block context menu actions into `Insert`, `Organize`, and `Links & Anchors` submenus, and enabled immediate deletion without a confirmation modal for leaf blocks without external references.
- **Formula palette:** added a collapsible `Symbols` palette in the in-place formula source editor with a `…` toggle for extended symbols (`Greek`, `Calculus`, `Logic`, `Sets & Wrap`) and local `⌘Z` / `⇧⌘Z` undo/redo support.
- **Image crop & anchor re-pick:** added per-image `crop` editing/reset in Continuous and Page views, plus `Re-pick region…` for image anchors.
- **Search & Replace + Library search:** added Find & Replace (`Replace` / `All`) for the active note and a `Library` scope tab in the Search sidebar for library-wide content search.
- **Layout & bug fixes:** fitted Page inline formula cards to the formula width, hid `fit-page` outside Page layout, fixed Page Edit single structural undo entry, moved the Library refresh button beside the filter input, and fixed `mathBlock` wrapping, inline-code `ArrowRight`, and read-only copy.

Known limitations remain in `docs/plan.md`.

## 0.1.4 — 21 November 2026

Fifth release. macOS (Apple silicon), local unsigned build.

- **Security & Electron IPC:** confined `library:reveal`, `library:scan`, `export:pdf`/`export:open`, and guest `.md` read/save/reveal with symlink rejection; tightened production CSP (`connect-src 'self'`), `will-redirect` denial, and production menu/test-bridge gating (`window.__noteforestTest` lazy-loaded only in dev/E2E).
- **Core, persistence & locks:** fixed `fractional-order.ts` mid-gap crash after 7 insertions, serialized lock refresh/close and `NodeDocumentRepository.open`, canonicalized package paths (`realpath`) for locks/backups/stores, closed `renameVaultFolder`/`ensureDraftMaterialized`/config-write races, and tightened anchor barriers and boundary disambiguation.
- **Layout, paginator & PDF parity:** fixed blank pages after inter-block gaps and subpixel `isValidBreakAt` rejections, clamped stacked callouts and wrapped group widths, hardened `routePageEdge` and `verifyPdf.ts`, and aligned print `System Mono` measurement with `PageView`.
- **Editor, undo & UI:** fixed Continuous Read-mode gating on `ChapterView`, `captureTextHistory` redo preservation, table/formula paste and Page Edit conversions, `useRuntime`/`useAllDirty` subscriptions, `Dialogs` overlay deadlocks, `ExportSheet` focus restore, Outline block rename, and `PageBlockEditor` live coordinates.
- **1,000-block performance & structural refactoring:** eliminated $O(N^2)$ traversals across core/layout/renderer (`H-31`), decomposed `main/library.ts`, `main/index.ts`, `styles.css`, `core/anchors.ts`, `layout.ts`, `actions.ts`, `Sidebar.tsx`, `Dialogs.tsx`, and `SettingsDialog.tsx`, and shared Page/Print/Preview fragment rendering (`R-01`–`R-08`).
- **Verify:** 198 unit files / 2,077 tests, e2e 16, recovery 14, UI 71/71 at concurrency 4 (368.5 s).

Known limitations remain in `docs/plan.md`.

## 0.1.3 — 19 November 2026

Fourth release. macOS (Apple silicon), local unsigned build.

- **Mixed-polarity code chrome:** when a code theme's polarity differs from the app theme (`Light+` in
  a dark app, `Dark+`/`Monokai` in a light app), the code fence row and copy chip follow the code
  theme's own surface and ink instead of the shell chrome. Same-polarity pairs and the theme picker
  are unchanged.
- **Palette reason:** the clipped Read-mode reason in the command palette exposes the full sentence
  as a tooltip on the reason span; row height, copy and disabled behaviour are unchanged.
- **Verify:** 184 unit files / 1,933 tests, e2e 16, recovery 14, UI 71/71 at concurrency 4.

Known limitations remain in `docs/plan.md`.

## 0.1.2 — 19 November 2026

Third release. macOS (Apple silicon), local unsigned build.

- **Long inline formulas:** a rendered `$…$` formula wider than the card grows the Page card to the
  available content width, never wraps, clips or shrinks the formula, and keeps Page Read/Edit and
  PDF parity. A formula wider than the page keeps the existing `content-too-wide` defect; a fitting
  formula and the 18/32/16 Page gaps are unchanged.
- **Arrow boundary:** plain ArrowUp/ArrowDown stay inside the block at the first/last visual line,
  even mid-word; a selected formula or block atom at the block end no longer moves to the next
  block. `⌘↑`/`⌘↓` still navigate blocks, `⌘←`/`⌘→` stay line start/end.
- **Page selection:** the selection ink inside Page Read/Edit is paper ink with an accent tint in both
  themes; the global selection is untouched.
- **Library:** the Library section header has the 28 px refresh button, wired to the existing
  `refreshLibrary()`; the menu Refresh stays.
- **Verify:** 184 unit files / 1,930 tests, e2e 16, recovery 14, UI 71/71 at concurrency 4.

Known limitations remain in `docs/plan.md`.

## 0.1.1 — 19 November 2026

Second release. macOS (Apple silicon), local unsigned build.

- **Anchors:** one resolution index over the core resolver; Continuous, Page and PDF agree on resolved,
  ambiguous, broken and idle anchors. Below-callout trunks start at +24 and a below card never sits
  left of the +38 lane.
- **Page vertical gaps:** three per-document settings in Page → Advanced — Child gap (18), Top-level
  gap (32), Callout gap (16), each 0–96, fixed under density, applied to Page and PDF. The horizontal
  parent → right-group corridor stays a fixed 18 px.
- **Tables:** cells carry inline marks and formulas through GFM paste and typed conversion (bold,
  italic, strike, inline code, inline math, hard break); Copy as Markdown writes them back. The
  classic selection bubble formats inside a cell; the table management bar is fixed to the bottom
  edge with its 13 management actions.
- **Editing:** typing `#` on a heading shows the marker and changes the level; Backspace lowers it to
  a paragraph. `$` on a selection wraps an inline formula; `$` on a selected formula unwraps it.
- **Paste:** HTML from a rendered Markdown/LaTeX source restores formulas instead of dropping `$`.
- **Verify:** 183 unit files / 1,909 tests, e2e 16, recovery 14, UI 71/71 at concurrency 4.

Known limitations remain in `docs/plan.md`: long inline-formula card width and the arrow-boundary
rule are deferred.

## 0.1.0 — 18 November 2026

First release. macOS (Apple silicon), local unsigned build.

- Documents made of content blocks connected by arrows, with branches anchored to a word, formula term, code
  token or image region; shared children are references.
- Two layouts — **Continuous** (writing canvas) and **Page** (exact A4 pages), each with **Edit** and **Read**
  modes; Page Edit is an opt-in single-block overlay.
- Structured content: rich text, headings, lists, code blocks with syntax colours, tables, images with assets,
  LaTeX, highlights in four tones.
- Find across the note (canvas bar and sidebar), with word-level highlighting in both layouts.
- Page chrome, manual page breaks, density 60–120 %, page size/orientation/margins, four code themes.
- PDF export of the Page layout with real text, preflight, job progress/cancel and produced-PDF checks.
- Recursive vault library: folders, note packages and Markdown guest files, move/trash, recents, document
  health, unused-image cleanup to the OS Trash.
- Command palette, native menus, a single keyboard catalogue, undo/redo across text and structure.

Known limitations are listed in `docs/plan.md` (empty-child card, 1,000-block long frame, mixed-polarity code
chrome, rich-cell move reconciliation, a second undo entry on some Page Edit commits).
