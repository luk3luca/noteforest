/**
 * Whole-anchor highlight decision (M-18).
 *
 * A formula node carries every anchor ID bound to it, whole-formula and
 * formula-term alike (`addAnchorId` on the atomic node). The whole-formula
 * highlight must therefore be decided from the selected anchor:
 *
 * - selecting the whole formula highlights the node, even when one of its term
 *   anchors is listed on the same node;
 * - selecting one term keeps only the term geometry highlighted;
 * - any other selection (or none) leaves the node plain.
 */

export function wholeAnchorHighlighted(
  selectedAnchorId: string | null,
  markIds: readonly string[],
  termIds: ReadonlySet<string>,
): boolean {
  if (selectedAnchorId === null) return false;
  if (termIds.has(selectedAnchorId)) return false;
  return markIds.includes(selectedAnchorId);
}
