import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, rm } from 'node:fs/promises';
import { artifactsPath } from '../support/harness.mjs';
import { createUiSession } from '../support/ui-session.mjs';
import { addTopLevelBlock, textDoc } from '../support/fixtures.mjs';

{
// --- backspace-boundary.test.mjs ---
const tempRoot = artifactsPath('backspace-boundary-ui');
const evidenceRoot = artifactsPath('backspace-boundary');
const ui = createUiSession({ tempRoot });
const h = ui.harness;
const { isolated, structure } = ui;
let page;

const FIRST_ID = 'backspace-boundary-first';
const SECOND_ID = 'backspace-boundary-second';
const EMPTY_ID = 'backspace-boundary-empty';

async function launch(overrides = {}) {
  page = await ui.launch(overrides);
}

async function selectedBlockId() {
  return (await h.activeRuntimeInfo()).selectedBlockId;
}

/** The block that owns the collapsed DOM caret. */
async function domCaretBlockId() {
  return page.evaluate(() => {
    const selection = window.getSelection();
    if (selection === null || selection.rangeCount === 0) return null;
    const node = selection.getRangeAt(0).startContainer;
    const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    return element?.closest('[data-block-card]')?.getAttribute('data-block-card') ?? null;
  });
}

/**
 * Click a block body and put the caret at the very start of its first line.
 * The click lands before the first character (the editor's native Home key is
 * not bound on macOS, so it cannot be used here). With the single active editor,
 * the first click only activates the static block and places the caret at the
 * end of the clicked node; the second click lands in the mounted editor itself.
 * The DOM probe also covers an empty block, where `caretLocation()` is null by
 * contract (there is no text leaf to map).
 */
async function placeCaretAtStart(blockId) {
  const card = page.locator(
    `.nf-editor[data-active="true"] [data-block-card="${blockId}"]`,
  );
  await card.locator('.nf-block-prose p').first().click();
  await card.locator('.nf-single-block-prosemirror').waitFor();
  await card.locator('.nf-single-block-prosemirror p').first().click({ position: { x: 2, y: 8 } });
  await h.waitSelected(blockId);
  await page.waitForFunction(
    (expected) => {
      const location = window.__noteforestTest.caretLocation();
      if (location !== null) return location.blockId === expected && location.offset === 0;
      // An empty block has no text leaf to map, so the browser caret is the
      // only probe available there.
      const selection = window.getSelection();
      if (selection === null || selection.rangeCount === 0) return false;
      const node = selection.getRangeAt(0).startContainer;
      const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
      return element?.closest('[data-block-card]')?.getAttribute('data-block-card') === expected;
    },
    blockId,
    { timeout: 10000 },
  );
}

describe('NoteForest plain Backspace block boundary', () => {
  before(async () => {
    await rm(tempRoot, { recursive: true, force: true });
    await rm(evidenceRoot, { recursive: true, force: true });
    await mkdir(tempRoot, { recursive: true });
    await mkdir(evidenceRoot, { recursive: true });
  });

  afterEach(async () => {
    await h.quit();
  });

  after(async () => {
    assert.deepEqual(h.pageErrors, [], `renderer errors: ${h.pageErrors.join('; ')}`);
  });

  it('keeps Backspace and the caret inside the active block', async () => {
    await launch(isolated('boundary'));
    await h.setWindowSize(1440, 900);
    await ui.seedDemo();
    await addTopLevelBlock(ui, FIRST_ID, textDoc('Alpha boundary'));
    await addTopLevelBlock(ui, SECOND_ID, textDoc('Beta boundary'));
    await addTopLevelBlock(ui, EMPTY_ID, {
      type: 'doc',
      children: [{ type: 'paragraph' }],
    });
    await h.waitCanonicalBlockCount(10);
    await h.waitSaved();
    await h.waitLayout({ blocks: 10 });

    const before = await structure();
    const beforeCount = Object.keys(before.blocks).length;
    const firstBefore = structuredClone(before.blocks[FIRST_ID]);
    const secondBefore = structuredClone(before.blocks[SECOND_ID]);
    const emptyBefore = structuredClone(before.blocks[EMPTY_ID]);

    // A collapsed caret at the very start of a non-empty block: Backspace
    // neither joins the previous block nor moves focus.
    await placeCaretAtStart(SECOND_ID);
    assert.deepEqual(
      await page.evaluate(() => window.__noteforestTest.caretLocation()),
      { blockId: SECOND_ID, nodePath: [0, 0], offset: 0 },
      'the caret starts at the very start of the second block',
    );
    const secondCard = h
      .activeEditor()
      .locator(`[data-block-card="${SECOND_ID}"]`);
    await secondCard.scrollIntoViewIfNeeded();
    await h.screenshot(`${evidenceRoot}/two-block-boundary-1440x900.png`, {
      width: 1440,
      height: 900,
    });

    await page.keyboard.press('Backspace');

    assert.equal(await selectedBlockId(), SECOND_ID, 'the second block stays active');
    assert.equal(await domCaretBlockId(), SECOND_ID, 'the caret stays in the second block');
    assert.deepEqual(
      await page.evaluate(() => window.__noteforestTest.caretLocation()),
      { blockId: SECOND_ID, nodePath: [0, 0], offset: 0 },
      'the caret stays at the very start of the second block',
    );
    const afterNonEmpty = await structure();
    assert.equal(
      Object.keys(afterNonEmpty.blocks).length,
      beforeCount,
      'Backspace deletes no block',
    );
    assert.deepEqual(
      afterNonEmpty.blocks[FIRST_ID],
      firstBefore,
      'the previous block is unchanged',
    );
    assert.deepEqual(
      afterNonEmpty.blocks[SECOND_ID],
      secondBefore,
      'the active block is unchanged',
    );

    // The same boundary on an empty block: it stays, no previous focus, and
    // the caret remains inside it.
    await placeCaretAtStart(EMPTY_ID);
    assert.equal(
      await page.evaluate(() => window.__noteforestTest.caretLocation()),
      null,
      'an empty block has no text caret location by contract',
    );
    await page.keyboard.press('Backspace');
    assert.equal(await selectedBlockId(), EMPTY_ID, 'the empty block stays active');
    assert.equal(await domCaretBlockId(), EMPTY_ID, 'the caret stays in the empty block');
    const afterEmpty = await structure();
    assert.equal(
      Object.keys(afterEmpty.blocks).length,
      beforeCount,
      'Backspace deletes no empty block',
    );
    assert.deepEqual(
      afterEmpty.blocks[SECOND_ID],
      secondBefore,
      'the previous block is still unchanged',
    );
    assert.deepEqual(
      afterEmpty.blocks[EMPTY_ID],
      emptyBefore,
      'the empty block body is unchanged',
    );

    // Away from the block start the native keymap keeps editing normally:
    // type one character, Backspace deletes it, and the caret never leaves.
    await page.keyboard.type('x');
    await h.waitSaved();
    assert.equal(
      (await page.evaluate(() => window.__noteforestTest.caretLocation()))?.offset,
      1,
      'typing advances the caret inside the block',
    );
    const typed = await structure();
    assert.ok(
      JSON.stringify(typed.blocks[EMPTY_ID]).includes('"text":"x"'),
      'the typed character is in the active block',
    );
    await page.keyboard.press('Backspace');
    await h.waitSaved();
    assert.equal(await selectedBlockId(), EMPTY_ID, 'native Backspace stays in the block');
    assert.equal(await domCaretBlockId(), EMPTY_ID, 'native Backspace keeps the caret in the block');
    const afterNative = await structure();
    assert.equal(
      Object.keys(afterNative.blocks).length,
      beforeCount,
      'native Backspace deletes no block',
    );
    assert.deepEqual(
      afterNative.blocks[EMPTY_ID].content,
      emptyBefore.content,
      'native Backspace only removed the typed character',
    );
    assert.equal(afterNative.blocks[EMPTY_ID].id, EMPTY_ID);
    assert.deepEqual(
      afterNative.blocks[SECOND_ID],
      secondBefore,
      'the previous block stayed unchanged through native editing',
    );
  });
});
}

{
// --- list-fixes.test.mjs ---
const tempRoot = artifactsPath('list-fixes-ui');
const ui = createUiSession({ tempRoot });
const h = ui.harness;
let page;

async function launch(overrides = {}) {
  page = await ui.launch(overrides);
}

function card(blockId) {
  return page.locator(`.nf-editor[data-active="true"] [data-block-card="${blockId}"]`);
}

function prose(blockId) {
  return card(blockId).locator('.nf-block-prose');
}

function paragraphs(blockId) {
  return prose(blockId).locator('p');
}

/** Center the card in the Continuous viewport for the evidence screenshot. */
async function centerCard(blockId) {
  await card(blockId).evaluate((element) =>
    element.scrollIntoView({ block: 'center', inline: 'nearest' }),
  );
}

async function addBlock(blockId, content) {
  await addTopLevelBlock(ui, blockId, content);
  const current = await ui.structure();
  await h.waitLayout({
    blocks: Object.keys(current.blocks).length,
    arrows: Object.values(current.branches).filter((branch) => branch.role === 'primary')
      .length,
  });
}

async function focusProse(blockId) {
  const first = paragraphs(blockId).first();
  await first.scrollIntoViewIfNeeded();
  await first.click();
  // The click is ready when ProseMirror reports this block as selected; a
  // browser-selection check alone can race the editor's selection sync.
  await page.waitForFunction(
    (id) => {
      const current = window.__noteforestTest.state();
      const runtime = current.runtimes.find((item) => item.packagePath === current.activeTab);
      return runtime?.selectedBlockId === id;
    },
    blockId,
    { timeout: 5000 },
  );
}

async function typeInBlock(blockId, text) {
  await focusProse(blockId);
  await page.keyboard.type(text);
}

/** Marker text and list styles of the block's lists, depth = list ancestors. */
async function listReport(blockId) {
  return page.evaluate((block) => {
    const root = document.querySelector(
      `.nf-editor[data-active="true"] [data-block-card="${block}"] .nf-block-prose`,
    );
    if (root === null) return null;
    const depthOf = (element) => {
      let depth = 0;
      for (let parent = element.parentElement; parent !== null; parent = parent.parentElement) {
        if (parent.tagName === 'UL' || parent.tagName === 'OL') depth += 1;
      }
      return depth;
    };
    return [...root.querySelectorAll('ul, ol')].map((list) => {
      const style = getComputedStyle(list);
      const markerStyle =
        list.firstElementChild === null
          ? null
          : getComputedStyle(list.firstElementChild, '::marker');
      return {
        tag: list.tagName.toLowerCase(),
        depth: depthOf(list),
        listStyleType: style.listStyleType,
        listStylePosition: style.listStylePosition,
        paddingLeft: style.paddingLeft,
        marginLeft: style.marginLeft,
        start: list.getAttribute('start'),
        itemCount: list.querySelectorAll(':scope > li').length,
        markerColor: markerStyle?.color ?? null,
        rootOverflowX: getComputedStyle(root).overflowX,
      };
    });
  }, blockId);
}

async function bodyChildren(blockId) {
  return page.evaluate((block) => {
    const root = document.querySelector(
      `.nf-editor[data-active="true"] [data-block-card="${block}"] .nf-block-prose`,
    );
    const container =
      root?.querySelector('.nf-single-block-prosemirror') ??
      root?.querySelector('[data-node-view-content-react]') ??
      root;
    if (container === null) return [];
    return [...container.children].map((element) => element.tagName.toLowerCase());
  }, blockId);
}

async function switchTheme(theme) {
  await page.evaluate(async (next) => {
    const { app } = await window.__noteforestTest.settings();
    await window.__noteforestTest.setSettings({
      ...app,
      appearance: { ...app.appearance, theme: next },
    });
  }, theme);
  await page.waitForSelector(`html[data-theme="${theme}"]`, { timeout: 5000 });
}

function pageView() {
  return page.locator('.nf-editor[data-active="true"] .nf-page-view');
}

async function waitCurrentPage(index) {
  await page.waitForFunction(
    (expected) => {
      const view = document.querySelector('.nf-editor[data-active="true"] .nf-page-view');
      return (
        view !== null &&
        Number(view.getAttribute('data-current-page')) === expected &&
        view.getAttribute('data-ready') === 'true' &&
        view.getAttribute('data-updating') !== 'true'
      );
    },
    index,
    { timeout: 30000 },
  );
}

async function showPageRead() {
  await page.keyboard.press('Meta+3');
  await page.waitForSelector('.nf-editor[data-active="true"] .nf-page-view', { timeout: 10000 });
  await page.waitForFunction(
    () => {
      const view = document.querySelector('.nf-editor[data-active="true"] .nf-page-view');
      return (
        view !== null &&
        view.getAttribute('data-ready') === 'true' &&
        view.getAttribute('data-updating') !== 'true'
      );
    },
    undefined,
    { timeout: 30000 },
  );
  await ui.ensureInteractionMode('read');
}

/** Scroll to one page start through the jump surface and wait for it to settle. */
async function goToPage(index) {
  await ui.gotoPage(index);
  await waitCurrentPage(index);
}

/**
 * Walk every derived page from page 1 and record the explicit `.nf-li-marker`
 * glyphs of one block's fragments. The list block may continue on the next
 * page; Page mounts the visible page window, so each step reads the sheet of
 * the page the indicator names.
 */
async function blockMarkersByPage(blockId) {
  await goToPage(1);
  const pageCount = Number((await pageView().getAttribute('data-page-count')) ?? '1');
  const pages = [];
  for (let index = 1; index <= pageCount; index += 1) {
    const markers = await pageView()
      .locator(
        `.nf-page-sheet[data-page-number="${index}"] .nf-page-fragment[data-fragment-block="${blockId}"] .nf-li-marker`,
      )
      .evaluateAll((elements) => elements.map((element) => element.textContent));
    pages.push({ page: index, markers });
    await goToPage(Math.min(index + 1, pageCount));
  }
  return pages;
}

function listItem(text, ...children) {
  return {
    type: 'listItem',
    children: [{ type: 'paragraph', children: [{ type: 'text', text }] }, ...children],
  };
}

function bulletList(...items) {
  return { type: 'bulletList', children: items };
}

function orderedList(start, ...items) {
  return { type: 'orderedList', attrs: { start }, children: items };
}

/** Depth 1–4 bullets and depth 1–3 ordered lists in one block body. */
function nestedListDoc() {
  return {
    type: 'doc',
    children: [
      bulletList(
        listItem(
          'Bullet depth 1',
          bulletList(
            listItem(
              'Bullet depth 2',
              bulletList(
                listItem('Bullet depth 3', bulletList(listItem('Bullet depth 4'))),
              ),
            ),
          ),
        ),
      ),
      orderedList(
        1,
        listItem(
          'Ordered depth 1',
          orderedList(
            1,
            listItem('Ordered depth 2', orderedList(1, listItem('Ordered depth 3'))),
          ),
        ),
      ),
    ],
  };
}

describe('NoteForest list fixes', () => {
  before(async () => {
    await rm(tempRoot, { recursive: true, force: true });
    await mkdir(tempRoot, { recursive: true });
    await mkdir(artifactsPath('list-fixes'), { recursive: true });
  });

  afterEach(async () => {
    await h.quit();
  });

  after(async () => {
    assert.deepEqual(h.pageErrors, [], `renderer errors: ${h.pageErrors.join('; ')}`);
  });

  it('A: markers render at every depth in Continuous Edit and Read, in both themes', async () => {
    const env = ui.isolated('list-fixes-markers');
    await launch(env);
    await h.setWindowSize(1440, 900);
    await ui.seedDemo();

    const blockId = 'lf-markers';
    await addBlock(blockId, nestedListDoc());

    const dark = await listReport(blockId);
    assert.ok(dark !== null);
    const bullets = dark.filter((entry) => entry.tag === 'ul');
    const ordered = dark.filter((entry) => entry.tag === 'ol');
    assert.deepEqual(
      bullets.map((entry) => [entry.depth, entry.listStyleType]),
      [
        [0, 'disc'],
        [1, 'circle'],
        [2, 'square'],
        [3, 'disc'],
      ],
      'the bullet cycle is disc -> circle -> square -> disc by depth',
    );
    assert.deepEqual(
      ordered.map((entry) => [entry.depth, entry.listStyleType]),
      [
        [0, 'decimal'],
        [1, 'lower-alpha'],
        [2, 'lower-roman'],
      ],
      'the ordered cycle is decimal -> lower-alpha -> lower-roman by depth',
    );
    for (const entry of dark) {
      // Outside markers are painted in the list's own 20 px padding, inside the
      // card; no negative offset and no clipping container.
      assert.equal(entry.listStylePosition, 'outside', `${entry.tag} keeps outside markers`);
      assert.equal(entry.paddingLeft, '20px', `${entry.tag} keeps the 20 px gutter`);
      assert.equal(entry.marginLeft, '0px', `${entry.tag} does not pull the list left`);
      assert.equal(entry.rootOverflowX, 'visible', 'the block prose never clips markers');
      assert.notEqual(entry.markerColor, null, `${entry.tag} exposes a marker box`);
    }
    // The dark marker resolves the muted shell role (#949aa2).
    assert.equal(
      new Set(dark.map((entry) => entry.markerColor)).size,
      1,
      'one muted marker colour for every list',
    );
    assert.equal(dark[0]?.markerColor, 'rgb(148, 154, 162)', 'dark ::marker uses --text-3');
    // Evidence: the whole nested block is in view, not cut by the viewport.
    await centerCard(blockId);
    await h.screenshot(artifactsPath('list-fixes', 'continuous-lists-dark-1440x900.png'), {
      width: 1440,
      height: 900,
    });

    await switchTheme('light');
    const light = await listReport(blockId);
    assert.equal(
      light?.[0]?.markerColor,
      'rgb(91, 103, 113)',
      'light ::marker follows the light muted role',
    );
    assert.deepEqual(
      light?.map((entry) => [entry.depth, entry.listStyleType]),
      dark.map((entry) => [entry.depth, entry.listStyleType]),
      'the depth cycle is theme independent',
    );
    await h.screenshot(artifactsPath('list-fixes', 'continuous-lists-light-1440x900.png'), {
      width: 1440,
      height: 900,
    });
    await switchTheme('dark');

    // Continuous Read keeps the same markers (no edit affordance is involved).
    await ui.ensureInteractionMode('read');
    const read = await listReport(blockId);
    assert.deepEqual(
      read?.map((entry) => [entry.depth, entry.listStyleType]),
      light?.map((entry) => [entry.depth, entry.listStyleType]),
      'Continuous Read shows the same markers as Edit',
    );
    await h.screenshot(artifactsPath('list-fixes', 'continuous-lists-read-1440x900.png'), {
      width: 1440,
      height: 900,
    });

    // The Page renderer is untouched: explicit glyph rows, no browser lists.
    await showPageRead();
    await page.waitForSelector('.nf-page-view .nf-li-marker');
    assert.equal(
      await page.locator('.nf-page-view .nf-block-prose').count(),
      0,
      'the page renderer never mounts the editor prose',
    );
    assert.equal(
      await page.locator('.nf-page-view ul, .nf-page-view ol').count(),
      0,
      'the page renderer draws no browser list',
    );
    await h.screenshot(artifactsPath('list-fixes', 'page-read-lists-1440x900.png'), {
      width: 1440,
      height: 900,
    });
    // The block may continue on the next derived page; walk them all so every
    // explicit glyph is counted once.
    const pages = await blockMarkersByPage(blockId);
    const pageMarkers = pages.flatMap((entry) => entry.markers);
    for (const marker of pageMarkers) {
      assert.match(marker ?? '', /^(•|\d+\.)$/, 'the page keeps its explicit glyphs');
    }
    assert.equal(
      pageMarkers.filter((marker) => marker === '•').length,
      4,
      'one bullet glyph per bullet depth',
    );
    assert.deepEqual(
      pageMarkers.filter((marker) => /^\d+\.$/.test(marker ?? '')),
      ['1.', '1.', '1.'],
      'each nested ordered level keeps its own explicit number glyph',
    );
    await goToPage(1);

    await h.waitSaved();
  });

  it('B: 1) starts an ordered list, Enter continues it, and 1. / - / prose keep working', async () => {
    const env = ui.isolated('list-fixes-input');
    await launch(env);
    await h.setWindowSize(1440, 900);
    await ui.seedDemo();

    const parenId = 'lf-paren';
    await addBlock(parenId, { type: 'doc', children: [{ type: 'paragraph' }] });
    await typeInBlock(parenId, '1)');
    await page.keyboard.type(' ');
    await page.waitForFunction(
      (block) =>
        document.querySelector(`[data-block-card="${block}"] .nf-block-prose ol`) !== null,
      parenId,
      { timeout: 5000 },
    );
    let report = await listReport(parenId);
    assert.equal(report?.length, 1, '1) creates exactly one ordered list');
    assert.equal(report?.[0]?.tag, 'ol');
    assert.equal(report?.[0]?.listStyleType, 'decimal');
    assert.equal(report?.[0]?.start, null, 'a 1) list starts at 1, the implicit default');
    assert.equal(report?.[0]?.itemCount, 1);

    await page.keyboard.type('first item');
    await page.keyboard.press('Enter');
    await page.keyboard.type('second item');
    await page.waitForFunction(
      (block) =>
        document.querySelectorAll(`[data-block-card="${block}"] .nf-block-prose ol > li`)
          .length === 2,
      parenId,
      { timeout: 5000 },
    );
    report = await listReport(parenId);
    assert.equal(report?.[0]?.itemCount, 2, 'Enter continues the same ordered list');
    assert.equal(report?.[0]?.listStyleType, 'decimal', 'the continuation stays decimal');
    const items = await prose(parenId)
      .locator('ol > li')
      .evaluateAll((elements) => elements.map((element) => element.textContent?.trim()));
    assert.deepEqual(items, ['first item', 'second item']);
    // The native list continues 2., 3.: two list items in one decimal <ol>.
    await centerCard(parenId);
    await h.screenshot(artifactsPath('list-fixes', 'continuous-paren-list-1440x900.png'), {
      width: 1440,
      height: 900,
    });

    // A list started at 3) keeps its start and continues 4).
    const startedAtThree = 'lf-paren-three';
    await addBlock(startedAtThree, { type: 'doc', children: [{ type: 'paragraph' }] });
    await typeInBlock(startedAtThree, '3)');
    await page.keyboard.type(' ');
    await page.waitForFunction(
      (block) =>
        document.querySelector(`[data-block-card="${block}"] .nf-block-prose ol[start="3"]`) !==
        null,
      startedAtThree,
      { timeout: 5000 },
    );
    await page.keyboard.type('third');
    await page.keyboard.press('Enter');
    await page.keyboard.type('fourth');
    await page.waitForFunction(
      (block) =>
        document.querySelectorAll(`[data-block-card="${block}"] .nf-block-prose ol > li`)
          .length === 2,
      startedAtThree,
      { timeout: 5000 },
    );
    const threeReport = await listReport(startedAtThree);
    assert.equal(threeReport?.[0]?.start, '3', 'the typed 3) sets the ordered-list start');
    assert.equal(threeReport?.[0]?.itemCount, 2, '3) continues with the next item');

    // 1. (the native rule) and - (bullets) still convert.
    const dotId = 'lf-dot';
    await addBlock(dotId, { type: 'doc', children: [{ type: 'paragraph' }] });
    await typeInBlock(dotId, '1.');
    await page.keyboard.type(' ');
    await page.waitForFunction(
      (block) =>
        document.querySelector(`[data-block-card="${block}"] .nf-block-prose ol`) !== null,
      dotId,
      { timeout: 5000 },
    );
    const dotReport = await listReport(dotId);
    assert.equal(dotReport?.[0]?.tag, 'ol');
    assert.equal(dotReport?.[0]?.listStyleType, 'decimal');
    assert.equal(dotReport?.[0]?.start, null, 'the native 1. rule is unchanged');

    const bulletId = 'lf-bullet';
    await addBlock(bulletId, { type: 'doc', children: [{ type: 'paragraph' }] });
    await typeInBlock(bulletId, '-');
    await page.keyboard.type(' ');
    await page.waitForFunction(
      (block) =>
        document.querySelector(`[data-block-card="${block}"] .nf-block-prose ul`) !== null,
      bulletId,
      { timeout: 5000 },
    );
    assert.equal((await listReport(bulletId))?.[0]?.listStyleType, 'disc');

    // Prose parentheses never convert: the marker must start the text block.
    const proseId = 'lf-prose';
    await addBlock(proseId, { type: 'doc', children: [{ type: 'paragraph' }] });
    await typeInBlock(proseId, 'see 1) here');
    assert.equal(await prose(proseId).locator('ol').count(), 0, 'prose parentheses stay text');
    assert.equal((await paragraphs(proseId).first().textContent())?.trim(), 'see 1) here');
    assert.deepEqual(await bodyChildren(proseId), ['p'], 'the paragraph is never wrapped');

    await h.waitSaved();
  });

  it('C: the 1) rule works in Page Edit and the committed Page Read markers match', async () => {
    const env = ui.isolated('list-fixes-page-edit');
    await launch(env);
    await h.setWindowSize(1440, 900);
    await ui.seedDemo();

    const blockId = 'lf-page-edit';
    // An empty block keeps the overlay flow about the input rule: the caret has
    // exactly one start position and no existing text to split.
    await addBlock(blockId, { type: 'doc', children: [{ type: 'paragraph' }] });

    await showPageRead();
    const fragment = page
      .locator('.nf-editor[data-active="true"] .nf-page-view')
      .locator(`.nf-page-fragment[data-fragment-block="${blockId}"]`)
      .first();
    await fragment.waitFor();
    // Page Edit is opt-in; the overlay shares the editor extension set.
    await page.keyboard.press('Meta+e');
    await page.waitForFunction(
      () =>
        window.__noteforestTest.viewState()[window.__noteforestTest.state().activeTab]
          ?.interactionMode === 'edit',
      undefined,
      { timeout: 5000 },
    );
    await fragment.dblclick();
    const overlay = page.locator('.nf-editor[data-active="true"] [data-page-edit-overlay]');
    await overlay.waitFor({ timeout: 5000 });
    await overlay.locator('.nf-page-edit-prose').click();
    await page.keyboard.type('1)');
    await page.keyboard.type(' ');
    await overlay.locator('ol').waitFor({ timeout: 5000 });
    await page.keyboard.type('alpha');
    await page.keyboard.press('Enter');
    await page.keyboard.type('beta');
    await page.waitForFunction(
      () =>
        document.querySelectorAll('[data-page-edit-overlay] ol > li').length === 2,
      undefined,
      { timeout: 5000 },
    );
    const inOverlay = await overlay.locator('ol').evaluate((element) => {
      const item = element.querySelector(':scope > li');
      return {
        style: getComputedStyle(element).listStyleType,
        start: element.getAttribute('start'),
        items: element.querySelectorAll(':scope > li').length,
        markerColor:
          item === null ? null : getComputedStyle(item, '::marker').color,
      };
    });
    assert.equal(inOverlay.style, 'decimal', 'Page Edit shows the ordered marker too');
    assert.equal(inOverlay.start, null);
    assert.equal(inOverlay.items, 2);
    // The overlay sits on fixed light paper: its marker uses the page muted
    // role, never the shell theme colour (dark here is rgb(148, 154, 162)).
    assert.equal(inOverlay.markerColor, 'rgb(101, 115, 124)');

    await page.keyboard.press('Meta+Enter');
    await page.waitForSelector('[data-page-edit-overlay]', { state: 'detached', timeout: 10000 });
    await ui.ensureInteractionMode('read');
    // Wait for the re-measured page to render the committed text; `data-ready`
    // alone is still true from the pre-commit model during the same tick.
    await page.waitForFunction(
      (block) => {
        const view = document.querySelector('.nf-editor[data-active="true"] .nf-page-view');
        const rendered = view?.querySelector(
          `.nf-page-fragment[data-fragment-block="${block}"]`,
        );
        return (
          view !== null &&
          view.getAttribute('data-ready') === 'true' &&
          view.getAttribute('data-updating') !== 'true' &&
          rendered !== null &&
          rendered !== undefined &&
          rendered.textContent?.includes('beta') === true
        );
      },
      blockId,
      { timeout: 30000 },
    );

    const content = (await ui.structure()).blocks[blockId]?.content;
    const list = content?.children?.find((child) => child.type === 'orderedList');
    assert.ok(list !== undefined, 'the committed block keeps the ordered list');
    assert.equal(list.children?.length, 2, 'both typed items are committed');

    const pages = await blockMarkersByPage(blockId);
    const markers = pages.flatMap((entry) => entry.markers);
    assert.ok(markers.includes('1.'), 'Page Read draws the explicit first number');
    assert.ok(markers.includes('2.'), 'Page Read draws the explicit second number');
    const blockPage = pages.find((entry) => entry.markers.length > 0)?.page ?? 1;
    await goToPage(blockPage);
    await h.screenshot(artifactsPath('list-fixes', 'page-read-paren-1440x900.png'), {
      width: 1440,
      height: 900,
    });

    await h.waitSaved();
  });
});
}

{
// --- m3f1-split-merge.test.mjs ---
const tempRoot = artifactsPath('m3f1-ui');
const ui = createUiSession({ tempRoot });
const h = ui.harness;
const { isolated, applyCommand, structure, openBlockMenuFromGutter } = ui;
let page;

async function launch(overrides = {}) {
  page = await ui.launch(overrides);
}

async function closeMenu() {
  await page.mouse.move(0, 0);
  while ((await page.getByRole('menu').count()) > 0) {
    await page.keyboard.press('Escape');
    await page.waitForTimeout(50);
  }
}

async function focusBlock(blockId) {
  await openBlockMenuFromGutter(blockId);
  await page.getByRole('menuitem', { name: 'Edit block', exact: true }).click();
  await page.getByRole('menu').waitFor({ state: 'hidden' });
  await page.waitForFunction(
    (expected) => window.__noteforestTest.caretLocation()?.blockId === expected,
    blockId,
    { timeout: 10000 },
  );
}

async function moveCaretRight(characters) {
  // The menu's Edit block places the caret at the end of the body; the count
  // below is relative to the start of the text, so go there first.
  await page.keyboard.press('Meta+ArrowLeft');
  await page.waitForFunction(
    () => window.__noteforestTest.caretLocation()?.offset === 0,
    undefined,
    { timeout: 10000 },
  );
  for (let index = 0; index < characters; index += 1) {
    await page.keyboard.press('ArrowRight');
  }
  await page.waitForFunction(
    (expected) => window.__noteforestTest.caretLocation()?.offset === expected,
    characters,
    { timeout: 10000 },
  );
}

async function waitForCallout(parentId, quote) {
  await page.waitForSelector(
    `[data-callout-lane="${parentId}"] [data-callout-row="true"] .nf-callout-quote[data-anchor-quote="${quote}"]`,
    { state: 'visible', timeout: 10000 },
  );
}

describe('NoteForest M3f1 split/merge menu', () => {
  before(async () => {
    await rm(tempRoot, { recursive: true, force: true });
    await mkdir(tempRoot, { recursive: true });
  });

  afterEach(async () => {
    await h.quit();
  });

  after(async () => {
    assert.deepEqual(h.pageErrors, [], `renderer errors: ${h.pageErrors.join('; ')}`);
  });

  it('splits and merges an anchored block from the menu, moves the callout, and undoes', async () => {
    await launch(isolated('split-merge'));
    await h.setWindowSize(1440, 900);
    await page.evaluate(() => window.__noteforestTest.seed('demo'));
    await page.waitForSelector('.nf-editor[data-active="true"] [data-block-card]');
    await h.waitSaved();

    const document = await structure();
    const chapterId = document.chapters[0]?.id;
    assert.equal(typeof chapterId, 'string');
    const firstDemoId = document.chapters[0]?.topLevelBlockIds[0];
    assert.equal(typeof firstDemoId, 'string');

    const sourceId = 'm3f1-split-source';
    const targetId = 'm3f1-anchor-target';
    await addTopLevelBlock(ui, sourceId, {
      type: 'doc',
      children: [
        {
          type: 'paragraph',
          children: [{ type: 'text', text: 'Alpha anchor omega' }],
        },
      ],
    });
    await addTopLevelBlock(ui, targetId, {
      type: 'doc',
      children: [{ type: 'paragraph', children: [{ type: 'text', text: 'Anchored target' }] }],
    });

    const anchored = await applyCommand({
      type: 'anchor.create',
      anchorId: 'm3f1-anchor-omega',
      blockId: sourceId,
      kind: 'text',
      selector: { kind: 'text', quote: 'omega', occurrenceHint: 1 },
      binding: {
        kind: 'text',
        ranges: [{ nodePath: [0, 0], start: 13, end: 18 }],
      },
    });
    assert.equal(anchored.ok, true);
    await applyCommand({
      type: 'branch.create',
      sourceBlockId: sourceId,
      sourceAnchorId: 'm3f1-anchor-omega',
      targetBlockId: targetId,
      role: 'primary',
    });
    await waitForCallout(sourceId, 'omega');
    await h.waitCanonicalBlockCount(9);
    await h.waitBlockCount(9);
    // With the caret in a different block, the menu explains why split is
    // unavailable instead of silently doing nothing.
    await focusBlock(firstDemoId);
    await openBlockMenuFromGutter(sourceId);
    await page.getByRole('menuitem', { name: 'Organize' }).hover();
    const disabledSplit = page.getByRole('menuitem', { name: /^Split at caret/ });
    assert.equal(
      await disabledSplit.getAttribute('aria-disabled'),
      'true',
      'split is disabled when the caret is in another block',
    );
    // D-02.1: the label is fixed; the disabled reason is one shared sentence
    // instead of a glued `— {reason}` tail.
    assert.match(
      (await disabledSplit.textContent()) ?? '',
      /Place the caret in a text block\./,
    );
    assert.doesNotMatch((await disabledSplit.textContent()) ?? '', /caret is in a different block/);
    await closeMenu();

    // Place the caret after "Alpha " and split from the block menu.
    const beforeSplit = await structure();
    await focusBlock(sourceId);
    await moveCaretRight(6);
    const split = page.getByRole('menuitem', { name: 'Split at caret', exact: true });
    await openBlockMenuFromGutter(sourceId);
    await page.getByRole('menuitem', { name: 'Organize' }).hover();
    assert.equal(await split.getAttribute('aria-disabled'), null, 'split is enabled at the caret');
    await split.click();
    await h.waitCanonicalBlockCount(10);
    await h.waitBlockCount(10);

    const splitState = await structure();
    const newBlockId = Object.keys(splitState.blocks).find(
      (id) => beforeSplit.blocks[id] === undefined,
    );
    assert.equal(typeof newBlockId, 'string', 'split created a new block');
    assert.equal(splitState.chapters[0]?.topLevelBlockIds.at(-2), sourceId);
    assert.equal(splitState.chapters[0]?.topLevelBlockIds.at(-1), newBlockId);
    assert.equal(splitState.anchors['m3f1-anchor-omega']?.blockId, newBlockId);
    const anchoredBranch = Object.values(splitState.branches).find(
      (branch) => branch.source.anchorId === 'm3f1-anchor-omega',
    );
    assert.equal(anchoredBranch?.source.blockId, newBlockId);
    assert.equal(anchoredBranch?.targetBlockId, targetId);
    assert.equal(anchoredBranch?.role, 'primary');
    await h.waitSelected(newBlockId);
    await waitForCallout(newBlockId, 'omega');
    assert.equal(
      await page.locator(`[data-callout-lane="${sourceId}"]`).count(),
      0,
      'the callout lane left the original block',
    );

    await h.waitLayout({ blocks: 10 });
    await mkdir(artifactsPath('m3f1'), { recursive: true });
    await h.screenshot(artifactsPath('m3f1', 'split-merge-1440x900.png'), {
      width: 1440,
      height: 900,
    });

    // Merge the new block back into its previous top-level sibling.
    await openBlockMenuFromGutter(newBlockId);
    await page.getByRole('menuitem', { name: 'Organize' }).hover();
    const merge = page.getByRole('menuitem', { name: 'Merge with previous', exact: true });
    assert.equal(await merge.getAttribute('aria-disabled'), null, 'merge is legal');
    await merge.click();
    await h.waitCanonicalBlockCount(9);
    await h.waitBlockCount(9);
    await page.waitForSelector(`[data-block-card="${newBlockId}"]`, { state: 'detached' });
    const merged = await structure();
    assert.equal(merged.blocks[sourceId] !== undefined, true);
    assert.equal(merged.anchors['m3f1-anchor-omega']?.blockId, sourceId);
    await h.waitSelected(sourceId);
    await waitForCallout(sourceId, 'omega');

    // One undo restores the split state: both blocks and the moved callout.
    await page.keyboard.press('Meta+z');
    await h.waitCanonicalBlockCount(10);
    await h.waitBlockCount(10);
    const undone = await structure();
    assert.equal(undone.blocks[newBlockId] !== undefined, true);
    assert.equal(undone.anchors['m3f1-anchor-omega']?.blockId, newBlockId);
    await waitForCallout(newBlockId, 'omega');
    await h.waitSaved();
  });
});
}

{
// --- m3h5-leaf-delete.test.mjs ---
const tempRoot = artifactsPath('m3h5-ui');
const ui = createUiSession({ tempRoot });
const h = ui.harness;
const { isolated, applyCommand, structure, seedDemo, openBlockMenu, chooseMenuItem } = ui;
let page;

const LEAF_ID = 'm3h5-leaf';
const SOURCE_ID = 'm3h5-source';
const REFERENCE_ID = 'm3h5-reference';
const LEAF_TEXT = 'Leaf with external reference';
const SOURCE_TEXT = 'External reference source';

async function launch(overrides = {}) {
  page = await ui.launch(overrides);
}

async function linkReference(sourceId, targetId) {
  await applyCommand({
    type: 'branch.create',
    branchId: REFERENCE_ID,
    sourceBlockId: sourceId,
    targetBlockId: targetId,
    role: 'reference',
  });
  await page.waitForFunction(
    (id) => {
      const current = window.__noteforestTest.structure();
      return current?.branches?.[id]?.role === 'reference';
    },
    REFERENCE_ID,
    { timeout: 10000 },
  );
}

async function selectBlock(blockId) {
  // Only a click on the prose activates a block; the card itself can take the
  // click on its chrome, which leaves the selection unchanged.
  await page
    .locator(`.nf-editor[data-active="true"] [data-block-card="${blockId}"] .nf-block-prose`)
    .first()
    .click();
  await h.waitSelected(blockId);
}

async function pressDeleteShortcut() {
  await page.keyboard.press('Meta+Backspace');
}

async function waitForDeleteDialog() {
  const dialog = page.getByRole('dialog', { name: 'Delete block' });
  await dialog.waitFor();
  return dialog;
}

/** Record any dialog mount so a fast-path delete can prove none appeared. */
async function recordDialogs() {
  await page.evaluate(() => {
    window.__nfDeleteDialogs = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (!(node instanceof HTMLElement)) continue;
          if (node.matches('.nf-dialog') || node.querySelector('.nf-dialog') !== null) {
            window.__nfDeleteDialogs.push(node.textContent?.slice(0, 80) ?? 'dialog');
          }
        }
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    window.__nfDeleteObserver = observer;
  });
}

async function recordedDialogs() {
  return page.evaluate(() => window.__nfDeleteDialogs ?? []);
}

describe('NoteForest M3h5 leaf delete disclosure', () => {
  before(async () => {
    await rm(tempRoot, { recursive: true, force: true });
    await mkdir(tempRoot, { recursive: true });
  });

  afterEach(async () => {
    await h.quit();
  });

  after(async () => {
    assert.deepEqual(h.pageErrors, [], `renderer errors: ${h.pageErrors.join('; ')}`);
  });

  it('discloses external references before a keyboard leaf delete, cancels cleanly, and undoes exactly', async () => {
    await launch(isolated('leaf-references'));
    await h.setWindowSize(1440, 900);
    await seedDemo();

    const seeded = await structure();
    const chapterId = seeded.chapters[0].id;
    const chapterTitle = seeded.chapters[0].title ?? 'Untitled chapter';
    await addTopLevelBlock(ui, SOURCE_ID, textDoc(SOURCE_TEXT));
    await addTopLevelBlock(ui, LEAF_ID, textDoc(LEAF_TEXT));
    await h.waitLayout({ blocks: 9, arrows: 3 });
    await linkReference(SOURCE_ID, LEAF_ID);
    await page.locator(`[data-referenced-by-branch="${REFERENCE_ID}"]`).waitFor();

    const beforeDelete = await structure();
    assert.equal(beforeDelete.branches[REFERENCE_ID].role, 'reference');
    assert.equal(beforeDelete.branches[REFERENCE_ID].source.blockId, SOURCE_ID);
    assert.equal(beforeDelete.branches[REFERENCE_ID].targetBlockId, LEAF_ID);

    await selectBlock(LEAF_ID);
    await pressDeleteShortcut();

    const dialog = await waitForDeleteDialog();
    await page.locator('[data-delete-references="true"]').waitFor();
    assert.equal(
      await page.locator('[data-delete-reference]').count(),
      1,
      'the leaf discloses its one external reference',
    );
    const row = page.locator(`[data-delete-reference="${REFERENCE_ID}"]`);
    await row.waitFor();
    assert.equal(await row.getAttribute('data-delete-reference-source'), SOURCE_ID);
    assert.equal(await row.getAttribute('data-delete-reference-target'), LEAF_ID);
    assert.equal(await row.getAttribute('data-delete-reference-chapter'), chapterId);
    assert.equal(await row.getAttribute('data-delete-reference-role'), 'reference');
    const rowText = (await row.textContent()) ?? '';
    assert.ok(rowText.includes(SOURCE_TEXT), 'the reference source is named');
    assert.ok(rowText.includes(chapterTitle), 'the source chapter is named');
    assert.match(rowText, /Reference/);
    assert.ok(rowText.includes(LEAF_TEXT), 'the deleted target is named');
    const sectionText = (await page.locator('[data-delete-references="true"]').textContent()) ?? '';
    assert.match(sectionText, /will be removed/);
    assert.match(sectionText, /The source blocks stay/);
    assert.equal(
      await page.locator('input[name="delete-mode"]').count(),
      0,
      'a leaf shows no descendant choice',
    );
    assert.match((await dialog.textContent()) ?? '', /content are removed/);
    assert.deepEqual(await structure(), beforeDelete, 'opening the disclosure mutates nothing');

    await mkdir(artifactsPath('m3h5'), { recursive: true });
    await h.screenshot(artifactsPath('m3h5', 'leaf-delete-disclosure-1440x900.png'), {
      width: 1440,
      height: 900,
    });

    // Cancel mutates nothing and keeps the selection, so the same shortcut
    // reopens the disclosure instead of deleting the block.
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
    assert.deepEqual(await structure(), beforeDelete, 'cancel mutates nothing');
    await h.waitSelected(LEAF_ID);
    assert.equal(
      await page.locator(`.nf-editor[data-active="true"] [data-block-card="${LEAF_ID}"]`).count(),
      1,
    );
    await pressDeleteShortcut();
    await waitForDeleteDialog();
    await page.locator('[data-delete-references="true"]').waitFor();
    assert.deepEqual(await structure(), beforeDelete, 'the reopened disclosure mutates nothing');

    // Confirm uses the existing core delete: the leaf and its incoming
    // reference edge disappear, the source block stays.
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
    await h.waitCanonicalBlockCount(8);
    const afterDelete = await structure();
    assert.equal(afterDelete.blocks[LEAF_ID], undefined, 'the leaf is deleted');
    assert.equal(afterDelete.branches[REFERENCE_ID], undefined, 'the reference edge is deleted');
    assert.ok(afterDelete.blocks[SOURCE_ID] !== undefined, 'the reference source stays');
    assert.equal(await page.locator(`[data-block-card="${LEAF_ID}"]`).count(), 0);
    assert.equal(await page.locator(`[data-see-also-branch="${REFERENCE_ID}"]`).count(), 0);

    // One undo restores the exact graph, including the reference edge.
    await page.keyboard.press('Meta+z');
    await page.waitForFunction(
      ({ leafId, branchId }) => {
        const current = window.__noteforestTest.structure();
        return (
          current?.blocks?.[leafId] !== undefined && current?.branches?.[branchId] !== undefined
        );
      },
      { leafId: LEAF_ID, branchId: REFERENCE_ID },
      { timeout: 10000 },
    );
    assert.deepEqual(await structure(), beforeDelete, 'one undo restores the exact graph');
    await page.locator(`[data-referenced-by-branch="${REFERENCE_ID}"]`).waitFor();

    // The leaf block menu path reuses the same disclosure component and rows.
    await openBlockMenu(LEAF_ID);
    await chooseMenuItem(/Delete block/);
    await waitForDeleteDialog();
    await page.locator('[data-delete-references="true"]').waitFor();
    assert.equal(await page.locator('[data-delete-reference]').count(), 1);
    assert.equal(await page.locator(`[data-delete-reference="${REFERENCE_ID}"]`).count(), 1);
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByRole('dialog', { name: 'Delete block' }).waitFor({ state: 'detached' });
    assert.deepEqual(await structure(), beforeDelete, 'menu cancel mutates nothing');

    await page.keyboard.press('Meta+s');
    await h.waitSaved();
  });

  it('keeps the fast path for a leaf without external references', async () => {
    await launch(isolated('leaf-fast-path'));
    await h.setWindowSize(1440, 900);
    await seedDemo();

    await addTopLevelBlock(ui, LEAF_ID, textDoc('Plain leaf'));
    await h.waitLayout({ blocks: 8, arrows: 3 });
    const beforeDelete = await structure();
    await recordDialogs();

    await selectBlock(LEAF_ID);
    await pressDeleteShortcut();
    await h.waitCanonicalBlockCount(7);
    await h.waitBlockCount(7);

    assert.deepEqual(await recordedDialogs(), [], 'no delete dialog was mounted');
    assert.equal(
      await page.getByRole('dialog', { name: 'Delete block' }).count(),
      0,
      'the fast path shows no confirmation',
    );
    const afterDelete = await structure();
    assert.equal(afterDelete.blocks[LEAF_ID], undefined, 'the bare leaf is deleted');
    assert.equal(
      Object.keys(afterDelete.branches).length,
      Object.keys(beforeDelete.branches).length,
      'no reference edge existed or changed',
    );

    await mkdir(artifactsPath('m3h5'), { recursive: true });
    await h.screenshot(artifactsPath('m3h5', 'leaf-delete-fast-path-1440x900.png'), {
      width: 1440,
      height: 900,
    });

    await page.keyboard.press('Meta+z');
    await page.waitForFunction(
      (leafId) => window.__noteforestTest.structure()?.blocks?.[leafId] !== undefined,
      LEAF_ID,
      { timeout: 10000 },
    );
    assert.deepEqual(await structure(), beforeDelete, 'one undo restores the bare leaf');

    await page.keyboard.press('Meta+s');
    await h.waitSaved();
  });
});
}
