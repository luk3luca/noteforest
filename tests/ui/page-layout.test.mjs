import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { rm, mkdir, writeFile } from 'node:fs/promises';
import { artifactsPath } from '../support/harness.mjs';
import { createUiSession } from '../support/ui-session.mjs';
import { sidePackingDocument, writePagePackage, compactionDocument, pageSubtreeWrapCalloutDocument, pageSubtreeWrapDocument, pageSubtreeWrapNestedDocument, pageSubtreeWrapSiblingsDocument, pageCalloutModesDocument } from '../support/page-fixtures.mjs';
import { resolve } from 'node:path';

{
// --- r2b-page-packing.test.mjs ---
const tempRoot = artifactsPath('r2b-ui');
const ui = createUiSession({ tempRoot });
const h = ui.harness;
let page;

// Fixed Page corridor: lead 4 + stem 14.
const SIBLING_GAP = 18;
const CALLOUT_GAP = 16;
const CALLOUT_RIGHT_GAP = 24;
const CALLOUT_CARD_INDENT = 38;
const CHILD_INDENT = 26;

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

async function fragmentBox(blockId) {
  return page
    .locator(`.nf-editor[data-active="true"] [data-fragment-block="${blockId}"]`)
    .evaluate((element) => ({
      left: Number.parseFloat(element.style.left),
      top: Number.parseFloat(element.style.top),
      width: Number.parseFloat(element.style.width),
      height: Number.parseFloat(element.style.height),
      role: element.getAttribute('data-fragment-role'),
      depth: Number(element.getAttribute('data-fragment-depth')),
    }));
}

async function contentBox() {
  return activePageView()
    .locator('[data-page-content]')
    .evaluate((element) => ({
      width: Number.parseFloat(element.style.width),
      height: Number.parseFloat(element.style.height),
    }));
}

async function allFragmentBoxes() {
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

function closeTo(actual, expected, tolerance = 0.75) {
  return Math.abs(actual - expected) <= tolerance;
}

function assertNoOverlap(boxes, label) {
  for (let left = 0; left < boxes.length; left += 1) {
    for (let right = left + 1; right < boxes.length; right += 1) {
      const a = boxes[left];
      const b = boxes[right];
      const horizontal = Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left);
      const vertical = Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top);
      assert.ok(
        horizontal <= 0.5 || vertical <= 0.5,
        `${label}: ${a.blockId} and ${b.blockId} do not overlap`,
      );
    }
  }
}

async function assertModeAGeometry(label) {
  const root = await fragmentBox('side-root');
  const rootCallout = await fragmentBox('side-callout-root');
  const midCallout = await fragmentBox('side-callout-mid');
  const child = await fragmentBox('side-child');
  const content = await contentBox();
  const boxes = await allFragmentBoxes();

  assert.equal(root.role, 'top-level');
  assert.equal(rootCallout.role, 'callout');
  assert.equal(midCallout.role, 'callout');
  assert.equal(child.role, 'child');
  assert.equal(root.depth, 0);
  assert.equal(child.depth, 1);

  // Mode A: callouts in the parent's right lane, stacked from the parent top.
  for (const callout of [rootCallout, midCallout]) {
    assert.ok(
      closeTo(callout.left, root.left + root.width + CALLOUT_RIGHT_GAP, 2),
      `${label}: ${callout.blockId} sits in the parent right lane`,
    );
  }
  assert.ok(closeTo(rootCallout.top, root.top, 1), `${label}: the first callout starts at the parent y`);
  assert.ok(
    midCallout.top >= rootCallout.top + rootCallout.height + CALLOUT_GAP - 0.75,
    `${label}: the second root callout stacks below the first`,
  );

  // The lane decision moves the whole direct-child group below at the child
  // indent, even though the child card alone could fit beside the parent.
  assert.ok(
    closeTo(child.left, root.left + CHILD_INDENT, 1.5),
    `${label}: the child uses the child indent`,
  );
  assert.ok(
    child.top >= midCallout.top + midCallout.height + SIBLING_GAP - 0.75,
    `${label}: the child group starts below the callout stack`,
  );

  // The nested parent repeats mode A independently.
  const childCallout = await fragmentBox('side-callout-child');
  const grandChild = await fragmentBox('side-grandchild');
  assert.equal(childCallout.role, 'callout');
  assert.equal(grandChild.role, 'child');
  assert.ok(
    closeTo(childCallout.left, child.left + child.width + CALLOUT_RIGHT_GAP, 2),
    `${label}: the nested callout uses the child right lane`,
  );
  assert.ok(closeTo(childCallout.top, child.top, 1), `${label}: the nested callout starts at the child y`);
  assert.ok(
    closeTo(grandChild.left, child.left + CHILD_INDENT, 1.5),
    `${label}: the nested child uses the child indent`,
  );
  assert.ok(
    grandChild.top >= childCallout.top + childCallout.height + SIBLING_GAP - 0.75,
    `${label}: the nested child group starts below the nested callout`,
  );

  assertNoOverlap(boxes, label);
  for (const box of boxes) {
    assert.ok(box.left >= -0.75, `${label}: ${box.blockId} does not start left of the content box`);
    assert.ok(
      box.left + box.width <= content.width + 0.75,
      `${label}: ${box.blockId} does not overflow the content width`,
    );
    assert.ok(box.top >= -0.75, `${label}: ${box.blockId} does not start above the content box`);
    assert.ok(
      box.top + box.height <= content.height + 0.75,
      `${label}: ${box.blockId} does not overflow the content height`,
    );
  }
  return { root, child, rootCallout, midCallout };
}

async function assertB2Geometry(label) {
  const root = await fragmentBox('side-root');
  const rootCallout = await fragmentBox('side-callout-root');
  const midCallout = await fragmentBox('side-callout-mid');
  const child = await fragmentBox('side-child');
  const childCallout = await fragmentBox('side-callout-child');
  const grandChild = await fragmentBox('side-grandchild');
  const content = await contentBox();
  const boxes = await allFragmentBoxes();

  // B2: no right lane. Callouts first on the inner/right column, children
  // lower on the outer/left column.
  for (const callout of [rootCallout, midCallout]) {
    assert.ok(
      closeTo(callout.left, root.left + CALLOUT_CARD_INDENT, 1.5),
      `${label}: ${callout.blockId} uses the callout card indent`,
    );
  }
  assert.ok(
    rootCallout.top >= root.top + root.height + CALLOUT_GAP - 0.75,
    `${label}: the callout group starts below the parent card`,
  );
  assert.ok(
    midCallout.top >= rootCallout.top + rootCallout.height + CALLOUT_GAP - 0.75,
    `${label}: the second root callout stacks below the first`,
  );
  assert.ok(
    closeTo(child.left, root.left + CHILD_INDENT, 1.5),
    `${label}: the wrapped child uses the Page child indent`,
  );
  assert.ok(
    child.top >= midCallout.top + midCallout.height + SIBLING_GAP - 0.75,
    `${label}: the child group starts below the whole callout stack`,
  );

  // The nested group repeats B2 at its own origin.
  assert.ok(
    closeTo(childCallout.left, child.left + CALLOUT_CARD_INDENT, 1.5),
    `${label}: the nested callout uses its own B2 card column`,
  );
  assert.ok(
    closeTo(grandChild.left, child.left + CHILD_INDENT, 1.5),
    `${label}: the nested child uses its own child column`,
  );
  assert.ok(
    childCallout.top >= child.top + child.height + CALLOUT_GAP - 0.75,
    `${label}: the nested callout starts below the child`,
  );
  assert.ok(
    grandChild.top >= childCallout.top + childCallout.height + SIBLING_GAP - 0.75,
    `${label}: the nested child group starts below the nested callout`,
  );

  assertNoOverlap(boxes, label);
  for (const box of boxes) {
    assert.ok(box.left >= -0.75, `${label}: ${box.blockId} does not start left of the content box`);
    assert.ok(
      box.left + box.width <= content.width + 0.75,
      `${label}: ${box.blockId} does not overflow the content width`,
    );
    assert.ok(box.top >= -0.75, `${label}: ${box.blockId} does not start above the content box`);
    assert.ok(
      box.top + box.height <= content.height + 0.75,
      `${label}: ${box.blockId} does not overflow the content height`,
    );
  }
  return { root, child, rootCallout, midCallout };
}

async function setSettings(settings) {
  const runsBefore = Number(await activePageView().getAttribute('data-model-runs'));
  await page.evaluate(
    (value) => window.__noteforestTest.setSettings(value),
    settings,
  );
  await page.waitForFunction(
    (runs) => {
      const view = document.querySelector('.nf-editor[data-active="true"] .nf-page-view');
      return (
        view !== null &&
        Number(view.getAttribute('data-model-runs')) > runs &&
        view.getAttribute('data-ready') === 'true' &&
        view.getAttribute('data-updating') === 'false'
      );
    },
    runsBefore,
    { timeout: 30000 },
  );
}

async function setPageSettingsOverride(packagePath, override) {
  const runsBefore = Number(await activePageView().getAttribute('data-model-runs'));
  await page.evaluate(
    ({ path, value }) => window.__noteforestTest.setPageSettingsOverride(path, value),
    { path: packagePath, value: override },
  );
  await page.waitForFunction(
    (runs) => {
      const view = document.querySelector('.nf-editor[data-active="true"] .nf-page-view');
      return (
        view !== null &&
        Number(view.getAttribute('data-model-runs')) > runs &&
        view.getAttribute('data-ready') === 'true' &&
        view.getAttribute('data-updating') === 'false'
      );
    },
    runsBefore,
    { timeout: 30000 },
  );
}

async function anchorBox(anchorId) {
  return activePageView()
    .locator(`[data-anchor-id="${anchorId}"]`)
    .evaluate((element) => {
      const view = element.closest('.nf-page-view');
      const content = element.closest('.nf-page-sheet').querySelector('.nf-page-content');
      // `data-page-scale` is the CSS scale of the sheet; `data-page-zoom` is
      // the fit-relative percentage (100 = fit width), never a factor.
      const scale = Number(element.closest('.nf-page-sheet-wrap')?.getAttribute('data-page-scale') ?? '1');
      const rect = element.getBoundingClientRect();
      const contentRect = content.getBoundingClientRect();
      return {
        left: (rect.left - contentRect.left) / scale,
        top: (rect.top - contentRect.top) / scale,
        width: rect.width / scale,
        height: rect.height / scale,
      };
    });
}

describe('R2b page packing', () => {
  before(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  afterEach(async () => {
    await h.quit();
  });

  after(async () => {
    assert.deepEqual(h.pageErrors, [], `renderer errors: ${h.pageErrors.join('; ')}`);
  });

  it('Page Read uses mode A with anchor arrows and no overflow at 1440x900', async () => {
    const env = ui.isolated('r2b-read');
    await launch('r2b-read');
    const packagePath = await openPackage(env, 'Side packing', sidePackingDocument());
    await showPageRead();

    // Compact defaults to beside/tree packing; R2j applies the per-parent A/B2
    // choice on top of it.
    const resolved = await page.evaluate(
      (path) => window.__noteforestTest.resolvedPageSettings(path),
      packagePath,
    );
    assert.equal(resolved.theme.pagePacking, 'beside', 'beside is selected for this suite');
    assert.equal(await pageCount(), 1, 'the short packing fixture fits one page');

    const { root, child, rootCallout } = await assertModeAGeometry('landscape 1440');

    // The anchor stays declared for accessibility; the visible mode A leader
    // exits the parent card's right side.
    const anchor = await anchorBox('anchor-root');
    assert.ok(
      anchor.top >= rootCallout.top && anchor.top < root.top + root.height,
      'the anchor stays inside the parent card, left of the right-lane callout',
    );
    assert.ok(
      closeTo(rootCallout.left, root.left + root.width + CALLOUT_RIGHT_GAP, 2),
      'the callout is in the right lane, not the stacked anchor lane',
    );
    assert.ok(rootCallout.left > anchor.left, 'the right lane is right of the anchor');

    const svg = activePageView().locator('.nf-page-edges');
    assert.equal(await svg.count(), 1);
    assert.equal(Number(await svg.getAttribute('data-page-edge-count')), 6);
    assert.equal(
      await activePageView().locator('[data-page-edge-id="branch-callout-root"]').getAttribute('data-page-edge-anchor-start'),
      'true',
    );
    assert.equal(
      await activePageView().locator('[data-page-edge-id="branch-callout-child"]').getAttribute('data-page-edge-anchor-start'),
      'true',
    );
    assert.equal(
      await activePageView().locator('[data-page-edge-id="branch-reference"]').getAttribute('data-page-edge-role'),
      'reference',
    );
    assert.notEqual(
      await activePageView()
        .locator('[data-page-edge-id="branch-reference"] .nf-page-edge-path')
        .evaluate((element) => getComputedStyle(element).strokeDasharray),
      'none',
      'reference arrows remain dashed',
    );
    assert.equal(
      await activePageView().locator('[data-page-edge-id="branch-callout-root"]').getAttribute('data-page-edge-trunk-id'),
      'side-root:right',
    );
  });

  it('keeps mode A at 960 and in portrait, and switches to B2 on a narrow page', async () => {
    const env = ui.isolated('r2b-sizes');
    await launch('r2b-sizes');
    await openPackage(env, 'Side packing sizes', sidePackingDocument());
    await showPageRead();

    await h.setWindowSize(960, 720);
    await assertModeAGeometry('landscape 960');

    // A5 portrait has no right lane: B2 splits the below group into the two
    // independent trunks and keeps the nested group independent.
    await setSettings({
      page: {
        setup: {
          size: 'A5',
          orientation: 'portrait',
          margins: { top: 12, right: 12, bottom: 12, left: 12 },
        },
        theme: { preset: 'compact', pagePacking: 'beside' },
        manualBreakBeforeBlockIds: [],
      },
      continuous: { zoom: 1 },
    });
    await waitPageReady();
    const b2 = await assertB2Geometry('A5 portrait 1440');
    assert.ok(b2 !== null);

    await h.setWindowSize(960, 720);
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    await assertB2Geometry('A5 portrait 960');

    // The choice is deterministic from the resolved Page width: switching back
    // to A4 landscape restores mode A.
    await setSettings({
      page: {
        setup: {
          size: 'A4',
          orientation: 'landscape',
          margins: { top: 12, right: 12, bottom: 12, left: 12 },
        },
        theme: { preset: 'compact', pagePacking: 'beside' },
        manualBreakBeforeBlockIds: [],
      },
      continuous: { zoom: 1 },
    });
    await waitPageReady();
    await assertModeAGeometry('landscape restored');
  });

  it('keeps the surface in Page Edit and restores stacked when the option is overridden', async () => {
    const env = ui.isolated('r2b-edit');
    await launch('r2b-edit');
    const packagePath = await openPackage(env, 'Side packing edit', sidePackingDocument());
    await showPageRead();

    // A stacked override is the R2a geometry: callouts first, then the direct
    // child below them. The option is honored by the page model, not just the
    // lab.
    await setPageSettingsOverride(packagePath, { theme: { pagePacking: 'stacked' } });
    const stacked = await page.evaluate(
      (path) => window.__noteforestTest.resolvedPageSettings(path),
      packagePath,
    );
    assert.equal(stacked.theme.pagePacking, 'stacked');
    const root = await fragmentBox('side-root');
    const child = await fragmentBox('side-child');
    const rootCallout = await fragmentBox('side-callout-root');
    const midCallout = await fragmentBox('side-callout-mid');
    assert.ok(
      child.top > rootCallout.top + rootCallout.height - 0.75,
      'stacked: the direct child starts below the first callout',
    );
    assert.ok(
      child.top >= midCallout.top + midCallout.height + CALLOUT_GAP - 0.75,
      'stacked: the direct child starts below the whole callout stack',
    );
    assert.ok(
      closeTo(child.left, root.left + root.width + SIBLING_GAP, 0.75),
      'stacked: the child keeps the right-column x but starts after the callouts',
    );

    await setPageSettingsOverride(packagePath, { theme: { pagePacking: 'beside' } });
    assert.equal(await pageCount(), 1);
    const beside = await assertModeAGeometry('landscape after stacked override');

    // Page Edit keeps the same mode A geometry and the arrow layer.
    await page.keyboard.press('Meta+e');
    await page.waitForFunction(
      (path) => window.__noteforestTest.viewState()[path]?.interactionMode === 'edit',
      packagePath,
      { timeout: 5000 },
    );
    assert.equal(await activePageView().locator('.nf-page-edges').count(), 1);
    await assertModeAGeometry('Page Edit');

    await activePageView().locator('[data-fragment-block="side-child"]').dblclick();
    const overlay = activePageView().locator('[data-page-edit-overlay="true"]');
    await overlay.waitFor({ timeout: 10000 });
    const overlayBox = await overlay.evaluate((element) => {
      const sheet =
        element.closest('.nf-page-sheet') ??
        element.parentElement?.querySelector('.nf-page-sheet') ??
        element.ownerDocument.querySelector('.nf-page-view .nf-page-sheet');
      return {
        left: Number.parseFloat(element.style.left),
        top: Number.parseFloat(element.style.top),
        width: Number.parseFloat(element.style.width),
        marginLeft: Number.parseFloat(sheet?.getAttribute('data-margin-left') ?? '0'),
        marginTop: Number.parseFloat(sheet?.getAttribute('data-margin-top') ?? '0'),
      };
    });
    assert.ok(closeTo(overlayBox.left - overlayBox.marginLeft, beside.child.left, 1));
    assert.ok(closeTo(overlayBox.top - overlayBox.marginTop, beside.child.top, 1));
    assert.ok(closeTo(overlayBox.width, beside.child.width, 1));
    assert.equal(await activePageView().locator('[contenteditable="true"]').count(), 1);

    await page.waitForFunction(
      () => document.activeElement?.closest('[data-page-edit-overlay]') !== null,
      undefined,
      { timeout: 5000 },
    );
    const editable = overlay.locator('.nf-page-edit-prose');
    await editable.click();
    await page.keyboard.press('End');
    await page.keyboard.type(' Still beside.');
    await page.keyboard.press('Meta+Enter');
    await overlay.waitFor({ state: 'detached', timeout: 20000 });
    await waitPageReady(1);
    const structure = await ui.structure();
    const childContent = JSON.stringify(structure.blocks['side-child']?.content ?? {});
    assert.match(childContent, /Still beside\./);
    assert.equal(await pageCount(), 1, 'the edited page still fits one page');
    await assertModeAGeometry('after Page Edit commit');

    // Continuous does not use the page engine; it renders the classic below
    // callout and no page surface.
    await page.keyboard.press('Meta+2');
    await page.waitForSelector('.nf-editor[data-active="true"] .nf-page-view', {
      state: 'detached',
    });
    const continuousRoot = await page
      .locator('.nf-editor[data-active="true"] [data-block-card="side-root"]')
      .boundingBox();
    const continuousCallout = await page
      .locator('.nf-editor[data-active="true"] [data-block-card="side-callout-root"]')
      .boundingBox();
    assert.ok(continuousRoot !== null && continuousCallout !== null);
    assert.ok(
      continuousCallout.y >= continuousRoot.y + continuousRoot.height - 1,
      'Continuous keeps its own below-parent callout geometry',
    );
    assert.equal(await page.locator('.nf-page-sheet').count(), 0, 'Continuous has no page sheet');
  });
});
}

{
// --- r2e-page-tree.test.mjs ---
const tempRoot = artifactsPath('r2c-ui');
const outputDir = artifactsPath('r2c', 'ui');
const ui = createUiSession({ tempRoot });
const h = ui.harness;
let page;

const SIBLING_GAP = 16;
const CALLOUT_GAP = 12;
const CALLOUT_RIGHT_GAP = 24;
const CHILD_INDENT = 26;
const CARD_CHROME = 2 * (8 + 1);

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

async function currentPage() {
  return Number(await activePageView().getAttribute('data-current-page'));
}

async function fragmentBox(blockId) {
  return page
    .locator(`.nf-editor[data-active="true"] [data-fragment-block="${blockId}"]`)
    .evaluate((element) => ({
      left: Number.parseFloat(element.style.left),
      top: Number.parseFloat(element.style.top),
      width: Number.parseFloat(element.style.width),
      height: Number.parseFloat(element.style.height),
      role: element.getAttribute('data-fragment-role'),
      depth: Number(element.getAttribute('data-fragment-depth')),
    }));
}

async function contentBox() {
  return activePageView()
    .locator('[data-page-content]')
    .evaluate((element) => ({
      width: Number.parseFloat(element.style.width),
      height: Number.parseFloat(element.style.height),
    }));
}

async function allFragmentBoxes() {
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

function closeTo(actual, expected, tolerance = 0.75) {
  return Math.abs(actual - expected) <= tolerance;
}

function assertNoOverlap(boxes, label) {
  for (let left = 0; left < boxes.length; left += 1) {
    for (let right = left + 1; right < boxes.length; right += 1) {
      const a = boxes[left];
      const b = boxes[right];
      const horizontal = Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left);
      const vertical = Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top);
      assert.ok(
        horizontal <= 0.5 || vertical <= 0.5,
        `${label}: ${a.blockId} and ${b.blockId} do not overlap`,
      );
    }
  }
}

function assertInsideContent(boxes, content, label) {
  for (const box of boxes) {
    assert.ok(box.left >= -0.75, `${label}: ${box.blockId} does not start left of the content box`);
    assert.ok(
      box.left + box.width <= content.width + 0.75,
      `${label}: ${box.blockId} does not overflow the content width`,
    );
    assert.ok(box.top >= -0.75, `${label}: ${box.blockId} does not start above the content box`);
    assert.ok(
      box.top + box.height <= content.height + 0.75,
      `${label}: ${box.blockId} does not overflow the content height`,
    );
  }
}

/**
 * The fixture tree: root, anchored callout, direct children child/leaf-2/leaf-3
 * and the child's grandchild. Siblings share one x column; each next sibling
 * starts below the previous subtree. The grandchild is either beside its child
 * or wrapped below it at one indent.
 */
async function assertTreeGeometry(label) {
  const root = await fragmentBox('comp-root');
  const callout = await fragmentBox('comp-callout');
  const child = await fragmentBox('comp-child');
  const leaf2 = await fragmentBox('comp-leaf-2');
  const leaf3 = await fragmentBox('comp-leaf-3');
  const grandchild = await fragmentBox('comp-grandchild');
  const content = await contentBox();
  const boxes = await allFragmentBoxes();

  assert.equal(root.role, 'top-level');
  assert.equal(callout.role, 'callout');
  assert.equal(child.role, 'child');
  assert.equal(leaf2.role, 'child');
  assert.equal(leaf3.role, 'child');
  assert.equal(grandchild.role, 'child');
  assert.equal(root.depth, 0);
  assert.equal(child.depth, 1);
  assert.equal(leaf2.depth, 1);
  assert.equal(leaf3.depth, 1);
  assert.equal(grandchild.depth, 2);

  // R2j mode A: the anchored callout moves to the parent's right lane at the
  // parent top; the leader may exit the parent card's right side.
  assert.ok(
    closeTo(callout.top, root.top, 1),
    `${label}: the callout starts at the parent y`,
  );
  assert.ok(
    closeTo(callout.left - root.left, root.width + CALLOUT_RIGHT_GAP, 2),
    `${label}: the callout sits in the right lane (${callout.left - root.left})`,
  );
  assert.ok(
    callout.left >= root.left + root.width,
    `${label}: the callout does not cover the parent card`,
  );

  // The lane decision re-checks the child origin: the whole direct-child group
  // moves below the parent at the child indent and starts after the callout
  // stack. Siblings always share one level column.
  assert.ok(
    child.top >= root.top + root.height - 0.75,
    `${label}: the child group starts below the parent card`,
  );
  assert.ok(
    child.top >= callout.top + callout.height + SIBLING_GAP - 0.75,
    `${label}: the child group starts below the callout stack`,
  );
  assert.ok(
    closeTo(child.left - root.left, CHILD_INDENT, 1.5),
    `${label}: the child group uses the Page child indent (${child.left - root.left})`,
  );
  assert.ok(closeTo(leaf2.left, child.left, 0.75), `${label}: leaf 2 shares the child column`);
  assert.ok(closeTo(leaf3.left, child.left, 0.75), `${label}: leaf 3 shares the child column`);
  assert.ok(
    leaf2.left + leaf2.width <= content.width + 0.75,
    `${label}: the level column stays inside the page`,
  );

  const childSubtreeBottom = Math.max(child.top + child.height, grandchild.top + grandchild.height);
  assert.ok(
    leaf2.top >= childSubtreeBottom + SIBLING_GAP - 0.75,
    `${label}: leaf 2 starts below the child subtree`,
  );
  assert.ok(
    leaf3.top >= leaf2.top + leaf2.height + SIBLING_GAP - 0.75,
    `${label}: leaf 3 starts below leaf 2`,
  );

  // The grandchild is either beside the child or wrapped below it; it never
  // appears to the right of a later sibling.
  if (grandchild.left > child.left + child.width + 0.5) {
    assert.ok(
      closeTo(grandchild.top, child.top, 1),
      `${label}: the beside grandchild shares the child y`,
    );
  } else {
    assert.ok(
      grandchild.top >= child.top + child.height - 0.75,
      `${label}: the wrapped grandchild starts below its parent`,
    );
    assert.ok(
      grandchild.left >= child.left - 0.75,
      `${label}: the wrapped grandchild keeps the child column`,
    );
  }

  assertNoOverlap(boxes, label);
  assertInsideContent(boxes, content, label);
  return { root, callout, child, leaf2, leaf3, grandchild, content, boxes };
}

async function setSettings(settings) {
  const runsBefore = Number(await activePageView().getAttribute('data-model-runs'));
  await page.evaluate((value) => window.__noteforestTest.setSettings(value), settings);
  await page.waitForFunction(
    (runs) => {
      const view = document.querySelector('.nf-editor[data-active="true"] .nf-page-view');
      return (
        view !== null &&
        Number(view.getAttribute('data-model-runs')) > runs &&
        view.getAttribute('data-ready') === 'true' &&
        view.getAttribute('data-updating') === 'false'
      );
    },
    runsBefore,
    { timeout: 30000 },
  );
}

async function setPageSettingsOverride(packagePath, override) {
  const runsBefore = Number(await activePageView().getAttribute('data-model-runs'));
  await page.evaluate(
    ({ path, value }) => window.__noteforestTest.setPageSettingsOverride(path, value),
    { path: packagePath, value: override },
  );
  await page.waitForFunction(
    (runs) => {
      const view = document.querySelector('.nf-editor[data-active="true"] .nf-page-view');
      return (
        view !== null &&
        Number(view.getAttribute('data-model-runs')) > runs &&
        view.getAttribute('data-ready') === 'true' &&
        view.getAttribute('data-updating') === 'false'
      );
    },
    runsBefore,
    { timeout: 30000 },
  );
}

describe('Page tree geometry', () => {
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

  it('Page Read keeps siblings in one level column at 1440x900', async () => {
    const env = ui.isolated('r2c-read');
    await launch('r2c-read');
    const packagePath = await openPackage(env, 'Compaction page', compactionDocument());
    await showPageRead();

    const resolved = await page.evaluate(
      (path) => window.__noteforestTest.resolvedPageSettings(path),
      packagePath,
    );
    assert.equal(resolved.theme.pagePacking, 'beside', 'the compact default is the tree/column packing');
    assert.ok((await pageCount()) >= 1, 'the tree fixture has at least one page');

    const geometry = await assertTreeGeometry('landscape 1440');
    assert.ok(geometry.callout.width - CARD_CHROME >= 144 - 0.75, 'callout stays readable');
    assert.ok(geometry.child.width - CARD_CHROME >= 160 - 0.75, 'child stays readable');

    const svg = activePageView().locator('.nf-page-edges');
    assert.equal(await svg.count(), 1);
    assert.equal(Number(await svg.getAttribute('data-page-edge-count')), 6);
    assert.equal(
      await activePageView()
        .locator('[data-page-edge-id="branch-comp-callout"]')
        .getAttribute('data-page-edge-anchor-start'),
      'true',
      'the callout edge starts at the resolved anchor',
    );
    assert.equal(
      await activePageView()
        .locator('[data-page-edge-id="branch-comp-reference"]')
        .getAttribute('data-page-edge-role'),
      'reference',
    );
    assert.notEqual(
      await activePageView()
        .locator('[data-page-edge-id="branch-comp-reference"] .nf-page-edge-path')
        .evaluate((element) => getComputedStyle(element).strokeDasharray),
      'none',
      'reference arrows remain dashed',
    );

    await h.screenshot(artifactsPath('r2c', 'ui', 'page-read-tree-1440x900-landscape.png'), {
      width: 1440,
      height: 900,
    });
  });

  it('keeps the tree column at 960x720 and in portrait, then restores landscape', async () => {
    const env = ui.isolated('r2c-sizes');
    await launch('r2c-sizes');
    await openPackage(env, 'Compaction page sizes', compactionDocument());
    await showPageRead();

    await h.setWindowSize(960, 720);
    await assertTreeGeometry('landscape 960');
    await h.screenshot(artifactsPath('r2c', 'ui', 'page-read-tree-960x720-landscape.png'), {
      width: 960,
      height: 720,
    });

    await setSettings({
      page: {
        setup: {
          size: 'A4',
          orientation: 'portrait',
          margins: { top: 12, right: 12, bottom: 12, left: 12 },
        },
        theme: { preset: 'compact' },
        manualBreakBeforeBlockIds: [],
      },
      continuous: { zoom: 1 },
    });
    await waitPageReady();
    // Portrait is narrower: the first row still packs the callout beside the
    // root, while the overflow leaves wrap below; nothing overflows or overlaps.
    const portrait = await assertTreeGeometry('portrait 1440', { fullRow: false });
    assert.ok(portrait.leaf2.top >= portrait.child.top, 'portrait wraps the overflow leaf');
    await h.setWindowSize(960, 720);
    await h.screenshot(artifactsPath('r2c', 'ui', 'page-read-tree-960x720-portrait.png'), {
      width: 960,
      height: 720,
    });

    await setSettings({
      page: {
        setup: {
          size: 'A4',
          orientation: 'landscape',
          margins: { top: 12, right: 12, bottom: 12, left: 12 },
        },
        theme: { preset: 'compact' },
        manualBreakBeforeBlockIds: [],
      },
      continuous: { zoom: 1 },
    });
    await waitPageReady();
    await assertTreeGeometry('landscape restored');
  });

  it('keeps the tree layout in Page Edit, commits the overlay, and leaves Continuous alone', async () => {
    const env = ui.isolated('r2c-edit');
    await launch('r2c-edit');
    const packagePath = await openPackage(env, 'Compaction page edit', compactionDocument());
    await showPageRead();
    await assertTreeGeometry('Page Read before edit');

    await page.keyboard.press('Meta+e');
    await page.waitForFunction(
      (path) => window.__noteforestTest.viewState()[path]?.interactionMode === 'edit',
      packagePath,
      { timeout: 5000 },
    );
    assert.equal(await activePageView().locator('.nf-page-edges').count(), 1);
    const besideEdit = await assertTreeGeometry('Page Edit');
    await h.screenshot(artifactsPath('r2c', 'ui', 'page-edit-tree-1440x900-landscape.png'), {
      width: 1440,
      height: 900,
    });

    await activePageView().locator('[data-fragment-block="comp-child"]').dblclick();
    const overlay = activePageView().locator('[data-page-edit-overlay="true"]');
    await overlay.waitFor({ timeout: 10000 });
    await h.screenshot(artifactsPath('r2c', 'ui', 'page-edit-overlay-tree-1440x900-landscape.png'), {
      width: 1440,
      height: 900,
    });
    const overlayBox = await overlay.evaluate((element) => {
      const sheet =
        element.closest('.nf-page-sheet') ??
        element.parentElement?.querySelector('.nf-page-sheet') ??
        element.ownerDocument.querySelector('.nf-page-view .nf-page-sheet');
      return {
        left: Number.parseFloat(element.style.left),
        top: Number.parseFloat(element.style.top),
        width: Number.parseFloat(element.style.width),
        marginLeft: Number.parseFloat(sheet?.getAttribute('data-margin-left') ?? '0'),
        marginTop: Number.parseFloat(sheet?.getAttribute('data-margin-top') ?? '0'),
      };
    });
    assert.ok(closeTo(overlayBox.left - overlayBox.marginLeft, besideEdit.child.left, 1));
    assert.ok(closeTo(overlayBox.top - overlayBox.marginTop, besideEdit.child.top, 1));
    assert.ok(closeTo(overlayBox.width, besideEdit.child.width, 1));
    assert.equal(await activePageView().locator('[contenteditable="true"]').count(), 1);

    await page.waitForFunction(
      () => document.activeElement?.closest('[data-page-edit-overlay]') !== null,
      undefined,
      { timeout: 5000 },
    );
    const editable = overlay.locator('.nf-page-edit-prose');
    await editable.click();
    await page.keyboard.press('End');
    await page.keyboard.type(' Still compact.');
    await page.keyboard.press('Meta+Enter');
    await overlay.waitFor({ state: 'detached', timeout: 20000 });
    await waitPageReady();
    const structure = await ui.structure();
    const childContent = JSON.stringify(structure.blocks['comp-child']?.content ?? {});
    assert.match(childContent, /Still compact\./);
    await assertTreeGeometry('after Page Edit commit');

    // Continuous does not use the page engine: no page sheet, and the
    // anchored callout keeps its below-parent continuous geometry.
    await page.keyboard.press('Meta+2');
    await page.waitForSelector('.nf-editor[data-active="true"] .nf-page-view', {
      state: 'detached',
    });
    const continuousRoot = await page
      .locator('.nf-editor[data-active="true"] [data-block-card="comp-root"]')
      .boundingBox();
    const continuousCallout = await page
      .locator('.nf-editor[data-active="true"] [data-block-card="comp-callout"]')
      .boundingBox();
    assert.ok(continuousRoot !== null && continuousCallout !== null);
    assert.ok(
      continuousCallout.y >= continuousRoot.y + continuousRoot.height - 1,
      'Continuous keeps its below-parent callout geometry',
    );
    assert.equal(await page.locator('.nf-page-sheet').count(), 0, 'Continuous has no page sheet');
  });

  it('honors a stacked override without changing the page model wiring', async () => {
    const env = ui.isolated('r2c-override');
    await launch('r2c-override');
    const packagePath = await openPackage(env, 'Compaction page override', compactionDocument());
    await showPageRead();
    await assertTreeGeometry('tree default');

    await setPageSettingsOverride(packagePath, { theme: { pagePacking: 'stacked' } });
    const stacked = await page.evaluate(
      (path) => window.__noteforestTest.resolvedPageSettings(path),
      packagePath,
    );
    assert.equal(stacked.theme.pagePacking, 'stacked');
    const root = await fragmentBox('comp-root');
    const callout = await fragmentBox('comp-callout');
    const child = await fragmentBox('comp-child');
    assert.ok(
      callout.top >= root.top + root.height - 0.75,
      'stacked: the callout starts below the root',
    );
    assert.ok(
      child.top >= callout.top + callout.height - 0.75,
      'stacked: the child starts below the callout stack',
    );
    assert.equal(await currentPage(), 1);

    await setPageSettingsOverride(packagePath, { theme: { pagePacking: 'beside' } });
    await assertTreeGeometry('tree restored');
  });
});
}

{
// --- r2i-page-subtree-wrap.test.mjs ---
const tempRoot = artifactsPath('r2i-ui');
const outputDir = artifactsPath('r2i', 'ui');
const evidenceDir = artifactsPath('r2i');
const ui = createUiSession({ tempRoot });
const h = ui.harness;
let page;

const CHILD_INDENT = 26;
// Fixed Page corridor: lead 4 + stem 14.
const SIBLING_GAP = 18;
const CALLOUT_RIGHT_GAP = 24;
const TOLERANCE = 1.5;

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

async function fragmentBox(blockId) {
  return page
    .locator(`.nf-editor[data-active="true"] [data-fragment-block="${blockId}"]`)
    .evaluate((element) => ({
      blockId: element.getAttribute('data-fragment-block') ?? '',
      left: Number.parseFloat(element.style.left),
      top: Number.parseFloat(element.style.top),
      width: Number.parseFloat(element.style.width),
      height: Number.parseFloat(element.style.height),
    }));
}

async function allFragmentBoxes() {
  return activePageView()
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

async function contentBox() {
  return activePageView()
    .locator('[data-page-content]')
    .evaluate((element) => ({
      width: Number.parseFloat(element.style.width),
      height: Number.parseFloat(element.style.height),
    }));
}

async function setPageSettingsOverride(packagePath, override) {
  const runsBefore = Number(await activePageView().getAttribute('data-model-runs'));
  await page.evaluate(
    ({ path, value }) => window.__noteforestTest.setPageSettingsOverride(path, value),
    { path: packagePath, value: override },
  );
  await page.waitForFunction(
    (runs) => {
      const view = document.querySelector('.nf-editor[data-active="true"] .nf-page-view');
      return (
        view !== null &&
        Number(view.getAttribute('data-model-runs')) > runs &&
        view.getAttribute('data-ready') === 'true' &&
        view.getAttribute('data-updating') === 'false'
      );
    },
    runsBefore,
    { timeout: 30000 },
  );
}

function closeTo(actual, expected, tolerance = TOLERANCE) {
  return Math.abs(actual - expected) <= tolerance;
}

function assertNoOverlap(boxes, label) {
  for (let left = 0; left < boxes.length; left += 1) {
    for (let right = left + 1; right < boxes.length; right += 1) {
      const a = boxes[left];
      const b = boxes[right];
      const horizontal = Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left);
      const vertical = Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top);
      assert.ok(
        horizontal <= 0.5 || vertical <= 0.5,
        `${label}: ${a.blockId} and ${b.blockId} do not overlap`,
      );
    }
  }
}

function assertInsideContent(boxes, content, label) {
  for (const box of boxes) {
    assert.ok(box.left >= -0.75, `${label}: ${box.blockId} does not start left of the content box`);
    assert.ok(
      box.left + box.width <= content.width + 0.75,
      `${label}: ${box.blockId} does not overflow the content width`,
    );
    assert.ok(box.top >= -0.75, `${label}: ${box.blockId} does not start above the content box`);
    assert.ok(
      box.top + box.height <= content.height + 0.75,
      `${label}: ${box.blockId} does not overflow the content height`,
    );
  }
}

async function writeEvidence(name, fixture) {
  const boxes = await allFragmentBoxes();
  const content = await contentBox();
  const usedArea = boxes.reduce((total, box) => total + box.width * box.height, 0);
  const contentArea = content.width * content.height;
  const evidence = {
    fixture,
    pageCount: await pageCount(),
    content,
    whitespaceRatio: contentArea > 0 ? Number((1 - usedArea / contentArea).toFixed(4)) : 0,
    boxes,
  };
  await mkdir(evidenceDir, { recursive: true });
  await writeFile(resolve(evidenceDir, `${name}.json`), JSON.stringify(evidence, null, 2), 'utf8');
  return { boxes, content, evidence };
}

describe('R2i Page subtree-aware wrap', () => {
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

  it('wraps the group below the parent and keeps the grandchild beside the child', async () => {
    const env = ui.isolated('r2i-read');
    await launch('r2i-read');
    await openPackage(env, 'Page subtree wrap', pageSubtreeWrapDocument());
    await showPageRead();

    assert.equal(await pageCount(), 1, 'the fixture fits one landscape page');
    const root = await fragmentBox('r2i-root');
    const child = await fragmentBox('r2i-child');
    const grandchild = await fragmentBox('r2i-grandchild');
    const { boxes, content } = await writeEvidence('page-subtree-wrap', 'pageSubtreeWrap');

    // The child group moves below the root at the Page child indent.
    assert.ok(child.top >= root.top + root.height - 0.75, 'child starts below the root card');
    assert.ok(
      closeTo(child.left - root.left, CHILD_INDENT),
      `child starts one childIndent right of the root (${child.left - root.left})`,
    );
    // The grandchild fits beside the child at the new origin, not below it.
    assert.ok(
      grandchild.left >= child.left + child.width - 0.75,
      'grandchild sits right of the child',
    );
    assert.ok(closeTo(grandchild.top, child.top, 1), 'grandchild shares the child y');
    assert.ok(
      closeTo(grandchild.left, child.left + child.width + SIBLING_GAP),
      'grandchild starts one sibling gap right of the child',
    );
    assertNoOverlap(boxes, 'subtree wrap');
    assertInsideContent(boxes, content, 'subtree wrap');

    await h.screenshot(artifactsPath('r2i', 'ui', 'page-subtree-wrap-1440x900.png'), {
      width: 1440,
      height: 900,
    });
  });

  it('keeps the fixed child corridor when a legacy childIndent is stored', async () => {
    const env = ui.isolated('r2i-indent');
    await launch('r2i-indent');
    const packagePath = await openPackage(env, 'Page subtree wrap indent', pageSubtreeWrapDocument());
    await showPageRead();

    const root = await fragmentBox('r2i-root');
    const before = await fragmentBox('r2i-child');
    assert.ok(closeTo(before.left - root.left, CHILD_INDENT), 'the compact default is 26 px');

    await setPageSettingsOverride(packagePath, { theme: { childIndent: 40, maxWrapIndent: 80 } });
    await waitPageReady(1);
    const rootAfter = await fragmentBox('r2i-root');
    const childAfter = await fragmentBox('r2i-child');
    // The stored legacy offset is kept for compatibility but is no longer an
    // engine lever: the Page corridor is a fixed 26 px (12 trunk + 14 stem).
    assert.ok(
      closeTo(childAfter.left - rootAfter.left, CHILD_INDENT, 2),
      `the engine keeps the fixed child corridor (${childAfter.left - rootAfter.left})`,
    );
    const grandchild = await fragmentBox('r2i-grandchild');
    assert.ok(
      grandchild.left >= childAfter.left + childAfter.width - 0.75,
      'the grandchild still fits beside the child at the fixed origin',
    );
    await writeEvidence('page-subtree-wrap-indent', 'pageSubtreeWrapIndent40');
  });

  it('wraps the first child children below it when the new origin cannot hold them', async () => {
    const env = ui.isolated('r2i-nested');
    await launch('r2i-nested');
    await openPackage(env, 'Page subtree wrap nested', pageSubtreeWrapNestedDocument());
    await showPageRead();

    assert.equal(await pageCount(), 1, 'the nested fixture fits one landscape page');
    const root = await fragmentBox('r2i-nested-root');
    const child = await fragmentBox('r2i-nested-child');
    const grandchild = await fragmentBox('r2i-nested-grandchild');
    const great = await fragmentBox('r2i-nested-great');
    const { boxes, content } = await writeEvidence('page-subtree-wrap-nested', 'pageSubtreeWrapNested');

    assert.ok(child.top >= root.top + root.height - 0.75, 'child starts below the root');
    assert.ok(
      closeTo(child.left - root.left, CHILD_INDENT),
      'child uses the first child indent',
    );
    // Level 2: the grandchild still does not fit beside the child, so it wraps
    // one more level at the child indent.
    assert.ok(
      grandchild.top >= child.top + child.height - 0.75,
      'grandchild starts below the child',
    );
    assert.ok(
      closeTo(grandchild.left - child.left, CHILD_INDENT),
      `grandchild uses one more child indent (${grandchild.left - child.left})`,
    );
    // Level 3: the great-grandchild fits beside the grandchild.
    assert.ok(
      great.left >= grandchild.left + grandchild.width - 0.75,
      'great-grandchild sits right of the grandchild',
    );
    assert.ok(closeTo(great.top, grandchild.top, 1), 'great-grandchild shares its parent y');
    assertNoOverlap(boxes, 'nested subtree wrap');
    assertInsideContent(boxes, content, 'nested subtree wrap');

    await h.screenshot(artifactsPath('r2i', 'ui', 'page-subtree-wrap-nested-1440x900.png'), {
      width: 1440,
      height: 900,
    });
  });

  it('keeps the direct-child group atomic when one subtree fails', async () => {
    const env = ui.isolated('r2i-siblings');
    await launch('r2i-siblings');
    await openPackage(env, 'Page subtree wrap siblings', pageSubtreeWrapSiblingsDocument());
    await showPageRead();

    const root = await fragmentBox('r2i-sibling-root');
    const child = await fragmentBox('r2i-sibling-child');
    const grandchild = await fragmentBox('r2i-sibling-grandchild');
    const leaf = await fragmentBox('r2i-sibling-leaf');
    const { boxes, content } = await writeEvidence('page-subtree-wrap-siblings', 'pageSubtreeWrapSiblings');

    // One failing subtree moves the whole level column below the root: the
    // leaf does not stay right while its sibling wraps.
    assert.ok(child.top >= root.top + root.height - 0.75, 'the first child wraps below');
    assert.ok(leaf.top >= root.top + root.height - 0.75, 'the leaf wraps below with it');
    assert.ok(closeTo(leaf.left, child.left), 'siblings share one level column x');
    assert.ok(
      leaf.top >= child.top + child.height - 0.75,
      'the leaf starts below the first child subtree',
    );
    assert.ok(
      grandchild.left >= child.left + child.width - 0.75,
      'the grandchild stays beside its own parent',
    );
    assertNoOverlap(boxes, 'atomic subtree wrap');
    assertInsideContent(boxes, content, 'atomic subtree wrap');

    await h.screenshot(artifactsPath('r2i', 'ui', 'page-subtree-wrap-siblings-1440x900.png'), {
      width: 1440,
      height: 900,
    });
  });

  it('moves the callout to the right lane and the child group below (R2j A)', async () => {
    const env = ui.isolated('r2i-callout');
    await launch('r2i-callout');
    await openPackage(env, 'Page subtree wrap callout', pageSubtreeWrapCalloutDocument());
    await showPageRead();

    const root = await fragmentBox('r2i-callout-root');
    const callout = await fragmentBox('r2i-callout-note');
    const child = await fragmentBox('r2i-callout-child');
    const grandchild = await fragmentBox('r2i-callout-grandchild');
    const { boxes, content } = await writeEvidence('page-subtree-wrap-callout', 'pageSubtreeWrapCallout');

    assert.ok(
      closeTo(callout.left - root.left, root.width + CALLOUT_RIGHT_GAP, 2),
      `the callout moves to the parent right lane (${callout.left - root.left})`,
    );
    assert.ok(closeTo(callout.top, root.top, 1), 'the callout starts at the parent y');
    assert.ok(
      child.top >= callout.top + callout.height - 0.75,
      'the wrapped child group starts below the callout stack',
    );
    assert.ok(closeTo(child.left - root.left, CHILD_INDENT), 'the group keeps the child indent');
    assert.ok(
      grandchild.left >= child.left + child.width - 0.75,
      'the grandchild stays beside the child, not in the callout lane',
    );
    assertNoOverlap(boxes, 'callout subtree wrap');
    assertInsideContent(boxes, content, 'callout subtree wrap');

    await h.screenshot(artifactsPath('r2i', 'ui', 'page-subtree-wrap-callout-1440x900.png'), {
      width: 1440,
      height: 900,
    });
  });

  it('keeps Page Read and Page Edit fragment geometry identical', async () => {
    const env = ui.isolated('r2i-edit');
    await launch('r2i-edit');
    const packagePath = await openPackage(env, 'Page subtree wrap edit', pageSubtreeWrapDocument());
    await showPageRead();
    const read = await allFragmentBoxes();

    await page.keyboard.press('Meta+e');
    await page.waitForFunction(
      (path) => window.__noteforestTest.viewState()[path]?.interactionMode === 'edit',
      packagePath,
      { timeout: 5000 },
    );
    await waitPageReady(1);
    const edit = await allFragmentBoxes();
    assert.deepEqual(edit, read, 'Page Edit uses the same wrapped fragment placement');

    await h.screenshot(artifactsPath('r2i', 'ui', 'page-subtree-wrap-edit-1440x900.png'), {
      width: 1440,
      height: 900,
    });
  });
});
}

{
// --- r2j-page-callout-modes.test.mjs ---
const tempRoot = artifactsPath('r2j-ui');
const outputDir = artifactsPath('r2j', 'ui');
const evidenceDir = artifactsPath('r2j');
const ui = createUiSession({ tempRoot });
const h = ui.harness;
let page;

const CALLOUT_RIGHT_GAP = 24;
const CALLOUT_CARD_INDENT = 38;
const CHILD_INDENT = 26;
const CALLOUT_TRUNK_INSET = 24;
const CHILD_TRUNK_INSET = 12;
const CALLOUT_GAP = 12;
const SIBLING_GAP = 16;
const STEM_MIN = 12;
const TOLERANCE = 1.5;

const A5_PORTRAIT = {
  size: 'A5',
  orientation: 'portrait',
  margins: { top: 12, right: 12, bottom: 12, left: 12 },
};
const A5_PORTRAIT_STACKED = {
  size: 'A5',
  orientation: 'portrait',
  margins: { top: 46, right: 46, bottom: 46, left: 46 },
};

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

function currentSheet() {
  return activePageView().locator('.nf-page-sheet[data-page-current="true"]');
}

function currentSlot() {
  return activePageView().locator('[data-page-slot-current="true"]');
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

async function defectsShown() {
  return activePageView().locator('[data-page-defects="true"]').count();
}

async function currentPage() {
  return Number(await activePageView().getAttribute('data-current-page'));
}

/** Scroll to one page start through the jump surface, then settle. */
async function gotoPage(number) {
  await ui.gotoPage(number);
  await page.waitForFunction(
    (expected) => {
      const view = document.querySelector('.nf-editor[data-active="true"] .nf-page-view');
      return (
        Number(view?.getAttribute('data-current-page')) === expected &&
        view?.getAttribute('data-updating') === 'false'
      );
    },
    number,
    { timeout: 10000 },
  );
}

async function fragmentBox(blockId) {
  return currentSheet()
    .locator(`[data-fragment-block="${blockId}"]`)
    .evaluate((element) => ({
      blockId: element.getAttribute('data-fragment-block') ?? '',
      role: element.getAttribute('data-fragment-role'),
      left: Number.parseFloat(element.style.left),
      top: Number.parseFloat(element.style.top),
      width: Number.parseFloat(element.style.width),
      height: Number.parseFloat(element.style.height),
    }));
}

async function allFragmentBoxes() {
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

async function contentBox() {
  return currentSheet()
    .locator('[data-page-content]')
    .evaluate((element) => ({
      width: Number.parseFloat(element.style.width),
      height: Number.parseFloat(element.style.height),
    }));
}

async function anchorBox(anchorId) {
  return currentSheet()
    .locator(`.nf-anchor[data-anchor-id="${anchorId}"]`)
    .evaluate((element) => {
      const view = element.closest('.nf-page-view');
      const content = view.querySelector('.nf-page-content');
      const wrap = view.querySelector('.nf-page-sheet-wrap');
      const zoom = Number(wrap?.getAttribute('data-page-scale') ?? '1');
      const rect = element.getBoundingClientRect();
      const contentRect = content.getBoundingClientRect();
      return {
        left: (rect.left - contentRect.left) / zoom,
        top: (rect.top - contentRect.top) / zoom,
        width: rect.width / zoom,
        height: rect.height / zoom,
      };
    });
}

async function readEdges() {
  return currentSheet()
    .locator('[data-page-edge-id]')
    .evaluateAll((elements) =>
      elements.map((element) => ({
        branchId: element.getAttribute('data-page-edge-id') ?? '',
        role: element.getAttribute('data-page-edge-role') ?? '',
        direction: element.getAttribute('data-page-edge-direction') ?? '',
        targetPage: element.getAttribute('data-page-edge-target-page'),
        from: element.getAttribute('data-page-edge-from') ?? '',
        to: element.getAttribute('data-page-edge-to') ?? '',
        route: element.getAttribute('data-page-edge-route') ?? '',
        entry: element.getAttribute('data-page-edge-entry') ?? '',
        arrow: element.getAttribute('data-page-edge-arrow') ?? '',
        stem: Number(element.getAttribute('data-page-edge-stem')),
        placement: element.getAttribute('data-page-edge-placement') ?? '',
        trunkId: element.getAttribute('data-page-edge-trunk-id') ?? '',
        trunkGroup: element.getAttribute('data-page-edge-trunk-group') ?? '',
        trunkPlacement: element.getAttribute('data-page-edge-trunk-placement') ?? '',
        trunkX: Number(element.getAttribute('data-page-edge-trunk-x')),
        anchorStart: element.getAttribute('data-page-edge-anchor-start') === 'true',
        label: element.getAttribute('data-page-edge-label'),
      })),
    );
}

async function readTrunks() {
  return currentSheet()
    .locator('[data-page-trunk-id]')
    .evaluateAll((elements) =>
      elements.map((element) => ({
        id: element.getAttribute('data-page-trunk-id') ?? '',
        parent: element.getAttribute('data-page-trunk-parent') ?? '',
        placement: element.getAttribute('data-page-trunk-placement') ?? '',
        group: element.getAttribute('data-page-trunk-group') ?? '',
        x: Number(element.getAttribute('data-page-trunk-x')),
        port: element.getAttribute('data-page-trunk-port') ?? '',
        portPage: Number(element.getAttribute('data-page-trunk-port-page')),
        page: Number(element.getAttribute('data-page-trunk-page')),
        start: element.getAttribute('data-page-trunk-start') ?? '',
        end: element.getAttribute('data-page-trunk-end') ?? '',
        lead: element.getAttribute('data-page-trunk-lead'),
        segmentCount: Number(element.getAttribute('data-page-trunk-segment-count')),
      })),
    );
}

function parsePoint(value) {
  const [x, y] = (value ?? '').split(',').map(Number);
  assert.ok(Number.isFinite(x) && Number.isFinite(y), `point ${value} parses`);
  return { x, y };
}

function closeTo(actual, expected, tolerance = TOLERANCE) {
  return Math.abs(actual - expected) <= tolerance;
}

function assertNoOverlap(boxes, label) {
  for (let left = 0; left < boxes.length; left += 1) {
    for (let right = left + 1; right < boxes.length; right += 1) {
      const a = boxes[left];
      const b = boxes[right];
      const horizontal = Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left);
      const vertical = Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top);
      assert.ok(
        horizontal <= 0.5 || vertical <= 0.5,
        `${label}: ${a.blockId} and ${b.blockId} do not overlap`,
      );
    }
  }
}

function assertInsideContent(boxes, content, label) {
  for (const box of boxes) {
    assert.ok(box.left >= -0.75, `${label}: ${box.blockId} does not start left of the content box`);
    assert.ok(
      box.left + box.width <= content.width + 0.75,
      `${label}: ${box.blockId} does not overflow the content width`,
    );
    assert.ok(box.top >= -0.75, `${label}: ${box.blockId} does not start above the content box`);
    assert.ok(
      box.top + box.height <= content.height + 0.75,
      `${label}: ${box.blockId} does not overflow the content height`,
    );
  }
}

async function setPageSettingsOverride(packagePath, override) {
  const runsBefore = Number(await activePageView().getAttribute('data-model-runs'));
  await page.evaluate(
    ({ path, value }) => window.__noteforestTest.setPageSettingsOverride(path, value),
    { path: packagePath, value: override },
  );
  await page.waitForFunction(
    (runs) => {
      const view = document.querySelector('.nf-editor[data-active="true"] .nf-page-view');
      return (
        view !== null &&
        Number(view.getAttribute('data-model-runs')) > runs &&
        view.getAttribute('data-ready') === 'true' &&
        view.getAttribute('data-updating') === 'false'
      );
    },
    runsBefore,
    { timeout: 30000 },
  );
}

async function writeEvidence(name, fixture) {
  const boxes = await allFragmentBoxes();
  const content = await contentBox();
  const usedArea = boxes.reduce((total, box) => total + box.width * box.height, 0);
  const contentArea = content.width * content.height;
  const evidence = {
    fixture,
    pageCount: await pageCount(),
    content,
    whitespaceRatio: contentArea > 0 ? Number((1 - usedArea / contentArea).toFixed(4)) : 0,
    boxes,
    trunks: await readTrunks(),
  };
  await mkdir(evidenceDir, { recursive: true });
  await writeFile(resolve(evidenceDir, `${name}.json`), JSON.stringify(evidence, null, 2), 'utf8');
  return evidence;
}

describe('R2j Page callout modes', () => {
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

  it('mode A: callouts right of the parent and children below at the child indent', async () => {
    const env = ui.isolated('r2j-a');
    await launch('r2j-a');
    await openPackage(env, 'Page callout modes A', pageCalloutModesDocument());
    await showPageRead();
    assert.equal(await defectsShown(), 0, 'mode A renders no defect banner');

    const root = await fragmentBox('cm-root');
    const calloutA = await fragmentBox('cm-callout-a');
    const calloutB = await fragmentBox('cm-callout-b');
    const childA = await fragmentBox('cm-child');
    const childB = await fragmentBox('cm-child-b');
    const nestedCallout = await fragmentBox('cm-nested-callout');
    const grandchild = await fragmentBox('cm-grandchild');
    const content = await contentBox();
    const boxes = await allFragmentBoxes();

    // Right lane: both callouts start one calloutRightGap right of the parent
    // card, at the parent's top y, stacked with the callout gap.
    for (const callout of [calloutA, calloutB]) {
      assert.ok(
        closeTo(callout.left - root.left, root.width + CALLOUT_RIGHT_GAP, 2),
        `${callout.blockId} starts in the right lane (${callout.left - root.left})`,
      );
      assert.equal(callout.role, 'callout');
    }
    assert.ok(closeTo(calloutA.top, root.top, 1), 'the first callout aligns with the parent top');
    assert.ok(
      calloutB.top >= calloutA.top + calloutA.height + CALLOUT_GAP - 0.75,
      'the second callout stacks below the first',
    );

    // Direct children below, in one level column at the child indent, after the
    // callout stack.
    assert.ok(
      closeTo(childA.left - root.left, CHILD_INDENT, 1.5),
      `the first child uses the child indent (${childA.left - root.left})`,
    );
    assert.ok(closeTo(childB.left, childA.left, 0.75), 'siblings share one child column');
    assert.ok(
      childA.top >= root.top + root.height - 0.75,
      'the child group starts below the parent card',
    );
    assert.ok(
      childA.top >= calloutB.top + calloutB.height + SIBLING_GAP - 0.75,
      'the child group starts below the whole callout stack',
    );
    assert.ok(
      childB.top >= childA.top + childA.height - 0.75,
      'the second child starts below the first child subtree',
    );

    // Nested groups repeat the mode independently at the child origin.
    assert.ok(
      nestedCallout.left >= childA.left + childA.width - 0.75,
      'the nested callout sits right of its own parent',
    );
    assert.ok(
      closeTo(nestedCallout.left - childA.left, childA.width + CALLOUT_RIGHT_GAP, 2),
      'the nested callout uses its own right lane',
    );
    assert.ok(
      grandchild.top >= childA.top + childA.height - 0.75,
      'the nested child group starts below its parent',
    );
    assert.ok(
      closeTo(grandchild.left - childA.left, CHILD_INDENT, 1.5),
      'the nested child uses the child indent',
    );

    const edges = await readEdges();
    const edgeOf = (branchId) => {
      const edge = edges.find((candidate) => candidate.branchId === branchId);
      assert.ok(edge !== undefined, `${branchId} exists`);
      return edge;
    };
    const rootCalloutA = edgeOf('branch-cm-callout-a');
    const rootCalloutB = edgeOf('branch-cm-callout-b');
    const rootChild = edgeOf('branch-cm-child');
    const rootChildB = edgeOf('branch-cm-child-b');
    const nested = edgeOf('branch-cm-nested-callout');
    const nestedChild = edgeOf('branch-cm-grandchild');

    for (const edge of edges) {
      assert.equal(edge.role, 'primary');
      assert.equal(edge.entry, 'left');
      assert.equal(edge.arrow, 'right');
      assert.equal(edge.label, null);
      assert.equal(edge.targetPage, null);
      assert.ok(edge.stem >= 11.99, `${edge.branchId}: full left stem`);
    }
    assert.equal(rootCalloutA.placement, 'right');
    assert.equal(rootCalloutB.placement, 'right');
    assert.equal(rootCalloutA.trunkId, 'cm-root:right');
    assert.equal(rootCalloutB.trunkId, 'cm-root:right');
    assert.equal(rootCalloutA.trunkGroup, '');
    assert.equal(rootCalloutA.trunkPlacement, 'right');
    assert.equal(rootCalloutA.anchorStart, true);
    assert.equal(rootCalloutB.anchorStart, true);
    // The callout leader exits the parent's right side.
    assert.ok(
      closeTo(parsePoint(rootCalloutA.from).x, root.left + root.width, 0.75),
      'the mode A leader starts at the parent right side',
    );

    assert.equal(rootChild.placement, 'below');
    assert.equal(rootChildB.placement, 'below');
    assert.equal(rootChild.trunkId, 'cm-root:below');
    assert.equal(rootChildB.trunkId, 'cm-root:below');
    assert.equal(rootChild.trunkGroup, '');
    assert.ok(
      parsePoint(rootChild.from).x < childA.left - 0.75,
      'the child trunk sits left of the child column',
    );

    assert.equal(nested.placement, 'right');
    assert.equal(nested.trunkId, 'cm-child:right');
    assert.equal(nestedChild.placement, 'below');
    assert.equal(nestedChild.trunkId, 'cm-child:below');
    assert.ok(
      nested.trunkId !== rootCalloutA.trunkId && nestedChild.trunkId !== rootChild.trunkId,
      'nested trunks stay independent',
    );

    const trunks = await readTrunks();
    assert.deepEqual(
      trunks.map((trunk) => trunk.id).sort(),
      ['cm-child:below', 'cm-child:right', 'cm-root:below', 'cm-root:right'],
    );
    assert.equal(trunks.filter((trunk) => trunk.group !== '').length, 0);

    assertNoOverlap(boxes, 'mode A');
    assertInsideContent(boxes, content, 'mode A');
    await writeEvidence('page-callout-modes-a', 'pageCalloutModes A');

    await h.screenshot(artifactsPath('r2j', 'ui', 'callout-modes-a-1440x900.png'), {
      width: 1440,
      height: 900,
    });
  });

  it('mode B2: two below trunks, callouts first on the inner/right trunk', async () => {
    const env = ui.isolated('r2j-b2');
    await launch('r2j-b2');
    const packagePath = await openPackage(env, 'Page callout modes B2', pageCalloutModesDocument());
    await showPageRead();
    await setPageSettingsOverride(packagePath, { setup: A5_PORTRAIT });
    await waitPageReady();
    assert.equal(await defectsShown(), 0, 'mode B2 renders no defect banner');

    const root = await fragmentBox('cm-root');
    const calloutA = await fragmentBox('cm-callout-a');
    const calloutB = await fragmentBox('cm-callout-b');
    const childA = await fragmentBox('cm-child');
    const childB = await fragmentBox('cm-child-b');
    const nestedCallout = await fragmentBox('cm-nested-callout');
    const grandchild = await fragmentBox('cm-grandchild');
    const content = await contentBox();
    const boxes = await allFragmentBoxes();

    // Callouts first, on the inner/right card column.
    for (const callout of [calloutA, calloutB]) {
      assert.ok(
        closeTo(callout.left - root.left, CALLOUT_CARD_INDENT, 1.5),
        `${callout.blockId} uses the callout card indent (${callout.left - root.left})`,
      );
    }
    assert.ok(
      calloutA.top >= root.top + root.height + CALLOUT_GAP - 0.75,
      'the callout stack starts below the parent card',
    );
    assert.ok(
      calloutB.top >= calloutA.top + calloutA.height + CALLOUT_GAP - 0.75,
      'the second callout stacks below the first',
    );

    // Children lower, on the outer/left card column.
    assert.ok(
      closeTo(childA.left - root.left, CHILD_INDENT, 1.5),
      `the first child uses the child indent (${childA.left - root.left})`,
    );
    assert.ok(closeTo(childB.left, childA.left, 0.75), 'siblings share one child column');
    assert.ok(
      childA.top >= calloutB.top + calloutB.height + SIBLING_GAP - 0.75,
      'the child group starts below the whole callout stack',
    );
    assert.ok(
      childB.top >= childA.top + childA.height - 0.75,
      'the second child starts below the first child subtree',
    );

    // Nested groups use the same B2 split at their own origin.
    assert.ok(
      closeTo(nestedCallout.left - childA.left, CALLOUT_CARD_INDENT, 1.5),
      'the nested callout uses its own B2 card column',
    );
    assert.ok(
      closeTo(grandchild.left - childA.left, CHILD_INDENT, 1.5),
      'the nested child uses its own child column',
    );
    assert.ok(
      nestedCallout.top >= childA.top + childA.height + CALLOUT_GAP - 0.75,
      'the nested callout starts below the child card',
    );
    assert.ok(
      grandchild.top >= nestedCallout.top + nestedCallout.height + SIBLING_GAP - 0.75,
      'the nested child group starts below the nested callout',
    );

    const edges = await readEdges();
    const edgeOf = (branchId) => {
      const edge = edges.find((candidate) => candidate.branchId === branchId);
      assert.ok(edge !== undefined, `${branchId} exists`);
      return edge;
    };
    const rootCalloutA = edgeOf('branch-cm-callout-a');
    const rootCalloutB = edgeOf('branch-cm-callout-b');
    const rootChild = edgeOf('branch-cm-child');
    const rootChildB = edgeOf('branch-cm-child-b');
    const nested = edgeOf('branch-cm-nested-callout');
    const nestedChild = edgeOf('branch-cm-grandchild');

    assert.equal(rootCalloutA.trunkId, 'cm-root:below:callout');
    assert.equal(rootCalloutB.trunkId, 'cm-root:below:callout');
    assert.equal(rootCalloutA.trunkGroup, 'callout');
    assert.equal(rootCalloutA.trunkPlacement, 'below');
    assert.equal(rootChild.trunkId, 'cm-root:below:child');
    assert.equal(rootChildB.trunkId, 'cm-root:below:child');
    assert.equal(rootChild.trunkGroup, 'child');
    assert.equal(rootChild.trunkPlacement, 'below');
    assert.ok(
      closeTo(rootCalloutA.trunkX - root.left, CALLOUT_TRUNK_INSET, 1),
      `the callout trunk is the inner/right trunk (${rootCalloutA.trunkX - root.left})`,
    );
    assert.ok(
      closeTo(rootChild.trunkX - root.left, CHILD_TRUNK_INSET, 1),
      `the child trunk is the outer/left trunk (${rootChild.trunkX - root.left})`,
    );
    assert.ok(rootChild.trunkX < rootCalloutA.trunkX, 'the child trunk stays left of the callout trunk');
    assert.ok(
      rootCalloutA.trunkX < calloutA.left - 0.75,
      'the callout trunk sits left of its callout cards',
    );
    assert.ok(
      rootChild.trunkX < childA.left - 0.75,
      'the child trunk sits left of its child cards',
    );

    assert.equal(nested.trunkId, 'cm-child:below:callout');
    assert.equal(nestedChild.trunkId, 'cm-child:below:child');
    assert.ok(
      nested.trunkId !== rootCalloutA.trunkId &&
        nestedChild.trunkId !== rootChild.trunkId,
      'nested B2 trunks stay independent',
    );

    for (const edge of edges) {
      assert.equal(edge.role, 'primary');
      assert.equal(edge.entry, 'left');
      assert.equal(edge.label, null);
      assert.equal(edge.targetPage, null);
      assert.ok(edge.stem >= 11.99, `${edge.branchId}: full left stem`);
    }
    const trunks = await readTrunks();
    assert.deepEqual(
      trunks.map((trunk) => trunk.id).sort(),
      [
        'cm-child:below:callout',
        'cm-child:below:child',
        'cm-root:below:callout',
        'cm-root:below:child',
      ],
    );
    for (const trunk of trunks) {
      assert.equal(trunk.placement, 'below');
      assert.notEqual(trunk.group, '');
    }

    assertNoOverlap(boxes, 'mode B2');
    assertInsideContent(boxes, content, 'mode B2');
    await writeEvidence('page-callout-modes-b2', 'pageCalloutModes B2');

    await h.screenshot(artifactsPath('r2j', 'ui', 'callout-modes-b2-1440x900.png'), {
      width: 1440,
      height: 900,
    });
  });

  it('stacked fallback: one shared below trunk when neither A nor B2 fits', async () => {
    const env = ui.isolated('r2j-stacked');
    await launch('r2j-stacked');
    const packagePath = await openPackage(
      env,
      'Page callout modes stacked',
      pageCalloutModesDocument(),
    );
    await showPageRead();
    await setPageSettingsOverride(packagePath, { setup: A5_PORTRAIT_STACKED });
    await waitPageReady();
    assert.equal(await defectsShown(), 0, 'the stacked fallback renders no defect banner');

    const root = await fragmentBox('cm-root');
    const calloutA = await fragmentBox('cm-callout-a');
    const calloutB = await fragmentBox('cm-callout-b');
    const childA = await fragmentBox('cm-child');
    const content = await contentBox();
    const boxes = await allFragmentBoxes();

    // The card is clamped to the callout lane (38). The stacked/B2 distinction
    // is carried by the trunk group, not by x alone.
    assert.ok(
      closeTo(calloutA.left - root.left, CALLOUT_CARD_INDENT, 1.5),
      `the stacked callout sits on the callout lane (${calloutA.left - root.left})`,
    );
    assert.ok(
      calloutA.top >= root.top + root.height + CALLOUT_GAP - 0.75,
      'the callout starts below the parent card',
    );
    assert.ok(
      calloutB.top >= calloutA.top + calloutA.height + CALLOUT_GAP - 0.75,
      'the second callout stacks below the first',
    );
    assert.ok(
      childA.top >= calloutB.top + calloutB.height - 0.75,
      'the child group starts below the callout stack',
    );
    assert.ok(
      childA.left >= CHILD_TRUNK_INSET + STEM_MIN - TOLERANCE,
      `the full-width child group keeps the below stem origin (${childA.left})`,
    );

    const edges = await readEdges();
    for (const edge of edges) {
      assert.equal(edge.entry, 'left');
      assert.equal(edge.label, null);
      assert.equal(edge.targetPage, null);
    }
    const rootCalloutA = edges.find((edge) => edge.branchId === 'branch-cm-callout-a');
    const rootChild = edges.find((edge) => edge.branchId === 'branch-cm-child');
    assert.ok(rootCalloutA !== undefined && rootChild !== undefined);
    assert.equal(rootCalloutA.trunkId, 'cm-root:below');
    assert.equal(rootChild.trunkId, 'cm-root:below');
    assert.equal(rootCalloutA.trunkGroup, '');
    assert.ok(
      rootChild.stem >= STEM_MIN - TOLERANCE,
      `the full-width child edge keeps a visible stem (${rootChild.stem})`,
    );

    const trunks = await readTrunks();
    assert.ok(
      trunks.every((trunk) => trunk.group === ''),
      'the stacked fallback never emits a B2 group trunk',
    );
    const rootBelow = trunks.filter((trunk) => trunk.id === 'cm-root:below');
    assert.equal(rootBelow.length, 1, 'one shared below trunk');
    assert.ok((rootBelow[0]?.segmentCount ?? 0) >= 1, 'the shared trunk has at least one segment');

    assertNoOverlap(boxes, 'stacked fallback');
    assertInsideContent(boxes, content, 'stacked fallback');
    await writeEvidence('page-callout-modes-stacked', 'pageCalloutModes stacked');

    await h.screenshot(artifactsPath('r2j', 'ui', 'callout-modes-stacked-1440x900.png'), {
      width: 1440,
      height: 900,
    });
  });

  it('continues B2 group trunks across pages and keeps nested trunks independent', async () => {
    const env = ui.isolated('r2j-pages');
    await launch('r2j-pages');
    const packagePath = await openPackage(env, 'Page callout modes pages', pageCalloutModesDocument());
    await showPageRead();
    await setPageSettingsOverride(packagePath, {
      setup: A5_PORTRAIT,
      manualBreakBeforeBlockIds: ['cm-callout-b', 'cm-child-b'],
    });
    await waitPageReady();

    const count = await pageCount();
    assert.ok(count >= 3, `the manual breaks derive at least three pages (${count})`);
    const root = await fragmentBox('cm-root');
    const perPage = [];
    for (let number = 1; number <= count; number += 1) {
      await gotoPage(number);
      const trunks = await readTrunks();
      const edges = await readEdges();
      perPage.push({ number, trunks, edges });
      for (const edge of edges) {
        assert.equal(edge.label, null, `page ${number}: no tree p.N chip`);
        assert.equal(edge.targetPage, null, `page ${number}: no tree page target`);
      }
    }

    const page1 = perPage[0];
    const page2 = perPage[1];
    const page3 = perPage[2];
    const content = await gotoPage(1).then(() => contentBox());
    const rootCallout = page1.trunks.find((trunk) => trunk.id === 'cm-root:below:callout');
    const rootChild = page1.trunks.find((trunk) => trunk.id === 'cm-root:below:child');
    assert.ok(rootCallout !== undefined && rootChild !== undefined);
    assert.equal(rootCallout.segmentCount, 2, 'the callout trunk reaches page 2');
    assert.equal(rootChild.segmentCount, 3, 'the child trunk reaches page 3');
    for (const trunk of [rootCallout, rootChild]) {
      assert.equal(trunk.portPage, 1);
      assert.ok(
        closeTo(
          trunk.x - root.left,
          trunk.group === 'callout' ? CALLOUT_TRUNK_INSET : CHILD_TRUNK_INSET,
          1,
        ),
      );
    }
    assert.ok(rootChild.x < rootCallout.x, 'the two trunks never merge');
    assert.ok(closeTo(parsePoint(rootCallout.start).y, root.top + root.height, 1));
    assert.ok(closeTo(parsePoint(rootCallout.end).y, content.height, 1));
    assert.ok(closeTo(parsePoint(rootChild.end).y, content.height, 1));

    // Page 2 still carries both root trunks; the callout trunk ends at its
    // last arm, while the child trunk passes through to the page bottom.
    const callout2 = page2.trunks.find((trunk) => trunk.id === 'cm-root:below:callout');
    const child2 = page2.trunks.find((trunk) => trunk.id === 'cm-root:below:child');
    assert.ok(callout2 !== undefined && child2 !== undefined);
    assert.equal(parsePoint(callout2.start).y, 0);
    assert.ok(parsePoint(callout2.end).y < parsePoint(child2.end).y + 0.75);
    assert.ok(closeTo(parsePoint(child2.end).y, content.height, 1));
    const calloutEdges2 = page2.edges.filter((edge) => edge.branchId === 'branch-cm-callout-b');
    assert.equal(calloutEdges2.length, 1);
    assert.ok(
      closeTo(parsePoint(callout2.end).y, parsePoint(calloutEdges2[0].to).y, 0.75),
      'the callout trunk ends at the last callout arm',
    );

    // Page 3 ends the child trunk at the last child arm; the callout group is
    // already finished.
    const child3 = page3.trunks.find((trunk) => trunk.id === 'cm-root:below:child');
    assert.ok(child3 !== undefined);
    assert.equal(page3.trunks.some((trunk) => trunk.id === 'cm-root:below:callout'), false);
    const childEdge3 = page3.edges.find((edge) => edge.branchId === 'branch-cm-child-b');
    assert.ok(childEdge3 !== undefined);
    assert.ok(
      closeTo(parsePoint(child3.end).y, parsePoint(childEdge3.to).y, 0.75),
      'the child trunk ends at the last child arm',
    );

    // Nested groups keep their own ids and x; they never borrow a root trunk.
    const nestedTrunkIds = perPage
      .flatMap((entry) => entry.trunks.map((trunk) => trunk.id))
      .filter((id) => id.startsWith('cm-child:'));
    assert.ok(nestedTrunkIds.length > 0, 'the nested groups emit their own trunks');
    assert.ok(
      nestedTrunkIds.every(
        (id) => id !== 'cm-root:below:callout' && id !== 'cm-root:below:child',
      ),
    );

    await writeEvidence('page-callout-modes-pages', 'pageCalloutModes page breaks');
    await h.screenshot(artifactsPath('r2j', 'ui', 'callout-modes-pages-1440x900.png'), {
      width: 1440,
      height: 900,
    });
  });

  it('keeps Page Read/Edit geometry and the resolved Page width independent of the viewport', async () => {
    const env = ui.isolated('r2j-parity');
    await launch('r2j-parity');
    const packagePath = await openPackage(env, 'Page callout modes parity', pageCalloutModesDocument());
    await showPageRead();
    const readBoxes = await allFragmentBoxes();
    const readCount = await pageCount();
    const readRouteSnapshot = await readEdges();

    await h.setWindowSize(960, 720);
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    await waitPageReady(readCount);
    const narrowBoxes = await allFragmentBoxes();
    assert.deepEqual(narrowBoxes, readBoxes, 'the resolved Page geometry ignores the viewport');
    assert.equal(await pageCount(), readCount, 'the page count ignores the viewport');
    assert.deepEqual(
      await readEdges(),
      readRouteSnapshot,
      'the page-edge model ignores the viewport',
    );

    await page.keyboard.press('Meta+e');
    await page.waitForFunction(
      (path) => window.__noteforestTest.viewState()[path]?.interactionMode === 'edit',
      packagePath,
      { timeout: 5000 },
    );
    await waitPageReady(readCount);
    const editBoxes = await allFragmentBoxes();
    assert.deepEqual(editBoxes, readBoxes, 'Page Edit uses the same A geometry');
    assert.deepEqual(
      await readEdges(),
      readRouteSnapshot,
      'Page Edit uses the same A routes and trunks',
    );

    await currentSheet().locator('[data-fragment-block="cm-child"]').dblclick();
    const overlay = currentSlot().locator('[data-page-edit-overlay="true"]');
    await overlay.waitFor({ timeout: 10000 });
    assert.equal(await activePageView().locator('[contenteditable="true"]').count(), 1);
    await page.keyboard.press('Escape');
    await overlay.waitFor({ state: 'detached', timeout: 10000 });

    await h.screenshot(artifactsPath('r2j', 'ui', 'callout-modes-edit-960x720.png'), {
      width: 960,
      height: 720,
    });
  });
});
}
