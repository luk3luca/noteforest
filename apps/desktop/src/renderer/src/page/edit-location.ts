/**
 * Locate the block being edited in the latest page model.
 *
 * The overlay must never hold the fragment coordinates captured when the user
 * clicked: a commit, another tab's edit, or a settings change can re-paginate
 * the document while the overlay is open, and the block can move to another
 * page or another box on the same page. The session keeps the block id (and the
 * page the user clicked); the box is derived from the current pages on every
 * render, so a pending revision opens at the settled coordinates.
 */

import type { DerivedPage, PageFragment } from '@noteforest/layout';

export interface PageEditLocation {
  /** 1-based page that currently holds the located fragment. */
  pageNumber: number;
  fragment: PageFragment;
}

function clampPage(page: number, pageCount: number): number {
  if (!Number.isFinite(page)) return 1;
  return Math.min(pageCount, Math.max(1, Math.round(page)));
}

/**
 * Prefer the fragment on the page the user opened; when re-pagination moved the
 * block, follow its first fragment to the page that holds it now.
 */
export function locatePageEditFragment(
  pages: readonly DerivedPage[],
  blockId: string,
  preferredPage: number,
): PageEditLocation | null {
  if (pages.length === 0) return null;
  const preferred = clampPage(preferredPage, pages.length);
  const direct = pages[preferred - 1]?.fragments.find(
    (fragment) => fragment.blockId === blockId,
  );
  if (direct !== undefined) return { pageNumber: preferred, fragment: direct };
  for (let index = 0; index < pages.length; index += 1) {
    const fragment = pages[index]?.fragments.find((item) => item.blockId === blockId);
    if (fragment !== undefined) return { pageNumber: index + 1, fragment };
  }
  return null;
}
