import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { rm, mkdir } from 'node:fs/promises';
import { artifactsPath } from '../support/harness.mjs';
import { createUiSession } from '../support/ui-session.mjs';
import { multiPageBlocksDocument, pageArrowsDocument, writePagePackage, compactionDocument, pageEdgeTopologyDocument, pageTrunkContinuityDocument } from '../support/page-fixtures.mjs';

{
// --- r2a-page-arrows-cleanup.test.mjs ---
const tempRoot = artifactsPath('r2a-ui');
const ui = createUiSession({ tempRoot });
const h = ui.harness;
let page;

async function launch(name, width = 1440, height = 900) {
  page = await ui.launch(ui.isolated(name));
  await h.setWindowSize(width, height);
}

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

function activePageView() {
  return page.locator('.nf-editor[data-active="true"] .nf-page-view');
}

/** The sheet the toolbar indicator names: every page-local query reads this. */
function currentSheet() {
  return activePageView().locator('.nf-page-sheet[data-page-current="true"]');
}

/** The current page's slot: the sheet plus the Page Edit overlay over it. */
function currentSlot() {
  return activePageView().locator('[data-page-slot-current="true"]');
}

async function waitPageReady(expectedCount = null) {
  await page.waitForFunction(
    (count) => {
      const view = document.querySelector('.nf-editor[data-active="true"] .nf-page-view');
      if (view === null) return false;
      if (view.getAttribute('data-ready') !== 'true') return false;
      if (view.getAttribute('data-updating') === 'true') return false;
      if (count !== null && Number(view.getAttribute('data-page-count')) !== count) return false;
      return true;
    },
    expectedCount,
    { timeout: 30000 },
  );
}

async function showPageRead() {
  await page.keyboard.press('Meta+3');
  await page.waitForSelector('.nf-editor[data-active="true"] .nf-page-view');
  await waitPageReady();
  await ui.ensureInteractionMode('read');
}

async function pageCount() {
  return Number(await activePageView().getAttribute('data-page-count'));
}

async function currentPageNumber() {
  return Number(await activePageView().getAttribute('data-current-page'));
}

async function selectedBlockId() {
  const state = await h.state();
  const runtime = state.runtimes.find((item) => item.packagePath === state.activeTab);
  return runtime?.selectedBlockId ?? null;
}

async function setPageSettingsOverride(packagePath, override) {
  return page.evaluate(
    ({ path, value }) => window.__noteforestTest.setPageSettingsOverride(path, value),
    { path: packagePath, value: override },
  );
}

function edgeGroup(branchId) {
  return currentSheet().locator(`[data-page-edge-id="${branchId}"]`);
}

async function edgeData(branchId) {
  return edgeGroup(branchId).evaluate((element) => ({
    role: element.getAttribute('data-page-edge-role'),
    direction: element.getAttribute('data-page-edge-direction'),
    targetPage: element.getAttribute('data-page-edge-target-page'),
    from: element.getAttribute('data-page-edge-from'),
    to: element.getAttribute('data-page-edge-to'),
    anchorId: element.getAttribute('data-page-edge-anchor-id'),
    anchorStart: element.getAttribute('data-page-edge-anchor-start'),
    trunkGroup: element.getAttribute('data-page-edge-trunk-group'),
    pathClass: element.querySelector('.nf-page-edge-path')?.getAttribute('class') ?? '',
  }));
}

function parsePoint(value) {
  const [x, y] = (value ?? '').split(',').map(Number);
  assert.ok(Number.isFinite(x) && Number.isFinite(y), `point ${value} parses`);
  return { x, y };
}

async function fragmentBox(blockId) {
  return currentSheet()
    .locator(`[data-fragment-block="${blockId}"]`)
    .evaluate((element) => ({
      left: Number.parseFloat(element.style.left),
      top: Number.parseFloat(element.style.top),
      width: Number.parseFloat(element.style.width),
      height: Number.parseFloat(element.style.height),
    }));
}

async function allEdges() {
  return currentSheet()
    .locator('[data-page-edge-id]')
    .evaluateAll((elements) =>
      elements.map((element) => ({
        branchId: element.getAttribute('data-page-edge-id'),
        role: element.getAttribute('data-page-edge-role'),
        direction: element.getAttribute('data-page-edge-direction'),
        targetPage: element.getAttribute('data-page-edge-target-page'),
        from: element.getAttribute('data-page-edge-from'),
        to: element.getAttribute('data-page-edge-to'),
        trunkGroup: element.getAttribute('data-page-edge-trunk-group'),
      })),
    );
}

describe('R2a page arrows and Continuous cleanup', () => {
  before(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  afterEach(async () => {
    await h.quit();
  });

  after(async () => {
    assert.deepEqual(h.pageErrors, [], `renderer errors: ${h.pageErrors.join('; ')}`);
  });

  it('draws same-page primary, anchored, and reference arrows in Page Read and Page Edit', async () => {
    const env = ui.isolated('r2a-same-page');
    await launch('r2a-same-page');
    await openPackage(env, 'Page arrows', pageArrowsDocument());
    await showPageRead();

    assert.equal(await pageCount(), 1, 'the short arrow fixture fits one page');
    const svg = currentSheet().locator('.nf-page-edges');
    assert.equal(await svg.count(), 1, 'one SVG edge layer lives inside the page content');
    assert.equal(await svg.getAttribute('aria-hidden'), 'true');
    assert.equal(
      Number(await svg.getAttribute('data-page-edge-count')),
      3,
      'three same-page edges are projected',
    );
    assert.equal(await svg.evaluate((element) => getComputedStyle(element).pointerEvents), 'none');

    const source = await fragmentBox('source');
    const direct = await fragmentBox('direct');
    const directEdge = await edgeData('branch-direct');
    assert.equal(directEdge.role, 'primary');
    assert.equal(directEdge.direction, 'same-page');
    // R2j mode A: the callout owns the right lane, so the direct child moves
    // below the source and uses its own below trunk.
    assert.ok(
      direct.top >= source.top + source.height - 0.75,
      'the direct child starts below the source card',
    );
    const directFrom = parsePoint(directEdge.from);
    const directTo = parsePoint(directEdge.to);
    assert.ok(
      directFrom.x < direct.left - 0.75,
      'the child below trunk sits left of the child card',
    );
    assert.ok(Math.abs(directTo.x - direct.left) <= 0.6, 'primary ends at target left edge');
    assert.equal(directEdge.pathClass.includes('nf-page-edge-path-primary'), true);

    const calloutEdge = await edgeData('branch-callout');
    const calloutFrom = parsePoint(calloutEdge.from);
    assert.equal(calloutEdge.anchorId, 'anchor-1');
    assert.equal(calloutEdge.anchorStart, 'true');
    // The callout is right of the source, so its visible leader exits the
    // source card's right side; the anchor stays declared for accessibility.
    assert.ok(
      Math.abs(calloutFrom.x - (source.left + source.width)) <= 0.6,
      'mode A callout leader exits the source right side',
    );
    assert.ok(
      Math.abs(calloutFrom.y - (source.top + source.height / 2)) <= 0.6,
      'the right-group leader starts at the source right port',
    );

    const referenceEdge = await edgeData('branch-reference');
    assert.equal(referenceEdge.role, 'reference');
    assert.equal(referenceEdge.direction, 'same-page');
    assert.equal(referenceEdge.pathClass.includes('nf-page-edge-path-reference'), true);
    const dash = await edgeGroup('branch-reference')
      .locator('.nf-page-edge-path')
      .evaluate((element) => getComputedStyle(element).strokeDasharray);
    assert.notEqual(dash, 'none', 'reference arrows are dashed');

    // Same-page branch/anchor quotes stay in the callout card and the edge's
    // accessible title; route chips no longer sit on top of block text.
    const labels = activePageView().locator('[data-page-edge-label="branch"]');
    assert.equal(await labels.count(), 0, 'same-page branch chips do not cover text');
    assert.ok(
      (await activePageView().locator('[data-page-edge-id="branch-reference"] title').count()) > 0,
      'the labeled reference keeps its accessible route title',
    );

    // Neither the paths nor the labels capture a pointer.
    const hit = await activePageView().locator('.nf-page-edges').evaluate((element) => {
      const path = element.querySelector('.nf-page-edge-path');
      if (path === null || !(path instanceof SVGPathElement)) return null;
      const point = path.getPointAtLength(path.getTotalLength() / 2);
      const matrix = path.getScreenCTM();
      if (matrix === null) return null;
      const screen = new DOMPoint(point.x, point.y).matrixTransform(matrix);
      const target = document.elementFromPoint(screen.x, screen.y);
      return {
        found: target !== null,
        inEdges: target?.closest('.nf-page-edges') !== null && target?.closest('.nf-page-edges') !== undefined,
        inLabels:
          target?.closest('.nf-page-edge-labels') !== null &&
          target?.closest('.nf-page-edge-labels') !== undefined,
      };
    });
    assert.ok(hit !== null && hit.found);
    assert.equal(hit.inEdges, false, 'edge hit testing reaches the page/card, not the SVG');
    assert.equal(hit.inLabels, false, 'labels never intercept the pointer');

    // Arrow chrome does not break the Page fragment selection path.
    await currentSheet().locator('[data-fragment-block="direct"]').click();
    assert.equal(await selectedBlockId(), 'direct');
    assert.equal(await activePageView().locator('[contenteditable="true"]').count(), 0);

    // Page Edit keeps the arrows and the overlay paints above them.
    await page.keyboard.press('Meta+e');
    await page.waitForFunction(
      (path) => window.__noteforestTest.viewState()[path]?.interactionMode === 'edit',
      (await h.state()).activeTab,
      { timeout: 5000 },
    );
    assert.equal(await svg.count(), 1, 'Page Edit keeps the edge layer');
    assert.equal(Number(await svg.getAttribute('data-page-edge-count')), 3);
    await currentSheet().locator('[data-fragment-block="direct"]').dblclick();
    const overlay = currentSlot().locator('[data-page-edit-overlay="true"]');
    await overlay.waitFor({ timeout: 10000 });
    const stacking = await overlay.evaluate((element) => {
      const overlayZ = Number(getComputedStyle(element).zIndex);
      const edgesZ = Number(
        getComputedStyle(element.closest('.nf-page-sheet-wrap')?.querySelector('.nf-page-edges') ??
          element).zIndex,
      );
      return { overlayZ, edgesZ };
    });
    assert.ok(
      Number.isFinite(stacking.overlayZ) && Number.isFinite(stacking.edgesZ),
      'both layers report a stacking index',
    );
    assert.ok(stacking.overlayZ > stacking.edgesZ, 'Page Edit sits above the arrow layer');
    assert.equal(await activePageView().locator('[contenteditable="true"]').count(), 1);
  });

  it('continues both B2 tree trunks across pages while references keep their indicators', async () => {
    const env = ui.isolated('r2a-cross-page');
    await launch('r2a-cross-page');
    const packagePath = await openPackage(env, 'Page arrows cross page', pageArrowsDocument());
    // A narrow page forces mode B2: callouts and children sit below the source
    // on two independent trunks. The manual breaks put callout B and the
    // reference target on page 2; the direct child follows the callout stack.
    const resolved = await setPageSettingsOverride(packagePath, {
      setup: {
        size: 'A5',
        orientation: 'portrait',
        margins: { top: 30, right: 30, bottom: 30, left: 30 },
      },
      manualBreakBeforeBlockIds: ['callout', 'ref'],
    });
    assert.equal(resolved.theme.pagePacking, 'beside');
    assert.deepEqual(resolved.manualBreakBeforeBlockIds, ['callout', 'ref']);
    await showPageRead();
    const count = await pageCount();
    assert.ok(count >= 2, `the manual breaks derive at least two pages, got ${count}`);
    assert.equal(await currentPageNumber(), 1);

    // Page 1 owns the two below trunk starts. No primary tree edge is on this
    // page and no p.N chip is drawn for a tree trunk.
    const first = await allEdges();
    assert.deepEqual(first, []);
    assert.equal(
      await currentSheet().locator('[data-page-edge-label]').count(),
      0,
      'no p.N chip is drawn for a tree edge',
    );
    const page1Trunks = await currentSheet()
      .locator('[data-page-trunk-id]')
      .evaluateAll((elements) =>
        elements.map((element) => ({
          id: element.getAttribute('data-page-trunk-id'),
          group: element.getAttribute('data-page-trunk-group'),
          x: Number(element.getAttribute('data-page-trunk-x')),
          start: element.getAttribute('data-page-trunk-start'),
          end: element.getAttribute('data-page-trunk-end'),
        })),
      );
    assert.deepEqual(
      page1Trunks.map((trunk) => trunk.id).sort(),
      ['source:below:callout', 'source:below:child'],
    );
    const source = await fragmentBox('source');
    const pageContent = await currentSheet()
      .locator('[data-page-content]')
      .evaluate((element) => Number.parseFloat(element.style.height));
    for (const trunk of page1Trunks) {
      assert.ok(Math.abs(parsePoint(trunk.start).y - (source.top + source.height)) <= 0.75);
      assert.ok(Math.abs(parsePoint(trunk.end).y - pageContent) <= 0.75);
    }
    const page1Callout = page1Trunks.find((trunk) => trunk.group === 'callout');
    const page1Child = page1Trunks.find((trunk) => trunk.group === 'child');
    assert.ok(page1Callout !== undefined && page1Child !== undefined);
    assert.ok(page1Child.x < page1Callout.x, 'the two trunks stay independent');

    const bounds = await currentSheet().locator('[data-page-content]').evaluate((element) => {
      const content = element.getBoundingClientRect();
      const svgElement = element.querySelector('.nf-page-edges');
      if (svgElement === null) return null;
      const svg = svgElement.getBoundingClientRect();
      return {
        content: { left: content.left, right: content.right, top: content.top, bottom: content.bottom },
        svg: { left: svg.left, right: svg.right, top: svg.top, bottom: svg.bottom },
      };
    });
    assert.ok(bounds !== null);
    assert.ok(Math.abs(bounds.svg.left - bounds.content.left) <= 1);
    assert.ok(Math.abs(bounds.svg.right - bounds.content.right) <= 1);
    assert.ok(Math.abs(bounds.svg.top - bounds.content.top) <= 1);
    assert.ok(Math.abs(bounds.svg.bottom - bounds.content.bottom) <= 1);
    assert.equal(
      await currentSheet().locator('.nf-page-edges').evaluate((element) => getComputedStyle(element).overflow),
      'hidden',
      'trunk ink is clipped to the page content box',
    );

    await ui.gotoPage(2);
    await ui.waitCurrentPage(2);
    const second = await allEdges();
    const calloutIn = second.find((edge) => edge.branchId === 'branch-callout');
    const directIn = second.find((edge) => edge.branchId === 'branch-direct');
    assert.equal(calloutIn?.direction, 'trunk');
    assert.equal(calloutIn?.targetPage, null);
    assert.equal(calloutIn?.trunkGroup, 'callout');
    assert.equal(directIn?.direction, 'trunk');
    assert.equal(directIn?.targetPage, null);
    assert.equal(directIn?.trunkGroup, 'child');
    const page2Trunks = await currentSheet()
      .locator('[data-page-trunk-id]')
      .evaluateAll((elements) =>
        elements.map((element) => ({
          id: element.getAttribute('data-page-trunk-id'),
          group: element.getAttribute('data-page-trunk-group'),
          x: Number(element.getAttribute('data-page-trunk-x')),
          start: element.getAttribute('data-page-trunk-start'),
          end: element.getAttribute('data-page-trunk-end'),
          segments: Number(element.getAttribute('data-page-trunk-segment-count')),
        })),
      );
    assert.deepEqual(
      page2Trunks.map((trunk) => trunk.id).sort(),
      ['source:below:callout', 'source:below:child'],
    );
    for (const trunk of page2Trunks) {
      assert.equal(trunk.segments, 2);
      assert.equal(parsePoint(trunk.start).x, trunk.x);
      assert.equal(parsePoint(trunk.end).x, trunk.x);
      assert.equal(parsePoint(trunk.start).y, 0);
    }

    // The reference target is on the last page: only it gets a `← p.1` chip.
    const lastPage = count;
    await ui.gotoPage(lastPage);
    await ui.waitCurrentPage(lastPage);
    const lastEdges = await allEdges();
    const referenceIn = lastEdges.find((edge) => edge.branchId === 'branch-reference');
    assert.equal(referenceIn?.direction, 'from-edge');
    assert.equal(referenceIn?.targetPage, '1');
    assert.ok(
      Math.abs(parsePoint(referenceIn?.from).x) <= 0.6,
      'reference indicator starts at the content edge',
    );
    const inLabels = await currentSheet()
      .locator('[data-page-edge-label="from-edge"]')
      .evaluateAll((elements) => elements.map((element) => element.textContent?.trim()));
    assert.deepEqual(inLabels, ['← p.1'], 'only the reference gets a page chip');

    // Page Edit keeps the last-page reference indicator and the same single
    // edge layer.
    await page.keyboard.press('Meta+e');
    await page.waitForFunction(
      (path) => window.__noteforestTest.viewState()[path]?.interactionMode === 'edit',
      packagePath,
      { timeout: 5000 },
    );
    assert.equal(await currentSheet().locator('[data-page-edge-label="from-edge"]').count(), 1);
    assert.equal(await currentSheet().locator('.nf-page-edges').count(), 1);
  });

  it('never measures pages or renders page chrome in Continuous at 1440 and 960', async () => {
    const env = ui.isolated('r2a-continuous');
    await launch('r2a-continuous');
    const packagePath = await openPackage(env, 'Continuous without pages', multiPageBlocksDocument());

    await page.evaluate(() => {
      const probe = { hosts: 0 };
      window.__r2aProbe = probe;
      probe.observer = new MutationObserver((records) => {
        for (const record of records) {
          for (const node of record.addedNodes) {
            if (node instanceof Element && node.classList.contains('nf-measure-host')) {
              probe.hosts += 1;
            }
          }
        }
      });
      probe.observer.observe(document.body, { childList: true, subtree: true });
    });

    async function probe() {
      return page.evaluate(() => ({
        hosts: window.__r2aProbe?.hosts ?? -1,
        liveHosts: document.querySelectorAll('.nf-measure-host').length,
        markers: document.querySelectorAll('[data-page-marker]').length,
        markerLayers:
          document.querySelectorAll('.nf-page-markers, .nf-page-marker, .nf-page-marker-chip').length,
        pageViews: document.querySelectorAll('.nf-page-view').length,
        sheets: document.querySelectorAll('.nf-page-sheet').length,
        pageIndicators: document.querySelectorAll('[data-page-indicator]').length,
        continues: document.querySelectorAll('.nf-page-continues-list').length,
        ghosts: document.querySelectorAll('.nf-page-ghost-list').length,
        edges: document.querySelectorAll('.nf-page-edges').length,
      }));
    }

    async function assertContinuous(where) {
      const state = await probe();
      assert.equal(state.hosts, 0, `${where}: no page measurement host was created`);
      assert.equal(state.liveHosts, 0, `${where}: no measurement host is mounted`);
      assert.equal(state.markers, 0, `${where}: no data-page-marker`);
      assert.equal(state.markerLayers, 0, `${where}: no marker chrome`);
      assert.equal(state.pageViews, 0, `${where}: no Page view`);
      assert.equal(state.sheets, 0, `${where}: no page sheet`);
      assert.equal(state.pageIndicators, 0, `${where}: no page numbers`);
      assert.equal(state.continues, 0, `${where}: no continuation chips`);
      assert.equal(state.ghosts, 0, `${where}: no ghost markers`);
      assert.equal(state.edges, 0, `${where}: no page arrow layer`);
    }

    await page.waitForTimeout(350);
    await assertContinuous('Continuous Edit 1440');

    // A canonical revision change would run the old Continuous marker model.
    // It must not create any measurement host now.
    const structure = await ui.structure();
    const firstBlockId = structure.chapters[0].topLevelBlockIds[0];
    await ui.applyCommand({
      type: 'block.editContent',
      blockId: firstBlockId,
      content: {
        type: 'doc',
        children: [
          { type: 'paragraph', children: [{ type: 'text', text: 'Edited in Continuous only.' }] },
        ],
      },
    });
    await page.waitForTimeout(500);
    await assertContinuous('Continuous Edit after an edit');

    await page.keyboard.press('Meta+e');
    await page.waitForFunction(
      (path) => window.__noteforestTest.viewState()[path]?.interactionMode === 'read',
      packagePath,
      { timeout: 5000 },
    );
    await page.waitForTimeout(350);
    await assertContinuous('Continuous Read 1440');

    await h.setWindowSize(960, 720);
    await page.waitForTimeout(350);
    await assertContinuous('Continuous Read 960');

    await page.keyboard.press('Meta+e');
    await page.waitForFunction(
      (path) => window.__noteforestTest.viewState()[path]?.interactionMode === 'edit',
      packagePath,
      { timeout: 5000 },
    );
    await page.waitForTimeout(350);
    await assertContinuous('Continuous Edit 960');

    // Page mounts the one model; returning to Continuous disposes it and a new
    // edit must not measure again.
    await showPageRead();
    assert.ok(Number(await activePageView().getAttribute('data-page-count')) > 1);
    const pageHosts = await page.evaluate(() => window.__r2aProbe?.hosts ?? 0);
    assert.ok(pageHosts > 0, 'Page measured through its own model');
    await page.keyboard.press('Meta+2');
    await page.waitForSelector('.nf-editor[data-active="true"] .nf-page-view', {
      state: 'detached',
    });
    await page.evaluate(() => {
      window.__r2aProbe.hosts = 0;
    });
    await ui.applyCommand({
      type: 'block.editContent',
      blockId: firstBlockId,
      content: {
        type: 'doc',
        children: [
          { type: 'paragraph', children: [{ type: 'text', text: 'Back to Continuous, still no pages.' }] },
        ],
      },
    });
    await page.waitForTimeout(500);
    await assertContinuous('Continuous after leaving Page');
  });
});
}

{
// --- r2d-page-edge-style.test.mjs ---
const tempRoot = artifactsPath('r2d-ui');
const outputDir = artifactsPath('r2d', 'ui');
const ui = createUiSession({ tempRoot });
const h = ui.harness;
let page;

const MIN_STEM = 12;

async function launch(name, width = 1440, height = 900) {
  page = await ui.launch(ui.isolated(name));
  await h.setWindowSize(width, height);
}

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

function activePageView() {
  return page.locator('.nf-editor[data-active="true"] .nf-page-view');
}

/** The sheet the toolbar indicator names: page-local queries read this one. */
function currentSheet() {
  return activePageView().locator('.nf-page-sheet[data-page-current="true"]');
}

/** The current page's slot: the sheet plus the Page Edit overlay over it. */
function currentSlot() {
  return activePageView().locator('[data-page-slot-current="true"]');
}

async function waitPageReady(expectedCount = null) {
  await page.waitForFunction(
    (count) => {
      const view = document.querySelector('.nf-editor[data-active="true"] .nf-page-view');
      if (view === null) return false;
      if (view.getAttribute('data-ready') !== 'true') return false;
      if (view.getAttribute('data-updating') === 'true') return false;
      if (count !== null && Number(view.getAttribute('data-page-count')) !== count) return false;
      return true;
    },
    expectedCount,
    { timeout: 30000 },
  );
}

async function showPageRead() {
  await page.keyboard.press('Meta+3');
  await page.waitForSelector('.nf-editor[data-active="true"] .nf-page-view');
  await waitPageReady();
  await ui.ensureInteractionMode('read');
}

async function showContinuous() {
  await page.keyboard.press('Meta+2');
  await page.waitForSelector('.nf-editor[data-active="true"] [data-block-card]');
}

async function pageCount() {
  return Number(await activePageView().getAttribute('data-page-count'));
}

async function modelRuns() {
  return Number(await activePageView().getAttribute('data-model-runs'));
}

async function waitForRunAtLeast(expected) {
  await page.waitForFunction(
    (count) => {
      const view = document.querySelector('.nf-editor[data-active="true"] .nf-page-view');
      if (view === null || view.getAttribute('data-ready') !== 'true') return false;
      return Number(view.getAttribute('data-model-runs')) >= count;
    },
    expected,
    { timeout: 30000 },
  );
}

async function currentPageNumber() {
  return Number(await activePageView().getAttribute('data-current-page'));
}

async function setPageSettingsOverride(packagePath, override) {
  return page.evaluate(
    ({ path, value }) => window.__noteforestTest.setPageSettingsOverride(path, value),
    { path: packagePath, value: override },
  );
}

async function contentBox() {
  return currentSheet()
    .locator('[data-page-content]')
    .evaluate((element) => ({
      width: Number.parseFloat(element.style.width),
      height: Number.parseFloat(element.style.height),
    }));
}

async function fragmentBoxes() {
  return currentSheet()
    .locator('.nf-page-fragment')
    .evaluateAll((elements) =>
      elements.map((element) => ({
        blockId: element.getAttribute('data-fragment-block') ?? '',
        left: Number.parseFloat(element.style.left),
        top: Number.parseFloat(element.style.top),
        width: Number.parseFloat(element.style.width),
        height: Number.parseFloat(element.style.height),
      })),
    );
}

function parsePoint(value) {
  const [x, y] = (value ?? '').split(',').map(Number);
  assert.ok(Number.isFinite(x) && Number.isFinite(y), `point ${value} parses`);
  return { x, y };
}

function parseRoute(value) {
  return (value ?? '')
    .split(' ')
    .filter((part) => part.length > 0)
    .map(parsePoint);
}

function isOrthogonal(points) {
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1];
    const current = points[index];
    if (
      Math.abs(previous.x - current.x) > 0.01 &&
      Math.abs(previous.y - current.y) > 0.01
    ) {
      return false;
    }
  }
  return true;
}

function routeHitsRect(points, rect, tolerance = 1) {
  for (let index = 1; index < points.length; index += 1) {
    const start = points[index - 1];
    const end = points[index];
    const left = Math.min(start.x, end.x);
    const right = Math.max(start.x, end.x);
    const top = Math.min(start.y, end.y);
    const bottom = Math.max(start.y, end.y);
    const horizontal = Math.abs(start.y - end.y) < 0.01;
    const hit = horizontal
      ? top > rect.top + tolerance &&
        top < rect.top + rect.height - tolerance &&
        right > rect.left + tolerance &&
        left < rect.left + rect.width - tolerance
      : left > rect.left + tolerance &&
        left < rect.left + rect.width - tolerance &&
        bottom > rect.top + tolerance &&
        top < rect.top + rect.height - tolerance;
    if (hit) return true;
  }
  return false;
}

async function readEdges() {
  return currentSheet()
    .locator('[data-page-edge-id]')
    .evaluateAll((elements) =>
      elements.map((element) => {
        const path = element.querySelector('.nf-page-edge-path');
        const arrow = element.querySelector('.nf-page-edge-arrow');
        return {
          branchId: element.getAttribute('data-page-edge-id') ?? '',
          role: element.getAttribute('data-page-edge-role') ?? '',
          direction: element.getAttribute('data-page-edge-direction') ?? '',
          targetPage: element.getAttribute('data-page-edge-target-page'),
          fromBlock: element.getAttribute('data-page-edge-from-block') ?? '',
          toBlock: element.getAttribute('data-page-edge-to-block') ?? '',
          from: element.getAttribute('data-page-edge-from') ?? '',
          to: element.getAttribute('data-page-edge-to') ?? '',
          route: element.getAttribute('data-page-edge-route') ?? '',
          tip: element.getAttribute('data-page-edge-tip') ?? '',
          entry: element.getAttribute('data-page-edge-entry') ?? '',
          arrow: element.getAttribute('data-page-edge-arrow') ?? '',
          stem: Number(element.getAttribute('data-page-edge-stem')),
          blocked: element.getAttribute('data-page-edge-blocked') === 'true',
          anchorStart: element.getAttribute('data-page-edge-anchor-start') === 'true',
          pathD: path?.getAttribute('d') ?? '',
          arrowD: arrow?.getAttribute('d') ?? '',
          pathWidth:
            path === null || path === undefined
              ? ''
              : getComputedStyle(path).strokeWidth,
          pathDash:
            path === null || path === undefined
              ? ''
              : getComputedStyle(path).strokeDasharray,
          arrowFill:
            arrow === null || arrow === undefined
              ? ''
              : getComputedStyle(arrow).fill,
          arrowStroke:
            arrow === null || arrow === undefined
              ? ''
              : getComputedStyle(arrow).stroke,
        };
      }),
    );
}

async function assertOrthogonalPageRoutes(label) {
  const edges = await readEdges();
  assert.ok(edges.length > 0, `${label}: page has edges`);
  const bounds = await contentBox();
  const fragments = await fragmentBoxes();
  for (const edge of edges) {
    assert.equal(edge.blocked, false, `${label}/${edge.branchId}: route is not blocked`);
    assert.equal(
      edge.pathD.includes('C'),
      false,
      `${label}/${edge.branchId}: no cubic Bezier command`,
    );
    const route = parseRoute(edge.route);
    assert.ok(route.length >= 2, `${label}/${edge.branchId}: route has points`);
    assert.ok(isOrthogonal(route), `${label}/${edge.branchId}: route is orthogonal`);
    for (const point of route) {
      assert.ok(
        point.x >= -0.6 && point.x <= bounds.width + 0.6,
        `${label}/${edge.branchId}: x ${point.x} stays in the page content`,
      );
      assert.ok(
        point.y >= -0.6 && point.y <= bounds.height + 0.6,
        `${label}/${edge.branchId}: y ${point.y} stays in the page content`,
      );
    }
    if (edge.direction === 'same-page' || edge.direction === 'trunk') {
      for (const fragment of fragments) {
        if (fragment.blockId === edge.fromBlock || fragment.blockId === edge.toBlock) {
          continue;
        }
        assert.equal(
          routeHitsRect(route, fragment),
          false,
          `${label}/${edge.branchId}: route never hides behind ${fragment.blockId}`,
        );
      }
      const tip = parsePoint(edge.tip);
      const routeTip = route.at(-1);
      assert.ok(
        Math.abs(tip.x - routeTip.x) <= 0.01 && Math.abs(tip.y - routeTip.y) <= 0.01,
        `${label}/${edge.branchId}: tip matches the route end`,
      );
      if (edge.entry === 'left') {
        assert.equal(edge.arrow, 'right', `${label}/${edge.branchId}: left entry points right`);
        assert.ok(
          edge.stem >= MIN_STEM - 0.01,
          `${label}/${edge.branchId}: final stem is at least ${MIN_STEM}px`,
        );
        const before = route.at(-2);
        assert.ok(before !== undefined, `${label}/${edge.branchId}: has a penultimate point`);
        assert.ok(
          Math.abs(before.y - tip.y) <= 0.01 && tip.x - before.x >= MIN_STEM - 0.01,
          `${label}/${edge.branchId}: final segment enters the left edge horizontally`,
        );
      }
    } else {
      assert.equal(route.length, 2, `${label}/${edge.branchId}: cross-page indicator is straight`);
      assert.equal(route[0].y, route[1].y, `${label}/${edge.branchId}: cross-page line is horizontal`);
    }
    if (edge.role === 'primary') {
      assert.ok(edge.arrowD.endsWith('Z'), `${label}/${edge.branchId}: primary arrow is filled`);
      assert.notEqual(edge.arrowFill, 'none', `${label}/${edge.branchId}: primary arrow has fill`);
    } else {
      assert.equal(
        edge.arrowD.endsWith('Z'),
        false,
        `${label}/${edge.branchId}: reference arrow is an open chevron`,
      );
      assert.equal(edge.arrowFill, 'none', `${label}/${edge.branchId}: reference arrow is not filled`);
      assert.notEqual(edge.pathDash, 'none', `${label}/${edge.branchId}: reference route is dashed`);
    }
  }
  const widths = new Set(edges.map((edge) => edge.pathWidth));
  assert.equal(widths.size, 1, `${label}: primary and reference use one stroke width`);
  return edges;
}

async function pointerProbe() {
  return currentSheet().locator('.nf-page-edges').evaluate((element) => {
    const path = element.querySelector('.nf-page-edge-path');
    if (path === null || !(path instanceof SVGPathElement)) return null;
    const point = path.getPointAtLength(path.getTotalLength() / 2);
    const matrix = path.getScreenCTM();
    if (matrix === null) return null;
    const screen = new DOMPoint(point.x, point.y).matrixTransform(matrix);
    const target = document.elementFromPoint(screen.x, screen.y);
    return {
      found: target !== null,
      inEdges:
        target?.closest('.nf-page-edges') !== null &&
        target?.closest('.nf-page-edges') !== undefined,
      inLabels:
        target?.closest('.nf-page-edge-labels') !== null &&
        target?.closest('.nf-page-edge-labels') !== undefined,
    };
  });
}

describe('R2d page edge style', () => {
  before(async () => {
    await rm(tempRoot, { recursive: true, force: true });
    await mkdir(outputDir, { recursive: true });
  });

  afterEach(async () => {
    await h.quit();
  });

  after(async () => {
    assert.deepEqual(h.pageErrors, [], `renderer errors: ${h.pageErrors.join('; ')}`);
  });

  it('renders Page Read arrows as shared orthogonal routes and avoids earlier siblings', async () => {
    const env = ui.isolated('r2d-page-read');
    await launch('r2d-page-read');
    await openPackage(env, 'R2d page read', compactionDocument());
    await showPageRead();

    assert.equal(await pageCount(), 1, 'the compaction fixture fits one landscape page');
    const edges = await assertOrthogonalPageRoutes('Page Read 1440');

    const leaf2 = edges.find((edge) => edge.branchId === 'branch-comp-leaf-2');
    const leaf3 = edges.find((edge) => edge.branchId === 'branch-comp-leaf-3');
    assert.ok(leaf2 !== undefined && leaf3 !== undefined);
    assert.equal(leaf2.entry, 'left');
    assert.equal(leaf3.entry, 'left');

    const callout = edges.find((edge) => edge.branchId === 'branch-comp-callout');
    assert.equal(callout.anchorStart, true, 'the callout edge starts at the resolved anchor');
    const reference = edges.find((edge) => edge.branchId === 'branch-comp-reference');
    assert.equal(reference.role, 'reference');
    assert.equal(reference.direction, 'same-page');

    // The regression's exact shape: parent → third/fourth sibling must not
    // intersect the callout/child/later cards.
    const fragments = await fragmentBoxes();
    const blockers = fragments.filter((fragment) =>
      ['comp-callout', 'comp-child', 'comp-leaf-2'].includes(fragment.blockId),
    );
    for (const edge of [leaf2, leaf3]) {
      for (const blocker of blockers) {
        if (blocker.blockId === edge.toBlock) continue;
        assert.equal(
          routeHitsRect(parseRoute(edge.route), blocker),
          false,
          `${edge.branchId} stays out of ${blocker.blockId}`,
        );
      }
    }

    // One shared arrow/glow language with Continuous: primary filled, reference
    // open and dashed, same width. Page CSS consumes the shared token.
    const probe = await pointerProbe();
    assert.ok(probe !== null && probe.found);
    assert.equal(probe.inEdges, false, 'the SVG never intercepts a pointer');
    assert.equal(probe.inLabels, false, 'labels never intercept a pointer');
    assert.equal(
      await activePageView()
        .locator('.nf-page-edges')
        .evaluate((element) => getComputedStyle(element).pointerEvents),
      'none',
    );

    // Page fragment selection still works through the arrow layer.
    await currentSheet().locator('[data-fragment-block="comp-child"]').click();
    const state = await h.state();
    assert.equal(
      state.runtimes.find((item) => item.packagePath === state.activeTab)?.selectedBlockId,
      'comp-child',
    );

    await h.screenshot(
      artifactsPath('r2d', 'ui', 'page-read-arrows-1440x900-landscape.png'),
      { width: 1440, height: 900 },
    );
  });

  it('keeps the orthogonal route language at 960x720 and on A4 portrait', async () => {
    const env = ui.isolated('r2d-sizes');
    await launch('r2d-sizes');
    const packagePath = await openPackage(env, 'R2d page sizes', compactionDocument());
    await showPageRead();

    await h.setWindowSize(960, 720);
    await waitPageReady();
    await assertOrthogonalPageRoutes('Page Read 960 landscape');
    await h.screenshot(
      artifactsPath('r2d', 'ui', 'page-read-arrows-960x720-landscape.png'),
      { width: 960, height: 720 },
    );

    const portraitStart = await modelRuns();
    const portrait = await setPageSettingsOverride(packagePath, {
      setup: { orientation: 'portrait' },
    });
    assert.equal(portrait.setup.orientation, 'portrait');
    await waitForRunAtLeast(portraitStart + 1);
    await waitPageReady();
    await assertOrthogonalPageRoutes('Page Read 960 portrait');
    await h.screenshot(
      artifactsPath('r2d', 'ui', 'page-read-arrows-960x720-portrait.png'),
      { width: 960, height: 720 },
    );

    await h.setWindowSize(1440, 900);
    await waitPageReady();
    await assertOrthogonalPageRoutes('Page Read 1440 portrait');
    await h.screenshot(
      artifactsPath('r2d', 'ui', 'page-read-arrows-1440x900-portrait.png'),
      { width: 1440, height: 900 },
    );

    const landscapeStart = await modelRuns();
    await setPageSettingsOverride(packagePath, { setup: { orientation: 'landscape' } });
    await waitForRunAtLeast(landscapeStart + 1);
    await waitPageReady();
    await h.setWindowSize(1440, 900);
    await assertOrthogonalPageRoutes('Page Read 1440 landscape restored');
    await h.screenshot(
      artifactsPath('r2d', 'ui', 'page-read-arrows-1440x900-landscape-restored.png'),
      { width: 1440, height: 900 },
    );
  });

  it('keeps the same routes in Page Edit and leaves Continuous geometry unchanged', async () => {
    const env = ui.isolated('r2d-edit');
    await launch('r2d-edit');
    const packagePath = await openPackage(env, 'R2d page edit', compactionDocument());
    await showPageRead();
    await assertOrthogonalPageRoutes('Page Read before edit');

    await page.keyboard.press('Meta+e');
    await page.waitForFunction(
      (path) => window.__noteforestTest.viewState()[path]?.interactionMode === 'edit',
      packagePath,
      { timeout: 5000 },
    );
    await waitPageReady();
    await assertOrthogonalPageRoutes('Page Edit');

    await currentSheet().locator('[data-fragment-block="comp-child"]').dblclick();
    const overlay = currentSlot().locator('[data-page-edit-overlay="true"]');
    await overlay.waitFor({ timeout: 10000 });
    const stacking = await overlay.evaluate((element) => {
      const overlayZ = Number(getComputedStyle(element).zIndex);
      const edgesZ = Number(
        getComputedStyle(
          element.closest('.nf-page-sheet-wrap')?.querySelector('.nf-page-edges') ?? element,
        ).zIndex,
      );
      return { overlayZ, edgesZ };
    });
    assert.ok(stacking.overlayZ > stacking.edgesZ, 'Page Edit overlay sits above the arrow layer');
    await h.screenshot(
      artifactsPath('r2d', 'ui', 'page-edit-overlay-arrows-1440x900.png'),
      { width: 1440, height: 900 },
    );
    await page.keyboard.press('Escape');
    await overlay.waitFor({ state: 'detached', timeout: 10000 });

    // Continuous keeps its own router and never mounts the page arrow layer.
    await showContinuous();
    assert.equal(await page.locator('.nf-page-view').count(), 0);
    assert.equal(await page.locator('.nf-page-edges').count(), 0);
    const continuous = await page
      .locator('.nf-editor[data-active="true"] .nf-edge-path')
      .evaluateAll((elements) => elements.map((element) => element.getAttribute('d') ?? ''));
    assert.ok(continuous.length > 0, 'Continuous still renders primary arrows');
    for (const path of continuous) {
      assert.equal(path.includes('C'), false, 'Continuous primary elbows stay orthogonal');
    }
    assert.ok(
      (await page.locator('[data-reference-edge-id]').count()) > 0,
      'Continuous reference edges remain',
    );
    await h.screenshot(
      artifactsPath('r2d', 'ui', 'continuous-arrows-1440x900.png'),
      { width: 1440, height: 900 },
    );
  });

  it('renders cross-page trunk arms and the reference indicator with the shared style', async () => {
    const env = ui.isolated('r2d-cross-page');
    await launch('r2d-cross-page');
    const packagePath = await openPackage(env, 'R2d cross page', pageArrowsDocument());
    const resolved = await setPageSettingsOverride(packagePath, {
      setup: {
        size: 'A5',
        orientation: 'portrait',
        margins: { top: 30, right: 30, bottom: 30, left: 30 },
      },
      manualBreakBeforeBlockIds: ['callout', 'ref'],
    });
    assert.equal(resolved.theme.pagePacking, 'beside');
    assert.deepEqual(resolved.manualBreakBeforeBlockIds, ['callout', 'ref']);
    await showPageRead();
    const count = await pageCount();
    assert.ok(count >= 2, `expected at least two pages, got ${count}`);
    assert.equal(await currentPageNumber(), 1);

    const bounds = await contentBox();
    // Page 1 owns the two B2 trunk starts; the arms are on page 2.
    const firstEdges = await readEdges();
    assert.deepEqual(firstEdges, []);
    const firstTrunks = await currentSheet()
      .locator('[data-page-trunk-id]')
      .evaluateAll((elements) =>
        elements.map((element) => ({
          id: element.getAttribute('data-page-trunk-id'),
          group: element.getAttribute('data-page-trunk-group'),
          x: Number(element.getAttribute('data-page-trunk-x')),
          start: element.getAttribute('data-page-trunk-start'),
          end: element.getAttribute('data-page-trunk-end'),
          segments: Number(element.getAttribute('data-page-trunk-segment-count')),
        })),
      );
    assert.deepEqual(firstTrunks.map((trunk) => trunk.id).sort(), [
      'source:below:callout',
      'source:below:child',
    ]);
    for (const trunk of firstTrunks) {
      assert.equal(trunk.segments, 2, 'both below trunks span both pages');
      assert.ok(parsePoint(trunk.start).y > 0);
      assert.ok(Math.abs(parsePoint(trunk.end).y - bounds.height) <= 0.6);
    }
    const calloutFirst = firstTrunks.find((trunk) => trunk.group === 'callout');
    const childFirst = firstTrunks.find((trunk) => trunk.group === 'child');
    assert.ok(calloutFirst !== undefined && childFirst !== undefined);
    assert.ok(childFirst.x < calloutFirst.x, 'the two trunks never merge');
    assert.equal(
      await currentSheet().locator('[data-page-edge-label]').count(),
      0,
      'no p.N chip is drawn for a tree edge',
    );

    await ui.gotoPage(2);
    await ui.waitCurrentPage(2);
    await waitPageReady();
    const incoming = await assertOrthogonalPageRoutes('Page 2');
    const calloutIn = incoming.find((edge) => edge.branchId === 'branch-callout');
    const directIn = incoming.find((edge) => edge.branchId === 'branch-direct');
    assert.equal(calloutIn.direction, 'trunk');
    assert.equal(calloutIn.targetPage, null);
    assert.equal(calloutIn.entry, 'left');
    assert.equal(calloutIn.pathD.includes('C'), false);
    assert.equal(directIn.direction, 'trunk');
    assert.equal(directIn.targetPage, null);
    assert.equal(directIn.entry, 'left');
    assert.equal(directIn.pathD.includes('C'), false);
    const secondTrunks = await currentSheet()
      .locator('[data-page-trunk-id]')
      .evaluateAll((elements) =>
        elements.map((element) => ({
          id: element.getAttribute('data-page-trunk-id'),
          x: Number(element.getAttribute('data-page-trunk-x')),
          start: element.getAttribute('data-page-trunk-start'),
          end: element.getAttribute('data-page-trunk-end'),
        })),
      );
    assert.deepEqual(
      secondTrunks.map((trunk) => trunk.id).sort(),
      ['source:below:callout', 'source:below:child'],
    );
    for (const trunk of secondTrunks) {
      const first = firstTrunks.find((candidate) => candidate.id === trunk.id);
      assert.equal(trunk.x, first?.x, 'the trunk x is stable across pages');
      assert.deepEqual(parsePoint(trunk.start), { x: first?.x, y: 0 });
    }

    // The reference target is on the last page and keeps the only page chip.
    const lastPage = count;
    await ui.gotoPage(lastPage);
    await ui.waitCurrentPage(lastPage);
    const referenceIn = (await readEdges()).find(
      (edge) => edge.branchId === 'branch-reference',
    );
    assert.equal(referenceIn?.direction, 'from-edge');
    assert.equal(referenceIn?.targetPage, '1');
    const inLabels = await currentSheet()
      .locator('[data-page-edge-label="from-edge"]')
      .evaluateAll((elements) => elements.map((element) => element.textContent?.trim()));
    assert.deepEqual(inLabels, ['← p.1'], 'only the reference keeps a page chip');

    await page.keyboard.press('Meta+e');
    await page.waitForFunction(
      (path) => window.__noteforestTest.viewState()[path]?.interactionMode === 'edit',
      packagePath,
      { timeout: 5000 },
    );
    await waitPageReady();
    assert.equal(await currentSheet().locator('.nf-page-edges').count(), 1);
    assert.equal(await currentSheet().locator('[data-page-edge-label="from-edge"]').count(), 1);
    assert.equal(await currentSheet().locator('[data-page-trunk-id]').count(), 0);
    await h.screenshot(
      artifactsPath('r2d', 'ui', 'page-read-cross-page-1440x900.png'),
      { width: 1440, height: 900 },
    );
  });

  it('ends the primary shaft at the arrow base, so the head carries no darker band (VF item 4)', async () => {
    const env = ui.isolated('vf-arrow-shaft');
    await launch('vf-arrow-shaft');
    await openPackage(env, 'VF arrow shaft', pageArrowsDocument());
    await showPageRead();
    await waitPageReady();

    // The model route still ends at the tip: `data-page-edge-route` is the
    // router's polyline and must not lose its last point to a render change.
    const edges = await readEdges();
    const primary = edges.filter((edge) => edge.role === 'primary');
    const references = edges.filter((edge) => edge.role === 'reference');
    assert.ok(primary.length >= 2, 'the fixture has more than one primary edge');
    assert.ok(references.length >= 1, 'the fixture has a reference edge');

    const arrowLength = 6;
    const vector = { right: { x: 1, y: 0 }, left: { x: -1, y: 0 }, down: { x: 0, y: 1 }, up: { x: 0, y: -1 } };
    const lastPoint = (pathD) => {
      const match = pathD.match(/(?:L|M) (-?[\d.]+) (-?[\d.]+)\s*$/);
      assert.ok(match !== null, `path "${pathD}" ends with a line command`);
      return { x: Number(match[1]), y: Number(match[2]) };
    };
    for (const edge of primary) {
      const tip = parsePoint(edge.tip);
      const route = parseRoute(edge.route);
      const routeTip = route.at(-1);
      assert.ok(
        Math.abs(routeTip.x - tip.x) <= 0.01 && Math.abs(routeTip.y - tip.y) <= 0.01,
        `${edge.branchId}: the model route still ends at the tip`,
      );
      const end = lastPoint(edge.pathD);
      const direction = vector[edge.arrow ?? 'right'];
      assert.ok(direction !== undefined, `${edge.branchId}: known arrow direction`);
      const base = {
        x: tip.x - direction.x * arrowLength,
        y: tip.y - direction.y * arrowLength,
      };
      assert.ok(
        Math.hypot(end.x - base.x, end.y - base.y) <= 0.02,
        `${edge.branchId}: the rendered shaft ends at the arrow base (${end.x},${end.y} vs ${base.x},${base.y})`,
      );
      assert.ok(
        Math.abs(Math.hypot(tip.x - end.x, tip.y - end.y) - arrowLength) <= 0.02,
        `${edge.branchId}: the shaft is one arrow length short of the tip`,
      );
    }
    // The reference chevron keeps its line to the tip: it is an open head, so
    // the shaft must reach it.
    for (const edge of references) {
      if (edge.direction !== 'same-page') continue;
      const tip = parsePoint(edge.tip);
      const end = lastPoint(edge.pathD);
      assert.ok(
        Math.abs(end.x - tip.x) <= 0.02 && Math.abs(end.y - tip.y) <= 0.02,
        `${edge.branchId}: the reference route still reaches its chevron`,
      );
      assert.equal(edge.arrowD.endsWith('Z'), false, 'the reference head stays open');
    }

    // 200 % evidence: one arrow, cropped from the real Page Read surface.
    for (let index = 0; index < 10; index += 1) {
      await page.locator('[data-zoom-action="in"]').click();
    }
    await page.waitForFunction(
      () =>
        Number(
          document
            .querySelector('.nf-editor[data-active="true"] .nf-page-view')
            ?.getAttribute('data-page-zoom'),
        ) === 200,
      undefined,
      { timeout: 10000 },
    );
    const arrowHead = currentSheet()
      .locator('[data-page-edge-id="branch-direct"] .nf-page-edge-arrow')
      .first();
    const box = await arrowHead.boundingBox();
    assert.ok(box !== null, 'the arrowhead has a screen box at 200 %');
    await h.screenshot(artifactsPath('vf-release-fixes', 'page-read-200-context.png'), {
      width: 1440,
      height: 900,
    });
    // Pixel-exact crop around the head: at 200 % the fixed 6 px head is 12 CSS
    // px wide, so this is the largest honest Page Read view of the artefact.
    const cropWidth = 56;
    const cropHeight = 40;
    await page.screenshot({
      path: artifactsPath('vf-release-fixes', 'arrow-page-read-200.png'),
      clip: {
        x: Math.max(0, box.x + box.width / 2 - cropWidth / 2),
        y: Math.max(0, box.y + box.height / 2 - cropHeight / 2),
        width: cropWidth,
        height: cropHeight,
      },
      scale: 'css',
    });
  });
});
}

{
// --- r2f-page-edge-topology.test.mjs ---
const tempRoot = artifactsPath('r2f-ui');
const outputDir = artifactsPath('r2f', 'ui');
const ui = createUiSession({ tempRoot });
const h = ui.harness;
let page;

const MIN_STEM = 12;
const CALLOUT_GAP = 12;

async function launch(name, width = 1440, height = 900) {
  page = await ui.launch(ui.isolated(name));
  await h.setWindowSize(width, height);
}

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

function activePageView() {
  return page.locator('.nf-editor[data-active="true"] .nf-page-view');
}

async function waitPageReady(expectedCount = null) {
  await page.waitForFunction(
    (count) => {
      const view = document.querySelector('.nf-editor[data-active="true"] .nf-page-view');
      if (view === null) return false;
      if (view.getAttribute('data-ready') !== 'true') return false;
      if (view.getAttribute('data-updating') === 'true') return false;
      if (count !== null && Number(view.getAttribute('data-page-count')) !== count) return false;
      return true;
    },
    expectedCount,
    { timeout: 30000 },
  );
}

async function showPageRead() {
  await page.keyboard.press('Meta+3');
  await page.waitForSelector('.nf-editor[data-active="true"] .nf-page-view');
  await waitPageReady();
  await ui.ensureInteractionMode('read');
}

async function pageCount() {
  return Number(await activePageView().getAttribute('data-page-count'));
}

async function fragmentBoxes() {
  return activePageView()
    .locator('.nf-page-fragment')
    .evaluateAll((elements) =>
      elements.map((element) => ({
        blockId: element.getAttribute('data-fragment-block') ?? '',
        role: element.getAttribute('data-fragment-role'),
        left: Number.parseFloat(element.style.left),
        top: Number.parseFloat(element.style.top),
        width: Number.parseFloat(element.style.width),
        height: Number.parseFloat(element.style.height),
      })),
    );
}

function fragmentOf(boxes, blockId) {
  const box = boxes.find((candidate) => candidate.blockId === blockId);
  assert.ok(box !== undefined, `fragment ${blockId} exists`);
  return box;
}

async function contentBox() {
  return activePageView()
    .locator('[data-page-content]')
    .evaluate((element) => ({
      width: Number.parseFloat(element.style.width),
      height: Number.parseFloat(element.style.height),
    }));
}

function parsePoint(value) {
  const [x, y] = (value ?? '').split(',').map(Number);
  assert.ok(Number.isFinite(x) && Number.isFinite(y), `point ${value} parses`);
  return { x, y };
}

function parseRoute(value) {
  return (value ?? '')
    .split(' ')
    .filter((part) => part.length > 0)
    .map(parsePoint);
}

function isOrthogonal(points) {
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1];
    const current = points[index];
    if (
      Math.abs(previous.x - current.x) > 0.01 &&
      Math.abs(previous.y - current.y) > 0.01
    ) {
      return false;
    }
  }
  return true;
}

function routeHitsRect(points, rect, tolerance = 1) {
  for (let index = 1; index < points.length; index += 1) {
    const start = points[index - 1];
    const end = points[index];
    const left = Math.min(start.x, end.x);
    const right = Math.max(start.x, end.x);
    const top = Math.min(start.y, end.y);
    const bottom = Math.max(start.y, end.y);
    const horizontal = Math.abs(start.y - end.y) < 0.01;
    const hit = horizontal
      ? top > rect.top + tolerance &&
        top < rect.top + rect.height - tolerance &&
        right > rect.left + tolerance &&
        left < rect.left + rect.width - tolerance
      : left > rect.left + tolerance &&
        left < rect.left + rect.width - tolerance &&
        bottom > rect.top + tolerance &&
        top < rect.top + rect.height - tolerance;
    if (hit) return true;
  }
  return false;
}

async function readEdges() {
  return activePageView()
    .locator('[data-page-edge-id]')
    .evaluateAll((elements) =>
      elements.map((element) => {
        const path = element.querySelector('.nf-page-edge-path');
        return {
          branchId: element.getAttribute('data-page-edge-id') ?? '',
          role: element.getAttribute('data-page-edge-role') ?? '',
          direction: element.getAttribute('data-page-edge-direction') ?? '',
          fromBlock: element.getAttribute('data-page-edge-from-block') ?? '',
          toBlock: element.getAttribute('data-page-edge-to-block') ?? '',
          from: element.getAttribute('data-page-edge-from') ?? '',
          to: element.getAttribute('data-page-edge-to') ?? '',
          route: element.getAttribute('data-page-edge-route') ?? '',
          tip: element.getAttribute('data-page-edge-tip') ?? '',
          entry: element.getAttribute('data-page-edge-entry') ?? '',
          arrow: element.getAttribute('data-page-edge-arrow') ?? '',
          stem: Number(element.getAttribute('data-page-edge-stem')),
          placement: element.getAttribute('data-page-edge-placement') ?? '',
          trunkId: element.getAttribute('data-page-edge-trunk-id') ?? '',
          trunkPlacement: element.getAttribute('data-page-edge-trunk-placement') ?? '',
          trunkX: Number(element.getAttribute('data-page-edge-trunk-x')),
          anchorStart: element.getAttribute('data-page-edge-anchor-start') === 'true',
          pathD: path?.getAttribute('d') ?? '',
        };
      }),
    );
}

function edgeOf(edges, branchId) {
  const edge = edges.find((candidate) => candidate.branchId === branchId);
  assert.ok(edge !== undefined, `edge ${branchId} exists`);
  return edge;
}

function assertLeftEntry(edge, label) {
  assert.equal(edge.entry, 'left', `${label}: semantic entry is left`);
  assert.equal(edge.arrow, 'right', `${label}: arrow points right`);
  const tip = parsePoint(edge.tip);
  // The router keeps a 12 px stem except when the card itself starts at the
  // content edge; then only the real available room can be used.
  const stemFloor = tip.x < MIN_STEM - 0.01 ? Math.max(0, tip.x - 0.01) : MIN_STEM - 0.01;
  assert.ok(edge.stem >= stemFloor, `${label}: stem is at least ${stemFloor}px`);
  const route = parseRoute(edge.route);
  assert.ok(isOrthogonal(route), `${label}: route is orthogonal`);
  assert.equal(edge.pathD.includes('C'), false, `${label}: no cubic Bezier command`);
  const routeTip = route.at(-1);
  const before = route.at(-2);
  assert.ok(routeTip !== undefined && before !== undefined, `${label}: route has an arm`);
  assert.ok(
    Math.abs(tip.x - routeTip.x) <= 0.01 && Math.abs(tip.y - routeTip.y) <= 0.01,
    `${label}: tip matches the route end`,
  );
  // Left entry means the final arm is horizontal and arrives at the card's
  // left edge, never at its top or right edge.
  assert.ok(Math.abs(before.y - tip.y) <= 0.01, `${label}: final arm is horizontal`);
  assert.ok(tip.x - before.x >= stemFloor, `${label}: final arm enters from the left`);
}

function routeSnapshot(edges) {
  return edges
    .map((edge) => ({
      branchId: edge.branchId,
      placement: edge.placement,
      trunkId: edge.trunkId,
      trunkPlacement: edge.trunkPlacement,
      trunkX: edge.trunkX,
      from: edge.from,
      to: edge.to,
      route: edge.route,
      entry: edge.entry,
      arrow: edge.arrow,
      stem: edge.stem,
      direction: edge.direction,
    }))
    .sort((left, right) => left.branchId.localeCompare(right.branchId));
}

async function setEditMode(packagePath) {
  await page.keyboard.press('Meta+e');
  await page.waitForFunction(
    (path) => window.__noteforestTest.viewState()[path]?.interactionMode === 'edit',
    packagePath,
    { timeout: 5000 },
  );
  await waitPageReady();
}

describe('R2f Page edge topology', () => {
  before(async () => {
    await rm(tempRoot, { recursive: true, force: true });
    await rm(outputDir, { recursive: true, force: true });
    await mkdir(outputDir, { recursive: true });
  });

  afterEach(async () => {
    await h.quit();
  });

  after(async () => {
    assert.deepEqual(h.pageErrors, [], `renderer errors: ${h.pageErrors.join('; ')}`);
  });

  it('shares one below trunk for wrapped children and callouts, and a nested right trunk', async () => {
    const env = ui.isolated('r2f-read');
    await launch('r2f-read');
    await openPackage(env, 'R2f page topology', pageEdgeTopologyDocument());
    await showPageRead();

    assert.equal(await pageCount(), 1, 'the topology fixture fits one landscape page');
    const boxes = await fragmentBoxes();
    const content = await contentBox();
    const root = fragmentOf(boxes, 'top-root');
    const child1 = fragmentOf(boxes, 'top-child-1');
    const child2 = fragmentOf(boxes, 'top-child-2');
    const grandchild = fragmentOf(boxes, 'top-grandchild');
    const callout1 = fragmentOf(boxes, 'top-callout-1');
    const callout2 = fragmentOf(boxes, 'top-callout-2');

    // R2i wraps the direct-child group below the root at the child indent; R2j
    // mode A moves both callouts into the root's right lane. Child 2 stays in
    // the same level column and the grandchild fits beside child 1.
    assert.ok(
      child1.left >= root.left + 26 - 0.75 && child1.left < root.left + root.width - 0.75,
      'child 1 wraps below the root at the child indent',
    );
    assert.ok(
      Math.abs(child2.left - child1.left) <= 0.75,
      'child 2 shares child 1 level column',
    );
    assert.ok(
      child1.top >= root.top + root.height - 0.75,
      'the wrapped child group starts below the parent card',
    );
    assert.ok(
      child2.top >= child1.top + child1.height - 0.75,
      'child 2 starts below the child 1 card',
    );
    assert.ok(
      grandchild.left >= child1.left + child1.width - 0.75,
      'the grandchild sits beside child 1',
    );
    assert.ok(
      Math.abs(grandchild.top - child1.top) <= 1,
      'the grandchild shares the child 1 y',
    );
    // The two anchored callouts share the right lane; the anchor order decides
    // which one is first, so assert the lane/stack, not a fixture-specific
    // branch position.
    const laneCallouts = [callout1, callout2].sort((left, right) => left.top - right.top);
    const firstCallout = laneCallouts[0];
    const secondCallout = laneCallouts[1];
    assert.ok(
      Math.abs(firstCallout.top - root.top) <= 0.75,
      `the first callout starts at the parent y in the right lane (${firstCallout.top} vs ${root.top})`,
    );
    for (const callout of [callout1, callout2]) {
      assert.ok(
        callout.left >= root.left + root.width - 0.75,
        `${callout.blockId} sits right of the parent card`,
      );
    }
    assert.ok(
      Math.abs(callout1.left - callout2.left) <= 0.75,
      'both callouts share the right lane x',
    );
    assert.ok(
      secondCallout.top >= firstCallout.top + firstCallout.height + CALLOUT_GAP - 0.75,
      'the second callout stacks below the first',
    );
    assert.ok(
      child1.top >= secondCallout.top + secondCallout.height - 0.75,
      'the child group starts below the whole callout stack',
    );

    const edges = await readEdges();
    assert.equal(edges.length, 5, 'the fixture exposes five primary tree edges');
    const child1Edge = edgeOf(edges, 'branch-top-child-1');
    const child2Edge = edgeOf(edges, 'branch-top-child-2');
    const grandchildEdge = edgeOf(edges, 'branch-top-grandchild');
    const callout1Edge = edgeOf(edges, 'branch-top-callout-1');
    const callout2Edge = edgeOf(edges, 'branch-top-callout-2');

    for (const edge of edges) {
      assert.equal(edge.role, 'primary');
      assert.equal(edge.direction, 'same-page');
      assertLeftEntry(edge, edge.branchId);
    }

    // Below group: the wrapped children share one trunk and enter left from
    // the parent card bottom.
    assert.equal(child1Edge.placement, 'below');
    assert.equal(child2Edge.placement, 'below');
    assert.equal(child1Edge.trunkPlacement, 'below');
    assert.equal(child2Edge.trunkPlacement, 'below');
    assert.equal(child1Edge.trunkId, child2Edge.trunkId);
    assert.equal(child2Edge.trunkX, child1Edge.trunkX);
    assert.ok(
      Math.abs(parsePoint(child1Edge.from).y - (root.top + root.height)) <= 0.75,
      'the below trunk starts attached to the parent bottom edge',
    );
    assert.ok(
      parsePoint(child1Edge.from).x < child1.left - 0.75,
      'the below trunk sits left of the wrapped group',
    );
    assert.ok(
      Math.abs(parsePoint(child1Edge.to).x - child1.left) <= 0.75,
      'child 1 arm ends at its left edge',
    );
    assert.ok(
      Math.abs(parsePoint(child2Edge.to).x - child2.left) <= 0.75,
      'child 2 arm ends at its left edge',
    );

    // Callouts own an independent right trunk; they never join the below
    // group. The leader exits the parent card's right side.
    for (const edge of [callout1Edge, callout2Edge]) {
      assert.equal(edge.placement, 'right');
      assert.equal(edge.trunkPlacement, 'right');
      assert.equal(edge.trunkId, 'top-root:right');
      assert.notEqual(edge.trunkId, child1Edge.trunkId);
      assert.ok(
        edge.trunkX > root.left + root.width - 0.75,
        'the callout rail starts right of the parent card',
      );
      assert.ok(edge.trunkX < callout1.left + 0.75, 'the callout rail stays left of its cards');
      assert.ok(
        Math.abs(parsePoint(edge.from).x - (root.left + root.width)) <= 0.75,
        'the mode A leader starts at the parent right side',
      );
    }
    assert.equal(callout2Edge.trunkId, callout1Edge.trunkId);
    assert.deepEqual(callout1Edge.from, callout2Edge.from);

    // The grandchild is a right target of child 1 on an independent nested
    // right trunk, never either root group trunk.
    assert.equal(grandchildEdge.placement, 'right');
    assert.equal(grandchildEdge.trunkPlacement, 'right');
    assert.match(grandchildEdge.trunkId, /^top-child-1:right$/);
    assert.notEqual(grandchildEdge.trunkId, child1Edge.trunkId);
    assert.notEqual(grandchildEdge.trunkId, callout1Edge.trunkId);
    assert.ok(
      grandchildEdge.trunkX > child1.left + child1.width - 0.75,
      'the nested right trunk starts right of child 1',
    );
    assert.ok(
      grandchildEdge.trunkX < grandchild.left + 0.75,
      'the nested right trunk stays left of the grandchild',
    );
    assert.ok(
      Math.abs(parsePoint(grandchildEdge.from).x - (child1.left + child1.width)) <= 0.75,
      'the nested right trunk leaves the child 1 right edge',
    );
    assert.ok(
      Math.abs(parsePoint(grandchildEdge.to).x - grandchild.left) <= 0.75,
      'the grandchild enters at its left edge',
    );

    // R2d obstacle rule still holds: no route hides behind another card.
    for (const edge of edges) {
      const route = parseRoute(edge.route);
      for (const fragment of boxes) {
        if (fragment.blockId === edge.fromBlock || fragment.blockId === edge.toBlock) {
          continue;
        }
        assert.equal(
          routeHitsRect(route, fragment),
          false,
          `${edge.branchId} never hides behind ${fragment.blockId}`,
        );
      }
      for (const point of route) {
        assert.ok(
          point.x >= -0.6 && point.x <= content.width + 0.6,
          `${edge.branchId}: x stays in the content box`,
        );
        assert.ok(
          point.y >= -0.6 && point.y <= content.height + 0.6,
          `${edge.branchId}: y stays in the content box`,
        );
      }
    }

    // Anchored callouts still declare their anchor origin for the accessible
    // branch information, even though the visible route uses the shared trunk.
    assert.equal(callout1Edge.anchorStart, true);
    assert.equal(callout2Edge.anchorStart, true);

    await h.screenshot(artifactsPath('r2f', 'ui', 'page-edge-topology-1440x900.png'), {
      width: 1440,
      height: 900,
    });
  });

  it('renders the same routes in Page Edit', async () => {
    const env = ui.isolated('r2f-edit');
    await launch('r2f-edit');
    const packagePath = await openPackage(env, 'R2f page topology edit', pageEdgeTopologyDocument());
    await showPageRead();
    const before = routeSnapshot(await readEdges());

    await setEditMode(packagePath);
    assert.equal(
      await activePageView().locator('.nf-page-edges').count(),
      1,
      'Page Edit keeps the one edge layer',
    );
    const after = routeSnapshot(await readEdges());
    assert.deepEqual(after, before, 'Page Read and Page Edit use identical routes');

    for (const edge of await readEdges()) {
      assertLeftEntry(edge, `Page Edit ${edge.branchId}`);
    }
    await h.screenshot(artifactsPath('r2f', 'ui', 'page-edge-topology-edit-1440x900.png'), {
      width: 1440,
      height: 900,
    });
  });
});
}

{
// --- r2g-page-trunk-continuity.test.mjs ---
const tempRoot = artifactsPath('r2g-ui');
const outputDir = artifactsPath('r2g', 'ui');
const ui = createUiSession({ tempRoot });
const h = ui.harness;
let page;

const MANUAL_BREAKS = ['r2g-grandchild', 'r2g-child-2'];
const MIN_STEM = 12;
const TRUNK_GAP = 0;

async function launch(name, width = 1440, height = 900) {
  page = await ui.launch(ui.isolated(name));
  await h.setWindowSize(width, height);
}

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

function activePageView() {
  return page.locator('.nf-editor[data-active="true"] .nf-page-view');
}

async function waitPageReady(expectedCount = null) {
  await page.waitForFunction(
    (count) => {
      const view = document.querySelector('.nf-editor[data-active="true"] .nf-page-view');
      if (view === null) return false;
      if (view.getAttribute('data-ready') !== 'true') return false;
      if (view.getAttribute('data-updating') === 'true') return false;
      if (count !== null && Number(view.getAttribute('data-page-count')) !== count) return false;
      return true;
    },
    expectedCount,
    { timeout: 30000 },
  );
}

async function showPageRead() {
  await page.keyboard.press('Meta+3');
  await page.waitForSelector('.nf-editor[data-active="true"] .nf-page-view');
  await waitPageReady();
  await ui.ensureInteractionMode('read');
}

/** The sheet the toolbar indicator names: page-local queries read this one. */
function currentSheet() {
  return activePageView().locator('.nf-page-sheet[data-page-current="true"]');
}

async function pageCount() {
  return Number(await activePageView().getAttribute('data-page-count'));
}

async function currentPage() {
  return Number(await activePageView().getAttribute('data-current-page'));
}

/** Scroll to a page start (the jump surface) and wait for the settled page. */
async function goToPage(target) {
  await ui.gotoPage(target);
  await page.waitForFunction(
    (expected) => {
      const view = document.querySelector('.nf-editor[data-active="true"] .nf-page-view');
      return (
        view !== null &&
        Number(view.getAttribute('data-current-page')) === expected &&
        view.getAttribute('data-ready') === 'true' &&
        view.getAttribute('data-updating') === 'false'
      );
    },
    target,
    { timeout: 10000 },
  );
}

async function fragmentBoxes() {
  return currentSheet()
    .locator('.nf-page-fragment')
    .evaluateAll((elements) =>
      elements.map((element) => ({
        blockId: element.getAttribute('data-fragment-block') ?? '',
        role: element.getAttribute('data-fragment-role'),
        left: Number.parseFloat(element.style.left),
        top: Number.parseFloat(element.style.top),
        width: Number.parseFloat(element.style.width),
        height: Number.parseFloat(element.style.height),
      })),
    );
}

function fragmentOf(boxes, blockId) {
  const box = boxes.find((candidate) => candidate.blockId === blockId);
  assert.ok(box !== undefined, `fragment ${blockId} exists`);
  return box;
}

async function contentBox() {
  return currentSheet()
    .locator('[data-page-content]')
    .evaluate((element) => ({
      width: Number.parseFloat(element.style.width),
      height: Number.parseFloat(element.style.height),
    }));
}

function parsePoint(value) {
  const [x, y] = (value ?? '').split(',').map(Number);
  assert.ok(Number.isFinite(x) && Number.isFinite(y), `point ${value} parses`);
  return { x, y };
}

function parseRoute(value) {
  return (value ?? '')
    .split(' ')
    .filter((part) => part.length > 0)
    .map(parsePoint);
}

function assertPointClose(actual, expected, tolerance = 0.02) {
  assert.ok(
    Math.abs(actual.x - expected.x) <= tolerance &&
      Math.abs(actual.y - expected.y) <= tolerance,
    `point ${actual.x},${actual.y} is close to ${expected.x},${expected.y}`,
  );
}

function parseLead(value) {
  if (value === null || value === undefined || value === '') return null;
  const points = value.split(' ').map(parsePoint);
  assert.equal(points.length, 2, 'trunk lead has two points');
  return points;
}

function isOrthogonal(points) {
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1];
    const current = points[index];
    if (
      Math.abs(previous.x - current.x) > 0.01 &&
      Math.abs(previous.y - current.y) > 0.01
    ) {
      return false;
    }
  }
  return true;
}

function routeHitsRect(points, rect, tolerance = 1) {
  for (let index = 1; index < points.length; index += 1) {
    const start = points[index - 1];
    const end = points[index];
    const left = Math.min(start.x, end.x);
    const right = Math.max(start.x, end.x);
    const top = Math.min(start.y, end.y);
    const bottom = Math.max(start.y, end.y);
    const horizontal = Math.abs(start.y - end.y) < 0.01;
    const hit = horizontal
      ? top > rect.top + tolerance &&
        top < rect.top + rect.height - tolerance &&
        right > rect.left + tolerance &&
        left < rect.left + rect.width - tolerance
      : left > rect.left + tolerance &&
        left < rect.left + rect.width - tolerance &&
        bottom > rect.top + tolerance &&
        top < rect.top + rect.height - tolerance;
    if (hit) return true;
  }
  return false;
}

async function readEdges() {
  return currentSheet()
    .locator('[data-page-edge-id]')
    .evaluateAll((elements) =>
      elements.map((element) => {
        const path = element.querySelector('.nf-page-edge-path');
        return {
          branchId: element.getAttribute('data-page-edge-id') ?? '',
          role: element.getAttribute('data-page-edge-role') ?? '',
          direction: element.getAttribute('data-page-edge-direction') ?? '',
          targetPage: element.getAttribute('data-page-edge-target-page'),
          fromBlock: element.getAttribute('data-page-edge-from-block') ?? '',
          toBlock: element.getAttribute('data-page-edge-to-block') ?? '',
          from: element.getAttribute('data-page-edge-from') ?? '',
          to: element.getAttribute('data-page-edge-to') ?? '',
          route: element.getAttribute('data-page-edge-route') ?? '',
          tip: element.getAttribute('data-page-edge-tip') ?? '',
          entry: element.getAttribute('data-page-edge-entry') ?? '',
          arrow: element.getAttribute('data-page-edge-arrow') ?? '',
          stem: Number(element.getAttribute('data-page-edge-stem')),
          placement: element.getAttribute('data-page-edge-placement') ?? '',
          trunkId: element.getAttribute('data-page-edge-trunk-id') ?? '',
          trunkPlacement: element.getAttribute('data-page-edge-trunk-placement') ?? '',
          trunkX: Number(element.getAttribute('data-page-edge-trunk-x')),
          trunkPortPage: Number(element.getAttribute('data-page-edge-trunk-port-page')),
          trunkSegmentPage: Number(
            element.getAttribute('data-page-edge-trunk-segment-page'),
          ),
          trunkSegmentStart:
            element.getAttribute('data-page-edge-trunk-segment-start') ?? '',
          trunkSegmentEnd: element.getAttribute('data-page-edge-trunk-segment-end') ?? '',
          pathD: path?.getAttribute('d') ?? '',
        };
      }),
    );
}

async function readTrunks() {
  return currentSheet()
    .locator('[data-page-trunk-id]')
    .evaluateAll((elements) =>
      elements.map((element) => {
        const path = element.querySelector('.nf-page-trunk-path');
        return {
          trunkId: element.getAttribute('data-page-trunk-id') ?? '',
          parent: element.getAttribute('data-page-trunk-parent') ?? '',
          placement: element.getAttribute('data-page-trunk-placement') ?? '',
          x: Number(element.getAttribute('data-page-trunk-x')),
          port: element.getAttribute('data-page-trunk-port') ?? '',
          portPage: Number(element.getAttribute('data-page-trunk-port-page')),
          page: Number(element.getAttribute('data-page-trunk-page')),
          start: element.getAttribute('data-page-trunk-start') ?? '',
          end: element.getAttribute('data-page-trunk-end') ?? '',
          lead: element.getAttribute('data-page-trunk-lead') ?? '',
          segmentCount: Number(
            element.getAttribute('data-page-trunk-segment-count'),
          ),
          pathD: path?.getAttribute('d') ?? '',
        };
      }),
    );
}

function edgeOf(edges, branchId) {
  const edge = edges.find((candidate) => candidate.branchId === branchId);
  assert.ok(edge !== undefined, `edge ${branchId} exists`);
  return edge;
}

function trunkOf(trunks, trunkId) {
  const trunk = trunks.find((candidate) => candidate.trunkId === trunkId);
  assert.ok(trunk !== undefined, `trunk ${trunkId} exists`);
  return trunk;
}

function assertLeftArm(edge, label) {
  assert.equal(edge.entry, 'left', `${label}: entry is left`);
  assert.equal(edge.arrow, 'right', `${label}: arrow points right`);
  assert.ok(edge.stem >= MIN_STEM - 0.01, `${label}: final stem is at least ${MIN_STEM}px`);
  const route = parseRoute(edge.route);
  assert.ok(isOrthogonal(route), `${label}: route is orthogonal`);
  assert.equal(edge.pathD.includes('C'), false, `${label}: no cubic Bezier command`);
  const tip = parsePoint(edge.tip);
  const routeTip = route.at(-1);
  const before = route.at(-2);
  assert.ok(routeTip !== undefined && before !== undefined, `${label}: route has an arm`);
  assert.ok(
    Math.abs(tip.x - routeTip.x) <= 0.01 && Math.abs(tip.y - routeTip.y) <= 0.01,
    `${label}: tip matches route end`,
  );
  assert.ok(Math.abs(before.y - tip.y) <= 0.01, `${label}: final arm is horizontal`);
  assert.ok(tip.x - before.x >= MIN_STEM - 0.01, `${label}: arm enters from the left`);
}

function routeSnapshot(edges, trunks) {
  return {
    edges: edges
      .map((edge) => ({
        branchId: edge.branchId,
        direction: edge.direction,
        targetPage: edge.targetPage,
        placement: edge.placement,
        from: edge.from,
        to: edge.to,
        route: edge.route,
        entry: edge.entry,
        arrow: edge.arrow,
        stem: edge.stem,
        trunkId: edge.trunkId,
        trunkPlacement: edge.trunkPlacement,
        trunkX: edge.trunkX,
        trunkPortPage: edge.trunkPortPage,
        trunkSegmentPage: edge.trunkSegmentPage,
        trunkSegmentStart: edge.trunkSegmentStart,
        trunkSegmentEnd: edge.trunkSegmentEnd,
      }))
      .sort((left, right) => left.branchId.localeCompare(right.branchId)),
    trunks: trunks
      .map((trunk) => ({
        trunkId: trunk.trunkId,
        parent: trunk.parent,
        placement: trunk.placement,
        x: trunk.x,
        port: trunk.port,
        portPage: trunk.portPage,
        page: trunk.page,
        start: trunk.start,
        end: trunk.end,
        lead: trunk.lead,
        segmentCount: trunk.segmentCount,
      }))
      .sort((left, right) => left.trunkId.localeCompare(right.trunkId)),
  };
}

async function setPageBreaks(packagePath) {
  const resolved = await page.evaluate(
    ({ path, value }) => window.__noteforestTest.setPageSettingsOverride(path, value),
    {
      path: packagePath,
      value: { manualBreakBeforeBlockIds: MANUAL_BREAKS },
    },
  );
  assert.deepEqual(resolved.manualBreakBeforeBlockIds, MANUAL_BREAKS);
}

async function setEditMode(packagePath) {
  await page.keyboard.press('Meta+e');
  await page.waitForFunction(
    (path) => window.__noteforestTest.viewState()[path]?.interactionMode === 'edit',
    packagePath,
    { timeout: 5000 },
  );
  await waitPageReady();
}

describe('R2g Page trunk continuity', () => {
  before(async () => {
    await rm(tempRoot, { recursive: true, force: true });
    await rm(outputDir, { recursive: true, force: true });
    await mkdir(outputDir, { recursive: true });
  });

  afterEach(async () => {
    await h.quit();
  });

  after(async () => {
    assert.deepEqual(h.pageErrors, [], `renderer errors: ${h.pageErrors.join('; ')}`);
  });

  it('keeps each parent trunk aligned across pages, pass-through, and the last arm', async () => {
    const env = ui.isolated('r2g-read');
    await launch('r2g-read');
    const packagePath = await openPackage(
      env,
      'R2g page trunk continuity',
      pageTrunkContinuityDocument(),
    );
    await setPageBreaks(packagePath);
    await showPageRead();

    assert.equal(await pageCount(), 3, 'two manual breaks derive three pages');
    const content = await contentBox();

    // Parent page: root and child 1. R2i wrapped the whole root child group
    // below the root, so the root below trunk and child 1's nested below trunk
    // run in parallel to the page bottom.
    assert.equal(await currentPage(), 1);
    const page1Fragments = await fragmentBoxes();
    assert.deepEqual(
      page1Fragments.map((fragment) => fragment.blockId).sort(),
      ['r2g-child-1', 'r2g-root'],
    );
    const root = fragmentOf(page1Fragments, 'r2g-root');
    const child1 = fragmentOf(page1Fragments, 'r2g-child-1');
    assert.ok(
      child1.left >= root.left + 26 - 0.75 && child1.left < root.left + root.width - 0.75,
      'child 1 wraps below the root at the child indent',
    );
    assert.ok(
      child1.top >= root.top + root.height - 0.75,
      'child 1 starts below the root card',
    );
    const page1Edges = await readEdges();
    const page1Trunks = await readTrunks();
    assert.equal(page1Edges.length, 1, 'only the same-page child 1 arm is on page 1');
    assert.equal(page1Trunks.length, 2, 'root and nested below trunks are independent');
    assert.equal(
      await currentSheet().locator('[data-page-edge-label]').count(),
      0,
      'no p.N indicator is drawn for a tree edge',
    );

    const rootTrunk = trunkOf(page1Trunks, 'r2g-root:below');
    assert.equal(rootTrunk.parent, 'r2g-root');
    assert.equal(rootTrunk.placement, 'below');
    assert.equal(rootTrunk.page, 1);
    assert.equal(rootTrunk.portPage, 1);
    assert.equal(rootTrunk.segmentCount, 3, 'one segment per page through the last child');
    assert.ok(
      rootTrunk.x > root.left && rootTrunk.x < child1.left,
      'the below trunk sits inside the parent lane, left of the wrapped group',
    );
    const rootPort = parsePoint(rootTrunk.port);
    assert.ok(
      Math.abs(rootPort.y - (root.top + root.height)) <= 0.75,
      'the below trunk port is the parent card bottom',
    );
    assert.ok(
      Math.abs(rootPort.x - rootTrunk.x) <= 0.75,
      'the below trunk port shares the trunk x',
    );
    const rootStart = parsePoint(rootTrunk.start);
    assert.deepEqual(rootStart, { x: rootTrunk.x, y: rootPort.y });
    assert.equal(parseLead(rootTrunk.lead), null, 'the below trunk has no horizontal lead');
    assert.ok(
      Math.abs(parsePoint(rootTrunk.end).y - content.height) <= 0.75,
      'the parent page trunk reaches the content bottom for a later child',
    );
    assert.equal(rootTrunk.pathD.includes('C'), false);

    const nestedTrunk = trunkOf(page1Trunks, 'r2g-child-1:below');
    assert.equal(nestedTrunk.parent, 'r2g-child-1');
    assert.equal(nestedTrunk.placement, 'below');
    assert.deepEqual(
      { page: nestedTrunk.page, portPage: nestedTrunk.portPage, segments: nestedTrunk.segmentCount },
      { page: 1, portPage: 1, segments: 2 },
    );
    assert.notEqual(nestedTrunk.trunkId, rootTrunk.trunkId);
    assert.notEqual(nestedTrunk.x, rootTrunk.x, 'nested trunk has its own x');
    assert.ok(
      Math.abs(nestedTrunk.x - (child1.left + 12)) <= 1.5,
      `nested below trunk keeps the 12 px left inset (${nestedTrunk.x} vs ${child1.left})`,
    );
    const nestedStart = parsePoint(nestedTrunk.start);
    assert.ok(
      Math.abs(
        nestedStart.y - (child1.top + child1.height + TRUNK_GAP),
      ) <= 0.75,
      'the nested below trunk starts attached to the card bottom',
    );
    assert.equal(parseLead(nestedTrunk.lead), null, 'the below trunk has no horizontal lead');
    assert.ok(
      Math.abs(parsePoint(nestedTrunk.end).y - content.height) <= 0.75,
      'the nested trunk continues to the page bottom',
    );

    const child1Edge = edgeOf(page1Edges, 'branch-r2g-child-1');
    assert.equal(child1Edge.direction, 'same-page');
    assert.equal(child1Edge.placement, 'below');
    assert.equal(child1Edge.trunkId, rootTrunk.trunkId);
    assert.equal(child1Edge.trunkX, rootTrunk.x);
    assert.equal(child1Edge.trunkSegmentPage, 1);
    assert.deepEqual(parsePoint(child1Edge.from), rootPort);
    const child1Target = parsePoint(child1Edge.to);
    assert.ok(Math.abs(child1Target.x - child1.left) <= 0.75);
    assertLeftArm(child1Edge, 'page 1 child 1');

    // Pass-through page: no root-group child, but the root trunk still runs
    // top-to-bottom at the same x; child 1's nested trunk ends at its arm.
    await goToPage(2);
    assert.equal(await currentPage(), 2);
    const page2Fragments = await fragmentBoxes();
    assert.deepEqual(
      page2Fragments.map((fragment) => fragment.blockId).sort(),
      ['r2g-grandchild', 'r2g-great-grandchild'],
    );
    const grandchild = fragmentOf(page2Fragments, 'r2g-grandchild');
    const greatGrandchild = fragmentOf(page2Fragments, 'r2g-great-grandchild');
    const page2Edges = await readEdges();
    const page2Trunks = await readTrunks();
    assert.equal(page2Edges.length, 2, 'the nested arm and the great-grandchild arm are on page 2');
    assert.equal(page2Trunks.length, 3, 'the root trunk passes through this page');
    assert.equal(
      await currentSheet().locator('[data-page-edge-label]').count(),
      0,
      'a pass-through trunk has no page chip',
    );

    const rootPassThrough = trunkOf(page2Trunks, 'r2g-root:below');
    assert.equal(rootPassThrough.page, 2);
    assert.equal(rootPassThrough.x, rootTrunk.x, 'the trunk x is stable across pages');
    assert.deepEqual(parsePoint(rootPassThrough.start), { x: rootTrunk.x, y: 0 });
    assertPointClose(parsePoint(rootPassThrough.end), {
      x: rootTrunk.x,
      y: content.height,
    });
    assert.equal(parseLead(rootPassThrough.lead), null);

    const nestedPage2 = trunkOf(page2Trunks, 'r2g-child-1:below');
    assert.equal(nestedPage2.x, nestedTrunk.x);
    assert.equal(nestedPage2.segmentCount, 2, 'the nested trunk ends on its last child page');
    assert.deepEqual(parsePoint(nestedPage2.start), { x: nestedTrunk.x, y: 0 });

    const grandchildEdge = edgeOf(page2Edges, 'branch-r2g-grandchild');
    assert.equal(grandchildEdge.direction, 'trunk');
    assert.equal(grandchildEdge.targetPage, null);
    assert.equal(grandchildEdge.trunkId, nestedTrunk.trunkId);
    assert.equal(grandchildEdge.trunkSegmentPage, 2);
    assert.deepEqual(parsePoint(grandchildEdge.from), parsePoint(nestedPage2.start));
    assert.ok(
      Math.abs(parsePoint(grandchildEdge.to).x - grandchild.left) <= 0.75,
      'the grandchild arm enters at its left edge',
    );
    assert.deepEqual(parsePoint(nestedPage2.end), {
      x: nestedTrunk.x,
      y: parsePoint(grandchildEdge.to).y,
    });
    assertLeftArm(grandchildEdge, 'page 2 grandchild');

    // The great-grandchild stays beside the grandchild and owns an independent
    // nested right trunk, never the child 1 below trunk.
    const greatEdge = edgeOf(page2Edges, 'branch-r2g-great-grandchild');
    assert.equal(greatEdge.direction, 'same-page');
    assert.equal(greatEdge.placement, 'right');
    assert.match(greatEdge.trunkId, /^r2g-grandchild:right$/);
    assert.notEqual(greatEdge.trunkId, nestedTrunk.trunkId);
    assert.ok(
      greatEdge.trunkX > grandchild.left + grandchild.width - 0.75,
      'the great-grandchild right trunk starts right of the grandchild',
    );
    assert.ok(
      greatEdge.trunkX < greatGrandchild.left + 0.75,
      'the great-grandchild right trunk stays left of its target',
    );
    assert.ok(
      Math.abs(parsePoint(greatEdge.from).x - (grandchild.left + grandchild.width)) <= 0.75,
      'the great-grandchild trunk leaves the grandchild right edge',
    );
    assertLeftArm(greatEdge, 'page 2 great-grandchild');

    // Last child page: the root trunk ends at child 2's arm and the nested
    // trunk is gone; the trunk never continues past its last child.
    await goToPage(3);
    assert.equal(await currentPage(), 3);
    const page3Fragments = await fragmentBoxes();
    assert.deepEqual(
      page3Fragments.map((fragment) => fragment.blockId),
      ['r2g-child-2'],
    );
    const child2 = fragmentOf(page3Fragments, 'r2g-child-2');
    const page3Edges = await readEdges();
    const page3Trunks = await readTrunks();
    assert.equal(page3Edges.length, 1);
    assert.equal(page3Trunks.length, 1, 'the nested trunk does not continue past its last arm');
    assert.equal(
      await currentSheet().locator('[data-page-edge-label]').count(),
      0,
      'the last tree arm has no page chip',
    );

    const rootLast = trunkOf(page3Trunks, 'r2g-root:below');
    assert.equal(rootLast.x, rootTrunk.x, 'the same trunk x reaches the last page');
    assert.equal(rootLast.segmentCount, 3);
    assert.deepEqual(parsePoint(rootLast.start), { x: rootTrunk.x, y: 0 });
    const child2Edge = page3Edges[0];
    assert.equal(child2Edge.branchId, 'branch-r2g-child-2');
    assert.equal(child2Edge.direction, 'trunk');
    assert.equal(child2Edge.targetPage, null);
    assert.equal(child2Edge.trunkId, rootTrunk.trunkId);
    assert.equal(child2Edge.trunkX, rootTrunk.x);
    assert.equal(child2Edge.trunkSegmentPage, 3);
    assert.deepEqual(parsePoint(child2Edge.from), parsePoint(rootLast.start));
    assert.ok(
      Math.abs(parsePoint(child2Edge.to).x - child2.left) <= 0.75,
      'the last child arm enters at its left edge',
    );
    assert.deepEqual(parsePoint(rootLast.end), {
      x: rootTrunk.x,
      y: parsePoint(child2Edge.to).y,
    });
    assertLeftArm(child2Edge, 'page 3 child 2');

    // No primary tree edge is a page-edge indicator, and no route hides behind
    // another card. Trunks themselves stay out of every card.
    for (const [pageNumber, edges, trunks, fragments] of [
      [1, page1Edges, page1Trunks, page1Fragments],
      [2, page2Edges, page2Trunks, page2Fragments],
      [3, page3Edges, page3Trunks, page3Fragments],
    ]) {
      for (const edge of edges) {
        assert.notEqual(edge.direction, 'to-edge', `page ${pageNumber}: no to-edge tree chip`);
        assert.notEqual(edge.direction, 'from-edge', `page ${pageNumber}: no from-edge tree chip`);
        const route = parseRoute(edge.route);
        for (const fragment of fragments) {
          if (fragment.blockId === edge.fromBlock || fragment.blockId === edge.toBlock) {
            continue;
          }
          assert.equal(
            routeHitsRect(route, fragment),
            false,
            `page ${pageNumber}: ${edge.branchId} never hides behind ${fragment.blockId}`,
          );
        }
      }
      for (const trunk of trunks) {
        const points =
          parseLead(trunk.lead) === null
            ? [parsePoint(trunk.start), parsePoint(trunk.end)]
            : [...parseLead(trunk.lead), parsePoint(trunk.end)];
        for (const fragment of fragments) {
          assert.equal(
            routeHitsRect(points, fragment),
            false,
            `page ${pageNumber}: trunk ${trunk.trunkId} never overlaps ${fragment.blockId}`,
          );
        }
      }
    }

    await goToPage(1);
    await h.screenshot(artifactsPath('r2g', 'ui', 'trunk-continuity-page1-1440x900.png'), {
      width: 1440,
      height: 900,
    });
    await goToPage(2);
    await h.screenshot(artifactsPath('r2g', 'ui', 'trunk-continuity-page2-1440x900.png'), {
      width: 1440,
      height: 900,
    });
    await goToPage(3);
    await h.screenshot(artifactsPath('r2g', 'ui', 'trunk-continuity-page3-1440x900.png'), {
      width: 1440,
      height: 900,
    });
  });

  it('renders identical trunk segments and arms in Page Read and Page Edit', async () => {
    const env = ui.isolated('r2g-edit');
    await launch('r2g-edit');
    const packagePath = await openPackage(
      env,
      'R2g page trunk continuity edit',
      pageTrunkContinuityDocument(),
    );
    await setPageBreaks(packagePath);
    await showPageRead();
    assert.equal(await pageCount(), 3);

    const read = [];
    for (let pageNumber = 1; pageNumber <= 3; pageNumber += 1) {
      await goToPage(pageNumber);
      read.push(routeSnapshot(await readEdges(), await readTrunks()));
    }

    await goToPage(1);
    await setEditMode(packagePath);
    assert.equal(
      await currentSheet().locator('.nf-page-edges').count(),
      1,
      'Page Edit keeps the one edge layer',
    );
    for (let pageNumber = 1; pageNumber <= 3; pageNumber += 1) {
      await goToPage(pageNumber);
      assert.deepEqual(
        routeSnapshot(await readEdges(), await readTrunks()),
        read[pageNumber - 1],
        `Page Read and Page Edit share trunk/arm data on page ${pageNumber}`,
      );
    }
    await goToPage(1);
    await h.screenshot(
      artifactsPath('r2g', 'ui', 'trunk-continuity-edit-page1-1440x900.png'),
      { width: 1440, height: 900 },
    );
  });
});
}
