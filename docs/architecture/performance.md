# Performance budgets

How NoteForest measures editor performance, what the workload is, and which
numbers must not regress. The audit finding is `H-31` in
[`codebase-audit-2026-11.md`](codebase-audit-2026-11.md); the runnable gate is
`npm run test:perf`, and the reports are written to `artifacts/perf/`.

## Why 1,000 blocks, and why it is not enough

The old gate measured 1,000 identical paragraphs. That is a useful smoke test
but not a study note: it has no callout lanes, no formulas, no tables, no code,
no anchors and no reference edges, so it cannot see the costs those structures
add. The current workload is **1,000 mixed blocks** plus a **2,000-block
scaling run**:

- a 24-level deep chain (ancestor order, nested wrappers);
- four wide sibling groups (60 + 3 × 40 direct children: below-stack placement);
- 28 tables, 82 formulas, 74 code blocks, 93 callout lanes and 99 anchors;
- long paragraphs (about 1.2 KB), headings, lists and blockquotes;
- reference edges across the forest.

The seeded document has about 1,093 blocks because callout children are added
on top of the requested count. The 2,000 run reaches about 2,185 blocks.

One thousand is the **interactive budget**, not a hard product limit. A note
that size is already exceptional for the study-note use case; the point is to
keep it responsive and to prove the cost curve is near-linear. Two thousand is
the **scaling guard**: a 2× document must not cost 4× per block. Ten thousand
blocks is outside the tested envelope (v1 has no block virtualization).

## What is measured

| Metric | Why it matters |
|---|---|
| Seed → interactive | Writing/opening the package, validating, building the projection and mounting the editor. An end-to-end "open a large note" number, not a pure paint number. |
| Keystroke → paint (p95) | A real `x` in a paragraph, sampled across blocks: ProseMirror transaction, React node views, layout and paint. |
| Selection → paint (p95) | Pointerdown on a block card: selection state, edge active-path styling and paint. |
| Structural insert (average) | `Control+Enter`: one command, clone, validation, projection rebuild/insert and paint. |
| Collapse/expand (average) | `Meta+.`: node-attribute update, layout, edge routing and paint over the whole canvas. |
| Find-open keystroke (p95) | Typing in the editor while Find is open: match scan and decoration rebuild over the mounted buffer. |
| `measure` p95 | One `useBlockRects` pass; every card rect in content coordinates. |
| `edge` p95 | Routing the primary and reference edge overlay. |
| Full rebuild (max) | `benchmarkReflow` reversing chapter order: the worst structural rebuild path. |
| Scroll FPS | 90 programmatic scroll frames; catches long frames. |
| Page model ready | Switching to Page at this size (the shared paginator measures the document). |
| Print model | Building the Page PDF model from the same paginator (ADR-0002). |

The mixed measurements use a **visible** Electron window: `requestAnimationFrame` is
throttled in a hidden window and cannot time a paint. The test harness hides
windows by default, so the mixed performance tests explicitly opt out.

## Budgets (1,000 mixed blocks)

Absolute times are from this machine (Apple Silicon, dev build). The budget
column is deliberately loose; it catches a return to quadratic behaviour and
large regressions, not a few milliseconds of noise.

| Metric | Observed | Budget |
|---|---|---|
| Seed → interactive | ~2.5 s | < 6 s |
| Keystroke p95 | 55–70 ms | < 120 ms |
| Selection p95 | 30–75 ms | < 120 ms |
| Structural insert average | ~20 ms | < 200 ms |
| Collapse/expand average | ~75 ms | < 200 ms |
| Find-open keystroke p95 | 45–85 ms | < 120 ms |
| `measure` p95 | ~3 ms | < 20 ms |
| `edge` p95 | ~3 ms | < 12 ms |
| Full rebuild max | ~0.9 s | < 1.5 s |
| Page model ready | ~0.8 s | < 3 s |
| Print model | ~18 ms | < 1 s |
| Scroll | ~118 FPS | ≥ 30 FPS |

## Scaling guard (2,000 mixed blocks)

The 2,000 run asserts:

- blocks ≥ 1.8× the 1,000 run (fixture sanity);
- seed-to-interactive **per block** < 3× the 1,000 value;
- full-rebuild **per block** < 3× the 1,000 value;
- `measure` p95 < max(12 ms, 3× the 1,000 value);
- `edge` p95 < max(12 ms, 3× the 1,000 value + 2 ms);
- keystroke p95 < max(250 ms, 3× the 1,000 value).

A doubling of the document should stay close to 2× the absolute cost. The
per-block ratios leave room for the more complex content mix in the larger
seed; an O(N²) path would blow past them.

## What is not covered

- Large libraries and package scans (many notes, not one large note).
- PDF export of very long documents beyond the mixed seed (page count is
  reported, not budgeted).
- Image-heavy notes: the workload uses missing/absent assets, so image decode
  and asset loading are not part of these budgets.
- 10,000-block documents: no virtualization exists, and the tested envelope is
  2,000 blocks.

When a new surface adds a measured path, add a row here and a sample to the
report rather than only tightening a single number.
