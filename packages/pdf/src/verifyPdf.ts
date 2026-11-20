export interface PdfTextItem {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  pageNumber: number;
}

export interface PdfPageInfo {
  pageNumber: number;
  widthPt: number;
  heightPt: number;
  widthMm: number;
  heightMm: number;
  text: string;
  /** Extracted text items whose string is not whitespace-only (S2-1 ink check). */
  textItemCount: number;
  /** Image XObjects painted on the page (an image-only page is not blank). */
  imageCount: number;
  /** Painted vector paths (arrows, borders, trunks); clip-only paths count zero. */
  pathCount: number;
  /** False when the operator list could not be read; counts are then unknown. */
  hasOperatorList: boolean;
}

export interface PdfInspection {
  pageCount: number;
  pages: PdfPageInfo[];
  text: string;
  textItems: PdfTextItem[];
  missingGlyphCount: number;
}

interface PdfjsTextItem {
  str: string;
  transform: number[];
  width: number;
  height: number;
}

/**
 * Extracts page metadata and the text layer with pdfjs-dist. This is the
 * spike's replacement for Poppler's pdftotext/pdftoppm, which are not
 * installed on the reference machine.
 */
export async function inspectPdf(data: Uint8Array): Promise<PdfInspection> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const { OPS } = pdfjs;
  const loadingTask = pdfjs.getDocument({
    // pdfjs may transfer the buffer to its worker; never detach the caller's view.
    data: data.slice(),
    useSystemFonts: false,
    disableFontFace: true,
    useWorkerFetch: false,
    verbosity: 0,
  });
  const pdf = await loadingTask.promise;
  const pages: PdfPageInfo[] = [];
  const textItems: PdfTextItem[] = [];
  // Painted paths only: `OPS.constructPath` also covers clip paths, which leave
  // no ink on the page and would defeat blank-page detection.
  const paintedPathOperators = new Set([
    OPS.stroke,
    OPS.closeStroke,
    OPS.fill,
    OPS.eoFill,
    OPS.fillStroke,
    OPS.eoFillStroke,
    OPS.closeFillStroke,
    OPS.closeEOFillStroke,
  ]);
  try {
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const parts: string[] = [];
      let textItemCount = 0;
      for (const item of content.items) {
        if (!('str' in item)) continue;
        const textItem = item as PdfjsTextItem;
        // A whitespace-only item is layout, not ink: it must not make an
        // otherwise blank page look painted.
        if (textItem.str.trim().length === 0) continue;
        textItemCount += 1;
        parts.push(textItem.str);
        textItems.push({
          text: textItem.str,
          x: textItem.transform[4] ?? 0,
          y: textItem.transform[5] ?? 0,
          width: textItem.width,
          height: textItem.height,
          pageNumber,
        });
      }
      let imageCount = 0;
      let pathCount = 0;
      let hasOperatorList = true;
      try {
        const operators = await page.getOperatorList();
        for (const fn of operators.fnArray) {
          if (
            fn === OPS.paintImageXObject ||
            fn === OPS.paintInlineImageXObject ||
            fn === OPS.paintImageMaskXObject ||
            fn === OPS.paintImageXObjectRepeat
          ) {
            imageCount += 1;
          } else if (paintedPathOperators.has(fn)) {
            pathCount += 1;
          }
        }
      } catch {
        // Operator-list extraction is optional; text remains authoritative.
        hasOperatorList = false;
      }
      const text = parts.join(' ');
      pages.push({
        pageNumber,
        widthPt: viewport.width,
        heightPt: viewport.height,
        widthMm: (viewport.width * 25.4) / 72,
        heightMm: (viewport.height * 25.4) / 72,
        text,
        textItemCount,
        imageCount,
        pathCount,
        hasOperatorList,
      });
      page.cleanup();
    }
  } finally {
    await loadingTask.destroy();
  }
  const fullText = pages.map((page) => page.text).join('\n');
  // U+FFFD is a substituted glyph; U+0000 is a glyph id that did not map back
  // to a character. Both mean the text layer lost a character.
  const missingGlyphCount = (fullText.match(/[\uFFFD\u0000]/g) ?? []).length;
  return {
    pageCount: pdf.numPages,
    pages,
    text: fullText,
    textItems,
    missingGlyphCount,
  };
}

/**
 * Lowercase, whitespace-collapsed form used by the containment check.
 *
 * Spacing differences between the model text and the extracted text layer are
 * expected (line breaks, cell boundaries, punctuation kerning), but numeric
 * punctuation is content: a decimal point or a page reference must stay one
 * token (`3.14`, `p.2`, `1,000`, `12:30`). A word hyphenated at a line end joins
 * back into the single word the model contains.
 */
export function normalizeText(value: string): string {
  return value
    .replace(/\u00a0/g, ' ')
    .replace(/(\p{L})-\s*(?=\p{L})/gu, '$1')
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/[.,;:!?](?=\S)/g, (mark: string, offset: number, whole: string) => {
      const previous = whole.charAt(offset - 1);
      const next = whole.charAt(offset + 1);
      const numeric = /\d/.test(next)
        ? /[\p{L}\p{N}]/u.test(previous)
        : /\d/.test(previous);
      return numeric ? mark : `${mark} `;
    })
    .trim()
    .toLowerCase();
}

/** How many unrelated tokens may sit between two matched tokens of a phrase. */
const MAX_TOKEN_GAP = 3;

function tokensOf(normalized: string): string[] {
  return normalized.split(' ').filter((token) => token.length > 0);
}

/**
 * Bounded-gap token match: every needle token must appear in order, and no two
 * matched tokens may be more than `MAX_TOKEN_GAP` haystack tokens apart. The
 * window is local, so a phrase cannot be "found" by collecting its words from
 * unrelated parts of the document.
 */
function matchesWithBoundedGaps(
  haystack: readonly string[],
  needle: readonly string[],
): boolean {
  for (let start = 0; start < haystack.length; start += 1) {
    let cursor = start;
    let matchedAll = true;
    for (const token of needle) {
      let gap = 0;
      let matched = false;
      while (cursor < haystack.length && gap <= MAX_TOKEN_GAP) {
        if (haystack[cursor] === token) {
          cursor += 1;
          matched = true;
          break;
        }
        cursor += 1;
        gap += 1;
      }
      if (!matched) {
        matchedAll = false;
        break;
      }
    }
    if (matchedAll) return true;
  }
  return false;
}

export function textContains(extracted: string, expected: string): boolean {
  const haystack = normalizeText(extracted);
  const needle = normalizeText(expected);
  if (needle.length === 0) return true;
  if (haystack.length === 0) return false;
  // Contiguous text (including punctuation-only and single-token needles).
  if (haystack.includes(needle)) return true;
  return matchesWithBoundedGaps(tokensOf(haystack), tokensOf(needle));
}
