# Plan

No batch is committed. The product owner picks the next one from the lists below.

## Candidates

**Small, known fixes** (details in Known issues):

- Wide-table card expansion: works for long formulas/code, not for wide tables (in Continuous or
  Page, where wide tables stay capped at the standard card width instead of relaxing wider).
- Structural `⌘Z` after adding a sibling via `+` on the bottom edge selects the parent instead of
  the originating sibling (level -1 instead of level 0).
- `⌘Z` after typing in a new child block (`A` edited → `B` → add child `B1` → type in `B1` →
  `⌘Z` twice) undoes the text edit in `A` instead of deleting the empty child `B1`.

**v2 input, useful:**

- **Page width fill.** A post-placement pass, Page first: place the tree as today, then grow cards
  only into width that is already unused, and never force a wrap. Children and grandchildren first;
  a lone top-level may take the whole sheet, half or three quarters, content-driven; proportions
  follow text amount. It is a pre-pagination phase, so the page count may change; measure the
  showcase and the PDF gate before and after.
- Image crop editor and region re-pick.
- Math symbol/template palette.
- Markdown export.
- Drag a block onto another to indent/outdent (today drag only reorders).
- Drag files in the Library tree (today the Move dialog is the only path).
- Find & replace, in the sidebar Search only.
- Library-wide content search (only a name filter exists today).
- Multi-select blocks for bulk indent, move and delete.
- Export range (chapter or page range).
- Performance in large libraries (the editor's 1,000-block budget and 2,000-block scaling guard live in
  `docs/architecture/performance.md`).

**Deferred:**

- Agent command surface: no server and no tokens, but structured commands (a command file/inbox in
  the library, a CLI, or MCP-over-stdio) so an agent can build a forest itself. Needs an ADR and
  four answers first: operation schema, atomicity, live-lock behavior, delete policy. Nothing is
  built before them.
- iPad + Apple Pencil and in-app ink annotations. The renderer is Electron and there is no sync
  service; the cheap path for study is the existing PDF handoff.

## Known issues

1. **1,000-block scroll p95 33.4 ms.** One long frame when the mount window advances. Acceptable.
3. **A rich-cell package that moves is not reconciled.** The Library shows it as unreadable, but it
   takes the corrupt-row shape, so moving it does not update recents. No file the app produces
   reaches this state.
4. **A Page Edit commit can add a second structural undo entry** when the continuous editor's buffer
   is dirty with a normalization. The honest fix is to fold the normalization into the same entry.
4. **`⇧Esc` inside the Page Edit overlay is inert.** `Esc` and `⌘⏎` commit; `Esc` from the page
   closes the find. Recorded so nobody restores a second chord.
5. **Fit page is enabled and inert outside Page** (D6, command surface). Keep or hide it in
   Continuous is a UX call.
6. **Wide-table card expansion does not apply to wide tables:** card expansion works for long
   formulas/code (`inlineFormulaWidth` / `mathBlock` / code), whereas wide tables stay capped at
   the standard card width instead of relaxing wider in Page (and Continuous).
7. **Structural `⌘Z` after adding a sibling selects the parent instead of the originating sibling:**
   when clicking `+` on the bottom edge of a sibling block to add another sibling and pressing `⌘Z`,
   the new sibling is deleted but selection jumps to the parent instead of returning to the
   originating sibling.
8. **`⌘Z` after typing in a new child block undoes an earlier block's text instead of deleting the
   new block:** edit block `A`, move to `B`, add child `B1`, type in `B1`, then press `⌘Z` twice —
   the first `⌘Z` undoes the text in `B1`, and the second `⌘Z` undoes the earlier text edit in `A`
   instead of popping the structural creation of `B1`.

## Open decisions

- **Manual break on a block the layout cannot honour:** warning (current preflight) or blocking
  error. Future UX; no code blocker.
- **Manual-break feedback in Continuous:** the block-menu item and the `Breaks` section already
  cover it; confirm and close.
- **Code palette:** closed by B2. Dark+ (5.00) and Light+ (4.59) pass per polarity; Monokai and One
  Light stay selectable and labelled.
