/**
 * Pure helpers for Continuous block drag-and-drop:
 * - Edge auto-scroll velocity when dragging near (or beyond) any edge of the
 *   canvas scroll viewport.
 * - Compact label/badge text for the floating drag preview chip.
 */

export interface DragScrollRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface DragScrollOptions {
  /** Distance from each viewport edge (px) where auto-scroll begins. */
  edgePx?: number;
  /** Maximum scroll delta (px per animation frame) at or past the edge. */
  maxStepPx?: number;
}

export interface DragScrollVelocity {
  dx: number;
  dy: number;
}

function axisVelocity(
  pos: number,
  min: number,
  max: number,
  edgePx: number,
  maxStepPx: number,
): number {
  if (max - min <= 0 || edgePx <= 0 || maxStepPx <= 0) return 0;
  const distStart = pos - min;
  if (distStart < edgePx) {
    const t = Math.min(1, Math.max(0, (edgePx - distStart) / edgePx));
    return -Math.round(t * t * maxStepPx);
  }
  const distEnd = max - pos;
  if (distEnd < edgePx) {
    const t = Math.min(1, Math.max(0, (edgePx - distEnd) / edgePx));
    return Math.round(t * t * maxStepPx);
  }
  return 0;
}

/**
 * Compute horizontal and vertical scroll deltas (px/frame) when dragging a
 * block near the edges of the Continuous scroll container. Uses a quadratic
 * ramp so subtle near-edge positioning stays controllable while pushing to the
 * edge scrolls rapidly across large notes.
 */
export function computeDragScrollVelocity(
  pointer: { x: number; y: number },
  rect: DragScrollRect,
  options: DragScrollOptions = {},
): DragScrollVelocity {
  const edgePx = options.edgePx ?? 72;
  const maxStepPx = options.maxStepPx ?? 20;
  return {
    dx: axisVelocity(pointer.x, rect.left, rect.right, edgePx, maxStepPx),
    dy: axisVelocity(pointer.y, rect.top, rect.bottom, edgePx, maxStepPx),
  };
}

export interface DragGhostInfo {
  title: string;
  badge: string | null;
}

/**
 * Build a concise title + optional subtree badge for the floating block drag
 * preview chip.
 */
export function dragGhostLabel(rawText: string, descendantCount: number): DragGhostInfo {
  const firstLine =
    rawText
      .split(/\r?\n/)
      .map((line) => line.replace(/\s+/g, ' ').trim())
      .find((line) => line.length > 0) ?? '';
  const maxChars = 42;
  const title =
    firstLine.length === 0
      ? 'Empty block'
      : firstLine.length <= maxChars
        ? firstLine
        : `${firstLine.slice(0, maxChars - 1).trimEnd()}…`;
  const badge =
    descendantCount <= 0
      ? null
      : descendantCount === 1
        ? '+1 branch'
        : `+${descendantCount} branches`;
  return { title, badge };
}

export type BlockDropMode = 'before' | 'after' | 'child';

/**
 * Resolve which of the three direct drop zones (`before`, `after`, `child`)
 * the pointer targets on a hovered block card:
 * - Right ~30% (capped at 56 px): `child` (attach as child of target).
 * - Top half of remaining area: `before` (place immediately above target).
 * - Bottom half of remaining area: `after` (place immediately below target).
 */
export function resolveBlockDropMode(
  rect: DragScrollRect,
  pointer: { x: number; y: number },
  capabilities: { canDropBeside: boolean; canReparent: boolean },
): BlockDropMode | null {
  const width = rect.right - rect.left;
  const height = rect.bottom - rect.top;
  if (width <= 0 || height <= 0) return null;
  const childZoneWidth = Math.min(56, width * 0.3);
  if (
    capabilities.canReparent &&
    (!capabilities.canDropBeside || pointer.x >= rect.right - childZoneWidth)
  ) {
    return 'child';
  }
  if (capabilities.canDropBeside) {
    return pointer.y >= rect.top + height / 2 ? 'after' : 'before';
  }
  return null;
}
