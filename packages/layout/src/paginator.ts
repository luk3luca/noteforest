import { branchAnchorQuote, contentBlockTitle, primaryParentMap } from './document.js';
import type {
  ChapterLayout,
  ContinuousLayout,
  ContinuationIn,
  ContinuationOut,
  DerivedPage,
  LayoutBlock,
  LayoutDefect,
  NoteDocument,
  PageFragment,
  PaginatedDocument,
} from './types.js';

const EPSILON = 0.25;

interface PageOptions {
  manualBreakBeforeBlockIds?: string[];
}

interface FragmentWithPage {
  fragment: PageFragment;
  page: DerivedPage;
}

interface ActiveBlock {
  values: number[];
  index: number;
}

interface HeapEntry {
  value: number;
  blockId: string;
  index: number;
}

/**
 * Small binary heap over route values. The break sweep needs one min-heap for
 * expired internal candidates and one max-heap for the farthest live candidate,
 * so a chapter validates in `O((B + P) log B)` instead of rescanning every
 * block for every page.
 */
class ValueHeap {
  private readonly items: HeapEntry[] = [];

  constructor(private readonly min: boolean) {}

  get size(): number {
    return this.items.length;
  }

  peek(): HeapEntry | undefined {
    return this.items[0];
  }

  push(entry: HeapEntry): void {
    this.items.push(entry);
    let index = this.items.length - 1;
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (!this.before(this.items[index]!, this.items[parent]!)) break;
      [this.items[index], this.items[parent]] = [this.items[parent]!, this.items[index]!];
      index = parent;
    }
  }

  pop(): HeapEntry | undefined {
    const first = this.items[0];
    const last = this.items.pop();
    if (first === undefined || last === undefined) return first;
    if (this.items.length === 0) return first;
    this.items[0] = last;
    let index = 0;
    for (;;) {
      const left = index * 2 + 1;
      const right = left + 1;
      let best = index;
      if (left < this.items.length && this.before(this.items[left]!, this.items[best]!)) {
        best = left;
      }
      if (right < this.items.length && this.before(this.items[right]!, this.items[best]!)) {
        best = right;
      }
      if (best === index) break;
      [this.items[index], this.items[best]] = [this.items[best]!, this.items[index]!];
      index = best;
    }
    return first;
  }

  private before(left: HeapEntry, right: HeapEntry): boolean {
    if (left.value !== right.value) {
      return this.min ? left.value < right.value : left.value > right.value;
    }
    return left.blockId < right.blockId;
  }
}

function chapterBlocks(layout: ContinuousLayout, chapter: ChapterLayout): LayoutBlock[] {
  return layout.blocks
    .filter((block) => block.chapterId === chapter.id)
    .sort((a, b) => (a.y !== b.y ? a.y - b.y : a.x - b.x));
}

/**
 * Every y where a page could end: block outer edges, safe internal segment
 * boundaries, and the chapter bottom. Coordinates are rounded to 0.001 px so
 * repeated measurement noise cannot create duplicate points.
 */
function candidatePoints(blocks: LayoutBlock[], chapterHeight: number): number[] {
  const keys = new Set<number>();
  const add = (y: number): void => {
    if (y < -EPSILON) return;
    keys.add(Math.round(y * 1000) / 1000);
  };
  for (const block of blocks) {
    add(block.y);
    add(block.y + block.height);
    for (const candidate of block.breakCandidates) {
      add(block.y + block.contentTop + candidate.y);
    }
  }
  add(chapterHeight);
  return [...keys].sort((a, b) => a - b);
}

/**
 * Precompute every valid page break for one chapter.
 *
 * A break at `y` is valid when no block strictly spans `y` without a safe
 * internal candidate within `EPSILON` of it. The sweep keeps the set of
 * spanning blocks and each block's next internal candidate, so each candidate
 * and each block edge is visited a bounded number of times. The previous
 * per-page `points.find` also required an exact-enough point and rejected valid
 * breaks when a block edge sat within 0.25 px before an internal boundary.
 */
function validBreakPoints(blocks: readonly LayoutBlock[], points: readonly number[]): number[] {
  if (blocks.length === 0) return [...points];
  const candidates = new Map<string, number[]>();
  for (const block of blocks) {
    const values = block.breakCandidates
      .map((candidate) => block.y + block.contentTop + candidate.y)
      .sort((a, b) => a - b);
    candidates.set(block.blockId, values);
  }
  const starts = [...blocks].sort((a, b) => a.y - b.y);
  const ends = [...blocks].sort(
    (a, b) => a.y + a.height - (b.y + b.height),
  );
  const active = new Map<string, ActiveBlock>();
  const withoutCandidate = new Set<string>();
  const expiry = new ValueHeap(true);
  const farthest = new ValueHeap(false);

  const refresh = (blockId: string, y: number): void => {
    const state = active.get(blockId);
    if (state === undefined) return;
    while (state.index < state.values.length && state.values[state.index]! < y - EPSILON) {
      state.index += 1;
    }
    if (state.index >= state.values.length) {
      withoutCandidate.add(blockId);
      return;
    }
    withoutCandidate.delete(blockId);
    const entry: HeapEntry = { value: state.values[state.index]!, blockId, index: state.index };
    expiry.push(entry);
    farthest.push(entry);
  };

  const result: number[] = [];
  let startIndex = 0;
  let endIndex = 0;
  for (const y of points) {
    while (startIndex < starts.length && starts[startIndex]!.y + EPSILON < y) {
      const block = starts[startIndex]!;
      active.set(block.blockId, { values: candidates.get(block.blockId) ?? [], index: 0 });
      refresh(block.blockId, y);
      startIndex += 1;
    }
    while (
      endIndex < ends.length &&
      ends[endIndex]!.y + ends[endIndex]!.height - EPSILON <= y
    ) {
      const blockId = ends[endIndex]!.blockId;
      active.delete(blockId);
      withoutCandidate.delete(blockId);
      endIndex += 1;
    }
    while (expiry.size > 0 && expiry.peek()!.value < y - EPSILON) {
      const entry = expiry.pop()!;
      const state = active.get(entry.blockId);
      if (state !== undefined && state.index === entry.index) refresh(entry.blockId, y);
    }
    while (farthest.size > 0) {
      const top = farthest.peek()!;
      const state = active.get(top.blockId);
      if (state !== undefined && state.index === top.index) break;
      farthest.pop();
    }
    const farthestValue = farthest.peek()?.value;
    if (
      withoutCandidate.size === 0 &&
      (farthestValue === undefined || farthestValue <= y + EPSILON)
    ) {
      result.push(y);
    }
  }
  return result;
}

/** True when a valid break candidate sits within `EPSILON` of `y`. */
function validPointNear(points: readonly number[], y: number): boolean {
  let low = 0;
  let high = points.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const value = points[middle]!;
    if (value < y - EPSILON) low = middle + 1;
    else if (value > y + EPSILON) high = middle - 1;
    else return true;
  }
  return false;
}

/** First index at or after `from` whose value is greater than `value`. */
function firstGreaterThan(points: readonly number[], value: number, from: number): number {
  let low = from;
  let high = points.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (points[middle]! <= value) low = middle + 1;
    else high = middle;
  }
  return low;
}

function contentBetween(yStart: number, yEnd: number, blocks: LayoutBlock[]): boolean {
  return blocks.some(
    (block) => block.y < yEnd - EPSILON && block.y + block.height > yStart + EPSILON,
  );
}

/**
 * The lowest top edge of a block that still has content at or below `yStart`.
 * Used to skip an inter-block gap instead of emitting a blank page whose
 * `fragments` list is empty.
 */
function nextContentTop(yStart: number, blocks: readonly LayoutBlock[]): number | null {
  let lowest = Number.POSITIVE_INFINITY;
  for (const block of blocks) {
    if (block.y + block.height <= yStart + EPSILON) continue;
    if (block.y < lowest) lowest = block.y;
  }
  return lowest === Number.POSITIVE_INFINITY ? null : lowest;
}

function segmentStartAt(block: LayoutBlock, y: number): number | null {
  for (const candidate of block.breakCandidates) {
    const absolute = block.y + block.contentTop + candidate.y;
    if (Math.abs(absolute - y) < EPSILON) return candidate.segmentIndex;
  }
  return null;
}

function firstSegmentAtOrAfter(block: LayoutBlock, y: number): number {
  for (const segment of block.measurement.segments) {
    const absolute = block.y + block.contentTop + segment.y;
    if (absolute >= y - EPSILON) return segment.index;
  }
  return Math.max(0, block.measurement.segments.length - 1);
}

function tableRowTooTall(block: LayoutBlock, contentHeight: number): boolean {
  return block.measurement.segments.some(
    (segment) => segment.kind === 'table-row' && segment.height > contentHeight + EPSILON,
  );
}

function defectKey(defect: LayoutDefect): string {
  return `${defect.code}\u0000${defect.blockId ?? ''}\u0000${defect.pageNumber ?? ''}\u0000${defect.message}`;
}

export function paginate(
  layout: ContinuousLayout,
  document: NoteDocument,
  options: PageOptions = {},
): PaginatedDocument {
  const pages: DerivedPage[] = [];
  const defects: LayoutDefect[] = [...layout.defects];
  const defectKeys = new Set(defects.map(defectKey));
  const manualBreakWarnings: LayoutDefect[] = [];
  const contentHeight = layout.geometry.contentHeightPx;
  const hints = new Set(options.manualBreakBeforeBlockIds ?? []);
  const parentBranches = primaryParentMap(document);

  const addDefect = (defect: LayoutDefect): boolean => {
    const key = defectKey(defect);
    if (defectKeys.has(key)) return false;
    defectKeys.add(key);
    defects.push(defect);
    return true;
  };
  const addWarning = (defect: LayoutDefect): void => {
    if (addDefect(defect)) manualBreakWarnings.push(defect);
  };

  // Preflight: table rows taller than the page content area are defects, never cuts.
  for (const block of layout.blocks) {
    for (const segment of block.measurement.segments) {
      if (segment.kind === 'table-row' && segment.height > contentHeight + EPSILON) {
        addDefect({
          code: 'too-tall-row',
          severity: 'blocking',
          message: `Table row ${segment.index + 1} in block ${block.blockId} is ${Math.round(segment.height)} px tall; the page content area is ${Math.round(contentHeight)} px. The row is atomic and is not cut.`,
          blockId: block.blockId,
          chapterId: block.chapterId,
          blocksExport: true,
        });
      }
    }
  }

  // Unknown hints are a document-level mistake: report each one exactly once,
  // not once per chapter.
  const unknownHints = new Set<string>();
  for (const blockId of hints) {
    if (layout.blockById[blockId]) continue;
    unknownHints.add(blockId);
    addWarning({
      code: 'impossible-hint',
      severity: 'warning',
      message: `Manual break hint names unknown block ${blockId}; it is ignored.`,
      blockId,
      blocksExport: false,
    });
  }

  for (const chapter of layout.chapters) {
    const blocks = chapterBlocks(layout, chapter);
    if (blocks.length === 0 || chapter.height <= EPSILON) continue;
    const points = candidatePoints(blocks, chapter.height);
    const validPoints = validBreakPoints(blocks, points);

    // Resolve this chapter's manual hints once against the precomputed break set.
    const validHints: number[] = [];
    const validHintIds = new Set<string>();
    for (const block of blocks) {
      if (!hints.has(block.blockId) || unknownHints.has(block.blockId)) continue;
      if (block.y <= EPSILON) continue;
      if (!validPointNear(validPoints, block.y)) {
        addWarning({
          code: 'impossible-hint',
          severity: 'warning',
          message: `Manual break hint before block ${block.blockId} cannot be honored without cutting another block; it is ignored.`,
          blockId: block.blockId,
          chapterId: chapter.id,
          blocksExport: false,
        });
        continue;
      }
      validHints.push(block.y);
      validHintIds.add(block.blockId);
    }
    validHints.sort((a, b) => a - b);

    let yStart = 0;
    let pageIndex = 0;
    let lowerIndex = 0;
    while (yStart < chapter.height - EPSILON) {
      if (pageIndex > 10000) {
        addDefect({
          code: 'internal',
          severity: 'blocking',
          message: `Pagination of chapter ${chapter.id} did not converge.`,
          chapterId: chapter.id,
          blocksExport: true,
        });
        break;
      }
      // C-04: after a page ends inside an inter-block gap, advance to the next
      // block's top. On page 0 of a chapter, keep yStart = 0 so the reserved
      // chapter title band stays at the top of the first page.
      if (pageIndex > 0) {
        const contentTop = nextContentTop(yStart, blocks);
        if (contentTop !== null && contentTop > yStart + EPSILON) yStart = contentTop;
      }

      const limit = yStart + contentHeight;
      // On page 0, never break at or before the first block's top (e.g. right
      // after the reserved chapter title band), or page 0 would have zero blocks.
      const firstBlockTop = pageIndex === 0 ? nextContentTop(yStart, blocks) : null;
      const breakFloor =
        firstBlockTop !== null && firstBlockTop > yStart + EPSILON ? firstBlockTop : yStart;
      while (lowerIndex < validPoints.length && validPoints[lowerIndex]! <= breakFloor + EPSILON) {
        lowerIndex += 1;
      }
      const upperIndex = firstGreaterThan(validPoints, limit + EPSILON, lowerIndex);
      let naturalEnd: number;
      let overflow = false;
      if (upperIndex > lowerIndex) {
        naturalEnd = validPoints[upperIndex - 1]!;
      } else {
        naturalEnd = validPoints[upperIndex] ?? chapter.height;
        overflow = naturalEnd > limit + EPSILON;
      }

      let pageEnd = naturalEnd;
      // C-04: walk past hints that would start an empty page instead of
      // stopping at the first `.find()` match and dropping later hints.
      for (const hint of validHints) {
        if (hint <= yStart + EPSILON) continue;
        if (hint > pageEnd + EPSILON) break;
        if (Math.abs(hint - pageEnd) < EPSILON) break;
        if (!contentBetween(yStart, hint, blocks)) continue;
        pageEnd = hint;
        overflow = pageEnd > limit + EPSILON;
        break;
      }

      if (pageEnd <= yStart + EPSILON) {
        addDefect({
          code: 'internal',
          severity: 'blocking',
          message: `Pagination stalled at chapter ${chapter.id}, y=${Math.round(yStart)}.`,
          chapterId: chapter.id,
          blocksExport: true,
        });
        break;
      }
      if (pageEnd > limit + EPSILON) {
        const culprits = blocks.filter(
          (block) =>
            block.y < pageEnd - EPSILON &&
            block.y + block.height > limit + EPSILON &&
            (block.y + block.height > yStart + EPSILON),
        );
        const culprit = culprits[0];
        if (culprit) {
          const tooTall = tableRowTooTall(culprit, contentHeight);
          if (tooTall && defects.some((defect) => defect.code === 'too-tall-row' && defect.blockId === culprit.blockId)) {
            // The preflight pass already reported this atomic row; do not duplicate it.
          } else addDefect({
            code: tooTall ? 'too-tall-row' : 'no-safe-break',
            severity: 'blocking',
            message: tooTall
              ? `Block ${culprit.blockId} contains a table row taller than the page content area; the row is atomic, so page ${pages.length + 1} overflows. Export is blocked.`
              : `Block ${culprit.blockId} has no safe break inside page ${pages.length + 1}'s content height (${Math.round(contentHeight)} px). It overflows by ${Math.round(pageEnd - limit)} px rather than being cut. Export is blocked.`,
            blockId: culprit.blockId,
            chapterId: chapter.id,
            pageNumber: pages.length + 1,
            blocksExport: true,
          });
        } else {
          addDefect({
            code: 'no-safe-break',
            severity: 'blocking',
            message: `Chapter ${chapter.id} page ${pages.length + 1} overflows its content area without a safe break.`,
            chapterId: chapter.id,
            pageNumber: pages.length + 1,
            blocksExport: true,
          });
        }
      }

      const fragments: PageFragment[] = [];
      for (const block of blocks) {
        const blockBottom = block.y + block.height;
        if (block.y >= pageEnd - EPSILON || blockBottom <= yStart + EPSILON) continue;
        const sourceTop = Math.max(block.y, yStart);
        const sourceBottom = Math.min(blockBottom, pageEnd);
        const isFirst = sourceTop <= block.y + EPSILON;
        const isLast = sourceBottom >= blockBottom - EPSILON;
        const segmentCount = block.measurement.segments.length;
        let startSegment = 0;
        let endSegment = segmentCount;
        if (!isFirst && segmentCount > 0) {
          const candidate = segmentStartAt(block, yStart);
          if (candidate === null) {
            addDefect({
              code: 'internal',
              severity: 'blocking',
              message: `Page ${pages.length + 1} starts inside block ${block.blockId} but not at a safe segment boundary.`,
              blockId: block.blockId,
              chapterId: chapter.id,
              pageNumber: pages.length + 1,
              blocksExport: true,
            });
            startSegment = firstSegmentAtOrAfter(block, yStart);
          } else {
            startSegment = candidate;
          }
        }
        if (!isLast && segmentCount > 0) {
          const candidate = segmentStartAt(block, pageEnd);
          if (candidate === null) {
            addDefect({
              code: 'internal',
              severity: 'blocking',
              message: `Page ${pages.length + 1} ends inside block ${block.blockId} but not at a safe segment boundary.`,
              blockId: block.blockId,
              chapterId: chapter.id,
              pageNumber: pages.length + 1,
              blocksExport: true,
            });
            endSegment = segmentCount;
          } else {
            endSegment = candidate;
          }
        }
        const pageY = sourceTop - yStart;
        const fragment: PageFragment = {
          blockId: block.blockId,
          chapterId: block.chapterId,
          role: block.role,
          depth: block.depth,
          source: {
            x: block.x,
            y: sourceTop,
            width: block.width,
            height: sourceBottom - sourceTop,
          },
          page: {
            x: block.x,
            y: pageY,
            width: block.width,
            height: sourceBottom - sourceTop,
          },
          startSegment,
          endSegment,
          isFirst,
          isLast,
          isPageStart: pageY <= EPSILON,
          continuesToPage: null,
          continuedFromPage: null,
        };
        fragments.push(fragment);
      }

      fragments.sort((a, b) => {
        if (Math.abs(a.page.y - b.page.y) > 0.5) return a.page.y - b.page.y;
        if (Math.abs(a.page.x - b.page.x) > 0.5) return a.page.x - b.page.x;
        if (a.depth !== b.depth) return a.depth - b.depth;
        return a.blockId < b.blockId ? -1 : a.blockId > b.blockId ? 1 : 0;
      });

      const page: DerivedPage = {
        pageNumber: pages.length + 1,
        chapterId: chapter.id,
        chapterIndex: chapter.index,
        chapterTitle: chapter.title,
        yStart,
        yEnd: pageEnd,
        isChapterStart: yStart <= EPSILON,
        fragments,
        continuationOut: [],
        continuationIn: [],
        overflow,
      };
      pages.push(page);
      yStart = pageEnd;
      pageIndex += 1;
    }

    // Any valid hint that never became a page start was not honored.
    for (const blockId of validHintIds) {
      const block = layout.blockById[blockId];
      if (!block || block.y <= EPSILON) continue;
      const honored = pages.some(
        (page) =>
          page.chapterId === chapter.id && Math.abs(page.yStart - block.y) < EPSILON,
      );
      if (!honored) {
        addWarning({
          code: 'impossible-hint',
          severity: 'warning',
          message: `Manual break hint before block ${blockId} was not honored by the final pagination; no empty page was created.`,
          blockId,
          chapterId: chapter.id,
          blocksExport: false,
        });
      }
    }
  }

  // Link continuations after page numbers exist.
  const byBlock = new Map<string, FragmentWithPage[]>();
  for (const page of pages) {
    for (const fragment of page.fragments) {
      const list = byBlock.get(fragment.blockId) ?? [];
      list.push({ fragment, page });
      byBlock.set(fragment.blockId, list);
    }
  }

  for (const [blockId, list] of byBlock) {
    list.sort((a, b) => a.page.pageNumber - b.page.pageNumber);
    for (let index = 0; index < list.length - 1; index += 1) {
      const current = list[index]!;
      const next = list[index + 1]!;
      if (current.fragment.isLast || next.fragment.isFirst) {
        addDefect({
          code: 'internal',
          severity: 'blocking',
          message: `Continuation chain for block ${blockId} is inconsistent between pages ${current.page.pageNumber} and ${next.page.pageNumber}.`,
          blockId,
          pageNumber: current.page.pageNumber,
          blocksExport: true,
        });
      }
      current.fragment.continuesToPage = next.page.pageNumber;
      next.fragment.continuedFromPage = current.page.pageNumber;
      const out: ContinuationOut = {
        blockId,
        fromPage: current.page.pageNumber,
        toPage: next.page.pageNumber,
        startSegment: current.fragment.startSegment,
        endSegment: current.fragment.endSegment,
      };
      current.page.continuationOut.push(out);

      const block = layout.blockById[blockId];
      const documentBlock = document.blocks[blockId];
      const parentId = block?.parentBlockId ?? null;
      const parent = parentId ? document.blocks[parentId] : undefined;
      const primary = parentBranches.get(blockId);
      const anchorQuote = primary ? branchAnchorQuote(document, primary) : null;
      const incoming: ContinuationIn = {
        blockId,
        fromPage: current.page.pageNumber,
        toPage: next.page.pageNumber,
        startSegment: next.fragment.startSegment,
        endSegment: next.fragment.endSegment,
        ghostParent: {
          parentBlockId: parentId,
          parentLabel: parent ? contentBlockTitle(parent) : block ? chapterTitleFor(layout, block.chapterId) : 'Document',
          blockLabel: contentBlockTitle(documentBlock),
          anchorQuote,
        },
      };
      next.page.continuationIn.push(incoming);
    }
  }

  return {
    pages,
    pageCount: pages.length,
    defects,
    manualBreakWarnings,
  };
}

function chapterTitleFor(layout: ContinuousLayout, chapterId: string): string {
  return layout.chapters.find((chapter) => chapter.id === chapterId)?.title ?? 'Document';
}

export function pageHasBlockingDefect(document: PaginatedDocument): boolean {
  return document.defects.some((defect) => defect.blocksExport);
}

/** Defects that block export and get a visible page badge. */
export function blockingDefects(defects: readonly LayoutDefect[]): LayoutDefect[] {
  return defects.filter((defect) => defect.blocksExport);
}

/**
 * The blocking defects that apply to one derived page. Shared by Page Read and
 * print so the page badge and the fragment badge cannot disagree.
 */
export function pageBlockingDefects(
  defects: readonly LayoutDefect[],
  page: DerivedPage,
): LayoutDefect[] {
  const fragmentIds = new Set(page.fragments.map((fragment) => fragment.blockId));
  return blockingDefects(defects).filter((defect) => {
    if (defect.pageNumber !== undefined && defect.pageNumber === page.pageNumber) return true;
    if (defect.blockId !== undefined && fragmentIds.has(defect.blockId)) return true;
    if (defect.pageNumber === undefined && defect.blockId === undefined) {
      return defect.chapterId === undefined || defect.chapterId === page.chapterId;
    }
    return false;
  });
}

export function continuationMarkersForPage(page: DerivedPage): {
  continuesOnPage: number | null;
  continuedFromPage: number | null;
} {
  const continuesOnPage = page.continuationOut[0]?.toPage ?? null;
  const continuedFromPage = page.continuationIn[0]?.fromPage ?? null;
  return { continuesOnPage, continuedFromPage };
}
