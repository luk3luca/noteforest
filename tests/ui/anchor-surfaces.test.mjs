import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { artifactsPath, waitUntil } from '../support/harness.mjs';
import { createUiSession } from '../support/ui-session.mjs';
import { addTopLevelBlock, textDoc } from '../support/fixtures.mjs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { writePagePackage } from '../support/page-fixtures.mjs';
import { anchorReviewDocument, REVIEW_ASSET_FILES, REVIEW_BLOCK_IDS } from '../support/anchor-review-fixture.mjs';
import { inspectPdfFile, textContains } from '../../scripts/lib/pdf.mjs';

{
// --- m3-code-anchor.test.mjs ---
const tempRoot = artifactsPath('m3c3a-ui');
const ui = createUiSession({ tempRoot });
const h = ui.harness;
const { isolated, structure, seedDemo } = ui;
let page;

const CODE_TEXT =
  "values = eigvals(A) + eigvals(B)  # stable eigenvalues of the symmetric matrix\nprint('done')";
const FIRST_LINE = CODE_TEXT.split('\n')[0];

async function launch(overrides = {}) {
  page = await ui.launch(overrides);
}

function codePre(parentId) {
  return page.locator(`[data-block-card="${parentId}"] pre[data-anchor-kind="code"]`).first();
}

async function selectCodeCharacters(parentId, count, skip = 0) {
  // Continuous mounts one live editor per active block. The parent loses the
  // editor after a branch (the new child is focused), so activate it again before
  // looking for node-view chrome or driving a keyboard selection.
  const card = page.locator(`[data-block-card="${parentId}"]`);
  await card.scrollIntoViewIfNeeded();
  await card.locator('.nf-block-prose p').first().click();
  await page.waitForSelector(`[data-block-card="${parentId}"] [data-code-language-input]`, {
    timeout: 10000,
  });
  const pre = codePre(parentId);
  await pre.waitFor();
  // A previous wide selection may have scrolled the <pre>; reset it so the
  // click lands at the first character, then move by keyboard from line start.
  await pre.evaluate((element) => {
    element.scrollLeft = 0;
  });
  await pre.locator('code').click({ position: { x: 2, y: 8 } });
  await page.keyboard.press('Home');
  for (let index = 0; index < skip; index += 1) {
    await page.keyboard.press('ArrowRight');
  }
  await page.keyboard.down('Shift');
  for (let index = 0; index < count; index += 1) {
    await page.keyboard.press('ArrowRight');
  }
  await page.keyboard.up('Shift');
  // Keyboard selection updates the DOM first; ProseMirror syncs the text
  // selection on the next selectionchange. The Branch bubble is the visible
  // signal that the editor state is ready, not a fixed delay.
  await page
    .locator('[data-testid="selection-toolbar"] [data-action="branch-from-selection"]')
    .waitFor({ state: 'visible', timeout: 10000 });
}

async function waitForCodeBinding(parentId, anchorId) {
  await page.waitForFunction(
    ({ blockId, anchorId: expected }) => {
      const card = document.querySelector(
        `.nf-editor[data-active="true"] [data-block-card="${blockId}"]`,
      );
      const blocks = card?.querySelectorAll('pre[data-anchor-kind="code"][data-anchor-ids]');
      if (blocks === null || blocks === undefined) return false;
      return [...blocks].some((block) =>
        (block.getAttribute('data-anchor-ids') ?? '').split(',').includes(expected),
      );
    },
    { blockId: parentId, anchorId },
    { timeout: 10000 },
  );
}

async function waitForCodeMarker(anchorId) {
  await page.waitForFunction(
    (expected) => {
      const marker = document.querySelector(`[data-code-anchor-id="${expected}"]`);
      if (marker === null) return false;
      const rect = marker.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    },
    anchorId,
    { timeout: 10000 },
  );
}

async function waitForCodeHighlight(anchorId) {
  await page.waitForFunction(
    (expected) => {
      const highlight = document.querySelector(`[data-code-anchor-range="${expected}"]`);
      if (highlight === null) return false;
      const rect = highlight.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    },
    anchorId,
    { timeout: 10000 },
  );
}

describe('NoteForest M3c3a code range anchors', () => {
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

  it('branches from a code range, undoes once, warns on repeated quotes, and reloads', async () => {
    const env = isolated('code-anchor');
    await launch(env);
    await h.setWindowSize(1440, 900);
    await seedDemo();

    const parentId = 'm3c3a-code-parent';
    await addTopLevelBlock(ui, parentId, {
      type: 'doc',
      children: [
        { type: 'paragraph', children: [{ type: 'text', text: 'Code range source' }] },
        {
          type: 'codeBlock',
          attrs: { language: 'python' },
          children: [{ type: 'text', text: CODE_TEXT }],
        },
      ],
    });
    await h.waitLayout({ blocks: 8, arrows: 3 });
    const before = await structure();

    // Select the first line with real keyboard events inside the editable code
    // block, then use the M3 branch shortcut.
    await selectCodeCharacters(parentId, FIRST_LINE.length);
    await page.keyboard.press('Meta+Shift+Enter');
    await h.waitCanonicalBlockCount(9);
    await h.waitBlockCount(9);
    await h.waitLayout({ blocks: 9, arrows: 4 });

    const created = await structure();
    const anchorId = Object.keys(created.anchors).find(
      (id) => created.anchors[id].kind === 'code',
    );
    assert.equal(typeof anchorId, 'string');
    const anchor = created.anchors[anchorId];
    assert.equal(anchor.blockId, parentId);
    assert.equal(anchor.kind, 'code');
    assert.equal(anchor.quote, FIRST_LINE);
    assert.equal(anchor.occurrenceHint, 1);
    assert.deepEqual(anchor.selector, {
      kind: 'code',
      quote: FIRST_LINE,
      form: 'range',
      suffix: "\nprint('done')",
      occurrenceHint: 1,
      startOffset: 0,
      endOffset: FIRST_LINE.length,
      lineStart: 1,
      lineEnd: 1,
    });
    assert.deepEqual(
      created.blocks[parentId].content.children[1].attrs.anchorIds,
      [anchorId],
      'the code range binds through anchorIds on the codeBlock node',
    );
    const branch = Object.values(created.branches).find(
      (candidate) => candidate.source.anchorId === anchorId,
    );
    assert.equal(branch?.role, 'primary');
    assert.equal(branch?.source.blockId, parentId);
    const childId = branch?.targetBlockId;
    assert.equal(typeof childId, 'string');

    await waitForCodeBinding(parentId, anchorId);
    const pre = codePre(parentId);
    assert.equal(await pre.getAttribute('data-anchor-kind'), 'code');
    await waitForCodeMarker(anchorId);
    const marker = page.locator(`[data-code-anchor-id="${anchorId}"]`);
    assert.equal(await marker.getAttribute('data-code-anchor-line'), '1');
    const markerBox = await marker.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return { width: rect.width, height: rect.height };
    });
    assert.ok(markerBox.width > 0 && markerBox.height > 0, 'the gutter marker is visible');

    const highlights = page.locator(`[data-code-anchor-range="${anchorId}"]`);
    assert.ok((await highlights.count()) >= 1, 'the first selected line is highlighted');
    await waitForCodeHighlight(anchorId);
    const firstHighlight = await highlights.first().evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return { width: rect.width, height: rect.height };
    });
    assert.ok(
      firstHighlight.width > 0 && firstHighlight.height > 0,
      'the code range highlight has a visible rectangle',
    );

    const callout = page.locator(`[data-callout-row="true"][data-anchor-id="${anchorId}"]`);
    await callout.waitFor();
    const quoteChip = callout.locator('.nf-callout-quote');
    assert.equal(await quoteChip.getAttribute('data-anchor-kind'), 'code');
    // The callout data attribute is the display quote: whitespace is collapsed
    // and capped for the chip, while the canonical selector keeps the exact
    // multi-line code source.
    const displayQuote = await quoteChip.getAttribute('data-anchor-quote');
    assert.ok(displayQuote.startsWith(FIRST_LINE.replace(/\s+/g, ' ').trim().slice(0, 40)));
    assert.ok(displayQuote.endsWith('…'), 'the callout quote is capped');
    assert.equal(await quoteChip.getAttribute('data-anchor-state'), 'resolved');
    const chipText = (await quoteChip.locator('.nf-callout-quote-text').textContent())?.trim();
    assert.ok(chipText.length < FIRST_LINE.length, 'the code quote chip is truncated');
    assert.ok(chipText.endsWith('…'), 'the truncated code quote ends with an ellipsis');
    // Code keeps the mono face; the chip itself is a squared control.
    assert.match(
      await quoteChip.locator('.nf-callout-quote-code').evaluate((el) => getComputedStyle(el).fontFamily),
      /mono/i,
    );
    assert.equal(await quoteChip.evaluate((el) => getComputedStyle(el).borderRadius), '3px');

    // The child is focused after the branch.
    await page.waitForFunction(
      (expected) => {
        const current = window.__noteforestTest.state();
        const runtime = current.runtimes.find((item) => item.packagePath === current.activeTab);
        return runtime?.selectedBlockId === expected;
      },
      childId,
      { timeout: 10000 },
    );

    // One ⌘Z removes the child, branch and new anchor exactly; redo keeps IDs.
    await page.keyboard.press('Meta+z');
    await h.waitCanonicalBlockCount(8);
    await h.waitBlockCount(8);
    assert.deepEqual(await structure(), before);
    await page.waitForSelector(`[data-code-anchor-id="${anchorId}"]`, { state: 'detached' });

    await page.keyboard.press('Meta+Shift+z');
    await h.waitCanonicalBlockCount(9);
    const redone = await structure();
    assert.deepEqual(redone.anchors[anchorId], created.anchors[anchorId]);
    assert.deepEqual(redone.branches[branch.id], created.branches[branch.id]);
    await waitForCodeMarker(anchorId);

    // A repeated quote is created but immediately ambiguous: the offset and
    // context hints rank the candidates and never pick one.
    await selectCodeCharacters(parentId, 'eigvals'.length, FIRST_LINE.indexOf('eigvals'));
    await page.keyboard.press('Meta+Shift+Enter');
    await h.waitCanonicalBlockCount(10);
    await h.waitBlockCount(10);
    await h.waitLayout({ blocks: 10, arrows: 5 });

    const repeated = await structure();
    assert.equal(Object.keys(repeated.anchors).length, 2);
    const repeatedAnchorId = Object.keys(repeated.anchors).find((id) => id !== anchorId);
    assert.equal(typeof repeatedAnchorId, 'string');
    const codePoints = Array.from(CODE_TEXT);
    const secondStart = FIRST_LINE.indexOf('eigvals');
    const secondEnd = secondStart + 'eigvals'.length;
    const secondPrefix = codePoints
      .slice(Math.max(0, secondStart - 32), secondStart)
      .join('');
    const secondSuffix = codePoints.slice(secondEnd, secondEnd + 32).join('');
    assert.deepEqual(repeated.anchors[repeatedAnchorId].selector, {
      kind: 'code',
      quote: 'eigvals',
      form: 'range',
      ...(secondPrefix.length === 0 ? {} : { prefix: secondPrefix }),
      suffix: secondSuffix,
      occurrenceHint: 1,
      startOffset: secondStart,
      endOffset: secondEnd,
      lineStart: 1,
      lineEnd: 1,
    });
    assert.deepEqual(
      repeated.blocks[parentId].content.children[1].attrs.anchorIds.sort(),
      [anchorId, repeatedAnchorId].sort(),
    );

    const repeatedCallout = page.locator(
      `[data-callout-row="true"][data-anchor-id="${repeatedAnchorId}"]`,
    );
    await repeatedCallout.waitFor();
    const repeatedChip = repeatedCallout.locator('.nf-callout-quote');
    assert.equal(await repeatedChip.getAttribute('data-anchor-state'), 'ambiguous');
    assert.equal(
      (await repeatedChip.locator('.nf-callout-quote-text').textContent())?.trim(),
      'eigvals',
    );
    assert.equal(
      (await repeatedCallout.locator('.nf-callout-state').textContent())?.trim(),
      'Ambiguous',
    );
    const warning = page.locator(`[data-anchor-warning="${repeatedAnchorId}"]`);
    await warning.waitFor();
    assert.equal(await warning.getAttribute('data-anchor-state'), 'ambiguous');
    assert.equal((await warning.textContent())?.trim(), 'Ambiguous anchor');
    // Ambiguous code anchors keep their callout and warning but do not pretend
    // to have one precise range highlight.
    assert.equal(
      await page.locator(`[data-code-anchor-range="${repeatedAnchorId}"]`).count(),
      0,
    );

    // Screenshot evidence: resolved code range plus ambiguous repeated quote.
    await mkdir(artifactsPath('m3c3a'), { recursive: true });
    await page.locator(`[data-callout-lane="${parentId}"]`).scrollIntoViewIfNeeded();
    await h.waitLayout({ blocks: 10, arrows: 5 });
    await h.screenshot(artifactsPath('m3c3a', 'code-anchor-1440x900.png'), {
      width: 1440,
      height: 900,
    });

    // Save and reload: both anchors, selectors, states and markers survive.
    await page.keyboard.press('Meta+s');
    await h.waitSaved();
    await h.quit();
    await launch(env);
    await page.waitForSelector('.nf-editor[data-active="true"] [data-block-card]');
    await waitForCodeBinding(parentId, anchorId);
    await waitForCodeBinding(parentId, repeatedAnchorId);
    await waitForCodeMarker(anchorId);
    await page.waitForFunction(
      (id) =>
        document.querySelectorAll(`[data-callout-lane="${id}"] [data-callout-row="true"]`)
          .length === 2,
      parentId,
      { timeout: 10000 },
    );

    const reloaded = await structure();
    assert.deepEqual(reloaded.anchors[anchorId], created.anchors[anchorId]);
    assert.deepEqual(reloaded.anchors[repeatedAnchorId], repeated.anchors[repeatedAnchorId]);
    assert.equal(Object.keys(reloaded.branches).length, Object.keys(repeated.branches).length);
    assert.equal(
      await page
        .locator(`[data-callout-row="true"][data-anchor-id="${repeatedAnchorId}"] .nf-callout-quote`)
        .getAttribute('data-anchor-state'),
      'ambiguous',
    );

    // The code block stays an editable prose surface after reload: a fresh
    // keyboard selection still reaches the code text and its gutter marker.
    await selectCodeCharacters(parentId, 'values'.length);
    assert.equal(
      await page.evaluate(() => window.getSelection()?.toString() ?? ''),
      'values',
    );
    assert.equal(
      await codePre(parentId).evaluate((element) =>
        element.closest('[contenteditable]')?.getAttribute('contenteditable'),
      ),
      'true',
    );

    await page.keyboard.press('Meta+s');
    await h.waitSaved();
  });
});
}

{
// --- m3-anchor-outline.test.mjs ---
const tempRoot = artifactsPath('m3b2b-ui');
const ui = createUiSession({ tempRoot });
const h = ui.harness;
const {
  isolated,
  applyCommand,
  structure,
  seedDemo,
  createAnchoredChild: createAnchoredChildBranch,
  createDirectChild,
} = ui;
let page;

async function launch(overrides = {}) {
  page = await ui.launch(overrides);
}

async function createAnchoredChild(parentId, word, label) {
  const { blockId, anchorId } = await createAnchoredChildBranch(parentId, word);
  await applyCommand({
    type: 'block.editContent',
    blockId,
    content: textDoc(label),
  });
  await page.waitForSelector(`[data-block-card="${blockId}"]`);
  return { blockId, anchorId };
}

async function outlineAnchorSnapshot() {
  return page.evaluate(() => {
    const rows = [...document.querySelectorAll('.nf-sidebar .nf-tree-anchor-row')];
    return rows.map((row) => ({
      id: row.getAttribute('data-block-id'),
      anchorId: row.getAttribute('data-anchor-id'),
      group: row.getAttribute('data-anchor-group'),
      first: row.getAttribute('data-anchor-first'),
      last: row.getAttribute('data-anchor-last'),
      selected: row.getAttribute('data-anchor-selected'),
      state: row.getAttribute('data-anchor-state'),
      branchCount: row.querySelector('[data-anchor-branch-count]')?.textContent?.trim() ?? null,
      prefix: row.querySelector('.nf-tree-anchor-prefix')?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
      label: row.querySelector('.nf-tree-label')?.textContent?.trim() ?? '',
      padding: getComputedStyle(row).paddingInlineStart,
      border: getComputedStyle(row).borderInlineStartWidth,
    }));
  });
}

async function waitForOutlineRows(count) {
  await page.waitForFunction(
    (expected) => document.querySelectorAll('.nf-sidebar .nf-tree-anchor-row').length === expected,
    count,
    { timeout: 10000 },
  );
}

describe('NoteForest M3b2b anchored outline', () => {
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

  it('shows anchored outline rows, cycles markers, and keeps callouts in the hidden count', async () => {
    await launch(isolated('outline'));
    await h.setWindowSize(1440, 900);
    await seedDemo();
    await ui.showOutline();

    const parentCard = h
      .activeEditor()
      .locator('[data-block-card]', { hasText: 'Take the symmetric matrix below' })
      .first();
    const parentId = await parentCard.getAttribute('data-block-card');
    assert.equal(typeof parentId, 'string');

    const symOne = await createAnchoredChild(parentId, 'symmetric', 'Symmetric branch one');
    const symTwo = await createAnchoredChild(parentId, 'symmetric', 'Symmetric branch two');
    const eigenvalue = await createAnchoredChild(parentId, 'eigenvalues', 'Eigenvalue branch');
    assert.equal(symOne.anchorId, symTwo.anchorId, 'branching the same span reuses its anchor');
    assert.notEqual(symOne.anchorId, eigenvalue.anchorId);

    const directId = 'm3b2b-direct-child';
    await createDirectChild(parentId, directId, 'Direct child after the lane');
    await h.waitLayout({ blocks: 11, arrows: 7 });
    await waitForOutlineRows(3);

    const canonical = await structure();
    const anchoredBranches = Object.values(canonical.branches)
      .filter((branch) => branch.source.blockId === parentId && branch.source.anchorId !== undefined)
      .sort((left, right) => (left.source.anchorId < right.source.anchorId ? -1 : 1));
    assert.equal(anchoredBranches.length, 3);

    const rows = await outlineAnchorSnapshot();
    assert.deepEqual(
      rows.map((row) => row.id),
      [symOne.blockId, symTwo.blockId, eigenvalue.blockId],
      'anchored rows follow anchor start then branch order, before the direct child',
    );
    assert.deepEqual(
      rows.map((row) => row.prefix),
      ['↳ “symmetric”', '↳ “symmetric”', '↳ “eigenvalues”'],
      'rows carry the quote prefix',
    );
    assert.deepEqual(
      rows.map((row) => row.label),
      ['Symmetric branch one', 'Symmetric branch two', 'Eigenvalue branch'],
    );
    assert.deepEqual(
      rows.map((row) => row.branchCount),
      ['2', '2', null],
      'the rows from one anchor show the branch count',
    );
    assert.deepEqual(rows.map((row) => row.group), [
      symOne.anchorId,
      symOne.anchorId,
      eigenvalue.anchorId,
    ]);
    assert.deepEqual(rows.map((row) => row.first), ['true', 'false', 'true']);
    assert.deepEqual(rows.map((row) => row.last), ['false', 'true', 'true']);
    assert.ok(
      rows.every((row) => Number.parseFloat(row.border) === 0),
      'anchored rows have no left accent rule',
    );

    const directPadding = await page.evaluate((id) => {
      const row = document.querySelector(`.nf-sidebar .nf-tree-row[data-block-id="${id}"]`);
      return getComputedStyle(row).paddingInlineStart;
    }, directId);
    assert.equal(rows[0].padding, directPadding, 'anchored rows use the direct-child indentation');

    const sourceRow = page.locator(`.nf-sidebar .nf-tree-row[data-block-id="${parentId}"]`);
    assert.equal(
      await sourceRow.locator('[data-anchor-count]').getAttribute('data-anchor-count'),
      '2',
      'the source row counts distinct anchors',
    );
    assert.equal(
      await sourceRow.locator('[data-anchor-warning-count]').count(),
      0,
      'resolved anchors show no warning chip',
    );

    // Selecting an anchored outline row focuses its target and highlights the
    // source quote/anchor.
    await page.locator(`.nf-sidebar .nf-tree-anchor-row[data-block-id="${symTwo.blockId}"]`).click();
    await page.waitForFunction(
      ({ blockId, anchorId }) => {
        const current = window.__noteforestTest.state();
        const runtime = current.runtimes.find((item) => item.packagePath === current.activeTab);
        return (
          runtime?.selectedBlockId === blockId &&
          runtime?.selectedAnchor?.anchorId === anchorId &&
          runtime?.selectedAnchor?.targetBlockId === blockId
        );
      },
      { blockId: symTwo.blockId, anchorId: symOne.anchorId },
      { timeout: 10000 },
    );
    assert.equal(
      await page.locator(`[data-block-card="${parentId}"] .nf-anchor-mark[data-anchor-selected="true"]`).count(),
      1,
      'the anchor span is highlighted on the source block',
    );
    assert.equal(
      await page
        .locator(`[data-block-card="${symTwo.blockId}"] .nf-callout-quote[data-anchor-selected="true"]`)
        .count(),
      1,
      'the selected branch quote is highlighted',
    );
    assert.equal(
      await page
        .locator(`[data-block-card="${symOne.blockId}"] .nf-callout-quote[data-anchor-selected="true"]`)
        .count(),
      0,
      'sibling branches from the same anchor stay unselected',
    );

    // The anchor chip is a squared control, not a pill: selected uses the
    // accent-soft fill with an accent-strong inset border; hover uses border-2.
    const selectedChip = page.locator(
      `[data-block-card="${symTwo.blockId}"] .nf-callout-quote`,
    );
    const selectedStyle = await selectedChip.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        radius: style.borderRadius,
        background: style.backgroundColor,
        shadow: style.boxShadow,
      };
    });
    assert.equal(selectedStyle.radius, '3px', 'the chip uses the control radius');
    assert.equal(selectedStyle.background, 'rgb(38, 49, 60)', 'selected chip uses accent-soft');
    assert.match(selectedStyle.shadow, /rgb\(185, 208, 230\)/, 'selected chip has the accent-strong inset border');

    // Repro: an explicit block selection in the canvas clears the anchor even
    // when the block is the anchor's own source. Exactly one row stays selected.
    await page
      .locator(`[data-block-card="${parentId}"] .nf-block-prose`)
      .first()
      .click();
    await page.waitForFunction(
      (blockId) => {
        const current = window.__noteforestTest.state();
        const runtime = current.runtimes.find((item) => item.packagePath === current.activeTab);
        return runtime?.selectedBlockId === blockId && runtime?.selectedAnchor === null;
      },
      parentId,
      { timeout: 10000 },
    );
    assert.equal(
      await page.locator('.nf-sidebar .nf-tree-anchor-row[data-anchor-selected="true"]').count(),
      0,
      'the anchor row clears when its source block is selected',
    );
    assert.equal(
      await page.locator('.nf-sidebar .nf-tree-item[data-selected]').count(),
      1,
      'exactly one block row stays selected',
    );
    assert.equal(
      await page.locator('[data-block-card] [data-anchor-selected="true"]').count(),
      0,
      'no editor anchor highlight survives the block selection',
    );

    // The same holds when the anchor's branch target is selected in the canvas.
    await page.locator(`.nf-sidebar .nf-tree-anchor-row[data-block-id="${symTwo.blockId}"]`).click();
    await page.waitForFunction(
      ({ anchorId, target }) => {
        const current = window.__noteforestTest.state();
        const runtime = current.runtimes.find((item) => item.packagePath === current.activeTab);
        return runtime?.selectedAnchor?.anchorId === anchorId && runtime?.selectedAnchor?.targetBlockId === target;
      },
      { anchorId: symOne.anchorId, target: symTwo.blockId },
      { timeout: 10000 },
    );
    const anchorShadow = await page
      .locator('.nf-sidebar .nf-tree-anchor-row[data-anchor-selected="true"]')
      .evaluate((element) => getComputedStyle(element).boxShadow);
    assert.match(anchorShadow, /0px 0px 0px 1px inset/, 'the selected anchor row uses the full-row ring');
    assert.doesNotMatch(anchorShadow, /2px 0px/, 'the selected anchor row has no left stripe');
    await page
      .locator(`[data-block-card="${symTwo.blockId}"] .nf-block-prose`)
      .first()
      .click();
    await page.waitForFunction(
      ({ blockId }) => {
        const current = window.__noteforestTest.state();
        const runtime = current.runtimes.find((item) => item.packagePath === current.activeTab);
        return runtime?.selectedBlockId === blockId && runtime?.selectedAnchor === null;
      },
      { blockId: symTwo.blockId },
      { timeout: 10000 },
    );
    assert.equal(
      await page.locator('.nf-sidebar .nf-tree-anchor-row[data-anchor-selected="true"]').count(),
      0,
      'the anchor row clears when its target block is selected',
    );

    const siblingChip = page.locator(`[data-block-card="${symOne.blockId}"] .nf-callout-quote`);
    await siblingChip.hover();
    assert.equal(
      await siblingChip.evaluate((element) => getComputedStyle(element).borderColor),
      'rgb(110, 115, 122)',
      'hover promotes the boundary to border-2',
    );
    await page.mouse.move(4, 4);
    await h.screenshot(artifactsPath('m3b2b', 'anchor-chip-dark-1440x900.png'));
    const darkApp = (await page.evaluate(() => window.__noteforestTest.settings())).app;
    await page.evaluate(async (app) => {
      await window.__noteforestTest.setSettings({
        page: app.page,
        appearance: { ...app.appearance, theme: 'light' },
      });
    }, darkApp);
    await page.waitForSelector('html[data-theme="light"]');
    await h.screenshot(artifactsPath('m3b2b', 'anchor-chip-light-1440x900.png'));
    const lightApp = (await page.evaluate(() => window.__noteforestTest.settings())).app;
    await page.evaluate(async (app) => {
      await window.__noteforestTest.setSettings({
        page: app.page,
        appearance: { ...app.appearance, theme: 'dark' },
      });
    }, lightApp);
    await page.waitForSelector('html[data-theme="dark"]');

    // Collapsing the parent hides the callout lane and its subtrees, and the
    // hidden count includes the anchored children.
    const port = page.locator(`[data-branch-port="${parentId}"]`);
    assert.equal(await port.locator('.nf-port-dot').innerText(), '4');
    await port.click();
    await page.waitForFunction(
      (id) =>
        document.querySelector(`[data-block-card="${id}"]`)?.getAttribute('data-collapsed') === 'true',
      parentId,
      { timeout: 10000 },
    );
    await page.waitForFunction(
      (id) => {
        const lane = document.querySelector(`[data-callout-lane="${id}"]`);
        return lane === null || lane.getClientRects().length === 0;
      },
      parentId,
      { timeout: 10000 },
    );
    await page.waitForFunction(
      () => document.querySelectorAll('.nf-sidebar .nf-tree-anchor-row').length === 0,
      undefined,
      { timeout: 10000 },
    );
    assert.equal(
      await page.locator(`[data-branch-port="${parentId}"] .nf-port-dot`).innerText(),
      '4',
      'the collapsed port reports every hidden primary child',
    );

    // Navigating to a hidden callout from the palette expands ancestors and
    // focuses the block.
    await page.keyboard.press('Meta+k');
    await page.waitForSelector('.nf-palette');
    await page.locator('.nf-palette-input').fill('Symmetric branch one');
    const paletteItem = page.locator('.nf-palette-item', { hasText: 'Symmetric branch one' }).first();
    await paletteItem.waitFor({ state: 'visible', timeout: 10000 });
    await paletteItem.click();
    await page.waitForFunction(
      ({ parent, child }) => {
        const current = window.__noteforestTest.state();
        const runtime = current.runtimes.find((item) => item.packagePath === current.activeTab);
        return (
          runtime?.selectedBlockId === child && !runtime?.collapsed?.includes(parent)
        );
      },
      { parent: parentId, child: symOne.blockId },
      { timeout: 10000 },
    );
    await waitForOutlineRows(3);
    assert.ok(
      await page.locator(`[data-callout-lane="${parentId}"]`).isVisible(),
      'the callout lane is restored after expanding ancestors',
    );

    // The marker is a real button on the selected, non-editing block. Focus the
    // parent through the palette so the caret lands in its prose, then Escape
    // to the selected-but-not-editing state.
    await page.locator('.nf-sidebar-search').click();
    await page.waitForSelector('.nf-palette');
    await page.locator('.nf-palette-input').fill('Worked example');
    const parentItem = page.locator('.nf-palette-item', { hasText: 'Worked example' }).first();
    await parentItem.waitFor({ state: 'visible', timeout: 10000 });
    await parentItem.click();
    await page.waitForFunction(
      (parent) => {
        const current = window.__noteforestTest.state();
        const runtime = current.runtimes.find((item) => item.packagePath === current.activeTab);
        return runtime?.selectedBlockId === parent;
      },
      parentId,
      { timeout: 10000 },
    );
    await page.keyboard.press('Escape');
    const marker = page.locator(
      `[data-block-card="${parentId}"] [data-anchor-marker-id="${symOne.anchorId}"]`,
    );
    await marker.waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(
      await marker.getAttribute('aria-label'),
      'Anchor: “symmetric”, 2 branches',
      'the marker exposes an accessible label',
    );
    await marker.click();
    await page.waitForFunction(
      ({ anchorId, target }) => {
        const current = window.__noteforestTest.state();
        const runtime = current.runtimes.find((item) => item.packagePath === current.activeTab);
        return runtime?.selectedAnchor?.anchorId === anchorId && runtime?.selectedAnchor?.targetBlockId === target;
      },
      { anchorId: symOne.anchorId, target: symOne.blockId },
      { timeout: 10000 },
    );
    await marker.click();
    await page.waitForFunction(
      ({ anchorId, target }) => {
        const current = window.__noteforestTest.state();
        const runtime = current.runtimes.find((item) => item.packagePath === current.activeTab);
        return runtime?.selectedAnchor?.anchorId === anchorId && runtime?.selectedAnchor?.targetBlockId === target;
      },
      { anchorId: symOne.anchorId, target: symTwo.blockId },
      { timeout: 10000 },
    );

    // The callout quote chip selects the parent anchor.
    await page.locator(`[data-block-card="${symTwo.blockId}"] .nf-callout-quote`).click();
    await page.waitForFunction(
      ({ parent, anchorId }) => {
        const current = window.__noteforestTest.state();
        const runtime = current.runtimes.find((item) => item.packagePath === current.activeTab);
        return (
          runtime?.selectedBlockId === parent && runtime?.selectedAnchor?.anchorId === anchorId
        );
      },
      { parent: parentId, anchorId: symOne.anchorId },
      { timeout: 10000 },
    );
    assert.equal(
      await page.locator(`[data-block-card="${parentId}"] .nf-anchor-mark[data-anchor-selected="true"]`).count(),
      1,
    );

    // Every pointer action has a menu equivalent: the block menu selects and
    // cycles anchored branches without a new global keybinding.
    await parentCard.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Links & Anchors' }).hover();
    await page
      .getByRole('menuitem', { name: 'Select anchor “symmetric”' })
      .waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(
      await page.getByRole('menuitem', { name: 'Next branch from “symmetric”' }).count(),
      1,
      'the block menu offers the branch-cycle path',
    );
    await page.keyboard.press('Escape');
    await page.waitForSelector('.nf-menu', { state: 'detached' });

    await page.keyboard.press('Meta+s');
    await h.waitSaved();
    await parentCard.scrollIntoViewIfNeeded();
    await h.waitLayout({ blocks: 11, arrows: 7 });
    await mkdir(artifactsPath('m3b2b'), { recursive: true });
    await h.screenshot(artifactsPath('m3b2b', 'anchor-outline-1440x900.png'), {
      width: 1440,
      height: 900,
    });

    // Breaking the span keeps every branch and turns the source/rows into
    // warning chips; repair UX is M3e.
    await applyCommand({
      type: 'block.editContent',
      blockId: parentId,
      content: {
        type: 'doc',
        children: [
          {
            type: 'paragraph',
            children: [{ type: 'text', text: 'The span was rewritten without the anchored words.' }],
          },
        ],
      },
    });
    await page.waitForSelector(
      `.nf-sidebar .nf-tree-row[data-block-id="${parentId}"] [data-anchor-warning-count="2"]`,
      { timeout: 10000 },
    );
    await page.waitForFunction(
      (count) =>
        document.querySelectorAll('.nf-callout-state[data-anchor-state="broken"]').length === count,
      3,
      { timeout: 10000 },
    );
    const brokenRows = await outlineAnchorSnapshot();
    assert.deepEqual(
      brokenRows.map((row) => row.state),
      ['broken', 'broken', 'broken'],
      'each anchored row reports the broken state',
    );
    assert.deepEqual(
      brokenRows
        .filter((row) => row.anchorId === symOne.anchorId)
        .map((row) => row.branchCount),
      ['2', '2'],
      'the two branches of a broken anchor keep their count and group',
    );
    assert.equal(
      await page.locator('.nf-callout-state[data-anchor-state="broken"]').count(),
      3,
      'the callout lane keeps all broken callouts visible',
    );
  });
});
}

{
// --- m5a-anchor-resolution-review.test.mjs ---
const BEFORE = process.env.ANCHOR_REVIEW_BEFORE === '1';
const PREFIX = BEFORE ? 'before' : 'after';
const tempRoot = artifactsPath('m5a-anchor-review');
const outputDir = artifactsPath('anchor-review');
const ui = createUiSession({ tempRoot });
const h = ui.harness;
let page;

const IDS = REVIEW_BLOCK_IDS;

async function launch() {
  page = await ui.launch(ui.isolated('m5a-anchor-review'));
  await h.setWindowSize(1440, 1000);
}

async function openReviewPackage() {
  const packagePath = await writePagePackage(
    ui.isolated('m5a-anchor-review').NOTEFOREST_LIBRARY,
    'anchor-review',
    anchorReviewDocument(),
    REVIEW_ASSET_FILES,
  );
  const opened = await page.evaluate(
    (path) => window.__noteforestTest.openPath(path),
    packagePath,
  );
  assert.equal(opened, true, 'review fixture opens');
  await page.waitForFunction(
    (path) => window.__noteforestTest.state().activeTab === path,
    packagePath,
    { timeout: 10000 },
  );
  await page.waitForSelector('.nf-editor[data-active="true"] [data-block-card]');
  await h.waitSaved();
  return packagePath;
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
    { timeout: 30000 },
  );
}

async function showPageRead() {
  await page.keyboard.press('Meta+3');
  await page.waitForSelector('.nf-editor[data-active="true"] .nf-page-view');
  await waitPageReady();
  await ui.ensureInteractionMode('read');
  await waitPageReady();
}

async function pageWarnings() {
  return page.evaluate(() => {
    const fragments = [
      ...document.querySelectorAll(
        '.nf-editor[data-active="true"] .nf-page-view [data-fragment-block]',
      ),
    ];
    return fragments.map((fragment) => ({
      blockId: fragment.getAttribute('data-fragment-block'),
      warning: fragment.getAttribute('data-fragment-anchor-warning') === 'true',
      page: Number(fragment.getAttribute('data-fragment-page')),
      rect: fragment.getBoundingClientRect().toJSON(),
    }));
  });
}

async function pageTrunks() {
  return page.evaluate(() =>
    [
      ...document.querySelectorAll(
        '.nf-editor[data-active="true"] .nf-page-view [data-page-trunk-id]',
      ),
    ].map((trunk) => ({
      id: trunk.getAttribute('data-page-trunk-id'),
      parent: trunk.getAttribute('data-page-trunk-parent'),
      placement: trunk.getAttribute('data-page-trunk-placement'),
      group: trunk.getAttribute('data-page-trunk-group'),
      x: Number(trunk.getAttribute('data-page-trunk-x')),
    })),
  );
}

async function anchorStates() {
  return page.evaluate(() => {
    const states = window.__noteforestTest.anchorStates?.();
    return states ?? null;
  });
}

async function exportPdf(packagePath) {
  const pdfPath = resolve(outputDir, `${PREFIX}-anchor-review.pdf`);
  const started = await page.evaluate(
    (input) => window.noteforest.exportPdf(input),
    { packagePath, outputPath: pdfPath, overwrite: true },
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
  assert.equal(job.status, 'done', job.error?.message ?? 'the export succeeds');
  return { pdfPath, job };
}

describe('anchor resolution review package', () => {
  before(async () => {
    await rm(tempRoot, { recursive: true, force: true });
    await mkdir(tempRoot, { recursive: true });
    await mkdir(outputDir, { recursive: true });
  });

  afterEach(async () => {
    await h.quit();
  });

  after(async () => {
    assert.deepEqual(h.pageErrors, [], `renderer errors: ${h.pageErrors.join('; ')}`);
  });

  it('captures Continuous, Page Read and the exported PDF', async () => {
    await launch();
    const packagePath = await openReviewPackage();

    await page.screenshot({
      path: resolve(outputDir, `${PREFIX}-continuous.png`),
      fullPage: false,
    });
    const states = await anchorStates();

    await showPageRead();
    await page.screenshot({
      path: resolve(outputDir, `${PREFIX}-page-read.png`),
      fullPage: false,
    });
    const warnings = await pageWarnings();
    const trunks = await pageTrunks();
    const warningBlocks = warnings.filter((entry) => entry.warning).map((entry) => entry.blockId);

    const { pdfPath, job } = await exportPdf(packagePath);
    const pdf = await inspectPdfFile(pdfPath);
    execFileSync(
      process.execPath,
      [
        resolve(import.meta.dirname, '../../scripts/raster-pdf.mjs'),
        pdfPath,
        resolve(outputDir, `${PREFIX}-pdf`),
        '120',
      ],
      { stdio: 'inherit' },
    );
    const preflightAnchorBlocks = [
      ...new Set(
        job.warnings
          .filter((warning) => warning.kind === 'anchor')
          .map((warning) => warning.blockId)
          .filter((blockId) => typeof blockId === 'string'),
      ),
    ].sort();
    const fragment = new Map(warnings.map((entry) => [entry.blockId, entry.rect]));
    const geometry = {
      formulaParentLeft: fragment.get(IDS.formula)?.left ?? null,
      formulaCalloutLeft: fragment.get(IDS.formulaTarget)?.left ?? null,
      formulaParentRight: fragment.get(IDS.formula)?.right ?? null,
      imageParentLeft: fragment.get(IDS.image)?.left ?? null,
      imageCalloutLeft: fragment.get(IDS.imageTarget)?.left ?? null,
      imageParentRight: fragment.get(IDS.image)?.right ?? null,
      selectorParentLeft: fragment.get(IDS.selector)?.left ?? null,
      selectorCalloutLeft: fragment.get(IDS.selectorTarget)?.left ?? null,
    };
    const evidence = {
      capturedAt: new Date().toISOString(),
      mode: BEFORE ? 'before' : 'after',
      pageCount: job.pageCount,
      anchorStates: states,
      pageWarningBlocks: [...new Set(warningBlocks)].sort(),
      preflightAnchorBlocks,
      calloutGeometry: geometry,
      calloutTrunks: trunks,
      pdfTextContainsControl: textContains(pdf.text, 'control'),
      pdfTextHasWarningGlyph: pdf.text.includes('⚠'),
    };
    await writeFile(
      resolve(outputDir, `${PREFIX}-evidence.json`),
      `${JSON.stringify(evidence, null, 2)}\n`,
    );

    // The PDF is the same print model: real text, no warning marker glyph.
    assert.ok(pdf.text.trim().length > 0, 'the PDF has real text');
    assert.ok(textContains(pdf.text, 'Anchor resolution review'), 'the title is in the PDF');
    assert.ok(textContains(pdf.text, 'control'), 'the control text is in the PDF');
    assert.ok(!pdf.text.includes('⚠'), 'the PDF carries no warning glyph');

    if (BEFORE) return;

    const stateOf = new Map((states ?? []).map((entry) => [entry.anchorId, entry.state]));
    assert.equal(stateOf.get('review-a-multi'), 'resolved');
    assert.equal(stateOf.get('review-a-formula'), 'ambiguous');
    assert.equal(stateOf.get('review-a-image'), 'broken');
    assert.equal(stateOf.get('review-a-selector'), 'resolved');
    assert.equal(stateOf.get('review-a-idle'), 'idle');
    assert.equal(stateOf.get('review-a-control'), 'resolved');

    // A Page dot exists exactly on the blocks whose placed anchor is
    // broken/ambiguous; resolved, selector-only and idle anchors stay clean.
    assert.deepEqual([...new Set(warningBlocks)].sort(), [IDS.formula, IDS.image]);
    assert.deepEqual(preflightAnchorBlocks, [IDS.formula, IDS.image].sort());
    assert.equal(
      warnings.filter((entry) => entry.blockId === IDS.multi).some((entry) => entry.warning),
      false,
      'the multi-node text range has no dot',
    );
    assert.equal(
      warnings.filter((entry) => entry.blockId === IDS.selector).some((entry) => entry.warning),
      false,
      'the selector-only anchor has no dot',
    );
    assert.equal(
      warnings.filter((entry) => entry.blockId === IDS.idle).some((entry) => entry.warning),
      false,
      'the idle anchor has no dot',
    );

    // Ambiguous/broken dots must not drag the card into the right lane: the
    // card keeps the measured callout lane it had before the state became a dot.
    assert.ok(geometry.formulaCalloutLeft !== null && geometry.formulaParentLeft !== null);
    assert.ok(geometry.formulaParentRight !== null);
    assert.ok(
      geometry.formulaCalloutLeft > geometry.formulaParentLeft + 20,
      'the ambiguous card is not at the block left edge',
    );
    assert.ok(
      geometry.formulaCalloutLeft < geometry.formulaParentRight - 40,
      'the ambiguous card is not at the warning point',
    );
    assert.ok(geometry.imageCalloutLeft !== null && geometry.imageParentLeft !== null);
    assert.ok(geometry.imageParentRight !== null);
    assert.ok(geometry.selectorCalloutLeft !== null, 'the selector card is captured');
    // The broken-image card starts on the same callout lane as the
    // selector-only card: never left of the below trunk, so the stem stays
    // visible. The DOM parent left includes a ~1 px page border, so compare
    // the two lane cards instead of hard-coding 38.
    assert.ok(
      Math.abs(geometry.imageCalloutLeft - geometry.selectorCalloutLeft) <= 1,
      'the broken image card uses the callout lane, not its measured content left',
    );
    assert.ok(
      geometry.imageCalloutLeft < geometry.imageParentRight - 40,
      'the broken image card is not at the warning point',
    );
    // A selector-resolved range with no measured rect uses the callout lane
    // offset, not the block/page content left.
    assert.ok(geometry.selectorCalloutLeft !== null && geometry.selectorParentLeft !== null);
    assert.ok(
      geometry.selectorCalloutLeft >= geometry.selectorParentLeft + 36,
      'the selector-only card uses the callout lane offset',
    );

    // Every below callout trunk starts at the block left + calloutTrunkInset
    // (24), including resolved, ambiguous and broken anchors. The attribute is
    // page-local; these review blocks start at the page content left (x = 0).
    for (const blockId of [IDS.multi, IDS.formula, IDS.image, IDS.selector, IDS.control]) {
      const trunk = trunks.find(
        (candidate) => candidate.parent === blockId && candidate.placement === 'below',
      );
      assert.ok(trunk, `below trunk for ${blockId}`);
      assert.ok(
        Math.abs(trunk.x - 24) < 0.6,
        `trunk for ${blockId} starts at the callout inset (${trunk.x} vs 24)`,
      );
    }

    // The print preflight surfaces one warning per dot block, not a second
    // display of a resolved anchor.
    assert.ok(job.warnings.some((warning) => warning.kind === 'anchor' && warning.blockId === IDS.formula));
    assert.ok(job.warnings.some((warning) => warning.kind === 'anchor' && warning.blockId === IDS.image));
    assert.equal(
      job.warnings.some(
        (warning) =>
          warning.kind === 'anchor' &&
          (warning.blockId === IDS.multi ||
            warning.blockId === IDS.selector ||
            warning.blockId === IDS.control),
      ),
      false,
      'resolved anchors produce no preflight warnings',
    );
  });
});
}
