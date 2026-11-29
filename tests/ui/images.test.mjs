import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { artifactsPath, root, killTestAppsUnder } from '../support/harness.mjs';
import { createUiSession } from '../support/ui-session.mjs';
import { addTopLevelBlock } from '../support/fixtures.mjs';
import { createHash } from 'node:crypto';
import { imageBlock, pageDocument, writePagePackage } from '../support/page-fixtures.mjs';

{
// --- m3c3b1-image.test.mjs ---
const tempRoot = artifactsPath('m3c3b1-ui');
const screenshotDir = artifactsPath('m3c3b1');
const imageFixture = resolve(root, 'fixtures/assets/forest.png');
const ui = createUiSession({ tempRoot });
const h = ui.harness;
let page;

async function launch(overrides = {}) {
  page = await ui.launch({ NOTEFOREST_E2E_HIDDEN: '0', ...overrides });
}

/** Replace the guarded native picker with a deterministic file selection. */
async function mockImagePicker(filePath) {
  await h.app.evaluate(({ dialog }, selectedPath) => {
    globalThis.__nfImagePickerCalls = [];
    dialog.showOpenDialog = async (_window, options) => {
      globalThis.__nfImagePickerCalls.push(options);
      return { canceled: false, filePaths: [selectedPath] };
    };
  }, filePath);
}

async function imageMetrics(blockId) {
  return page.evaluate((id) => {
    const scope = document.querySelector('.nf-editor[data-active="true"]');
    const card = scope?.querySelector(`[data-block-card="${id}"]`);
    const image = card?.querySelector('.nf-image-el');
    const prose = card?.querySelector('.nf-block-prose');
    if (image === null || image === undefined || prose === null || prose === undefined) {
      return null;
    }
    const imageRect = image.getBoundingClientRect();
    const proseRect = prose.getBoundingClientRect();
    return {
      imageWidth: imageRect.width,
      imageHeight: imageRect.height,
      proseWidth: proseRect.width,
      naturalWidth: image.naturalWidth,
      naturalHeight: image.naturalHeight,
      complete: image.complete,
    };
  }, blockId);
}

describe('NoteForest M3c3b1 image pipeline', () => {
  before(async () => {
    await rm(tempRoot, { recursive: true, force: true });
    await rm(screenshotDir, { recursive: true, force: true });
    await mkdir(tempRoot, { recursive: true });
    await mkdir(screenshotDir, { recursive: true });
  });

  afterEach(async () => {
    await h.quit();
  });

  after(async () => {
    assert.deepEqual(h.pageErrors, [], `renderer errors: ${h.pageErrors.join('; ')}`);
  });

  it('inserts, renders, persists, and reloads an image; missing assets show a placeholder', async () => {
    const env = ui.isolated('image');
    await launch(env);
    await h.setWindowSize(1440, 900);
    await ui.seedDemo();
    await mockImagePicker(imageFixture);

    const blockId = 'm3c3b1-image';
    await addTopLevelBlock(ui, blockId, {
      type: 'doc',
      children: [{ type: 'paragraph' }],
    });

    await ui.openBlockMenuFromGutter(blockId);
    await ui.chooseMenuItem('Insert image…');
    await page.waitForSelector(`[data-block-card="${blockId}"] [data-image-node]`, {
      timeout: 10000,
    });
    await h.waitSaved();

    const calls = await h.app.evaluate(() => globalThis.__nfImagePickerCalls ?? []);
    assert.equal(calls.length, 1, 'the native picker was invoked once');
    assert.equal(calls[0].properties.includes('openFile'), true, 'open-file picker');

    const canonical = await ui.structure();
    const assets = await page.evaluate(() => window.__noteforestTest.assets());
    const imageBlock = canonical.blocks[blockId];
    assert.ok(imageBlock, 'image block survives');
    assert.equal(imageBlock.content.children.length, 1, 'an empty block becomes the image');
    const imageNode = imageBlock.content.children[0];
    assert.equal(imageNode.type, 'image');
    assert.match(imageNode.attrs.assetId, /^[0-9a-f]{64}$/);
    assert.equal(imageNode.attrs.alt, 'forest');
    assert.equal(imageNode.attrs.src, undefined, 'canonical node has no display path');

    const asset = assets[imageNode.attrs.assetId];
    assert.ok(asset, 'the asset record is canonical');
    assert.equal(asset.path, `assets/${imageNode.attrs.assetId}`);
    assert.equal(asset.mime, 'image/png');
    assert.equal(asset.originalName, 'forest.png');
    assert.equal(asset.width, 640, 'native-picker import stores intrinsic width');
    assert.equal(asset.height, 360, 'native-picker import stores intrinsic height');
    assert.equal(imageNode.attrs.width, 640);
    assert.equal(imageNode.attrs.height, 360);
    assert.equal(Object.keys(assets).length, 1);

    const packagePath = (await h.state()).activeTab;
    const assetPath = resolve(packagePath, 'assets', imageNode.attrs.assetId);
    const stored = await stat(assetPath);
    assert.equal(stored.size, asset.bytes, 'asset bytes are in the package');
    assert.deepEqual(await readFile(assetPath), await readFile(imageFixture), 'exact bytes copied');
    const onDisk = JSON.parse(await readFile(resolve(packagePath, 'document.json'), 'utf8'));
    assert.equal(
      onDisk.blocks[blockId].content.children[0].attrs.src,
      undefined,
      'the saved document stores no display path',
    );

    await page.waitForFunction(
      (id) => {
        const image = document.querySelector(
          `.nf-editor[data-active="true"] [data-block-card="${id}"] .nf-image-el`,
        );
        return image !== null && image.complete && image.naturalWidth > 0;
      },
      blockId,
      { timeout: 10000 },
    );
    const metrics = await imageMetrics(blockId);
    assert.ok(metrics !== null);
    assert.ok(
      Math.abs(metrics.imageWidth - metrics.proseWidth) <= 1.5,
      `image fills the block width (${metrics.imageWidth} vs ${metrics.proseWidth})`,
    );
    const renderedAspect = metrics.imageWidth / metrics.imageHeight;
    const intrinsicAspect = metrics.naturalWidth / metrics.naturalHeight;
    assert.ok(
      Math.abs(renderedAspect - intrinsicAspect) < 0.02,
      `intrinsic aspect ratio is preserved (${renderedAspect} vs ${intrinsicAspect})`,
    );

    // Alt text is editable from the block menu and stays canonical.
    await ui.openBlockMenuFromGutter(blockId);
    await ui.chooseMenuItem('Edit image alt text…');
    await page.locator('.nf-dialog').getByRole('textbox', { name: 'Alt text' }).fill(
      'Forest plot of residuals',
    );
    await page.locator('.nf-dialog').getByRole('button', { name: 'Save', exact: true }).click();
    await h.waitSaved();
    const afterAlt = await ui.structure();
    assert.equal(
      afterAlt.blocks[blockId].content.children[0].attrs.alt,
      'Forest plot of residuals',
    );
    assert.equal(afterAlt.blocks[blockId].content.children[0].attrs.src, undefined);

    await page
      .locator(`[data-block-card="${blockId}"]`)
      .evaluate((element) => element.scrollIntoView({ block: 'center' }));
    await h.screenshot(resolve(screenshotDir, 'image-inserted-1440x900.png'), {
      width: 1440,
      height: 900,
    });

    // A missing canonical asset is a labeled placeholder, never a crash.
    const missingId = 'f'.repeat(64);
    const missingBlockId = 'm3c3b1-missing';
    await addTopLevelBlock(ui, missingBlockId, {
      type: 'doc',
      children: [
        {
          type: 'image',
          attrs: { assetId: missingId, alt: 'Missing forest plot' },
        },
      ],
    });
    await page.waitForSelector(
      `[data-block-card="${missingBlockId}"] [data-image-missing="true"]`,
      { timeout: 10000 },
    );
    const missingText = await page
      .locator(`[data-block-card="${missingBlockId}"] [data-image-missing="true"]`)
      .innerText();
    assert.match(missingText, /Image not found/);
    assert.match(missingText, /Missing forest plot/);
    const missingAssets = await page.evaluate(() => window.__noteforestTest.assets());
    assert.equal(missingAssets[missingId], undefined);
    await h.waitSaved();
    await h.screenshot(resolve(screenshotDir, 'image-missing-1440x900.png'), {
      width: 1440,
      height: 900,
    });

    // Full save/reload through the package on disk.
    await h.quit();
    await launch(env);
    await page.waitForSelector('.nf-editor[data-active="true"] [data-block-card]', {
      timeout: 20000,
    });
    await page.waitForFunction(
      (id) => {
        const image = document.querySelector(
          `.nf-editor[data-active="true"] [data-block-card="${id}"] .nf-image-el`,
        );
        return image !== null && image.complete && image.naturalWidth > 0;
      },
      blockId,
      { timeout: 10000 },
    );
    assert.equal(
      await page.locator(`[data-block-card="${blockId}"] [data-image-node]`).count(),
      1,
      'the image is present after reload',
    );
    assert.equal(
      await page
        .locator(`[data-block-card="${missingBlockId}"] [data-image-missing="true"]`)
        .count(),
      1,
      'the missing-asset placeholder is present after reload',
    );
    const reloaded = await ui.structure();
    assert.equal(reloaded.blocks[blockId].content.children[0].attrs.assetId, imageNode.attrs.assetId);
    await h.waitSaved();
    await page
      .locator(`[data-block-card="${blockId}"]`)
      .evaluate((element) => element.scrollIntoView({ block: 'center' }));
    await h.screenshot(resolve(screenshotDir, 'image-reloaded-1440x900.png'), {
      width: 1440,
      height: 900,
    });
  });

  it('imports a dropped image through the paste/drop path without a native dialog', async () => {
    const env = ui.isolated('image-drop');
    await launch(env);
    await h.setWindowSize(1440, 900);
    await ui.seedDemo();

    const blockId = 'm3c3b1-drop';
    await addTopLevelBlock(ui, blockId, {
      type: 'doc',
      children: [{ type: 'paragraph' }],
    });
    // Continuous mounts only one editor, on the active block. The new block is
    // empty, so activate it through its static paragraph before dispatching a
    // real drop at the editor (`.nf-prosemirror` is only a tree wrapper).
    await page
      .locator(`[data-block-card="${blockId}"] .nf-block-prose p`)
      .first()
      .evaluate((element) => element.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await page.waitForSelector(
      `[data-block-card="${blockId}"] .nf-single-block-prosemirror`,
      { timeout: 10000 },
    );
    const bytes = Array.from(await readFile(imageFixture));
    const result = await page.evaluate(
      ({ blockId: id, imageBytes }) => {
        const card = document.querySelector(`[data-block-card="${id}"]`);
        if (card === null) throw new Error('drop target block is missing');
        card.scrollIntoView({ block: 'center' });
        const rect = card.getBoundingClientRect();
        const file = new File([new Uint8Array(imageBytes)], 'forest.png', {
          type: 'image/png',
        });
        const data = new DataTransfer();
        data.items.add(file);
        const editor = card.querySelector('.nf-single-block-prosemirror');
        if (editor === null) throw new Error('active block editor is missing');
        const event = new DragEvent('drop', {
          bubbles: true,
          cancelable: true,
          dataTransfer: data,
          clientX: rect.left + rect.width / 2,
          clientY: rect.top + rect.height / 2,
        });
        editor.dispatchEvent(event);
        return { defaultPrevented: event.defaultPrevented };
      },
      { blockId, imageBytes: bytes },
    );
    assert.equal(result.defaultPrevented, true, 'the drop is handled, not left to the browser');
    await page.waitForSelector(`[data-block-card="${blockId}"] [data-image-node]`, {
      timeout: 10000,
    });
    await h.waitSaved();

    const canonical = await ui.structure();
    const children = canonical.blocks[blockId].content.children;
    assert.equal(children.length, 1);
    assert.equal(children[0].type, 'image');
    assert.match(children[0].attrs.assetId, /^[0-9a-f]{64}$/);
    assert.equal(children[0].attrs.width, 640);
    assert.equal(children[0].attrs.height, 360);
    const assets = await page.evaluate(() => window.__noteforestTest.assets());
    assert.equal(Object.keys(assets).length, 1);
    assert.equal(assets[children[0].attrs.assetId].mime, 'image/png');
  });
});
}

{
// --- m3c3b3-image-integrity.test.mjs ---
const tempRoot = artifactsPath('m3c3b3-ui');
const screenshotDir = artifactsPath('m3c3b3');
const forestFixture = resolve(root, 'fixtures/assets/forest.png');
const chartFixture = resolve(root, 'fixtures/assets/chart.png');
const ui = createUiSession({ tempRoot });
const h = ui.harness;
let page;

async function launch(overrides = {}) {
  page = await ui.launch({ NOTEFOREST_E2E_HIDDEN: '0', ...overrides });
}

async function mockImagePicker(filePath) {
  await h.app.evaluate(({ dialog }, selectedPath) => {
    globalThis.__nfImagePickerCalls = [];
    dialog.showOpenDialog = async (_window, options) => {
      globalThis.__nfImagePickerCalls.push(options);
      return { canceled: false, filePaths: [selectedPath] };
    };
  }, filePath);
}

async function addImageBlock(blockId) {
  await addTopLevelBlock(ui, blockId, {
    type: 'doc',
    children: [{ type: 'paragraph' }],
  });
  await ui.openBlockMenuFromGutter(blockId);
  await ui.chooseMenuItem('Insert image…');
  await page.waitForSelector(`[data-block-card="${blockId}"] [data-image-node]`, {
    timeout: 10000,
  });
  await page.waitForFunction(
    (id) => {
      const image = document.querySelector(
        `.nf-editor[data-active="true"] [data-block-card="${id}"] .nf-image-el`,
      );
      return image !== null && image.complete && image.naturalWidth > 0;
    },
    blockId,
    { timeout: 10000 },
  );
  await h.waitSaved();
}

function imageBlock(structure, blockId) {
  const node = structure.blocks[blockId]?.content?.children?.find(
    (child) => child.type === 'image',
  );
  assert.ok(node, `block ${blockId} contains an image`);
  return node;
}

function imageAnchors(structure, blockId) {
  return Object.values(structure.anchors).filter(
    (anchor) => anchor.blockId === blockId && anchor.kind === 'image',
  );
}

async function startAuthoring(blockId, label) {
  await ui.openBlockMenuFromGutter(blockId);
  await ui.chooseMenuItem(label);
  await page.waitForSelector(`[data-block-card="${blockId}"] [data-image-draw-layer]`, {
    timeout: 10000,
  });
}

async function frameBox(blockId) {
  const frame = page.locator(`[data-block-card="${blockId}"] .nf-image-frame`);
  await frame.evaluate((element) => element.scrollIntoView({ block: 'center' }));
  const box = await frame.boundingBox();
  assert.ok(box !== null, 'image frame is measurable');
  return box;
}

async function dragOnImage(blockId, from, to) {
  const box = await frameBox(blockId);
  await page.mouse.move(box.x + box.width * from.x, box.y + box.height * from.y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * to.x, box.y + box.height * to.y, { steps: 6 });
  await page.mouse.up();
}

async function commitPending(blockId, kind) {
  const button = page.locator(
    `[data-block-card="${blockId}"] [data-image-authoring-action="branch"][data-image-authoring-kind="${kind}"]`,
  );
  await button.waitFor({ state: 'visible', timeout: 10000 });
  await button.click();
}

async function waitForImageAnchorCount(blockId, count) {
  await page.waitForFunction(
    ({ blockId: id, expected }) => {
      const structure = window.__noteforestTest.structure();
      const anchors = Object.values(structure.anchors).filter(
        (anchor) => anchor.blockId === id && anchor.kind === 'image',
      );
      return anchors.length === expected;
    },
    { blockId, expected: count },
    { timeout: 10000 },
  );
}

/**
 * S4-2: a missing/changed asset has no draw layer, so both menu surfaces must
 * disable Add region/point and name the reason. The block menu and the
 * placeholder's own inline menu share the same gate.
 */
async function assertImageAuthoringDisabled(blockId, reason, screenshotName) {
  // The inline image menu is node-view chrome: it exists only on the active
  // block. A reload leaves no active editor, so activate the image first.
  const card = page.locator(`[data-block-card="${blockId}"]`);
  if ((await card.locator('.nf-single-block-prosemirror').count()) === 0) {
    await card.scrollIntoViewIfNeeded();
    await card.locator('.nf-block-prose [data-image-missing="true"]').first().click();
    await page.waitForSelector(
      `[data-block-card="${blockId}"] .nf-single-block-prosemirror`,
      { timeout: 10000 },
    );
  }
  const assertMenu = async () => {
    const insertSubmenu = page.getByRole('menuitem', { name: 'Insert' });
    if ((await insertSubmenu.count()) > 0) {
      await insertSubmenu.hover();
    }
    const region = page.getByRole('menuitem', { name: /Add image region…/ });
    const point = page.getByRole('menuitem', { name: /Add image point…/ });
    assert.equal(await region.getAttribute('aria-disabled'), 'true', 'region action disabled');
    assert.equal(await point.getAttribute('aria-disabled'), 'true', 'point action disabled');
    assert.match((await region.textContent()) ?? '', reason);
    assert.match((await point.textContent()) ?? '', reason);
    // Repair actions stay available where they are safe.
    assert.equal(
      await page
        .getByRole('menuitem', { name: /Replace image…/ })
        .getAttribute('aria-disabled'),
      null,
      'replace stays enabled for a broken image',
    );
    assert.equal(
      await page
        .getByRole('menuitem', { name: /Edit image alt text…/ })
        .getAttribute('aria-disabled'),
      null,
      'alt editing stays enabled for a broken image',
    );
    // A synthetic activation on a disabled entry must not start authoring and
    // must not close the menu (React Aria ignores the disabled item).
    await region.dispatchEvent('click');
    assert.ok((await page.locator('.nf-menu').count()) >= 1, 'the disabled entry is inert');
    while ((await page.locator('.nf-menu').count()) > 0) {
      await page.keyboard.press('Escape');
    }
  };

  await ui.openBlockMenuFromGutter(blockId);
  await assertMenu();

  const inlineMenu = page.locator(
    `[data-block-card="${blockId}"] [data-image-action="menu"]`,
  );
  assert.equal(await inlineMenu.count(), 1, 'the broken image keeps an inline actions menu');
  await inlineMenu.click();
  await assertMenu();
  assert.equal(
    await page.locator(`[data-block-card="${blockId}"] [data-image-draw-layer]`).count(),
    0,
    'no authoring surface started',
  );

  // Screenshot evidence for the inline menu while it is open.
  await inlineMenu.click();
  await page.locator('.nf-menu').waitFor();
  await h.screenshot(resolve(screenshotDir, screenshotName), {
    width: 1440,
    height: 900,
  });
  await page.keyboard.press('Escape');
  await page.locator('.nf-menu').waitFor({ state: 'detached' });
}

/** Insert the picker image and author one region branch. */
async function insertImageWithRegion(blockId) {
  await mockImagePicker(forestFixture);
  await addImageBlock(blockId);
  const structure = await ui.structure();
  const assetId = imageBlock(structure, blockId).attrs.assetId;

  await startAuthoring(blockId, 'Add image region…');
  await dragOnImage(blockId, { x: 0.14, y: 0.18 }, { x: 0.48, y: 0.54 });
  await page.waitForSelector(`[data-block-card="${blockId}"] [data-image-pending="region"]`);
  await commitPending(blockId, 'region');
  await waitForImageAnchorCount(blockId, 1);
  await ui.waitForCallouts(blockId, 1);
  await h.waitSaved();

  const withAnchor = await ui.structure();
  const anchor = imageAnchors(withAnchor, blockId)[0];
  assert.ok(anchor);
  const branch = Object.values(withAnchor.branches).find(
    (candidate) => candidate.source.anchorId === anchor.id,
  );
  assert.ok(branch);
  const image = imageBlock(withAnchor, blockId);
  return {
    assetId,
    anchor,
    branch,
    node: image,
    targetBlockId: branch.targetBlockId,
  };
}

/** The package path of the active document. */
async function activePackagePath() {
  const state = await h.state();
  assert.ok(state.activeTab);
  return state.activeTab;
}

describe('NoteForest M3c3b3 image integrity and legacy sources', () => {
  before(async () => {
    await rm(tempRoot, { recursive: true, force: true });
    await rm(screenshotDir, { recursive: true, force: true });
    await mkdir(tempRoot, { recursive: true });
    await mkdir(screenshotDir, { recursive: true });
  });

  afterEach(async () => {
    await h.quit();
  });

  after(async () => {
    assert.deepEqual(h.pageErrors, [], `renderer errors: ${h.pageErrors.join('; ')}`);
  });

  it('treats a missing asset file as asset-missing with placeholder, health warning, and kept branch/target/alt', async () => {
    const env = ui.isolated('image-file-missing');
    await launch(env);
    await h.setWindowSize(1440, 900);
    await ui.seedDemo();
    const blockId = 'm3c3b3-missing-file';
    const { assetId, anchor, branch, node, targetBlockId } = await insertImageWithRegion(blockId);
    const packagePath = await activePackagePath();
    const assetPath = resolve(packagePath, 'assets', assetId);
    assert.match(assetId, /^[0-9a-f]{64}$/);
    await h.waitSaved();

    await h.quit();
    await unlink(assetPath);
    await launch(env);
    await page.waitForSelector(
      `[data-block-card="${blockId}"] [data-image-missing="true"]`,
      { timeout: 20000 },
    );

    const placeholder = page.locator(
      `[data-block-card="${blockId}"] [data-image-missing="true"]`,
    );
    assert.equal(await placeholder.getAttribute('data-image-integrity'), 'asset-missing');
    assert.match(await placeholder.innerText(), /Image not found/);
    assert.match(await placeholder.innerText(), new RegExp(node.attrs.alt));
    assert.equal(
      await page.locator(`[data-block-card="${blockId}"] .nf-image-el`).count(),
      0,
      'no <img> is rendered for a missing file',
    );
    assert.deepEqual(await page.evaluate(() => window.__noteforestTest.assetAvailability()), {
      [assetId]: 'asset-missing',
    });

    // S4-2: both menu surfaces disable region/point authoring with the reason.
    await assertImageAuthoringDisabled(
      blockId,
      /image file missing/,
      'image-file-missing-actions-1440x900.png',
    );

    await ui.waitForHealthChip(1, 0);
    await ui.openHealthFromChip();
    await page.waitForSelector(
      `[data-health-dialog="true"][data-health-row="anchor:${anchor.id}"]`,
    );
    assert.equal(
      await page
        .locator('[data-health-dialog="true"] [data-health-reason="asset-missing"]')
        .count(),
      1,
    );
    await h.screenshot(resolve(screenshotDir, 'image-file-missing-health-1440x900.png'), {
      width: 1440,
      height: 900,
    });
    await page.locator('[data-health-dialog="true"] [data-health-close="true"]').last().click();

    // The branch, target, alt, anchor selector, and asset record all survive.
    const after = await ui.structure();
    assert.equal(after.anchors[anchor.id]?.selector.assetId, assetId);
    assert.equal(after.branches[branch.id]?.targetBlockId, targetBlockId);
    assert.ok(after.blocks[targetBlockId], 'the branch target still exists');
    const afterImage = imageBlock(after, blockId);
    assert.equal(afterImage.attrs.assetId, assetId);
    assert.equal(afterImage.attrs.alt, node.attrs.alt);
    const assets = await page.evaluate(() => window.__noteforestTest.assets());
    assert.ok(assets[assetId], 'the canonical asset record is kept');

    // The editor warning path mirrors the health sheet.
    const warning = page.locator(`[data-anchor-warning="${anchor.id}"]`);
    await warning.waitFor({ state: 'visible' });
    assert.match(await warning.innerText(), /Lost anchor/);
    await page
      .locator(`[data-block-card="${blockId}"]`)
      .evaluate((element) => element.scrollIntoView({ block: 'center' }));
    await h.screenshot(resolve(screenshotDir, 'image-file-missing-placeholder-1440x900.png'), {
      width: 1440,
      height: 900,
    });
  });

  it('treats a SHA-256 mismatch as asset-changed, serves no bytes, and does not use stale dimensions', async () => {
    const env = ui.isolated('image-hash-changed');
    await launch(env);
    await h.setWindowSize(1440, 900);
    await ui.seedDemo();
    const blockId = 'm3c3b3-hash-changed';
    const { assetId, anchor, branch, node, targetBlockId } = await insertImageWithRegion(blockId);
    const packagePath = await activePackagePath();
    const assetPath = resolve(packagePath, 'assets', assetId);
    await h.waitSaved();

    await h.quit();
    // Same content-addressed filename, different PNG bytes.
    await writeFile(assetPath, await readFile(chartFixture));
    await launch(env);
    await page.waitForSelector(
      `[data-block-card="${blockId}"] [data-image-missing="true"]`,
      { timeout: 20000 },
    );

    const placeholder = page.locator(
      `[data-block-card="${blockId}"] [data-image-missing="true"]`,
    );
    assert.equal(await placeholder.getAttribute('data-image-integrity'), 'asset-changed');
    assert.match(await placeholder.innerText(), /Image asset changed/);
    assert.match(await placeholder.innerText(), new RegExp(node.attrs.alt));
    assert.equal(
      await page.locator(`[data-block-card="${blockId}"] .nf-image-el`).count(),
      0,
      'the changed bytes are never rendered as the image',
    );
    assert.deepEqual(await page.evaluate(() => window.__noteforestTest.assetAvailability()), {
      [assetId]: 'asset-changed',
    });

    // S4-2: both menu surfaces disable region/point authoring with the reason.
    await assertImageAuthoringDisabled(
      blockId,
      /image asset changed/,
      'image-hash-changed-actions-1440x900.png',
    );

    // The protocol must return an error instead of the changed bytes. A bare
    // `<img>` probe is allowed by the page CSP even when projection refuses to
    // render the image. The probe's expected 404 console entry is removed from
    // the renderer-error list; any other error still fails the suite.
    const errorsBeforeProbe = h.pageErrors.length;
    const probe = await page.evaluate(
      (id) =>
        new Promise((resolveProbe) => {
          const image = new Image();
          const timer = setTimeout(() => resolveProbe({ loaded: false, timeout: true }), 3000);
          image.onload = () => {
            clearTimeout(timer);
            resolveProbe({ loaded: true, width: image.naturalWidth });
          };
          image.onerror = () => {
            clearTimeout(timer);
            resolveProbe({ loaded: false });
          };
          image.src = `noteforest-asset://asset/${id}`;
        }),
      assetId,
    );
    h.pageErrors.splice(errorsBeforeProbe);
    assert.equal(probe.loaded, false, 'the protocol did not serve the changed bytes');

    await ui.waitForHealthChip(1, 0);
    await ui.openHealthFromChip();
    await page.waitForSelector(
      `[data-health-dialog="true"][data-health-row="anchor:${anchor.id}"]`,
    );
    assert.equal(
      await page
        .locator('[data-health-dialog="true"] [data-health-reason="asset-changed"]')
        .count(),
      1,
    );
    await h.screenshot(resolve(screenshotDir, 'image-hash-changed-health-1440x900.png'), {
      width: 1440,
      height: 900,
    });
    await page.locator('[data-health-dialog="true"] [data-health-close="true"]').last().click();

    const after = await ui.structure();
    assert.equal(after.anchors[anchor.id]?.selector.assetId, assetId);
    assert.equal(after.branches[branch.id]?.targetBlockId, targetBlockId);
    assert.ok(after.blocks[targetBlockId], 'the branch target still exists');
    assert.equal(imageBlock(after, blockId).attrs.alt, node.attrs.alt);
    // Canonical dimensions remain metadata; the placeholder rendered no `<img>`,
    // so the stale 640×360 was never used for display.
    assert.equal(imageBlock(after, blockId).attrs.width, node.attrs.width);
    assert.equal(
      await page.locator(`[data-block-card="${blockId}"] .nf-image-el`).count(),
      0,
    );
    await page
      .locator(`[data-block-card="${blockId}"]`)
      .evaluate((element) => element.scrollIntoView({ block: 'center' }));
    await h.screenshot(resolve(screenshotDir, 'image-hash-changed-placeholder-1440x900.png'), {
      width: 1440,
      height: 900,
    });
  });

  it('drops a legacy src-only image to the labeled placeholder and never passes file:/data:/remote paths to img', async () => {
    const env = ui.isolated('image-legacy-src');
    await launch(env);
    await h.setWindowSize(1440, 900);
    await ui.seedDemo();
    const blockId = 'm3c3b3-legacy';
    const localPath = resolve(root, 'fixtures/assets/forest.png');
    await addTopLevelBlock(ui, blockId, {
      type: 'doc',
      children: [
        {
          type: 'image',
          attrs: { src: `file://${localPath}`, alt: 'Legacy local forest' },
        },
        {
          type: 'image',
          attrs: { src: 'data:image/png;base64,AAAA', alt: 'Legacy data image' },
        },
        {
          type: 'image',
          attrs: { src: 'https://example.com/remote.png', alt: 'Legacy remote image' },
        },
      ],
    });
    await page.waitForSelector(
      `[data-block-card="${blockId}"] [data-image-missing="true"]`,
      { timeout: 10000 },
    );

    const placeholders = page.locator(`[data-block-card="${blockId}"] [data-image-missing="true"]`);
    assert.equal(await placeholders.count(), 3);
    for (const index of [0, 1, 2]) {
      assert.equal(
        await placeholders.nth(index).getAttribute('data-image-integrity'),
        'unsupported',
      );
      assert.match(await placeholders.nth(index).innerText(), /Unsupported image source/);
    }
    const text = await page.locator(`[data-block-card="${blockId}"]`).innerText();
    assert.match(text, /Legacy local forest/);
    assert.match(text, /Legacy data image/);
    assert.match(text, /Legacy remote image/);

    const imageSources = await page.evaluate(() =>
      [...document.querySelectorAll('img')].map((image) => image.getAttribute('src') ?? ''),
    );
    assert.equal(
      imageSources.filter((src) => /^(file:|data:|https?:)/i.test(src)).length,
      0,
      'no file/data/remote source reaches an <img>',
    );
    assert.equal(
      await page
        .locator(`[data-block-card="${blockId}"] img`)
        .count(),
      0,
      'the unsupported images render no <img> element',
    );

    await h.waitSaved();
    await page
      .locator(`[data-block-card="${blockId}"]`)
      .evaluate((element) => element.scrollIntoView({ block: 'center' }));
    await h.screenshot(resolve(screenshotDir, 'legacy-src-placeholder-1440x900.png'), {
      width: 1440,
      height: 900,
    });
  });

  it('keeps only the accent border and marker on a selected image region outline', async () => {
    const env = ui.isolated('image-region-outline');
    await launch(env);
    await h.setWindowSize(1440, 900);
    await ui.seedDemo();
    const blockId = 'm3c3b3-region-outline';
    const { anchor } = await insertImageWithRegion(blockId);

    const marker = page.locator(`[data-image-region-marker="${anchor.id}"]`);
    await marker.waitFor({ state: 'visible' });
    await marker.click();
    await page.waitForFunction(
      (anchorId) =>
        document.querySelector(
          `[data-image-region-anchor="${anchorId}"][data-anchor-selected="true"]`,
        ) !== null,
      anchor.id,
      { timeout: 10000 },
    );
    // The outline uses a 120 ms border-color transition. Under the full suite
    // the selected attribute can land before the transition finishes, so wait
    // for the computed accent border instead of racing the animation frame.
    await page.waitForFunction(
      (anchorId) => {
        const element = document.querySelector(
          `[data-image-region-outline="${anchorId}"]`,
        );
        return (
          element !== null &&
          getComputedStyle(element).borderTopColor !== 'rgba(0, 0, 0, 0)'
        );
      },
      anchor.id,
      { timeout: 10000 },
    );

    const style = await page
      .locator(`[data-image-region-outline="${anchor.id}"]`)
      .evaluate((element) => {
        const computed = getComputedStyle(element);
        return {
          backgroundColor: computed.backgroundColor,
          borderTopColor: computed.borderTopColor,
          borderTopWidth: computed.borderTopWidth,
        };
      });
    assert.equal(style.backgroundColor, 'rgba(0, 0, 0, 0)', 'no gray fill over the image');
    assert.notEqual(style.borderTopColor, 'rgba(0, 0, 0, 0)', 'the accent border is visible');
    assert.equal(style.borderTopWidth, '1.5px');
    assert.equal(
      await page.locator(`[data-image-region-marker="${anchor.id}"]`).count(),
      1,
      'the numbered marker remains',
    );

    await page
      .locator(`[data-block-card="${blockId}"]`)
      .evaluate((element) => element.scrollIntoView({ block: 'center' }));
    await h.screenshot(resolve(screenshotDir, 'image-region-selected-outline-1440x900.png'), {
      width: 1440,
      height: 900,
    });
  });
});
}

{
// --- m3c3b4-image-lifecycle.test.mjs ---
const tempRoot = artifactsPath('m3c3b4-ui');
const screenshotDir = artifactsPath('m3c3b4');
const forestFixture = resolve(root, 'fixtures/assets/forest.png');
const chartFixture = resolve(root, 'fixtures/assets/chart.png');
const wideFixture = resolve(root, 'fixtures/assets/wide.png');
const ui = createUiSession({ tempRoot });
const h = ui.harness;
let page;

async function launch(overrides = {}) {
  page = await ui.launch({ NOTEFOREST_E2E_HIDDEN: '0', ...overrides });
}

async function mockImagePicker(filePath) {
  await h.app.evaluate(({ dialog }, selectedPath) => {
    globalThis.__nfImagePickerCalls = [];
    dialog.showOpenDialog = async (_window, options) => {
      globalThis.__nfImagePickerCalls.push(options);
      return { canceled: false, filePaths: [selectedPath] };
    };
  }, filePath);
}

async function waitForImage(blockId, index = 0) {
  await page.waitForFunction(
    ({ id, position }) => {
      const images = document.querySelectorAll(
        `.nf-editor[data-active="true"] [data-block-card="${id}"] .nf-image-el`,
      );
      const image = images[position];
      return image !== undefined && image.complete && image.naturalWidth > 0;
    },
    { id: blockId, position: index },
    { timeout: 10000 },
  );
}

async function assets() {
  return page.evaluate(() => window.__noteforestTest.assets());
}

function imageNodes(structure, blockId) {
  const nodes = [];
  const walk = (node) => {
    if (node.type === 'image') {
      nodes.push(node);
      return;
    }
    for (const child of node.children ?? []) walk(child);
  };
  walk(structure.blocks[blockId]?.content ?? { type: 'doc', children: [] });
  return nodes;
}

async function addImageBlock(blockId, fixture) {
  await addTopLevelBlock(ui, blockId, {
    type: 'doc',
    children: [{ type: 'paragraph' }],
  });
  await mockImagePicker(fixture);
  await ui.openBlockMenuFromGutter(blockId);
  await ui.chooseMenuItem('Insert image…');
  await waitForImage(blockId, 0);
  await h.waitSaved();
}

async function appendImage(blockId, fixture, index) {
  await mockImagePicker(fixture);
  await ui.openBlockMenuFromGutter(blockId);
  await ui.chooseMenuItem('Insert image…');
  await waitForImage(blockId, index);
  await h.waitSaved();
}

async function clickImage(blockId, index = 0) {
  const image = page.locator(`[data-block-card="${blockId}"] .nf-image-el`).nth(index);
  await image.evaluate((element) => element.scrollIntoView({ block: 'center' }));
  await image.click();
  // The first click activates the single editor with a text caret; a second
  // click on the mounted node view selects the image for ⌘C.
  if ((await page.locator(`[data-block-card="${blockId}"] .nf-single-block-prosemirror`).count()) === 0) {
    await page.waitForSelector(`[data-block-card="${blockId}"] .nf-single-block-prosemirror`, {
      timeout: 10000,
    });
  }
  await image.click();
  await page.waitForSelector(
    `[data-block-card="${blockId}"] .ProseMirror-selectednode .nf-image-el`,
    { timeout: 10000 },
  );
}

async function focusBlock(blockId) {
  const card = page.locator(`[data-block-card="${blockId}"]`);
  await card.evaluate((element) => element.scrollIntoView({ block: 'center' }));
  // A structural command rebuilds the editor and restores its previous focus;
  // wait for that save/rebuild before moving the caret to this block.
  await h.waitSaved();
  await card.locator('.nf-block-prose').click({ position: { x: 2, y: 8 } });
  await h.waitSelected(blockId);
  await page.waitForSelector(`[data-block-card="${blockId}"] .nf-single-block-prosemirror`, {
    timeout: 10000,
  });
}

async function createSecondDocument(title) {
  const result = await page.evaluate(async (documentTitle) => {
    const created = await window.noteforest.createDocument({ title: documentTitle });
    if (!created.ok) return created;
    await window.__noteforestTest.openPath(created.snapshot.packagePath);
    return { ok: true, packagePath: created.snapshot.packagePath };
  }, title);
  assert.equal(result.ok, true, result.message ?? 'second document created');
  await page.getByRole('tab', { name: new RegExp(title) }).waitFor({ timeout: 10000 });
  return result.packagePath;
}

async function switchTab(name) {
  await page.getByRole('tab', { name: new RegExp(name) }).click();
  await page.waitForFunction(
    (expected) => window.__noteforestTest.state().tabs.some((tab) => new RegExp(expected).test(tab.title)),
    name,
    { timeout: 10000 },
  );
}

async function writeImageHtmlToClipboard(assetId, alt) {
  await h.app.evaluate(
    async ({ clipboard, ClipboardItem }, payload) => {
      const html = `<img src="noteforest-asset://asset/${payload.assetId}" data-asset-id="${payload.assetId}" alt="${payload.alt}">`;
      if (typeof ClipboardItem === 'function') {
        await clipboard.write([
          new ClipboardItem({
            'text/plain': payload.alt,
            'text/html': html,
          }),
        ]);
        return;
      }
      await clipboard.write({ text: payload.alt, html });
    },
    { assetId, alt },
  );
}

describe('NoteForest M3c3b4 image UX and asset lifecycle', () => {
  before(async () => {
    await rm(tempRoot, { recursive: true, force: true });
    await rm(screenshotDir, { recursive: true, force: true });
    await mkdir(tempRoot, { recursive: true });
    await mkdir(screenshotDir, { recursive: true });
  });

  afterEach(async () => {
    await h.quit();
  });

  after(async () => {
    assert.deepEqual(h.pageErrors, [], `renderer errors: ${h.pageErrors.join('; ')}`);
  });

  it('targets the selected image in a two-image block from the block menu and the inline image menu', async () => {
    const env = ui.isolated('image-multi-action');
    await launch(env);
    await h.setWindowSize(1440, 900);
    await ui.seedDemo();
    const blockId = 'm3c3b4-two-images';
    await addImageBlock(blockId, forestFixture);
    await appendImage(blockId, chartFixture, 1);

    const initial = await ui.structure();
    const images = imageNodes(initial, blockId);
    assert.equal(images.length, 2);
    assert.equal(images[0].attrs.alt, 'forest');
    assert.equal(images[1].attrs.alt, 'chart');
    const firstAsset = images[0].attrs.assetId;
    const secondAsset = images[1].attrs.assetId;
    assert.notEqual(firstAsset, secondAsset);

    // The block menu prefixes every image action with the image it targets; it
    // never silently acts on image 1.
    await ui.openBlockMenuFromGutter(blockId);
    await page.getByRole('menuitem', { name: 'Insert' }).hover();
    const menuText = await page.locator('.nf-menu').last().innerText();
    assert.match(menuText, /Image 1 \(forest\): Add image region…/);
    assert.match(menuText, /Image 2 \(chart\): Add image region…/);
    assert.match(menuText, /Image 2 \(chart\): Replace image…/);
    assert.match(menuText, /Image 2 \(chart\): Edit image alt text…/);

    // Replace image 2 only; image 1 keeps its asset.
    await mockImagePicker(wideFixture);
    await ui.chooseMenuItem('Image 2 (chart): Replace image…');
    await page.waitForFunction(
      ({ id, previous }) => {
        const structure = window.__noteforestTest.structure();
        const nodes = [];
        const walk = (node) => {
          if (node.type === 'image') {
            nodes.push(node);
            return;
          }
          for (const child of node.children ?? []) walk(child);
        };
        walk(structure.blocks[id]?.content ?? { type: 'doc', children: [] });
        return nodes[1] !== undefined && nodes[1].attrs.assetId !== previous;
      },
      { id: blockId, previous: secondAsset },
      { timeout: 10000 },
    );
    await h.waitSaved();
    const replaced = await ui.structure();
    const afterReplace = imageNodes(replaced, blockId);
    assert.equal(afterReplace[0].attrs.assetId, firstAsset, 'image 1 is untouched');
    assert.notEqual(afterReplace[1].attrs.assetId, secondAsset, 'image 2 was replaced');
    assert.equal(afterReplace[1].attrs.alt, 'chart', 'alt survives replacement');

    // Edit image 1 alt text only.
    await ui.openBlockMenuFromGutter(blockId);
    await ui.chooseMenuItem('Image 1 (forest): Edit image alt text…');
    await page.locator('.nf-dialog').getByRole('textbox', { name: 'Alt text' }).fill(
      'Forest cover',
    );
    await page.locator('.nf-dialog').getByRole('button', { name: 'Save', exact: true }).click();
    await h.waitSaved();
    const afterAlt = imageNodes(await ui.structure(), blockId);
    assert.equal(afterAlt[0].attrs.alt, 'Forest cover');
    assert.equal(afterAlt[1].attrs.alt, 'chart');

    // The inline image surface targets the image it belongs to (path [1]).
    await page
      .locator(`[data-block-card="${blockId}"] [data-image-action="menu"][data-image-action-path="1"]`)
      .click();
    // A healthy, available asset keeps region authoring enabled.
    assert.equal(
      await page
        .getByRole('menuitem', { name: /^Add image region…$/ })
        .getAttribute('aria-disabled'),
      null,
      'region authoring is enabled for an available asset',
    );
    await ui.chooseMenuItem('Edit image alt text…');
    await page.locator('.nf-dialog').getByRole('textbox', { name: 'Alt text' }).fill(
      'Chart 2026',
    );
    await page.locator('.nf-dialog').getByRole('button', { name: 'Save', exact: true }).click();
    await h.waitSaved();
    const afterInlineAlt = imageNodes(await ui.structure(), blockId);
    assert.equal(afterInlineAlt[0].attrs.alt, 'Forest cover');
    assert.equal(afterInlineAlt[1].attrs.alt, 'Chart 2026');

    // The inline Replace action targets the clicked node, not the first image.
    await mockImagePicker(chartFixture);
    await page
      .locator(`[data-block-card="${blockId}"] [data-image-action="menu"][data-image-action-path="1"]`)
      .click();
    await ui.chooseMenuItem('Replace image…');
    await page.waitForFunction(
      ({ id, previous }) => {
        const structure = window.__noteforestTest.structure();
        const nodes = [];
        const walk = (node) => {
          if (node.type === 'image') {
            nodes.push(node);
            return;
          }
          for (const child of node.children ?? []) walk(child);
        };
        walk(structure.blocks[id]?.content ?? { type: 'doc', children: [] });
        return nodes[1] !== undefined && nodes[1].attrs.assetId !== previous;
      },
      { id: blockId, previous: afterInlineAlt[1].attrs.assetId },
      { timeout: 10000 },
    );
    await h.waitSaved();
    const final = imageNodes(await ui.structure(), blockId);
    assert.equal(final[0].attrs.assetId, firstAsset);
    assert.notEqual(final[1].attrs.assetId, afterInlineAlt[1].attrs.assetId);
    assert.notEqual(final[1].attrs.assetId, firstAsset);

    // The reference guard refuses to delete an asset a live image still names.
    const removal = await page.evaluate(async (assetId) => {
      return window.__noteforestTest.applyStructural({ type: 'asset.remove', assetId });
    }, firstAsset);
    assert.equal(removal.ok, false);
    assert.match(removal.message, /This image is still in use\./);
    assert.match(removal.details ?? '', /still referenced by/);
    await waitForImage(blockId, 0);

    await page
      .locator(`[data-block-card="${blockId}"]`)
      .evaluate((element) => element.scrollIntoView({ block: 'center' }));
    await h.screenshot(resolve(screenshotDir, 'multi-image-actions-1440x900.png'), {
      width: 1440,
      height: 900,
    });
  });

  it('numbers visible image markers contiguously after an idle anchor is hidden', async () => {
    const env = ui.isolated('image-marker-numbering');
    await launch(env);
    await h.setWindowSize(1440, 900);
    await ui.seedDemo();
    const blockId = 'm3c3b4-marker-numbering';
    await addImageBlock(blockId, forestFixture);
    const structure = await ui.structure();
    const assetId = imageNodes(structure, blockId)[0].attrs.assetId;
    const rects = [
      { x: 0.08, y: 0.1, width: 0.2, height: 0.22 },
      { x: 0.36, y: 0.12, width: 0.22, height: 0.24 },
      { x: 0.66, y: 0.14, width: 0.2, height: 0.22 },
    ];
    for (const rect of rects) {
      await ui.applyCommand({
        type: 'branch.createFromSelection',
        blockId,
        kind: 'image',
        selector: {
          kind: 'image',
          assetId,
          rect,
          crop: { x: 0, y: 0, width: 1, height: 1 },
          point: false,
          label: 'forest',
        },
        binding: {
          kind: 'image',
          nodePath: [0],
          assetId,
          rect,
          crop: { x: 0, y: 0, width: 1, height: 1 },
          point: false,
        },
        target: { kind: 'new' },
        role: 'primary',
      });
    }
    await page.waitForFunction(
      (id) =>
        document.querySelectorAll(`[data-block-card="${id}"] [data-image-region-marker]`).length === 3,
      blockId,
      { timeout: 10000 },
    );
    const numbers = async () =>
      page
        .locator(`[data-block-card="${blockId}"] [data-image-region-marker]`)
        .evaluateAll((elements) => elements.map((element) => element.textContent.trim()));
    assert.deepEqual(await numbers(), ['1', '2', '3']);

    // Delete the branch of the middle anchor: its marker is idle and hidden,
    // and the remaining visible markers renumber 1..2 instead of 1,3.
    const withBranches = await ui.structure();
    const branches = Object.values(withBranches.branches)
      .filter((branch) => branch.source.blockId === blockId && branch.source.anchorId !== undefined)
      .sort((left, right) => left.order.localeCompare(right.order));
    assert.equal(branches.length, 3);
    const middle = branches[1];
    assert.ok(middle);
    await ui.applyCommand({
      type: 'branch.delete',
      branchId: middle.id,
      targetHandling: { kind: 'delete-subtree' },
    });
    await page.waitForFunction(
      (id) =>
        document.querySelectorAll(`[data-block-card="${id}"] [data-image-region-marker]`).length === 2,
      blockId,
      { timeout: 10000 },
    );
    assert.deepEqual(await numbers(), ['1', '2']);
    const afterDelete = await ui.structure();
    assert.equal(afterDelete.anchors[middle.source.anchorId] !== undefined, true);

    await page
      .locator(`[data-block-card="${blockId}"]`)
      .evaluate((element) => element.scrollIntoView({ block: 'center' }));
    await h.screenshot(resolve(screenshotDir, 'marker-numbering-1440x900.png'), {
      width: 1440,
      height: 900,
    });
  });

  it('pastes images in the same document and copies asset bytes across documents without a dangling id', async () => {
    const env = ui.isolated('image-clipboard');
    await launch(env);
    await h.setWindowSize(1440, 900);
    await ui.seedDemo();
    const sourceBlock = 'm3c3b4-clipboard-source';
    await addImageBlock(sourceBlock, forestFixture);
    const sourceDocument = (await h.state()).activeTab;
    assert.ok(sourceDocument);
    const sourceAssetId = imageNodes(await ui.structure(), sourceBlock)[0].attrs.assetId;

    // Same-document paste keeps the existing record; no second asset is added.
    await clickImage(sourceBlock, 0);
    await page.keyboard.press('Meta+c');
    const sameTarget = 'm3c3b4-clipboard-same';
    await addTopLevelBlock(ui, sameTarget, {
      type: 'doc',
      children: [{ type: 'paragraph', children: [{ type: 'text', text: 'Paste here' }] }],
    });
    await focusBlock(sameTarget);
    await page.keyboard.press('Meta+v');
    await page.waitForSelector(`[data-block-card="${sameTarget}"] [data-image-node]`, {
      timeout: 10000,
    });
    await h.waitSaved();
    const sameDocument = await ui.structure();
    assert.equal(imageNodes(sameDocument, sameTarget).length, 1);
    assert.equal(imageNodes(sameDocument, sameTarget)[0].attrs.assetId, sourceAssetId);
    const sameAssets = await assets();
    assert.equal(Object.keys(sameAssets).length, 1, 'same-document paste deduplicates');

    // Cross-document paste copies bytes and records into the destination.
    const targetDocument = await createSecondDocument('Cross paste target');
    const targetBlock = 'm3c3b4-clipboard-target';
    await addTopLevelBlock(ui, targetBlock, {
      type: 'doc',
      children: [{ type: 'paragraph' }],
    });
    assert.equal((await assets())[sourceAssetId], undefined);

    await switchTab('Linear algebra');
    await clickImage(sourceBlock, 0);
    await page.keyboard.press('Meta+c');
    await switchTab('Cross paste target');
    await focusBlock(targetBlock);
    await page.keyboard.press('Meta+v');
    await page.waitForSelector(`[data-block-card="${targetBlock}"] [data-image-node]`, {
      timeout: 10000,
    });
    await waitForImage(targetBlock, 0);
    await h.waitSaved();
    const pasted = await ui.structure();
    const pastedImages = imageNodes(pasted, targetBlock);
    assert.equal(pastedImages.length, 1);
    assert.equal(pastedImages[0].attrs.assetId, sourceAssetId);
    assert.equal(pastedImages[0].attrs.unavailable, undefined);
    const persistedAsset = (await assets())[sourceAssetId];
    assert.ok(persistedAsset, 'the destination document records the copied asset');
    const assetPath = resolve(targetDocument, 'assets', sourceAssetId);
    const stored = await stat(assetPath);
    assert.equal(stored.size, persistedAsset.bytes);
    assert.deepEqual(
      await readFile(assetPath),
      await readFile(forestFixture),
      'the destination package holds the exact bytes',
    );
    const onDisk = JSON.parse(
      await readFile(resolve(targetDocument, 'document.json'), 'utf8'),
    );
    assert.ok(onDisk.assets[sourceAssetId], 'the saved destination document has the record');
    await page
      .locator(`[data-block-card="${targetBlock}"]`)
      .evaluate((element) => element.scrollIntoView({ block: 'center' }));
    await h.screenshot(resolve(screenshotDir, 'cross-document-paste-1440x900.png'), {
      width: 1440,
      height: 900,
    });

    // Unknown source: a labeled placeholder without any assetId, not a
    // dangling reference to the source package.
    const unknownId = 'f'.repeat(64);
    const fallbackBlock = 'm3c3b4-clipboard-fallback';
    await addTopLevelBlock(ui, fallbackBlock, {
      type: 'doc',
      children: [{ type: 'paragraph' }],
    });
    await writeImageHtmlToClipboard(unknownId, 'Ghost image');
    await focusBlock(fallbackBlock);
    await page.keyboard.press('Meta+v');
    await page.waitForSelector(
      `[data-block-card="${fallbackBlock}"] [data-image-unavailable="cross-document-copy"]`,
      { timeout: 10000 },
    );
    const placeholder = page.locator(
      `[data-block-card="${fallbackBlock}"] [data-image-missing="true"]`,
    );
    assert.match(await placeholder.innerText(), /Image not copied/);
    assert.match(await placeholder.innerText(), /Ghost image/);
    await h.waitSaved();
    const fallback = await ui.structure();
    const fallbackImages = imageNodes(fallback, fallbackBlock);
    assert.equal(fallbackImages.length, 1);
    assert.equal(fallbackImages[0].attrs.assetId, undefined, 'no dangling assetId');
    assert.equal(fallbackImages[0].attrs.unavailable, 'cross-document-copy');
    assert.equal(fallbackImages[0].attrs.alt, 'Ghost image');
    assert.equal((await assets())[unknownId], undefined);
    await h.screenshot(resolve(screenshotDir, 'cross-document-placeholder-1440x900.png'), {
      width: 1440,
      height: 900,
    });
  });
});
}

{
// --- unused-images.test.mjs ---
const tempRoot = artifactsPath('unused-images-temp');
const screenshotDir = artifactsPath('data-recovery');
const forestFixture = resolve(root, 'fixtures/assets/forest.png');
const chartFixture = resolve(root, 'fixtures/assets/chart.png');
const ui = createUiSession({ tempRoot });
const h = ui.harness;
let page;

async function launch(env) {
  page = await ui.launch({ ...env, NOTEFOREST_E2E_HIDDEN: '0' });
  await h.setWindowSize(1440, 900);
}

async function fileHash(path) {
  return createHash('sha256').update(await readFile(path)).digest('hex');
}

function assetRecord(id, originalName, bytes) {
  return { id, path: `assets/${id}`, mime: 'image/png', bytes, originalName };
}

async function writeBackupNaming(env, packagePath, ids) {
  const directory = join(
    env.NOTEFOREST_APP_SUPPORT,
    'backups',
    createHash('sha256').update(resolve(packagePath)).digest('hex').slice(0, 32),
  );
  await mkdir(directory, { recursive: true });
  const backup = pageDocument({
    id: 'unused-images-note',
    title: 'Unused images',
    // The previous revision: its content still shows the image that was removed
    // from the live note. The reference, not the record, is what retains the id.
    blocks: ids.map((id, index) =>
      imageBlock(`backup-image-${index}`, 'Old image', id, 'only in backup'),
    ),
  });
  backup.assets = Object.fromEntries(
    ids.map((id) => [id, assetRecord(id, 'only-in-backup.png', 12)]),
  );
  await writeFile(
    join(directory, 'manual-20261117T100000000Z-r0000000000.json'),
    JSON.stringify(backup, null, 2),
    'utf8',
  );
}

/**
 * One note: a live image, a spare record with bytes and no reference, and a
 * record that only a backup names. Nothing saves before the section is read, so
 * the autosave rotation has no say in the plan.
 */
async function writeFixtures(env) {
  const usedId = await fileHash(forestFixture);
  const spareId = await fileHash(chartFixture);
  const backupOnlyId = 'f'.repeat(64);
  const document = pageDocument({
    id: 'unused-images-note',
    title: 'Unused images',
    blocks: [
      imageBlock('image-block', 'Diagram', usedId, 'A diagram'),
      {
        id: 'text-block',
        label: 'Text',
        content: {
          type: 'doc',
          children: [
            { type: 'paragraph', children: [{ type: 'text', text: 'A note about eigenvalues.' }] },
          ],
        },
      },
    ],
  });
  document.assets = {
    [usedId]: assetRecord(usedId, 'forest.png', (await stat(forestFixture)).size),
    [spareId]: assetRecord(spareId, 'spare-chart.png', (await stat(chartFixture)).size),
    [backupOnlyId]: assetRecord(backupOnlyId, 'only-in-backup.png', 12),
  };
  const packagePath = await writePagePackage(env.NOTEFOREST_LIBRARY, 'Unused images', document, {
    [usedId]: forestFixture,
    [spareId]: chartFixture,
  });
  await writeBackupNaming(env, packagePath, [backupOnlyId]);
  return { packagePath, usedId, spareId, backupOnlyId };
}

async function openNote(packagePath) {
  const opened = await page.evaluate(
    (path) => window.__noteforestTest.openPath(path),
    packagePath,
  );
  assert.equal(opened, true, 'the fixture note opens');
  await page.waitForSelector('.nf-editor[data-active="true"] [data-block-card]');
  await h.waitSaved();
}

async function showHealthWithUnused() {
  await ui.showHealth();
  // The backup scan is async: wait for its answer before reading the plan.
  await page.waitForSelector('[data-health-unused-ready="true"]', { timeout: 15000 });
  await page.waitForSelector('[data-health-unused="true"]', { timeout: 15000 });
}

async function activeAssets() {
  return page.evaluate(() => window.__noteforestTest.assets());
}

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

describe('unused images on Health', () => {
  before(async () => {
    killTestAppsUnder(tempRoot);
    await rm(tempRoot, { recursive: true, force: true });
    await mkdir(tempRoot, { recursive: true });
    await mkdir(screenshotDir, { recursive: true });
  });

  afterEach(async () => {
    try {
      await h.quit();
    } finally {
      killTestAppsUnder(tempRoot);
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  after(async () => {
    killTestAppsUnder(tempRoot);
    await rm(tempRoot, { recursive: true, force: true });
  });

  it('lists only unreferenced images and moves the bytes to the Trash', { timeout: 180000 }, async () => {
    const env = ui.isolated('cleanup');
    const ids = await writeFixtures(env);
    await launch(env);
    await openNote(ids.packagePath);
    await showHealthWithUnused();

    // The section states the count; the four audit sections keep their `0`.
    const section = page.locator('[data-health-unused="true"]');
    assert.equal(await section.getAttribute('data-health-unused-count'), '1');
    assert.equal(
      (await page.locator('[data-health-unused-count-label="true"]').innerText()).trim(),
      '1',
    );
    for (const id of ['anchors', 'unused', 'structure', 'hidden']) {
      assert.equal(
        (
          await page
            .locator(`[data-health-section="${id}"] [data-health-section-count]`)
            .innerText()
        ).trim(),
        '0',
        `${id} keeps its always-visible zero`,
      );
    }
    // No all-clear while there is something to clean up.
    assert.equal(await page.locator('[data-health-empty="true"]').count(), 0);

    // The spare record is the only row: a used image and a backup-referenced
    // asset are never listed.
    assert.equal(await page.locator(`[data-health-unused-image="${ids.spareId}"]`).count(), 1);
    assert.equal(await page.locator(`[data-health-unused-image="${ids.usedId}"]`).count(), 0);
    assert.equal(
      await page.locator(`[data-health-unused-image="${ids.backupOnlyId}"]`).count(),
      0,
      'a backup keeps the asset out of the list',
    );
    const row = page.locator(`[data-health-unused-image="${ids.spareId}"]`);
    assert.match(await row.innerText(), /spare-chart\.png/);
    assert.match(await row.innerText(), /image\/png/);
    await page.screenshot({ path: join(screenshotDir, 'unused-images-section.png') });

    // The confirm states the count and the total size; Cancel has focus.
    await page.locator('[data-health-unused-action="true"]').click();
    await page.waitForSelector('[data-unused-images-summary="true"]');
    const summary = (await page.locator('[data-unused-images-summary="true"]').innerText()).trim();
    assert.match(summary, /^1 image · /);
    assert.equal(await page.locator(`[data-unused-images-item="${ids.spareId}"]`).count(), 1);
    assert.equal(await page.locator(`[data-unused-images-item="${ids.backupOnlyId}"]`).count(), 0);
    await page.waitForFunction(
      () => document.activeElement?.getAttribute('data-dialog-secondary') === 'true',
      undefined,
      { timeout: 5000 },
    );
    await page.screenshot({ path: join(screenshotDir, 'unused-images-confirm.png') });

    await page.locator('[data-unused-images-confirm="true"]').click();
    await page.waitForSelector('[data-unused-images-confirm="true"]', { state: 'detached' });
    await page.waitForSelector('[data-health-unused="true"]', { state: 'detached', timeout: 15000 });
    await h.waitSaved();

    // The record is gone, the bytes are out of the package, and nothing else
    // moved: the used image and the backup-only record are untouched.
    const assets = await activeAssets();
    assert.equal(assets[ids.spareId], undefined);
    assert.notEqual(assets[ids.usedId], undefined);
    assert.notEqual(assets[ids.backupOnlyId], undefined);
    assert.equal(await exists(join(ids.packagePath, 'assets', ids.spareId)), false);
    assert.equal(await exists(join(ids.packagePath, 'assets', ids.usedId)), true);
    await page.screenshot({ path: join(screenshotDir, 'unused-images-cleanup.png') });

    // The removal persisted: reopening the note still has no section.
    await page.evaluate(
      (path) => window.__noteforestTest.closePath(path),
      ids.packagePath,
    );
    await page.waitForFunction(
      () => window.__noteforestTest.state().tabs.length === 0,
      undefined,
      { timeout: 10000 },
    );
    await openNote(ids.packagePath);
    await ui.showHealth();
    await page.waitForSelector('[data-health-empty="true"]');
    assert.equal(await page.locator('[data-health-unused="true"]').count(), 0);
  });

  it('keeps an image-anchored asset out of the list', { timeout: 120000 }, async () => {
    const env = ui.isolated('anchor');
    const ids = await writeFixtures(env);
    // The same note with a region anchor on the spare image.
    const document = JSON.parse(
      await readFile(join(ids.packagePath, 'document.json'), 'utf8'),
    );
    document.anchors = {
      'image-anchor': {
        id: 'image-anchor',
        blockId: 'image-block',
        kind: 'image',
        selector: {
          kind: 'image',
          assetId: ids.spareId,
          rect: { x: 0.1, y: 0.1, width: 0.4, height: 0.4 },
          point: false,
        },
        quote: 'region',
      },
    };
    await writeFile(
      join(ids.packagePath, 'document.json'),
      JSON.stringify(document, null, 2),
      'utf8',
    );

    await launch(env);
    await openNote(ids.packagePath);
    await ui.showHealth();
    await page.waitForSelector('[data-health-unused-ready="true"]', { timeout: 15000 });
    await page.waitForSelector('[data-health-section="anchors"] [data-health-section-count]');
    // The anchor is an idle audit row, so the all-clear is not the point here:
    // the plan is empty because the asset is anchored and the other one is in
    // a backup.
    assert.equal(await page.locator('[data-health-unused="true"]').count(), 0);
  });

  it('lists in Read mode and disables the cleanup', { timeout: 120000 }, async () => {
    const env = ui.isolated('read');
    const ids = await writeFixtures(env);
    await launch(env);
    await openNote(ids.packagePath);
    await ui.ensureInteractionMode('read');
    await showHealthWithUnused();

    assert.equal(
      await page.locator(`[data-health-unused-image="${ids.spareId}"]`).count(),
      1,
      'Read mode still lists the images',
    );
    assert.equal(
      await page.locator('[data-health-unused-action="true"]').isDisabled(),
      true,
    );
    await page.screenshot({ path: join(screenshotDir, 'unused-images-read.png') });
  });
});
}
