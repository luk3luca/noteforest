import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readdir, rm, writeFile, readFile, stat, unlink, cp, mkdtemp, realpath } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { artifactsPath, waitUntil, root } from '../support/harness.mjs';
import { createUiSession } from '../support/ui-session.mjs';
import { multiPageBlocksDocument, pageArrowsDocument, pageCalloutModesDocument, pageDocument, textBlock, writePagePackage } from '../support/page-fixtures.mjs';
import { inspectPdfFile, textContains, normalizeText } from '../../scripts/lib/pdf.mjs';
import { renderPdfPage } from '../../scripts/lib/pdf-raster.mjs';
import { execFileSync } from 'node:child_process';
import { m4c3DimensionedImageDocument, m4c3GateDocument, m4c3Scale300Document, m4c3PackagedSmokeDocument } from '../support/m4c3-fixtures.mjs';
import { tmpdir } from 'node:os';
import { _electron as electron } from 'playwright';

{
// --- m4c2-pdf-export.test.mjs ---
const tempRoot = artifactsPath('m4c2-ui');
const outputRoot = artifactsPath('m4c2', 'export');
const ui = createUiSession({ tempRoot });
const h = ui.harness;
const evidence = [];
let page;

const A5_PORTRAIT = {
  size: 'A5',
  orientation: 'portrait',
  margins: { top: 12, right: 12, bottom: 12, left: 12 },
};
const A5_LANDSCAPE = {
  size: 'A5',
  orientation: 'landscape',
  margins: { top: 12, right: 12, bottom: 12, left: 12 },
};
const A5_STACKED = {
  size: 'A5',
  orientation: 'portrait',
  margins: { top: 46, right: 46, bottom: 46, left: 46 },
};
const LETTER_PORTRAIT = {
  size: 'Letter',
  orientation: 'portrait',
  margins: { top: 12, right: 12, bottom: 12, left: 12 },
};
const LETTER_LANDSCAPE = {
  size: 'Letter',
  orientation: 'landscape',
  margins: { top: 12, right: 12, bottom: 12, left: 12 },
};

async function launch(name) {
  page = await ui.launch(ui.isolated(name));
}

/** Write a real canonical package and open it; Continuous stays the layout. */
async function openPackage(env, name, document) {
  const packagePath = await writePagePackage(env.NOTEFOREST_LIBRARY, name, document);
  const opened = await page.evaluate(
    (path) => window.__noteforestTest.openPath(path),
    packagePath,
  );
  assert.equal(opened, true, 'fixture package opens');
  await page.waitForFunction(
    (path) => window.__noteforestTest.state().activeTab === path,
    packagePath,
    { timeout: 10000 },
  );
  await page.waitForSelector('.nf-editor[data-active="true"] [data-block-card]');
  return packagePath;
}

async function setPageSettings(packagePath, override) {
  return page.evaluate(
    ({ path, value }) => window.__noteforestTest.setPageSettingsOverride(path, value),
    { path: packagePath, value: override },
  );
}

/** Start a real export and poll the main-process job to a terminal state. */
async function exportPdf({ packagePath, outputPath, overwrite }) {
  const started = await page.evaluate(
    (input) => window.noteforest.exportPdf(input),
    { packagePath, outputPath, ...(overwrite === undefined ? {} : { overwrite }) },
  );
  assert.equal(started.ok, true, started.message);
  const job = await waitUntil(
    async () => {
      const current = await page.evaluate(
        (id) => window.noteforest.getExportJob(id),
        started.jobId,
      );
      return current !== null && current.status !== 'running' ? current : false;
    },
    `export ${started.jobId}`,
    120000,
  );
  return job;
}

async function readDirectory(dir) {
  return (await readdir(dir)).sort();
}

async function inspect(outputPath) {
  return inspectPdfFile(outputPath);
}

function assertPageSizes(pdf, job) {
  assert.equal(pdf.pageCount, job.pageCount, 'PDF page count equals the paginator page count');
  assert.equal(pdf.pageCount, pdf.pages.length);
  for (const pdfPage of pdf.pages) {
    assert.ok(
      Math.abs(pdfPage.widthMm - job.pageWidthMm) <= 0.25,
      `page ${pdfPage.pageNumber} width ${pdfPage.widthMm.toFixed(2)} mm matches ${job.pageWidthMm} mm`,
    );
    assert.ok(
      Math.abs(pdfPage.heightMm - job.pageHeightMm) <= 0.25,
      `page ${pdfPage.pageNumber} height ${pdfPage.heightMm.toFixed(2)} mm matches ${job.pageHeightMm} mm`,
    );
    assert.ok(pdfPage.text.trim().length > 0, `page ${pdfPage.pageNumber} is not blank`);
  }
  assert.ok(pdf.text.trim().length > 0, 'the PDF has real extractable text');
  assert.equal(pdf.missingGlyphCount, 0, 'no replacement glyphs');
}

function record(entry) {
  evidence.push({
    at: new Date().toISOString(),
    ...entry,
  });
}

describe('M4c2 PDF export orchestration', () => {
  before(async () => {
    await rm(tempRoot, { recursive: true, force: true });
    await rm(outputRoot, { recursive: true, force: true });
    await mkdir(outputRoot, { recursive: true });
  });

  afterEach(async () => {
    await h.quit();
  });

  after(async () => {
    await writeFile(
      resolve(outputRoot, 'export-evidence.json'),
      JSON.stringify(evidence, null, 2),
      'utf8',
    );
    assert.deepEqual(h.pageErrors, [], `renderer errors: ${h.pageErrors.join('; ')}`);
  });

  it('exports mode A from Continuous without ever mounting the Page view', async () => {
    const env = ui.isolated('m4c2-a');
    await launch('m4c2-a');
    const packagePath = await openPackage(
      env,
      'Export mode A',
      pageCalloutModesDocument(),
    );
    // Continuous is the default surface: no Page Read, no page-model registry.
    assert.equal(await page.locator('.nf-page-view').count(), 0, 'Page view is not mounted');
    const outputPath = resolve(outputRoot, 'mode-a-a4-landscape.pdf');
    const job = await exportPdf({ packagePath, outputPath });
    assert.equal(job.status, 'done', job.error?.message ?? 'export succeeds');
    assert.equal(job.error, null);
    // R2 settle handshake: the hidden window measured, rendered, and observed
    // two animation frames before the job called printToPDF.
    assert.equal(job.rendered, true);
    assert.equal(job.framesSettled, true);
    assert.ok(job.timings.measureMs > 0, 'the hidden window measured the snapshot');
    assert.ok(job.timings.settleMs > 0, 'the hidden window settled fonts/images/frames');
    assert.ok(
      !job.warnings.some((warning) => warning.code === 'frames-not-settled'),
      'the settle handshake did not time out',
    );
    const pdf = await inspect(outputPath);
    assertPageSizes(pdf, job);
    assert.equal(job.pageWidthMm, 297);
    assert.equal(job.pageHeightMm, 210);
    assert.ok(textContains(pdf.text, 'Page callout modes'), 'document title is in the PDF');
    assert.ok(textContains(pdf.text, 'Callout modes'), 'chapter title is in the PDF footer');
    assert.ok(textContains(pdf.text, `Page 1 of ${job.pageCount}`), 'page number is in the PDF');
    assert.ok(textContains(pdf.text, 'eigenvalue'), 'body text is in the PDF');
    assert.deepEqual(await readDirectory(outputRoot), ['mode-a-a4-landscape.pdf']);
    record({
      case: 'mode A',
      pageSetup: job.pageSetup,
      pageCount: job.pageCount,
      pdfPages: pdf.pages.map((item) => ({
        widthMm: Number(item.widthMm.toFixed(2)),
        heightMm: Number(item.heightMm.toFixed(2)),
        chars: item.text.length,
      })),
    });
  });

  it('exports the resolved Page chrome sources and the page-number switch (R2)', async () => {
    const env = ui.isolated('m4c2-chrome');
    await launch('m4c2-chrome');
    const packagePath = await openPackage(
      env,
      'Export chrome',
      pageDocument({
        id: 'export-chrome',
        title: 'Chrome export title',
        chapterTitle: 'Chrome export chapter',
        blocks: [textBlock('chrome', 'Chrome block', 'Chrome export body.')],
      }),
    );
    const defaultPath = resolve(outputRoot, 'chrome-default.pdf');
    const defaults = await exportPdf({ packagePath, outputPath: defaultPath });
    assert.equal(defaults.status, 'done', defaults.error?.message ?? 'default chrome exports');
    const defaultPdf = await inspect(defaultPath);
    assert.ok(
      textContains(defaultPdf.text, 'Chrome export title'),
      'the default header prints the document title',
    );
    assert.ok(
      textContains(defaultPdf.text, 'Chrome export chapter'),
      'the default footer prints the chapter title',
    );
    assert.ok(textContains(defaultPdf.text, 'Page 1 of 1'), 'page 1 is not suppressed');

    await setPageSettings(packagePath, {
      chrome: { header: 'none', footer: 'document', pageNumber: false },
    });
    const customPath = resolve(outputRoot, 'chrome-custom.pdf');
    const custom = await exportPdf({ packagePath, outputPath: customPath });
    assert.equal(custom.status, 'done', custom.error?.message ?? 'custom chrome exports');
    const customPdf = await inspect(customPath);
    assert.ok(
      textContains(customPdf.text, 'Chrome export title'),
      'the document title moves to the footer',
    );
    // The chapter title still appears once as the chapter-start heading at the
    // top of the chapter's first page, but no longer repeats in the footer.
    assert.equal(
      customPdf.text.split('Chrome export chapter').length - 1,
      1,
      'the chapter title appears only as the chapter-start heading when header/footer do not select it',
    );
    assert.equal(
      textContains(customPdf.text, 'Page 1 of 1'),
      false,
      'the page number is off in the PDF too',
    );
    record({
      case: 'chrome',
      defaultPages: defaultPdf.pageCount,
      customPages: customPdf.pageCount,
    });
  });

  it('exports A5 portrait (mode B2) and the explicit stacked geometry', async () => {
    const env = ui.isolated('m4c2-a5');
    await launch('m4c2-a5');
    const packagePath = await openPackage(
      env,
      'Export A5',
      pageCalloutModesDocument(),
    );
    await setPageSettings(packagePath, { setup: A5_PORTRAIT });
    const b2Path = resolve(outputRoot, 'mode-b2-a5-portrait.pdf');
    const b2 = await exportPdf({ packagePath, outputPath: b2Path });
    assert.equal(b2.status, 'done', b2.error?.message ?? 'A5 export succeeds');
    const b2Pdf = await inspect(b2Path);
    assertPageSizes(b2Pdf, b2);
    assert.equal(b2.pageWidthMm, 148);
    assert.equal(b2.pageHeightMm, 210);

    await setPageSettings(packagePath, { setup: A5_LANDSCAPE });
    const a5LandscapePath = resolve(outputRoot, 'a5-landscape.pdf');
    const a5Landscape = await exportPdf({ packagePath, outputPath: a5LandscapePath });
    assert.equal(a5Landscape.status, 'done', a5Landscape.error?.message ?? 'A5 landscape succeeds');
    const a5LandscapePdf = await inspect(a5LandscapePath);
    assertPageSizes(a5LandscapePdf, a5Landscape);
    assert.equal(a5Landscape.pageWidthMm, 210);
    assert.equal(a5Landscape.pageHeightMm, 148);

    await setPageSettings(packagePath, { setup: A5_STACKED, theme: { pagePacking: 'stacked' } });
    const stackedPath = resolve(outputRoot, 'stacked-a5-portrait.pdf');
    const stacked = await exportPdf({ packagePath, outputPath: stackedPath });
    assert.equal(stacked.status, 'done', stacked.error?.message ?? 'stacked export succeeds');
    const stackedPdf = await inspect(stackedPath);
    assertPageSizes(stackedPdf, stacked);
    assert.equal(stacked.pageWidthMm, 148);
    assert.equal(stacked.pageHeightMm, 210);
    assert.ok(textContains(stackedPdf.text, 'eigenvalue'), 'stacked PDF keeps the body text');
    record({
      case: 'A5 B2',
      pageCount: b2.pageCount,
      pdfPages: b2Pdf.pages.map((item) => [Number(item.widthMm.toFixed(2)), Number(item.heightMm.toFixed(2))]),
    });
    record({
      case: 'A5 landscape',
      pageCount: a5Landscape.pageCount,
      pdfPages: a5LandscapePdf.pages.map((item) => [Number(item.widthMm.toFixed(2)), Number(item.heightMm.toFixed(2))]),
    });
    record({
      case: 'A5 stacked',
      pageCount: stacked.pageCount,
      pdfPages: stackedPdf.pages.map((item) => [Number(item.widthMm.toFixed(2)), Number(item.heightMm.toFixed(2))]),
    });
  });

  it('exports the same Page lens at 60% and 120% density (M4e2)', async () => {
    const env = ui.isolated('m4c2-density');
    await launch('m4c2-density');
    const packagePath = await openPackage(
      env,
      'Export density',
      multiPageBlocksDocument(36),
    );
    const results = [];
    for (const [percent, density] of [
      [60, 0.6],
      [120, 1.2],
    ]) {
      await setPageSettings(packagePath, { theme: { density } });
      const outputPath = resolve(outputRoot, `density-${percent}.pdf`);
      const job = await exportPdf({ packagePath, outputPath });
      assert.equal(
        job.status,
        'done',
        job.error?.message ?? `density ${percent}% export succeeds`,
      );
      assert.equal(
        job.error,
        null,
        `density ${percent}% preflight accepts the effective type metrics`,
      );
      assert.ok(
        !job.warnings.some((warning) => warning.code === 'settings-mismatch'),
        `density ${percent}% has no settings mismatch`,
      );
      const pdf = await inspect(outputPath);
      assertPageSizes(pdf, job);
      results.push({ percent, job, pdf });
    }
    const [low, high] = results;
    assert.ok(
      low.job.pageCount <= high.job.pageCount,
      `60% exports no more pages than 120%: ${low.job.pageCount} vs ${high.job.pageCount}`,
    );
    record({
      case: 'density 60/120',
      pages: results.map((item) => ({ density: item.percent, pageCount: item.job.pageCount })),
      textChars: results.map((item) => item.pdf.text.length),
    });
  });

  it('exports advanced typography and advanced layout values from Continuous (Batch C)', async () => {
    const env = ui.isolated('m4c2-advanced');
    await launch('m4c2-advanced');
    const packagePath = await openPackage(
      env,
      'Export advanced',
      multiPageBlocksDocument(24),
    );
    await setPageSettings(packagePath, {
      theme: {
        bodyPt: 11,
        bodyLine: 1.5,
        heading1Pt: 18,
        heading2Pt: 15,
        heading3Pt: 12,
        codePt: 9,
        codeLine: 1.4,
        tablePt: 9,
        tableLine: 1.3,
        labelPt: 10,
        minContentWidth: 180,
        cardPadding: 14,
        cardBorder: 2,
        segmentGap: 6,
        siblingGap: 20,
        calloutGap: 22,
        wrapIndent: 22,
        maxWrapIndent: 64,
        childIndent: 34,
        maxCardWidth: 360,
        density: 0.8,
      },
    });
    const outputPath = resolve(outputRoot, 'advanced-typography-layout.pdf');
    const job = await exportPdf({ packagePath, outputPath });
    assert.equal(job.status, 'done', job.error?.message ?? 'advanced export succeeds');
    assert.equal(job.error, null);
    assert.ok(
      !job.warnings.some((warning) => warning.code === 'settings-mismatch'),
      'advanced values do not change the settings identity',
    );
    assert.equal(job.pageWidthMm, 297);
    assert.equal(job.pageHeightMm, 210);
    const pdf = await inspect(outputPath);
    assertPageSizes(pdf, job);
    assert.ok(textContains(pdf.text, 'Continuous markers'), 'the document title is in the PDF');
    assert.ok(
      textContains(pdf.text, 'A short top-level block'),
      'the body text survives the advanced type/storage lenses',
    );
    record({
      case: 'advanced typography/layout',
      pageCount: job.pageCount,
      pdfPages: pdf.pages.map((item) => [Number(item.widthMm.toFixed(2)), Number(item.heightMm.toFixed(2))]),
    });
  });

  it('exports Letter portrait and landscape with the matching PDF geometry', async () => {
    const env = ui.isolated('m4c2-letter');
    await launch('m4c2-letter');
    const packagePath = await openPackage(env, 'Export Letter', pageCalloutModesDocument());
    await setPageSettings(packagePath, { setup: LETTER_PORTRAIT });
    const portraitPath = resolve(outputRoot, 'letter-portrait.pdf');
    const portrait = await exportPdf({ packagePath, outputPath: portraitPath });
    assert.equal(portrait.status, 'done', portrait.error?.message ?? 'Letter portrait succeeds');
    const portraitPdf = await inspect(portraitPath);
    assertPageSizes(portraitPdf, portrait);
    assert.equal(portrait.pageWidthMm, 215.9);
    assert.equal(portrait.pageHeightMm, 279.4);

    await setPageSettings(packagePath, { setup: LETTER_LANDSCAPE });
    const landscapePath = resolve(outputRoot, 'letter-landscape.pdf');
    const landscape = await exportPdf({ packagePath, outputPath: landscapePath });
    assert.equal(landscape.status, 'done', landscape.error?.message ?? 'Letter landscape succeeds');
    const landscapePdf = await inspect(landscapePath);
    assertPageSizes(landscapePdf, landscape);
    assert.equal(landscape.pageWidthMm, 279.4);
    assert.equal(landscape.pageHeightMm, 215.9);
    record({
      case: 'Letter portrait',
      pageCount: portrait.pageCount,
      pdfPages: portraitPdf.pages.map((item) => [Number(item.widthMm.toFixed(2)), Number(item.heightMm.toFixed(2))]),
    });
    record({
      case: 'Letter landscape',
      pageCount: landscape.pageCount,
      pdfPages: landscapePdf.pages.map((item) => [Number(item.widthMm.toFixed(2)), Number(item.heightMm.toFixed(2))]),
    });
  });

  it('includes unsaved edits and enforces the explicit overwrite policy', async () => {
    const env = ui.isolated('m4c2-unsaved');
    await launch('m4c2-unsaved');
    const packagePath = await openPackage(
      env,
      'Export unsaved',
      pageDocument({
        id: 'export-unsaved',
        title: 'Unsaved export',
        chapterTitle: 'Draft',
        blocks: [textBlock('intro', 'Intro', 'A saved paragraph before the export.')],
      }),
    );
    const chapterId = (await ui.structure()).chapters[0].id;
    await ui.applyCommand({
      type: 'block.create',
      blockId: 'unsaved-block',
      content: {
        type: 'doc',
        children: [
          {
            type: 'paragraph',
            children: [{ type: 'text', text: 'An unsaved export paragraph with a unique phrase.' }],
          },
        ],
      },
      placement: { kind: 'top-level', chapterId },
    });
    const runtime = await page.evaluate(() => {
      const state = window.__noteforestTest.state();
      return state.runtimes.find((item) => item.packagePath === state.activeTab);
    });
    assert.equal(runtime.dirty, true, 'the fixture has unsaved changes');

    const outputPath = resolve(outputRoot, 'unsaved-revision.pdf');
    const job = await exportPdf({ packagePath, outputPath });
    assert.equal(job.status, 'done', job.error?.message ?? 'unsaved export succeeds');
    assert.equal(job.revision, runtime.revision, 'the export reports the current revision');
    const pdf = await inspect(outputPath);
    assertPageSizes(pdf, job);
    assert.ok(
      textContains(pdf.text, 'unique phrase'),
      'the unsaved paragraph is in the exported PDF',
    );

    // Write the same path again: explicit overwrite is required, and a refused
    // export never touches the existing file.
    const refused = await exportPdf({ packagePath, outputPath });
    assert.equal(refused.status, 'failed');
    assert.equal(refused.error.code, 'output-exists');
    const kept = await inspect(outputPath);
    assertPageSizes(kept, job);

    const replaced = await exportPdf({ packagePath, outputPath, overwrite: true });
    assert.equal(replaced.status, 'done', replaced.error?.message ?? 'overwrite succeeds');
    assert.equal(replaced.overwrite, true);
    assert.ok((await readDirectory(outputRoot)).every((name) => !name.endsWith('.partial')));
    record({
      case: 'unsaved revision',
      revision: job.revision,
      pageCount: job.pageCount,
    });
  });

  it('cancels a running export without leaving a partial file', async () => {
    const env = ui.isolated('m4c2-cancel');
    await launch('m4c2-cancel');
    const packagePath = await openPackage(
      env,
      'Export cancel',
      pageCalloutModesDocument(),
    );
    const outputPath = resolve(outputRoot, 'cancelled.pdf');
    const started = await page.evaluate(
      (input) => window.noteforest.exportPdf(input),
      { packagePath, outputPath },
    );
    assert.equal(started.ok, true, started.message);
    const accepted = await page.evaluate(
      (jobId) => window.noteforest.cancelExport(jobId),
      started.jobId,
    );
    assert.equal(accepted, true, 'the running export accepts cancellation');
    const job = await waitUntil(
      async () => {
        const current = await page.evaluate(
          (id) => window.noteforest.getExportJob(id),
          started.jobId,
        );
        return current !== null && current.status !== 'running' ? current : false;
      },
      'cancelled export',
      30000,
    );
    assert.equal(job.status, 'cancelled');
    assert.equal(job.error.code, 'cancelled');
    const names = await readDirectory(outputRoot);
    assert.ok(!names.includes('cancelled.pdf'), 'no output file after cancellation');
    assert.ok(names.every((name) => !name.endsWith('.partial')), 'no temp file after cancellation');
    record({ case: 'cancelled', status: job.status, outputFiles: names.length });
  });

  it('refuses a document whose tall paragraph would be clipped and names the block', async () => {
    const env = ui.isolated('m4c2-preflight');
    await launch('m4c2-preflight');
    const packagePath = await openPackage(
      env,
      'Export blocked',
      pageDocument({
        id: 'export-blocked',
        title: 'Blocked export',
        chapterTitle: 'Blocked',
        blocks: [textBlock('tall', 'Tall block', 'word '.repeat(4000))],
      }),
    );
    await setPageSettings(packagePath, { setup: A5_PORTRAIT });
    const outputPath = resolve(outputRoot, 'blocked.pdf');
    const job = await exportPdf({ packagePath, outputPath });
    assert.equal(job.status, 'failed');
    assert.equal(job.error.code, 'preflight-blocked');
    // C-16.5: the message is the short outcome; the warning record names the
    // affected block (no id or engine word in the user-facing line).
    assert.equal(job.error.message, 'Export blocked: A block doesn’t fit the page.');
    assert.ok(
      job.error.details.some(
        (detail) => detail.kind === 'blocking-defect' && detail.blockTitle === 'Tall block',
      ),
      'the blocking defect names the affected block',
    );
    const names = await readDirectory(outputRoot);
    assert.ok(!names.includes('blocked.pdf'), 'no PDF is written for a blocked document');
    assert.ok(names.every((name) => !name.endsWith('.partial')), 'no temp file for a blocked document');
    record({ case: 'preflight blocked', error: job.error });
  });

  it('exports with a missing-asset placeholder and surfaces the warning', async () => {
    const env = ui.isolated('m4c2-missing-asset');
    await launch('m4c2-missing-asset');
    const packagePath = await openPackage(
      env,
      'Export missing asset',
      pageDocument({
        id: 'export-missing-asset',
        title: 'Missing asset export',
        chapterTitle: 'Assets',
        blocks: [
          textBlock('intro', 'Intro', 'A paragraph beside a missing figure.'),
          {
            id: 'lost',
            label: 'Lost figure',
            content: {
              type: 'doc',
              children: [
                {
                  type: 'image',
                  attrs: { assetId: 'missing-asset-id', alt: 'Lost diagram' },
                },
              ],
            },
          },
        ],
      }),
    );
    const outputPath = resolve(outputRoot, 'missing-asset.pdf');
    const job = await exportPdf({ packagePath, outputPath });
    assert.equal(job.status, 'done', job.error?.message ?? 'missing-asset export succeeds');
    assert.ok(
      job.warnings.some((warning) => warning.kind === 'asset'),
      'the missing asset is surfaced on the job',
    );
    const pdf = await inspect(outputPath);
    assertPageSizes(pdf, job);
    record({ case: 'missing asset', warnings: job.warnings });
  });

  it('exports the primary arrow with its shaft ending at the head base (VF item 4)', async () => {
    const env = ui.isolated('vf-arrow-pdf');
    await launch('vf-arrow-pdf');
    const packagePath = await openPackage(env, 'VF arrow PDF', pageArrowsDocument());

    // Read the arrow's page-local position from the real Page surface, then
    // export from Continuous. The ratio contentPx → paper mm is uniform, so the
    // PDF raster can be probed at the same point.
    await page.keyboard.press('Meta+3');
    await page.waitForSelector('.nf-editor[data-active="true"] .nf-page-view');
    await page.waitForFunction(
      () =>
        document
          .querySelector('.nf-editor[data-active="true"] .nf-page-view')
          ?.getAttribute('data-ready') === 'true',
      undefined,
      { timeout: 30000 },
    );
    const pageArrow = await page.evaluate(() => {
      const view = document.querySelector('.nf-editor[data-active="true"] .nf-page-view');
      const edge = view?.querySelector('[data-page-edge-id="branch-direct"]');
      const content = view?.querySelector('.nf-page-sheet[data-page-current="true"] [data-page-content]');
      if (edge === null || edge === undefined || content === null || content === undefined) {
        return null;
      }
      const [x, y] = (edge.getAttribute('data-page-edge-tip') ?? '').split(',').map(Number);
      return {
        tip: { x, y },
        content: {
          width: Number.parseFloat(content.style.width),
          height: Number.parseFloat(content.style.height),
        },
        arrow: edge.getAttribute('data-page-edge-arrow') ?? '',
        pathD: edge.querySelector('.nf-page-edge-path')?.getAttribute('d') ?? '',
      };
    });
    assert.ok(pageArrow !== null, 'Page Read renders the primary arrow');
    assert.equal(pageArrow.arrow, 'right', 'the arrow enters the child from the left');
    // The rendered shaft ends one arrow length before the tip.
    const endMatch = pageArrow.pathD.match(/(?:L|M) (-?[\d.]+) (-?[\d.]+)\s*$/);
    assert.ok(endMatch !== null, 'the shaft path ends with a line command');
    assert.ok(
      Math.abs(Number(endMatch[1]) - (pageArrow.tip.x - 6)) <= 0.02,
      'the Page Read shaft ends at the arrow base',
    );
    await page.keyboard.press('Meta+2');
    await page.waitForSelector('.nf-editor[data-active="true"] [data-block-card]');

    const outputPath = resolve(outputRoot, 'vf-arrow.pdf');
    const job = await exportPdf({ packagePath, outputPath });
    assert.equal(job.status, 'done', job.error?.message ?? 'arrow export succeeds');
    const pdf = await inspect(outputPath);
    assertPageSizes(pdf, job);

    const { margins } = job.pageSetup;
    const contentWidthMm = job.pageWidthMm - margins.left - margins.right;
    const contentHeightMm = job.pageHeightMm - margins.top - margins.bottom;
    const mmPerContentPx = contentWidthMm / pageArrow.content.width;
    assert.ok(
      Math.abs(pageArrow.content.height * mmPerContentPx - contentHeightMm) < 0.01,
      'the page content box maps uniformly to the paper',
    );

    const raster = await renderPdfPage(outputPath, 1, 400);
    const px = (contentPx) => contentPx * mmPerContentPx * raster.pixelsPerMm;
    const tip = {
      x: (margins.left + pageArrow.tip.x * mmPerContentPx) * raster.pixelsPerMm,
      y: (margins.top + pageArrow.tip.y * mmPerContentPx) * raster.pixelsPerMm,
    };
    // The 6 x 6 content-px head, plus the shaft run just before it.
    const box = {
      x: tip.x - px(8),
      y: tip.y - px(3.4),
      width: px(8),
      height: px(6.8),
    };
    // The head's own fill level: the most common ink value in the box (paper
    // and the antialiased rim are excluded, so a mis-mapped point finds no ink).
    const histogram = new Map();
    let ink = 0;
    for (let x = Math.round(box.x); x <= Math.round(box.x + box.width); x += 1) {
      for (let y = Math.round(box.y); y <= Math.round(box.y + box.height); y += 1) {
        const { r } = raster.pixel(x, y);
        if (r > 200) continue;
        ink += 1;
        const bucket = Math.round(r / 4) * 4;
        histogram.set(bucket, (histogram.get(bucket) ?? 0) + 1);
      }
    }
    const fillLevel = [...histogram.entries()].sort((left, right) => right[1] - left[1])[0];
    assert.ok(fillLevel !== undefined && ink > 100, `the head box holds ink (${ink} px)`);
    assert.ok(
      fillLevel[0] < 120,
      `the head fill is a dark grey (level ${fillLevel?.[0]})`,
    );
    let deepest = Number.NEGATIVE_INFINITY;
    // Any pixel darker than the head fill is shaft ink showing through the
    // translucent head (0.88 over 0.95). It may exist only at the base: the
    // round cap is 0.625 px, so nothing darker may appear inside the head.
    for (let x = Math.round(box.x); x <= Math.round(box.x + box.width); x += 1) {
      for (let y = Math.round(box.y); y <= Math.round(box.y + box.height); y += 1) {
        if (raster.pixel(x, y).r <= fillLevel[0] - 6) deepest = Math.max(deepest, x);
      }
    }
    assert.ok(
      deepest === Number.NEGATIVE_INFINITY || tip.x - deepest >= px(5.5),
      `no darker band inside the head (deepest darker pixel ${(tip.x - deepest).toFixed(1)} px before the tip, base is ${px(6).toFixed(1)} px)`,
    );
    await raster.cropPng(artifactsPath('vf-release-fixes', 'arrow-pdf-200.png'), {
      x: tip.x - px(26),
      y: tip.y - px(14),
      width: px(34),
      height: px(28),
    });
    record({
      case: 'arrow shaft',
      tip: pageArrow.tip,
      headFillLevel: fillLevel?.[0] ?? null,
      deepestDarkerPxBeforeTip: Number.isFinite(deepest) ? Number((tip.x - deepest).toFixed(1)) : null,
      basePx: Number(px(6).toFixed(1)),
    });
  });
});
}

{
// --- m4c3-pdf-gate.test.mjs ---
const tempRoot = artifactsPath('m4c3-ui');
const outputRoot = artifactsPath('m4c3', 'gate');
const rasterRoot = artifactsPath('m4c3', 'raster');
const ui = createUiSession({ tempRoot });
const h = ui.harness;
const evidence = [];
let page;

const A4_PORTRAIT = {
  size: 'A4',
  orientation: 'portrait',
  margins: { top: 20, right: 20, bottom: 20, left: 20 },
};
const A5_LANDSCAPE = {
  size: 'A5',
  orientation: 'landscape',
  margins: { top: 12, right: 12, bottom: 12, left: 12 },
};
const LETTER_PORTRAIT = {
  size: 'Letter',
  orientation: 'portrait',
  margins: { top: 12, right: 12, bottom: 12, left: 12 },
};

async function launch(name) {
  page = await ui.launch(ui.isolated(name));
}

async function openPackage(env, name, document, assetFiles = {}) {
  const packagePath = await writePagePackage(
    env.NOTEFOREST_LIBRARY,
    name,
    document,
    assetFiles,
  );
  const opened = await page.evaluate(
    (path) => window.__noteforestTest.openPath(path),
    packagePath,
  );
  assert.equal(opened, true, 'fixture package opens');
  await page.waitForFunction(
    (path) => window.__noteforestTest.state().activeTab === path,
    packagePath,
    { timeout: 20000 },
  );
  await page.waitForSelector('.nf-editor[data-active="true"] [data-block-card]', {
    timeout: 20000,
  });
  return packagePath;
}

async function setPageSettings(packagePath, override) {
  return page.evaluate(
    ({ path, value }) => window.__noteforestTest.setPageSettingsOverride(path, value),
    { path: packagePath, value: override },
  );
}

async function exportPdf({ packagePath, outputPath, overwrite }) {
  const started = await page.evaluate(
    (input) => window.noteforest.exportPdf(input),
    { packagePath, outputPath, ...(overwrite === undefined ? {} : { overwrite }) },
  );
  assert.equal(started.ok, true, started.message);
  return waitUntil(
    async () => {
      const current = await page.evaluate(
        (id) => window.noteforest.getExportJob(id),
        started.jobId,
      );
      return current !== null && current.status !== 'running' ? current : false;
    },
    `export ${started.jobId}`,
    180000,
  );
}

async function inspect(path) {
  return inspectPdfFile(path);
}

function assertPageSizes(pdf, job) {
  assert.equal(pdf.pageCount, job.pageCount, 'PDF page count equals the paginator page count');
  assert.equal(pdf.pageCount, pdf.pages.length);
  for (const pdfPage of pdf.pages) {
    assert.ok(
      Math.abs(pdfPage.widthMm - job.pageWidthMm) <= 0.25,
      `page ${pdfPage.pageNumber} width ${pdfPage.widthMm.toFixed(2)} mm matches ${job.pageWidthMm} mm`,
    );
    assert.ok(
      Math.abs(pdfPage.heightMm - job.pageHeightMm) <= 0.25,
      `page ${pdfPage.pageNumber} height ${pdfPage.heightMm.toFixed(2)} mm matches ${job.pageHeightMm} mm`,
    );
    assert.ok(
      pdfPage.textItemCount > 0 || pdfPage.imageCount > 0 || pdfPage.pathCount > 0,
      `page ${pdfPage.pageNumber} is not blank`,
    );
  }
  assert.equal(pdf.missingGlyphCount, 0, 'no replacement glyphs');
}

function assertSentinels(pdf, expected, label) {
  for (const text of expected) {
    assert.ok(textContains(pdf.text, text), `${label}: PDF contains "${text}"`);
  }
}

function hasContentType(node, type) {
  if (node.type === type) return true;
  return (node.children ?? []).some((child) => hasContentType(child, type));
}

function firstBlockPage(modelPages, document, predicate) {
  const blockIds = new Set(
    Object.entries(document.blocks)
      .filter(([, block]) => predicate(block.content))
      .map(([blockId]) => blockId),
  );
  return modelPages.find((modelPage) =>
    modelPage.blockIds.some((blockId) => blockIds.has(blockId)),
  );
}

function pxToMm(value) {
  return (value * 25.4) / 96;
}

function matchTextItem(pdfPage, textItems, expected, expectedX, expectedTop) {
  const needle = normalizeText(expected);
  if (needle.length === 0) return null;
  return textItems
    .filter((item) => {
      const value = normalizeText(item.text);
      return (
        value === needle ||
        value.startsWith(needle) ||
        needle.startsWith(value)
      );
    })
    .map((item) => {
      const xMm = (item.x * 25.4) / 72;
      const topMm =
        pdfPage.heightMm - (item.y * 25.4) / 72 - (item.height * 25.4) / 72;
      return { ...item, xMm, topMm, distance: Math.hypot(xMm - expectedX, topMm - expectedTop) };
    })
    .sort((left, right) => left.distance - right.distance)[0] ?? null;
}

async function waitPageReady() {
  await page.waitForFunction(
    () => {
      const view = document.querySelector('.nf-editor[data-active="true"] .nf-page-view');
      return (
        view !== null &&
        view.getAttribute('data-ready') === 'true' &&
        view.getAttribute('data-updating') === 'false'
      );
    },
    undefined,
    { timeout: 60000 },
  );
}

async function showPageReadActualSize() {
  await page.keyboard.press('Meta+3');
  await page.waitForSelector('.nf-editor[data-active="true"] .nf-page-view');
  await waitPageReady();
  // ⌘0 is the rest state: fit width, which reads 100 %. The paper fills the
  // viewport, so the gate reads the same geometry the PDF prints.
  await page.keyboard.press('Meta+0');
  await page.waitForFunction(
    () => {
      const view = document.querySelector('.nf-editor[data-active="true"] .nf-page-view');
      return (
        view !== null &&
        view.getAttribute('data-page-zoom') === '100' &&
        view.getAttribute('data-page-fit') === 'width'
      );
    },
    undefined,
    { timeout: 10000 },
  );
  await ui.ensureInteractionMode('read');
}

async function currentPageNumber() {
  return Number(
    await page.locator('.nf-editor[data-active="true"] .nf-page-view').getAttribute(
      'data-current-page',
    ),
  );
}

/** Scroll to one page start through the jump surface. */
async function gotoPage(target) {
  await ui.gotoPage(target);
  await ui.waitCurrentPage(target);
}

async function readPageGeometry() {
  return page.evaluate(() => {
    const sheet = document.querySelector(
      '.nf-editor[data-active="true"] .nf-page-sheet[data-page-current="true"]',
    );
    if (sheet === null) return null;
    const sheetRect = sheet.getBoundingClientRect();
    // The surface is a scale of the page model (100 % is fit width), so the
    // measured boxes are divided by the same scale before mm conversion. The
    // parity check stays a page-model check, not a window-size check.
    const scale = sheetRect.width / Number(sheet.getAttribute('data-page-width-px'));
    const box = (element) => {
      if (element === null) return null;
      const rect = element.getBoundingClientRect();
      return {
        text: (element.textContent ?? '').trim(),
        x: (rect.left - sheetRect.left) / scale,
        y: (rect.top - sheetRect.top) / scale,
      };
    };
    return {
      labels: [...sheet.querySelectorAll('[data-fragment-block] .nf-label')].map(box),
      headerTitle: box(sheet.querySelector('.nf-page-header-text')),
      footerText: box(sheet.querySelector('.nf-page-footer-text')),
      footerNumber: box(sheet.querySelector('.nf-page-footer-number')),
      edges: sheet.querySelectorAll('[data-page-edge-id]').length,
      trunks: sheet.querySelectorAll('[data-page-trunk-id]').length,
      scale,
      width: sheetRect.width / scale,
      height: sheetRect.height / scale,
    };
  });
}

function assertLabelParity(pdf, pdfPage, geometry, label) {
  const checks = [
    ...geometry.labels.map((item) => ({ ...item, kind: 'label' })),
    ...(geometry.headerTitle === null
      ? []
      : [{ ...geometry.headerTitle, kind: 'header-title' }]),
    ...(geometry.footerText === null
      ? []
      : [{ ...geometry.footerText, kind: 'footer-text' }]),
    ...(geometry.footerNumber === null
      ? []
      : [{ ...geometry.footerNumber, kind: 'footer-number' }]),
  ];
  let maxDelta = 0;
  let checked = 0;
  for (const item of checks) {
    if (item.text.length === 0) continue;
    const expectedX = pxToMm(item.x);
    const expectedTop = pxToMm(item.y);
    const match = matchTextItem(
      pdfPage,
      pdf.textItems.filter((textItem) => textItem.pageNumber === pdfPage.pageNumber),
      item.text,
      expectedX,
      expectedTop,
    );
    assert.ok(match !== null, `${label}: PDF has text "${item.text}"`);
    const deltaX = Math.abs(match.xMm - expectedX);
    const deltaY = Math.abs(match.topMm - expectedTop);
    maxDelta = Math.max(maxDelta, deltaX, deltaY);
    assert.ok(
      deltaX <= 1.0 && deltaY <= 1.0,
      `${label}: "${item.text}" delta ${deltaX.toFixed(2)}/${deltaY.toFixed(2)} mm <= 1.0 mm`,
    );
    checked += 1;
  }
  assert.ok(checked > 0, `${label}: at least one text geometry item checked`);
  return { checked, maxDeltaMm: Number(maxDelta.toFixed(2)) };
}

/** Embedded font programs are visible in the PDF object dictionaries. */
async function assertEmbeddedFonts(pdfPath) {
  const latin = (await readFile(pdfPath)).toString('latin1');
  const fontObjects = (latin.match(/\/Type\s*\/Font/g) ?? []).length;
  const fontFiles = (latin.match(/\/FontFile[23]?/g) ?? []).length;
  assert.ok(fontObjects > 0, 'the PDF has font objects');
  assert.ok(fontFiles > 0, 'the PDF embeds font programs');
  return { fontObjects, fontFiles };
}

/** Content labels stay inside the resolved page margins. */
function assertContentMargins(geometry, job, label) {
  const mmToPx = 96 / 25.4;
  const left = job.pageSetup.margins.left * mmToPx;
  const right = job.pageSetup.margins.right * mmToPx;
  const top = job.pageSetup.margins.top * mmToPx;
  const bottom = job.pageSetup.margins.bottom * mmToPx;
  for (const item of geometry.labels) {
    assert.ok(item.x >= left - 1, `${label}: "${item.text}" left ${item.x.toFixed(1)} >= ${left.toFixed(1)}`);
    assert.ok(
      item.x <= geometry.width - right + 1,
      `${label}: "${item.text}" right ${item.x.toFixed(1)} <= ${(geometry.width - right).toFixed(1)}`,
    );
    assert.ok(item.y >= top - 1, `${label}: "${item.text}" top ${item.y.toFixed(1)} >= ${top.toFixed(1)}`);
    assert.ok(
      item.y <= geometry.height - bottom + 1,
      `${label}: "${item.text}" bottom ${item.y.toFixed(1)} <= ${(geometry.height - bottom).toFixed(1)}`,
    );
  }
}

function rasterize(pdfPath, prefix, pages) {
  execFileSync(
    process.execPath,
    [resolve(root, 'scripts/raster-pdf.mjs'), pdfPath, prefix, '150', pages],
    { stdio: 'pipe' },
  );
}

function record(entry) {
  evidence.push({ at: new Date().toISOString(), ...entry });
}

describe('M4c3 PDF gate', () => {
  before(async () => {
    await rm(tempRoot, { recursive: true, force: true });
    await rm(outputRoot, { recursive: true, force: true });
    await rm(rasterRoot, { recursive: true, force: true });
    await mkdir(outputRoot, { recursive: true });
    await mkdir(rasterRoot, { recursive: true });
  });

  afterEach(async () => {
    await h.quit();
  });

  after(async () => {
    await writeFile(
      resolve(outputRoot, 'gate-evidence.json'),
      JSON.stringify(evidence, null, 2),
      'utf8',
    );
    assert.deepEqual(h.pageErrors, [], `renderer errors: ${h.pageErrors.join('; ')}`);
  });

  it('exports the 50+ page A4 gate fixture and proves the page matrix', async () => {
    const env = ui.isolated('m4c3-gate');
    await launch('m4c3-gate');
    const { document, assetFiles } = await m4c3GateDocument();
    const packagePath = await openPackage(env, 'M4c3 gate', document, assetFiles);
    await setPageSettings(packagePath, { setup: A4_PORTRAIT });
    const outputPath = resolve(outputRoot, 'gate-a4-portrait.pdf');
    const job = await exportPdf({ packagePath, outputPath });
    assert.equal(job.status, 'done', job.error?.message ?? 'gate export succeeds');
    assert.equal(job.error, null);
    assert.ok(job.pageCount >= 50, `gate derives at least 50 pages (got ${job.pageCount})`);
    assert.equal(job.pageWidthMm, 210);
    assert.equal(job.pageHeightMm, 297);
    assert.equal(job.rendered, true);
    assert.equal(job.framesSettled, true);
    assert.equal(job.imagesSettled, true);
    assert.equal(job.fontsSettled, true);
    assert.ok(!job.warnings.some((warning) => warning.code === 'console-error'));
    assert.ok(job.timings.measureMs > 0);
    assert.ok(job.timings.settleMs > 0);

    const pdf = await inspect(outputPath);
    assertPageSizes(pdf, job);
    assert.ok(pdf.pageCount >= 50, `PDF has at least 50 pages (got ${pdf.pageCount})`);
    assert.ok(pdf.text.trim().length > 0, 'the PDF has real extractable text');
    const fonts = await assertEmbeddedFonts(outputPath);
    assert.ok(pdf.text.includes('continues on page'), 'continuation markers are printed');
    assert.ok(pdf.text.includes('continued from page'), 'ghost markers are printed');
    assertSentinels(
      pdf,
      [
        'Linear algebra — a long reader',
        'Chapter 1',
        'Chapter 2',
        'Chapter 3',
        'Chapter 4 — gate matrix',
        'Chapter 5 — extended notes',
        'Extended note 70',
        'Gate heading level one',
        'Gate heading level two',
        'Gate heading level three',
        'A quoted sentence that must survive the page gate.',
        '# continuation section 1',
        'continuation_2 = transform(matrix, vector_2)',
        'Eigenvalue',
        'Missing forest plot',
        'Missing gate figure',
        'A callout anchored to the first image region.',
        'A callout anchored to a point on the image.',
      ],
      'gate',
    );
    assert.ok(pdf.text.includes('λ'), 'display/inline lambda is vector text');
    assert.ok(pdf.text.includes('∑'), 'display sum is vector text');
    const missingLabels = Object.values(document.blocks)
      .map((block) => block.label)
      .filter(
        (label) =>
          typeof label === 'string' &&
          label.length > 0 &&
          !textContains(pdf.text, label),
      );
    assert.deepEqual(
      missingLabels,
      [],
      `every block label is printed (missing: ${missingLabels.slice(0, 8).join(', ')})`,
    );
    assert.ok(
      pdf.pages.some((item) => item.imageCount > 0),
      'the real forest image is embedded',
    );
    assert.ok(
      pdf.pages.some((item) => item.pathCount > 0),
      'the PDF contains vector arrows/trunks',
    );
    const missingPage = pdf.pages.find((item) => textContains(item.text, 'Missing gate figure'));
    assert.ok(missingPage !== undefined, 'the missing dimensioned image prints the placeholder');
    assert.equal(missingPage.imageCount, 0, 'the missing asset prints no broken-image XObject');

    const warningCodes = job.warnings.map((warning) => warning.code);
    assert.ok(warningCodes.includes('missing-asset'), 'missing assets are surfaced');
    assert.ok(warningCodes.includes('anchor-warning'), 'the broken anchor is surfaced');
    assert.ok(
      job.warnings.some(
        (warning) =>
          warning.kind === 'anchor' && warning.blockId === 'm4c3-broken-parent',
      ),
      'the broken anchor names its block',
    );
    assert.ok(
      !warningCodes.includes('images-not-settled') && !warningCodes.includes('fonts-not-settled'),
      'the gate export settled every image and font',
    );
    assert.ok(
      !warningCodes.includes('textless-page'),
      'no page is textless on the gate fixture',
    );
    assert.deepEqual(
      (await readdir(outputRoot)).filter((name) => name.endsWith('.partial')),
      [],
    );

    const file = await stat(outputPath);
    rasterize(outputPath, resolve(rasterRoot, 'gate-a4'), '1,2');
    record({
      case: 'A4 portrait gate',
      pageCount: job.pageCount,
      pageSetup: job.pageSetup,
      pdfPages: pdf.pages.length,
      pdfBytes: file.size,
      textChars: pdf.text.length,
      imagePages: pdf.pages.filter((item) => item.imageCount > 0).length,
      vectorPages: pdf.pages.filter((item) => item.pathCount > 0).length,
      fonts,
      warnings: job.warnings,
      timings: job.timings,
    });

    // Page Read vs PDF text geometry at the ADR 1.0 mm gate on representative
    // pages: first, a continuation, the image page, the table page, and last.
    await showPageReadActualSize();
    const modelPages = await page.evaluate(() => window.__noteforestTest.pageModelPages());
    assert.ok(Array.isArray(modelPages), 'Page Read exposes its derived page model');
    assert.equal(modelPages.length, job.pageCount, 'Page Read page count equals the export');
    const continuationPage = modelPages.find(
      (modelPage) => modelPage.continuationIn > 0 || modelPage.continuationOut > 0,
    );
    assert.ok(continuationPage !== undefined, 'the gate has a continuation page');
    const imagePage = modelPages.find((modelPage) =>
      modelPage.blockIds.includes('m4c3-image-regions'),
    );
    assert.ok(imagePage !== undefined, 'the gate has an image page');
    const tableBlockIds = Object.entries(document.blocks)
      .filter(([, block]) => hasContentType(block.content, 'table'))
      .map(([blockId]) => blockId);
    const tablePage = firstBlockPage(modelPages, document, (content) =>
      hasContentType(content, 'table'),
    );
    assert.ok(tablePage !== undefined, 'the gate has a table page');
    const tablePages = modelPages.filter((modelPage) =>
      modelPage.blockIds.some((blockId) => tableBlockIds.includes(blockId)),
    );
    assert.ok(tablePages.length >= 2, 'the table crosses at least two pages');
    const continuationCodePages = modelPages.filter((modelPage) =>
      modelPage.blockIds.includes('m4c3-continuation-child'),
    );
    assert.ok(
      continuationCodePages.length >= 2,
      'the long anchored code branch continues across pages',
    );
    const representatives = [
      modelPages[0],
      continuationPage,
      imagePage,
      tablePage,
      modelPages.at(-1),
    ].filter(
      (modelPage, index, list) =>
        modelPage !== undefined &&
        list.findIndex((candidate) => candidate?.pageNumber === modelPage.pageNumber) === index,
    );
    const parity = [];
    for (const modelPage of representatives) {
      await gotoPage(modelPage.pageNumber);
      const geometry = await readPageGeometry();
      assert.ok(geometry !== null, `page ${modelPage.pageNumber} geometry is readable`);
      assertContentMargins(geometry, job, `margins page ${modelPage.pageNumber}`);
      const result = assertLabelParity(
        pdf,
        pdf.pages[modelPage.pageNumber - 1],
        geometry,
        `parity page ${modelPage.pageNumber}`,
      );
      parity.push({
        pageNumber: modelPage.pageNumber,
        edges: geometry.edges,
        trunks: geometry.trunks,
        ...result,
      });
    }
    assert.ok(
      parity.every((item) => item.maxDeltaMm <= 1.0),
      'every representative page is within the 1.0 mm raster/Page Read gate',
    );
    assert.ok(
      parity.some((item) => item.trunks > 0),
      'a representative page carries semantic group trunks',
    );
    rasterize(
      outputPath,
      resolve(rasterRoot, 'gate-parity'),
      representatives.map((modelPage) => modelPage.pageNumber).join(','),
    );
    record({
      case: 'Page Read parity',
      pages: parity,
      tablePages: tablePages.length,
      continuationCodePages: continuationCodePages.length,
      continuationPage: continuationPage.pageNumber,
    });

    // A5/Letter and portrait/landscape smoke on the same real gate fixture.
    for (const [name, setup, file] of [
      ['A5 landscape', A5_LANDSCAPE, 'gate-a5-landscape.pdf'],
      ['Letter portrait', LETTER_PORTRAIT, 'gate-letter-portrait.pdf'],
    ]) {
      await setPageSettings(packagePath, { setup });
      const smokePath = resolve(outputRoot, file);
      const smokeJob = await exportPdf({ packagePath, outputPath: smokePath });
      assert.equal(smokeJob.status, 'done', `${name}: ${smokeJob.error?.message ?? 'ok'}`);
      const smokePdf = await inspect(smokePath);
      assertPageSizes(smokePdf, smokeJob);
      assert.ok(smokePdf.pageCount >= 20, `${name}: real multi-page export`);
      assert.equal(smokePdf.missingGlyphCount, 0, `${name}: no replacement glyphs`);
      record({
        case: name,
        pageCount: smokeJob.pageCount,
        pageSetup: smokeJob.pageSetup,
        pdfPages: smokePdf.pageCount,
      });
    }

    const dialogs = await h.app.evaluate(() => globalThis.__nfDialogCalls ?? []);
    assert.deepEqual(dialogs, [], 'the gate export opened no native dialog');
  });

  it('prints the app placeholder when a dimensioned asset is deleted after open (S2-2)', async () => {
    const env = ui.isolated('m4c3-deleted-asset');
    await launch('m4c3-deleted-asset');
    const { document, assetFiles, forestId } = await m4c3DimensionedImageDocument();
    const packagePath = await openPackage(env, 'M4c3 deleted asset', document, assetFiles);
    await page.waitForFunction(
      () => {
        const image = document.querySelector(
          '.nf-editor[data-active="true"] [data-block-card="figure"] img.nf-image-el',
        );
        return image !== null && image.complete && image.naturalWidth > 0;
      },
      undefined,
      { timeout: 20000 },
    );
    const assetPath = resolve(packagePath, 'assets', forestId);
    await unlink(assetPath);
    const outputPath = resolve(outputRoot, 'deleted-dimensioned-asset.pdf');
    const job = await exportPdf({ packagePath, outputPath });
    assert.equal(job.status, 'done', job.error?.message ?? 'the export still completes');
    const failed = job.warnings.find((warning) => warning.code === 'failed-asset');
    assert.ok(failed !== undefined, 'the deleted dimensioned asset is a job warning');
    // C-16.9: the line is the short outcome; the id stays on the record.
    assert.equal(
      failed.message,
      'An image couldn’t be read; the PDF shows a placeholder.',
      'the warning is the short line',
    );
    const pdf = await inspect(outputPath);
    assertPageSizes(pdf, job);
    assert.ok(
      textContains(pdf.text, 'Missing image: Forest plot'),
      'the app placeholder text is printed',
    );
    assert.equal(
      pdf.pages.reduce((total, item) => total + item.imageCount, 0),
      0,
      'no broken-image XObject is printed',
    );
    record({
      case: 'deleted dimensioned asset',
      warnings: job.warnings,
      imageCount: pdf.pages.reduce((total, item) => total + item.imageCount, 0),
    });

    // Failure matrix: an export for a package that is not open is typed.
    const notOpen = await exportPdf({
      packagePath: resolve(env.NOTEFOREST_LIBRARY, 'not-open'),
      outputPath: resolve(outputRoot, 'not-open.pdf'),
    });
    assert.equal(notOpen.status, 'failed');
    assert.equal(notOpen.error.code, 'document-not-open');
    assert.ok(!(await readdir(outputRoot)).includes('not-open.pdf'));
    record({ case: 'document not open', error: notOpen.error });
  });

  it('measures a 300-block export against the performance budget', async () => {
    const env = ui.isolated('m4c3-scale-300');
    await launch('m4c3-scale-300');
    const document = await m4c3Scale300Document();
    const packagePath = await openPackage(env, 'M4c3 scale 300', document);
    await setPageSettings(packagePath, { setup: A4_PORTRAIT });
    const outputPath = resolve(outputRoot, 'scale-300-a4.pdf');
    const startedAt = Date.now();
    const job = await exportPdf({ packagePath, outputPath });
    const wallMs = Date.now() - startedAt;
    assert.equal(job.status, 'done', job.error?.message ?? '300-block export succeeds');
    const pdf = await inspect(outputPath);
    assertPageSizes(pdf, job);
    assert.ok(job.pageCount > 0);
    assert.ok(wallMs < 30000, `300-block export wall ${wallMs} ms is under the 30 s ceiling`);
    record({
      case: '300 blocks',
      pageCount: job.pageCount,
      wallMs,
      measureMs: job.timings.measureMs,
      settleMs: job.timings.settleMs,
      pdfBytes: (await stat(outputPath)).size,
      targetMs: 10000,
    });
  });
});
}

{
// --- m4c3-packaged-export.test.mjs ---
const outputRoot = artifactsPath('m4c3', 'packaged');
let stagedDir;
let libraryDir;
let supportDir;

async function stageApp() {
  const appSource = resolve(root, 'apps/desktop');
  // macOS reports os.tmpdir() under /var, a symlink to /private/var. The app
  // canonicalizes package paths, so the staged root must be canonical too.
  const staged = await realpath(await mkdtemp(join(tmpdir(), 'nf-m4c3-package-')));
  await cp(resolve(appSource, 'out'), resolve(staged, 'out'), { recursive: true });
  const packageJson = JSON.parse(await readFile(resolve(appSource, 'package.json'), 'utf8'));
  await writeFile(
    resolve(staged, 'package.json'),
    JSON.stringify(
      {
        name: 'noteforest-packaged-smoke',
        version: packageJson.version,
        private: true,
        main: 'out/main/index.js',
      },
      null,
      2,
    ),
    'utf8',
  );
  const pdfjsSource = resolve(root, 'node_modules/pdfjs-dist');
  const pdfjsStat = await stat(resolve(pdfjsSource, 'package.json')).catch(() => null);
  assert.ok(pdfjsStat !== null, 'pdfjs-dist is installed for the packaged runtime');
  await mkdir(resolve(staged, 'node_modules'), { recursive: true });
  await cp(pdfjsSource, resolve(staged, 'node_modules/pdfjs-dist'), { recursive: true });
  return staged;
}

async function launchPackaged(staged) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({
    args: ['.'],
    cwd: staged,
    env: {
      ...env,
      NOTEFOREST_LIBRARY: libraryDir,
      NOTEFOREST_APP_SUPPORT: supportDir,
      NOTEFOREST_E2E: '1',
      NOTEFOREST_ALLOW_SEED: '1',
      NOTEFOREST_E2E_HIDDEN: '1',
    },
  });
  const page = await app.firstWindow();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') pageErrors.push(message.text());
  });
  await page.waitForFunction(() => window.__noteforestTest?.state().ready === true, undefined, {
    timeout: 20000,
  });
  return { app, page, pageErrors };
}

describe('M4c3 packaged export', () => {
  before(async () => {
    await rm(outputRoot, { recursive: true, force: true });
    await mkdir(outputRoot, { recursive: true });
    stagedDir = await stageApp();
    libraryDir = join(stagedDir, 'library');
    supportDir = join(stagedDir, 'support');
    await mkdir(libraryDir, { recursive: true });
    await mkdir(supportDir, { recursive: true });
  });

  after(async () => {
    if (stagedDir !== undefined) await rm(stagedDir, { recursive: true, force: true });
  });

  it('exports and inspects a PDF from a staged packaged runtime (S2-3)', async () => {
    const { app, page, pageErrors } = await launchPackaged(stagedDir);
    try {
      const { document, assetFiles } = await m4c3PackagedSmokeDocument();
      const packagePath = await writePagePackage(
        libraryDir,
        'Packaged smoke',
        document,
        assetFiles,
      );
      const opened = await page.evaluate(
        (path) => window.__noteforestTest.openPath(path),
        packagePath,
      );
      assert.equal(opened, true, 'the packaged app opens the fixture');
      await page.waitForSelector('.nf-editor[data-active="true"] [data-block-card]', {
        timeout: 20000,
      });
      const outputPath = resolve(outputRoot, 'packaged-export.pdf');
      const started = await page.evaluate(
        (input) => window.noteforest.exportPdf(input),
        { packagePath, outputPath },
      );
      assert.equal(started.ok, true, started.message);
      const job = await waitUntil(
        async () => {
          const current = await page.evaluate(
            (id) => window.noteforest.getExportJob(id),
            started.jobId,
          );
          return current !== null && current.status !== 'running' ? current : false;
        },
        'packaged export',
        120000,
      );
      assert.equal(job.status, 'done', job.error?.message ?? 'packaged export succeeds');
      assert.ok(job.pageCount > 0);
      assert.ok(job.timings.measureMs > 0);
      const pdf = await inspectPdfFile(outputPath);
      assert.equal(pdf.pageCount, job.pageCount);
      assert.ok(pdf.text.trim().length > 0, 'the packaged PDF has real text');
      assert.equal(pdf.missingGlyphCount, 0, 'no replacement glyphs');
      assert.ok(
        pdf.pages.some((item) => item.imageCount > 0),
        'the packaged PDF embeds the real image',
      );
      assert.ok(textContains(pdf.text, 'Packaged PDF smoke'), 'the title is extracted');
      assert.ok(textContains(pdf.text, 'packaged_1 = transform'), 'the code text is extracted');
      assert.ok(textContains(pdf.text, 'lambda'), 'the table text is extracted');
      assert.ok(pdf.text.includes('λ'), 'the KaTeX lambda is vector text');
      assert.deepEqual(pageErrors, [], `packaged renderer errors: ${pageErrors.join('; ')}`);
      const dialogs = await app.evaluate(() => globalThis.__nfDialogCalls ?? []);
      assert.deepEqual(dialogs, [], 'the packaged export opened no native dialog');
      assert.ok(
        (await stat(outputPath)).size > 10000,
        'the packaged PDF is a real multi-KB file',
      );
    } finally {
      await app.close().catch(() => undefined);
    }
  });
});
}
