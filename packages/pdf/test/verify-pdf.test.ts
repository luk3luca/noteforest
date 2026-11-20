import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * H-19: the PDF verifier had blind spots — a global non-contiguous subsequence
 * fallback in `textContains`, decimals split by `normalizeText`, whitespace-only
 * text items counted as ink, clip-only paths counted as painted paths, missing
 * U+0000 glyphs, and a caller-owned buffer handed to pdfjs.
 *
 * The pdfjs module is replaced so the operator/text classification is tested
 * without a produced PDF.
 */
const pdfjs = vi.hoisted(() => {
  const OPS = {
    paintImageXObject: 1,
    paintInlineImageXObject: 2,
    paintImageMaskXObject: 3,
    paintImageXObjectRepeat: 4,
    constructPath: 5,
    stroke: 6,
    closeStroke: 7,
    fill: 8,
    eoFill: 9,
    fillStroke: 10,
    eoFillStroke: 11,
    closeFillStroke: 12,
    closeEOFillStroke: 13,
    clip: 14,
    eoClip: 15,
  };
  return { OPS, getDocument: vi.fn() };
});

vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({
  OPS: pdfjs.OPS,
  getDocument: pdfjs.getDocument,
}));

const { inspectPdf, normalizeText, textContains } = await import('../src/verifyPdf');

interface FakePageInput {
  text?: string[];
  operators?: number[];
}

interface CapturedDocument {
  view: Uint8Array;
  bytes: Uint8Array;
}

function fakeTextItem(str: string) {
  return { str, transform: [1, 0, 0, 1, 10, 20], width: 25, height: 10 };
}

function installFakePdf(
  input: FakePageInput,
  options: { mutateReceivedData?: boolean } = {},
): { received: CapturedDocument[] } {
  const received: CapturedDocument[] = [];
  pdfjs.getDocument.mockImplementation((documentOptions: { data: Uint8Array }) => {
    received.push({
      view: documentOptions.data,
      bytes: documentOptions.data.slice(),
    });
    if (options.mutateReceivedData === true) documentOptions.data.fill(0);
    return {
      promise: Promise.resolve({
        numPages: 1,
        getPage: async () => ({
          getViewport: () => ({ width: 842, height: 595 }),
          getTextContent: async () => ({
            items: (input.text ?? []).map(fakeTextItem),
          }),
          getOperatorList: async () => ({ fnArray: input.operators ?? [] }),
          cleanup: () => undefined,
        }),
      }),
      destroy: async () => undefined,
    };
  });
  return { received };
}

beforeEach(() => {
  pdfjs.getDocument.mockReset();
});

describe('normalizeText', () => {
  it('keeps decimals and page references as one token', () => {
    expect(normalizeText('The value is 3.14 today')).toBe('the value is 3.14 today');
    expect(normalizeText('See p.2 and 1,000 items at 12:30')).toBe(
      'see p.2 and 1,000 items at 12:30',
    );
  });

  it('normalizes word punctuation and whitespace', () => {
    expect(normalizeText('  Hello ,\nworld  ')).toBe('hello, world');
    expect(normalizeText('End.Next')).toBe('end. next');
    expect(normalizeText('a\u00a0b')).toBe('a b');
  });

  it('joins a word hyphenated across a line break', () => {
    expect(normalizeText('contin-\nuation')).toBe('continuation');
    expect(normalizeText('well-known')).toBe('wellknown');
  });
});

describe('textContains', () => {
  const document = 'Alpha beta gamma delta epsilon zeta eta theta iota kappa';

  it('matches contiguous text regardless of line breaks and case', () => {
    expect(textContains('ALPHA\nbeta   gamma', 'alpha beta gamma')).toBe(true);
    expect(textContains('the value is 3.14 exactly', '3.14')).toBe(true);
  });

  it('matches a hyphenated word split by the text layer', () => {
    expect(textContains('the contin- uation follows', 'continuation follows')).toBe(true);
  });

  it('tolerates a small extraction gap between words', () => {
    expect(textContains('alpha beta ignore ignore gamma', 'alpha beta gamma')).toBe(true);
  });

  it('does not match a phrase whose words are spread across the document', () => {
    // The old fallback accepted this: every token appeared in order somewhere.
    expect(textContains(document, 'alpha kappa')).toBe(false);
    expect(textContains(document, 'beta theta kappa')).toBe(false);
    expect(
      textContains('alpha and then a very long run of unrelated words gamma', 'alpha gamma'),
    ).toBe(false);
  });

  it('does not match a different word order or a word outside the gap bound', () => {
    expect(textContains(document, 'gamma beta')).toBe(false);
    // zeta is four tokens after alpha: beyond the bounded extraction gap.
    expect(textContains(document, 'alpha zeta')).toBe(false);
  });

  it('treats an empty expectation as satisfied and an empty haystack as a miss', () => {
    expect(textContains('anything', '')).toBe(true);
    expect(textContains('', 'anything')).toBe(false);
  });
});

describe('inspectPdf ink classification', () => {
  it('counts only non-whitespace text items', async () => {
    installFakePdf({ text: ['  ', '\t', 'Real text'] });
    const inspection = await inspectPdf(new Uint8Array([1, 2, 3]));
    expect(inspection.pages[0]!.textItemCount).toBe(1);
    expect(inspection.pages[0]!.text).toBe('Real text');
    expect(inspection.textItems).toHaveLength(1);
  });

  it('counts painted paths and ignores clip-only paths', async () => {
    const { OPS } = pdfjs;
    installFakePdf({
      operators: [
        OPS.constructPath,
        OPS.clip,
        OPS.constructPath,
        OPS.stroke,
        OPS.constructPath,
        OPS.fill,
        OPS.constructPath,
        OPS.eoFillStroke,
        OPS.paintImageXObject,
      ],
    });
    const inspection = await inspectPdf(new Uint8Array([1]));
    expect(inspection.pages[0]!.pathCount).toBe(3);
    expect(inspection.pages[0]!.imageCount).toBe(1);
  });

  it('flags both the replacement glyph and an unmapped glyph id', async () => {
    installFakePdf({ text: ['a\uFFFDb', 'c\u0000d', 'fine'] });
    const inspection = await inspectPdf(new Uint8Array([1]));
    expect(inspection.missingGlyphCount).toBe(2);
  });

  it('never hands the caller-owned buffer to pdfjs', async () => {
    // A real transfer detaches the buffer; emulate the strongest case: pdfjs
    // overwrites the view it receives.
    const { received } = installFakePdf({ text: ['Text'] }, { mutateReceivedData: true });
    const input = new Uint8Array([7, 8, 9]);
    await inspectPdf(input);
    expect(received).toHaveLength(1);
    expect(received[0]!.view).not.toBe(input);
    expect(received[0]!.bytes).toEqual(new Uint8Array([7, 8, 9]));
    expect([...input]).toEqual([7, 8, 9]);
  });
});
