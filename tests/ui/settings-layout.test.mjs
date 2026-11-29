import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, rm, cp, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { artifactsPath, waitUntil } from '../support/harness.mjs';
import { createUiSession } from '../support/ui-session.mjs';
import { multiPageBlocksDocument, pageDocument, textBlock, writePagePackage } from '../support/page-fixtures.mjs';

{
// --- r1b-page-settings.test.mjs ---
const tempRoot = artifactsPath('r1b-ui');
const ui = createUiSession({ tempRoot });
const h = ui.harness;
let page;

const A4_LANDSCAPE = { width: 297, height: 210 };
const A5_LANDSCAPE = { width: 210, height: 148 };
const LETTER_PORTRAIT = { width: 215.9, height: 279.4 };
const PX_PER_MM = 96 / 25.4;

async function launch(name) {
  page = await ui.launch(ui.isolated(name));
  await h.setWindowSize(1440, 900);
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

function activeSheet() {
  return activePageView().locator('.nf-page-sheet').first();
}

async function modelRuns() {
  return Number(await activePageView().getAttribute('data-model-runs'));
}

async function waitPageReady(options = {}) {
  const { expectedCount = null, bodySize = null, pageWidth = null, minRuns = null } = options;
  await page.waitForFunction(
    ({ count, size, width, runs }) => {
      const view = document.querySelector('.nf-editor[data-active="true"] .nf-page-view');
      if (view === null) return false;
      if (view.getAttribute('data-ready') !== 'true') return false;
      if (view.getAttribute('data-updating') === 'true') return false;
      if (count !== null && Number(view.getAttribute('data-page-count')) !== count) return false;
      if (runs !== null && Number(view.getAttribute('data-model-runs')) < runs) return false;
      if (size !== null) {
        const value = getComputedStyle(view).getPropertyValue('--nf-page-body-size').trim();
        if (value !== size) return false;
      }
      if (width !== null) {
        const sheet = view.querySelector('.nf-page-sheet');
        if (
          sheet === null ||
          Math.abs(Number(sheet.getAttribute('data-page-width-px')) - width) >= 0.1
        ) {
          return false;
        }
      }
      return true;
    },
    { count: expectedCount, size: bodySize, width: pageWidth, runs: minRuns },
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

async function pageSize() {
  const sheet = activeSheet();
  return {
    width: Number(await sheet.getAttribute('data-page-width-px')),
    height: Number(await sheet.getAttribute('data-page-height-px')),
  };
}

async function fragmentBox(blockId) {
  return activePageView()
    .locator(`.nf-page-fragment[data-fragment-block="${blockId}"]`)
    .first()
    .evaluate((element) => ({
      left: Number.parseFloat(element.style.left),
      top: Number.parseFloat(element.style.top),
      width: Number.parseFloat(element.style.width),
      height: Number.parseFloat(element.style.height),
      page: Number(element.getAttribute('data-fragment-page')),
    }));
}

async function settings() {
  return page.evaluate(() => window.__noteforestTest.settings());
}

async function setSettings(settingsValue) {
  return page.evaluate(
    (value) => window.__noteforestTest.setSettings(value),
    settingsValue,
  );
}

async function setPageSettingsOverride(packagePath, override) {
  return page.evaluate(
    ({ path, value }) => window.__noteforestTest.setPageSettingsOverride(path, value),
    { path: packagePath, value: override },
  );
}

function closeTo(actual, expected, tolerance = 0.05) {
  return Math.abs(actual - expected) < tolerance;
}

describe('R1b personal page settings and page theme', () => {
  before(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  afterEach(async () => {
    await h.quit();
  });

  after(async () => {
    assert.deepEqual(h.pageErrors, [], `renderer errors: ${h.pageErrors.join('; ')}`);
  });

  it('renders Page Read with the compact default and re-paginates on a global theme change', async () => {
    const env = ui.isolated('r1b-compact');
    await launch('r1b-compact');
    await ui.seedDemo();
    const packagePath = (await h.state()).activeTab;

    const initial = await settings();
    assert.equal(initial.app.page.theme.preset, 'compact');
    assert.equal(initial.app.page.setup.size, 'A4');
    assert.equal(initial.app.page.setup.orientation, 'landscape');

    await showPageRead();
    const bodySize = await activePageView().evaluate((element) =>
      getComputedStyle(element).getPropertyValue('--nf-page-body-size').trim(),
    );
    assert.equal(bodySize, '9pt', 'the compact theme variable reaches the page view');
    const paragraphSize = await activePageView()
      .locator('.nf-block-content .nf-p')
      .first()
      .evaluate((element) => getComputedStyle(element).fontSize);
    assert.equal(paragraphSize, '12px', '9 pt at 96 dpi');
    const compactPages = await pageCount();
    assert.ok(compactPages >= 1);

    const comfortableStart = await modelRuns();
    await setSettings({
      page: { theme: { preset: 'comfortable' } },
      continuous: { zoom: 1 },
    });
    await waitPageReady({ bodySize: '10.5pt', minRuns: comfortableStart + 1 });
    const comfortableSize = await activePageView()
      .locator('.nf-block-content .nf-p')
      .first()
      .evaluate((element) => getComputedStyle(element).fontSize);
    assert.equal(comfortableSize, '14px', '10.5 pt at 96 dpi');
    assert.ok(
      (await pageCount()) >= compactPages,
      'the comfortable preset never paginates denser than compact',
    );

    const persisted = JSON.parse(
      await readFile(join(env.NOTEFOREST_APP_SUPPORT, 'settings.json'), 'utf8'),
    );
    assert.equal(persisted.page.theme.preset, 'comfortable');

    // Returning to compact re-paginates the same document again.
    const compactStart = await modelRuns();
    await setSettings({
      page: { theme: { preset: 'compact' } },
      continuous: { zoom: 1 },
    });
    await waitPageReady({ bodySize: '9pt', minRuns: compactStart + 1 });
    assert.equal(
      await activePageView()
        .locator('.nf-block-content .nf-p')
        .first()
        .evaluate((element) => getComputedStyle(element).fontSize),
      '12px',
    );
    assert.equal((await settings()).app.page.theme.preset, 'compact');
    assert.equal(packagePath, (await h.state()).activeTab);
  });

  it('uses a per-document A5 override for geometry, re-pagination, Page Edit, and session', async () => {
    const env = ui.isolated('r1b-a5');
    await launch('r1b-a5');
    const packagePath = await openPackage(
      env,
      'Multi-page blocks',
      multiPageBlocksDocument(36),
    );
    await showPageRead();

    const compactA4Pages = await pageCount();
    const a4 = await pageSize();
    assert.ok(closeTo(a4.width, A4_LANDSCAPE.width * PX_PER_MM, 0.1));
    assert.ok(closeTo(a4.height, A4_LANDSCAPE.height * PX_PER_MM, 0.1));

    const a5Start = await modelRuns();
    const resolved = await setPageSettingsOverride(packagePath, {
      setup: { size: 'A5', orientation: 'landscape' },
    });
    assert.equal(resolved.setup.size, 'A5');
    assert.equal(resolved.setup.orientation, 'landscape');
    await waitPageReady({
      pageWidth: A5_LANDSCAPE.width * PX_PER_MM,
      minRuns: a5Start + 1,
    });

    const a5 = await pageSize();
    assert.ok(closeTo(a5.width, A5_LANDSCAPE.width * PX_PER_MM, 0.1), 'A5 width');
    assert.ok(closeTo(a5.height, A5_LANDSCAPE.height * PX_PER_MM, 0.1), 'A5 height');
    const a5Pages = await pageCount();
    assert.ok(
      a5Pages > compactA4Pages,
      `A5 portrait needs more pages: A4 ${compactA4Pages}, A5 ${a5Pages}`,
    );

    // The override is personal and per-document: global settings stay A4.
    const stored = await settings();
    assert.equal(stored.app.page.setup.size, 'A4');
    assert.equal(stored.app.page.setup.orientation, 'landscape');
    assert.deepEqual(stored.pageOverrides[packagePath], {
      setup: { size: 'A5', orientation: 'landscape' },
    });

    // S2-2: the override is durable outside the session, keyed by the
    // canonical document id, so closing the tab or quitting cannot lose it.
    const documentId = JSON.parse(
      await readFile(join(packagePath, 'document.json'), 'utf8'),
    ).id;
    const documentSettings = JSON.parse(
      await readFile(join(env.NOTEFOREST_APP_SUPPORT, 'document-settings.json'), 'utf8'),
    );
    assert.deepEqual(
      documentSettings.entries.find((entry) => entry.documentId === documentId)?.page,
      { setup: { size: 'A5', orientation: 'landscape' } },
    );
    await page.evaluate(() => window.__noteforestTest.flushSession());
    const session = JSON.parse(
      await readFile(join(env.NOTEFOREST_APP_SUPPORT, 'shell-session.json'), 'utf8'),
    );
    const tab = session.tabs.find((item) => item.packagePath === packagePath);
    assert.equal(tab.pageSettingsOverride, undefined);

    // Page Edit overlay follows the resolved A5 geometry and compact theme.
    await page.keyboard.press('Meta+e');
    await page.waitForFunction(
      () =>
        document
          .querySelector('.nf-editor[data-active="true"] .nf-page-view')
          ?.getAttribute('data-interaction-mode') === 'edit',
      undefined,
      { timeout: 5000 },
    );
    const fragment = activePageView().locator('.nf-page-fragment').first();
    await fragment.waitFor();
    const fragmentStyle = await fragment.evaluate((element) => ({
      left: Number.parseFloat(element.style.left),
      top: Number.parseFloat(element.style.top),
      width: Number.parseFloat(element.style.width),
    }));
    await fragment.dblclick();
    const overlay = page.locator('.nf-editor[data-active="true"] [data-page-edit-overlay]');
    await overlay.waitFor({ timeout: 5000 });
    const overlayGeometry = await overlay.evaluate((element) => ({
      left: Number.parseFloat(element.style.left),
      top: Number.parseFloat(element.style.top),
      width: Number.parseFloat(element.style.width),
      maxHeight: Number.parseFloat(element.style.maxHeight),
      bodySize: getComputedStyle(element).getPropertyValue('--nf-page-body-size').trim(),
    }));
    const sheet = activeSheet();
    const marginLeft = Number(await sheet.getAttribute('data-margin-left'));
    const marginTop = Number(await sheet.getAttribute('data-margin-top'));
    const sheetHeight = Number(await sheet.getAttribute('data-page-height-px'));
    const marginBottom = Number(await sheet.getAttribute('data-margin-bottom'));
    assert.ok(closeTo(overlayGeometry.left, marginLeft + fragmentStyle.left, 0.05));
    assert.ok(closeTo(overlayGeometry.top, marginTop + fragmentStyle.top, 0.05));
    assert.ok(closeTo(overlayGeometry.width, fragmentStyle.width, 0.05));
    assert.ok(closeTo(overlayGeometry.maxHeight, sheetHeight - marginTop - marginBottom, 0.1));
    assert.equal(overlayGeometry.bodySize, '9pt', 'Page Edit inherits the compact theme');
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-page-edit-overlay]', { state: 'detached', timeout: 10000 });
    assert.deepEqual((await ui.structure()).manualBreakBeforeBlockIds, []);
  });

  it('applies per-document child, top-level and callout gaps and keeps the horizontal corridor at 18', async () => {
    const env = ui.isolated('r1b-gaps');
    await launch('r1b-gaps');

    // A parent with an anchored callout and two direct children, plus a second
    // top-level block. `stacked` places every rhythm below the parent so all
    // three vertical gaps are visible in one Page.
    const quote = 'anchored callout';
    const parentText = `Parent with an ${quote} and two children.`;
    const start = parentText.indexOf(quote);
    const gapDocument = pageDocument({
      id: 'gap-document',
      title: 'Gap document',
      chapterTitle: 'Gaps',
      blocks: [
        {
          id: 'parent',
          label: 'Parent',
          content: {
            type: 'doc',
            children: [
              {
                type: 'paragraph',
                children: [
                  ...(start > 0 ? [{ type: 'text', text: parentText.slice(0, start) }] : []),
                  {
                    type: 'text',
                    text: quote,
                    marks: [{ type: 'anchor', attrs: { anchorId: 'anchor-gap' } }],
                  },
                  ...(start + quote.length < parentText.length
                    ? [{ type: 'text', text: parentText.slice(start + quote.length) }]
                    : []),
                ],
              },
            ],
          },
        },
        textBlock('child1', 'Child one', 'First child block.'),
        textBlock('child2', 'Child two', 'Second child block.'),
        textBlock('callout', 'Callout', 'An anchored callout below its parent.'),
        textBlock('second', 'Second top-level', 'A second top-level block.'),
      ],
      anchors: [
        {
          id: 'anchor-gap',
          blockId: 'parent',
          kind: 'text',
          selector: { kind: 'text', quote },
          quote,
        },
      ],
      branches: [
        {
          id: 'branch-callout',
          sourceBlockId: 'parent',
          sourceAnchorId: 'anchor-gap',
          targetBlockId: 'callout',
          role: 'primary',
        },
        {
          id: 'branch-child1',
          sourceBlockId: 'parent',
          targetBlockId: 'child1',
          role: 'primary',
        },
        {
          id: 'branch-child2',
          sourceBlockId: 'parent',
          targetBlockId: 'child2',
          role: 'primary',
        },
      ],
    });
    const packagePath = await openPackage(env, 'Gap document', gapDocument);
    await showPageRead();

    const gapStart = await modelRuns();
    const override = {
      theme: {
        siblingGap: 40,
        chapterGap: 64,
        calloutGap: 24,
        pagePacking: 'stacked',
      },
    };
    const resolved = await setPageSettingsOverride(packagePath, override);
    assert.equal(resolved.theme.siblingGap, 40);
    assert.equal(resolved.theme.chapterGap, 64);
    assert.equal(resolved.theme.calloutGap, 24);
    await waitPageReady({ minRuns: gapStart + 1 });

    const parent = await fragmentBox('parent');
    const callout = await fragmentBox('callout');
    const child1 = await fragmentBox('child1');
    const child2 = await fragmentBox('child2');
    const second = await fragmentBox('second');
    for (const box of [parent, callout, child1, child2, second]) {
      assert.equal(box.page, 1, 'the gap fixture fits one page');
    }
    assert.ok(
      closeTo(callout.top - (parent.top + parent.height), 24, 0.05),
      `callout gap 24 (${callout.top - (parent.top + parent.height)})`,
    );
    assert.ok(
      closeTo(child2.top - (child1.top + child1.height), 40, 0.05),
      `child gap 40 (${child2.top - (child1.top + child1.height)})`,
    );
    assert.ok(
      closeTo(second.top - (child2.top + child2.height), 64, 0.05),
      `top-level gap 64 (${second.top - (child2.top + child2.height)})`,
    );
    const screenshotDir = artifactsPath('r1b-page-settings');
    await mkdir(screenshotDir, { recursive: true });
    await page.screenshot({ path: join(screenshotDir, 'page-gaps-40-64-24.png') });

    // The global layer stays at the defaults, and the per-document values are
    // durable outside the session (chapterGap must survive normalization).
    const stored = await settings();
    assert.equal(stored.app.page.theme.siblingGap, 18);
    assert.equal(stored.app.page.theme.chapterGap, 32);
    assert.equal(stored.app.page.theme.calloutGap, 16);
    assert.deepEqual(stored.pageOverrides[packagePath], override);
    await page.evaluate(() => window.__noteforestTest.flushSession());
    const documentId = JSON.parse(
      await readFile(join(packagePath, 'document.json'), 'utf8'),
    ).id;
    const documentSettings = JSON.parse(
      await readFile(join(env.NOTEFOREST_APP_SUPPORT, 'document-settings.json'), 'utf8'),
    );
    assert.deepEqual(
      documentSettings.entries.find((entry) => entry.documentId === documentId)?.page,
      override,
      'the three gaps persist, including chapterGap',
    );

    // A right child group keeps the fixed 18 px corridor at a child gap of 40.
    const sideDocument = pageDocument({
      id: 'corridor-document',
      title: 'Corridor document',
      chapterTitle: 'Corridor',
      blocks: [
        textBlock('side-parent', 'Parent', 'A short parent block.'),
        textBlock('side-child', 'Child', 'A short direct child.'),
      ],
      branches: [
        { id: 'branch-side', sourceBlockId: 'side-parent', targetBlockId: 'side-child' },
      ],
    });
    const sidePath = await openPackage(env, 'Corridor document', sideDocument);
    await showPageRead();
    const sideStart = await modelRuns();
    await setPageSettingsOverride(sidePath, { theme: { siblingGap: 40 } });
    await waitPageReady({ minRuns: sideStart + 1 });
    const sideParent = await fragmentBox('side-parent');
    const sideChild = await fragmentBox('side-child');
    assert.ok(
      closeTo(sideChild.top - sideParent.top, 0, 0.05),
      'the right group starts at the parent y',
    );
    assert.ok(
      closeTo(sideChild.left - (sideParent.left + sideParent.width), 18, 0.05),
      `the horizontal corridor stays 18 (${sideChild.left - (sideParent.left + sideParent.width)})`,
    );
  });

  it('supports Letter geometry and reports the resolved orientation in the bridge', async () => {
    await launch('r1b-letter');
    await ui.seedDemo();
    await showPageRead();

    const letterStart = await modelRuns();
    await setSettings({
      page: {
        setup: { size: 'Letter', orientation: 'portrait' },
        theme: { preset: 'compact' },
      },
      continuous: { zoom: 1 },
    });
    await waitPageReady({
      pageWidth: LETTER_PORTRAIT.width * PX_PER_MM,
      minRuns: letterStart + 1,
    });
    const letter = await pageSize();
    assert.ok(closeTo(letter.width, LETTER_PORTRAIT.width * PX_PER_MM, 0.1), 'Letter width');
    assert.ok(closeTo(letter.height, LETTER_PORTRAIT.height * PX_PER_MM, 0.1), 'Letter height');
    assert.equal((await h.state()).runtimes[0].orientation, 'portrait');
    assert.equal((await activeSheet().getAttribute('data-margin-left')) === null, false);
  });

  it('adds a personal manual break as a derived page without touching document.json', async () => {
    const env = ui.isolated('r1b-manual-break');
    await launch('r1b-manual-break');
    const document = pageDocument({
      id: 'two-blocks',
      title: 'Two blocks',
      chapterTitle: 'Breaks',
      blocks: [
        textBlock('b1', 'First block', 'First short block.'),
        textBlock('b2', 'Second block', 'Second short block.'),
      ],
    });
    const packagePath = await openPackage(env, 'Two blocks', document);
    await showPageRead();
    assert.equal(await pageCount(), 1);

    await setPageSettingsOverride(packagePath, {
      manualBreakBeforeBlockIds: ['b2'],
    });
    await waitPageReady({ expectedCount: 2 });
    assert.equal(await pageCount(), 2);
    assert.deepEqual((await ui.structure()).manualBreakBeforeBlockIds, ['b2']);

    const onDisk = JSON.parse(
      await readFile(join(packagePath, 'document.json'), 'utf8'),
    );
    assert.equal(onDisk.manualBreakBeforeBlockIds, undefined);
    assert.equal(onDisk.pageSetup, undefined);
  });
});
}

{
// --- m4d1-page-density.test.mjs ---
const tempRoot = artifactsPath('m4d1-ui');
const ui = createUiSession({ tempRoot });
const h = ui.harness;
let page;

const FIXTURES = resolve(import.meta.dirname, '../../fixtures');
const SHOWCASE_PACKAGE = '~/Documents/NoteForest/note-forest-showcase';
const STRESS_PACKAGE = '~/Documents/NoteForest/note-forest-stress-test';
const DENSITIES = [0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.2];

async function launch(name) {
  page = await ui.launch(ui.isolated(name));
  await h.setWindowSize(1440, 900);
}

async function openPackage(env, name, document, assetFiles = {}) {
  const packagePath = await writePagePackage(env.NOTEFOREST_LIBRARY, name, document, assetFiles);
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

async function copyPackage(env, name, sourcePath) {
  const exists = await stat(join(sourcePath, 'document.json')).then(
    () => true,
    () => false,
  );
  if (!exists) return null;
  await mkdir(env.NOTEFOREST_LIBRARY, { recursive: true });
  const target = resolve(env.NOTEFOREST_LIBRARY, name);
  await cp(sourcePath, target, { recursive: true });
  const opened = await page.evaluate(
    (path) => window.__noteforestTest.openPath(path),
    target,
  );
  assert.equal(opened, true, `${name} package opens`);
  await page.waitForFunction(
    (path) => window.__noteforestTest.state().activeTab === path,
    target,
    { timeout: 15000 },
  );
  await page.waitForSelector('.nf-editor[data-active="true"] [data-block-card]');
  return target;
}

function activePageView() {
  return page.locator('.nf-editor[data-active="true"] .nf-page-view');
}

async function modelRuns() {
  return Number(await activePageView().getAttribute('data-model-runs'));
}

async function showPageRead() {
  await page.keyboard.press('Meta+3');
  await page.waitForSelector('.nf-editor[data-active="true"] .nf-page-view');
  await waitPageReady();
  await ui.ensureInteractionMode('read');
}

async function waitPageReady(options = {}) {
  const { expectedCount = null, bodySize = null, density = null, minRuns = null } = options;
  await page.waitForFunction(
    ({ count, size, lens, runs }) => {
      const view = document.querySelector('.nf-editor[data-active="true"] .nf-page-view');
      if (view === null) return false;
      if (view.getAttribute('data-ready') !== 'true') return false;
      if (view.getAttribute('data-updating') === 'true') return false;
      if (count !== null && Number(view.getAttribute('data-page-count')) !== count) return false;
      if (runs !== null && Number(view.getAttribute('data-model-runs')) < runs) return false;
      if (lens !== null && view.getAttribute('data-page-density') !== String(lens)) return false;
      if (size !== null) {
        const value = getComputedStyle(view).getPropertyValue('--nf-page-body-size').trim();
        if (value !== size) return false;
      }
      return true;
    },
    { count: expectedCount, size: bodySize, lens: density, runs: minRuns },
    { timeout: 30000 },
  );
}

async function pageCount() {
  return Number(await activePageView().getAttribute('data-page-count'));
}

async function bodySize() {
  return activePageView().evaluate((element) =>
    getComputedStyle(element).getPropertyValue('--nf-page-body-size').trim(),
  );
}

async function bodyPx() {
  return Number.parseFloat(
    await activePageView()
      .locator('.nf-block-content .nf-p')
      .first()
      .evaluate((element) => getComputedStyle(element).fontSize),
  );
}

/** 96 dpi CSS px for a point size. */
function ptToPx(pt) {
  return (pt * 96) / 72;
}

async function firstFragmentHeight() {
  return Number(
    await activePageView()
      .locator('.nf-page-fragment')
      .first()
      .evaluate((element) => Number.parseFloat(element.style.height)),
  );
}

async function fragmentBox(blockId) {
  return activePageView()
    .locator(`.nf-page-fragment[data-fragment-block="${blockId}"]`)
    .first()
    .evaluate((element) => ({
      left: Number.parseFloat(element.style.left),
      top: Number.parseFloat(element.style.top),
      width: Number.parseFloat(element.style.width),
      height: Number.parseFloat(element.style.height),
      page: Number(element.getAttribute('data-fragment-page')),
    }));
}

async function settings() {
  return page.evaluate(() => window.__noteforestTest.settings());
}

async function flushSession() {
  await page.evaluate(() => window.__noteforestTest.flushSession());
}

async function setSettings(value) {
  return page.evaluate((settingsValue) => window.__noteforestTest.setSettings(settingsValue), value);
}

async function setGlobalDensity(density) {
  const runs = await modelRuns();
  await setSettings({ page: { theme: { density } }, continuous: { zoom: 1 } });
  await waitPageReady({ minRuns: runs + 1, density: Math.round(density * 100) });
}

async function openSettings() {
  await page.waitForSelector('[data-settings-dialog="true"]', { state: 'detached' });
  await page.keyboard.press('Meta+k');
  await page.waitForSelector('.nf-palette');
  await page.getByRole('option', { name: /Settings/ }).click();
  await page.waitForSelector('[data-settings-dialog="true"]');
  // Settings opens on General; the density lens lives on the Page page.
  await page.locator('[data-settings-nav="page"]').click();
  await page.waitForSelector('[data-page-density-section="true"]');
}

async function closeSettings() {
  await page.getByRole('button', { name: 'Done' }).click();
  await page.waitForSelector('[data-settings-dialog="true"]', { state: 'detached' });
}

async function waitSavedGlobal(percent) {
  await page.waitForFunction(
    (expected) =>
      Math.round(window.__noteforestTest.settings().app.page.theme.density * 100) === expected &&
      window.__noteforestTest.settings().saveState.status === 'saved',
    percent,
    { timeout: 15000 },
  );
}

async function waitSavedOverride(packagePath, percent) {
  await page.waitForFunction(
    ({ path, expected }) => {
      const state = window.__noteforestTest.settings();
      const density = state.pageOverrides[path]?.theme?.density;
      return Math.round(density * 100) === expected && state.saveState.status === 'saved';
    },
    { path: packagePath, expected: percent },
    { timeout: 15000 },
  );
}

async function densityDraftValue() {
  return (await page.locator('[data-page-density-value]').textContent())?.trim();
}

async function measuredPageOne() {
  return page.evaluate(() => {
    const view = document.querySelector('.nf-editor[data-active="true"] .nf-page-view');
    const content = view.querySelector('.nf-page-content');
    const fragments = [...content.querySelectorAll('.nf-page-fragment')];
    const area = content.clientWidth * content.clientHeight;
    const used = fragments.reduce(
      (total, fragment) => total + fragment.offsetWidth * fragment.offsetHeight,
      0,
    );
    return {
      pages: Number(view.getAttribute('data-page-count')),
      body: getComputedStyle(view).getPropertyValue('--nf-page-body-size').trim(),
      cardPadding: getComputedStyle(view).getPropertyValue('--nf-page-card-padding').trim(),
      whitespace: area > 0 ? 1 - used / area : null,
      fragments: fragments.length,
    };
  });
}

/** Density evidence rows with real DOM measurement for one open package. */
async function densityRows(label) {
  const rows = [];
  for (const density of DENSITIES) {
    await setGlobalDensity(density);
    const measured = await measuredPageOne();
    rows.push({
      label,
      density: Math.round(density * 100),
      body: measured.body,
      cardPadding: measured.cardPadding,
      pages: measured.pages,
      whitespace: measured.whitespace,
      fragments: measured.fragments,
    });
  }
  return rows;
}

function formatRows(rows) {
  const header = ['fixture', 'density', 'body', 'card pad', 'pages', 'p1 whitespace', 'p1 cards'];
  const body = rows.map((row) => [
    row.label,
    `${row.density}%`,
    row.body,
    row.cardPadding,
    String(row.pages),
    row.whitespace === null ? 'n/a' : `${(row.whitespace * 100).toFixed(1)}%`,
    String(row.fragments),
  ]);
  const widths = header.map((cell, index) =>
    Math.max(cell.length, ...body.map((row) => row[index]?.length ?? 0)),
  );
  const render = (cells) =>
    cells
      .map((cell, index) =>
        index === 0 ? cell.padEnd(widths[index] ?? 0) : cell.padStart(widths[index] ?? 0),
      )
      .join(' | ');
  return [render(header), widths.map((width) => '-'.repeat(width)).join('-|-'), ...body.map(render)].join(
    '\n',
  );
}

describe('M4d1 Page density control', () => {
  before(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  afterEach(async () => {
    await h.quit();
  });

  after(async () => {
    assert.deepEqual(h.pageErrors, [], `renderer errors: ${h.pageErrors.join('; ')}`);
  });

  it('re-paginates Page Read and Page Edit at 60% and 120%', async () => {
    const env = ui.isolated('m4d1-read-edit');
    await launch('m4d1-read-edit');
    await openPackage(env, 'density-blocks', multiPageBlocksDocument(48));
    await showPageRead();

    await waitPageReady({ bodySize: '9pt', density: 100 });
    const pages100 = await pageCount();
    const height100 = await firstFragmentHeight();
    assert.ok(Math.abs((await bodyPx()) - ptToPx(9)) < 0.05, '9 pt at 96 dpi');
    assert.ok(pages100 > 1);
    await mkdir(artifactsPath('m4d1-page-density'), { recursive: true });
    await page.screenshot({
      path: join(artifactsPath('m4d1-page-density'), 'page-read-100.png'),
    });

    // 120%: type and card geometry grow, the same document needs more pages.
    await setGlobalDensity(1.2);
    await waitPageReady({ bodySize: '10.8pt', density: 120 });
    const pages120 = await pageCount();
    const height120 = await firstFragmentHeight();
    assert.ok(Math.abs((await bodyPx()) - ptToPx(10.8)) < 0.05, '10.8 pt at 96 dpi');
    await mkdir(artifactsPath('m4d1-page-density'), { recursive: true });
    await page.screenshot({
      path: join(artifactsPath('m4d1-page-density'), 'page-read-120.png'),
    });
    assert.ok(height120 > height100, `card grows at 120%: ${height100} -> ${height120}`);
    assert.ok(
      pages120 >= pages100,
      `120% never paginates denser than 100%: ${pages100} -> ${pages120}`,
    );

    await page.keyboard.press('Meta+e');
    await page.waitForFunction(
      () =>
        document
          .querySelector('.nf-editor[data-active="true"] .nf-page-view')
          ?.getAttribute('data-interaction-mode') === 'edit',
      undefined,
      { timeout: 5000 },
    );
    const fragment120 = activePageView().locator('.nf-page-fragment').first();
    await fragment120.waitFor();
    const fragmentStyle120 = await fragment120.evaluate((element) => ({
      width: Number.parseFloat(element.style.width),
    }));
    await fragment120.dblclick();
    const overlay120 = page.locator('.nf-editor[data-active="true"] [data-page-edit-overlay]');
    await overlay120.waitFor({ timeout: 5000 });
    const overlay120Style = await overlay120.evaluate((element) => ({
      width: Number.parseFloat(element.style.width),
      bodySize: getComputedStyle(element).getPropertyValue('--nf-page-body-size').trim(),
    }));
    assert.equal(overlay120Style.bodySize, '10.8pt', 'Page Edit follows the 120% lens');
    assert.ok(Math.abs(overlay120Style.width - fragmentStyle120.width) < 0.05);
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-page-edit-overlay]', { state: 'detached', timeout: 10000 });

    // 60%: body reaches the 7 pt floor (M4e2), geometry shrinks, the model
    // re-runs under the new low end.
    await page.keyboard.press('Meta+e');
    await page.waitForFunction(
      () =>
        document
          .querySelector('.nf-editor[data-active="true"] .nf-page-view')
          ?.getAttribute('data-interaction-mode') === 'read',
      undefined,
      { timeout: 5000 },
    );
    await setGlobalDensity(0.6);
    await waitPageReady({ bodySize: '7pt', density: 60 });
    const pages60 = await pageCount();
    const height60 = await firstFragmentHeight();
    assert.ok(Math.abs((await bodyPx()) - ptToPx(7)) < 0.05, '7 pt at 96 dpi (body floor)');
    assert.ok(height60 < height120, `card shrinks at 60%: ${height120} -> ${height60}`);
    const padding60 = await activePageView().evaluate((element) =>
      getComputedStyle(element).getPropertyValue('--nf-page-card-padding').trim(),
    );
    assert.equal(padding60, '4.8px', '60% card padding is density-scaled');
    // A stack of single-line cards at the width cap is the worst case for the
    // low end. The real-document page-count trend is in the lab test below;
    // here the contract is that 60% never needs more pages than 120% and that
    // the model re-ran under the new lens.
    assert.ok(
      pages60 <= pages120,
      `60% never needs more pages than 120%: ${pages60} vs ${pages120}`,
    );

    const screenshotDir = artifactsPath('m4d1-page-density');
    await mkdir(screenshotDir, { recursive: true });
    await page.screenshot({ path: join(screenshotDir, 'page-read-60.png') });

    await page.keyboard.press('Meta+e');
    const fragment60 = activePageView().locator('.nf-page-fragment').first();
    await fragment60.waitFor();
    await fragment60.dblclick();
    const overlay60 = page.locator('.nf-editor[data-active="true"] [data-page-edit-overlay]');
    await overlay60.waitFor({ timeout: 5000 });
    assert.equal(
      await overlay60.evaluate((element) =>
        getComputedStyle(element).getPropertyValue('--nf-page-body-size').trim(),
      ),
      '7pt',
      'Page Edit follows the 60% lens',
    );
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-page-edit-overlay]', { state: 'detached', timeout: 10000 });

    const persisted = JSON.parse(
      await readFile(join(env.NOTEFOREST_APP_SUPPORT, 'settings.json'), 'utf8'),
    );
    assert.equal(persisted.page.theme.density, 0.6, 'the global density persists');
  });

  it('does not scale the three Page gaps or the horizontal corridor with density', async () => {
    const env = ui.isolated('m4d1-gaps');
    await launch('m4d1-gaps');

    // One parent, one anchored callout, two direct children and a second
    // top-level block. `stacked` makes all three vertical rhythms visible.
    const quote = 'anchored callout';
    const parentText = `Parent with an ${quote} and two children.`;
    const start = parentText.indexOf(quote);
    const gapDocument = pageDocument({
      id: 'density-gap-document',
      title: 'Density gaps',
      chapterTitle: 'Density gaps',
      blocks: [
        {
          id: 'gap-parent',
          label: 'Parent',
          content: {
            type: 'doc',
            children: [
              {
                type: 'paragraph',
                children: [
                  ...(start > 0 ? [{ type: 'text', text: parentText.slice(0, start) }] : []),
                  {
                    type: 'text',
                    text: quote,
                    marks: [{ type: 'anchor', attrs: { anchorId: 'anchor-density-gap' } }],
                  },
                  ...(start + quote.length < parentText.length
                    ? [{ type: 'text', text: parentText.slice(start + quote.length) }]
                    : []),
                ],
              },
            ],
          },
        },
        textBlock('gap-child1', 'Child one', 'First child block.'),
        textBlock('gap-child2', 'Child two', 'Second child block.'),
        textBlock('gap-callout', 'Callout', 'An anchored callout below its parent.'),
        textBlock('gap-second', 'Second top-level', 'A second top-level block.'),
      ],
      anchors: [
        {
          id: 'anchor-density-gap',
          blockId: 'gap-parent',
          kind: 'text',
          selector: { kind: 'text', quote },
          quote,
        },
      ],
      branches: [
        {
          id: 'branch-gap-callout',
          sourceBlockId: 'gap-parent',
          sourceAnchorId: 'anchor-density-gap',
          targetBlockId: 'gap-callout',
          role: 'primary',
        },
        {
          id: 'branch-gap-child1',
          sourceBlockId: 'gap-parent',
          targetBlockId: 'gap-child1',
          role: 'primary',
        },
        {
          id: 'branch-gap-child2',
          sourceBlockId: 'gap-parent',
          targetBlockId: 'gap-child2',
          role: 'primary',
        },
      ],
    });
    const packagePath = await openPackage(env, 'Density gaps', gapDocument);
    await showPageRead();
    const gapStart = await modelRuns();
    await page.evaluate(
      ({ path, value }) => window.__noteforestTest.setPageSettingsOverride(path, value),
      {
        path: packagePath,
        value: {
          theme: { siblingGap: 40, chapterGap: 64, calloutGap: 24, pagePacking: 'stacked' },
        },
      },
    );
    await waitPageReady({ minRuns: gapStart + 1, density: 100 });

    for (const density of [0.6, 1, 1.2]) {
      await setGlobalDensity(density);
      const parent = await fragmentBox('gap-parent');
      const callout = await fragmentBox('gap-callout');
      const child1 = await fragmentBox('gap-child1');
      const child2 = await fragmentBox('gap-child2');
      const second = await fragmentBox('gap-second');
      const padding = await activePageView().evaluate((element) =>
        getComputedStyle(element).getPropertyValue('--nf-page-card-padding').trim(),
      );
      assert.ok(
        Math.abs(callout.top - (parent.top + parent.height) - 24) < 0.05,
        `callout gap stays 24 at ${Math.round(density * 100)}%`,
      );
      assert.ok(
        Math.abs(child2.top - (child1.top + child1.height) - 40) < 0.05,
        `child gap stays 40 at ${Math.round(density * 100)}%`,
      );
      assert.ok(
        Math.abs(second.top - (child2.top + child2.height) - 64) < 0.05,
        `top-level gap stays 64 at ${Math.round(density * 100)}%`,
      );
      // Density still scales the card box, which is why page counts may move.
      assert.ok(Number.parseFloat(padding) > 0, `card padding exists at ${Math.round(density * 100)}%`);
      const expectedPadding = density < 1 ? '4.8px' : density > 1 ? '9.6px' : '8px';
      assert.equal(padding, expectedPadding, 'card padding still follows density');
      if (density === 0.6 || density === 1) {
        const screenshotDir = artifactsPath('m4d1-page-density');
        await mkdir(screenshotDir, { recursive: true });
        await page.screenshot({
          path: join(screenshotDir, `page-read-gaps-${Math.round(density * 100)}.png`),
        });
      }
    }

    // The horizontal parent → right-group corridor stays 18 px at a non-default
    // child gap and at every density.
    const sideDocument = pageDocument({
      id: 'density-corridor',
      title: 'Density corridor',
      chapterTitle: 'Corridor',
      blocks: [
        textBlock('corridor-parent', 'Parent', 'A short parent block.'),
        textBlock('corridor-child', 'Child', 'A short direct child.'),
      ],
      branches: [
        {
          id: 'branch-corridor',
          sourceBlockId: 'corridor-parent',
          targetBlockId: 'corridor-child',
        },
      ],
    });
    const sidePath = await openPackage(env, 'Density corridor', sideDocument);
    await showPageRead();
    await page.evaluate(
      ({ path, value }) => window.__noteforestTest.setPageSettingsOverride(path, value),
      { path: sidePath, value: { theme: { siblingGap: 40 } } },
    );
    for (const density of [0.6, 1, 1.2]) {
      await setGlobalDensity(density);
      const parent = await fragmentBox('corridor-parent');
      const child = await fragmentBox('corridor-child');
      const corridor = child.left - (parent.left + parent.width);
      assert.ok(
        Math.abs(corridor - 18) < 0.05,
        `horizontal corridor stays 18 at ${Math.round(density * 100)}% (${corridor})`,
      );
    }
  });

  it('instant-saves the Settings slider globally and as a per-document override', async () => {
    const env = ui.isolated('m4d1-settings');
    await launch('m4d1-settings');
    const packagePath = await openPackage(env, 'density-settings', multiPageBlocksDocument(24));
    await showPageRead();
    await waitPageReady({ bodySize: '9pt', density: 100 });

    await openSettings();
    assert.equal(await densityDraftValue(), '100%');
    const sliderRange = await page.locator('[data-page-density-slider]').evaluate((element) => ({
      min: element.min,
      max: element.max,
      step: element.step,
    }));
    assert.deepEqual(sliderRange, { min: '60', max: '120', step: '5' }, 'M4e2 slider range');
    assert.equal(
      await page.locator('[data-page-scope-option="global"]').getAttribute('aria-pressed'),
      'true',
      'a document without an override starts on the global scope',
    );
    // No draft/apply model remains.
    assert.equal(await page.locator('[data-page-density-apply]').count(), 0);
    assert.equal(await page.locator('[data-page-density-cancel]').count(), 0);
    assert.equal(await page.locator('[data-settings-dirty]').count(), 0);

    const slider = page.locator('[data-page-density-slider]');
    await slider.focus();
    await slider.press('ArrowLeft');
    await slider.press('ArrowLeft');
    await slider.press('ArrowLeft');
    assert.equal(await densityDraftValue(), '85%');
    assert.equal(
      await page.locator('[data-settings-status]').getAttribute('data-settings-status'),
      'saving',
      'the footer reports the debounced write',
    );
    await waitSavedGlobal(85);
    assert.equal(
      await page.locator('[data-settings-status]').getAttribute('data-settings-status'),
      'saved',
    );
    const screenshotDir = artifactsPath('m4d1-page-density');
    await mkdir(screenshotDir, { recursive: true });
    await page.screenshot({
      path: join(screenshotDir, 'settings-page.png'),
    });
    await closeSettings();
    await waitPageReady({ bodySize: '8.25pt', density: 85 });
    assert.equal((await settings()).app.page.theme.density, 0.85);
    assert.equal(
      (await settings()).pageOverrides[packagePath],
      undefined,
      'global scope does not create a document override',
    );

    // Scope switch never writes or creates an override.
    await openSettings();
    assert.equal(await densityDraftValue(), '85%');
    await page.locator('[data-page-scope-option="document"]').click();
    assert.equal(
      await page.locator('[data-page-scope-option="document"]').getAttribute('aria-pressed'),
      'true',
    );
    assert.equal(
      (await settings()).pageOverrides[packagePath],
      undefined,
      'switching scope alone creates no override',
    );

    // Moving the slider in document scope creates one durable override.
    await page.locator('[data-page-density-slider]').focus();
    await page.locator('[data-page-density-slider]').press('ArrowLeft');
    await waitSavedOverride(packagePath, 80);
    assert.equal(await densityDraftValue(), '80%');
    assert.equal(
      await page.locator('[data-page-density-override]').count(),
      1,
      'the document layer shows the per-field override dot',
    );
    await closeSettings();
    await waitPageReady({ density: 80, bodySize: '8pt' });
    const stored = await settings();
    assert.equal(stored.app.page.theme.density, 0.85, 'global default stays 85%');
    assert.deepEqual(stored.pageOverrides[packagePath], { theme: { density: 0.8 } });
    await flushSession();
    const documentId = JSON.parse(
      await readFile(join(packagePath, 'document.json'), 'utf8'),
    ).id;
    const documentSettings = JSON.parse(
      await readFile(join(env.NOTEFOREST_APP_SUPPORT, 'document-settings.json'), 'utf8'),
    );
    assert.deepEqual(
      documentSettings.entries.find((entry) => entry.documentId === documentId)?.page,
      { theme: { density: 0.8 } },
      'the document override is durable outside the session',
    );
    const session = JSON.parse(
      await readFile(join(env.NOTEFOREST_APP_SUPPORT, 'shell-session.json'), 'utf8'),
    );
    assert.equal(
      session.tabs.find((tab) => tab.packagePath === packagePath)?.pageSettingsOverride,
      undefined,
      'the session no longer carries settings overrides',
    );

    // A document value equal to global auto-removes the override.
    await openSettings();
    assert.equal(
      await page.locator('[data-page-scope-option="document"]').getAttribute('aria-pressed'),
      'true',
    );
    const equalSlider = page.locator('[data-page-density-slider]');
    await equalSlider.focus();
    await equalSlider.press('ArrowRight');
    assert.equal(await densityDraftValue(), '85%');
    await page.waitForFunction(
      (path) => {
        const state = window.__noteforestTest.settings();
        return (
          state.pageOverrides[path] === undefined && state.saveState.status === 'saved'
        );
      },
      packagePath,
      { timeout: 15000 },
    );
    assert.equal(
      await page.locator('[data-page-density-override]').count(),
      0,
      'an equal-to-global value drops the override dot',
    );
    await closeSettings();
    await waitPageReady({ density: 85, bodySize: '8.25pt' });

    // "Use global" clears an override without touching the global layer.
    await openSettings();
    await page.locator('[data-page-scope-option="document"]').click();
    const useGlobalSlider = page.locator('[data-page-density-slider]');
    await useGlobalSlider.focus();
    await useGlobalSlider.press('ArrowLeft');
    await waitSavedOverride(packagePath, 80);
    await page.locator('[data-page-density-use-global]').click();
    await page.waitForFunction(
      (path) => {
        const state = window.__noteforestTest.settings();
        return (
          state.pageOverrides[path] === undefined && state.saveState.status === 'saved'
        );
      },
      packagePath,
      { timeout: 15000 },
    );
    assert.equal(await densityDraftValue(), '85%', 'Use global returns to the global value');
    await closeSettings();
    await waitPageReady({ density: 85, bodySize: '8.25pt' });
    assert.equal((await settings()).app.page.theme.density, 0.85);

    // Reset writes 100% immediately in global scope.
    await openSettings();
    await page.locator('[data-page-scope-option="global"]').click();
    await page.locator('[data-page-density-reset]').click();
    await waitSavedGlobal(100);
    await closeSettings();
    await waitPageReady({ density: 100 });
    assert.equal((await settings()).app.page.theme.density, 1);

    const onDisk = JSON.parse(
      await readFile(join(packagePath, 'document.json'), 'utf8'),
    );
    assert.equal(onDisk.pageSetup, undefined);
    assert.equal(onDisk.theme, undefined);
  });

  it('records real-DOM page count and whitespace at every density step', async () => {
    const env = ui.isolated('m4d1-lab');
    await launch('m4d1-lab');
    const rows = [];

    const scaleDocument = JSON.parse(
      await readFile(join(FIXTURES, 'scale-300.json'), 'utf8'),
    );
    await openPackage(env, 'scale-300', scaleDocument, {
      imgForest: join(FIXTURES, 'assets/forest.png'),
      imgWide: join(FIXTURES, 'assets/wide.png'),
      imgChart: join(FIXTURES, 'assets/chart.png'),
    });
    await showPageRead();
    rows.push(...(await densityRows('scale-300')));

    for (const [name, source] of [
      ['showcase', SHOWCASE_PACKAGE],
      ['stress', STRESS_PACKAGE],
    ]) {
      const copied = await copyPackage(env, name, source);
      if (copied === null) continue;
      await showPageRead();
      rows.push(...(await densityRows(name)));
    }

    console.log(`\n${formatRows(rows)}`);

    for (const label of new Set(rows.map((row) => row.label))) {
      const fixtureRows = rows.filter((row) => row.label === label);
      const lowest = fixtureRows.find((row) => row.density === 60);
      const dense = fixtureRows.find((row) => row.density === 80);
      const high = fixtureRows.find((row) => row.density === 120);
      assert.ok(lowest !== undefined && dense !== undefined && high !== undefined);
      assert.ok(lowest.pages <= high.pages, `${label}: 60% pages <= 120% pages`);
      assert.ok(
        Number.parseFloat(lowest.body) >= 7,
        `${label}: body never below 7 pt (${lowest.body})`,
      );
      assert.equal(lowest.body, '7pt', `${label}: 60% reaches the floor`);
      assert.equal(dense.body, '8pt', `${label}: 80% keeps the 8 pt evidence`);
      assert.ok(
        Number.parseFloat(lowest.cardPadding) < Number.parseFloat(high.cardPadding),
        `${label}: card padding shrinks with density`,
      );
    }
    // Every measured page exposes the same real density it rendered with.
    for (const row of rows) {
      assert.ok(row.whitespace !== null && row.whitespace >= 0 && row.whitespace <= 1);
    }
  });
});
}

{
// --- r6-continuous-settings.test.mjs ---
const tempRoot = artifactsPath('r6-continuous-temp');
const screenshotDir = artifactsPath('r6-continuous');
const ui = createUiSession({ tempRoot });
const h = ui.harness;
let page;

const DEFAULTS = {
  spacing: { chapterGap: 28, siblingGap: 24, childRowGap: 16 },
  arrows: { width: 1.25, activeWidth: 1.75, mutedWidth: 1, size: 6 },
  widths: { canvasMax: 3200, topLevelMax: 480, childMax: 420 },
};

async function launch(name, env) {
  page = await ui.launch({ ...(env ?? ui.isolated(name)), NOTEFOREST_E2E_HIDDEN: '1' });
  await h.setWindowSize(1440, 900);
}

async function appSettings() {
  return page.evaluate(() => window.__noteforestTest.settings());
}

async function openSettings() {
  await page.waitForSelector('[data-settings-dialog="true"]', { state: 'detached' });
  await page.keyboard.press('Meta+,');
  await page.waitForSelector('[data-settings-dialog="true"]');
  await page.locator('[data-settings-nav="continuous"]').click();
  await page.waitForSelector('[data-continuous-page-description="true"]');
}

async function closeSettings() {
  await page.getByRole('button', { name: 'Done' }).click();
  await page.waitForSelector('[data-settings-dialog="true"]', { state: 'detached' });
}

async function setSlider(attribute, value) {
  const slider = page.locator(`[data-continuous-slider="${attribute}"]`);
  await slider.evaluate((element, next) => {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )?.set;
    setter?.call(element, String(next));
    element.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
}

async function waitForSaved() {
  await page.waitForFunction(
    () =>
      document.querySelector('[data-settings-status]')?.getAttribute('data-settings-status') ===
      'saved',
    undefined,
    { timeout: 15000 },
  );
}

async function styleOf(selector, property) {
  return page.locator(selector).first().evaluate((element, name) => {
    return getComputedStyle(element).getPropertyValue(name).trim();
  }, property);
}

async function openPackage(env, name, document) {  const packagePath = await writePagePackage(env.NOTEFOREST_LIBRARY, name, document);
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

function canvasDocument() {
  return pageDocument({
    id: 'r6-canvas',
    title: 'R6 canvas',
    chapterTitle: 'Canvas chapter',
    blocks: [
      textBlock('root', 'Root', 'A top-level sample note.'),
      textBlock('child', 'Child', 'A direct child with its own note.'),
    ],
    branches: [
      {
        id: 'branch-child',
        sourceBlockId: 'root',
        targetBlockId: 'child',
        role: 'primary',
      },
    ],
  });
}

describe('R6 Continuous settings', () => {
  before(async () => {
    await rm(tempRoot, { recursive: true, force: true });
    await mkdir(tempRoot, { recursive: true });
    await mkdir(screenshotDir, { recursive: true });
  });

  afterEach(async () => {
    await h.quit();
  });

  after(async () => {
    assert.deepEqual(h.pageErrors, [], `renderer errors: ${h.pageErrors.join('; ')}`);
  });

  it('works with no document: global controls, live preview, reset, no zoom control', async () => {
    const env = ui.isolated('r6-no-document');
    await launch('r6-no-document', env);
    await openSettings();

    assert.equal(await page.locator('[data-continuous-no-document]').count(), 0);
    assert.equal(await page.locator('[data-continuous-zoom-slider]').count(), 0);
    for (const field of ['chapterGap', 'siblingGap', 'childRowGap']) {
      assert.equal(
        await page.locator(`[data-continuous-slider="${field}"]`).isEnabled(),
        true,
        `${field} works without a document`,
      );
    }
    assert.equal(await page.locator('[data-continuous-preview="true"]').count(), 1);
    assert.equal(
      await page.locator('[data-continuous-preview="true"]').getAttribute('aria-label'),
      'Continuous preview',
    );
    await page.screenshot({ path: join(screenshotDir, 'settings-default-no-document.png') });

    // Light theme: the preview follows Appearance, not a preview-only palette.
    await page.locator('[data-settings-nav="appearance"]').click();
    await page.locator('[data-appearance-theme-option="light"]').click();
    await page.waitForFunction(
      () => document.documentElement.getAttribute('data-theme') === 'light',
      undefined,
      { timeout: 10000 },
    );
    await page.locator('[data-settings-nav="continuous"]').click();
    await page.screenshot({ path: join(screenshotDir, 'settings-default-light.png') });
    await page.locator('[data-settings-nav="appearance"]').click();
    await page.locator('[data-appearance-theme-option="dark"]').click();
    await page.locator('[data-settings-nav="continuous"]').click();

    // A slider edit updates the preview immediately and writes after the
    // debounce, with the real footer status.
    const childBefore = await page.locator('[data-preview-card="child"]').first().evaluate(
      (element) => element.getBoundingClientRect().left,
    );
    const root = await page.locator('[data-preview-card="root"]').evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return { left: rect.left, width: rect.width };
    });
    await setSlider('siblingGap', 36);
    await page.waitForFunction(
      () =>
        document.querySelector('[data-settings-status]')?.getAttribute('data-settings-status') ===
        'saving',
      undefined,
      { timeout: 5000 },
    );
    await waitForSaved();
    await waitUntil(async () => (await appSettings()).app.continuous.spacing.siblingGap === 36);
    const childAfter = await page.locator('[data-preview-card="child"]').first().evaluate(
      (element) => element.getBoundingClientRect().left,
    );
    assert.ok(childAfter > childBefore, 'the preview follows the sibling gap');

    // Advanced is a real disclosure with the width caps.
    await page.locator('[data-continuous-advanced="true"] summary').click();
    assert.equal(await page.locator('[data-continuous-slider="canvasMax"]').isVisible(), true);
    await page.waitForSelector('[data-continuous-width-help="true"]');
    await page.screenshot({ path: join(screenshotDir, 'settings-advanced-changed.png') });
    await page.locator('[data-continuous-preview="true"]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(screenshotDir, 'settings-preview-changed.png') });

    // Reset is explicit and confirmed only when a value changed.
    await page.locator('[data-continuous-reset="true"]').click();
    await page.locator('[data-continuous-reset-confirm="true"]').click();
    await waitUntil(
      async () =>
        JSON.stringify((await appSettings()).app.continuous) === JSON.stringify(DEFAULTS),
    );
    await waitForSaved();
    assert.equal(
      await page.locator('[data-continuous-reset="true"]').isDisabled(),
      true,
      'Reset is disabled at the defaults',
    );
    assert.equal(root.width > 0, true);
    await closeSettings();
  });

  it('applies every Continuous value to the canvas without changing Page output', async () => {
    const env = ui.isolated('r6-canvas');
    await launch('r6-canvas', env);
    await openPackage(env, 'r6-canvas', canvasDocument());
    await page.waitForSelector('.nf-editor[data-active="true"] .nf-chapter');

    assert.equal(await styleOf('.nf-chapter', 'margin-bottom'), '28px');
    assert.equal(await styleOf('.nf-branch-children', 'margin-left'), '24px');
    assert.equal(await styleOf('.nf-canvas', 'max-width'), '3200px');
    const arrowBefore = await page
      .locator('.nf-edge-arrow')
      .first()
      .getAttribute('d');

    await openSettings();
    await setSlider('chapterGap', 40);
    await setSlider('siblingGap', 30);
    await setSlider('childRowGap', 20);
    await setSlider('width', 2);
    await setSlider('activeWidth', 2.5);
    await setSlider('mutedWidth', 1.5);
    await setSlider('size', 10);
    await page.locator('[data-continuous-advanced="true"] summary').click();
    await setSlider('canvasMax', 4000);
    await setSlider('topLevelMax', 600);
    await setSlider('childMax', 500);
    await page.waitForFunction(
      () =>
        document.querySelector('[data-settings-status]')?.getAttribute('data-settings-status') ===
        'saved',
      undefined,
      { timeout: 15000 },
    );
    await waitUntil(async () => {
      const settings = await appSettings();
      return settings.app.continuous.spacing.chapterGap === 40 &&
        settings.app.continuous.widths.canvasMax === 4000;
    });
    await closeSettings();

    await page.waitForFunction(
      () => getComputedStyle(document.querySelector('.nf-chapter')).marginBottom === '40px',
      undefined,
      { timeout: 10000 },
    );
    assert.equal(await styleOf('.nf-branch-children', 'margin-left'), '30px');
    assert.equal(await styleOf('.nf-canvas', 'max-width'), '4000px');
    assert.equal(
      await page
        .locator('.nf-block-body[data-top-level="true"]')
        .first()
        .evaluate((element) => getComputedStyle(element).maxWidth),
      '600px',
    );
    const arrowAfter = await page.locator('.nf-edge-arrow').first().getAttribute('d');
    assert.notEqual(arrowAfter, arrowBefore, 'the fixed arrowhead size changed');
    assert.equal(
      await styleOf('.nf-continuous-surface', '--nf-edge-width'),
      '2',
      'the Continuous surface carries the resolved edge width',
    );

    // The Continuous overrides are scoped to the Continuous surface: the root
    // fallbacks (and therefore Page/PDF) still read the product defaults.
    const rootValues = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      return {
        childGap: style.getPropertyValue('--nf-child-gap').trim(),
        canvasMax: style.getPropertyValue('--nf-canvas-max').trim(),
        edgeWidth: style.getPropertyValue('--nf-edge-width').trim(),
      };
    });
    assert.deepEqual(rootValues, {
      childGap: '24px',
      canvasMax: '3200px',
      edgeWidth: '1.25',
    });
    await page.screenshot({ path: join(screenshotDir, 'canvas-changed.png') });

    // Settings persisted the v5 continuous namespace.
    const stored = JSON.parse(
      await readFile(join(env.NOTEFOREST_APP_SUPPORT, 'settings.json'), 'utf8'),
    );
    assert.equal(stored.settingsVersion, 5);
    assert.deepEqual(stored.continuous, {
      spacing: { chapterGap: 40, siblingGap: 30, childRowGap: 20 },
      arrows: { width: 2, activeWidth: 2.5, mutedWidth: 1.5, size: 10 },
      widths: { canvasMax: 4000, topLevelMax: 600, childMax: 500 },
    });
  });
});
}
