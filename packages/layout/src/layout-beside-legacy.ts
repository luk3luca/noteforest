/**
 * Legacy R2b beside-callout lane planning, extracted from `layout.ts`.
 *
 * This is the pre-A/B2 callout-mode regression path (`calloutModes: false`), not
 * the production A/B2 path. It stays an engine constant set, not a Page design
 * token, so the explicit `calloutModes: false` oracle keeps its exact geometry.
 */
import { PAGE_EDGE_STYLE } from './edge-style.js';
import type { AnchorAttachment, BranchRecord, ContentBlock } from './types.js';
import { EPSILON, type BesideCallout, type LayoutBuilderHost } from './layout-internal.js';

/**
 * Legacy R2b beside-lane readability floor (pre-A/B2 callout modes).
 *
 * The production Page path uses the resolved `PageTheme.minContentWidth`
 * through the A/B2 callout modes. This smaller historical floor survives only
 * for the explicit `calloutModes: false` regression oracle, so it is an engine
 * constant, not a Page design token.
 */
const LEGACY_BESIDE_READABLE_WIDTH = 144;
/**
 * Legacy R2b fallback inset from the parent right edge for a callout warning
 * anchor. Kept as an engine constant for the same regression oracle; the
 * production path resolves a real anchor or the line start.
 */
const LEGACY_BESIDE_ANCHOR_INSET = 16;

/**
 * Plan the R2b beside callout lane without placing anything.
 *
 * This is the legacy `calloutModes: false` regression path, not the
 * production A/B2 callout-mode path. Its row origin is the resolved
 * `PageTheme.childIndent` (`LayoutOptions.childIndent`); only the historical
 * readability floor and warning-anchor inset stay as named engine constants.
 *
 * The left lane is the parent card's horizontal band. A callout keeps its
 * anchor-aligned x while that leaves the preferred minimum content width;
 * otherwise it clamps left to the parent content edge and keeps the
 * connector (spec OD-8). If even that lane cannot hold the callout's measured
 * min-content, the caller falls back to the stacked order for the block.
 */
export function planBesideCallouts(
  host: LayoutBuilderHost,
  anchored: readonly BranchRecord[],
  anchorAttachments: readonly AnchorAttachment[],
  x: number,
  width: number,
  chapterId: string,
): BesideCallout[] | null {
  const laneLeft = x + host.options.cardPadding + host.options.cardBorder;
  const laneRight = x + width;
  const chrome = 2 * (host.options.cardPadding + host.options.cardBorder);
  const preferredCardWidth = host.options.minContentWidth + chrome;
  const plan: BesideCallout[] = [];
  for (const branch of anchored) {
    const target = host.document.blocks[branch.targetBlockId];
    if (!target) continue;
    if (host.visited.has(target.id)) {
      host.noteDuplicatePrimary('Anchored', branch, target, chapterId);
      continue;
    }
    const anchorId = branch.source.anchorId ?? null;
    const attachment = anchorId
      ? (anchorAttachments.find((candidate) => candidate.anchorId === anchorId) ?? null)
      : null;
    const desiredX = Math.max(
      laneLeft,
      attachment?.calloutX ??
        attachment?.warningPoint?.x ??
        x + width - LEGACY_BESIDE_ANCHOR_INSET,
    );
    let calloutX = desiredX + preferredCardWidth <= laneRight + EPSILON
      ? desiredX
      : laneLeft;
    // A callout too close to the lane left cannot sit to the right of the
    // shared left trunk. Shift it to the row indent when the lane still
    // offers a readable card; otherwise keep the minimum stem from the
    // parent's left edge so a left entry never degenerates into a top entry.
    const stemLeft = laneLeft + host.options.childIndent;
    const shiftReadable = (left: number): boolean => {
      const available = laneRight - left;
      if (available - chrome < LEGACY_BESIDE_READABLE_WIDTH - EPSILON) return false;
      const shifted = host.resolveBlockBox(target, available);
      return !shifted.contentTooWide && !shifted.horizontalOverflow;
    };
    if (calloutX < stemLeft) {
      if (shiftReadable(stemLeft)) {
        calloutX = stemLeft;
      } else {
        const minimumStemLeft = Math.max(laneLeft, x + PAGE_EDGE_STYLE.stemMin);
        if (calloutX < minimumStemLeft && shiftReadable(minimumStemLeft)) {
          calloutX = minimumStemLeft;
        }
      }
    }
    const available = laneRight - calloutX;
    if (available <= chrome + EPSILON) return null;
    const box = host.resolveBlockBox(target, available);
    if (box.contentTooWide || box.horizontalOverflow) return null;
    plan.push({
      branch,
      target,
      x: calloutX,
      rightLimit: laneRight,
      anchorId,
      attachment,
    });
  }
  return plan.length > 0 ? plan : null;
}
