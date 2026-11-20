/**
 * Anchor binding, content projection, and resolution (M3a1).
 *
 * Everything in this family of modules is pure: it reads canonical content and
 * returns derived values. No function mutates the input document, content tree,
 * anchor record, or selector. `lastKnown` is deliberately never read here; it is
 * a repair hint, not a resolution input.
 *
 * This file is a thin barrel. The implementation lives in `anchors/`:
 * - `shared`     — constants, small pure helpers, cross-module types;
 * - `selectors`  — selector validation, mirror checks, selector derivation;
 * - `bindings`   — binding read/write/inspection, `anchor` marks, `anchorIds`;
 * - `projection` — node paths, plain-text projection, occurrences, ranges;
 * - `index`      — `buildBlockAnchorIndex` and the per-block index types;
 * - `resolve`    — `resolveAnchor`, document resolution, compare/order.
 *
 * Binding shapes follow `docs/adr/0005-anchor-binding-and-identity.md`:
 * - text: one `anchor` mark carrying a sorted `anchorIds` array per text node;
 * - formula/code/image: a sorted `attrs.anchorIds` array on the atomic node;
 * - legacy single `anchorId` strings are read for M2 compatibility only.
 */

export {
  ANCHOR_MARK_TYPE,
  ANCHOR_IDS_ATTR,
  LEGACY_ANCHOR_ID_ATTR,
  IMAGE_PLACEHOLDER,
  isKnownAnchorKind,
  codePointLength,
  codePointSlice,
} from './anchors/shared.js';

export type { AnchorRect, TextNodeRange, AnchorBinding } from './anchors/shared.js';

export {
  validateAnchorSelector,
  anchorSelectorMirrorIssues,
  textAnchorSelectorForBinding,
  codeAnchorSelectorForBinding,
} from './anchors/selectors.js';

export type {
  TextAnchorSelector,
  FormulaWholeAnchorSelector,
  FormulaTermAnchorSelector,
  FormulaAnchorSelector,
  CodeAnchorSelector,
  ImageAnchorSelector,
  UnknownAnchorSelector,
  AnchorSelector,
  AnchorSelectorIssue,
  AnchorSelectorValidation,
  AnchorMirrorIssue,
} from './anchors/selectors.js';

export {
  readAnchorIdsRaw,
  normalizeAnchorIds,
  readAnchorIds,
  hasAnchorId,
  withAnchorMarkIds,
  withTextAnchorIds,
  withAtomicAnchorIds,
  withAnchorIds,
  addAnchorId,
  removeAnchorId,
  removeAnchorBinding,
  inspectAnchorBinding,
  expectedAnchorNodeTypes,
  checkAnchorBindingKind,
  readContentAnchorBinding,
  mergeAnchorBinding,
} from './anchors/bindings.js';

export type {
  AnchorIdRead,
  TextBindingRange,
  BindingInspectionReason,
  AnchorBindingInspection,
  AnchorBindingKindCheck,
  ContentAnchorBinding,
} from './anchors/bindings.js';

export {
  compareNodePaths,
  nodePathKey,
  getNodeAtPath,
  withNodeAtPath,
  splitTextNode,
  splitTextNodeAt,
  codeBlockText,
  formulaLatex,
  imageAssetId,
  imageAltText,
  imageCrop,
  rectsEqual,
  normalizedCrop,
  plainTextProjection,
  projectionContext,
  textRangesForProjectionRange,
  findQuoteOccurrences,
  findProjectionQuoteCandidates,
  codeLineRange,
} from './anchors/projection.js';

export type {
  PlainTextSegment,
  ProjectionBarrier,
  PlainTextProjection,
  QuoteCandidate,
} from './anchors/projection.js';

export { contentHasAnchorBinding, buildBlockAnchorIndex } from './anchors/index.js';

export type {
  IndexedContentNode,
  FormulaNodeInfo,
  CodeNodeInfo,
  ImageNodeInfo,
  AnchorOccurrence,
  BlockAnchorIndex,
} from './anchors/index.js';

export {
  contentOrderKey,
  resolveAnchor,
  compareAnchorResolutions,
  resolveBlockAnchors,
  resolveDocumentAnchorsWithIndexes,
  resolveDocumentAnchors,
  buildBlockIndexFor,
} from './anchors/resolve.js';

export type {
  AnchorState,
  AnchorResolutionReason,
  AnchorResolutionIssueCode,
  AnchorResolutionIssue,
  AnchorCandidateContext,
  TextResolvedRange,
  FormulaResolvedRange,
  CodeResolvedRange,
  ImageResolvedRange,
  AnchorResolvedRange,
  AnchorCandidate,
  AnchorResolution,
  AnchorResolutionOptions,
  DocumentAnchorResolutions,
} from './anchors/resolve.js';
