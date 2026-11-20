/**
 * Legacy R2c finite-space page compaction, extracted from `layout.ts`.
 *
 * This is a lab oracle only (`pagePacking: 'compaction'`), not a preset. The
 * production-owner tree model uses the beside/stacked column paths instead.
 */
import type {
  AnchorAttachment,
  BlockMeasurement,
  BranchRecord,
  ContentBlock,
  LayoutBlock,
} from './types.js';
import {
  EPSILON,
  type CompactionColumn,
  type CompactionComponent,
  type LayoutBuilderHost,
  type PlacementContext,
} from './layout-internal.js';

/**
 * Legacy R2c finite-space compaction (lab oracle only; not a preset).
 *
 * The product-owner tree model (8 November 2026) uses the beside/stacked
 * column paths instead: siblings share one level column, never a row. This
 * row-fill policy remains for the density lab and old fixtures.
 *
 * The block card starts the current row. Anchored callouts (in anchor order)
 * and primary direct children (in branch order) are one ordered component
 * list. Components fill the row left-to-right at measured widths; when the
 * next component cannot fit, the row ends and the next row starts below the
 * tallest component of the previous row at one capped wrap indent from the
 * parent.
 *
 * Every component owns a column: its own subtree is laid out inside
 * `[x, x + allocation]`, so a wrapped descendant can never enter the next
 * sibling's column. Reference targets are not components; they stay at their
 * primary home and only draw edges.
 */
export function layoutCompactionComponents(
  host: LayoutBuilderHost,
  layoutBlock: LayoutBlock,
  chapterId: string,
  x: number,
  y: number,
  width: number,
  measurement: BlockMeasurement,
  anchored: readonly BranchRecord[],
  direct: readonly BranchRecord[],
  anchorAttachments: readonly AnchorAttachment[],
  context: PlacementContext,
): number {
  const components: CompactionComponent[] = [];
  for (const branch of anchored) {
    const target = host.document.blocks[branch.targetBlockId];
    if (!target) continue;
    const anchorId = branch.source.anchorId ?? null;
    const attachment = anchorId
      ? (anchorAttachments.find((candidate) => candidate.anchorId === anchorId) ?? null)
      : null;
    components.push({ branch, target, anchorId, attachment, isCallout: true });
  }
  for (const branch of direct) {
    const target = host.document.blocks[branch.targetBlockId];
    if (!target) continue;
    components.push({ branch, target, anchorId: null, attachment: null, isCallout: false });
  }

  // Compaction mixes both axes: the in-row item gap is the horizontal
  // parent → right-group corridor, while a row top is the vertical child gap.
  const horizontalGap = host.options.rightGroupGap;
  const verticalGap = host.options.siblingGap;
  const rightLimit = context.rightLimit;
  const firstRowX = x + width + horizontalGap;
  // The wrap origin must leave room for the widest component's readable card;
  // otherwise a later wide component would be forced into a zero-width column.
  const wrapMinCard = components.reduce(
    (widest, component) =>
      Math.max(widest, compactionRequiredCardWidth(host, component.target)),
    0,
  );
  const wrapX = compactionWrapX(host, x, context.columnOriginX, rightLimit, wrapMinCard);
  const cardBottom = y + measurement.cardHeight;
  let subtreeBottom = cardBottom;
  let rowTop = y;
  let firstRow = true;
  let index = 0;

  while (index < components.length) {
    const rowX = firstRow ? firstRowX : wrapX;
    const available = Math.max(0, rightLimit - rowX);

    // Collect the still-unplaced components from the pointer. Already placed
    // duplicate primaries are skipped with the historical warning.
    const pending: CompactionComponent[] = [];
    for (let cursor = index; cursor < components.length; cursor += 1) {
      const component = components[cursor]!;
      if (host.visited.has(component.target.id)) {
        host.noteDuplicatePrimary(
          component.isCallout ? 'Anchored' : 'Primary',
          component.branch,
          component.target,
          chapterId,
        );
        continue;
      }
      pending.push(component);
    }
    if (pending.length === 0) break;

    // A full-width parent card leaves no usable side column. Wrap below the
    // parent instead of forcing a zero-width component; this is the
    // "component does not fit -> lower row" fallback, not a defect.
    if (firstRow) {
      const firstMin = compactionRequiredCardWidth(host, pending[0]!.target);
      if (firstRowX > rightLimit - EPSILON || available < firstMin - EPSILON) {
        firstRow = false;
        rowTop = cardBottom + verticalGap;
        continue;
      }
    }

    const columns = planCompactionRow(host, pending, available);
    if (columns.length === 0) {
      // Defensive: never loop forever or overlap. A zero-width column makes
      // the normal layout path report a blocking defect for the component.
      columns.push({ component: pending[0]!, allocation: available });
    }

    let itemX = rowX;
    let rowBottom = firstRow ? cardBottom : rowTop;
    let consumed = 0;
    for (const column of columns) {
      const { component } = column;
      consumed += 1;
      if (host.visited.has(component.target.id)) {
        host.noteDuplicatePrimary(
          component.isCallout ? 'Anchored' : 'Primary',
          component.branch,
          component.target,
          chapterId,
        );
        continue;
      }
      const placed = host.layoutBlock(component.target, chapterId, itemX, rowTop, {
        chapterId,
        role: component.isCallout ? 'callout' : 'child',
        placement: firstRow ? 'right' : 'below',
        parentBlockId: layoutBlock.blockId,
        anchorId: component.anchorId,
        depth: context.depth + 1,
        rightLimit: itemX + column.allocation,
        wrapFloor: context.wrapFloor,
        wrapFloorY: context.wrapFloorY,
        columnOriginX: itemX,
        incomingAnchor: component.attachment,
      });
      layoutBlock.childIds.push(component.target.id);
      rowBottom = Math.max(rowBottom, placed.subtreeBottom);
      itemX += column.allocation + horizontalGap;
    }

    subtreeBottom = Math.max(subtreeBottom, rowBottom);
    rowTop = rowBottom + verticalGap;
    firstRow = false;
    // Advance past the consumed components. Any skipped duplicate before the
    // next pending component is re-reported (deduplicated) on the next pass.
    if (consumed >= pending.length) {
      index = components.length;
    } else {
      index = components.indexOf(pending[consumed]!);
    }
  }

  return subtreeBottom;
}

/**
 * Choose one row's component prefix and distribute the available width.
 *
 * - If every remaining component fits at its preferred subtree width, use it.
 * - Otherwise take the largest prefix whose readable minimum columns fit and
 *   grow those columns proportionally toward their preferred widths.
 * - A first component that cannot fit is still returned with the full
 *   available width, so the normal layout path reports the defect.
 */
export function planCompactionRow(
  host: LayoutBuilderHost,
  components: readonly CompactionComponent[],
  available: number,
): CompactionColumn[] {
  if (components.length === 0) return [];
  const gap = host.options.rightGroupGap;
  const minWidths = components.map((component) =>
    compactionMinColumnWidth(host, component.target, available),
  );
  const prefWidths = components.map((component) =>
    preferredSubtreeWidth(host, component.target.id, available),
  );
  const allPref =
    prefWidths.reduce((total, value) => total + value, 0) + gap * (components.length - 1);
  if (allPref <= available + EPSILON) {
    return components.map((component, index) => ({
      component,
      allocation: Math.max(minWidths[index]!, prefWidths[index]!),
    }));
  }

  let count = 0;
  let used = 0;
  for (let cursor = 0; cursor < components.length; cursor += 1) {
    const next = used + minWidths[cursor]! + (cursor === 0 ? 0 : gap);
    if (next > available + EPSILON) break;
    used = next;
    count = cursor + 1;
  }
  if (count === 0) count = 1;

  const prefix = components.slice(0, count);
  const mins = minWidths.slice(0, count);
  const prefs = prefWidths.slice(0, count);
  const usedMin = mins.reduce((total, value) => total + value, 0) + gap * (count - 1);
  const extra = Math.max(0, available - usedMin);
  const diffs = prefs.map((pref, index) => Math.max(0, pref - mins[index]!));
  const totalDiff = diffs.reduce((total, value) => total + value, 0);
  return prefix.map((component, index) => {
    const min = mins[index]!;
    const pref = Math.max(min, prefs[index]!);
    const allocation =
      totalDiff > 0 ? Math.min(pref, min + (extra * diffs[index]!) / totalDiff) : min;
    return { component, allocation };
  });
}

/** Readable card width a component needs before it can be squeezed. */
function compactionRequiredCardWidth(host: LayoutBuilderHost, target: ContentBlock): number {
  const chrome = 2 * (host.options.cardPadding + host.options.cardBorder);
  const measurement = host.measure(target, { kind: 'min-content' });
  const minContent = Math.max(host.options.minContentWidth, measurement.minContentWidth);
  return minContent + chrome;
}

/** Readable minimum card width for a component at the available width. */
function compactionMinCardWidth(
  host: LayoutBuilderHost,
  target: ContentBlock,
  available: number,
): number {
  const chrome = 2 * (host.options.cardPadding + host.options.cardBorder);
  if (available <= chrome + EPSILON) return Math.max(0, available);
  return Math.min(available, compactionRequiredCardWidth(host, target));
}

/**
 * Readable minimum column for a component. The widest min-card anywhere in
 * the subtree must fit after the deepest allowed indent, so a column can
 * always fall back to wrapping without clipping a descendant.
 */
function compactionMinColumnWidth(
  host: LayoutBuilderHost,
  target: ContentBlock,
  available: number,
): number {
  const card = compactionMinCardWidth(host, target, available);
  if (!hasPrimaryComponents(host, target.id)) return card;
  const widest = subtreeMinCardWidth(host, target.id, available);
  return Math.min(
    available,
    Math.max(card, widest) + Math.min(host.options.wrapIndent, host.options.maxWrapIndent),
  );
}

/** Widest readable min card anywhere in this primary subtree. */
function subtreeMinCardWidth(host: LayoutBuilderHost, blockId: string, available: number): number {
  const key = `${blockId}:${available.toFixed(2)}`;
  const cached = host.subtreeMinCardCache.get(key);
  if (cached !== undefined) return cached;
  const block = host.document.blocks[blockId];
  if (!block) return 0;
  if (host.subtreeMinCardStack.has(blockId)) {
    return compactionMinCardWidth(host, block, available);
  }
  host.subtreeMinCardStack.add(blockId);
  let widest = compactionMinCardWidth(host, block, available);
  for (const branch of host.childrenMap.get(blockId) ?? []) {
    const target = host.document.blocks[branch.targetBlockId];
    if (!target) continue;
    widest = Math.max(widest, subtreeMinCardWidth(host, target.id, available));
  }
  host.subtreeMinCardStack.delete(blockId);
  host.subtreeMinCardCache.set(key, widest);
  return widest;
}

/**
 * Left origin for a wrapped compaction row. One wrap indent from the block,
 * capped at the owning column's max indent; if that leaves less than a
 * readable card, move left within the column instead of clipping.
 */
function compactionWrapX(
  host: LayoutBuilderHost,
  blockX: number,
  columnOriginX: number,
  rightLimit: number,
  minCard: number,
): number {
  const indent = Math.max(
    columnOriginX,
    Math.min(
      blockX + host.options.wrapIndent,
      columnOriginX + Math.min(host.options.wrapIndent, host.options.maxWrapIndent),
    ),
  );
  const maxStart = Math.max(columnOriginX, rightLimit - minCard);
  return Math.min(indent, maxStart);
}

function hasPrimaryComponents(host: LayoutBuilderHost, blockId: string): boolean {
  return (host.childrenMap.get(blockId) ?? []).some(
    (branch) => host.document.blocks[branch.targetBlockId] !== undefined,
  );
}

/**
 * Preferred subtree width: the card plus its own component row(s), bounded by
 * the available width. This is the width a component would take if it had a
 * row to itself; row packing shrinks it toward `compactionMinColumnWidth`.
 */
function preferredSubtreeWidth(host: LayoutBuilderHost, blockId: string, available: number): number {
  if (available <= EPSILON) return 0;
  const key = `${blockId}:${available.toFixed(2)}`;
  const cached = host.preferredWidthCache.get(key);
  if (cached !== undefined) return cached;
  const block = host.document.blocks[blockId];
  if (!block) return 0;
  if (host.preferredWidthStack.has(blockId)) return 0;
  host.preferredWidthStack.add(blockId);
  const box = host.resolveBlockBox(block, available);
  let width = box.width;
  const branches = host.childrenMap.get(blockId) ?? [];
  if (branches.length > 0 && available > box.width + host.options.rightGroupGap) {
    const remaining = available - box.width - host.options.rightGroupGap;
    const widths: number[] = [];
    for (const branch of branches) {
      const target = host.document.blocks[branch.targetBlockId];
      if (!target) continue;
      widths.push(preferredSubtreeWidth(host, target.id, remaining));
    }
    if (widths.length > 0) {
      width = Math.min(
        available,
        box.width +
          host.options.rightGroupGap +
          packPreferredRows(widths, remaining, host.options.rightGroupGap),
      );
    }
  }
  // A component may never advertise less than a column in which its own
  // descendants can still be wrapped at a readable width.
  width = Math.max(width, compactionMinColumnWidth(host, block, available));
  host.preferredWidthStack.delete(blockId);
  host.preferredWidthCache.set(key, width);
  return width;
}

/** Greedy preferred-width row packing; returns the widest row. */
function packPreferredRows(widths: readonly number[], available: number, gap: number): number {
  let rowWidth = 0;
  let maxRow = 0;
  for (const raw of widths) {
    const width = Math.min(raw, available);
    if (rowWidth > 0 && rowWidth + gap + width > available + EPSILON) {
      maxRow = Math.max(maxRow, rowWidth);
      rowWidth = width;
    } else {
      rowWidth += (rowWidth > 0 ? gap : 0) + width;
    }
  }
  return Math.max(maxRow, rowWidth);
}
