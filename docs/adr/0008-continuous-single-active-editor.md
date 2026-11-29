# ADR-0008 — Continuous single-active-editor architecture

- **Status:** Accepted (29 November 2026)
- **Decision owner:** Product owner
- **Related:** ADR-0002 (PDF), ADR-0007 (layouts and modes), `docs/spec.md`, `docs/ux.md`

## Context

The Continuous editor previously mounted a single monolithic ProseMirror document containing every
chapter and every block in the note. In large notes (hundreds of blocks, deep branch trees, many
KaTeX formulas, code blocks, and images), that architecture creates severe scaling bottlenecks:

1. Every block mounts a live TipTap `ReactNodeViewRenderer` (`BlockNodeView`), plus live
   `CodeBlockNodeView`, `FormulaNodeView`, and `ImageNodeView` instances across the entire note.
2. Every transaction or selection update runs ProseMirror decoration plugins (anchors, code
   highlighting, find highlights, placeholders) across the whole document tree.
3. Initial open and layout/mode switches pay the full DOM and React mount cost for off-screen
   subtrees.

At the same time, Page Edit (ADR-0007) already proved the single-active-editor pattern: inactive
blocks render as lightweight static DOM, and only the currently focused/editing block mounts a
live TipTap editor.

## Decision

Move Continuous from a monolithic multi-block ProseMirror document to a **React tree shell +
static inactive block bodies + single active TipTap editor + top-level subtree virtualization**:

1. **React tree shell:** Chapters, top-level block subtrees, and nested child blocks are rendered
   by React directly from the canonical document model (`Document` + `AnchorIndex`), rather than
   as ProseMirror wrapper nodes (`chapter`, `branchBlock`, `branchChildren`).
2. **Static inactive block bodies:** Inactive blocks render their `ContentNode` (`type: 'doc'`)
   through `StaticBlockContent` (`React.memo`), producing the exact `.nf-block-prose` DOM
   structure (paragraphs, headings, lists, blockquotes, tables, KaTeX formulas via the shared
   bounded cache, syntax-highlighted code blocks, cropped/anchored images, and find highlights)
   without ProseMirror state or node views.
3. **One active TipTap editor:** At most one TipTap/ProseMirror editor instance is mounted at a
   time on the currently active/editing block in Continuous Edit mode. Clicking or focusing a
   different block commits any pending edit, unmounts or moves the active editor, and mounts it
   on the newly active block. Read mode mounts zero TipTap editors.
4. **Top-level subtree virtualization:** Top-level block subtrees outside the viewport (plus an
   overscan buffer) are virtualized with estimated/measured heights so off-screen subtrees do not
   hold live DOM nodes.

### What stays unchanged

- **Canonical storage (`document.json`):** `schemaVersion` 2, `ContentNode`, chapters, blocks,
  edges, and anchors are untouched.
- **Core, layout, and PDF packages:** `packages/core`, `packages/layout`, and `packages/pdf` are
  unchanged.
- **Page view and PDF export:** `PageView`, `PageBlockEditor`, the shared paginator, and
  `printToPDF` remain unchanged.
- **Block-boundary UX rules:** One primary incoming edge per block, acyclic tree, adaptive
  content-driven geometry, anchor binding/fallback rules, and the Continuous | Page × Edit | Read
  axes (ADR-0007) remain unchanged.

## Consequences

Positive:

- Opening, scrolling, and typing in large notes scales with the visible viewport and the single
  active block rather than total document size.
- Continuous Read mode mounts zero ProseMirror instances.
- Shared pure rendering helpers (`katex-cache`, `highlightCodeLineHtml`, `findSearchUnits`) keep
  static and active block bodies visually identical.

Negative / new work:

- Cross-block navigation (arrow keys across block boundaries, `⌘F` scroll-to-match, anchor jump,
  focus/selection restoration) must coordinate with the virtualizer and the single active editor
  lifecycle.
- Static block bodies must preserve exact `.nf-block-prose` class names, data attributes, and
  interactive hooks (image region markers, links, find highlights) so CSS and user interactions
  remain seamless.

## Revisit triggers

- Multi-block text selection across block boundaries becomes a product requirement.
- Virtualization height estimation causes visible scroll jitter during keyboard navigation or
  find-in-note jumps that cannot be resolved with measured-height caching.
