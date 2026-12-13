/**
 * Shared Page fragment box and defect badge (R-07).
 *
 * One owner for the `nf-page-fragment` box, its `nf-page-fragment-card`, and
 * the `nf-page-defect-badge`. Page Read/Edit and the print compositor render
 * the same measured fragment box, card HTML, role/depth/continuation data
 * attributes, and defect chip; only surface-specific extras (interactivity, the
 * anchor dot, the print-only class/attribute) are supplied by the caller.
 *
 * This component is pure markup: it never reads the document, measures, or
 * paginates. The canonical block content HTML is assembled by the caller and
 * injected into the card, exactly as `segments.ts` produces it.
 */

import type { CSSProperties, HTMLAttributes } from 'react';
import type { LayoutDefect, PageFragment } from '@noteforest/layout';

/** The shared defect chip (Page, print, and sheet-level). */
export function DefectBadge({
  defects,
  label = 'Layout defect',
}: {
  defects: readonly LayoutDefect[];
  label?: string;
}): JSX.Element {
  const title = defects.map((defect) => defect.message).join('\n');
  return (
    <span className="nf-page-badge nf-page-defect-badge" title={title} data-page-defect="true">
      {label}
    </span>
  );
}

export interface PageFragmentBoxProps extends HTMLAttributes<HTMLDivElement> {
  fragment: PageFragment;
  pageNumber: number;
  /** Defects scoped to this fragment; a non-empty list renders the defect badge. */
  blocking: readonly LayoutDefect[];
  /** Extra root class(es), e.g. "nf-print-fragment". */
  className?: string;
  /**
   * Extra root attributes applied in both the present and missing states,
   * e.g. `{ "data-print-fragment": "true" }`.
   */
  attributes?: Record<string, string | undefined>;
  /** Card inner HTML (label + segments); ignored when `missing`. */
  html?: string;
  /** Render the missing-block fallback instead of the card. */
  missing?: boolean;
  /** Page Read anchor-warning flag; sets `data-fragment-anchor-warning`. */
  anchorWarning?: boolean;
  /** Optional semantic block accent color (`blue` | `green` | `amber` | `rose` | `purple`). */
  blockAccent?: string | null;
}

/**
 * The measured fragment box shared by Page Read/Edit and the print compositor.
 *
 * Structural attributes (`data-fragment-*`, the box style, the card, and the
 * defect badge) are owned here so the two surfaces cannot drift. Surface-only
 * props — role/aria, event handlers, `data-selected`/`data-find-current`, and
 * the anchor dot (`children`) — are passed through `...rest` and rendered only
 * on the present box, matching the previous per-surface markup.
 */
export function PageFragmentBox({
  fragment,
  pageNumber,
  blocking,
  className,
  attributes,
  html,
  missing = false,
  anchorWarning = false,
  blockAccent = null,
  children,
  ...rest
}: PageFragmentBoxProps): JSX.Element {
  const style: CSSProperties = {
    left: fragment.page.x,
    top: fragment.page.y,
    width: fragment.page.width,
    height: fragment.page.height,
  };
  const rootClassName = [
    'nf-page-fragment',
    className,
    missing ? 'nf-page-fragment-missing' : undefined,
  ]
    .filter(Boolean)
    .join(' ');
  if (missing) {
    return (
      <div
        className={rootClassName}
        style={style}
        data-fragment-block={fragment.blockId}
        {...attributes}
      >
        Missing block content
      </div>
    );
  }
  return (
    <div
      className={rootClassName}
      style={style}
      data-fragment-block={fragment.blockId}
      data-fragment-role={fragment.role}
      data-fragment-depth={fragment.depth}
      data-fragment-page={pageNumber}
      data-fragment-start={fragment.startSegment}
      data-fragment-end={fragment.endSegment}
      data-fragment-first={fragment.isFirst ? '1' : '0'}
      data-fragment-last={fragment.isLast ? '1' : '0'}
      data-fragment-defect={blocking.length > 0 ? 'true' : undefined}
      data-fragment-anchor-warning={anchorWarning ? 'true' : undefined}
      {...attributes}
      {...rest}
    >
      <div
        className="nf-page-card nf-page-fragment-card"
        data-fragment-card="true"
        data-block-accent={blockAccent ?? undefined}
        dangerouslySetInnerHTML={{ __html: html ?? '' }}
      />
      {blocking.length > 0 ? <DefectBadge defects={blocking} label="Block defect" /> : null}
      {children}
    </div>
  );
}
