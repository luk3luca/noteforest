import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, rm } from 'node:fs/promises';
import { artifactsPath } from '../support/harness.mjs';
import { createUiSession } from '../support/ui-session.mjs';
import { addAnchor, addBranch, addTopLevelBlock, textDoc, codeDoc, formulaDoc } from '../support/fixtures.mjs';
import { multiPageBlocksDocument, writePagePackage } from '../support/page-fixtures.mjs';

{
// --- document-health.test.mjs ---
const tempRoot = artifactsPath('document-health-ui');
const screenshotDir = artifactsPath('document-health');
const ui = createUiSession({ tempRoot });
const h = ui.harness;
const { isolated, applyCommand, structure } = ui;
let page;

async function launch(overrides = {}) {
  page = await ui.launch(overrides);
}

/** Paragraph with one inert anchor mark: an unlinked mark. */
function markedDoc(parts) {
  return {
    type: 'doc',
    children: [
      {
        type: 'paragraph',
        children: parts.map((part) =>
          typeof part === 'string'
            ? { type: 'text', text: part }
            : {
                type: 'text',
                text: part.text,
                marks: [{ type: 'anchor', attrs: { anchorIds: part.anchorIds } }],
              },
        ),
      },
    ],
  };
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

async function openHealthFromPalette() {
  await page.keyboard.press('Meta+k');
  await page.waitForSelector('.nf-palette');
  await page.locator('.nf-palette-input').fill('Document health');
  await page.getByRole('option', { name: /Document health/ }).first().waitFor({ timeout: 10000 });
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.waitForSelector('[data-sidebar-panel="health"]');
}

async function waitForInfoChip({ idle = 0, orphans = 0, structure = 0 }, { timeout = 10000 } = {}) {
  await page.waitForFunction(
    (expected) => {
      const chip = document.querySelector('[data-health-info-chip]');
      if (expected.total === 0) return chip === null;
      return (
        chip !== null &&
        chip.getAttribute('data-health-idle') === String(expected.idle) &&
        chip.getAttribute('data-health-orphans') === String(expected.orphans) &&
        chip.getAttribute('data-health-structure') === String(expected.structure)
      );
    },
    { ...{ idle, orphans, structure }, total: idle + orphans + structure },
    { timeout },
  );
}

async function waitForBadge(count, { timeout = 10000 } = {}) {
  await page.waitForFunction(
    (expected) => {
      const badge = document.querySelector('[data-health-badge]');
      if (expected === 0) return badge === null;
      return badge !== null && badge.getAttribute('data-health-badge') === String(expected);
    },
    count,
    { timeout },
  );
}

async function selectedBlock(blockId) {
  await page.waitForFunction(
    (expected) => {
      const state = window.__noteforestTest.state();
      const runtime = state.runtimes.find((item) => item.packagePath === state.activeTab);
      return runtime?.selectedBlockId === expected;
    },
    blockId,
    { timeout: 10000 },
  );
}

async function activePageNumber() {
  return page
    .locator('.nf-editor[data-active="true"] .nf-page-view')
    .evaluate((element) => Number(element.getAttribute('data-current-page') ?? '1'));
}

async function clickHealthRow(rowId) {
  await page.locator(`[data-health-row="${rowId}"] [data-health-row-button="true"]`).click();
  await page.waitForSelector(`[data-health-dialog="true"][data-health-row="${rowId}"]`);
}

async function closeModal() {
  await page.locator('[data-health-dialog="true"] [data-health-close="true"]').last().click();
  await page.waitForSelector('[data-health-dialog="true"]', { state: 'detached' });
}

async function ensureSection(id) {
  const toggle = page.locator(`[data-health-section-toggle="true"][data-health-section="${id}"]`);
  await toggle.waitFor();
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
}

/** The footer slots, left to right. */
async function footerLabels() {
  return page
    .locator('[data-health-dialog="true"] .nf-dialog-actions button')
    .evaluateAll((buttons) => buttons.map((button) => (button.textContent ?? '').trim()));
}

/** Open the footer `…` menu and return its entry ids. */
async function openFooterMenu() {
  await page.locator('[data-health-dialog="true"] [data-health-menu="true"]').click();
  await page.waitForSelector('[data-health-menu-list="true"]');
  return page
    .locator('[data-health-menu-list="true"] [role="menuitem"]')
    .evaluateAll((items) => items.map((item) => item.getAttribute('data-menu-entry')));
}

async function chooseFooterMenu(entry) {
  await page.locator(`[data-health-menu-list="true"] [data-menu-entry="${entry}"]`).click();
  await page.waitForSelector('[data-health-menu-list="true"]', { state: 'detached' });
}

async function waitForRefreshChecked(expected, { timeout = 10000 } = {}) {
  await page.waitForFunction(
    (value) => {
      const button = document.querySelector('[data-health-refresh]');
      if (button === null) return false;
      return (button.getAttribute('data-checked') === 'true') === value;
    },
    expected,
    { timeout },
  );
}

describe('Document health sidebar and repair modal', () => {
  before(async () => {
    await rm(tempRoot, { recursive: true, force: true });
    await mkdir(screenshotDir, { recursive: true });
  });

  afterEach(async () => {
    await h.quit();
  });

  after(async () => {
    assert.deepEqual(h.pageErrors, [], `renderer errors: ${h.pageErrors.join('; ')}`);
  });

  it('renders four sections with zero counts, two-line rows, a manual re-check and a search', async () => {
    await launch(isolated('mixed'));
    await h.setWindowSize(1440, 900);
    await ui.seedDemo();

    const ids = {
      brokenSource: 'dh-broken-source',
      brokenTarget: 'dh-broken-target',
      brokenAnchor: 'dh-broken-anchor',
      ambiguousSource: 'dh-ambiguous-source',
      ambiguousTarget: 'dh-ambiguous-target',
      ambiguousAnchor: 'dh-ambiguous-anchor',
      idleSource: 'dh-idle-source',
      idleAnchor: 'dh-idle-anchor',
      orphanSource: 'dh-orphan-source',
      emptyChapter: 'dh-empty-chapter',
    };

    await addTopLevelBlock(ui, ids.brokenSource, textDoc('Alpha omega beta'));
    await addTopLevelBlock(ui, ids.brokenTarget, textDoc('Broken target'));
    await addAnchor(ui, {
      anchorId: ids.brokenAnchor,
      blockId: ids.brokenSource,
      kind: 'text',
      selector: { kind: 'text', quote: 'omega' },
      binding: { kind: 'text', ranges: [{ nodePath: [0, 0], start: 6, end: 11 }] },
    });
    await addBranch(ui, {
      sourceBlockId: ids.brokenSource,
      sourceAnchorId: ids.brokenAnchor,
      targetBlockId: ids.brokenTarget,
    });
    await applyCommand({
      type: 'block.editContent',
      blockId: ids.brokenSource,
      content: textDoc('Alpha beta'),
    });

    await addTopLevelBlock(ui, ids.ambiguousSource, textDoc('dup dup'));
    await addTopLevelBlock(ui, ids.ambiguousTarget, textDoc('Ambiguous target'));
    await addAnchor(ui, {
      anchorId: ids.ambiguousAnchor,
      blockId: ids.ambiguousSource,
      kind: 'text',
      selector: { kind: 'text', quote: 'dup', occurrenceHint: 1 },
      binding: { kind: 'text', ranges: [{ nodePath: [0, 0], start: 0, end: 3 }] },
    });
    await addBranch(ui, {
      sourceBlockId: ids.ambiguousSource,
      sourceAnchorId: ids.ambiguousAnchor,
      targetBlockId: ids.ambiguousTarget,
    });
    await applyCommand({
      type: 'block.editContent',
      blockId: ids.ambiguousSource,
      content: textDoc('dup dup'),
    });

    await addTopLevelBlock(ui, ids.idleSource, textDoc('Idle anchor word'));
    await addAnchor(ui, {
      anchorId: ids.idleAnchor,
      blockId: ids.idleSource,
      kind: 'text',
      selector: { kind: 'text', quote: 'Idle' },
      binding: { kind: 'text', ranges: [{ nodePath: [0, 0], start: 0, end: 4 }] },
    });

    await addTopLevelBlock(
      ui,
      ids.orphanSource,
      markedDoc(['An ', { text: 'orphanword', anchorIds: ['dh-orphan-reference'] }, ' here']),
    );
    await applyCommand({
      type: 'chapter.create',
      chapterId: ids.emptyChapter,
      title: 'Empty chapter',
    });

    await waitForInfoChip({ idle: 1, orphans: 1, structure: 1 });
    await waitForBadge(3);
    const before = await structure();

    // Health is the third section tab, not an action bridge. Breaks is the
    // fifth entry (`docs/design/manual-breaks.md` §11.3).
    assert.equal(await page.locator('[data-sidebar-tabs] [role="tab"]').count(), 5);
    assert.equal(await page.locator('[data-activity-health="true"]').count(), 0);
    const badge = page.locator('[data-health-badge]');
    assert.equal(await badge.getAttribute('data-health-badge'), '3');
    assert.equal(await badge.getAttribute('aria-label'), '3 anchors need repair');
    // S1 (docs/design/sidebar.md §8): a 6 px status dot, not a counter. The
    // number lives in the label and the tooltip; the dot carries no text.
    assert.equal(await badge.getAttribute('title'), '3 anchors need repair');
    assert.equal((await badge.textContent())?.trim(), '', 'the dot carries no text');
    const badgeStyle = await badge.evaluate((element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return {
        radius: style.borderRadius,
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      };
    });
    assert.equal(badgeStyle.radius, '50%', 'the counter is a dot, not a square');
    assert.equal(badgeStyle.width, 6, 'the dot is 6 px wide');
    assert.equal(badgeStyle.height, 6, 'the dot is 6 px tall');
    await h.screenshot(artifactsPath('document-health', 'badge-nonzero-1440x900.png'), {
      width: 1440,
      height: 900,
    });

    await page.locator('[data-sidebar-tab="health"]').click();
    await page.waitForSelector('[data-sidebar-panel="health"]');
    assert.equal(
      await page.locator('[data-sidebar-tab="health"]').getAttribute('aria-selected'),
      'true',
    );
    assert.deepEqual(await structure(), before, 'opening Health never mutates the document');

    const summary = page.locator('[data-health-summary]');
    assert.equal(await summary.getAttribute('data-health-count-all'), '5');
    assert.equal(await summary.getAttribute('data-health-count-needs-repair'), '3');
    assert.equal(await summary.getAttribute('data-health-count-idle'), '1');
    assert.equal((await summary.innerText()).trim(), '3 to fix · 5 issues');

    // S2.1 decision 2: all four sections render, Hidden with 0 included.
    assert.deepEqual(
      await page.locator('[role="treeitem"][data-health-section]').evaluateAll((nodes) =>
        nodes.map((node) => node.getAttribute('data-health-section')),
      ),
      ['anchors', 'unused', 'structure', 'hidden'],
    );
    assert.deepEqual(
      await page
        .locator('[role="treeitem"][data-health-section] [data-health-section-count]')
        .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-health-section-count'))),
      ['3', '1', '1', '0'],
    );
    assert.equal(
      await page.locator('[data-health-section-toggle="true"][data-health-section="anchors"]')
        .getAttribute('aria-expanded'),
      'true',
      'Anchors to fix is open by default',
    );
    assert.equal(
      await page.locator('[data-health-section="anchors"] [data-health-row]').count(),
      3,
      'broken, ambiguous and the unlinked mark',
    );
    assert.equal(
      await page.locator('[data-health-section="unused"] [data-health-row]').count(),
      0,
      'collapsed sections render no rows',
    );

    // Section labels use the sidebar's label pattern: uppercase 9.5.
    const labelStyle = await page
      .locator('[data-health-section-toggle="true"][data-health-section="anchors"] .nf-health-section-name')
      .evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          size: style.fontSize,
          transform: style.textTransform,
          spacing: style.letterSpacing,
        };
      });
    assert.equal(labelStyle.size, '9.5px');
    assert.equal(labelStyle.transform, 'uppercase');
    assert.notEqual(labelStyle.spacing, 'normal');

    await h.screenshot(artifactsPath('document-health', 'sidebar-zero-sections-1440x900.png'), {
      width: 1440,
      height: 900,
    });

    // An empty group says so once expanded, and the count stays 0.
    await ensureSection('hidden');
    assert.equal(
      (await page.locator('[data-health-group-empty="hidden"]').innerText()).trim(),
      'No issues in this group',
    );

    // Row = two lines at 40 px: quote, then state · block · branches.
    await ensureSection('unused');
    const idleRow = page.locator(`[data-health-row="anchor:${ids.idleAnchor}"]`);
    const idleButton = idleRow.locator('[data-health-row-button="true"]');
    assert.equal(await idleRow.getAttribute('data-health-state'), 'idle');
    assert.equal(await idleRow.getAttribute('data-health-info'), 'true');
    assert.equal(
      (await idleButton.locator('.nf-health-row-quote').innerText()).trim(),
      '“Idle”',
    );
    assert.equal(
      (await idleButton.locator('.nf-health-row-state').innerText()).trim(),
      'Anchor with no branches',
      'the approved rename replaces Idle anchor',
    );
    assert.match(
      (await idleButton.locator('.nf-health-row-block').innerText()).trim(),
      /Idle anchor word/,
      'the second line names the canvas block',
    );
    assert.equal(
      await idleButton.locator('[data-health-branch-count]').count(),
      0,
      'a zero branch count is not rendered',
    );
    // S1: a problem is the shared result card — the same anatomy as a Search
    // occurrence: 1 px outline on all four sides, radius 4, 7×8 padding, the
    // 12 px result line and the 10.5 meta line.
    const idleStyle = await idleButton.evaluate((element) => {
      const style = getComputedStyle(element);
      const quote = getComputedStyle(element.querySelector('.nf-health-row-quote'));
      const meta = getComputedStyle(element.querySelector('.nf-health-row-meta'));
      return {
        height: Math.round(element.getBoundingClientRect().height),
        card: element.classList.contains('nf-result-row'),
        borderLeft: style.borderLeftWidth,
        borderTop: style.borderTopWidth,
        radius: style.borderTopLeftRadius,
        padding: `${style.paddingTop} ${style.paddingRight}`,
        quote: quote.fontWeight,
        quoteSize: quote.fontSize,
        metaSize: meta.fontSize,
      };
    });
    assert.equal(idleStyle.card, true, 'Health uses the shared result card');
    assert.equal(idleStyle.borderLeft, '1px', 'the card outline, not a left accent stripe');
    assert.equal(idleStyle.borderTop, '1px');
    assert.equal(idleStyle.radius, '4px', 'the card radius, not a row radius');
    assert.equal(idleStyle.padding, '7px 8px', 'the shared card padding');
    assert.equal(idleStyle.quote, '400', 'the quote is the 12 px result line');
    assert.equal(idleStyle.quoteSize, '12px');
    assert.equal(idleStyle.metaSize, '10.5px', 'the meta line is the 10.5 meta step');
    assert.ok(
      idleStyle.height >= 40,
      `the two-line card keeps the 40 px result floor (${idleStyle.height})`,
    );

    // A row with one branch says so, in words, at the right.
    const brokenRow = page.locator(`[data-health-row="anchor:${ids.brokenAnchor}"]`);
    assert.equal(
      await brokenRow.locator('[data-health-branch-count]').getAttribute('data-health-branch-count'),
      '1',
    );
    assert.equal(
      (await brokenRow.locator('[data-health-branch-count]').innerText()).trim(),
      '1 branch',
      'the count keeps its word',
    );

    // Selection is a filled row, not a pill and not an accent stripe.
    await clickHealthRow(`anchor:${ids.idleAnchor}`);
    await closeModal();
    const selectedStyle = await page
      .locator(`[data-health-row="anchor:${ids.idleAnchor}"] [data-health-row-button="true"]`)
      .evaluate((element) => {
        const style = getComputedStyle(element);
        return { background: style.backgroundColor, selected: element.getAttribute('data-selected') };
      });
    assert.equal(selectedStyle.selected, 'true');
    assert.notEqual(selectedStyle.background, 'rgba(0, 0, 0, 0)', 'the selected row is filled');

    // The manual re-check is the icon next to the search, and it is feedback.
    assert.equal(await page.locator('[data-health-check-again="true"]').count(), 0);
    assert.equal(await page.locator('.nf-health-section .nf-section-foot').count(), 0);
    const refresh = page.locator('[data-health-refresh="true"]');
    assert.equal(await refresh.getAttribute('aria-label'), 'Check again');
    assert.equal(await refresh.getAttribute('title'), 'Check again');
    assert.equal(
      await refresh.evaluate((element) => Math.round(element.getBoundingClientRect().width)),
      28,
    );
    await refresh.click();
    await waitForRefreshChecked(true);
    assert.equal(
      (await page.locator('[data-health-checked-status="true"]').textContent())?.trim(),
      'Checked',
      'the live region announces the re-check',
    );
    assert.deepEqual(await structure(), before, 'Check again is read-only');
    await waitForRefreshChecked(false);
    assert.equal(await page.locator('[data-health-row]').count(), 4);

    // Search filters across sections and auto-expands the matches.
    await page.locator('[data-health-search="true"]').fill('omega');
    assert.equal(await page.locator('[data-health-row]').count(), 1);
    assert.equal(
      await page.locator('[data-health-section="anchors"] [data-health-row]').count(),
      1,
    );
    assert.equal(
      await page.locator('[data-health-section-label]').count(),
      1,
      'a search renders only the matching section',
    );
    assert.equal(await page.locator('[data-health-section-toggle="true"]').count(), 0);
    await page.locator('[data-health-search="true"]').fill('no match at all');
    assert.equal(await page.locator('[data-health-empty-search="true"]').count(), 1);
    await page.locator('[data-health-search="true"]').fill('');
    assert.equal(await page.locator('[data-health-section-toggle="true"]').count(), 4);

    // Tree keyboard: Up/Down move, Enter opens, Esc closes back onto the row.
    await ensureSection('anchors');
    await page.locator(`[data-health-row="anchor:${ids.brokenAnchor}"] [data-health-row-button="true"]`).focus();
    await page.keyboard.press('ArrowDown');
    assert.equal(
      await page.evaluate(() => document.activeElement?.getAttribute('data-health-key')),
      `anchor:${ids.ambiguousAnchor}`,
    );
    await page.keyboard.press('Enter');
    await page.waitForSelector(
      `[data-health-dialog="true"][data-health-row="anchor:${ids.ambiguousAnchor}"]`,
    );
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-health-dialog="true"]', { state: 'detached' });
    await page.waitForFunction(
      (expected) => document.activeElement?.getAttribute('data-health-key') === expected,
      `anchor:${ids.ambiguousAnchor}`,
      { timeout: 5000 },
    );

    // Selecting a row survives opening another section and reopening the modal.
    await clickHealthRow(`anchor:${ids.brokenAnchor}`);
    await closeModal();
    await ensureSection('unused');
    await page.waitForFunction(
      (rowId) =>
        document.querySelector(`[data-health-row="${rowId}"] [data-selected="true"]`) !== null,
      `anchor:${ids.brokenAnchor}`,
      { timeout: 5000 },
    );
  });

  it('repairs an ambiguous anchor from the footer: candidates, Preview repair, Back, Confirm repair', async () => {
    await launch(isolated('candidates'));
    await h.setWindowSize(1440, 900);
    await ui.seedDemo();

    const ids = {
      source: 'dh-cand-source',
      targetA: 'dh-cand-target-a',
      targetB: 'dh-cand-target-b',
      anchor: 'dh-cand-anchor',
    };
    await addTopLevelBlock(ui, ids.source, textDoc('dup dup'));
    await addTopLevelBlock(ui, ids.targetA, textDoc('First target'));
    await addTopLevelBlock(ui, ids.targetB, textDoc('Second target'));
    await addAnchor(ui, {
      anchorId: ids.anchor,
      blockId: ids.source,
      kind: 'text',
      selector: { kind: 'text', quote: 'dup', occurrenceHint: 1 },
      binding: { kind: 'text', ranges: [{ nodePath: [0, 0], start: 0, end: 3 }] },
    });
    await addBranch(ui, {
      sourceBlockId: ids.source,
      sourceAnchorId: ids.anchor,
      targetBlockId: ids.targetA,
    });
    await addBranch(ui, {
      sourceBlockId: ids.source,
      sourceAnchorId: ids.anchor,
      targetBlockId: ids.targetB,
      role: 'reference',
    });
    await applyCommand({
      type: 'block.editContent',
      blockId: ids.source,
      content: textDoc('dup dup'),
    });
    await waitForBadge(1);
    await page.locator('[data-sidebar-tab="health"]').click();
    await page.waitForSelector('[data-sidebar-panel="health"]');

    const before = await structure();
    await clickHealthRow(`anchor:${ids.anchor}`);
    const dialog = page.locator('[data-health-dialog="true"]');
    assert.equal(
      await page.locator('.nf-dialog-modal-repair').evaluate((element) =>
        Math.round(element.getBoundingClientRect().width),
      ),
      560,
      'the repair modal is 560 px wide',
    );
    assert.equal(
      (await dialog.locator('.nf-health-kicker').textContent()).trim(),
      'Document health',
    );
    assert.equal(
      (await dialog.locator('.nf-health-dialog-title').innerText()).trim(),
      'Ambiguous anchor',
    );
    assert.equal(
      await dialog.locator('[data-health-severity-label]').getAttribute('data-health-severity-label'),
      'Needs repair',
    );
    const issueBody = (await dialog.locator('.nf-dialog-body').innerText()) ?? '';
    assert.match(issueBody, /“dup”/);
    assert.match(issueBody, /This text appears twice\./);
    assert.match(issueBody, /First target|Second target/);
    // Never in the body: internal data and the retired reference sections.
    assert.doesNotMatch(issueBody, /Text anchor/);
    assert.doesNotMatch(issueBody, /Stale bindings/);
    assert.doesNotMatch(issueBody, /node \d/);
    assert.doesNotMatch(issueBody, UUID);
    assert.doesNotMatch(issueBody, new RegExp(ids.anchor));
    // No action row in the body: every action is a footer slot. The one
    // exception is the quiet per-branch removal on a branch row.
    assert.equal(
      await dialog
        .locator('.nf-dialog-body button[data-health-action]:not(.nf-health-branch-remove)')
        .count(),
      0,
      'the body carries no action buttons',
    );
    assert.equal(
      await dialog.locator('.nf-dialog-body .nf-health-branch-remove').count(),
      2,
      'each branch row keeps its quiet removal',
    );
    assert.deepEqual(await footerLabels(), ['Show in note', '…', 'Close', 'Preview repair']);
    assert.equal(await dialog.locator('[data-health-candidate]').count(), 2);
    assert.equal(
      await dialog.locator('[data-health-action="preview-repair"]').isDisabled(),
      true,
      'a candidate must be chosen first',
    );
    await h.screenshot(artifactsPath('document-health', 'modal-ambiguous-anchor-1440x900.png'), {
      width: 1440,
      height: 900,
    });

    // The `…` menu holds the rare and destructive actions, and Esc closes the
    // menu without closing the modal.
    assert.deepEqual(await openFooterMenu(), [
      'health-action-relink',
      'health-action-attach',
      'health-action-delete-anchor',
    ]);
    await h.screenshot(artifactsPath('document-health', 'modal-menu-1440x900.png'), {
      width: 1440,
      height: 900,
    });
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-health-menu-list="true"]', { state: 'detached' });
    assert.equal(await dialog.count(), 1, 'the first Esc only closes the menu');
    assert.deepEqual(await structure(), before, 'opening the menu mutates nothing');

    await dialog.locator('[data-health-candidate="1"]').click();
    assert.equal(
      await dialog.locator('[data-health-candidate="1"]').getAttribute('aria-pressed'),
      'true',
    );
    assert.deepEqual(await structure(), before, 'choosing a candidate mutates nothing');
    await dialog.locator('[data-health-action="preview-repair"]').click();
    await page.waitForSelector('[data-health-preview="true"]');
    const preview = page.locator('[data-health-preview="true"]');
    const previewText = (await preview.textContent()) ?? '';
    assert.match(previewText, /Before/);
    assert.match(previewText, /After/);
    assert.match(previewText, /occurrence 2/);
    assert.match(
      previewText,
      /What changes: the anchor binding\. What stays: the branch, its target, the block\. One undo entry\./,
    );
    assert.doesNotMatch(previewText, UUID, 'the confirm stage carries no IDs');
    assert.doesNotMatch(previewText, new RegExp(ids.anchor));
    assert.deepEqual(await footerLabels(), ['Back', 'Confirm repair']);
    assert.equal(
      await dialog.locator('[data-health-action="show-in-note"]').count(),
      0,
      'the confirm step has no Show in note slot',
    );
    assert.deepEqual(await structure(), before, 'the preview mutates nothing');
    await h.screenshot(artifactsPath('document-health', 'confirm-1440x900.png'), {
      width: 1440,
      height: 900,
    });

    // Back returns to the issue; the candidate choice survives.
    await page.locator('[data-health-preview-back="true"]').click();
    await page.waitForSelector('[data-health-preview="true"]', { state: 'detached' });
    assert.equal(
      await dialog.locator('[data-health-candidate="1"]').getAttribute('aria-pressed'),
      'true',
    );
    assert.deepEqual(await structure(), before, 'Back changes nothing');

    // Esc stack: confirm → issue → close, and focus returns to the row.
    await dialog.locator('[data-health-action="preview-repair"]').click();
    await page.waitForSelector('[data-health-preview="true"]');
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-health-preview="true"]', { state: 'detached' });
    assert.equal(await dialog.count(), 1, 'the first Esc only leaves the confirm stage');
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-health-dialog="true"]', { state: 'detached' });
    await page.waitForFunction(
      (expected) => document.activeElement?.getAttribute('data-health-key') === expected,
      `anchor:${ids.anchor}`,
      { timeout: 5000 },
    );

    // Confirm applies one undoable command, closes, removes the row, toasts Undo.
    const branchIds = Object.keys(before.branches).filter(
      (id) => before.branches[id].source.anchorId === ids.anchor,
    );
    assert.equal(branchIds.length, 2);
    await clickHealthRow(`anchor:${ids.anchor}`);
    await dialog.locator('[data-health-candidate="1"]').click();
    await dialog.locator('[data-health-action="preview-repair"]').click();
    await page.waitForSelector('[data-health-preview="true"]');
    await page.locator('[data-health-preview-confirm="true"]').click();
    await page.waitForSelector('[data-health-dialog="true"]', { state: 'detached' });
    await page.waitForFunction(
      (anchorId) => {
        const current = window.__noteforestTest.structure();
        return current?.anchors?.[anchorId]?.selector?.occurrenceHint === 2;
      },
      ids.anchor,
      { timeout: 10000 },
    );
    assert.equal(
      await page.locator(`[data-health-row="anchor:${ids.anchor}"]`).count(),
      0,
      'the repaired row leaves the list',
    );
    const toast = page.locator('[data-sonner-toast]', { hasText: 'Anchor candidate applied.' });
    await toast.waitFor({ timeout: 10000 });
    assert.equal(
      await toast.getByRole('button', { name: 'Undo' }).count(),
      1,
      'the toast carries Undo',
    );
    await waitForBadge(0);
    const repaired = await structure();
    for (const branchId of branchIds) {
      assert.ok(repaired.branches[branchId] !== undefined, `branch ${branchId} survives the repair`);
    }
    const repairedBranch = Object.values(repaired.branches).find(
      (branch) => branch.source.anchorId === ids.anchor,
    );
    assert.equal(repairedBranch?.targetBlockId, ids.targetA, 'the branch target survives');
    assert.ok(repaired.blocks[ids.targetA] !== undefined);
    assert.ok(repaired.blocks[ids.targetB] !== undefined);
    const sidebarState = await page.evaluate(() => window.__noteforestTest.state());
    if (sidebarState.healthSelectedRowId !== null) {
      assert.equal(
        await page.locator(`[data-health-row="${sidebarState.healthSelectedRowId}"]`).count(),
        1,
        'the kept selection is still a rendered row',
      );
    }

    await page.keyboard.press('Meta+z');
    await waitForBadge(1);
    await page.waitForFunction(
      (anchorId) => {
        const current = window.__noteforestTest.structure();
        return current?.anchors?.[anchorId]?.selector?.occurrenceHint === 1;
      },
      ids.anchor,
      { timeout: 10000 },
    );
    assert.equal(
      await page.locator(`[data-health-row="anchor:${ids.anchor}"]`).count(),
      1,
      'one undo restores the row',
    );
  });

  it('shows the four approved modals, the guidance line, and the danger-only footer', async () => {
    await launch(isolated('actions'));
    await h.setWindowSize(1440, 900);
    await ui.seedDemo();

    const ids = {
      idleSource: 'dh-idle-source',
      idleTarget: 'dh-idle-target',
      idleAnchor: 'dh-idle-anchor',
      brokenSource: 'dh-broken-source',
      brokenTarget: 'dh-broken-target',
      brokenAnchor: 'dh-broken-anchor',
      markSource: 'dh-mark-source',
      unusedSource: 'dh-unused-source',
      unusedAnchor: 'dh-unused-anchor',
      emptyChapter: 'dh-empty-chapter',
    };
    await addTopLevelBlock(ui, ids.idleSource, textDoc('Idle anchor text'));
    await addTopLevelBlock(ui, ids.idleTarget, textDoc('Reference target'));
    await addAnchor(ui, {
      anchorId: ids.idleAnchor,
      blockId: ids.idleSource,
      kind: 'text',
      selector: { kind: 'text', quote: 'Idle' },
      binding: { kind: 'text', ranges: [{ nodePath: [0, 0], start: 0, end: 4 }] },
    });
    await addTopLevelBlock(ui, ids.brokenSource, textDoc('Alpha omega beta'));
    await addTopLevelBlock(ui, ids.brokenTarget, textDoc('Broken target'));
    await addAnchor(ui, {
      anchorId: ids.brokenAnchor,
      blockId: ids.brokenSource,
      kind: 'text',
      selector: { kind: 'text', quote: 'missingword' },
      binding: { kind: 'text', ranges: [{ nodePath: [0, 0], start: 0, end: 11 }] },
    });
    await addBranch(ui, {
      sourceBlockId: ids.brokenSource,
      sourceAnchorId: ids.brokenAnchor,
      targetBlockId: ids.brokenTarget,
    });
    await applyCommand({
      type: 'block.editContent',
      blockId: ids.brokenSource,
      content: textDoc('Alpha omega beta'),
    });
    await addTopLevelBlock(
      ui,
      ids.markSource,
      markedDoc(['An ', { text: 'orphanword', anchorIds: ['dh-mark-reference'] }, ' here']),
    );
    // An anchor record with no content binding and no branch is an unused
    // anchor: rewriting the paragraph drops the mark, not the record.
    await addTopLevelBlock(ui, ids.unusedSource, textDoc('Plain words only'));
    await addAnchor(ui, {
      anchorId: ids.unusedAnchor,
      blockId: ids.unusedSource,
      kind: 'text',
      selector: { kind: 'text', quote: 'Plain' },
      binding: { kind: 'text', ranges: [{ nodePath: [0, 0], start: 0, end: 5 }] },
    });
    await applyCommand({
      type: 'block.editContent',
      blockId: ids.unusedSource,
      content: textDoc('Plain words only'),
    });
    await applyCommand({
      type: 'chapter.create',
      chapterId: ids.emptyChapter,
      title: 'Empty chapter',
    });
    await waitForInfoChip({ idle: 1, orphans: 2, structure: 1 });
    await waitForBadge(3);

    await page.locator('[data-sidebar-tab="health"]').click();
    await page.waitForSelector('[data-sidebar-panel="health"]');

    // 1 · Unlinked mark: problem + one guidance line, no `…`, one secondary slot.
    await clickHealthRow('orphan-reference:dh-mark-reference:dh-mark-source');
    let body = (await page.locator('[data-health-dialog="true"] .nf-dialog-body').innerText()) ?? '';
    assert.equal(
      (await page.locator('[data-health-dialog="true"] .nf-health-dialog-title').innerText()).trim(),
      'Unlinked mark',
    );
    assert.match(body, /The highlight has no anchor behind it\./);
    assert.match(body, /Recreate the link from a selection, or remove the mark\./);
    assert.doesNotMatch(body, /Text anchor/);
    assert.doesNotMatch(body, /node \d/);
    assert.equal(
      await page.locator('[data-health-dialog="true"] .nf-dialog-body [data-health-action]').count(),
      0,
    );
    assert.deepEqual(await footerLabels(), [
      'Show in note',
      'Remove mark',
      'Close',
      'Recreate link from selection',
    ]);
    assert.equal(await page.locator('[data-health-menu="true"]').count(), 0, 'no `…` slot here');
    await h.screenshot(artifactsPath('document-health', 'modal-unlinked-mark-1440x900.png'), {
      width: 1440,
      height: 900,
    });
    // A rejected command keeps the modal open with the reason inside it.
    await page.locator('[data-health-action="recreate-link"]').click();
    await page.waitForSelector('[data-health-dialog="true"] [data-health-error="true"]');
    assert.match(
      await page.locator('[data-health-dialog="true"] [data-health-error="true"]').innerText(),
      /Select text or a formula|Select the replacement range/,
    );
    assert.equal(
      await page.locator('[data-health-dialog="true"]').count(),
      1,
      'the rejected command does not close the modal',
    );
    await closeModal();

    // 2 · Lost anchor, no candidates: the fallback becomes the primary.
    await clickHealthRow(`anchor:${ids.brokenAnchor}`);
    body = (await page.locator('[data-health-dialog="true"] .nf-dialog-body').innerText()) ?? '';
    assert.match(body, /This text is no longer in the block\./);
    assert.doesNotMatch(body, /More than one location matches/);
    assert.match(body, /1 branch/, 'the branch line carries the count and its word');
    assert.match(body, /Broken target/);
    assert.deepEqual(await footerLabels(), [
      'Show in note',
      '…',
      'Close',
      'Link to current selection',
    ]);
    assert.equal(
      await page.locator('[data-health-dialog="true"] [data-health-action="delete-branch"]').count(),
      1,
      'the branch row keeps its quiet removal',
    );
    await h.screenshot(artifactsPath('document-health', 'modal-lost-anchor-1440x900.png'), {
      width: 1440,
      height: 900,
    });
    assert.deepEqual(await openFooterMenu(), [
      'health-action-attach',
      'health-action-delete-anchor',
    ]);
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-health-menu-list="true"]', { state: 'detached' });
    await closeModal();

    // 3 · Anchor with no branches: renamed, problem + target select only.
    // The where line shows the chapter only when it differs from the block
    // (S2.1 §5): rename the chapter to the block title and check it once.
    await applyCommand({
      type: 'chapter.rename',
      chapterId: (await structure()).chapters[0].id,
      title: 'Idle anchor text',
    });
    await page.waitForFunction(
      () =>
        document
          .querySelector('.nf-editor[data-active="true"] .nf-chapter-title')
          ?.textContent?.includes('Idle anchor text') === true,
      undefined,
      { timeout: 10000 },
    );
    await ensureSection('unused');
    await clickHealthRow(`anchor:${ids.idleAnchor}`);
    const idleDialog = page.locator('[data-health-dialog="true"]');
    assert.equal(
      (await idleDialog.locator('.nf-health-dialog-title').innerText()).trim(),
      'Anchor with no branches',
      'the approved rename replaces Idle anchor',
    );
    body = (await idleDialog.locator('.nf-dialog-body').innerText()) ?? '';
    assert.equal(
      (await idleDialog.locator('[data-health-where="true"]').innerText()).trim(),
      'Idle anchor text',
      'the block · chapter line is not duplicated',
    );
    assert.match(body, /Nothing branches from this anchor\./);
    assert.doesNotMatch(body, /This anchor has no branches\./);
    assert.equal(await idleDialog.locator('[data-health-branch-target="true"]').count(), 1);
    assert.deepEqual(await footerLabels(), ['Show in note', '…', 'Close', 'Add a branch…']);
    assert.equal(await idleDialog.locator('[data-health-action="add-branch"]').isDisabled(), true);
    await h.screenshot(
      artifactsPath('document-health', 'modal-anchor-with-no-branches-1440x900.png'),
      { width: 1440, height: 900 },
    );
    assert.deepEqual(await openFooterMenu(), ['health-action-remove-anchor']);
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-health-menu-list="true"]', { state: 'detached' });
    await closeModal();

    // 4 · Unused anchor: the only fix is destructive and stays in the footer.
    await clickHealthRow(`anchor:${ids.unusedAnchor}`);
    const unusedDialog = page.locator('[data-health-dialog="true"]');
    assert.equal(
      (await unusedDialog.locator('.nf-health-dialog-title').innerText()).trim(),
      'Unused anchor',
    );
    body = (await unusedDialog.locator('.nf-dialog-body').innerText()) ?? '';
    assert.match(body, /This anchor is not attached to any text\./);
    assert.deepEqual(await footerLabels(), ['Show in note', 'Close', 'Delete unused anchor']);
    assert.equal(await page.locator('[data-health-menu="true"]').count(), 0);
    assert.equal(
      await unusedDialog
        .locator('[data-health-action="delete-unused"]')
        .evaluate((element) => element.classList.contains('nf-button-danger')),
      true,
      'a destructive primary keeps the danger style',
    );
    await h.screenshot(artifactsPath('document-health', 'modal-unused-anchor-1440x900.png'), {
      width: 1440,
      height: 900,
    });
    // Confirm is Back + the action, and it never shows an ID.
    await unusedDialog.locator('[data-health-action="delete-unused"]').click();
    await page.waitForSelector('[data-health-confirm="delete-anchor"]');
    const confirmBody =
      (await page.locator('[data-health-dialog="true"] .nf-dialog-body').innerText()) ?? '';
    assert.match(
      confirmBody,
      /What changes: the unused anchor\. What stays: every block and branch\. One undo entry\./,
    );
    assert.doesNotMatch(confirmBody, UUID);
    assert.deepEqual(await footerLabels(), ['Back', 'Delete anchor']);
    await page.locator('[data-health-stage-back="true"]').click();
    await page.waitForSelector('[data-health-confirm="delete-anchor"]', { state: 'detached' });
    assert.equal(await page.locator('[data-health-dialog="true"]').count(), 1, 'Back returns');
    await closeModal();

    // 5 · Empty chapter: input-free body, the destructive path behind `…`.
    await ensureSection('structure');
    await clickHealthRow(`chapter:${ids.emptyChapter}`);
    assert.equal(
      (await page.locator('[data-health-dialog="true"] .nf-health-dialog-title').innerText()).trim(),
      'Empty chapter',
    );
    assert.deepEqual(await footerLabels(), ['Show in note', '…', 'Close', 'Add block']);
    assert.deepEqual(await openFooterMenu(), ['health-action-delete-chapter']);
    await chooseFooterMenu('health-action-delete-chapter');
    await page.waitForSelector('[data-health-confirm="delete-chapter"]');
    assert.deepEqual(await footerLabels(), ['Back', 'Delete chapter']);
    await page.locator('[data-health-confirm-action="delete-chapter"]').click();
    await page.waitForSelector('[data-health-dialog="true"]', { state: 'detached' });
    await page.waitForFunction(
      (chapterId) => {
        const state = window.__noteforestTest.state();
        const runtime = state.runtimes.find((item) => item.packagePath === state.activeTab);
        return !runtime?.chapterList.some((chapter) => chapter.id === chapterId);
      },
      ids.emptyChapter,
      { timeout: 10000 },
    );
  });

  it('renders the no-action footer for a hidden anchor', async () => {
    await launch(isolated('hidden'));
    await h.setWindowSize(1440, 900);
    await ui.seedDemo();

    const ids = {
      parent: 'dh-hidden-parent',
      child: 'dh-hidden-child',
      target: 'dh-hidden-target',
      anchor: 'dh-hidden-anchor',
    };
    await addTopLevelBlock(ui, ids.parent, textDoc('Parent block'));
    await addTopLevelBlock(ui, ids.child, textDoc('Hidden child'));
    await addTopLevelBlock(ui, ids.target, textDoc('Hidden target'));
    await addAnchor(ui, {
      anchorId: ids.anchor,
      blockId: ids.child,
      kind: 'text',
      selector: { kind: 'text', quote: 'Hidden' },
      binding: { kind: 'text', ranges: [{ nodePath: [0, 0], start: 0, end: 6 }] },
    });
    await applyCommand({
      type: 'branch.create',
      sourceBlockId: ids.child,
      sourceAnchorId: ids.anchor,
      targetBlockId: ids.target,
      role: 'primary',
    });
    await applyCommand({
      type: 'branch.create',
      sourceBlockId: ids.parent,
      targetBlockId: ids.child,
      role: 'primary',
    });
    await page.locator('[data-sidebar-tab="health"]').click();
    await page.waitForSelector('[data-sidebar-panel="health"]');
    // A resolved anchor with a live branch is healthy, so it is not listed.
    assert.equal(
      await page.locator(`[data-health-row="anchor:${ids.anchor}"]`).count(),
      0,
      'a healthy anchor is not an issue',
    );

    // Collapsing the parent hides the marker: the row moves to Hidden and its
    // only repair frame is Show in note + Close.
    await page.locator(`[data-branch-port="${ids.parent}"]`).click();
    await page.waitForFunction(
      (parentId) =>
        document
          .querySelector(`[data-block-card="${parentId}"]`)
          ?.getAttribute('data-collapsed') === 'true',
      ids.parent,
      { timeout: 10000 },
    );
    await page.waitForFunction(
      () =>
        document
          .querySelector(
            '[data-health-section-toggle="true"][data-health-section="hidden"] [data-health-section-count]',
          )
          ?.getAttribute('data-health-section-count') === '1',
      undefined,
      { timeout: 10000 },
    );
    await ensureSection('hidden');
    await page.waitForSelector(`[data-health-section="hidden"] [data-health-row="anchor:${ids.anchor}"]`);
    await clickHealthRow(`anchor:${ids.anchor}`);
    const dialog = page.locator('[data-health-dialog="true"]');
    assert.equal(
      (await dialog.locator('.nf-health-dialog-title').innerText()).trim(),
      'Hidden anchor',
    );
    assert.equal(
      await dialog.locator('[data-health-severity-label]').getAttribute('data-health-severity-label'),
      'Information',
    );
    assert.match(
      (await dialog.locator('.nf-dialog-body').innerText()) ?? '',
      /Its marker is hidden because a parent block is closed\./,
    );
    assert.deepEqual(await footerLabels(), ['Show in note', 'Close']);
    assert.equal(await page.locator('[data-health-menu="true"]').count(), 0);
    assert.equal(
      await dialog.locator('.nf-dialog-body button[data-health-action]').count(),
      0,
    );
    await h.screenshot(artifactsPath('document-health', 'modal-no-action-1440x900.png'), {
      width: 1440,
      height: 900,
    });
    await closeModal();
  });

  it('shows all-clear and no-document states, hides the badge at zero, and opens from the palette', async () => {
    await launch(isolated('states'));
    await h.setWindowSize(1440, 900);
    await ui.seedDemo();

    await page.locator('[data-sidebar-tab="health"]').click();
    await page.waitForSelector('[data-sidebar-panel="health"]');
    assert.equal(await page.locator('[data-health-badge]').count(), 0, 'badge hidden at zero');
    // S1 (design §4): Health always shows the summary count, all-clear included.
    assert.equal(
      (await page.locator('[data-health-summary]').innerText()).trim(),
      '0 to fix · 0 issues',
    );
    assert.equal(
      (await page.locator('[data-health-empty="true"] p').first().innerText()).trim(),
      'No issues found',
    );
    assert.match(
      await page.locator('[data-health-empty-info="true"]').innerText(),
      /0 idle · 0 orphans · 0 structure · 0 hidden/,
    );
    // S2.2 (design §2): the all-clear keeps the four sections with `0` under
    // the "No issues found" line and the information counts, so the list never
    // changes shape between documents.
    assert.deepEqual(
      await page.locator('[role="treeitem"][data-health-section]').evaluateAll((nodes) =>
        nodes.map((node) => node.getAttribute('data-health-section')),
      ),
      ['anchors', 'unused', 'structure', 'hidden'],
    );
    assert.deepEqual(
      await page
        .locator('[role="treeitem"][data-health-section] [data-health-section-count]')
        .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-health-section-count'))),
      ['0', '0', '0', '0'],
    );
    assert.equal(
      (await page.locator('[data-health-group-empty="anchors"]').innerText()).trim(),
      'No issues in this group',
      'the open section is empty, not hidden',
    );
    assert.equal(await page.locator('[data-health-row]').count(), 0, 'no issue rows at zero');
    await h.screenshot(artifactsPath('document-health', 'all-clear-1440x900.png'), {
      width: 1440,
      height: 900,
    });
    await h.screenshot(artifactsPath('chrome', 'health-all-clear-1440x900.png'), {
      width: 1440,
      height: 900,
    });
    await h.screenshot(artifactsPath('document-health', 'badge-zero-1440x900.png'), {
      width: 1440,
      height: 900,
    });

    // The palette opens the section, never a modal; a known anchor opens its modal.
    await ui.showLibrary();
    await openHealthFromPalette();
    assert.equal(await page.locator('[data-sidebar-panel="health"]').count(), 1);
    assert.equal(await page.locator('[data-health-dialog="true"]').count(), 0);
    assert.equal(
      await page.locator('[data-health-section-toggle="true"]').count(),
      4,
      'the palette entry lands on the same four-section all-clear report',
    );
    assert.equal(await page.locator('[data-health-empty="true"]').count(), 1);

    // A broken anchor: the status chip opens its first repair row, the block chip
    // opens exactly that anchor.
    const ids = { source: 'dh-state-source', target: 'dh-state-target', anchor: 'dh-state-anchor' };
    await addTopLevelBlock(ui, ids.source, textDoc('Delta omega'));
    await addTopLevelBlock(ui, ids.target, textDoc('Broken target'));
    await addAnchor(ui, {
      anchorId: ids.anchor,
      blockId: ids.source,
      kind: 'text',
      selector: { kind: 'text', quote: 'missingword' },
      binding: { kind: 'text', ranges: [{ nodePath: [0, 0], start: 0, end: 5 }] },
    });
    await addBranch(ui, {
      sourceBlockId: ids.source,
      sourceAnchorId: ids.anchor,
      targetBlockId: ids.target,
    });
    await applyCommand({
      type: 'block.editContent',
      blockId: ids.source,
      content: textDoc('Delta omega'),
    });
    await waitForBadge(1);
    assert.equal(
      await page.locator('[data-health-badge]').getAttribute('aria-label'),
      '1 anchor needs repair',
    );
    await page.locator('[data-anchor-health-chip]').scrollIntoViewIfNeeded();
    await page.locator('[data-anchor-health-chip]').click();
    await page.waitForSelector(`[data-health-dialog="true"][data-health-row="anchor:${ids.anchor}"]`);
    await closeModal();
    assert.equal(
      await page.evaluate(() => window.__noteforestTest.state().sidebarTab),
      'health',
      'the status chip opens the Health section',
    );
    await page.locator(`[data-anchor-warning="${ids.anchor}"]`).click();
    await page.waitForSelector(`[data-health-dialog="true"][data-health-row="anchor:${ids.anchor}"]`);
    await closeModal();

    const activeTab = await page.evaluate(() => window.__noteforestTest.state().activeTab);
    await page.evaluate((path) => window.__noteforestTest.closePath(path), activeTab);
    await page.waitForFunction(
      () => window.__noteforestTest.state().tabs.length === 0,
      undefined,
      { timeout: 10000 },
    );
    await ui.showHealth();
    assert.equal(
      (await page.locator('[data-health-no-document="true"]').innerText()).trim(),
      'Open a document to check its anchors.',
    );
    assert.equal(await page.locator('[data-health-badge]').count(), 0);
    await h.screenshot(artifactsPath('document-health', 'no-document-1440x900.png'), {
      width: 1440,
      height: 900,
    });

    // The Health section persists across a relaunch (session file).
    await h.flushSession();
    await h.quit();
    page = await ui.launch(isolated('states'));
    await h.setWindowSize(1440, 900);
    await page.waitForSelector('[data-sidebar-tab="health"][aria-selected="true"]');
    assert.equal(await page.locator('[data-sidebar-panel="health"]').count(), 1);
  });

  it('keeps Read mode, Page locate, and the reset on undo correct', async () => {
    const environment = isolated('page-read');
    await launch(environment);
    await h.setWindowSize(1440, 900);

    const document = multiPageBlocksDocument(20);
    const packagePath = await writePagePackage(
      environment.NOTEFOREST_LIBRARY,
      'document-health-pages',
      document,
    );
    const opened = await page.evaluate(
      (path) => window.__noteforestTest.openPath(path),
      packagePath,
    );
    assert.equal(opened, true);
    await page.waitForFunction(
      (path) => window.__noteforestTest.state().activeTab === path,
      packagePath,
      { timeout: 10000 },
    );
    await page.waitForSelector('.nf-editor[data-active="true"]');
    await applyCommand({
      type: 'anchor.create',
      anchorId: 'dh-page-anchor',
      blockId: 'b16',
      kind: 'text',
      selector: { kind: 'text', quote: 'A short' },
      binding: { kind: 'text', ranges: [{ nodePath: [0, 0], start: 0, end: 7 }] },
    });
    await applyCommand({
      type: 'chapter.create',
      chapterId: 'dh-page-empty-chapter',
      title: 'Empty chapter',
    });
    await applyCommand({
      type: 'anchor.create',
      anchorId: 'dh-page-broken',
      blockId: 'b2',
      kind: 'text',
      selector: { kind: 'text', quote: 'A short' },
      binding: { kind: 'text', ranges: [{ nodePath: [0, 0], start: 0, end: 7 }] },
    });
    await applyCommand({
      type: 'branch.create',
      sourceBlockId: 'b2',
      sourceAnchorId: 'dh-page-broken',
      targetBlockId: 'b4',
    });
    await applyCommand({
      type: 'block.editContent',
      blockId: 'b2',
      content: textDoc('Rewritten block'),
    });
    await waitForBadge(1);

    await page.locator('[data-sidebar-tab="health"]').click();
    await page.waitForSelector('[data-sidebar-panel="health"]');
    const before = await structure();

    // Read mode keeps the modal visible, keeps Show in note and Close, and
    // disables every mutation with one line of why.
    await ui.ensureInteractionMode('read');
    await clickHealthRow('anchor:dh-page-broken');
    assert.equal(await page.locator('[data-health-read-only="true"]').count(), 1);
    assert.equal(await page.locator('[data-health-action="preview-repair"]').count(), 0);
    assert.equal(await page.locator('[data-health-menu="true"]').isDisabled(), true);
    assert.equal(await page.locator('[data-health-action="show-in-note"]').isEnabled(), true);
    assert.equal(
      await page.locator('[data-health-dialog="true"] [data-health-close="true"]').last().isEnabled(),
      true,
    );
    assert.deepEqual(await footerLabels(), ['Show in note', '…', 'Close', 'Link to current selection']);
    await h.screenshot(artifactsPath('document-health', 'read-only-1440x900.png'), {
      width: 1440,
      height: 900,
    });
    assert.deepEqual(await structure(), before, 'Read mode opening and reviewing mutates nothing');
    await page.locator('[data-health-action="show-in-note"]').click();
    await page.waitForSelector('[data-health-dialog="true"]', { state: 'detached' });
    await selectedBlock('b2');
    await ui.ensureInteractionMode('edit');

    // Page: Show in note goes to the containing page and never changes layout.
    await page.keyboard.press('Meta+3');
    await page.waitForSelector('.nf-editor[data-active="true"] .nf-page-view');
    await page.waitForFunction(
      () =>
        document.querySelector('.nf-editor[data-active="true"] .nf-page-view')
          ?.getAttribute('data-ready') === 'true',
      undefined,
      { timeout: 20000 },
    );
    assert.equal(await activePageNumber(), 1);
    await ui.showHealth();
    await ensureSection('unused');
    await clickHealthRow('anchor:dh-page-anchor');
    await page.locator('[data-health-action="show-in-note"]').click();
    await page.waitForSelector('[data-health-dialog="true"]', { state: 'detached' });
    // Page mounts the visible window ±2, so b16's presence is not the signal
    // (a neighbour page can carry it at rest). The indicator is: it names the
    // page under the viewport centre after the scroll.
    await page.waitForFunction(
      () => {
        const view = document.querySelector('.nf-editor[data-active="true"] .nf-page-view');
        return Number(view?.getAttribute('data-current-page') ?? '1') > 1;
      },
      undefined,
      { timeout: 20000 },
    );
    const containingPage = await activePageNumber();
    assert.ok(containingPage > 1, `Show in note jumped to page ${containingPage}`);
    assert.ok(
      await page.evaluate(
        (number) =>
          document.querySelector(
            `.nf-editor[data-active="true"] .nf-page-sheet[data-page-number="${number}"] [data-fragment-block="b16"]`,
          ) !== null,
        containingPage,
      ),
      'the containing page is mounted with the block',
    );
    const view = await page.evaluate(
      (path) => window.__noteforestTest.viewState()[path],
      packagePath,
    );
    assert.equal(view.currentPage, containingPage);
    assert.equal(view.layout, 'page', 'Show in note never changes the layout');
  });
});
}

{
// --- m3-repair.test.mjs ---
const tempRoot = artifactsPath('m3e-ui');
const ui = createUiSession({ tempRoot });
const h = ui.harness;
const {
  isolated,
  applyCommand,
  structure,
  waitForHealthChip,
  openHealthFromChip,
  openHealthFromWarning,
} = ui;
let page;

async function launch(overrides = {}) {
  page = await ui.launch(overrides);
}

const ids = {
  text: {
    source: 'm3e-source-text',
    target: 'm3e-target-text',
    anchor: 'm3e-anchor-text-ambiguous',
  },
  brokenText: {
    source: 'm3e-source-broken-text',
    target: 'm3e-target-broken-text',
    anchor: 'm3e-anchor-text-broken',
  },
  formula: {
    source: 'm3e-source-formula',
    target: 'm3e-target-formula',
    anchor: 'm3e-anchor-formula-ambiguous',
  },
  code: {
    source: 'm3e-source-code',
    target: 'm3e-target-code',
    anchor: 'm3e-anchor-code-ambiguous',
  },
  brokenCode: {
    source: 'm3e-source-broken-code',
    target: 'm3e-target-broken-code',
    anchor: 'm3e-anchor-code-broken',
  },
};

async function openHealthRow(anchorId) {
  await page.locator('[data-sidebar-tab="health"]').click();
  await page.waitForSelector('[data-sidebar-panel="health"]');
  await page.locator(`[data-health-row="anchor:${anchorId}"] [data-health-row-button="true"]`).click();
  await page.waitForSelector(`[data-health-dialog="true"][data-health-row="anchor:${anchorId}"]`);
}

async function branchIdFor(anchorId) {
  const current = await structure();
  const branch = Object.values(current.branches).find(
    (candidate) => candidate.source.anchorId === anchorId,
  );
  assert.ok(branch !== undefined, `anchor ${anchorId} has a branch`);
  return branch.id;
}

/**
 * Five M3e anchors over the demo seed:
 * - ambiguous text, formula term, and code quote (bindings removed, same source);
 * - broken text and broken code (the quote is gone).
 * Every target block stays reachable and every branch keeps its ID.
 */
async function buildFixture() {
  await page.evaluate(() => window.__noteforestTest.seed('demo'));
  await page.waitForSelector('.nf-editor[data-active="true"] [data-block-card]');
  await h.waitSaved();

  await addTopLevelBlock(ui, ids.text.source, textDoc('Alpha eigenvalue beta eigenvalue gamma'));
  await addTopLevelBlock(ui, ids.brokenText.source, textDoc('Delta missingword omega'));
  await addTopLevelBlock(ui, ids.formula.source, formulaDoc('\\lambda + \\lambda'));
  await addTopLevelBlock(ui, ids.code.source, codeDoc('eigvals = eigvals(A)'));
  await addTopLevelBlock(ui, ids.brokenCode.source, codeDoc('const x = 1;'));
  for (const target of [
    ids.text.target,
    ids.brokenText.target,
    ids.formula.target,
    ids.code.target,
    ids.brokenCode.target,
  ]) {
    await addTopLevelBlock(ui, target, textDoc(`Target for ${target}`));
  }

  await addAnchor(ui, {
    anchorId: ids.text.anchor,
    blockId: ids.text.source,
    kind: 'text',
    selector: { kind: 'text', quote: 'eigenvalue', occurrenceHint: 1 },
    binding: { kind: 'text', ranges: [{ nodePath: [0, 0], start: 6, end: 16 }] },
  });
  await addBranch(ui, {
    sourceBlockId: ids.text.source,
    sourceAnchorId: ids.text.anchor,
    targetBlockId: ids.text.target,
  });

  await addAnchor(ui, {
    anchorId: ids.brokenText.anchor,
    blockId: ids.brokenText.source,
    kind: 'text',
    selector: { kind: 'text', quote: 'missingword', occurrenceHint: 1 },
    binding: { kind: 'text', ranges: [{ nodePath: [0, 0], start: 6, end: 17 }] },
  });
  await addBranch(ui, {
    sourceBlockId: ids.brokenText.source,
    sourceAnchorId: ids.brokenText.anchor,
    targetBlockId: ids.brokenText.target,
  });

  await addAnchor(ui, {
    anchorId: ids.formula.anchor,
    blockId: ids.formula.source,
    kind: 'formula',
    selector: {
      kind: 'formula',
      form: 'term',
      latex: '\\lambda',
      latexStart: 0,
      occurrenceHint: 1,
    },
    binding: {
      kind: 'formula',
      form: 'term',
      nodePath: [0, 0],
      latex: '\\lambda',
      occurrence: 1,
    },
  });
  await addBranch(ui, {
    sourceBlockId: ids.formula.source,
    sourceAnchorId: ids.formula.anchor,
    targetBlockId: ids.formula.target,
  });

  await addAnchor(ui, {
    anchorId: ids.code.anchor,
    blockId: ids.code.source,
    kind: 'code',
    selector: {
      kind: 'code',
      quote: 'eigvals',
      form: 'range',
      startOffset: 0,
      endOffset: 7,
      lineStart: 1,
      lineEnd: 1,
      occurrenceHint: 1,
    },
    binding: { kind: 'code', nodePath: [0], startOffset: 0, endOffset: 7 },
  });
  await addBranch(ui, {
    sourceBlockId: ids.code.source,
    sourceAnchorId: ids.code.anchor,
    targetBlockId: ids.code.target,
  });

  await addAnchor(ui, {
    anchorId: ids.brokenCode.anchor,
    blockId: ids.brokenCode.source,
    kind: 'code',
    selector: {
      kind: 'code',
      quote: 'x = 1',
      form: 'range',
      startOffset: 6,
      endOffset: 11,
      lineStart: 1,
      lineEnd: 1,
      occurrenceHint: 1,
    },
    binding: { kind: 'code', nodePath: [0], startOffset: 6, endOffset: 11 },
  });
  await addBranch(ui, {
    sourceBlockId: ids.brokenCode.source,
    sourceAnchorId: ids.brokenCode.anchor,
    targetBlockId: ids.brokenCode.target,
  });

  // Remove the content bindings but keep the same source text/quote: the
  // resolver now has to choose between repeated matches or report a loss.
  await applyCommand({
    type: 'block.editContent',
    blockId: ids.text.source,
    content: textDoc('Alpha eigenvalue beta eigenvalue gamma'),
  });
  await applyCommand({
    type: 'block.editContent',
    blockId: ids.brokenText.source,
    content: textDoc('Delta omega'),
  });
  await applyCommand({
    type: 'block.editContent',
    blockId: ids.formula.source,
    content: formulaDoc('\\lambda + \\lambda'),
  });
  await applyCommand({
    type: 'block.editContent',
    blockId: ids.code.source,
    content: codeDoc('eigvals = eigvals(A)'),
  });
  await applyCommand({
    type: 'block.editContent',
    blockId: ids.brokenCode.source,
    content: codeDoc('const y = 2;'),
  });

  await waitForHealthChip(2, 3);
  await h.waitLayout({ blocks: 17, arrows: 8 });
}

function waitAnchorSelector(anchorId, check) {
  return page.waitForFunction(
    ({ anchorId: id, expected }) => {
      const current = window.__noteforestTest.structure();
      const selector = current?.anchors[id]?.selector;
      if (selector === undefined) return false;
      if (expected.latexStart !== undefined && selector.latexStart !== expected.latexStart) {
        return false;
      }
      if (expected.startOffset !== undefined && selector.startOffset !== expected.startOffset) {
        return false;
      }
      return true;
    },
    { anchorId, expected: check },
    { timeout: 10000 },
  );
}

describe('M3e anchor repair and health', () => {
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

  it('lists health rows, filters by state, and navigates to the anchor block', async () => {
    await launch(isolated('health-list'));
    await h.setWindowSize(1440, 900);
    await buildFixture();

    const initial = await h.state();
    assert.equal(initial.dialog, null, 'no modal opens on load');

    const chip = page.locator('[data-anchor-health-chip]');
    await chip.waitFor();
    assert.equal(await chip.getAttribute('data-health-broken'), '2');
    assert.equal(await chip.getAttribute('data-health-ambiguous'), '3');
    assert.match((await chip.textContent()) ?? '', /5 anchors need repair/);

    await openHealthFromChip();
    // The status chip opens the first repair row; the sidebar behind is the list.
    assert.equal(await page.locator('[data-health-dialog="true"]').count(), 1);
    await page.locator('[data-health-dialog="true"] [data-health-close="true"]').last().click();
    await page.waitForSelector('[data-health-dialog="true"]', { state: 'detached' });

    await page.locator('[data-health-section-toggle="true"][data-health-section="anchors"]')
      .waitFor();
    assert.equal(await page.locator('[data-health-row][data-health-anchor]').count(), 5);
    assert.deepEqual(
      await page.locator('[data-health-row][data-health-anchor]').evaluateAll((rows) =>
        rows.map((row) => row.getAttribute('data-health-state')),
      ),
      ['broken', 'broken', 'ambiguous', 'ambiguous', 'ambiguous'],
    );

    const textRow = page.locator(`[data-health-row][data-health-anchor="${ids.text.anchor}"]`);
    const textRowText = (await textRow.textContent()) ?? '';
    assert.match(textRowText, /eigenvalue/);
    assert.equal(
      await textRow.locator('[data-health-branch-count]').getAttribute('data-health-branch-count'),
      '1',
      'the branch count is the only number on the row',
    );

    await mkdir(artifactsPath('m3e'), { recursive: true });
    await h.screenshot(artifactsPath('m3e', 'anchor-health-1440x900.png'), {
      width: 1440,
      height: 900,
    });

    await page.locator(`[data-health-row][data-health-anchor="${ids.text.anchor}"] [data-health-row-button="true"]`).click();
    await page.waitForSelector('[data-health-dialog="true"]');
    await page.locator('[data-health-action="show-in-note"]').click();
    await page.waitForSelector('[data-health-dialog="true"]', { state: 'detached' });
    await page.waitForFunction(
      ({ blockId, anchorId }) => {
        const current = window.__noteforestTest.state();
        const runtime = current.runtimes.find(
          (item) => item.packagePath === current.activeTab,
        );
        return (
          runtime?.selectedBlockId === blockId &&
          runtime?.selectedAnchor?.anchorId === anchorId
        );
      },
      { blockId: ids.text.source, anchorId: ids.text.anchor },
      { timeout: 10000 },
    );
    const highlighted = await page
      .locator(`[data-block-card="${ids.text.target}"]`)
      .getAttribute('data-anchor-branch-selected');
    assert.equal(highlighted, 'true');
  });

  it('repairs ambiguous formula and code candidates with stable IDs and one undo', async () => {
    await launch(isolated('health-candidates'));
    await h.setWindowSize(1440, 900);
    await buildFixture();

    const formulaBranch = await branchIdFor(ids.formula.anchor);
    const codeBranch = await branchIdFor(ids.code.anchor);
    const before = await structure();
    const formulaBranchBefore = before.branches[formulaBranch];
    const codeBranchBefore = before.branches[codeBranch];
    assert.deepEqual(before.anchors[ids.formula.anchor].selector.latexStart, 0);
    assert.deepEqual(before.anchors[ids.code.anchor].selector.startOffset, 0);

    await openHealthRow(ids.formula.anchor);
    assert.equal(await page.locator('[data-health-candidate]').count(), 2);
    const candidateText = (await page.locator('[data-health-candidate="1"]').textContent()) ?? '';
    assert.match(candidateText, /occurrence 2/);
    assert.match(candidateText, /lambda/);

    // Selecting a candidate only previews the repair. The document is still
    // byte-identical until Confirm, and Cancel leaves it that way.
    await page.locator('[data-health-candidate="1"]').click();
    await page.locator('[data-health-action="preview-repair"]').click();
    await page.waitForSelector('[data-health-preview="true"]');
    const previewText = (await page.locator('[data-health-preview="true"]').textContent()) ?? '';
    assert.match(previewText, /Before/);
    assert.match(previewText, /After/);
    assert.match(previewText, /Formula term · occurrence 1/);
    assert.match(previewText, /Formula term · occurrence 2/);
    assert.match(previewText, /Term binding · occurrence 2/);
    assert.match(previewText, /What stays: the branch, its target, the block\./);
    assert.doesNotMatch(previewText, new RegExp(ids.formula.anchor), 'no anchor ID in the confirm stage');
    assert.doesNotMatch(previewText, new RegExp(ids.formula.target), 'no target ID in the confirm stage');
    assert.deepEqual(await structure(), before, 'candidate selection does not mutate');
    await mkdir(artifactsPath('m3-repair'), { recursive: true });
    await h.screenshot(artifactsPath('m3-repair', 'anchor-repair-preview-1440x900.png'), {
      width: 1440,
      height: 900,
    });
    await page.locator('[data-health-preview-back="true"]').click();
    await page.waitForSelector('[data-health-preview="true"]', { state: 'detached' });
    assert.deepEqual(await structure(), before, 'Back does not mutate');
    assert.equal(await page.locator('[data-health-dialog="true"]').count(), 1, 'the issue stays open');

    await page.locator('[data-health-candidate="1"]').click();
    await page.locator('[data-health-action="preview-repair"]').click();
    await page.waitForSelector('[data-health-preview="true"]');
    await page.locator('[data-health-preview-confirm="true"]').click();
    await page.waitForSelector('[data-health-dialog="true"]', { state: 'detached' });
    await waitAnchorSelector(ids.formula.anchor, { latexStart: 10 });

    const formulaRepaired = await structure();
    assert.deepEqual(formulaRepaired.branches[formulaBranch], formulaBranchBefore);
    assert.ok(formulaRepaired.blocks[ids.formula.target] !== undefined);
    assert.equal(formulaRepaired.anchors[ids.formula.anchor].id, ids.formula.anchor);
    assert.equal(formulaRepaired.anchors[ids.formula.anchor].selector.occurrenceHint, 2);

    await page.keyboard.press('Meta+z');
    await waitAnchorSelector(ids.formula.anchor, { latexStart: 0 });
    const formulaUndone = await structure();
    assert.deepEqual(formulaUndone.anchors[ids.formula.anchor].selector, before.anchors[ids.formula.anchor].selector);
    assert.deepEqual(formulaUndone.branches[formulaBranch], formulaBranchBefore);

    await openHealthRow(ids.code.anchor);
    assert.equal(await page.locator('[data-health-candidate]').count(), 2);
    const codeCandidate = (await page.locator('[data-health-candidate="1"]').textContent()) ?? '';
    assert.match(codeCandidate, /lines 1–1/);
    assert.match(codeCandidate, /eigvals/);
    await page.locator('[data-health-candidate="1"]').click();
    await page.locator('[data-health-action="preview-repair"]').click();
    await page.waitForSelector('[data-health-preview="true"]');
    assert.equal(await page.locator('[data-health-preview-origin]').getAttribute('data-health-preview-origin'), 'candidate');
    await page.locator('[data-health-preview-confirm="true"]').click();
    await page.waitForSelector('[data-health-dialog="true"]', { state: 'detached' });
    await waitAnchorSelector(ids.code.anchor, { startOffset: 10 });

    const codeRepaired = await structure();
    assert.deepEqual(codeRepaired.branches[codeBranch], codeBranchBefore);
    assert.ok(codeRepaired.blocks[ids.code.target] !== undefined);
    assert.equal(codeRepaired.anchors[ids.code.anchor].selector.occurrenceHint, 2);

    await page.keyboard.press('Meta+z');
    await waitAnchorSelector(ids.code.anchor, { startOffset: 0 });
    const codeUndone = await structure();
    assert.deepEqual(codeUndone.anchors[ids.code.anchor].selector, before.anchors[ids.code.anchor].selector);
    assert.deepEqual(codeUndone.branches[codeBranch], codeBranchBefore);
  });

  it('keeps copy/fallback states, keeps broken, attaches, and deletes one branch without deleting targets', async () => {
    await launch(isolated('health-actions'));
    await h.setWindowSize(1440, 900);
    await buildFixture();

    const brokenTextWarning = page.locator(`[data-anchor-warning="${ids.brokenText.anchor}"]`);
    await brokenTextWarning.waitFor();
    assert.equal(await brokenTextWarning.getAttribute('data-anchor-state'), 'broken');
    assert.equal((await brokenTextWarning.textContent())?.trim(), 'Lost anchor');

    const ambiguousTextWarning = page.locator(`[data-anchor-warning="${ids.text.anchor}"]`);
    await ambiguousTextWarning.waitFor();
    assert.equal(await ambiguousTextWarning.getAttribute('data-anchor-state'), 'ambiguous');
    assert.equal((await ambiguousTextWarning.textContent())?.trim(), 'Ambiguous anchor');

    const ambiguousFormulaCallout = page.locator(
      `[data-callout-row="true"][data-anchor-id="${ids.formula.anchor}"] .nf-callout-state`,
    );
    await ambiguousFormulaCallout.waitFor();
    assert.equal(await ambiguousFormulaCallout.getAttribute('data-anchor-state'), 'ambiguous');
    assert.equal((await ambiguousFormulaCallout.textContent())?.trim(), 'Ambiguous');

    const brokenCodeCallout = page.locator(
      `[data-callout-row="true"][data-anchor-id="${ids.brokenCode.anchor}"] .nf-callout-state`,
    );
    await brokenCodeCallout.waitFor();
    assert.equal(await brokenCodeCallout.getAttribute('data-anchor-state'), 'broken');
    assert.equal((await brokenCodeCallout.textContent())?.trim(), 'Lost anchor');

    for (const target of [
      ids.text.target,
      ids.brokenText.target,
      ids.formula.target,
      ids.code.target,
      ids.brokenCode.target,
    ]) {
      assert.equal(
        await page.locator(`[data-block-card="${target}"]`).count(),
        1,
        `broken/ambiguous fallback keeps target ${target} visible`,
      );
    }

    // S2.1 retired Keep as is: reviewing a broken anchor and closing the modal
    // changes nothing at all.
    const beforeClose = await structure();
    await openHealthFromWarning(ids.brokenText.anchor);
    assert.equal(await page.locator('[data-health-action="keep"]').count(), 0);
    await page.locator('[data-health-dialog="true"] [data-health-close="true"]').last().click();
    await page.waitForSelector('[data-health-dialog="true"]', { state: 'detached' });
    assert.deepEqual(await structure(), beforeClose, 'closing a broken issue never mutates the document');
    assert.equal(await page.locator('[data-anchor-health-chip]').count(), 1);
    assert.equal(
      await page
        .locator('[data-anchor-health-chip]')
        .getAttribute('data-health-broken'),
      '2',
      'closing the issue does not hide the warning or health count',
    );

    await openHealthFromWarning(ids.brokenCode.anchor);
    await page.locator('[data-health-dialog="true"] [data-health-menu="true"]').click();
    await page.waitForSelector('[data-health-menu-list="true"]');
    await page.locator('[data-menu-entry="health-action-attach"]').click();
    await page.waitForSelector('[data-health-confirm="attach"]');
    await page.locator('[data-health-confirm-action="attach"]').click();
    await page.waitForSelector('[data-health-dialog="true"]', { state: 'detached' });
    await page.waitForFunction(
      ({ anchorId, targetId }) => {
        const current = window.__noteforestTest.structure();
        const branch = Object.values(current?.branches ?? {}).find(
          (candidate) => candidate.targetBlockId === targetId,
        );
        return (
          current?.anchors?.[anchorId] === undefined &&
          branch !== undefined &&
          branch.source.anchorId === undefined &&
          current?.blocks?.[targetId] !== undefined
        );
      },
      { anchorId: ids.brokenCode.anchor, targetId: ids.brokenCode.target },
      { timeout: 10000 },
    );
    await waitForHealthChip(1, 3);

    await page.keyboard.press('Meta+z');
    await page.waitForFunction(
      (anchorId) => {
        const current = window.__noteforestTest.structure();
        return current?.anchors?.[anchorId] !== undefined;
      },
      ids.brokenCode.anchor,
      { timeout: 10000 },
    );
    await waitForHealthChip(2, 3);
    const afterAttachUndo = await structure();
    const restoredBranch = Object.values(afterAttachUndo.branches).find(
      (candidate) => candidate.source.anchorId === ids.brokenCode.anchor,
    );
    assert.ok(restoredBranch !== undefined);
    assert.ok(afterAttachUndo.blocks[ids.brokenCode.target] !== undefined);

    const branchBeforeDelete = await branchIdFor(ids.brokenText.anchor);
    await openHealthFromWarning(ids.brokenText.anchor);
    await page.locator('[data-health-action="delete-branch"]').click();
    await page.waitForSelector('[data-health-confirm="delete-branch"]');
    await page.locator('[data-health-confirm-action="delete-branch"]').click();
    await page.waitForSelector('[data-health-dialog="true"]', { state: 'detached' });
    await page.waitForFunction(
      ({ branchId, targetId }) => {
        const current = window.__noteforestTest.structure();
        return (
          current?.branches?.[branchId] === undefined &&
          current?.blocks?.[targetId] !== undefined
        );
      },
      { branchId: branchBeforeDelete, targetId: ids.brokenText.target },
      { timeout: 10000 },
    );
    const afterDelete = await structure();
    assert.ok(afterDelete.anchors[ids.brokenText.anchor] !== undefined, 'anchor stays idle');
    assert.ok(afterDelete.blocks[ids.brokenText.target] !== undefined, 'target is never deleted');
    await waitForHealthChip(1, 3);

    await page.keyboard.press('Meta+z');
    await page.waitForFunction(
      (branchId) => {
        const current = window.__noteforestTest.structure();
        return current?.branches?.[branchId] !== undefined;
      },
      branchBeforeDelete,
      { timeout: 10000 },
    );
    await waitForHealthChip(2, 3);
  });

  it('relinks a broken text anchor from the editor selection', async () => {
    await launch(isolated('health-relink'));
    await h.setWindowSize(1440, 900);
    await buildFixture();

    const branchId = await branchIdFor(ids.brokenText.anchor);
    const prose = page
      .locator(
        `[data-block-card="${ids.brokenText.source}"] .nf-block-prose p`,
      )
      .first();
    assert.equal((await prose.textContent())?.trim(), 'Delta omega');
    await prose.click({ position: { x: 2, y: 8 } });
    await page.waitForSelector(
      `[data-block-card="${ids.brokenText.source}"] .nf-single-block-prosemirror`,
      { timeout: 10000 },
    );
    // Walk back from the block end so the selection does not depend on the
    // async single-editor caret placement after the activation click.
    await page.keyboard.press('Meta+ArrowRight');
    await page.keyboard.down('Shift');
    for (let index = 0; index < 5; index += 1) await page.keyboard.press('ArrowLeft');
    await page.keyboard.up('Shift');
    await page
      .locator(
        '[data-testid="selection-toolbar"] [data-action="branch-from-selection"]',
      )
      .waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(
      await page.evaluate(() => window.getSelection()?.toString() ?? ''),
      'omega',
    );

    await openHealthFromWarning(ids.brokenText.anchor);
    const beforeRelink = await structure();
    await page.locator('[data-health-action="relink"]').click();
    await page.waitForSelector('[data-health-preview="true"]');
    assert.equal(
      await page.locator('[data-health-preview="true"]').getAttribute('data-health-preview-origin'),
      'selection',
    );
    const relinkPreview = (await page.locator('[data-health-preview="true"]').textContent()) ?? '';
    assert.match(relinkPreview, /missingword/);
    assert.match(relinkPreview, /omega/);
    assert.match(relinkPreview, /What stays: the branch, its target, the block\./);
    assert.doesNotMatch(relinkPreview, new RegExp(ids.brokenText.anchor), 'no anchor ID');
    assert.doesNotMatch(relinkPreview, new RegExp(branchId), 'no branch ID');
    assert.deepEqual(await structure(), beforeRelink, 'relink preview does not mutate');
    await page.locator('[data-health-preview-back="true"]').click();
    await page.waitForSelector('[data-health-preview="true"]', { state: 'detached' });
    assert.deepEqual(await structure(), beforeRelink, 'relink Back does not mutate');
    assert.equal(
      (await structure()).anchors[ids.brokenText.anchor].selector.quote,
      'missingword',
    );

    await page.locator('[data-health-action="relink"]').click();
    await page.waitForSelector('[data-health-preview="true"]');
    await page.locator('[data-health-preview-confirm="true"]').click();
    await page.waitForSelector('[data-health-dialog="true"]', { state: 'detached' });
    await page.waitForFunction(
      (anchorId) => {
        const current = window.__noteforestTest.structure();
        return current?.anchors?.[anchorId]?.selector?.quote === 'omega';
      },
      ids.brokenText.anchor,
      { timeout: 10000 },
    );

    const repaired = await structure();
    assert.equal(
      repaired.branches[branchId]?.source.anchorId,
      ids.brokenText.anchor,
    );
    assert.ok(repaired.blocks[ids.brokenText.target] !== undefined);
    await page
      .locator(`[data-anchor-warning="${ids.brokenText.anchor}"]`)
      .waitFor({ state: 'detached', timeout: 10000 });
  });
});
}

{
// --- m3h3-live-health.test.mjs ---
const tempRoot = artifactsPath('m3h3-ui');
const ui = createUiSession({ tempRoot });
const h = ui.harness;
const {
  isolated,
  applyCommand,
  structure,
  seedDemo,
  waitForHealthChip,
  openHealthFromChip,
  openHealthFromWarning,
} = ui;
let page;

async function launch(overrides = {}) {
  page = await ui.launch(overrides);
}

const ids = {
  live: {
    source: 'm3h3-live-source',
    target: 'm3h3-live-target',
    anchor: 'm3h3-live-anchor',
    branch: 'm3h3-live-branch',
  },
  idle: {
    source: 'm3h3-idle-source',
    target: 'm3h3-idle-target',
    anchor: 'm3h3-idle-anchor',
    branch: 'm3h3-idle-branch',
  },
  broken: {
    source: 'm3h3-broken-source',
    target: 'm3h3-broken-target',
    anchor: 'm3h3-broken-anchor',
    branch: 'm3h3-broken-branch',
  },
};

async function pressTabUntilDataAttribute(attribute, value, max = 12) {
  for (let index = 0; index < max; index += 1) {
    const current = await page.evaluate((name) => {
      const active = document.activeElement;
      return active instanceof HTMLElement ? active.getAttribute(name) : null;
    }, attribute);
    if (current === value) return;
    await page.keyboard.press('Tab');
  }
  assert.fail(`keyboard focus never reached ${attribute}="${value}"`);
}

describe('M3h3 live anchor health and idle removal', () => {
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

  it('marks a deleted text anchor broken live, repairs, and clears on undo/redo', async () => {
    await launch(isolated('live'));
    await h.setWindowSize(1440, 900);
    await seedDemo();

    await addTopLevelBlock(ui, ids.live.source, textDoc('Alpha symmetric beta'));
    await addTopLevelBlock(ui, ids.live.target, textDoc('Live target'));
    await addAnchor(ui, {
      anchorId: ids.live.anchor,
      blockId: ids.live.source,
      kind: 'text',
      selector: { kind: 'text', quote: 'symmetric' },
      binding: { kind: 'text', ranges: [{ nodePath: [0, 0], start: 6, end: 15 }] },
    });
    await addBranch(ui, {
      branchId: ids.live.branch,
      sourceBlockId: ids.live.source,
      sourceAnchorId: ids.live.anchor,
      targetBlockId: ids.live.target,
    });
    await h.waitLayout({ blocks: 9, arrows: 4 });

    const sourceCard = page.locator(`[data-block-card="${ids.live.source}"]`);
    await page.locator(`[data-callout-row="true"][data-anchor-id="${ids.live.anchor}"]`).waitFor();
    assert.equal(await page.locator(`[data-anchor-warning="${ids.live.anchor}"]`).count(), 0);
    assert.equal(await sourceCard.locator('.nf-callout-state').count(), 0);

    // Delete the anchored word through the real editor, not a structural
    // command. Wait only for the live warning: no click or forced render.
    const prose = sourceCard.locator('.nf-block-prose p').first();
    await prose.click({ position: { x: 2, y: 8 } });
    await page.waitForSelector(
      `[data-block-card="${ids.live.source}"] .nf-single-block-prosemirror`,
      { timeout: 10000 },
    );
    // Walk back from the block end so the selection does not depend on the
    // async single-editor caret placement after the activation click.
    await page.keyboard.press('Meta+ArrowRight');
    for (let index = 0; index < 5; index += 1) await page.keyboard.press('ArrowLeft');
    await page.keyboard.down('Shift');
    for (let index = 0; index < 9; index += 1) await page.keyboard.press('ArrowLeft');
    await page.keyboard.up('Shift');
    await page
      .locator('[data-testid="selection-toolbar"]')
      .waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(
      await page.evaluate(() => window.getSelection()?.toString() ?? ''),
      'symmetric',
    );
    await page.keyboard.press('Backspace');

    const warning = page.locator(`[data-anchor-warning="${ids.live.anchor}"]`);
    await warning.waitFor({ state: 'visible', timeout: 10000 });
    await page
      .locator(
        `[data-callout-row="true"][data-anchor-id="${ids.live.anchor}"] .nf-callout-state[data-anchor-state="broken"]`,
      )
      .waitFor({ timeout: 10000 });
    await waitForHealthChip(1, 0);
    assert.equal((await warning.textContent())?.trim(), 'Lost anchor');
    assert.equal(await warning.getAttribute('data-anchor-state'), 'broken');

    const broken = await structure();
    assert.ok(broken.blocks[ids.live.target] !== undefined, 'the target still exists');
    assert.equal(
      broken.branches[ids.live.branch]?.source.anchorId,
      ids.live.anchor,
      'the branch stays anchored',
    );
    assert.equal(
      JSON.stringify(broken.blocks[ids.live.source].content).includes('symmetric'),
      false,
      'the anchored text is gone from canonical content',
    );

    await sourceCard.evaluate((element) => element.scrollIntoView({ block: 'center' }));
    await h.waitLayout({ blocks: 9, arrows: 4 });
    await mkdir(artifactsPath('m3h3'), { recursive: true });
    await h.screenshot(artifactsPath('m3h3', 'live-broken-warning-1440x900.png'), {
      width: 1440,
      height: 900,
    });

    await openHealthFromWarning(ids.live.anchor);
    const detail =
      (await page.locator('[data-health-dialog="true"]').textContent()) ?? '';
    assert.match(detail, /Lost anchor/);
    assert.match(detail, /symmetric/);
    assert.match(detail, /Live target/);
    await h.screenshot(artifactsPath('m3h3', 'live-broken-repair-1440x900.png'), {
      width: 1440,
      height: 900,
    });
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-health-dialog="true"]', { state: 'detached' });
    await waitForHealthChip(1, 0);

    await page.keyboard.press('Meta+z');
    await page.waitForFunction(
      (anchorId) => {
        const scope = document.querySelector('.nf-editor[data-active="true"]');
        const card = scope?.querySelector('[data-block-card="m3h3-live-source"]');
        return (
          card !== null &&
          card !== undefined &&
          card.textContent?.includes('symmetric') === true &&
          card.querySelector(`[data-anchor-warning="${anchorId}"]`) === null
        );
      },
      ids.live.anchor,
      { timeout: 10000 },
    );
    await waitForHealthChip(0, 0);
    assert.equal(
      await page
        .locator(
          `[data-callout-row="true"][data-anchor-id="${ids.live.anchor}"] .nf-callout-state`,
        )
        .count(),
      0,
      'undo clears the callout warning too',
    );
    const undone = await structure();
    assert.equal(
      JSON.stringify(undone.blocks[ids.live.source].content).includes('"symmetric"'),
      true,
    );
    assert.deepEqual(undone.anchors[ids.live.anchor], broken.anchors[ids.live.anchor]);
    assert.deepEqual(undone.branches[ids.live.branch], broken.branches[ids.live.branch]);

    await page.keyboard.press('Meta+Shift+z');
    await warning.waitFor({ state: 'visible', timeout: 10000 });
    await waitForHealthChip(1, 0);
    await page
      .locator(
        `[data-callout-row="true"][data-anchor-id="${ids.live.anchor}"] .nf-callout-state[data-anchor-state="broken"]`,
      )
      .waitFor({ timeout: 10000 });
    const redone = await structure();
    assert.ok(redone.blocks[ids.live.target] !== undefined);
    assert.equal(redone.branches[ids.live.branch]?.source.anchorId, ids.live.anchor);
  });

  it('removes an idle anchor from All anchors by keyboard, with one exact undo', async () => {
    await launch(isolated('idle'));
    await h.setWindowSize(1440, 900);
    await seedDemo();

    await addTopLevelBlock(ui, ids.idle.source, textDoc('Alpha symmetric beta'));
    await addTopLevelBlock(ui, ids.idle.target, textDoc('Idle target'));
    await addAnchor(ui, {
      anchorId: ids.idle.anchor,
      blockId: ids.idle.source,
      kind: 'text',
      selector: { kind: 'text', quote: 'Alpha' },
      binding: { kind: 'text', ranges: [{ nodePath: [0, 0], start: 0, end: 5 }] },
    });
    await addBranch(ui, {
      branchId: ids.idle.branch,
      sourceBlockId: ids.idle.source,
      sourceAnchorId: ids.idle.anchor,
      targetBlockId: ids.idle.target,
    });
    await h.waitLayout({ blocks: 9, arrows: 4 });
    await applyCommand({
      type: 'branch.delete',
      branchId: ids.idle.branch,
      targetHandling: { kind: 'promote' },
    });
    await page.waitForFunction(
      (anchorId) => {
        const current = window.__noteforestTest.structure();
        return (
          current?.anchors?.[anchorId] !== undefined &&
          Object.values(current?.branches ?? {}).every(
            (branch) => branch.source.anchorId !== anchorId,
          )
        );
      },
      ids.idle.anchor,
      { timeout: 10000 },
    );
    await h.waitLayout({ blocks: 9, arrows: 3 });

    const before = await structure();
    assert.ok(before.blocks[ids.idle.target] !== undefined, 'the promoted target survives');
    assert.equal(await page.locator('[data-anchor-health-chip]').count(), 0);

    // The chip is hidden when no anchor needs repair, so the palette is the
    // keyboard path to the Health section.
    await page.keyboard.press('Meta+k');
    await page.waitForSelector('.nf-palette');
    await page.locator('.nf-palette-input').fill('Document health');
    await page.getByRole('option', { name: /Document health/ }).first().waitFor({ timeout: 10000 });
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-sidebar-panel="health"]');

    const unusedToggle = page.locator(
      '[data-health-section-toggle="true"][data-health-section="unused"]',
    );
    await unusedToggle.waitFor();
    if ((await unusedToggle.getAttribute('aria-expanded')) !== 'true') {
      await unusedToggle.click();
    }

    const idleRow = page.locator(`[data-health-row="anchor:${ids.idle.anchor}"]`);
    await idleRow.waitFor();
    assert.equal(await idleRow.getAttribute('data-health-state'), 'idle');
    const idleButton = idleRow.locator('[data-health-row-button="true"]');
    assert.equal(
      (await idleButton.locator('.nf-health-row-quote').innerText()).trim(),
      '“Alpha”',
      'the first line is the quote',
    );
    assert.equal(
      (await idleButton.locator('.nf-health-row-state').innerText()).trim(),
      'Anchor with no branches',
      'the second line names the state (S2.1 rename)',
    );
    assert.equal(
      await idleRow.locator('[data-health-branch-count]').count(),
      0,
      'a zero branch count is not rendered',
    );
    assert.equal(
      await page.locator('[data-health-row] [data-health-action]').count(),
      0,
      'a row carries no action of its own',
    );
    await idleButton.click();
    await page.waitForSelector('[data-health-dialog="true"]');
    const idleDialog = (await page.locator('[data-health-dialog="true"]').innerText()) ?? '';
    assert.match(idleDialog, /Anchor with no branches/);
    assert.match(idleDialog, /Nothing branches from this anchor\./);
    // Remove anchor is a footer `…` action; Add a branch is the primary.
    assert.equal(await page.locator('[data-health-action="remove-anchor"]').count(), 0);
    assert.equal(await page.locator('[data-health-action="add-branch"]').count(), 1);
    await page.locator('[data-health-dialog="true"] [data-health-menu="true"]').click();
    await page.waitForSelector('[data-health-menu-list="true"]');
    assert.equal(
      await page.locator('[data-menu-entry="health-action-remove-anchor"]').count(),
      1,
    );
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-health-menu-list="true"]', { state: 'detached' });

    await mkdir(artifactsPath('m3h3'), { recursive: true });
    await h.screenshot(artifactsPath('m3h3', 'idle-anchor-health-1440x900.png'), {
      width: 1440,
      height: 900,
    });

    // The removal is keyboard-reachable through the footer `…` slot.
    await pressTabUntilDataAttribute('data-health-menu', 'true');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-health-menu-list="true"]');
    await page.waitForFunction(
      () =>
        document.activeElement?.getAttribute('data-menu-entry') ===
        'health-action-remove-anchor',
      undefined,
      { timeout: 5000 },
    );
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-health-dialog="true"]', { state: 'detached' });
    await page.waitForFunction(
      (anchorId) => window.__noteforestTest.structure()?.anchors?.[anchorId] === undefined,
      ids.idle.anchor,
      { timeout: 10000 },
    );

    const removed = await structure();
    assert.ok(removed.blocks[ids.idle.target] !== undefined, 'moving the anchor never deletes the target');
    assert.deepEqual(removed.branches, before.branches, 'no branch is created or deleted');
    assert.equal(
      JSON.stringify(removed.blocks[ids.idle.source].content).includes(ids.idle.anchor),
      false,
      'the content binding is gone',
    );
    assert.equal(await page.locator('[data-anchor-health-chip]').count(), 0);
    await h.screenshot(artifactsPath('m3h3', 'idle-anchor-removed-1440x900.png'), {
      width: 1440,
      height: 900,
    });

    await page.keyboard.press('Meta+z');
    await page.waitForFunction(
      (anchorId) => window.__noteforestTest.structure()?.anchors?.[anchorId] !== undefined,
      ids.idle.anchor,
      { timeout: 10000 },
    );
    const restored = await structure();
    assert.deepEqual(restored.anchors, before.anchors, 'one undo restores the idle anchor exactly');
    assert.deepEqual(
      restored.blocks[ids.idle.source].content,
      before.blocks[ids.idle.source].content,
      'one undo restores the exact content binding',
    );
    assert.ok(restored.blocks[ids.idle.target] !== undefined);

    // A live (broken) anchor is offered Repair, never the idle Remove path.
    await addTopLevelBlock(ui, ids.broken.source, textDoc('Delta omega'));
    await addTopLevelBlock(ui, ids.broken.target, textDoc('Broken target'));
    await addAnchor(ui, {
      anchorId: ids.broken.anchor,
      blockId: ids.broken.source,
      kind: 'text',
      selector: { kind: 'text', quote: 'missingword' },
      binding: { kind: 'text', ranges: [{ nodePath: [0, 0], start: 0, end: 5 }] },
    });
    await addBranch(ui, {
      branchId: ids.broken.branch,
      sourceBlockId: ids.broken.source,
      sourceAnchorId: ids.broken.anchor,
      targetBlockId: ids.broken.target,
    });
    // Remove the content binding while keeping the anchor record and branch:
    // the stored quote is gone, so the live anchor is broken and must offer
    // Repair rather than the idle Remove path.
    await applyCommand({
      type: 'block.editContent',
      blockId: ids.broken.source,
      content: textDoc('Delta omega'),
    });
    await waitForHealthChip(1, 0);
    await openHealthFromChip();
    assert.equal(
      await page.locator('[data-health-dialog="true"] [data-health-action="remove-anchor"]').count(),
      0,
      'a live anchor never offers the idle Remove path',
    );
    await page.locator('[data-health-dialog="true"] [data-health-menu="true"]').click();
    await page.waitForSelector('[data-health-menu-list="true"]');
    assert.deepEqual(
      await page
        .locator('[data-health-menu-list="true"] [role="menuitem"]')
        .evaluateAll((items) => items.map((item) => item.getAttribute('data-menu-entry'))),
      ['health-action-attach', 'health-action-delete-anchor'],
      'a live anchor keeps the branch and delete actions behind `…`',
    );
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-health-menu-list="true"]', { state: 'detached' });
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-health-dialog="true"]', { state: 'detached' });
    const finalUnusedToggle = page.locator(
      '[data-health-section-toggle="true"][data-health-section="unused"]',
    );
    if ((await finalUnusedToggle.getAttribute('aria-expanded')) === 'false') {
      await finalUnusedToggle.click();
    }
    await page
      .locator(`[data-health-row="anchor:${ids.idle.anchor}"] [data-health-row-button="true"]`)
      .click();
    await page.waitForSelector('[data-health-dialog="true"]');
    await page.locator('[data-health-dialog="true"] [data-health-menu="true"]').click();
    await page.waitForSelector('[data-health-menu-list="true"]');
    assert.equal(
      await page.locator('[data-menu-entry="health-action-remove-anchor"]').count(),
      1,
    );
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-health-menu-list="true"]', { state: 'detached' });
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-health-dialog="true"]', { state: 'detached' });
  });
});
}
