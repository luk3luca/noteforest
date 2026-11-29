import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { artifactsPath, createHarness } from '../support/harness.mjs';

const tempRoot = artifactsPath('perf-tmp');
const reportDir = artifactsPath('perf');
const h = createHarness({ tempRoot });
let page;
/** The 1,000-block mixed run, reused by the 2,000-block scaling check. */
let mixedBaseline = null;

function isolated(name) {
  return {
    NOTEFOREST_LIBRARY: resolve(tempRoot, `${name}-library`),
    NOTEFOREST_APP_SUPPORT: resolve(tempRoot, `${name}-support`),
  };
}


/**
 * Drop mount-time perf samples and warm the steady-state measurement path.
 * The first measure pass at mount forces a full layout of the whole canvas;
 * that is an open cost, not the cost of an edit or a scroll frame.
 */
async function resetPerfAndWarm(targetPage) {
  await targetPage.waitForTimeout(1200);
  await targetPage.evaluate(() => {
    for (const key of Object.keys(window.__nfPerf)) window.__nfPerf[key].length = 0;
  });
  await targetPage.evaluate(async () => {
    const scroller = document.querySelector('.nf-editor[data-active="true"] .nf-editor-scroll');
    if (scroller === null) return;
    const start = scroller.scrollTop;
    for (let step = 0; step < 10; step += 1) {
      scroller.scrollTop += 400;
      await new Promise((resolveFrame) => requestAnimationFrame(resolveFrame));
    }
    for (let step = 0; step < 10; step += 1) {
      scroller.scrollTop -= 400;
      await new Promise((resolveFrame) => requestAnimationFrame(resolveFrame));
    }
    scroller.scrollTop = start;
  });
  await targetPage.waitForTimeout(300);
}

function average(values) {
  return (
    Math.round(
      (values.reduce((total, value) => total + value, 0) / Math.max(1, values.length)) * 10,
    ) / 10
  );
}

function p95(values) {
  const sorted = [...values].sort((left, right) => left - right);
  return (
    Math.round(
      (sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0) * 10,
    ) / 10
  );
}

async function launch(overrides = {}) {
  await h.launch(overrides);
  page = h.page;
}

describe('NoteForest M2 performance report', () => {
  before(async () => {
    await rm(tempRoot, { recursive: true, force: true });
    await mkdir(tempRoot, { recursive: true });
    await mkdir(reportDir, { recursive: true });
  });

  afterEach(async () => {
    await h.quit();
  });

  after(async () => {
    assert.deepEqual(h.pageErrors, [], `renderer errors: ${h.pageErrors.join('; ')}`);
  });

  it('measures the 300-block editor and the 1,000-block collapse report', async () => {
    await launch(isolated('perf'));
    const started = Date.now();
    await page.evaluate(() => window.__noteforestTest.seed('performance'));
    await page.waitForFunction(
      (count) => {
        const s = window.__noteforestTest.state();
        const rt = s.runtimes.find((item) => item.packagePath === s.activeTab);
        return (
          (rt?.blocks ?? 0) >= count &&
          document.querySelectorAll('.nf-editor[data-active="true"] [data-block-card]').length > 0
        );
      },
      300,
      { timeout: 20000 },
    );
    const initialRenderMs = Date.now() - started;
    assert.ok(initialRenderMs < 1500, `initial render ${initialRenderMs} ms`);

    const scope = h.activeEditor();
    await scope.locator('[data-block-card] p').first().click();
    await page.keyboard.press('End');
    await page.keyboard.type('x');
    // Deliberate sampling window: the p95 reflow/measure numbers need samples
    // from the typing and structural commands that follow.
    await page.waitForTimeout(1000);
    for (let index = 0; index < 6; index += 1) {
      await page.keyboard.press('Meta+.');
      await page.waitForTimeout(250);
    }
    for (let index = 0; index < 4; index += 1) {
      await page.keyboard.press('Control+Enter');
      await page.waitForTimeout(500);
    }
    const perf = await page.evaluate(() => window.__noteforestTest.perf());
    const fullRebuildSamples = await page.evaluate(() => window.__noteforestTest.benchmarkReflow(6));
    assert.ok(perf.edge.p95 < 8, `edge routing p95 ${perf.edge.p95} ms`);
    assert.ok(perf.measure.p95 < 8, `measurement p95 ${perf.measure.p95} ms`);
    assert.ok(perf.reflow.p95 < 50, `structural reflow p95 ${perf.reflow.p95} ms`);

    const scroll = await page.evaluate(async () => {
      const scroller = document.querySelector('.nf-editor[data-active="true"] .nf-editor-scroll');
      if (scroller === null) return { fps: 0 };
      const frames = [];
      let last = performance.now();
      let running = true;
      const tick = (now) => {
        frames.push(now - last);
        last = now;
        if (running) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      for (let index = 0; index < 90; index += 1) {
        scroller.scrollTop += 48;
        await new Promise((resolveFrame) => requestAnimationFrame(resolveFrame));
      }
      running = false;
      const average = frames.reduce((total, value) => total + value, 0) / Math.max(1, frames.length);
      return { fps: Math.round(1000 / average), averageFrameMs: average };
    });

    await h.quit();
    await launch(isolated('perf'));
    const thousandStarted = Date.now();
    await page.evaluate(() => window.__noteforestTest.seed('performance-1000'));
    await page.waitForFunction(
      (count) => {
        const s = window.__noteforestTest.state();
        const rt = s.runtimes.find((item) => item.packagePath === s.activeTab);
        return (
          (rt?.blocks ?? 0) >= count &&
          document.querySelectorAll('.nf-editor[data-active="true"] [data-block-card]').length > 0
        );
      },
      1000,
      { timeout: 30000 },
    );
    const thousandRenderMs = Date.now() - thousandStarted;
    const thousandScope = h.activeEditor();
    await thousandScope.locator('[data-block-card] p').first().click();
    await page.keyboard.press('Meta+.');
    await page.waitForFunction(
      () => {
        const s = window.__noteforestTest.state();
        const rt = s.runtimes.find((item) => item.packagePath === s.activeTab);
        return (rt?.collapsed.length ?? 0) > 0;
      },
      undefined,
      { timeout: 10000 },
    );
    const thousandCards = await thousandScope.locator('[data-block-card]:visible').count();
    const thousandPerf = await page.evaluate(() => window.__noteforestTest.perf());
    const thousandFullRebuildSamples = await page.evaluate(() =>
      window.__noteforestTest.benchmarkReflow(4),
    );

    const report = {
      measuredAt: new Date().toISOString(),
      initialRenderMs,
      thousandRenderMs,
      thousandVisibleCardsAfterCollapse: thousandCards,
      thousandPerf,
      fullRebuildSamples,
      thousandFullRebuildSamples,
      perf,
      scroll,
    };
    await writeFile(resolve(reportDir, 'performance.json'), `${JSON.stringify(report, null, 2)}\n`);
    await h.quit();
  });

  it('measures the mixed 1,000-block study note', async () => {
    // rAF is throttled in a hidden Electron window; a paint benchmark needs a
    // real visible surface (the same mode the product owner uses).
    await launch({ ...isolated('perf-mixed'), NOTEFOREST_E2E_HIDDEN: '0' });
    page.setDefaultTimeout(15000);
    const started = Date.now();
    await page.evaluate(() => window.__noteforestTest.seed('performance-mixed'));
    await page.waitForFunction(
      (count) => {
        const s = window.__noteforestTest.state();
        const rt = s.runtimes.find((item) => item.packagePath === s.activeTab);
        return (
          (rt?.blocks ?? 0) >= count &&
          document.querySelectorAll('.nf-editor[data-active="true"] [data-block-card]').length > 0
        );
      },
      1000,
      { timeout: 45000 },
    );
    const interactiveMs = Date.now() - started;
    const structure = await page.evaluate(() => window.__noteforestTest.structure());
    const blockCount = Object.keys(structure.blocks).length;
    const branchCount = Object.keys(structure.branches).length;
    const anchorCount = Object.keys(structure.anchors).length;
    let tables = 0;
    let formulas = 0;
    let code = 0;
    let callouts = 0;
    for (const block of Object.values(structure.blocks)) {
      const types = (block.content.children ?? []).map((node) => node.type);
      if (types.includes('table')) tables += 1;
      if (types.includes('mathBlock')) formulas += 1;
      if (types.includes('codeBlock')) code += 1;
    }
    for (const branch of Object.values(structure.branches)) {
      if (branch.role === 'primary' && branch.source.anchorId !== undefined) callouts += 1;
    }

    await resetPerfAndWarm(page);

    // One reusable paint recorder. Installing a pending `page.evaluate` that
    // waits for the keydown can serialize Playwright's input channel and make
    // the keystroke itself never arrive; the recorder resolves immediately and
    // appends the keydown → two-frames duration instead.
    await page.evaluate(() => {
      const state = { x: [], Enter: [], '.': [], pointer: [] };
      window.__nfPaint = state;
      const record = (bucket) => {
        const startedAt = performance.now();
        requestAnimationFrame(() =>
          requestAnimationFrame(() => bucket.push(performance.now() - startedAt)),
        );
      };
      document.addEventListener(
        'keydown',
        (event) => {
          const bucket = state[event.key];
          if (bucket !== undefined) record(bucket);
        },
        true,
      );
      document.addEventListener('pointerdown', () => record(state.pointer), true);
    });

    const clearBuckets = () =>
      page.evaluate(() => {
        for (const key of Object.keys(window.__nfPaint)) window.__nfPaint[key] = [];
      });
    const readBucket = async (name, expected) => {
      await page.waitForFunction(
        ({ key, count }) => (window.__nfPaint?.[key]?.length ?? 0) >= count,
        { key: name, count: expected },
        { timeout: 20000 },
      );
      const values = await page.evaluate(
        (key) => [...window.__nfPaint[key]],
        name,
      );
      await page.evaluate((key) => {
        window.__nfPaint[key] = [];
      }, name);
      return values;
    };

    const scope = h.activeEditor();
    const paragraphs = scope.locator('[data-block-card] p');
    const paragraphCount = await paragraphs.count();

    const keystrokes = [];
    for (let sample = 0; sample < 6; sample += 1) {
      const target = paragraphs.nth(Math.min(sample * 3, Math.max(0, paragraphCount - 1)));
      // Scroll before the measured keydown: a deep-chain jump paints a new
      // tile and must not be charged to the edit.
      await target.scrollIntoViewIfNeeded();
      await page.waitForTimeout(200);
      await target.click();
      await page.keyboard.press('End');
      await page.keyboard.type('x');
      keystrokes.push(...(await readBucket('x', 1)));
    }
    // Let the debounced content commit (220 ms) and autosave (800 ms) settle
    // before measuring selection, structural commands and collapse.
    await page.waitForTimeout(1500);

    await clearBuckets();
    const selections = [];
    for (let sample = 0; sample < 6; sample += 1) {
      const target = paragraphs.nth(Math.min(sample * 3 + 1, Math.max(0, paragraphCount - 1)));
      await target.scrollIntoViewIfNeeded();
      await page.waitForTimeout(200);
      await target.click();
      selections.push(...(await readBucket('pointer', 1)));
    }

    // Structural edit: Control+Enter creates a block, which clones, validates,
    // applies the command and rebuilds the projection.
    await clearBuckets();
    const structural = [];
    for (let sample = 0; sample < 3; sample += 1) {
      // Stay near the top after the deep-chain scrolling above: the structural
      // command rebuilds the whole projection, so the sample block does not
      // need to move.
      await paragraphs.first().scrollIntoViewIfNeeded();
      await page.waitForTimeout(200);
      await paragraphs.first().click();
      await page.keyboard.press('End');
      await page.keyboard.press('Control+Enter');
      structural.push(...(await readBucket('Enter', 1)));
      await page.waitForTimeout(200);
    }

    // Collapse/expand: version bump, node-view attribute update, measurement
    // and edge routing on the full canvas.
    await clearBuckets();
    const collapses = [];
    for (let sample = 0; sample < 3; sample += 1) {
      await paragraphs.first().scrollIntoViewIfNeeded();
      await page.waitForTimeout(200);
      await paragraphs.first().click();
      await page.keyboard.press('Meta+.');
      collapses.push(...(await readBucket('.', 1)));
      await page.waitForTimeout(200);
    }

    const scroll = await page.evaluate(async () => {
      const scroller = document.querySelector('.nf-editor[data-active="true"] .nf-editor-scroll');
      if (scroller === null) return { fps: 0, averageFrameMs: 0 };
      const frames = [];
      let last = performance.now();
      let running = true;
      const tick = (now) => {
        frames.push(now - last);
        last = now;
        if (running) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      for (let index = 0; index < 90; index += 1) {
        scroller.scrollTop += 48;
        await new Promise((resolveFrame) => requestAnimationFrame(resolveFrame));
      }
      running = false;
      const averageFrame = frames.reduce((total, value) => total + value, 0) / Math.max(1, frames.length);
      return { fps: Math.round(1000 / averageFrame), averageFrameMs: averageFrame };
    });

    await page.waitForTimeout(600);
    const perf = await page.evaluate(() => window.__noteforestTest.perf());
    const fullRebuildSamples = await page.evaluate(() =>
      window.__noteforestTest.benchmarkReflow(4),
    );

    // Find open + typing in the editor: the decoration plugin rebuilds the
    // match set against the mounted buffer on every doc change.
    await page.waitForTimeout(500);
    await page.evaluate(() => window.__noteforestTest.dispatchMenuCommand('find-open'));
    await page.locator('.nf-find-input').fill('study');
    await page.waitForTimeout(300);
    await clearBuckets();
    const findKeystrokes = [];
    for (let sample = 0; sample < 4; sample += 1) {
      const target = paragraphs.nth(Math.min(sample * 3, Math.max(0, paragraphCount - 1)));
      await target.scrollIntoViewIfNeeded();
      await page.waitForTimeout(200);
      await target.click();
      await page.keyboard.press('End');
      await page.keyboard.type('x');
      findKeystrokes.push(...(await readBucket('x', 1)));
    }

    // Page + print: the paginator measures the same mixed document and the
    // print model is built from the shared paginator (ADR-0002).
    await page.evaluate(() => window.__noteforestTest.dispatchMenuCommand('close-find'));
    const pageStarted = Date.now();
    await page.evaluate(() => window.__noteforestTest.dispatchMenuCommand('page-layout'));
    await page.waitForFunction(
      () => window.__noteforestTest.pageModelPages() !== null,
      undefined,
      { timeout: 60000 },
    );
    const pageReadyMs = Date.now() - pageStarted;
    const pageCount = (await page.evaluate(() => window.__noteforestTest.pageModelPages())).length;
    const printStarted = Date.now();
    const print = await page.evaluate(() => window.__noteforestTest.renderPrint());
    const printMs = Date.now() - printStarted;
    await page.evaluate(() => window.__noteforestTest.clearPrint());

    const report = {
      measuredAt: new Date().toISOString(),
      seed: 'performance-mixed',
      blockCount,
      branchCount,
      anchorCount,
      tables,
      formulas,
      code,
      callouts,
      interactiveMs,
      keystrokes,
      keystrokeAverageMs: average(keystrokes),
      keystrokeP95Ms: p95(keystrokes),
      selections,
      selectionAverageMs: average(selections),
      selectionP95Ms: p95(selections),
      structural,
      structuralAverageMs: average(structural),
      collapses,
      collapseAverageMs: average(collapses),
      findKeystrokes,
      findKeystrokeAverageMs: average(findKeystrokes),
      findKeystrokeP95Ms: p95(findKeystrokes),
      scroll,
      pageReadyMs,
      pageCount,
      printMs,
      printOk: print.ok,
      perf,
      fullRebuildSamples,
    };
    // Interactive budgets for a 1,000-block mixed note. They are intentionally
    // loose enough for a slower machine; the scaling test below catches the
    // shape of the curve, not this single machine's absolute milliseconds.
    assert.ok(interactiveMs < 6000, `mixed interactive ${interactiveMs} ms`);
    assert.ok(report.keystrokeP95Ms < 120, `mixed keystroke p95 ${report.keystrokeP95Ms} ms`);
    assert.ok(report.selectionP95Ms < 120, `mixed selection p95 ${report.selectionP95Ms} ms`);
    assert.ok(
      report.structuralAverageMs < 200,
      `mixed structural average ${report.structuralAverageMs} ms`,
    );
    assert.ok(report.collapseAverageMs < 200, `mixed collapse average ${report.collapseAverageMs} ms`);
    assert.ok(
      report.findKeystrokeP95Ms < 120,
      `mixed find keystroke p95 ${report.findKeystrokeP95Ms} ms`,
    );
    assert.ok(perf.measure.p95 < 20, `mixed measure p95 ${perf.measure.p95} ms`);
    assert.ok(perf.edge.p95 < 12, `mixed edge p95 ${perf.edge.p95} ms`);
    assert.ok(
      Math.max(...fullRebuildSamples) < 1500,
      `mixed full rebuild ${Math.max(...fullRebuildSamples)} ms`,
    );
    assert.ok(scroll.fps >= 30, `mixed scroll ${scroll.fps} fps`);
    assert.ok(pageCount > 0, 'mixed Page model has no pages');
    assert.ok(pageReadyMs < 3000, `mixed page model ${pageReadyMs} ms`);
    assert.ok(print.ok === true, 'mixed print model did not build');
    assert.ok(printMs < 1000, `mixed print model ${printMs} ms`);

    await writeFile(resolve(reportDir, 'performance-mixed.json'), `${JSON.stringify(report, null, 2)}\n`);
    mixedBaseline = {
      blockCount,
      interactiveMs,
      rebuildMax: Math.max(...fullRebuildSamples),
      keystrokeP95Ms: report.keystrokeP95Ms,
      measureP95Ms: perf.measure.p95,
      edgeP95Ms: perf.edge.p95,
    };
    await h.quit();
  });

  it('checks that the mixed workload scales near-linearly to 2,000 blocks', async () => {
    await launch({ ...isolated('perf-mixed-2000'), NOTEFOREST_E2E_HIDDEN: '0' });
    page.setDefaultTimeout(15000);
    const started = Date.now();
    await page.evaluate(() => window.__noteforestTest.seed('performance-mixed-2000'));
    await page.waitForFunction(
      (count) => {
        const s = window.__noteforestTest.state();
        const rt = s.runtimes.find((item) => item.packagePath === s.activeTab);
        return (
          (rt?.blocks ?? 0) >= count &&
          document.querySelectorAll('.nf-editor[data-active="true"] [data-block-card]').length > 0
        );
      },
      2000,
      { timeout: 90000 },
    );
    const interactiveMs = Date.now() - started;
    const structure = await page.evaluate(() => window.__noteforestTest.structure());
    const blockCount = Object.keys(structure.blocks).length;
    await resetPerfAndWarm(page);

    await page.evaluate(() => {
      window.__nfPaint2k = [];
      document.addEventListener(
        'keydown',
        (event) => {
          if (event.key !== 'x') return;
          const startedAt = performance.now();
          requestAnimationFrame(() =>
            requestAnimationFrame(() => window.__nfPaint2k.push(performance.now() - startedAt)),
          );
        },
        true,
      );
    });
    const scope = h.activeEditor();
    const paragraphs = scope.locator('[data-block-card] p');
    for (let sample = 0; sample < 3; sample += 1) {
      await paragraphs.first().scrollIntoViewIfNeeded();
      await page.waitForTimeout(150);
      await paragraphs.first().click();
      await page.keyboard.press('End');
      await page.keyboard.type('x');
      await page.waitForFunction(
        (count) => (window.__nfPaint2k?.length ?? 0) >= count,
        sample + 1,
        { timeout: 20000 },
      );
    }
    const keystrokes = await page.evaluate(() => [...window.__nfPaint2k]);
    const keystrokeP95Ms = p95(keystrokes);

    const fullRebuildSamples = await page.evaluate(() =>
      window.__noteforestTest.benchmarkReflow(2),
    );
    const perf = await page.evaluate(() => window.__noteforestTest.perf());
    const rebuildMax = Math.max(...fullRebuildSamples);

    const report = {
      measuredAt: new Date().toISOString(),
      seed: 'performance-mixed-2000',
      blockCount,
      interactiveMs,
      perBlockInteractiveMs: Math.round((interactiveMs / blockCount) * 100) / 100,
      rebuildMaxMs: rebuildMax,
      perBlockRebuildMs: Math.round((rebuildMax / blockCount) * 100) / 100,
      keystrokes,
      keystrokeP95Ms,
      perf,
      fullRebuildSamples,
      baseline: mixedBaseline,
    };
    await writeFile(
      resolve(reportDir, 'performance-mixed-2000.json'),
      `${JSON.stringify(report, null, 2)}\n`,
    );

    // A 2× document must not cost 4× per block. The budget is deliberately
    // generous: it catches a return to O(N²), not micro-regressions.
    if (mixedBaseline !== null) {
      const blockRatio = blockCount / mixedBaseline.blockCount;
      assert.ok(blockRatio >= 1.8, `2,000 seed only reached ${blockCount} blocks`);
      assert.ok(
        interactiveMs / blockCount < (mixedBaseline.interactiveMs / mixedBaseline.blockCount) * 3,
        `interactive per block ${interactiveMs / blockCount} ms vs ${mixedBaseline.interactiveMs / mixedBaseline.blockCount} ms at 1,000`,
      );
      assert.ok(
        rebuildMax / blockCount < (mixedBaseline.rebuildMax / mixedBaseline.blockCount) * 3,
        `rebuild per block ${rebuildMax / blockCount} ms vs ${mixedBaseline.rebuildMax / mixedBaseline.blockCount} ms at 1,000`,
      );
      assert.ok(
        perf.measure.p95 < Math.max(12, mixedBaseline.measureP95Ms * 3),
        `measure p95 ${perf.measure.p95} ms at 2,000 vs ${mixedBaseline.measureP95Ms} ms at 1,000`,
      );
      assert.ok(
        perf.edge.p95 < Math.max(12, mixedBaseline.edgeP95Ms * 3 + 2),
        `edge p95 ${perf.edge.p95} ms at 2,000 vs ${mixedBaseline.edgeP95Ms} ms at 1,000`,
      );
      assert.ok(
        keystrokeP95Ms < Math.max(250, mixedBaseline.keystrokeP95Ms * 3),
        `keystroke p95 ${keystrokeP95Ms} ms at 2,000 vs ${mixedBaseline.keystrokeP95Ms} ms at 1,000`,
      );
    }
    await h.quit();
  });

  it('measures the anchored 300-block seed', async () => {
    await launch(isolated('perf-anchors'));
    const started = Date.now();
    await page.evaluate(() => window.__noteforestTest.seed('performance-anchors'));
    await page.waitForFunction(
      (count) => {
        const s = window.__noteforestTest.state();
        const rt = s.runtimes.find((item) => item.packagePath === s.activeTab);
        return (
          (rt?.blocks ?? 0) >= count &&
          document.querySelectorAll('.nf-editor[data-active="true"] [data-block-card]').length > 0
        );
      },
      300,
      { timeout: 30000 },
    );
    const interactiveMs = Date.now() - started;
    const structure = await page.evaluate(() => window.__noteforestTest.structure());
    const anchorCount = Object.keys(structure.anchors).length;
    assert.ok(anchorCount >= 30, `anchored seed has ${anchorCount} anchors`);

    const scope = h.activeEditor();
    const paintSample = page.evaluate(
      () =>
        new Promise((resolvePaint) => {
          const started = performance.now();
          const onKeyDown = (event) => {
            if (event.key !== 'x') return;
            document.removeEventListener('keydown', onKeyDown, true);
            // Two frames: the key event is processed, the editor transaction is
            // applied, then the next paint flushes it.
            requestAnimationFrame(() =>
              requestAnimationFrame(() => resolvePaint(performance.now() - started)),
            );
          };
          document.addEventListener('keydown', onKeyDown, true);
        }),
    );
    await scope.locator('[data-block-card] p').first().click();
    await page.keyboard.press('End');
    await page.keyboard.type('x');
    const keystrokeMs = await paintSample;
    await page.waitForTimeout(1000);
    for (let index = 0; index < 6; index += 1) {
      await page.keyboard.press('Meta+.');
      await page.waitForTimeout(250);
    }
    const perf = await page.evaluate(() => window.__noteforestTest.perf());
    const fullRebuildSamples = await page.evaluate(() =>
      window.__noteforestTest.benchmarkReflow(6),
    );
    assert.ok(perf.edge.p95 < 8, `edge routing p95 ${perf.edge.p95} ms`);
    assert.ok(perf.measure.p95 < 8, `measurement p95 ${perf.measure.p95} ms`);
    assert.ok(perf.reflow.p95 < 50, `structural reflow p95 ${perf.reflow.p95} ms`);

    const report = {
      measuredAt: new Date().toISOString(),
      seed: 'performance-anchors',
      anchorCount,
      blockCount: Object.keys(structure.blocks).length,
      interactiveMs,
      keystrokeMs,
      perf,
      fullRebuildSamples,
    };
    await writeFile(
      resolve(reportDir, 'performance-anchors.json'),
      `${JSON.stringify(report, null, 2)}\n`,
    );
    await h.quit();
  });
});
