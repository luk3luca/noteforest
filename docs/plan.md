# Plan

No batch is committed. The product owner picks the next one from the lists below.

## Candidates

**Small, known fixes** (details in Known issues):

- Wide-table card expansion: needed in Continuous (where wide tables stay capped at standard card width); in Page, wide tables already expand and may relax too aggressively (needs a cap; to be designed together with `Page width fill`).

**v2 input, useful:**

- **Page width fill.** A post-placement pass, Page first: place the tree as today, then grow cards
  only into width that is already unused, and never force a wrap. Children and grandchildren first;
  a lone top-level may take the whole sheet, half or three quarters, content-driven; proportions
  follow text amount. It is a pre-pagination phase, so the page count may change; measure the
  showcase and the PDF gate before and after.
- Markdown export.
- Drag files in the Library tree (today the Move dialog is the only path).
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
2. **A rich-cell package that moves is not reconciled.** The Library shows it as unreadable, but it
   takes the corrupt-row shape, so moving it does not update recents. No file the app produces
   reaches this state.
3. **`⇧Esc` inside the Page Edit overlay is inert.** `Esc` and `⌘⏎` commit; `Esc` from the page
   closes the find. Recorded so nobody restores a second chord.
4. **Fit page is enabled and inert outside Page** (D6, command surface). Keep or hide it in
   Continuous is a UX call.
5. **Wide-table card expansion in Continuous & Page cap:** card expansion works for long
   formulas/code (`inlineFormulaWidth` / `mathBlock` / code), whereas in Continuous wide tables stay
   capped at the standard card width; in Page, wide tables already expand and may relax too
   aggressively.

## Open decisions

- **Manual break on a block the layout cannot honour:** warning (current preflight) or blocking
  error. Future UX; no code blocker.
- **Manual-break feedback in Continuous:** the block-menu item and the `Breaks` section already
  cover it; confirm and close.
- **Code palette:** closed by B2. Dark+ (5.00) and Light+ (4.59) pass per polarity; Monokai and One
  Light stay selectable and labelled.
