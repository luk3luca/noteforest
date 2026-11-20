/**
 * Anchor geometry resolution, extracted from `layout.ts`.
 *
 * These helpers turn the document's semantic anchor states (from the session's
 * `AnchorResolutionView`) into the layout geometry a branch edge leaves from.
 * They never derive a state from rect counts or an occurrence hint; the state
 * always comes from the resolved view.
 */
import { compareBranches } from './document.js';
import type { AnchorAttachment, BranchRecord, ContentBlock, BlockMeasurement } from './types.js';
import type { IncomingAnchor, LayoutBuilderHost } from './layout-internal.js';

/**
 * Turn the document's semantic anchor states into layout geometry. The state
 * comes from the session's `AnchorResolutionView`; this function only picks the
 * measured rectangle(s) and the attach point. It never derives a state from
 * rect counts or an occurrence hint.
 */
export function resolveAnchors(
  host: LayoutBuilderHost,
  block: ContentBlock,
  measurement: BlockMeasurement,
  width: number,
  x: number,
  y: number,
  chapterId: string,
): AnchorAttachment[] {
  const attachments: AnchorAttachment[] = [];
  const contentLeft = x + host.options.cardPadding + host.options.cardBorder;
  const contentTop = y + measurement.contentTop;
  const contentRect = {
    x: contentLeft,
    y: contentTop,
    width: measurement.contentWidth,
    height: measurement.contentHeight,
  };
  const entries = host.anchorView?.byBlock[block.id] ?? [];
  /** Card lane for a range the measurement cannot locate (callout indent). */
  const laneX = x + host.options.calloutCardIndent;
  const laneTrunkX = x + host.options.calloutTrunkInset;
  for (const entry of entries) {
    // Idle anchors have no branch yet and block-missing anchors have no placed
    // block: neither gets an attachment, a defect or a dot.
    if (entry.state === 'idle' || entry.state === 'block-missing') continue;
    const rects = measurement.anchors
      .filter((anchor) => anchor.anchorId === entry.anchorId)
      .sort((a, b) => a.occurrence - b.occurrence);
    if (entry.state === 'resolved') {
      let rect = contentRect;
      let attachPoint = {
        x: contentRect.x + contentRect.width,
        y: contentRect.y + contentRect.height / 2,
      };
      let calloutX = contentRect.x;
      // Every callout placed below uses the callout trunk inset; the zero-rect
      // fallback also starts its edge there.
      const calloutTrunkInset = host.options.calloutTrunkInset;
      if (rects.length === 0) {
        // A selector-resolved range has no measured wrapper. Attach to the
        // whole block content box and record the fallback; the state stays
        // resolved and no dot is drawn (spec §8.7). The callout uses the
        // dedicated lane offset so it never touches the page border, and its
        // edge starts at the callout trunk inset.
        host.anchorGeometryFallbacks.push(entry.anchorId);
        calloutX = laneX;
        attachPoint = {
          x: laneTrunkX,
          y: contentTop + measurement.contentHeight / 2,
        };
      } else {
        // A resolved binding is contiguous by definition, so the union of its
        // measured wrappers is exactly the range's box. The attach point is
        // the right-centre of the range's last line.
        const left = Math.min(...rects.map((candidate) => candidate.x));
        const top = Math.min(...rects.map((candidate) => candidate.y));
        const right = Math.max(...rects.map((candidate) => candidate.x + candidate.width));
        const bottom = Math.max(...rects.map((candidate) => candidate.y + candidate.height));
        rect = {
          x: contentLeft + left,
          y: contentTop + top,
          width: right - left,
          height: bottom - top,
        };
        calloutX = rect.x;
        const last = rects[rects.length - 1] as (typeof rects)[number];
        attachPoint = {
          x: contentLeft + last.x + last.width,
          y: contentTop + last.y + last.height / 2,
        };
      }
      // The card never starts left of the callout lane: the below trunk sits
      // at +24 and the card at +38, so the stem stays visible even when the
      // measured range begins at the block's content left.
      calloutX = Math.max(calloutX, laneX);
      const attachment: AnchorAttachment = {
        anchorId: entry.anchorId,
        blockId: block.id,
        state: 'resolved',
        rect,
        calloutX,
        calloutTrunkInset,
        attachPoint,
        warningPoint: null,
      };
      attachments.push(attachment);
      host.anchors.push(attachment);
      continue;
    }
    // A broken/ambiguous anchor is a dot at the block's top-right, but its
    // callout card keeps the measured lane it would have had while the
    // binding still resolved. A range with no measured rect uses the callout
    // indent so the card cannot touch the page border.
    const warningPoint = {
      // The dot sits on the placed (possibly clamped) card, never on the
      // unclamped measurement width.
      x: x + width - 16,
      y: y + Math.max(8, measurement.contentTop / 2),
    };
    const hasRects = rects.length > 0;
    const attachment: AnchorAttachment = {
      anchorId: entry.anchorId,
      blockId: block.id,
      state: entry.state,
      rect: null,
      // A warning card keeps the measured lane when it is already right of
      // the callout lane, but never starts left of it: the below trunk at
      // +24 would otherwise pass behind the card.
      calloutX: hasRects
        ? Math.max(contentLeft + Math.min(...rects.map((candidate) => candidate.x)), laneX)
        : laneX,
      calloutTrunkInset: host.options.calloutTrunkInset,
      attachPoint: null,
      warningPoint,
    };
    attachments.push(attachment);
    host.anchors.push(attachment);
    if (entry.state === 'broken') {
      host.addDefect({
        code: 'broken-anchor',
        severity: 'warning',
        message: `Anchor ${entry.anchorId} on block ${block.id} could not be resolved; its branch still exports once, marked at a fallback point.`,
        blockId: block.id,
        chapterId,
        blocksExport: false,
      });
    } else {
      host.addDefect({
        code: 'ambiguous-anchor',
        severity: 'warning',
        message: `Anchor ${entry.anchorId} on block ${block.id} matches multiple spans and needs explicit repair; the branch still exports once from a warning point.`,
        blockId: block.id,
        chapterId,
        blocksExport: false,
      });
    }
  }
  return attachments;
}

export function resolveIncomingAnchor(attachment: AnchorAttachment | null): IncomingAnchor {
  if (!attachment) return { anchorId: null, state: 'none', rect: null, warningPoint: null };
  return {
    anchorId: attachment.anchorId,
    state: attachment.state,
    rect: attachment.rect,
    warningPoint: attachment.warningPoint,
  };
}

export function compareAnchoredBranches(
  a: BranchRecord,
  b: BranchRecord,
  parentAnchors: AnchorAttachment[],
): number {
  const ao = anchorSortKey(a, parentAnchors);
  const bo = anchorSortKey(b, parentAnchors);
  if (ao.y !== bo.y) return ao.y - bo.y;
  if (ao.x !== bo.x) return ao.x - bo.x;
  return compareBranches(a, b);
}

function anchorSortKey(
  branch: BranchRecord,
  parentAnchors: AnchorAttachment[],
): { x: number; y: number } {
  const anchorId = branch.source.anchorId;
  const attachment = anchorId
    ? parentAnchors.find((candidate) => candidate.anchorId === anchorId)
    : undefined;
  if (attachment?.rect) return { x: attachment.rect.x, y: attachment.rect.y };
  return { x: Number.MAX_SAFE_INTEGER, y: Number.MAX_SAFE_INTEGER };
}
