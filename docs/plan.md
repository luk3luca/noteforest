# Plan

No batch is committed. The product owner picks the next one from the lists below.

## Candidates

**Small, known fixes** (details in Known issues):

(None open.)

**v2 input, useful:**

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

## Open decisions

- **Manual break on a block the layout cannot honour:** warning (current preflight) or blocking
  error. Future UX; no code blocker.
- **Manual-break feedback in Continuous:** the block-menu item and the `Breaks` section already
  cover it; confirm and close.
- **Code palette:** closed by B2. Dark+ (5.00) and Light+ (4.59) pass per polarity; Monokai and One
  Light stay selectable and labelled.
