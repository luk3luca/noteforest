import {
  branchAnchorQuote,
  compareBranches,
  primaryChildrenMap,
  primaryParentMap,
  validateDocument,
} from './document.js';
import { clamp } from './geometry.js';
import { PAGE_EDGE_STYLE } from './edge-style.js';
import type {
  AnchorAttachment,
  AnchorResolutionView,
  BlockMeasurement,
  BranchRecord,
  BreakCandidate,
  ChapterLayout,
  ContentBlock,
  ContentNode,
  ContinuousLayout,
  EdgeLayout,
  EdgePlacement,
  LayoutBlock,
  LayoutDefect,
  LayoutOptions,
  MeasurementMode,
  MeasurementPort,
  NoteDocument,
} from './types.js';
import { DEFAULT_LAYOUT_OPTIONS } from './types.js';
import type { PageGeometry, PageSetup } from './page-settings.js';
import { DEFAULT_PAGE_SETTINGS, pageGeometry } from './page-settings.js';
import {
  EPSILON,
  PAGE_CONTENT_LEFT,
  type CalloutEntry,
  type PageCalloutMode,
  type PlacementContext,
  type ResolvedBlockBox,
  type SubtreeColumn,
} from './layout-internal.js';
import {
  compareAnchoredBranches,
  resolveAnchors,
  resolveIncomingAnchor,
} from './anchor-resolution.js';
import { planBesideCallouts } from './layout-beside-legacy.js';
import { layoutCompactionComponents } from './layout-compaction.js';

const TEXT_WIDTH_FILL_RATIO = 0.65;
const TEXT_WIDTH_FILL_MULTIPLIER = 2.4;
const TABLE_BASE_WIDTH_RATIO = 0.45;
const TABLE_WIDTH_FILL_RATIO = 0.72;
const TABLE_FILL_WEIGHT_MULTIPLIER = 1.4;

interface LockedPlacement {
  readonly wrapAll: ReadonlyMap<string, boolean>;
  readonly calloutMode: ReadonlyMap<string, PageCalloutMode>;
}

function blockHasTable(node: ContentNode): boolean {
  if (node.type === 'table') return true;
  return (node.children ?? []).some(blockHasTable);
}

function blockHasImage(node: ContentNode): boolean {
  if (node.type === 'image') return true;
  return (node.children ?? []).some(blockHasImage);
}

class LayoutBuilder {
  readonly document: NoteDocument;
  readonly port: MeasurementPort;
  readonly options: LayoutOptions;
  readonly pageSetup: PageSetup;
  readonly geometry: PageGeometry;
  readonly chapterPositions = new Map<string, ChapterLayout>();
  readonly blocks: LayoutBlock[] = [];
  readonly blockById: Record<string, LayoutBlock> = {};
  readonly anchors: AnchorAttachment[] = [];
  readonly edges: EdgeLayout[] = [];
  readonly defects: LayoutDefect[] = [];
  /** Defect identity for deduplication, aligned with `defects`. */
  readonly defectKeys = new Set<string>();
  readonly childrenMap: Map<string, BranchRecord[]>;
  readonly measurementCache: Map<string, BlockMeasurement>;
  readonly placedRightLimit = new Map<string, number>();
  readonly widthOverrides: ReadonlyMap<string, number> | null;
  readonly lockedPlacement: LockedPlacement | null;
  readonly recordedWrapAll = new Map<string, boolean>();
  readonly recordedCalloutMode = new Map<string, PageCalloutMode>();
  /** Page-compaction preferred subtree widths, keyed by block + available width. */
  readonly preferredWidthCache = new Map<string, number>();
  readonly preferredWidthStack = new Set<string>();
  /** Page-compaction subtree min-card widths, keyed by block + available width. */
  readonly subtreeMinCardCache = new Map<string, number>();
  readonly subtreeMinCardStack = new Set<string>();
  /** R2i right-column budget per block + available width. */
  readonly subtreeColumnCache = new Map<string, SubtreeColumn>();
  readonly subtreeColumnStack = new Set<string>();
  readonly visited = new Set<string>();
  readonly stack = new Set<string>();
  /** Resolved anchors whose range had no measured rect (diagnostic only). */
  readonly anchorGeometryFallbacks: string[] = [];
  readonly anchorView: AnchorResolutionView | null;
  measurementCalls = 0;

  constructor(
    document: NoteDocument,
    port: MeasurementPort,
    options: LayoutOptions,
    pageSetup: PageSetup,
    anchorView: AnchorResolutionView | null = null,
    widthOverrides: ReadonlyMap<string, number> | null = null,
    sharedMeasurementCache?: Map<string, BlockMeasurement>,
    lockedPlacement: LockedPlacement | null = null,
  ) {
    this.document = document;
    this.port = port;
    this.options = options;
    this.pageSetup = pageSetup;
    this.anchorView = anchorView;
    this.widthOverrides = widthOverrides;
    this.lockedPlacement = lockedPlacement;
    this.measurementCache = sharedMeasurementCache ?? new Map<string, BlockMeasurement>();
    this.geometry = pageGeometry(pageSetup);
    this.childrenMap = primaryChildrenMap(document);
    for (const defect of validateDocument(document)) this.addDefect(defect);
  }

  addDefect(defect: LayoutDefect): void {
    const key = `${defect.code}\u0000${defect.blockId ?? ''}\u0000${defect.message}`;
    if (this.defectKeys.has(key)) return;
    this.defectKeys.add(key);
    this.defects.push(defect);
  }

  measure(block: ContentBlock, mode: MeasurementMode): BlockMeasurement {
    const key =
      mode.kind === 'fixed'
        ? `${block.id}:fixed:${mode.contentWidth.toFixed(3)}`
        : `${block.id}:${mode.kind}`;
    const cached = this.measurementCache.get(key);
    if (cached) return cached;
    this.measurementCalls += 1;
    const measured = this.port.measure(block, mode);
    this.measurementCache.set(key, measured);
    return measured;
  }

  run(): ContinuousLayout {
    for (const [chapterIndex, chapter] of this.document.chapters.entries()) {
      const chapterHeaderOffset =
        chapter.title.trim().length > 0 ? Math.max(0, this.options.chapterTitleHeight ?? 0) : 0;
      let cursorY = chapterHeaderOffset;
      for (const blockId of chapter.topLevelBlockIds) {
        const block = this.document.blocks[blockId];
        if (!block) continue;
        if (this.visited.has(blockId)) {
          this.addDefect({
            code: 'duplicate-primary',
            severity: 'warning',
            message: `Block ${blockId} appears more than once in the chapter tree; only the first placement is kept.`,
            blockId,
            chapterId: chapter.id,
            blocksExport: false,
          });
          continue;
        }
        const placed = this.layoutBlock(block, chapter.id, 0, cursorY, {
          chapterId: chapter.id,
          role: 'top-level',
          placement: 'below',
          parentBlockId: null,
          anchorId: null,
          depth: 0,
          rightLimit: this.geometry.contentWidthPx,
          wrapFloor: PAGE_CONTENT_LEFT,
          wrapFloorY: chapterHeaderOffset,
          columnOriginX: PAGE_CONTENT_LEFT,
        });
        cursorY = placed.subtreeBottom + this.options.chapterGap;
      }
      const height = Math.max(chapterHeaderOffset, cursorY - this.options.chapterGap);
      if (chapter.topLevelBlockIds.length === 0) {
        this.addDefect({
          code: 'empty-chapter',
          severity: 'warning',
          message: `Chapter ${chapter.id} has no top-level blocks; it is skipped to avoid a blank page.`,
          chapterId: chapter.id,
          blocksExport: false,
        });
      }
      this.chapterPositions.set(chapter.id, {
        id: chapter.id,
        title: chapter.title,
        index: chapterIndex,
        topLevelBlockIds: chapter.topLevelBlockIds,
        height,
      });
    }

    for (const blockId of Object.keys(this.document.blocks)) {
      if (!this.visited.has(blockId)) {
        this.addDefect({
          code: 'orphan-block',
          severity: 'warning',
          message: `Block ${blockId} was not reached from any chapter through primary edges.`,
          blockId,
          blocksExport: false,
        });
      }
    }

    if (
      this.widthOverrides === null &&
      this.options.pagePacking === 'beside' &&
      this.options.wrapPolicy === 'group-left-origin'
    ) {
      const overrides = this.computeWidthFillOverrides();
      if (overrides.size > 0) {
        const pass2 = new LayoutBuilder(
          this.document,
          this.port,
          this.options,
          this.pageSetup,
          this.anchorView,
          overrides,
          this.measurementCache,
          {
            wrapAll: this.recordedWrapAll,
            calloutMode: this.recordedCalloutMode,
          },
        );
        const result = pass2.run();
        return { ...result, measurementCalls: this.measurementCalls + result.measurementCalls };
      }
    }

    this.buildEdges();

    return {
      documentId: this.document.id,
      // Identity of the measured run, checked by the print model (M4c2 R1/R5).
      revision: this.document.revision,
      title: this.document.title,
      pageSetup: this.pageSetup,
      layoutOptions: this.options,
      geometry: this.geometry,
      chapters: [...this.chapterPositions.values()],
      blocks: this.blocks,
      blockById: this.blockById,
      anchors: this.anchors,
      edges: this.edges,
      defects: this.defects,
      anchorGeometryFallbacks: [...this.anchorGeometryFallbacks],
      measurementCalls: this.measurementCalls,
    };
  }

  /**
   * Resolve the card box for a block in a given available width. This is the
   * single width policy used both by placement and by the direct-child group
   * fit test, so a "fits right" decision cannot diverge from the layout result.
   */
  resolveBlockBox(
    block: ContentBlock,
    availableWidth: number,
    applyWidthFill = false,
  ): ResolvedBlockBox {
    const chrome = 2 * (this.options.cardPadding + this.options.cardBorder);
    const availableContent = Math.max(0, availableWidth - chrome);
    const maxMeasurement = this.measure(block, { kind: 'max-content' });
    const hasTable = blockHasTable(block.content);
    const tableBaseCap = Math.max(
      this.options.maxContentWidth,
      this.geometry.contentWidthPx * TABLE_BASE_WIDTH_RATIO - chrome,
    );
    // Text is capped at a readable measure. Unbreakable content (images, long
    // code lines, wide tables) may use the full page width before it becomes a
    // content-too-wide defect; wide tables start capped at `tableBaseCap` in
    // Pass 1 and relax up to `TABLE_WIDTH_FILL_RATIO` in Pass 2 only when row
    // slack permits.
    const unbreakable = maxMeasurement.minContentWidth > this.options.maxContentWidth;
    // A rendered inline formula never wraps or shrinks. Once it is wider than
    // the readable measure, grow the card to fit the formula (capped at the
    // available Page content width), matching the display-formula/wide-table
    // rule instead of stretching to the full page width. A formula wider than
    // that content box stays `content-too-wide` through the unbreakable
    // minimum below; no second overflow mode.
    const formulaGrowsCard =
      maxMeasurement.inlineFormulaWidth > this.options.maxContentWidth;
    const upscaledImageWidth = maxMeasurement.upscaledImageWidth ?? 0;
    const imageGrowsCard = upscaledImageWidth > this.options.maxContentWidth;
    const wanted = formulaGrowsCard
      ? Math.min(
          Math.max(maxMeasurement.contentWidth, maxMeasurement.inlineFormulaWidth),
          availableContent,
        )
      : unbreakable
        ? hasTable
          ? Math.min(
              Math.max(
                maxMeasurement.minContentWidth,
                Math.min(maxMeasurement.contentWidth, tableBaseCap),
              ),
              availableContent,
            )
          : Math.min(maxMeasurement.contentWidth, availableContent)
        : imageGrowsCard
          ? Math.min(
              Math.max(maxMeasurement.contentWidth, upscaledImageWidth),
              availableContent,
            )
          : Math.max(
              this.options.minContentWidth,
              Math.min(maxMeasurement.contentWidth, this.options.maxContentWidth),
            );
    const override =
      applyWidthFill && this.widthOverrides !== null
        ? this.widthOverrides.get(block.id)
        : undefined;
    const desiredContent = Math.min(
      availableContent,
      override === undefined ? wanted : Math.max(wanted, override),
    );
    const measurement = this.measure(block, { kind: 'fixed', contentWidth: desiredContent });
    const width = Math.min(availableWidth, measurement.cardWidth);
    const contentWidth = Math.max(0, width - chrome);
    return {
      width,
      contentWidth,
      chrome,
      availableContent,
      measurement,
      contentTooWide: measurement.minContentWidth > contentWidth + EPSILON,
      horizontalOverflow: width <= 0 || availableContent <= 0,
    };
  }

  /**
   * Post-placement Page width fill: redistribute unused row slack across each
   * horizontal parent -> right-child chain so tall parents (including tables)
   * and tall children share the available width without causing cascading wraps.
   */
  private computeWidthFillOverrides(): Map<string, number> {
    const overrides = new Map<string, number>();
    const chrome = 2 * (this.options.cardPadding + this.options.cardBorder);
    const textCap = Math.max(
      this.options.maxContentWidth,
      Math.min(
        this.geometry.contentWidthPx * TEXT_WIDTH_FILL_RATIO - chrome,
        this.options.maxContentWidth * TEXT_WIDTH_FILL_MULTIPLIER,
      ),
    );
    const tableCap = Math.max(
      this.options.maxContentWidth,
      this.geometry.contentWidthPx * TABLE_WIDTH_FILL_RATIO - chrome,
    );

    const maxRightCache = new Map<string, number>();
    const subtreeMaxRight = (blockId: string): number => {
      const cached = maxRightCache.get(blockId);
      if (cached !== undefined) return cached;
      const b = this.blockById[blockId];
      if (!b) return 0;
      let maxRight = b.x + b.width;
      for (const cid of b.childIds) {
        maxRight = Math.max(maxRight, subtreeMaxRight(cid));
      }
      maxRightCache.set(blockId, maxRight);
      return maxRight;
    };

    const wantExtra = (blockId: string, maxAvailableContent: number): number => {
      const b = this.blockById[blockId];
      const docBlock = this.document.blocks[blockId];
      if (!b || !docBlock) return 0;
      const hasTable = blockHasTable(docBlock.content);
      if (!hasTable && blockHasImage(docBlock.content)) return 0;
      const maxM = this.measure(docBlock, { kind: 'max-content' });
      if (maxM.contentWidth <= b.contentWidth + 1) return 0;
      const cap = hasTable ? tableCap : textCap;
      const target = Math.min(maxM.contentWidth, maxAvailableContent, cap);
      return Math.max(0, target - b.contentWidth);
    };

    const weightOf = (blockId: string): number => {
      const b = this.blockById[blockId];
      const docBlock = this.document.blocks[blockId];
      if (!b || !docBlock) return 1;
      const crampedTable =
        blockHasTable(docBlock.content) && b.contentWidth <= this.options.maxContentWidth + 10;
      return Math.max(1, b.height) * (crampedTable ? TABLE_FILL_WEIGHT_MULTIPLIER : 1);
    };

    const rightChainDemand = (
      blockId: string,
      slack: number,
    ): { want: number; weight: number } => {
      const b = this.blockById[blockId];
      if (!b || slack <= 1) return { want: 0, weight: 0 };
      const selfWant = wantExtra(blockId, b.contentWidth + slack);
      const selfWeight = selfWant > 1 ? weightOf(blockId) : 0;
      const rightChildren = b.childIds.filter(
        (cid) => this.blockById[cid]?.placement === 'right',
      );
      if (rightChildren.length === 0) {
        return { want: selfWant, weight: selfWeight };
      }
      let maxChildWant = 0;
      let maxChildWeight = 0;
      const remainingAfterSelf = Math.max(0, slack - selfWant);
      for (const cid of rightChildren) {
        const d = rightChainDemand(cid, slack);
        maxChildWant = Math.max(maxChildWant, d.want);
        maxChildWeight = Math.max(maxChildWeight, d.weight);
      }
      return {
        want: Math.min(slack, selfWant + Math.min(remainingAfterSelf, maxChildWant)),
        weight: Math.max(selfWeight, maxChildWeight),
      };
    };

    const seen = new Set<string>();
    const distribute = (blockId: string, inheritedShift: number): void => {
      if (seen.has(blockId)) return;
      seen.add(blockId);
      const b = this.blockById[blockId];
      if (!b) return;
      const rightLimit = this.placedRightLimit.get(blockId) ?? this.geometry.contentWidthPx;
      const hasRightCallout = b.childIds.some(
        (cid) => this.blockById[cid]?.role === 'callout' && this.blockById[cid]?.placement === 'right',
      );
      const rightChildren: string[] = [];
      const belowChildren: string[] = [];
      for (const cid of b.childIds) {
        if (this.blockById[cid]?.placement === 'right') rightChildren.push(cid);
        else belowChildren.push(cid);
      }

      if (rightChildren.length === 0) {
        if (!hasRightCallout) {
          const availableContent = Math.max(0, rightLimit - (b.x + inheritedShift) - chrome);
          const extra = wantExtra(blockId, availableContent);
          if (extra > 1) {
            overrides.set(blockId, b.contentWidth + extra);
          }
        }
        for (const cid of belowChildren) distribute(cid, inheritedShift);
        return;
      }

      const maxRight = Math.max(
        ...rightChildren.map((cid) => subtreeMaxRight(cid) + inheritedShift),
      );
      const rowSlack = Math.max(0, rightLimit - maxRight);
      let deltaSelf = 0;
      if (rowSlack > 1 && !hasRightCallout) {
        const selfWant = wantExtra(blockId, b.contentWidth + rowSlack);
        let rightWant = 0;
        let rightWeight = 0;
        for (const cid of rightChildren) {
          const d = rightChainDemand(cid, rowSlack);
          rightWant = Math.max(rightWant, d.want);
          if (d.want > 1) rightWeight += d.weight;
        }
        if (selfWant > 1) {
          if (rightWant <= 1) {
            deltaSelf = Math.min(selfWant, rowSlack);
          } else {
            const selfW = weightOf(blockId);
            const share = rowSlack * (selfW / (selfW + Math.max(1, rightWeight)));
            deltaSelf = Math.min(selfWant, share);
            if (rowSlack - deltaSelf > rightWant) {
              deltaSelf = Math.min(selfWant, rowSlack - rightWant);
            }
          }
          if (deltaSelf > 1) {
            overrides.set(blockId, b.contentWidth + deltaSelf);
          }
        }
      }
      for (const cid of rightChildren) distribute(cid, inheritedShift + deltaSelf);
      for (const cid of belowChildren) distribute(cid, inheritedShift);
    };

    for (const chapter of this.document.chapters) {
      for (const topId of chapter.topLevelBlockIds) {
        distribute(topId, 0);
      }
    }
    return overrides;
  }

  /**
   * The one per-level wrap indent shared by the wrapped-group origin and the
   * visible-stem guard. The child indent is a hard floor (it keeps the 12 px
   * trunk and its 14 px stem clear); `maxWrapIndent` is the cap, so both
   * callers cannot disagree about `min`/`max` order.
   */
  private effectiveWrapIndent(): number {
    return Math.max(
      this.options.childIndent,
      Math.min(this.options.maxWrapIndent, this.options.wrapIndent),
    );
  }

  /**
   * Left origin for a child group that wraps below its parent.
   *
   * Product-owner tree rule (8 November 2026): the group starts one wrap
   * indent from its own parent, not from a global page-left column. If that
   * origin would push the widest card past the right limit, shift the group
   * left just enough to fit. This keeps a wrapped grandchild under its own
   * parent subtree instead of jumping back to the page left.
   *
   * R2i: the per-level indent is the PageTheme `childIndent` token. It has to
   * leave room for the below trunk and its 12 px left stem, so the effective
   * indent is at least `wrapIndent` and at most `maxWrapIndent`.
   *
   * R2j1/corridor: the child indent is a hard floor. A density- or
   * custom-scaled `maxWrapIndent` below it (for example 21.6 px at 60%) must not
   * pull a wrapped child inside the 12 + 14 px artery.
   *
   * R2j1: a group whose max-content width nearly fills the page used to be
   * shifted to the content left, which put the below trunk exactly on the
   * child card's left edge: the horizontal arm had zero length and the
   * arrowhead disappeared. When the child cards are still readable at the
   * stem origin, reserve `trunkInset + stemMin`; the cards reflow narrower and
   * the arm keeps a visible 12 px left stem. If an unbreakable child cannot
   * fit there, the caller falls back to the old shift so a genuine width defect
   * stays explicit instead of being hidden by a forced overlap.
   */
  private wrapOriginX(
    parentX: number,
    rightLimit: number,
    groupWidth: number,
    wrapFloor: number,
    minimumStemOrigin = PAGE_CONTENT_LEFT,
  ): number {
    const indent = this.effectiveWrapIndent();
    const preferred = Math.max(parentX + indent, minimumStemOrigin);
    const maxStart = Math.max(PAGE_CONTENT_LEFT, rightLimit - groupWidth);
    const start = Math.max(minimumStemOrigin, maxStart);
    return Math.max(wrapFloor, Math.min(preferred, start));
  }

  /**
   * A capped wrap can move a child group left under an ancestor card that is
   * taller than its immediate parent. The group's x stays at the ADR origin;
   * the first child starts below any ancestor card that shares that horizontal
   * band, so the cap can never create an overlap.
   */
  private wrapKeepOutBottom(context: PlacementContext, wrapX: number): number {
    let bottom = 0;
    const seen = new Set<string>();
    let ancestorId = context.parentBlockId;
    while (ancestorId && !seen.has(ancestorId)) {
      seen.add(ancestorId);
      const ancestor = this.blockById[ancestorId];
      if (!ancestor) break;
      const sharesBand =
        ancestor.x + ancestor.width > wrapX + EPSILON &&
        ancestor.x < this.geometry.contentWidthPx - EPSILON;
      if (sharesBand) bottom = Math.max(bottom, ancestor.y + ancestor.height);
      ancestorId = ancestor.parentBlockId;
    }
    return bottom;
  }

  /**
   * Card-only fit test used by the lab wrap policies and as the base case of
   * the R2i subtree recursion.
   *
   * The same max-content/min-content/minContentWidth comparison used before
   * M4a, plus the ADR-0006 safety check: a child whose own placement would still
   * report `layout-overflow` is treated as not fitting. The check is local to
   * the card; descendants apply their own group rule.
   */
  private cardFitsAvailable(target: ContentBlock, available: number): boolean {
    const rightContent = Math.max(
      0,
      available - 2 * (this.options.cardPadding + this.options.cardBorder),
    );
    if (rightContent <= 0) return false;
    const childMax = this.measure(target, { kind: 'max-content' });
    const wantedChild = Math.max(
      this.options.minContentWidth,
      Math.min(childMax.contentWidth, this.options.maxContentWidth),
      childMax.upscaledImageWidth ?? 0,
    );
    const fitsBand =
      rightContent >= this.options.minContentWidth - EPSILON &&
      rightContent >= wantedChild - EPSILON &&
      rightContent >= childMax.minContentWidth - EPSILON;
    if (!fitsBand) return false;
    return !this.resolveBlockBox(target, available).horizontalOverflow;
  }

  private directChildFitsRight(
    target: ContentBlock,
    rightX: number,
    rightLimit: number,
  ): boolean {
    return this.cardFitsAvailable(target, Math.max(0, rightLimit - rightX));
  }

  /** Direct primary targets; anchored callouts own the below lane, not the right column. */
  private directTargets(blockId: string): ContentBlock[] {
    const targets: ContentBlock[] = [];
    for (const branch of this.childrenMap.get(blockId) ?? []) {
      if (branch.source.anchorId) continue;
      const target = this.document.blocks[branch.targetBlockId];
      if (target) targets.push(target);
    }
    return targets;
  }

  /**
   * R2i right-column budget for one block at `available` width.
   *
   * It is the same card box policy used by placement, so a "fits right"
   * decision cannot diverge from the layout result. A block contributes its
   * card plus the widest child column only when the whole child group fits to
   * the right recursively; otherwise the group would wrap below it and the
   * subtree contributes only its own card. `fits` is the strict recursive
   * answer the parent group decision needs: it is false when any level would
   * wrap below.
   *
   * Cached by block and available width. A primary cycle (invalid document)
   * is treated as not fitting; the placement pass still reports the cycle.
   */
  private subtreeColumn(target: ContentBlock, available: number): SubtreeColumn {
    if (available <= EPSILON) {
      return { cardWidth: 0, preferredWidth: 0, fits: false };
    }
    const key = `${target.id}:${available.toFixed(2)}`;
    const cached = this.subtreeColumnCache.get(key);
    if (cached) return cached;

    const box = this.resolveBlockBox(target, available);
    const cardWidth = Math.max(0, box.width);
    const cardFits = this.cardFitsAvailable(target, available);
    const children = this.directTargets(target.id);
    if (children.length === 0) {
      const column: SubtreeColumn = {
        cardWidth,
        preferredWidth: cardWidth,
        fits: cardFits,
      };
      this.subtreeColumnCache.set(key, column);
      return column;
    }

    const remaining = available - cardWidth - this.options.rightGroupGap;
    if (!cardFits || remaining <= EPSILON || this.subtreeColumnStack.has(target.id)) {
      const column: SubtreeColumn = {
        cardWidth,
        preferredWidth: cardWidth,
        fits: false,
      };
      this.subtreeColumnCache.set(key, column);
      return column;
    }

    this.subtreeColumnStack.add(target.id);
    let widestChild = 0;
    let childrenFit = true;
    for (const child of children) {
      const childColumn = this.subtreeColumn(child, remaining);
      widestChild = Math.max(widestChild, childColumn.preferredWidth);
      if (!childColumn.fits) childrenFit = false;
    }
    this.subtreeColumnStack.delete(target.id);

    const fits = childrenFit && widestChild <= remaining + EPSILON;
    const column: SubtreeColumn = {
      cardWidth,
      preferredWidth: fits
        ? cardWidth + this.options.rightGroupGap + widestChild
        : cardWidth,
      fits,
    };
    this.subtreeColumnCache.set(key, column);
    return column;
  }

  /** R2i: does the whole subtree stay right at this origin? */
  private subtreeFitsRight(target: ContentBlock, available: number): boolean {
    return this.subtreeColumn(target, available).fits;
  }

  /**
   * R2j: can a block card sit at a fixed offset without a blocking width
   * defect? Unlike `cardFitsAvailable`, this accepts a narrower reflowed card
   * as long as it keeps `minContentWidth` and its unbreakable min content. It
   * is the mode A/B2 readability gate, not a beside-column preference.
   */
  private fitsAtOffset(target: ContentBlock, available: number): boolean {
    if (available <= EPSILON) return false;
    const chrome = 2 * (this.options.cardPadding + this.options.cardBorder);
    const content = available - chrome;
    if (content < this.options.minContentWidth - EPSILON) return false;
    const max = this.measure(target, { kind: 'max-content' });
    if (max.minContentWidth > content + EPSILON) return false;
    const box = this.resolveBlockBox(target, available);
    return !box.contentTooWide && !box.horizontalOverflow;
  }

  /**
   * R2j per-parent callout mode.
   *
   * A: the callout stack fits the free right lane of the parent card. B2: the
   * parent is placed in a below row, with an outer child trunk at
   * `childTrunkInset` and an inner callout trunk at `calloutTrunkInset`; both
   * fixed card offsets must keep a readable card and a full left stem.
   * Otherwise the block keeps the stacked order (callouts first, children
   * below). The decision uses the resolved page right limit and the placed
   * parent box, never a viewport or zoom.
   */
  private planCalloutMode(input: {
    x: number;
    width: number;
    rightLimit: number;
    callouts: readonly CalloutEntry[];
    children: readonly ContentBlock[];
  }): PageCalloutMode {
    const { x, width, rightLimit, callouts, children } = input;
    if (callouts.length === 0 || children.length === 0) return 'stacked';

    const laneLeft = x + width + this.options.calloutRightGap;
    const laneAvailable = rightLimit - laneLeft;
    if (
      laneAvailable >= this.options.calloutModeMinWidth - EPSILON &&
      callouts.every((entry) => this.fitsAtOffset(entry.target, laneAvailable))
    ) {
      return 'A';
    }

    const calloutStem = this.options.calloutCardIndent - this.options.calloutTrunkInset;
    const childStem = this.options.childIndent - this.options.childTrunkInset;
    if (
      calloutStem < PAGE_EDGE_STYLE.stemMin - EPSILON ||
      childStem < PAGE_EDGE_STYLE.stemMin - EPSILON
    ) {
      return 'stacked';
    }
    const calloutAvailable = rightLimit - (x + this.options.calloutCardIndent);
    const childAvailable = rightLimit - (x + this.options.childIndent);
    if (
      callouts.every((entry) => this.fitsAtOffset(entry.target, calloutAvailable)) &&
      children.every((target) => this.fitsAtOffset(target, childAvailable))
    ) {
      return 'B2';
    }
    return 'stacked';
  }

  layoutBlock(
    block: ContentBlock,
    chapterId: string,
    x: number,
    y: number,
    context: PlacementContext,
  ): LayoutBlock {
    if (this.stack.has(block.id)) {
      this.addDefect({
        code: 'primary-cycle',
        severity: 'blocking',
        message: `Primary cycle reached block ${block.id}; the recursive placement was stopped.`,
        blockId: block.id,
        chapterId,
        blocksExport: true,
      });
      const empty = this.measure(block, { kind: 'fixed', contentWidth: 0 });
      return this.makePlaceholderBlock(block, chapterId, x, y, context, empty);
    }
    this.stack.add(block.id);

    this.placedRightLimit.set(block.id, context.rightLimit);
    const availableWidth = Math.max(0, context.rightLimit - x);
    const box = this.resolveBlockBox(block, availableWidth, true);
    const { measurement, width, contentWidth } = box;

    if (box.contentTooWide) {
      this.addDefect({
        code: 'content-too-wide',
        severity: 'blocking',
        message: `Block ${block.id} has content that needs ${Math.round(measurement.minContentWidth)} px but only ${Math.round(contentWidth)} px is available. The content is not scaled or clipped.`,
        blockId: block.id,
        chapterId,
        blocksExport: true,
      });
    }
    if (box.horizontalOverflow) {
      this.addDefect({
        code: 'layout-overflow',
        severity: 'blocking',
        message: `Block ${block.id} has no horizontal room in chapter ${chapterId}.`,
        blockId: block.id,
        chapterId,
        blocksExport: true,
      });
    }
    for (const assetId of measurement.missingAssetIds) {
      this.addDefect({
        code: 'missing-asset',
        severity: 'warning',
        message: `Block ${block.id} references missing asset ${assetId}; a labeled placeholder is rendered.`,
        blockId: block.id,
        chapterId,
        blocksExport: false,
      });
    }

    const anchorAttachments = resolveAnchors(this, block, measurement, width, x, y, chapterId);
    const incoming = resolveIncomingAnchor(context.incomingAnchor ?? null);
    const breakCandidates: BreakCandidate[] = measurement.segments
      .filter((segment) => segment.breakableBefore)
      .map((segment) => ({
        kind: segment.kind,
        nodePath: segment.nodePath,
        y: segment.y,
        segmentIndex: segment.index,
      }));

    const layoutBlock: LayoutBlock = {
      blockId: block.id,
      chapterId,
      role: context.role,
      placement: context.placement,
      ...(context.trunkGroup === undefined ? {} : { trunkGroup: context.trunkGroup }),
      ...(context.trunkInset === undefined ? {} : { trunkInset: context.trunkInset }),
      parentBlockId: context.parentBlockId,
      anchorId: context.anchorId,
      depth: context.depth,
      x,
      y,
      width,
      height: measurement.cardHeight,
      contentWidth,
      contentTop: measurement.contentTop,
      contentHeight: measurement.contentHeight,
      measurement,
      breakCandidates,
      childIds: [],
      anchorState: incoming.state,
      anchorPoint: incoming.rect,
      warningPoint: incoming.warningPoint,
      subtreeBottom: y + measurement.cardHeight,
    };

    this.blocks.push(layoutBlock);
    this.blockById[block.id] = layoutBlock;
    this.visited.add(block.id);

    const branches = [...(this.childrenMap.get(block.id) ?? [])];
    const anchored = branches
      .filter((branch) => Boolean(branch.source.anchorId))
      .sort((a, b) => compareAnchoredBranches(a, b, anchorAttachments));
    const direct = branches.filter((branch) => !branch.source.anchorId).sort(compareBranches);

    // R2c page compaction: the block owns a row, and every callout/child is an
    // ordered component placed left-to-right at its measured width. Each
    // component owns a column for its own recursive row, so a subtree cannot
    // collide with the next sibling. Reference branches are not components.
    if (this.options.pagePacking === 'compaction') {
      const subtreeBottom = layoutCompactionComponents(
        this,
        layoutBlock,
        chapterId,
        x,
        y,
        width,
        measurement,
        anchored,
        direct,
        anchorAttachments,
        context,
      );
      layoutBlock.subtreeBottom = subtreeBottom;
      this.stack.delete(block.id);
      return layoutBlock;
    }

    // Direct candidates are resolved before callouts: the beside decision
    // depends on whether the whole direct-child group can stay in the right
    // column at the parent's y.
    const rightX = x + width + this.options.rightGroupGap;
    const rightAvailable = Math.max(0, context.rightLimit - rightX);
    const candidates: Array<{ branch: BranchRecord; target: ContentBlock; fitsRight: boolean }> = [];
    const fitsByTarget = new Map<string, boolean>();
    for (const branch of direct) {
      const target = this.document.blocks[branch.targetBlockId];
      if (!target) continue;
      if (this.visited.has(target.id)) {
        // A duplicate that is already placed must not influence the group's
        // fit decision; it is skipped with the same warning as before.
        this.noteDuplicatePrimary('Primary', branch, target, chapterId);
        continue;
      }
      let fitsRight = fitsByTarget.get(target.id);
      if (fitsRight === undefined) {
        // R2i production rule: the whole subtree has to fit right, not only
        // the child card. The lab policies keep their documented own-card
        // oracles so the regression comparison stays intact.
        fitsRight =
          this.options.wrapPolicy === 'group-left-origin'
            ? this.subtreeFitsRight(target, rightAvailable)
            : this.directChildFitsRight(target, rightX, context.rightLimit);
        fitsByTarget.set(target.id, fitsRight);
      }
      candidates.push({ branch, target, fitsRight });
    }

    // ADR-0006: the group is atomic. It stays right only when every direct
    // child's own card fits; otherwise every direct child moves below the
    // parent at one capped left origin. The two other policies are lab oracles.
    const groupFitsRight = candidates.every((candidate) => candidate.fitsRight);
    const computedWrapAll = this.options.wrapPolicy === 'group-left-origin' && !groupFitsRight;
    const wrapAll = this.lockedPlacement?.wrapAll.get(block.id) ?? computedWrapAll;
    this.recordedWrapAll.set(block.id, wrapAll);
    const chrome = 2 * (this.options.cardPadding + this.options.cardBorder);
    const groupCeiling = Math.max(0, context.rightLimit - context.wrapFloor);
    // The wrapped group's width uses the same width rule as `resolveBlockBox`:
    // an unbreakable card (wide table, long code line) or a rendered inline
    // formula may need more than the readable max, and ignoring that minimum
    // made the origin shift too little and report a false `content-too-wide`.
    const groupWidth = candidates.reduce((widest, candidate) => {
      const max = this.measure(candidate.target, { kind: 'max-content' });
      const wanted =
        Math.max(
          Math.min(max.contentWidth, this.options.maxContentWidth),
          max.minContentWidth,
          max.inlineFormulaWidth,
          max.upscaledImageWidth ?? 0,
        ) + chrome;
      return Math.max(widest, Math.min(wanted, groupCeiling));
    }, 0);
    // R2j1: the below group must keep a visible 12 px left stem. The old
    // shift-to-fit moved a nearly full-width child group to the content left,
    // so the trunk sat on the card edge and the arrowhead vanished. Reserve
    // the stem only when every direct-child card is still readable there;
    // unbreakable content keeps the old shift and its explicit width defect.
    const effectiveIndent = this.effectiveWrapIndent();
    const stemOrigin = Math.max(
      context.wrapFloor,
      x + PAGE_EDGE_STYLE.trunkInset + PAGE_EDGE_STYLE.stemMin,
    );
    const keepStem =
      effectiveIndent >=
        PAGE_EDGE_STYLE.trunkInset + PAGE_EDGE_STYLE.stemMin - EPSILON &&
      stemOrigin > context.wrapFloor + EPSILON &&
      stemOrigin < context.rightLimit - EPSILON &&
      candidates.every((candidate) =>
        this.fitsAtOffset(candidate.target, context.rightLimit - stemOrigin),
      );
    const groupWrapX = this.wrapOriginX(
      x,
      context.rightLimit,
      groupWidth,
      context.wrapFloor,
      keepStem ? stemOrigin : PAGE_CONTENT_LEFT,
    );

    // R2j: resolve anchored callouts before choosing a mode. The page-only
    // modes are part of the beside tree packing; the explicit `stacked` policy
    // keeps the historical geometry. Duplicate targets are reported during the
    // placement loop, exactly as before.
    const calloutEntries: CalloutEntry[] = [];
    for (const branch of anchored) {
      const target = this.document.blocks[branch.targetBlockId];
      if (!target) continue;
      const anchorId = branch.source.anchorId ?? null;
      const attachment = anchorId
        ? (anchorAttachments.find((candidate) => candidate.anchorId === anchorId) ?? null)
        : null;
      calloutEntries.push({ branch, target, anchorId, attachment });
    }
    const useCalloutModes =
      this.options.calloutModes && this.options.wrapPolicy === 'group-left-origin';
    const computedCalloutMode: PageCalloutMode = useCalloutModes
      ? this.planCalloutMode({
          x,
          width,
          rightLimit: context.rightLimit,
          callouts: calloutEntries.filter((entry) => !this.visited.has(entry.target.id)),
          children: candidates.map((candidate) => candidate.target),
        })
      : 'stacked';
    const calloutMode: PageCalloutMode =
      this.lockedPlacement?.calloutMode.get(block.id) ?? computedCalloutMode;
    this.recordedCalloutMode.set(block.id, calloutMode);
    const childrenBelowInMode = calloutMode === 'A' || calloutMode === 'B2';
    const cardBottom = y + measurement.cardHeight;

    // R2b beside packing (legacy/no-mode path): anchored callouts keep the
    // below-parent order in the left column, while the direct-child group
    // starts at the parent's y in the right column. The callout lane ends at
    // the parent's right edge, so the right column starts one right-group
    // corridor (horizontal) later. If any callout cannot fit the lane without
    // a new width defect, the whole block keeps the stacked order instead of
    // clipping.
    const besidePlan =
      !useCalloutModes &&
      this.options.pagePacking === 'beside' &&
      anchored.length > 0 &&
      candidates.length > 0 &&
      !wrapAll
        ? planBesideCallouts(this, anchored, anchorAttachments, x, width, chapterId)
        : null;
    const beside = besidePlan !== null && besidePlan.length > 0;

    let subtreeBottom = cardBottom;
    let calloutCursor = cardBottom + this.options.calloutGap;
    let calloutStackBottom = cardBottom;

    if (childrenBelowInMode) {
      const calloutX =
        calloutMode === 'A' ? x + width + this.options.calloutRightGap : x + this.options.calloutCardIndent;
      if (calloutMode === 'A') {
        // Mode A: the callout stack shares the parent card's top y. The leader
        // may leave through the parent's right edge.
        calloutCursor = y;
      } else {
        // Mode B2: callouts start below the parent, on the inner/right trunk.
        calloutCursor = Math.max(
          cardBottom + this.options.calloutGap,
          this.wrapKeepOutBottom(context, calloutX) + this.options.calloutGap,
        );
      }
      for (const entry of calloutEntries) {
        if (this.visited.has(entry.target.id)) {
          this.noteDuplicatePrimary('Anchored', entry.branch, entry.target, chapterId);
          continue;
        }
        const placed = this.layoutBlock(entry.target, chapterId, calloutX, calloutCursor, {
          chapterId,
          role: 'callout',
          placement: calloutMode === 'A' ? 'right' : 'below',
          ...(calloutMode === 'B2'
            ? {
                trunkGroup: 'callout' as const,
                trunkInset: this.options.calloutTrunkInset,
              }
            : {}),
          parentBlockId: block.id,
          anchorId: entry.anchorId,
          depth: context.depth + 1,
          rightLimit: context.rightLimit,
          wrapFloor: context.wrapFloor,
          wrapFloorY: context.wrapFloorY,
          columnOriginX: context.columnOriginX,
          incomingAnchor: entry.attachment,
        });
        layoutBlock.childIds.push(entry.target.id);
        calloutCursor = placed.subtreeBottom + this.options.calloutGap;
        calloutStackBottom = Math.max(calloutStackBottom, placed.subtreeBottom);
        subtreeBottom = Math.max(subtreeBottom, placed.subtreeBottom);
      }
    } else if (beside && besidePlan !== null) {
      for (const plan of besidePlan) {
        if (this.visited.has(plan.target.id)) {
          this.noteDuplicatePrimary('Anchored', plan.branch, plan.target, chapterId);
          continue;
        }
        const placed = this.layoutBlock(plan.target, chapterId, plan.x, calloutCursor, {
          chapterId,
          role: 'callout',
          placement: 'below',
          ...(plan.attachment?.calloutTrunkInset === undefined
            ? {}
            : { trunkInset: plan.attachment.calloutTrunkInset }),
          parentBlockId: block.id,
          anchorId: plan.anchorId,
          depth: context.depth + 1,
          rightLimit: plan.rightLimit,
          wrapFloor: context.wrapFloor,
          wrapFloorY: context.wrapFloorY,
          columnOriginX: context.columnOriginX,
          incomingAnchor: plan.attachment,
        });
        layoutBlock.childIds.push(plan.target.id);
        calloutCursor = placed.subtreeBottom + this.options.calloutGap;
        calloutStackBottom = Math.max(calloutStackBottom, placed.subtreeBottom);
        subtreeBottom = Math.max(subtreeBottom, placed.subtreeBottom);
      }
    } else {
      // H-16: the stacked fallback is the one callout path without a
      // precomputed lane. A measured anchor can sit far right, so clamp the
      // card into the readable lane instead of letting it leave the page.
      const calloutLaneX = x + this.options.calloutCardIndent;
      const requiredCalloutWidth =
        this.options.minContentWidth + 2 * (this.options.cardPadding + this.options.cardBorder);
      const calloutMaxX = Math.max(calloutLaneX, context.rightLimit - requiredCalloutWidth);
      for (const branch of anchored) {
        const target = this.document.blocks[branch.targetBlockId];
        if (!target) continue;
        if (this.visited.has(target.id)) {
          this.noteDuplicatePrimary('Anchored', branch, target, chapterId);
          continue;
        }
        const anchorId = branch.source.anchorId ?? null;
        const attachment = anchorId
          ? anchorAttachments.find((candidate) => candidate.anchorId === anchorId)
          : undefined;
        // The card keeps its measured/fallback lane even when the anchor is a
        // dot; the dot and the edge stay at the warning point. A missing
        // attachment (an unindexed anchor) starts at the callout indent, never
        // at the parent's right edge.
        const desiredX = attachment?.calloutX ?? calloutLaneX;
        const calloutX = Math.min(Math.max(desiredX, calloutLaneX), calloutMaxX);
        const placed = this.layoutBlock(target, chapterId, calloutX, calloutCursor, {
          chapterId,
          role: 'callout',
          placement: 'below',
          ...(attachment?.calloutTrunkInset === undefined
            ? {}
            : { trunkInset: attachment.calloutTrunkInset }),
          parentBlockId: block.id,
          anchorId,
          depth: context.depth + 1,
          rightLimit: context.rightLimit,
          wrapFloor: context.wrapFloor,
          wrapFloorY: context.wrapFloorY,
          columnOriginX: context.columnOriginX,
          incomingAnchor: attachment ?? null,
        });
        layoutBlock.childIds.push(target.id);
        calloutCursor = placed.subtreeBottom + this.options.calloutGap;
        calloutStackBottom = Math.max(calloutStackBottom, placed.subtreeBottom);
        subtreeBottom = Math.max(subtreeBottom, placed.subtreeBottom);
      }
    }

    // In stacked order the direct-child group starts after the callouts, as
    // before. In beside order it starts at the parent's y; the callouts own
    // the left column and the right group owns the right column. In mode A/B2
    // the lane decision already moved the child group below the parent and the
    // callout stack; this is the "re-check" for a lane that changes the origin.
    const directStartY = childrenBelowInMode
      ? Math.max(
          cardBottom + this.options.siblingGap,
          calloutStackBottom + this.options.siblingGap,
        )
      : beside
        ? y
        : anchored.length > 0
          ? calloutCursor
          : y;
    const childWrapFloor = context.wrapFloor;
    const childWrapFloorY = childrenBelowInMode
      ? directStartY
      : Math.max(
          context.wrapFloorY,
          anchored.length > 0 ? subtreeBottom + this.options.siblingGap : 0,
        );
    const childModeX =
      calloutMode === 'B2' ? x + this.options.childIndent : groupWrapX;

    let childCursor = directStartY;
    if (wrapAll || childrenBelowInMode) {
      const keepOutBottom = this.wrapKeepOutBottom(context, childModeX);
      childCursor = Math.max(
        childCursor,
        cardBottom + this.options.siblingGap,
        childWrapFloorY,
        keepOutBottom > 0 ? keepOutBottom + this.options.siblingGap : 0,
      );
    }
    for (const { branch, target, fitsRight } of candidates) {
      if (this.visited.has(target.id)) {
        this.noteDuplicatePrimary('Primary', branch, target, chapterId);
        continue;
      }
      let childX: number;
      if (childrenBelowInMode) {
        childX = calloutMode === 'B2' ? x + this.options.childIndent : groupWrapX;
      } else if (this.options.wrapPolicy === 'group-left-origin') {
        childX = wrapAll ? groupWrapX : rightX;
      } else if (this.options.wrapPolicy === 'subtree-aware') {
        childX = fitsRight ? rightX : groupWrapX;
      } else {
        // Pre-M4a regression oracle: the old per-child wrap at parent.x + wrapIndent.
        childX = fitsRight ? rightX : x + this.options.wrapIndent;
      }
      const childPlacement: EdgePlacement = childrenBelowInMode
        ? 'below'
        : this.options.wrapPolicy === 'group-left-origin'
          ? wrapAll
            ? 'below'
            : 'right'
          : fitsRight
            ? 'right'
            : 'below';
      if (!childrenBelowInMode && !fitsRight && this.options.wrapPolicy !== 'group-left-origin') {
        childCursor = Math.max(childCursor, y + measurement.cardHeight + this.options.siblingGap);
        if (this.options.wrapPolicy === 'subtree-aware') {
          const keepOutBottom = this.wrapKeepOutBottom(context, childX);
          childCursor = Math.max(
            childCursor,
            keepOutBottom > 0 ? keepOutBottom + this.options.siblingGap : 0,
          );
        }
      }
      const placed = this.layoutBlock(target, chapterId, childX, childCursor, {
        chapterId,
        role: 'child',
        placement: childPlacement,
        ...(calloutMode === 'B2'
          ? {
              trunkGroup: 'child' as const,
              trunkInset: this.options.childTrunkInset,
            }
          : {}),
        parentBlockId: block.id,
        anchorId: null,
        depth: context.depth + 1,
        rightLimit: context.rightLimit,
        wrapFloor: childWrapFloor,
        wrapFloorY: childWrapFloorY,
        columnOriginX: context.columnOriginX,
      });
      layoutBlock.childIds.push(target.id);
      childCursor = placed.subtreeBottom + this.options.siblingGap;
      subtreeBottom = Math.max(subtreeBottom, placed.subtreeBottom);
    }

    layoutBlock.subtreeBottom = subtreeBottom;
    this.stack.delete(block.id);
    return layoutBlock;
  }

  noteDuplicatePrimary(
    kind: 'Primary' | 'Anchored',
    branch: BranchRecord,
    target: ContentBlock,
    chapterId: string,
  ): void {
    this.addDefect({
      code: 'duplicate-primary',
      severity: 'warning',
      message: `${kind} branch ${branch.id} targets block ${target.id}, which already has a primary home; the duplicate placement is skipped.`,
      blockId: target.id,
      chapterId,
      blocksExport: false,
    });
  }

  private makePlaceholderBlock(
    block: ContentBlock,
    chapterId: string,
    x: number,
    y: number,
    context: PlacementContext,
    measurement: BlockMeasurement,
  ): LayoutBlock {
    const width = Math.min(Math.max(0, context.rightLimit - x), measurement.cardWidth);
    const placeholder: LayoutBlock = {
      blockId: block.id,
      chapterId,
      role: context.role,
      placement: context.placement,
      ...(context.trunkGroup === undefined ? {} : { trunkGroup: context.trunkGroup }),
      ...(context.trunkInset === undefined ? {} : { trunkInset: context.trunkInset }),
      parentBlockId: context.parentBlockId,
      anchorId: context.anchorId,
      depth: context.depth,
      x,
      y,
      width,
      height: Math.max(1, measurement.cardHeight),
      contentWidth: Math.max(0, width - 2 * (this.options.cardPadding + this.options.cardBorder)),
      contentTop: measurement.contentTop,
      contentHeight: measurement.contentHeight,
      measurement,
      breakCandidates: [],
      childIds: [],
      anchorState: 'none',
      anchorPoint: null,
      warningPoint: null,
      subtreeBottom: y + Math.max(1, measurement.cardHeight),
    };
    this.blocks.push(placeholder);
    this.blockById[block.id] = placeholder;
    this.visited.add(block.id);
    this.stack.delete(block.id);
    return placeholder;
  }

  private buildEdges(): void {
    // One lookup map per run: an anchor-bearing document can have many branches,
    // and a linear scan per branch was quadratic.
    const attachmentById = new Map(
      this.anchors.map((attachment) => [attachment.anchorId, attachment]),
    );
    for (const branch of Object.values(this.document.branches).sort((a, b) =>
      a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
    )) {
      const from = this.blockById[branch.source.blockId];
      const to = this.blockById[branch.targetBlockId];
      if (!from || !to) continue;
      let fromPoint = { x: from.x + from.width, y: from.y + from.height / 2 };
      let anchorQuote: string | null = null;
      if (branch.source.anchorId) {
        const attachment = attachmentById.get(branch.source.anchorId);
        if (attachment?.attachPoint) {
          fromPoint = attachment.attachPoint;
        } else if (attachment?.warningPoint) {
          fromPoint = attachment.warningPoint;
        }
        anchorQuote = branchAnchorQuote(this.document, branch);
      }
      const toPoint = { x: to.x, y: to.y + to.height / 2 };
      const crossChapter = from.chapterId !== to.chapterId;
      this.edges.push({
        branchId: branch.id,
        role: branch.role,
        fromBlockId: from.blockId,
        toBlockId: to.blockId,
        anchorId: branch.source.anchorId ?? null,
        chapterId: from.chapterId,
        from: fromPoint,
        to: toPoint,
        label: branch.label ?? anchorQuote ?? undefined,
        crossChapter,
      });
    }
  }
}

/**
 * Lay out one measured document.
 *
 * `anchorView` is the session index's projection. It is optional only so
 * anchor-free documents (most layout tests and PDF fixtures) need no view; a
 * document with anchor records and no view throws instead of silently falling
 * back to rect counting. A mismatched document or revision throws too, so a
 * stale projection can never be rendered.
 */
export function layoutDocument(
  document: NoteDocument,
  port: MeasurementPort,
  options: Partial<LayoutOptions> = {},
  pageSetup: PageSetup = DEFAULT_PAGE_SETTINGS.setup,
  anchorView?: AnchorResolutionView,
): ContinuousLayout {
  if (Object.keys(document.anchors).length > 0 && anchorView === undefined) {
    throw new Error(
      `layout: document ${document.id} has anchors but no anchor resolution view`,
    );
  }
  if (anchorView !== undefined) {
    if (anchorView.documentId !== document.id) {
      throw new Error(
        `layout: anchor view is for ${anchorView.documentId}, not ${document.id}`,
      );
    }
    if (
      (anchorView.revision === undefined) !== (document.revision === undefined) ||
      (anchorView.revision !== undefined &&
        document.revision !== undefined &&
        anchorView.revision !== document.revision)
    ) {
      throw new Error(
        `layout: anchor view revision ${anchorView.revision ?? 'none'} does not match document revision ${document.revision ?? 'none'}`,
      );
    }
  }
  const resolvedOptions: LayoutOptions = { ...DEFAULT_LAYOUT_OPTIONS, ...options };
  return new LayoutBuilder(document, port, resolvedOptions, pageSetup, anchorView ?? null).run();
}

export function blockRect(block: LayoutBlock): { x: number; y: number; width: number; height: number } {
  return { x: block.x, y: block.y, width: block.width, height: block.height };
}

export function totalBlockCount(layout: ContinuousLayout): number {
  return layout.blocks.length;
}

export function clampContentWidth(
  measurement: BlockMeasurement,
  min: number,
  max: number,
): number {
  return clamp(measurement.contentWidth, min, max);
}
