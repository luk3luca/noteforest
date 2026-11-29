import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, rm } from 'node:fs/promises';
import { artifactsPath } from '../support/harness.mjs';
import { createUiSession } from '../support/ui-session.mjs';
import { addTopLevelBlock, textDoc } from '../support/fixtures.mjs';

{
// --- m3-formula-anchor.test.mjs ---
const tempRoot = artifactsPath('m3c1-ui');
const ui = createUiSession({ tempRoot });
const h = ui.harness;
const {
  isolated,
  applyCommand,
  structure,
  seedDemo,
  waitForCallouts,
  waitForFormulaBinding,
} = ui;
let page;

async function launch(overrides = {}) {
  page = await ui.launch(overrides);
}

describe('NoteForest M3c1 whole-formula anchors', () => {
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

  it('branches from a block formula, undoes once, reuses the anchor, and reloads', async () => {
    const env = isolated('formula-anchor');
    await launch(env);
    await h.setWindowSize(1440, 900);
    await seedDemo();

    const parentId = 'm3c1-formula-parent';
    const latex = 'E = mc^2';
    await addTopLevelBlock(ui, parentId, {
      type: 'doc',
      children: [
        { type: 'paragraph', children: [{ type: 'text', text: 'Formula source' }] },
        { type: 'mathBlock', attrs: { latex } },
      ],
    });
    await h.waitLayout({ blocks: 8, arrows: 3 });
    const before = await structure();

    const sourceFormula = page.locator(
      `[data-block-card="${parentId}"] [data-type="block-math"].tiptap-mathematics-render`,
    );
    await sourceFormula.waitFor();
    await sourceFormula.click();
    await page.waitForFunction(
      (id) => {
        const card = document.querySelector(
          `.nf-editor[data-active="true"] [data-block-card="${id}"]`,
        );
        return (
          card?.querySelector('.tiptap-mathematics-render.ProseMirror-selectednode') !== null &&
          card?.querySelector('.tiptap-mathematics-render.ProseMirror-selectednode') !== undefined
        );
      },
      parentId,
      { timeout: 10000 },
    );
    await h.waitSelected(parentId);

    // ⌘⇧Return creates the whole-formula anchor, child and branch in one step.
    await page.keyboard.press('Meta+Shift+Enter');
    await h.waitCanonicalBlockCount(9);
    await h.waitBlockCount(9);
    await h.waitLayout({ blocks: 9, arrows: 4 });

    const created = await structure();
    const anchorId = Object.keys(created.anchors).find(
      (id) => created.anchors[id].kind === 'formula',
    );
    assert.equal(typeof anchorId, 'string');
    const anchor = created.anchors[anchorId];
    assert.equal(anchor.blockId, parentId);
    assert.equal(anchor.kind, 'formula');
    assert.equal(anchor.quote, latex);
    assert.deepEqual(anchor.selector, { kind: 'formula', form: 'whole', latex });
    const childBranch = Object.values(created.branches).find(
      (branch) => branch.source.anchorId === anchorId,
    );
    assert.equal(childBranch?.role, 'primary');
    assert.equal(childBranch?.source.blockId, parentId);
    const childId = childBranch?.targetBlockId;
    assert.equal(typeof childId, 'string');

    // The formula node carries the atomic binding; the callout chip renders the
    // selector LaTeX inline with KaTeX and keeps the lane/routing projection.
    await waitForFormulaBinding(parentId, anchorId);
    const callout = page.locator(`[data-callout-row="true"][data-anchor-id="${anchorId}"]`);
    await callout.waitFor();
    const quoteChip = callout.locator('.nf-callout-quote');
    assert.equal(await quoteChip.getAttribute('data-anchor-kind'), 'formula');
    assert.equal(await quoteChip.getAttribute('data-anchor-quote'), latex);
    assert.equal(await quoteChip.getAttribute('data-anchor-formula'), 'katex');
    assert.equal(await quoteChip.locator('.nf-callout-quote-formula .katex').count(), 1);
    assert.match(await quoteChip.getAttribute('title'), /E = mc\^2/);
    assert.equal(await quoteChip.getAttribute('data-anchor-state'), 'resolved');
    // The squared chip is not a pill: the control radius is 3 px.
    assert.equal(await quoteChip.evaluate((el) => getComputedStyle(el).borderRadius), '3px');
    await waitForCallouts(parentId, 1, { polling: 100 });

    // The child is focused and editable immediately after the branch.
    await page.waitForFunction(
      (expected) => {
        const current = window.__noteforestTest.state();
        const runtime = current.runtimes.find((item) => item.packagePath === current.activeTab);
        if (runtime?.selectedBlockId !== expected) return false;
        const node = window.getSelection()?.anchorNode;
        if (node === null || node === undefined) return false;
        const element = node instanceof Element ? node : node.parentElement;
        return element?.closest('[data-block-card]')?.getAttribute('data-block-card') === expected;
      },
      childId,
      { timeout: 10000 },
    );

    // One ⌘Z removes branch, child and the new anchor exactly.
    await page.keyboard.press('Meta+z');
    await h.waitCanonicalBlockCount(8);
    await h.waitBlockCount(8);
    assert.deepEqual(
      await page.evaluate(() => window.__noteforestTest.structure()),
      before,
      'undo restores the source content and removes every created record',
    );
    await page.waitForSelector('[data-anchor-kind="formula"][data-anchor-ids]', {
      state: 'detached',
    });

    // Redo restores the same IDs and focuses the child again.
    await page.keyboard.press('Meta+Shift+z');
    await h.waitCanonicalBlockCount(9);
    const redone = await structure();
    assert.deepEqual(Object.keys(redone.blocks).sort(), Object.keys(created.blocks).sort());
    assert.deepEqual(Object.keys(redone.anchors).sort(), Object.keys(created.anchors).sort());
    assert.deepEqual(Object.keys(redone.branches).sort(), Object.keys(created.branches).sort());
    assert.deepEqual(redone.anchors[anchorId], created.anchors[anchorId]);
    assert.equal(redone.branches[childBranch.id]?.source.anchorId, anchorId);

    // The floating toolbar is suppressed for a formula NodeSelection (the
    // formula source row owns formula actions); ⌘⇧Enter runs the same branch
    // command and must reuse the exact anchor.
    const formula = page.locator(
      `[data-block-card="${parentId}"] [data-type="block-math"].tiptap-mathematics-render`,
    );
    await formula.click();
    await page.keyboard.press('Meta+Shift+Enter');
    await h.waitCanonicalBlockCount(10);
    await h.waitBlockCount(10);
    const reused = await structure();
    assert.deepEqual(Object.keys(reused.anchors), [anchorId]);
    assert.equal(
      Object.values(reused.branches).filter(
        (branch) => branch.source.anchorId === anchorId,
      ).length,
      2,
      'the toolbar reuses the existing formula anchor',
    );
    await page.keyboard.press('Meta+z');
    await h.waitCanonicalBlockCount(9);
    await h.waitBlockCount(9);
    const afterReuseUndo = await structure();
    assert.deepEqual(Object.keys(afterReuseUndo.anchors), [anchorId]);
    assert.ok(afterReuseUndo.blocks[childId] !== undefined, 'the original child survives');

    // Branch once more; the new child is focused, so type immediately. This is
    // the M3c1 authoring contract, exercised through the shortcut path.
    await formula.click();
    await page.keyboard.press('Meta+Shift+Enter');
    await h.waitCanonicalBlockCount(10);
    await h.waitBlockCount(10);
    const typedStructure = await structure();
    const typedBranch = Object.values(typedStructure.branches).find(
      (branch) => branch.source.anchorId === anchorId && branch.targetBlockId !== childId,
    );
    const typedChildId = typedBranch?.targetBlockId;
    assert.equal(typeof typedChildId, 'string');
    await h.waitSelected(typedChildId);
    await page.keyboard.type('Formula child note');
    await h.waitEditorText('Formula child note');
    await page.keyboard.press('Meta+s');
    await h.waitSaved();

    // Reload: the whole-formula anchor, both branches, the child text and the
    // callout placement all survive the persisted binding.
    await h.quit();
    await launch(env);
    await page.waitForSelector('.nf-editor[data-active="true"] [data-block-card]');
    await h.waitEditorText('Formula child note');
    await waitForFormulaBinding(parentId, anchorId);
    await page.waitForFunction(
      (id) =>
        document.querySelectorAll(`[data-callout-lane="${id}"] [data-callout-row="true"]`)
          .length === 2,
      parentId,
      { timeout: 10000 },
    );
    const reloaded = await structure();
    assert.equal(reloaded.anchors[anchorId]?.kind, 'formula');
    assert.deepEqual(reloaded.anchors[anchorId]?.selector, {
      kind: 'formula',
      form: 'whole',
      latex,
    });
    assert.equal(reloaded.branches[childBranch.id]?.source.anchorId, anchorId);
    assert.equal(
      Object.values(reloaded.branches).filter(
        (branch) => branch.source.anchorId === anchorId,
      ).length,
      2,
      'reload keeps both branches on the reused anchor',
    );
    assert.match(JSON.stringify(reloaded.blocks[typedChildId]?.content), /Formula child note/);
    assert.equal(
      await page
        .locator(`[data-parent-id="${parentId}"] [data-block-card="${childId}"]`)
        .count(),
      1,
      'the anchored child keeps its callout placement after reload',
    );

    // Selected anchor state: the formula highlights and its real marker button
    // is reachable when the parent block is the selection.
    const reloadedCallout = page.locator(
      `[data-callout-row="true"][data-anchor-id="${anchorId}"]`,
    ).first();
    await reloadedCallout.locator('.nf-callout-quote').click();
    // Markers belong to the selected, non-editing block. The callout focuses
    // the parent into Edit, so blur the single active editor first.
    await page.keyboard.press('Escape');
    await page.waitForSelector(`[data-anchor-marker-id="${anchorId}"]`);
    // Blur clears the anchor selection; the marker button is the way to select
    // it again while the block stays non-editing.
    await page.locator(`[data-anchor-marker-id="${anchorId}"]`).click();
    await page.waitForFunction(
      ({ blockId, anchorId: expected }) => {
        const card = document.querySelector(
          `.nf-editor[data-active="true"] [data-block-card="${blockId}"]`,
        );
        const formulaNode = card?.querySelector('[data-anchor-kind="formula"][data-anchor-ids]');
        if (formulaNode === null || formulaNode === undefined) return false;
        if (formulaNode.getAttribute('data-anchor-selected') !== 'true') return false;
        const marker = card.querySelector(`[data-anchor-marker-id="${expected}"]`);
        return marker !== null && marker.getAttribute('data-anchor-state') === 'resolved';
      },
      { blockId: parentId, anchorId },
      { timeout: 10000 },
    );
    const marker = page.locator(`[data-anchor-marker-id="${anchorId}"]`);
    assert.match(await marker.getAttribute('aria-label'), /E = mc\^2/);

    await mkdir(artifactsPath('m3c1'), { recursive: true });
    await page.locator(`[data-block-card="${parentId}"]`).scrollIntoViewIfNeeded();
    await h.waitLayout({ blocks: 10, arrows: 5 });
    await h.screenshot(artifactsPath('m3c1', 'formula-anchor-1440x900.png'), {
      width: 1440,
      height: 900,
    });
    const chipApp = (await page.evaluate(() => window.__noteforestTest.settings())).app;
    await page.evaluate(async (app) => {
      await window.__noteforestTest.setSettings({
        page: app.page,
        appearance: { ...app.appearance, theme: 'light' },
      });
    }, chipApp);
    await page.waitForSelector('html[data-theme="light"]');
    await h.screenshot(artifactsPath('m3c1', 'formula-anchor-light-1440x900.png'), {
      width: 1440,
      height: 900,
    });
    const lightChipApp = (await page.evaluate(() => window.__noteforestTest.settings())).app;
    await page.evaluate(async (app) => {
      await window.__noteforestTest.setSettings({
        page: app.page,
        appearance: { ...app.appearance, theme: 'dark' },
      });
    }, lightChipApp);
    await page.waitForSelector('html[data-theme="dark"]');

    await page.keyboard.press('Meta+s');
    await h.waitSaved();
  });

  it('falls back to the plain quote for invalid and over-long formulas', async () => {
    const env = isolated('formula-chip-fallback');
    await launch(env);
    await h.setWindowSize(1440, 900);
    await seedDemo();

    const longLatex = Array.from({ length: 24 }, (_, index) => `x_{${index}}`).join(' + ');
    assert.ok(longLatex.length > 96, 'the fixture is over the chip rendering limit');
    const cases = [
      { id: 'm3c1-formula-invalid', latex: '\\frac{' },
      { id: 'm3c1-formula-long', latex: longLatex },
    ];

    for (const item of cases) {
      await addTopLevelBlock(ui, item.id, {
        type: 'doc',
        children: [
          { type: 'paragraph', children: [{ type: 'text', text: 'Formula fallback' }] },
          { type: 'mathBlock', attrs: { latex: item.latex } },
        ],
      });
      // Build the same whole-formula anchor and primary branch the keyboard
      // creates, without depending on the editor rendering an invalid formula.
      const anchorId = `${item.id}-anchor`;
      await applyCommand({
        type: 'anchor.create',
        anchorId,
        blockId: item.id,
        kind: 'formula',
        selector: { kind: 'formula', form: 'whole', latex: item.latex },
        binding: { kind: 'formula', form: 'whole', nodePath: [1] },
        quote: item.latex,
      });
      const childId = `${item.id}-child`;
      await addTopLevelBlock(ui, childId, textDoc('Formula fallback child'));
      await applyCommand({
        type: 'branch.create',
        sourceBlockId: item.id,
        sourceAnchorId: anchorId,
        targetBlockId: childId,
        role: 'primary',
      });
      const created = await structure();
      assert.equal(created.anchors[anchorId]?.kind, 'formula');
      const chip = page.locator(
        `[data-callout-row="true"][data-anchor-id="${anchorId}"] .nf-callout-quote`,
      );
      await chip.waitFor();
      assert.equal(await chip.getAttribute('data-anchor-kind'), 'formula');
      assert.equal(
        await chip.getAttribute('data-anchor-formula'),
        'fallback',
        'invalid or over-long LaTeX never reaches KaTeX',
      );
      assert.equal(
        await chip.locator('.katex').count(),
        0,
        'no KaTeX tree is rendered for the fallback',
      );
      assert.match(await chip.innerText(), /Σ/, 'the fallback keeps the Σ glyph');
      assert.ok(
        (await chip.getAttribute('title')).includes(item.latex),
        'the title keeps the full formula source',
      );
      assert.equal(
        await chip.evaluate((element) => getComputedStyle(element).borderRadius),
        '3px',
      );
    }

    await page.locator(`[data-block-card="m3c1-formula-invalid"]`).scrollIntoViewIfNeeded();
    await h.screenshot(artifactsPath('m3c1', 'formula-chip-fallback-dark-1440x900.png'));
    const darkApp = (await page.evaluate(() => window.__noteforestTest.settings())).app;
    await page.evaluate(async (app) => {
      await window.__noteforestTest.setSettings({
        page: app.page,
        appearance: { ...app.appearance, theme: 'light' },
      });
    }, darkApp);
    await page.waitForSelector('html[data-theme="light"]');
    await h.screenshot(artifactsPath('m3c1', 'formula-chip-fallback-light-1440x900.png'));
  });

});
}

{
// --- m3-formula-term.test.mjs ---
const tempRoot = artifactsPath('m3c2a-ui');
const ui = createUiSession({ tempRoot });
const h = ui.harness;
const {
  isolated,
  structure,
  seedDemo,
  openTermDialog,
  selectRange,
  waitForFormulaBinding,
} = ui;
let page;

async function launch(overrides = {}) {
  page = await ui.launch(overrides);
}

describe('NoteForest M3c2a formula term anchors', () => {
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

  it('branches from a term, undoes once, shows repeated terms ambiguous, and reloads', async () => {
    const env = isolated('formula-term');
    await launch(env);
    await h.setWindowSize(1440, 900);
    await seedDemo();

    const parentId = 'm3c2a-term-parent';
    const uniqueLatex = 'Av = \\lambda v';
    const repeatedLatex = '\\lambda + \\lambda';
    await addTopLevelBlock(ui, parentId, {
      type: 'doc',
      children: [
        { type: 'paragraph', children: [{ type: 'text', text: 'Formula term source' }] },
        { type: 'mathBlock', attrs: { latex: uniqueLatex } },
        { type: 'mathBlock', attrs: { latex: repeatedLatex } },
      ],
    });
    await h.waitLayout({ blocks: 8, arrows: 3 });
    const before = await structure();

    // The existing formula editor opens on double click; selecting a LaTeX
    // substring exposes the term action.
    const uniqueTextarea = await openTermDialog(parentId, 0);
    assert.equal(await uniqueTextarea.inputValue(), uniqueLatex);
    // The stable action row is always present while the source editor is open;
    // only a non-empty LaTeX term selection enables Branch from term.
    const termAction = page.locator('[data-testid="branch-from-term"]');
    assert.equal(await termAction.count(), 1);
    assert.equal(await termAction.isDisabled(), true);
    await selectRange(uniqueTextarea, 5, 7);
    const branchButton = page.locator('[data-testid="branch-from-term"]');
    await branchButton.waitFor({ state: 'visible' });
    assert.equal(await branchButton.isDisabled(), false);
    assert.equal((await branchButton.textContent())?.trim(), 'Branch from term');
    await branchButton.click();
    await page.waitForSelector('.nf-textarea', { state: 'detached' });
    await h.waitCanonicalBlockCount(9);
    await h.waitBlockCount(9);
    await h.waitLayout({ blocks: 9, arrows: 4 });

    const created = await structure();
    const anchorId = Object.keys(created.anchors).find(
      (id) => created.anchors[id].kind === 'formula',
    );
    assert.equal(typeof anchorId, 'string');
    const anchor = created.anchors[anchorId];
    assert.equal(anchor.blockId, parentId);
    assert.equal(anchor.kind, 'formula');
    assert.equal(anchor.quote, '\\lambda');
    assert.equal(anchor.prefix, 'Av = ');
    assert.equal(anchor.suffix, ' v');
    assert.equal(anchor.occurrenceHint, 1);
    assert.deepEqual(anchor.selector, {
      kind: 'formula',
      form: 'term',
      latex: '\\lambda',
      latexStart: 5,
      latexPrefix: 'Av = ',
      latexSuffix: ' v',
      occurrenceHint: 1,
    });
    assert.deepEqual(
      created.blocks[parentId].content.children[1].attrs.anchorIds,
      [anchorId],
      'the term binding lives on the formula node',
    );
    const branch = Object.values(created.branches).find(
      (candidate) => candidate.source.anchorId === anchorId,
    );
    assert.equal(branch?.role, 'primary');
    assert.equal(branch?.source.blockId, parentId);
    const childId = branch?.targetBlockId;
    assert.equal(typeof childId, 'string');

    await waitForFormulaBinding(parentId, anchorId);
    const callout = page.locator(`[data-callout-row="true"][data-anchor-id="${anchorId}"]`);
    await callout.waitFor();
    const quoteChip = callout.locator('.nf-callout-quote');
    assert.equal(await quoteChip.getAttribute('data-anchor-kind'), 'formula');
    assert.equal(await quoteChip.getAttribute('data-anchor-quote'), '\\lambda');
    assert.equal(await quoteChip.getAttribute('data-anchor-state'), 'resolved');
    // The term renders inline with KaTeX, not as raw LaTeX text.
    assert.equal(await quoteChip.getAttribute('data-anchor-formula'), 'katex');
    assert.equal(await quoteChip.locator('.nf-callout-quote-formula .katex').count(), 1);
    assert.match(await quoteChip.getAttribute('title'), /\\lambda/);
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

    // One ⌘Z removes the child, branch and new anchor exactly.
    await page.keyboard.press('Meta+z');
    await h.waitCanonicalBlockCount(8);
    await h.waitBlockCount(8);
    assert.deepEqual(await structure(), before);
    await page.waitForSelector('[data-anchor-kind="formula"][data-anchor-ids]', {
      state: 'detached',
    });

    // Redo keeps the anchor and branch IDs.
    await page.keyboard.press('Meta+Shift+z');
    await h.waitCanonicalBlockCount(9);
    const redone = await structure();
    assert.deepEqual(redone.anchors[anchorId], created.anchors[anchorId]);
    assert.deepEqual(redone.branches[branch.id], created.branches[branch.id]);

    // A term that occurs twice is created but immediately ambiguous: the hint
    // ranks candidates and never picks one.
    const repeatedTextarea = await openTermDialog(parentId, 1);
    await selectRange(repeatedTextarea, 0, 7);
    await page.locator('[data-testid="branch-from-term"]').click();
    await page.waitForSelector('.nf-textarea', { state: 'detached' });
    await h.waitCanonicalBlockCount(10);
    await h.waitBlockCount(10);
    await h.waitLayout({ blocks: 10, arrows: 5 });

    const repeated = await structure();
    assert.equal(Object.keys(repeated.anchors).length, 2);
    const repeatedAnchorId = Object.keys(repeated.anchors).find(
      (id) => id !== anchorId,
    );
    assert.equal(typeof repeatedAnchorId, 'string');
    assert.deepEqual(repeated.anchors[repeatedAnchorId].selector, {
      kind: 'formula',
      form: 'term',
      latex: '\\lambda',
      latexStart: 0,
      latexSuffix: ' + \\lambda',
      occurrenceHint: 1,
    });
    assert.deepEqual(
      repeated.blocks[parentId].content.children[2].attrs.anchorIds,
      [repeatedAnchorId],
    );

    const repeatedCallout = page.locator(
      `[data-callout-row="true"][data-anchor-id="${repeatedAnchorId}"]`,
    );
    await repeatedCallout.waitFor();
    const repeatedChip = repeatedCallout.locator('.nf-callout-quote');
    assert.equal(await repeatedChip.getAttribute('data-anchor-state'), 'ambiguous');
    // An ambiguous term still renders its known selector source inline and
    // keeps the warning state beside the chip.
    assert.equal(await repeatedChip.getAttribute('data-anchor-formula'), 'katex');
    assert.equal(await repeatedChip.locator('.nf-callout-quote-formula .katex').count(), 1);
    assert.equal(
      (await repeatedCallout.locator('.nf-callout-state').textContent())?.trim(),
      'Ambiguous',
    );
    const warning = page.locator(`[data-anchor-warning="${repeatedAnchorId}"]`);
    await warning.waitFor();
    assert.equal(await warning.getAttribute('data-anchor-state'), 'ambiguous');

    // Screenshot evidence: resolved term callout and ambiguous repeated term.
    await mkdir(artifactsPath('m3c2a'), { recursive: true });
    await page.locator(`[data-block-card="${parentId}"]`).scrollIntoViewIfNeeded();
    await h.waitLayout({ blocks: 10, arrows: 5 });
    await h.screenshot(artifactsPath('m3c2a', 'formula-term-1440x900.png'), {
      width: 1440,
      height: 900,
    });

    // A new formula without a node position never offers the term action.
    await page.keyboard.press('Meta+k');
    await page.waitForSelector('.nf-palette');
    await page.locator('.nf-palette-input').fill('Insert math');
    const paletteItem = page.locator('.nf-palette-item', { hasText: 'Insert math' }).first();
    await paletteItem.waitFor({ state: 'visible' });
    await paletteItem.click();
    const insertTextarea = page.locator('.nf-textarea');
    await insertTextarea.waitFor({ state: 'visible' });
    await insertTextarea.fill('\\lambda^2');
    await insertTextarea.press('Meta+a');
    assert.equal(
      await page.locator('[data-testid="branch-from-term"]').count(),
      0,
      'inserting a new formula has no term anchor to bind',
    );
    await page.keyboard.press('Escape');
    await page.waitForSelector('.nf-textarea', { state: 'detached' });

    // Save and reload: both anchors, selectors, states and the term chips
    // survive the persisted atomic binding.
    await page.keyboard.press('Meta+s');
    await h.waitSaved();
    await h.quit();
    await launch(env);
    await page.waitForSelector('.nf-editor[data-active="true"] [data-block-card]');
    await waitForFormulaBinding(parentId, anchorId);
    await waitForFormulaBinding(parentId, repeatedAnchorId);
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
    const reloadedRepeated = page.locator(
      `[data-callout-row="true"][data-anchor-id="${repeatedAnchorId}"] .nf-callout-quote`,
    );
    assert.equal(await reloadedRepeated.getAttribute('data-anchor-state'), 'ambiguous');
    const reloadedUnique = page.locator(
      `[data-callout-row="true"][data-anchor-id="${anchorId}"] .nf-callout-quote`,
    );
    assert.equal(await reloadedUnique.getAttribute('data-anchor-state'), 'resolved');

    // Selecting the callout focuses the parent and exposes the real marker
    // buttons over both formula nodes; the repeated term keeps its warning.
    await reloadedUnique.click();
    await page.waitForSelector(`[data-anchor-marker-id="${anchorId}"]`);
    await page.waitForSelector(
      `[data-anchor-marker-id="${repeatedAnchorId}"][data-anchor-state="ambiguous"]`,
    );

    await page.keyboard.press('Meta+s');
    await h.waitSaved();
  });
});
}

{
// --- m3-formula-term-geometry.test.mjs ---
const tempRoot = artifactsPath('m3c2b-ui');
const ui = createUiSession({ tempRoot });
const h = ui.harness;
const {
  isolated,
  structure,
  seedDemo,
  openTermDialog,
  selectRange,
  waitForFormulaBinding,
} = ui;
let page;

async function launch(overrides = {}) {
  page = await ui.launch(overrides);
}

async function branchFromTerm(blockId, formulaIndex, start, length) {
  // A branch focuses its new child, so the source block is no longer the one
  // live editor. Activate it before opening a node-view formula dialog.
  const card = page.locator(`[data-block-card="${blockId}"]`);
  await card.scrollIntoViewIfNeeded();
  await card.locator('.nf-block-prose p').first().click();
  await page.waitForSelector(`[data-block-card="${blockId}"] .nf-single-block-prosemirror`, {
    timeout: 10000,
  });
  const textarea = await openTermDialog(blockId, formulaIndex);
  await selectRange(textarea, start, length);
  const button = page.locator('[data-testid="branch-from-term"]');
  await button.waitFor({ state: 'visible' });
  await button.click();
  await page.waitForSelector('.nf-textarea', { state: 'detached' });
}

async function waitForTermOverlay(blockId, anchorId) {
  await page.waitForSelector(
    `[data-block-card="${blockId}"] [data-anchor-term-ids="${anchorId}"]`,
    { timeout: 10000 },
  );
}

function termAlignment(blockId, anchorId) {
  return page.evaluate(
    ({ blockId: id, anchorId: expected }) => {
      const card = document.querySelector(`[data-block-card="${id}"]`);
      const overlay = card?.querySelector(`[data-anchor-term-ids="${expected}"]`);
      if (card === null || card === undefined || overlay === null || overlay === undefined) {
        return null;
      }
      const formulas = [...card.querySelectorAll('[data-anchor-kind="formula"][data-anchor-ids]')];
      const formula = formulas.find((candidate) =>
        (candidate.getAttribute('data-anchor-ids') ?? '').split(',').includes(expected),
      );
      if (formula === undefined) return null;
      const text = overlay.dataset['anchorTermText'] ?? '';
      const scope = formula.querySelector('.katex-html') ?? formula;
      const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
      let current = walker.nextNode();
      let term = null;
      while (current !== null && term === null) {
        const value = current.nodeValue ?? '';
        const index = value.indexOf(text);
        if (index >= 0 && text.length > 0) {
          const range = document.createRange();
          range.setStart(current, index);
          range.setEnd(current, index + text.length);
          const rects = [...range.getClientRects()].filter(
            (rect) => rect.width > 0 && rect.height > 0,
          );
          if (rects.length > 0) {
            term = {
              left: Math.min(...rects.map((rect) => rect.left)),
              top: Math.min(...rects.map((rect) => rect.top)),
              right: Math.max(...rects.map((rect) => rect.right)),
              bottom: Math.max(...rects.map((rect) => rect.bottom)),
              width: Math.max(...rects.map((rect) => rect.right)) -
                Math.min(...rects.map((rect) => rect.left)),
              height: Math.max(...rects.map((rect) => rect.bottom)) -
                Math.min(...rects.map((rect) => rect.top)),
            };
          }
        }
        current = walker.nextNode();
      }
      if (term === null) return null;
      const overlayRect = overlay.getBoundingClientRect();
      const formulaRect = formula.getBoundingClientRect();
      const cardRect = card.getBoundingClientRect();
      const row = document.querySelector(
        `[data-callout-row="true"][data-anchor-id="${expected}"]`,
      );
      const rowRect = row?.getBoundingClientRect() ?? null;
      return {
        overlay: {
          left: overlayRect.left,
          top: overlayRect.top,
          right: overlayRect.right,
          bottom: overlayRect.bottom,
          width: overlayRect.width,
          height: overlayRect.height,
        },
        term,
        formula: {
          left: formulaRect.left,
          right: formulaRect.right,
          top: formulaRect.top,
          bottom: formulaRect.bottom,
          width: formulaRect.width,
        },
        card: { left: cardRect.left, top: cardRect.top, right: cardRect.right, bottom: cardRect.bottom },
        rowLeft: rowRect === null ? null : rowRect.left,
        rowTop: rowRect === null ? null : rowRect.top,
      };
    },
    { blockId, anchorId },
  );
}

async function waitForTermAlignment(blockId, anchorId) {
  await page.waitForFunction(
    ({ blockId: id, anchorId: expected }) => {
      const card = document.querySelector(`[data-block-card="${id}"]`);
      const overlay = card?.querySelector(`[data-anchor-term-ids="${expected}"]`);
      if (card === null || card === undefined || overlay === null || overlay === undefined) {
        return false;
      }
      const formulas = [...card.querySelectorAll('[data-anchor-kind="formula"][data-anchor-ids]')];
      const formula = formulas.find((candidate) =>
        (candidate.getAttribute('data-anchor-ids') ?? '').split(',').includes(expected),
      );
      if (formula === undefined) return false;
      const text = overlay.dataset['anchorTermText'] ?? '';
      const scope = formula.querySelector('.katex-html') ?? formula;
      const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
      let current = walker.nextNode();
      let termRect = null;
      while (current !== null && termRect === null) {
        const value = current.nodeValue ?? '';
        const index = value.indexOf(text);
        if (index >= 0 && text.length > 0) {
          const range = document.createRange();
          range.setStart(current, index);
          range.setEnd(current, index + text.length);
          const rects = [...range.getClientRects()].filter(
            (rect) => rect.width > 0 && rect.height > 0,
          );
          if (rects.length > 0) {
            termRect = {
              left: Math.min(...rects.map((rect) => rect.left)),
              top: Math.min(...rects.map((rect) => rect.top)),
              width:
                Math.max(...rects.map((rect) => rect.right)) -
                Math.min(...rects.map((rect) => rect.left)),
              height:
                Math.max(...rects.map((rect) => rect.bottom)) -
                Math.min(...rects.map((rect) => rect.top)),
            };
          }
        }
        current = walker.nextNode();
      }
      if (termRect === null) return false;
      const overlayRect = overlay.getBoundingClientRect();
      return (
        Math.abs(overlayRect.left - termRect.left) <= 2 &&
        Math.abs(overlayRect.top - termRect.top) <= 2 &&
        Math.abs(overlayRect.width - termRect.width) <= 2.5 &&
        Math.abs(overlayRect.height - termRect.height) <= 2.5
      );
    },
    { blockId, anchorId },
    { timeout: 10000 },
  );
}

function markerPosition(blockId, anchorId) {
  return page.evaluate(
    ({ blockId: id, anchorId: expected }) => {
      const card = document.querySelector(`[data-block-card="${id}"]`);
      if (card === null || card === undefined) return null;
      const button = card.querySelector(`[data-anchor-marker-id="${expected}"]`);
      if (button === null || button === undefined) return null;
      const rect = button.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top, centerX: rect.left + rect.width / 2 };
    },
    { blockId, anchorId },
  );
}

async function waitForMarker(blockId, anchorId) {
  await page.waitForSelector(
    `[data-block-card="${blockId}"] [data-anchor-marker-id="${anchorId}"]`,
    { timeout: 10000 },
  );
}

describe('NoteForest M3c2b formula term geometry', () => {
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

  it('puts the term marker and leader on the KaTeX term and falls back for a repeated term', async () => {
    const env = isolated('formula-term-geometry');
    await launch(env);
    await h.setWindowSize(1440, 900);
    await seedDemo();

    const parentId = 'm3c2b-geometry-parent';
    const simpleLatex = 'x + y = z';
    const repeatedLatex = 'x + x = 2x';
    await addTopLevelBlock(ui, parentId, {
      type: 'doc',
      children: [
        {
          type: 'paragraph',
          children: [
            {
              type: 'text',
              text: 'Formula geometry source line wide enough that the callout lane does not clamp the term leader to the card edge.',
            },
          ],
        },
        { type: 'mathBlock', attrs: { latex: simpleLatex } },
        { type: 'mathBlock', attrs: { latex: repeatedLatex } },
      ],
    });
    await h.waitLayout({ blocks: 8, arrows: 3 });

    // Unique simple term `x` in `x + y = z`.
    await branchFromTerm(parentId, 0, 0, 1);
    await h.waitCanonicalBlockCount(9);
    await h.waitBlockCount(9);
    await h.waitLayout({ blocks: 9, arrows: 4 });

    const xStructure = await structure();
    const xAnchorId = Object.keys(xStructure.anchors).find(
      (id) => xStructure.anchors[id].quote === 'x',
    );
    assert.equal(typeof xAnchorId, 'string');
    assert.equal(xStructure.anchors[xAnchorId].selector.latexStart, 0);
    await waitForFormulaBinding(parentId, xAnchorId);
    await waitForTermOverlay(parentId, xAnchorId);
    await waitForTermAlignment(parentId, xAnchorId);

    const xGeometry = await termAlignment(parentId, xAnchorId);
    assert.notEqual(xGeometry, null);
    assert.ok(
      xGeometry.overlay.left >= xGeometry.term.left - 2 &&
        xGeometry.overlay.left <= xGeometry.term.left + 2,
      `highlight starts at the term: ${JSON.stringify(xGeometry)}`,
    );
    assert.ok(
      Math.abs(xGeometry.overlay.width - xGeometry.term.width) <= 2.5,
      'highlight width equals the rendered x glyph',
    );
    assert.ok(
      xGeometry.formula.width > xGeometry.term.width + 30,
      'the term geometry is not the whole formula rectangle',
    );
    assert.equal(
      await page.locator(`[data-anchor-term-text="x"][data-anchor-term-ids="${xAnchorId}"]`).count(),
      1,
    );

    // A second unique term `z` on the same formula must get its own rect and
    // its own callout offset: the leader starts at the term, not the formula.
    await branchFromTerm(parentId, 0, 8, 1);
    await h.waitCanonicalBlockCount(10);
    await h.waitBlockCount(10);
    await h.waitLayout({ blocks: 10, arrows: 5 });
    const zStructure = await structure();
    const zAnchorId = Object.keys(zStructure.anchors).find(
      (id) => id !== xAnchorId && zStructure.anchors[id].quote === 'z',
    );
    assert.equal(typeof zAnchorId, 'string');
    await waitForFormulaBinding(parentId, zAnchorId);
    await waitForTermOverlay(parentId, zAnchorId);
    await waitForTermAlignment(parentId, zAnchorId);

    const zGeometry = await termAlignment(parentId, zAnchorId);
    assert.notEqual(zGeometry, null);
    const xAfterZ = await termAlignment(parentId, xAnchorId);
    assert.notEqual(xAfterZ, null);
    assert.ok(
      zGeometry.overlay.left > xAfterZ.overlay.left + 30,
      'the z highlight is to the right of the x highlight',
    );
    assert.ok(zGeometry.rowLeft !== null && xAfterZ.rowLeft !== null);
    const rowShift = zGeometry.rowLeft - xAfterZ.rowLeft;
    const termShift = zGeometry.overlay.left - xAfterZ.overlay.left;
    // Block math is centered and both terms sit beyond the 160 px anchor cap,
    // so the two callouts now share the capped lane offset. The term rectangle
    // still owns the highlight; only the row position is bounded (M3g3).
    assert.ok(termShift > 30, 'the two term rectangles are still distinct');
    assert.ok(
      Math.abs(rowShift) <= 2,
      `far-right term callouts share the 160 px cap (rows ${rowShift}, terms ${termShift})`,
    );
    assert.ok(
      zGeometry.rowLeft - zGeometry.card.left <= 160 + 2,
      'the far-right term callout never starts farther than 160 px from the card left',
    );
    assert.ok(
      xAfterZ.rowLeft - xAfterZ.card.left <= 160 + 2,
      'the first far-right term callout is capped as well',
    );

    // Repeated term: no unique rendered match, so no term overlay. The formula
    // rectangle remains the marker/leader fallback and the quote chip warns.
    await branchFromTerm(parentId, 1, 0, 1);
    await h.waitCanonicalBlockCount(11);
    await h.waitBlockCount(11);
    await h.waitLayout({ blocks: 11, arrows: 6 });
    const repeatedStructure = await structure();
    const repeatedAnchorId = Object.keys(repeatedStructure.anchors).find(
      (id) => id !== xAnchorId &&
        repeatedStructure.anchors[id].selector.latexStart === 0 &&
        repeatedStructure.anchors[id].quote === 'x',
    );
    assert.equal(typeof repeatedAnchorId, 'string');
    assert.notEqual(repeatedAnchorId, xAnchorId);
    await waitForFormulaBinding(parentId, repeatedAnchorId);
    await page.waitForSelector(
      `[data-callout-row="true"][data-anchor-id="${repeatedAnchorId}"]`,
    );
    assert.equal(
      await page.locator(
        `[data-block-card="${parentId}"] [data-anchor-term-ids="${repeatedAnchorId}"]`,
      ).count(),
      0,
      'a repeated term falls back to the formula rectangle',
    );
    const repeatedChip = page.locator(
      `[data-callout-row="true"][data-anchor-id="${repeatedAnchorId}"] .nf-callout-quote`,
    );
    assert.equal(await repeatedChip.getAttribute('data-anchor-state'), 'ambiguous');
    assert.equal(await repeatedChip.getAttribute('data-anchor-quote'), 'x');
    const repeatedWarning = page.locator(`[data-anchor-warning="${repeatedAnchorId}"]`);
    await repeatedWarning.waitFor();
    assert.equal(await repeatedWarning.getAttribute('data-anchor-state'), 'ambiguous');

    // Selecting the resolved x anchor puts the real marker button on the term.
    await page
      .locator(`[data-callout-row="true"][data-anchor-id="${xAnchorId}"] .nf-callout-quote`)
      .click();
    await waitForMarker(parentId, xAnchorId);
    // The callout focuses the source into selection, but focus no longer keeps
    // the anchor selected; its marker button is the way to select it.
    await page.locator(`[data-block-card="${parentId}"] [data-anchor-marker-id="${xAnchorId}"]`).click();
    await page.waitForFunction(
      ({ blockId, anchorId }) => {
        const card = document.querySelector(`[data-block-card="${blockId}"]`);
        const button = card?.querySelector(`[data-anchor-marker-id="${anchorId}"]`);
        const term = card?.querySelector(`[data-anchor-term-ids="${anchorId}"]`);
        if (button === null || button === undefined || term === null || term === undefined) {
          return false;
        }
        const marker = button.getBoundingClientRect();
        const target = term.getBoundingClientRect();
        return Math.abs(marker.left + marker.width / 2 - (target.left + target.width)) <= 10;
      },
      { blockId: parentId, anchorId: xAnchorId },
      { timeout: 10000 },
    );
    const xMarker = await markerPosition(parentId, xAnchorId);
    assert.notEqual(xMarker, null);
    // The second branch changes the lane/line width and may move the centered
    // canvas; compare with the current term rect, not the pre-branch cache.
    const currentTerm = await page.evaluate(
      ({ blockId, anchorId }) => {
        const term = document
          .querySelector(`[data-block-card="${blockId}"]`)
          ?.querySelector(`[data-anchor-term-ids="${anchorId}"]`);
        if (term === null || term === undefined) return null;
        const rect = term.getBoundingClientRect();
        return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
      },
      { blockId: parentId, anchorId: xAnchorId },
    );
    assert.ok(currentTerm !== null);
    assert.ok(
      Math.abs(xMarker.centerX - (currentTerm.left + currentTerm.width)) <= 10,
      `marker sits at the x term edge (${JSON.stringify(xMarker)} vs ${JSON.stringify(currentTerm)})`,
    );
    assert.equal(
      await page
        .locator(`[data-anchor-term-ids="${xAnchorId}"][data-anchor-selected="true"]`)
        .count(),
      1,
      'the selected term is highlighted',
    );

    // Selecting the ambiguous anchor falls back to the formula rectangle.
    await page
      .locator(
        `[data-callout-row="true"][data-anchor-id="${repeatedAnchorId}"] .nf-callout-quote`,
      )
      .click();
    await waitForMarker(parentId, repeatedAnchorId);
    const repeatedMarker = await markerPosition(parentId, repeatedAnchorId);
    assert.notEqual(repeatedMarker, null);
    const repeatedFormula = await page.evaluate(
      ({ blockId, anchorId }) => {
        const card = document.querySelector(`[data-block-card="${blockId}"]`);
        const formulas = [...card.querySelectorAll('[data-anchor-kind="formula"][data-anchor-ids]')];
        const formula = formulas.find((candidate) =>
          (candidate.getAttribute('data-anchor-ids') ?? '').split(',').includes(anchorId),
        );
        const rect = formula.getBoundingClientRect();
        return { right: rect.right, left: rect.left, width: rect.width };
      },
      { blockId: parentId, anchorId: repeatedAnchorId },
    );
    assert.ok(
      Math.abs(repeatedMarker.centerX - (repeatedFormula.right + 6)) <= 10,
      'the ambiguous marker uses the formula rectangle',
    );

    // Zoom and resize recompute the overlay from live rects; the term
    // highlight stays on the glyph and never overlaps the callout lane.
    await page.keyboard.press('Meta+=');
    await page.keyboard.press('Meta+=');
    await page.waitForFunction(
      () => document.querySelector('.nf-canvas')?.getAttribute('data-zoom') === '120',
      undefined,
      { timeout: 5000 },
    );
    await waitForTermAlignment(parentId, xAnchorId);
    const zoomed = await termAlignment(parentId, xAnchorId);
    assert.notEqual(zoomed, null);
    assert.ok(
      zoomed.overlay.left >= zoomed.card.left - 1 &&
        zoomed.overlay.right <= zoomed.card.right + 1 &&
        zoomed.overlay.top >= zoomed.card.top - 1 &&
        zoomed.overlay.bottom <= zoomed.card.bottom + 1,
      'zoomed term overlay stays inside its card',
    );
    assert.ok(
      zoomed.rowTop !== null && zoomed.overlay.bottom <= zoomed.rowTop + 1,
      'zoomed term overlay does not overlap the callout lane',
    );
    await page
      .locator(`[data-block-card="${parentId}"]`)
      .scrollIntoViewIfNeeded();
    await h.setWindowSize(1180, 760);
    await waitForTermAlignment(parentId, xAnchorId);
    await waitForTermAlignment(parentId, zAnchorId);
    const resized = await termAlignment(parentId, xAnchorId);
    assert.notEqual(resized, null);
    assert.ok(
      resized.overlay.bottom <= resized.card.bottom + 1 &&
        resized.rowTop !== null &&
        resized.overlay.bottom <= resized.rowTop + 1 &&
        resized.overlay.right <= resized.card.right + 1,
      'resized overlay stays inside the card and above the callout lane',
    );

    // Screenshot evidence at the default window and zoom.
    await page.keyboard.press('Meta+0');
    await h.setWindowSize(1440, 900);
    await page.waitForFunction(
      () => document.querySelector('.nf-canvas')?.getAttribute('data-zoom') === '100',
      undefined,
      { timeout: 5000 },
    );
    await waitForTermAlignment(parentId, xAnchorId);
    await waitForTermAlignment(parentId, zAnchorId);
    await page
      .locator(`[data-callout-row="true"][data-anchor-id="${xAnchorId}"] .nf-callout-quote`)
      .click();
    await waitForMarker(parentId, xAnchorId);
    await mkdir(artifactsPath('m3c2b'), { recursive: true });
    await page.locator(`[data-block-card="${parentId}"]`).scrollIntoViewIfNeeded();
    await h.waitLayout({ blocks: 11, arrows: 6 });
    await h.screenshot(artifactsPath('m3c2b', 'formula-term-geometry-1440x900.png'), {
      width: 1440,
      height: 900,
    });

    // Reload rebuilds the same IDs and visual state from live KaTeX DOM; no
    // coordinates were stored.
    await page.keyboard.press('Meta+s');
    await h.waitSaved();
    await h.quit();
    await launch(env);
    await page.waitForSelector('.nf-editor[data-active="true"] [data-block-card]');
    await waitForFormulaBinding(parentId, xAnchorId);
    await waitForFormulaBinding(parentId, zAnchorId);
    await waitForFormulaBinding(parentId, repeatedAnchorId);
    await waitForTermOverlay(parentId, xAnchorId);
    await waitForTermOverlay(parentId, zAnchorId);
    await waitForTermAlignment(parentId, xAnchorId);
    await waitForTermAlignment(parentId, zAnchorId);
    assert.equal(
      await page.locator(
        `[data-block-card="${parentId}"] [data-anchor-term-ids="${repeatedAnchorId}"]`,
      ).count(),
      0,
    );
    const reloaded = await structure();
    assert.deepEqual(reloaded.anchors[xAnchorId], xStructure.anchors[xAnchorId]);
    assert.deepEqual(reloaded.anchors[zAnchorId], zStructure.anchors[zAnchorId]);
    assert.deepEqual(reloaded.anchors[repeatedAnchorId], repeatedStructure.anchors[repeatedAnchorId]);
    assert.equal(
      await page
        .locator(
          `[data-callout-row="true"][data-anchor-id="${repeatedAnchorId}"] .nf-callout-quote`,
        )
        .getAttribute('data-anchor-state'),
      'ambiguous',
    );

    await page.keyboard.press('Meta+s');
    await h.waitSaved();
  });
});
}
