/**
 * Internal layout-engine types and constants shared between `layout.ts` and its
 * extracted subsystems (compaction, legacy beside packing, anchor resolution).
 *
 * This file is not re-exported from `index.ts`; it exists only so the split
 * modules and the orchestrator can share the exact same types without an import
 * cycle back into `layout.ts`.
 */
import type {
  AnchorAttachment,
  AnchorResolutionView,
  AnchorState,
  BlockMeasurement,
  BlockRole,
  BranchRecord,
  ContentBlock,
  EdgePlacement,
  LayoutBlock,
  LayoutDefect,
  LayoutOptions,
  MeasurementMode,
  NoteDocument,
} from './types.js';

export const EPSILON = 0.25;

export interface IncomingAnchor {
  anchorId: string | null;
  state: AnchorState;
  rect: { x: number; y: number; width: number; height: number } | null;
  warningPoint: { x: number; y: number } | null;
}

export interface PlacementContext {
  chapterId: string;
  role: BlockRole;
  parentBlockId: string | null;
  /** Semantic placement relative to the parent, decided by the caller. */
  placement: EdgePlacement;
  anchorId: string | null;
  depth: number;
  /**
   * Maximum chapter-local x this subtree may occupy. Page packing uses it to
   * keep a callout subtree inside the left column instead of letting it spill
   * into the direct-child group. Continuous uses the page content width.
   */
  rightLimit: number;
  /**
   * Minimum chapter-local x for a wrapped group inside this lane. The default
   * is the page content left, matching the ADR-0006 cap.
   */
  wrapFloor: number;
  /**
   * Minimum chapter-local y for a wrapped group inside this lane. It keeps a
   * descendant wrap below the callout lane that belongs to its parent, even
   * when the descendant's own card is short. This lets a beside group use the
   * same left-origin wrap as a stacked group without crossing the callout lane.
   */
  wrapFloorY: number;
  /**
   * Left edge of the column that owns this subtree. Page compaction caps the
   * accumulated wrap indent at `columnOriginX + maxWrapIndent`, so a column can
   * reserve `max(subtree min card) + maxWrapIndent` and every descendant still
   * fits at a readable width. Continuous keeps the page content left.
   */
  columnOriginX: number;
  /** Page R2j B2 group discriminator; absent for Continuous and shared groups. */
  trunkGroup?: 'callout' | 'child';
  /** Page R2j below-trunk inset; absent uses `PAGE_EDGE_STYLE.trunkInset`. */
  trunkInset?: number;
  incomingAnchor?: AnchorAttachment | null;
}

/** R2j per-parent Page callout placement. */
export type PageCalloutMode = 'A' | 'B2' | 'stacked';

/** One anchored callout before placement. */
export interface CalloutEntry {
  branch: BranchRecord;
  target: ContentBlock;
  anchorId: string | null;
  attachment: AnchorAttachment | null;
}

export interface BesideCallout {
  branch: BranchRecord;
  target: ContentBlock;
  x: number;
  rightLimit: number;
  anchorId: string | null;
  attachment: AnchorAttachment | null;
}

/** One ordered page-compaction component: an anchored callout or a direct child. */
export interface CompactionComponent {
  branch: BranchRecord;
  target: ContentBlock;
  anchorId: string | null;
  attachment: AnchorAttachment | null;
  isCallout: boolean;
}

/** One placed component and the column width reserved for its subtree. */
export interface CompactionColumn {
  component: CompactionComponent;
  allocation: number;
}

export interface ResolvedBlockBox {
  width: number;
  contentWidth: number;
  chrome: number;
  availableContent: number;
  measurement: BlockMeasurement;
  contentTooWide: boolean;
  horizontalOverflow: boolean;
}

/** One block's right-column budget, with the wrap fallback applied recursively. */
export interface SubtreeColumn {
  /** Outer card width resolved at the requested available width. */
  cardWidth: number;
  /**
   * Width of the right column this subtree needs when descendant groups may
   * wrap below their own parent: the card plus the widest child column when
   * the whole child group fits to the right, otherwise just the card.
   */
  preferredWidth: number;
  /**
   * True when the card and every descendant group stay to the right inside the
   * requested available width. Any wrap below a block makes this false, so a
   * parent can move the whole direct-child group below instead of burning a
   * lower-left column under a child that stayed right.
   */
  fits: boolean;
}

/** Layout coordinates are chapter-local; a page content box starts at x = 0. */
export const PAGE_CONTENT_LEFT = 0;

/**
 * The shared shape of `LayoutBuilder` that the extracted subsystems operate on.
 *
 * `LayoutBuilder` satisfies this structurally; the class itself stays private to
 * `layout.ts`. The members listed here are exactly the ones the compaction,
 * legacy-beside and anchor-resolution modules read or call, so a subsystem can
 * never reach unrelated orchestrator state.
 */
export interface LayoutBuilderHost {
  readonly document: NoteDocument;
  readonly options: LayoutOptions;
  readonly childrenMap: Map<string, BranchRecord[]>;
  readonly visited: Set<string>;
  readonly preferredWidthCache: Map<string, number>;
  readonly preferredWidthStack: Set<string>;
  readonly subtreeMinCardCache: Map<string, number>;
  readonly subtreeMinCardStack: Set<string>;
  readonly anchorView: AnchorResolutionView | null;
  readonly anchorGeometryFallbacks: string[];
  readonly anchors: AnchorAttachment[];
  measure(block: ContentBlock, mode: MeasurementMode): BlockMeasurement;
  resolveBlockBox(block: ContentBlock, availableWidth: number): ResolvedBlockBox;
  addDefect(defect: LayoutDefect): void;
  noteDuplicatePrimary(
    kind: 'Primary' | 'Anchored',
    branch: BranchRecord,
    target: ContentBlock,
    chapterId: string,
  ): void;
  layoutBlock(
    block: ContentBlock,
    chapterId: string,
    x: number,
    y: number,
    context: PlacementContext,
  ): LayoutBlock;
}
