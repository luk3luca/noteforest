/**
 * M4c2 PDF export preflight and produced-PDF validation (pure).
 *
 * The hidden print window measures and (when allowed) renders the snapshot; the
 * main process decides whether that run may be printed. Nothing here measures,
 * paginates, or reroutes: it only reads the summary records and the inspected
 * PDF. No silent clipping: a blocking defect or an overflowing page refuses the
 * export and names the affected blocks.
 */

import { pageGeometry } from '@noteforest/layout';
import type { PdfInspection, PdfPageInfo } from '@noteforest/pdf/node';
import type {
  ExportSnapshot,
  ExportWarning,
  PrintPdfOptions,
  PrintRunSummary,
} from '../shared/export.js';
import { PDF_PAGE_SIZE_TOLERANCE_MM } from '../shared/export.js';

export interface PreflightResult {
  errors: ExportWarning[];
  warnings: ExportWarning[];
}

/**
 * Identity of the summary against the snapshot the renderer supplied. A print
 * run for another document/settings/revision is not printed.
 */
export function identityErrors(
  snapshot: ExportSnapshot,
  summary: PrintRunSummary,
): ExportWarning[] {
  const errors: ExportWarning[] = [];
  if (summary.documentId !== snapshot.documentId) {
    errors.push({
      kind: 'layout-warning',
      code: 'document-mismatch',
      message: 'The PDF was built from a different note.',
    });
  }
  if (
    summary.revision !== null &&
    snapshot.revision !== null &&
    summary.revision !== snapshot.revision
  ) {
    errors.push({
      kind: 'layout-warning',
      code: 'document-mismatch',
      message: 'The PDF was built from an older version of the note.',
    });
  }
  if (summary.fingerprint !== snapshot.settingsFingerprint) {
    errors.push({
      kind: 'layout-warning',
      code: 'settings-mismatch',
      message:
        'The print run used different resolved page settings than the document snapshot; the export was refused.',
    });
  }
  if (summary.rendered && summary.metrics !== null && !summary.metrics.ok) {
    errors.push({
      kind: 'validation',
      code: 'settings-mismatch',
      message: 'The print layout doesn’t match the page settings.',
    });
  }
  // S3-2: the main process computes the expected geometry itself. A summary
  // with NaN/undefined or a different page box cannot skip the size check.
  const expected = pageGeometry(snapshot.settings.setup);
  if (
    !Number.isFinite(summary.pageWidthMm) ||
    !Number.isFinite(summary.pageHeightMm) ||
    Math.abs(summary.pageWidthMm - expected.pageWidthMm) > 0.01 ||
    Math.abs(summary.pageHeightMm - expected.pageHeightMm) > 0.01
  ) {
    errors.push({
      kind: 'validation',
      code: 'settings-mismatch',
      message: 'The PDF page size doesn’t match the page settings.',
    });
  }
  return errors;
}

/** Defects/overflow that must block printing; each names the affected block. */
export function blockingWarnings(summary: PrintRunSummary): ExportWarning[] {
  const warnings: ExportWarning[] = [];
  const coveredPages = new Set<number>();
  for (const defect of summary.blockingDefects) {
    if (defect.pageNumber !== undefined) coveredPages.add(defect.pageNumber);
    warnings.push({
      kind: 'blocking-defect',
      code: 'preflight-blocked',
      message: 'A block doesn’t fit the page.',
      ...(defect.blockId === undefined ? {} : { blockId: defect.blockId }),
      ...(defect.blockTitle === undefined ? {} : { blockTitle: defect.blockTitle }),
      ...(defect.pageNumber === undefined ? {} : { pageNumber: defect.pageNumber }),
    });
  }
  for (const pageNumber of summary.overflowPages) {
    if (coveredPages.has(pageNumber)) continue;
    warnings.push({
      kind: 'page-overflow',
      code: 'preflight-blocked',
      message: `Page ${pageNumber} is too tall and would be cut.`,
      pageNumber,
    });
  }
  // S3-6: the rendered fragments must also fit the fixed content box. A
  // print-time asset placeholder/settle change cannot silently clip a page.
  for (const pageNumber of summary.printOverflowPages) {
    if (coveredPages.has(pageNumber)) continue;
    warnings.push({
      kind: 'page-overflow',
      code: 'preflight-blocked',
      message: `Page ${pageNumber} is too tall and would be cut.`,
      pageNumber,
    });
  }
  return warnings;
}

/** Non-blocking diagnostics surfaced on the job (never silently dropped). */
export function preflightWarnings(summary: PrintRunSummary): ExportWarning[] {
  const warnings: ExportWarning[] = [];
  for (const warning of summary.manualBreakWarnings) {
    warnings.push({
      kind: 'manual-break',
      code: warning.code,
      message: warning.message,
      ...(warning.blockId === undefined ? {} : { blockId: warning.blockId }),
      ...(warning.blockTitle === undefined ? {} : { blockTitle: warning.blockTitle }),
      ...(warning.pageNumber === undefined ? {} : { pageNumber: warning.pageNumber }),
    });
  }
  for (const blockId of summary.anchorWarningBlockIds) {
    warnings.push({
      kind: 'anchor',
      code: 'anchor-warning',
      message: 'A broken anchor prints with a marker.',
      blockId,
    });
  }
  for (const assetId of summary.failedAssetIds) {
    warnings.push({
      kind: 'asset',
      code: 'failed-asset',
      message: 'An image couldn’t be read; the PDF shows a placeholder.',
    });
  }
  for (const assetId of summary.missingAssetIds) {
    warnings.push({
      kind: 'asset',
      code: 'missing-asset',
      message: 'An image is missing; the PDF shows a placeholder.',
    });
  }
  const covered = new Set([
    ...summary.manualBreakWarnings.map((warning) => `${warning.code}:${warning.blockId ?? ''}`),
  ]);
  for (const defect of summary.defects) {
    if (defect.severity !== 'warning') continue;
    if (covered.has(`${defect.code}:${defect.blockId ?? ''}`)) continue;
    if (defect.code === 'broken-anchor' || defect.code === 'ambiguous-anchor') continue;
    // The asset warnings above already name the asset and the placeholder.
    if (defect.code === 'missing-asset') continue;
    warnings.push({
      kind: 'layout-warning',
      code: defect.code,
      message: defect.message,
      ...(defect.blockId === undefined ? {} : { blockId: defect.blockId }),
      ...(defect.blockTitle === undefined ? {} : { blockTitle: defect.blockTitle }),
      ...(defect.pageNumber === undefined ? {} : { pageNumber: defect.pageNumber }),
    });
  }
  if (summary.rendered && !summary.framesSettled) {
    warnings.push({
      kind: 'layout-warning',
      code: 'frames-not-settled',
      message:
        'The print window did not observe two animation frames before the timeout; the fixed page CSS was still used.',
    });
  }
  // S3-5: a bounded settle that timed out is a visible warning, never a
  // silently partial image/font set.
  if (summary.rendered && !summary.imagesSettled) {
    warnings.push({
      kind: 'asset',
      code: 'images-not-settled',
      message:
        'The print window did not finish loading every image before the settle timeout; some images may print late or as placeholders.',
    });
  }
  if (summary.rendered && !summary.fontsSettled) {
    warnings.push({
      kind: 'render',
      code: 'fonts-not-settled',
      message:
        'The print window did not finish loading every font before the settle timeout; a font fallback may appear in the PDF.',
    });
  }
  for (const message of summary.consoleErrors) {
    warnings.push({
      kind: 'render',
      code: 'console-error',
      message: 'The print step reported an error.',
    });
  }
  for (const blockId of summary.modelChecks.unplacedBlockIds) {
    warnings.push({
      kind: 'validation',
      code: 'unplaced-block',
      message: 'A block is missing from the pages.',
      blockId,
    });
  }
  return warnings;
}

/** Combined preflight decision for one measured/rendered print run. */
export function evaluatePreflight(
  snapshot: ExportSnapshot,
  summary: PrintRunSummary,
): PreflightResult {
  const errors = [...identityErrors(snapshot, summary), ...blockingWarnings(summary)];
  // S3-6: a measured segment that no fragment covers is a lost-content bug,
  // not a warning. The produced PDF text check cannot see a silently dropped
  // segment, so the model sentinel blocks the write.
  if (summary.rendered && !summary.modelChecks.segmentCoverageOk) {
    errors.push({
      kind: 'validation',
      code: 'model-error',
      message: 'The pages lost or duplicated content.',
    });
  }
  return {
    errors,
    warnings: preflightWarnings(summary),
  };
}

/**
 * `printToPDF` options for the resolved setup. Numeric zero margins in inches
 * (never `marginType`); margins are the page's internal padding. Scale 1 and
 * `preferCSSPageSize` mean the fixed `@page` size is the PDF page size.
 */
export function pdfOptionsFor(summary: PrintRunSummary): PrintPdfOptions {
  return {
    pageSize: summary.pageSetup.size,
    landscape: summary.pageSetup.orientation === 'landscape',
    scale: 1,
    printBackground: true,
    preferCSSPageSize: true,
    margins: { top: 0, bottom: 0, left: 0, right: 0 },
    displayHeaderFooter: false,
    generateTaggedPDF: false,
  };
}

export interface PdfValidationResult {
  ok: boolean;
  errors: ExportWarning[];
  warnings: ExportWarning[];
}

/**
 * Validate the produced PDF against the resolved model: page count, every
 * page's size/orientation (ADR 0.2 mm rounding tolerance, 0.25 used), real
 * text, and the S2-1 blank-page rule.
 *
 * A page is blank only when the **model** says it has no fragments, no
 * edges/trunks, and no image fragments, or when the produced page has no text
 * items, no image XObjects, and no painted vector paths. An image-only page is
 * valid even though it has no extractable text; the cheap text check stays a
 * warning.
 *
 * M-04: the whole-PDF "no selectable text" gate only fires when the run really
 * lost text: the produced pages carry no ink at all, or the model placed text
 * fragments that produced no text layer. An image/vector-only note is a valid
 * PDF (ADR-0002 exports real text *where the content has text*).
 */
export function validateProducedPdf(
  inspection: PdfInspection,
  summary: PrintRunSummary,
): PdfValidationResult {
  const errors: ExportWarning[] = [];
  const warnings: ExportWarning[] = [];
  if (inspection.pageCount !== summary.pageCount) {
    errors.push({
      kind: 'validation',
      code: 'validation-failed',
      message: `The PDF has ${inspection.pageCount} pages; the layout has ${summary.pageCount}.`,
    });
  }
  const pageHasInk = (page: PdfPageInfo): boolean =>
    page.textItemCount > 0 ||
    !page.hasOperatorList ||
    page.imageCount > 0 ||
    page.pathCount > 0;
  const modelPages = new Map(summary.pages.map((page) => [page.pageNumber, page]));
  for (const page of inspection.pages) {
    if (
      Math.abs(page.widthMm - summary.pageWidthMm) > PDF_PAGE_SIZE_TOLERANCE_MM ||
      Math.abs(page.heightMm - summary.pageHeightMm) > PDF_PAGE_SIZE_TOLERANCE_MM
    ) {
      errors.push({
        kind: 'validation',
        code: 'validation-failed',
        message: `Page ${page.pageNumber} has the wrong size.`,
        pageNumber: page.pageNumber,
      });
    }
    const modelPage = modelPages.get(page.pageNumber);
    if (modelPage !== undefined && modelPage.empty) {
      errors.push({
        kind: 'validation',
        code: 'blank-page',
        message: `Page ${page.pageNumber} came out blank, so the export stopped.`,
        pageNumber: page.pageNumber,
      });
      continue;
    }
    if (!pageHasInk(page)) {
      errors.push({
        kind: 'validation',
        code: 'blank-page',
        message: `Page ${page.pageNumber} came out blank, so the export stopped.`,
        pageNumber: page.pageNumber,
      });
      continue;
    }
    if (page.text.trim().length === 0) {
      // Image-only pages are valid; this is the retained cheap heuristic.
      warnings.push({
        kind: 'validation',
        code: 'textless-page',
        message: `Page ${page.pageNumber} has no selectable text.`,
        pageNumber: page.pageNumber,
      });
    }
  }
  // M-04: a page with more fragments than image fragments carries a non-image
  // block (prose, code, formula, table), so its text layer must exist.
  const modelHasText = summary.pages.some((page) => page.fragments > page.images);
  const anyInk = inspection.pages.some(pageHasInk);
  if (inspection.text.trim().length === 0 && (!anyInk || modelHasText)) {
    errors.push({
      kind: 'validation',
      code: 'validation-failed',
      message: 'The PDF has no selectable text.',
    });
  }
  if (inspection.missingGlyphCount > 0) {
    warnings.push({
      kind: 'validation',
      code: 'missing-glyphs',
      message: `The PDF has ${inspection.missingGlyphCount} missing characters.`,
    });
  }
  return { ok: errors.length === 0, errors, warnings };
}
