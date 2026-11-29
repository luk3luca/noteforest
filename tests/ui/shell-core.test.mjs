import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, rm, copyFile, writeFile } from 'node:fs/promises';
import { artifactsPath, appDir, axePath } from '../support/harness.mjs';
import { createUiSession } from '../support/ui-session.mjs';
import { join, resolve } from 'node:path';

{
// --- m2-view.test.mjs ---
const tempRoot = artifactsPath('m2f-phase5a-ui');
const ui = createUiSession({ tempRoot });
const h = ui.harness;
const { isolated, seedDemo } = ui;
let page;

async function launch(overrides = {}) {
  page = await ui.launch(overrides);
}

async function waitZoomLabel(label) {
  await page.waitForFunction(
    (expected) => document.querySelector('[data-zoom-value]')?.textContent?.trim() === expected,
    label,
    { timeout: 10000 },
  );
}

/** The stored Focus branch anchor for the active document. */
async function focusedBlockId() {
  return page.evaluate(() => {
    const state = window.__noteforestTest.state();
    return state.activeTab === null
      ? null
      : window.__noteforestTest.viewState()[state.activeTab]?.focusBlockId ?? null;
  });
}

describe('NoteForest M2 view controls', () => {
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

  it('zooms, fits width, and focuses a branch without touching the document', async () => {
    await launch(isolated('view'));
    await h.setWindowSize(1440, 900);
    await seedDemo();

    const zoomLabel = page.locator('[data-zoom-value]');
    assert.equal((await zoomLabel.innerText()).trim(), '100%');
    await page.keyboard.press('Meta+-');
    await waitZoomLabel('90%');
    await page.keyboard.press('Meta+=');
    await waitZoomLabel('100%');
    await page.keyboard.press('Meta+=');
    await waitZoomLabel('110%');
    await page.keyboard.press('Meta+0');
    await waitZoomLabel('100%');

    // Focus the root: its ancestor chain (just itself) and all descendants stay;
    // the other top-level branches hide. The canonical document is unchanged.
    const before = await page.evaluate(() => {
      const current = window.__noteforestTest.state();
      const runtime = current.runtimes.find((item) => item.packagePath === current.activeTab);
      const visible = (element) => element.getClientRects().length > 0;
      return {
        blockIds: runtime.blockIds,
        visible: [...document.querySelectorAll('.nf-editor[data-active="true"] [data-block-card]')].filter(
          visible,
        ).length,
      };
    });
    const rootCard = h.activeEditor().locator('[data-block-card][data-top-level="true"]').first();
    const rootId = await rootCard.getAttribute('data-block-card');
    await rootCard.locator('.nf-block-prose').first().click();
    await h.waitSelected(rootId);
    assert.equal(await focusedBlockId(), null);
    await page.keyboard.press('Shift+Meta+F');
    await page.waitForFunction(
      () => {
        const scope = document.querySelector('.nf-editor[data-active="true"]');
        const visible = (element) => element.getClientRects().length > 0;
        if (scope === null) return false;
        const cards = [...scope.querySelectorAll('[data-block-card]')].filter(visible).length;
        const topLevel = [...scope.querySelectorAll('[data-block-card][data-top-level="true"]')].filter(
          visible,
        ).length;
        return cards === 4 && topLevel === 1 && scope.querySelectorAll('.nf-edge-path').length === 3;
      },
      undefined,
      { timeout: 10000 },
    );
    await h.waitLayout({ blocks: 7 });
    assert.equal(await focusedBlockId(), rootId, '⇧⌘F focuses the selected root');
    const focused = await page.evaluate(() => {
      const current = window.__noteforestTest.state();
      const runtime = current.runtimes.find((item) => item.packagePath === current.activeTab);
      const visible = (element) => element.getClientRects().length > 0;
      return {
        blockIds: runtime.blockIds,
        visible: [...document.querySelectorAll('.nf-editor[data-active="true"] [data-block-card]')].filter(
          visible,
        ).length,
        topLevelVisible: [
          ...document.querySelectorAll(
            '.nf-editor[data-active="true"] [data-block-card][data-top-level="true"]',
          ),
        ].filter(visible).length,
        arrows: document.querySelectorAll('.nf-editor[data-active="true"] .nf-edge-path').length,
      };
    });
    assert.equal(focused.visible, 4, 'root + two children + one grandchild stay visible');
    assert.equal(focused.topLevelVisible, 1, 'other top-level branches hide');
    assert.equal(focused.arrows, 3, 'focus keeps the branch arrows');
    assert.deepEqual(focused.blockIds, before.blockIds, 'Focus branch does not delete blocks');

    // Fit width works on the focused branch, not just the whole document.
    await page.keyboard.press('Shift+Meta+0');
    await page.waitForFunction(
      () =>
        Number(
          document.querySelector('.nf-editor[data-active="true"] .nf-canvas')?.getAttribute('data-zoom') ??
            100,
        ) < 100,
      undefined,
      { timeout: 10000 },
    );
    await h.waitLayout({ blocks: 7 });
    const branchFit = await h.layoutSnapshot();
    assert.ok(branchFit.zoom < 100, `Fit width fits the focused branch (${branchFit.zoom}%)`);
    assert.ok(branchFit.overflow <= 1, `focused branch fits without horizontal scroll (${branchFit.overflow})`);
    assert.equal(
      await h.activeEditor().locator('.nf-edge-defect').count(),
      0,
      'zoom does not flag edge defects',
    );

    await page.keyboard.press('Shift+Meta+F');
    await page.waitForFunction(
      (expected) => {
        const scope = document.querySelector('.nf-editor[data-active="true"]');
        const visible = (element) => element.getClientRects().length > 0;
        if (scope === null) return false;
        const cards = [...scope.querySelectorAll('[data-block-card]')].filter(visible).length;
        const state = window.__noteforestTest.state();
        const focused =
          state.activeTab === null
            ? null
            : window.__noteforestTest.viewState()[state.activeTab]?.focusBlockId ?? null;
        return focused === null && cards === expected;
      },
      before.visible,
      { timeout: 10000 },
    );
    await h.waitLayout({ blocks: 7 });
    assert.equal(await focusedBlockId(), null, '⇧⌘F exits Focus branch');
    assert.equal(
      await h.activeEditor().locator('[data-block-card]:visible').count(),
      before.visible,
      'exiting focus restores the whole document',
    );

    // A deep block keeps its ancestor chain (root → parent → selected) and its
    // own descendants; sibling branches at any ancestor are hidden.
    const characteristic = h
      .activeEditor()
      .locator('[data-block-card]', { hasText: 'Characteristic polynomial' })
      .first();
    const characteristicId = await characteristic.getAttribute('data-block-card');
    await characteristic.click();
    await h.waitSelected(characteristicId);
    await page.keyboard.press('Shift+Meta+F');
    await page.waitForFunction(
      () => {
        const scope = document.querySelector('.nf-editor[data-active="true"]');
        const visible = (element) => element.getClientRects().length > 0;
        if (scope === null) return false;
        return (
          [...scope.querySelectorAll('[data-block-card]')].filter(visible).length === 3 &&
          scope.querySelectorAll('.nf-edge-path').length === 2
        );
      },
      undefined,
      { timeout: 10000 },
    );
    await h.waitLayout({ blocks: 7 });
    assert.equal(await focusedBlockId(), characteristicId, 'the deep block is the focus anchor');
    const ancestors = await page.evaluate(() => {
      const scope = document.querySelector('.nf-editor[data-active="true"]');
      const visible = (element) => element.getClientRects().length > 0;
      return {
        visible: [...scope.querySelectorAll('[data-block-card]')].filter(visible).length,
        topLevelVisible: [...scope.querySelectorAll('[data-block-card][data-top-level="true"]')].filter(
          visible,
        ).length,
        arrows: scope.querySelectorAll('.nf-edge-path').length,
        texts: [...scope.querySelectorAll('[data-block-card]')]
          .filter(visible)
          .map((card) => card.querySelector('.nf-block-prose')?.textContent?.slice(0, 24) ?? ''),
      };
    });
    assert.equal(ancestors.visible, 3, 'selected block + ancestor chain stay visible');
    assert.equal(ancestors.topLevelVisible, 1, 'only the ancestor top-level branch stays');
    assert.equal(ancestors.arrows, 2, 'the ancestor path keeps its two arrows');
    assert.ok(ancestors.texts.some((text) => text.includes('Characteristic')));
    assert.ok(!ancestors.texts.some((text) => text.includes('Spectrum')), 'sibling branch hides');
    await page.keyboard.press('Shift+Meta+F');
    await page.waitForFunction(
      () => {
        const state = window.__noteforestTest.state();
        const focused =
          state.activeTab === null
            ? null
            : window.__noteforestTest.viewState()[state.activeTab]?.focusBlockId ?? null;
        return focused === null;
      },
      undefined,
      { timeout: 10000 },
    );
    await h.waitLayout({ blocks: 7 });

    // Fit width at a narrow window with the full document: reset the focused
    // branch zoom first. The wide finite canvas keeps the demo chain going
    // right, so extend the deepest chain to give Fit real horizontal overflow
    // to resolve.
    await page.keyboard.press('Meta+0');
    await waitZoomLabel('100%');
    const deepest = h
      .activeEditor()
      .locator('[data-block-card]', { hasText: 'Take the symmetric matrix below' })
      .first();
    const deepestId = await deepest.getAttribute('data-block-card');
    assert.equal(typeof deepestId, 'string');
    await deepest.locator('.nf-block-prose').click();
    await h.waitSelected(deepestId);
    for (let index = 0; index < 5; index += 1) {
      await page.keyboard.press('Control+Enter');
      await h.waitBlockCount(8 + index);
    }
    await h.waitLayout({ blocks: 12 });
    await h.setWindowSize(960, 768);
    await h.waitLayout({ blocks: 12 });
    const beforeFit = await h.layoutSnapshot();
    assert.ok(
      beforeFit.overflow > 0,
      `the full demo overflows at the narrow window before Fit (${beforeFit.overflow})`,
    );
    await page.keyboard.press('Shift+Meta+0');
    await page.waitForFunction(
      () =>
        Number(
          document.querySelector('.nf-editor[data-active="true"] .nf-canvas')?.getAttribute('data-zoom') ??
            100,
        ) < 100,
      undefined,
      { timeout: 10000 },
    );
    await h.waitLayout({ blocks: 12 });
    const afterFit = await h.layoutSnapshot();
    assert.ok(afterFit.zoom < 100, `Fit width zooms out (${afterFit.zoom}%)`);
    assert.ok(afterFit.overflow <= 1, `Fit width removes horizontal overflow (${afterFit.overflow})`);
    assert.equal(
      await h.activeEditor().locator('.nf-edge-defect').count(),
      0,
      'fit zoom keeps valid arrows',
    );
    await page.keyboard.press('Meta+0');
    await waitZoomLabel('100%');
    await h.quit();
  });

  it('keeps the editor geometry on the design-token variables', async () => {
    await launch(isolated('tokens'));
    await h.setWindowSize(1440, 900);
    await seedDemo();

    const geometry = await page.evaluate(() => {
      const scope = document.querySelector('.nf-editor[data-active="true"]');
      if (scope === null) return null;
      const rootStyle = getComputedStyle(document.documentElement);
      const readVar = (name) => rootStyle.getPropertyValue(name).trim();
      const styleOf = (selector) => getComputedStyle(scope.querySelector(selector));
      const canvas = styleOf('.nf-canvas');
      const chapter = styleOf('.nf-chapter');
      const group = styleOf('.nf-branch-children');
      const child = styleOf('[data-block-card]:not([data-top-level="true"])');
      const topLevel = styleOf('[data-block-card][data-top-level="true"]');
      const edge = styleOf('.nf-edge-path');
      const edgeLayer = styleOf('.nf-edge-layer');
      return {
        vars: {
          canvasMax: readVar('--nf-canvas-max'),
          canvasPadX: readVar('--nf-canvas-pad-x'),
          canvasPadTop: readVar('--nf-canvas-pad-top'),
          canvasPadBottom: readVar('--nf-canvas-pad-bottom'),
          chapterGap: readVar('--nf-chapter-gap'),
          childGap: readVar('--nf-child-gap'),
          childRowGap: readVar('--nf-child-row-gap'),
          cardPadding: readVar('--nf-card-padding'),
          cardRadius: readVar('--nf-card-radius'),
          noteRadius: readVar('--nf-note-radius'),
          childMinWidth: readVar('--nf-child-min-width'),
          childMaxWidth: readVar('--nf-child-max-width'),
          topLevelMinWidth: readVar('--nf-top-level-min-width'),
          topLevelMaxWidth: readVar('--nf-top-level-max-width'),
          edgeWidth: readVar('--nf-edge-width'),
          edgeWidthActive: readVar('--nf-edge-width-active'),
          edgeWidthMuted: readVar('--nf-edge-width-muted'),
          zEdge: readVar('--nf-z-edge'),
        },
        canvas: {
          maxWidth: canvas.maxWidth,
          paddingTop: canvas.paddingTop,
          paddingRight: canvas.paddingRight,
          paddingBottom: canvas.paddingBottom,
          paddingLeft: canvas.paddingLeft,
        },
        chapterGap: chapter.marginBottom,
        groupGap: group.marginLeft,
        child: {
          minWidth: child.minWidth,
          maxWidth: child.maxWidth,
          paddingTop: child.paddingTop,
          radius: child.borderTopLeftRadius,
        },
        topLevel: { minWidth: topLevel.minWidth, maxWidth: topLevel.maxWidth },
        edge: {
          width: Number.parseFloat(edge.strokeWidth),
          layerZ: Number.parseInt(edgeLayer.zIndex, 10),
        },
      };
    });
    assert.ok(geometry !== null);
    assert.deepEqual(geometry.vars, {
      canvasMax: '3200px',
      canvasPadX: '24px',
      canvasPadTop: '6px',
      canvasPadBottom: '8px',
      chapterGap: '28px',
      childGap: '24px',
      childRowGap: '16px',
      cardPadding: '10px',
      cardRadius: '4px',
      noteRadius: '9px',
      childMinWidth: '144px',
      childMaxWidth: '420px',
      topLevelMinWidth: '160px',
      topLevelMaxWidth: '480px',
      edgeWidth: '1.25',
      edgeWidthActive: '1.75',
      edgeWidthMuted: '1',
      zEdge: '0',
    });
    assert.deepEqual(geometry.canvas, {
      maxWidth: '3200px',
      paddingTop: '6px',
      // S2.2: the inset covers the 16 px gutter and the drag handle.
      paddingRight: '24px',
      paddingBottom: '8px',
      paddingLeft: '24px',
    });
    assert.equal(geometry.chapterGap, '28px', 'chapter gap comes from --nf-chapter-gap');
    assert.equal(geometry.groupGap, '24px', 'right group gap comes from --nf-child-gap');
    assert.deepEqual(geometry.child, {
      minWidth: '144px',
      maxWidth: '420px',
      paddingTop: '10px',
      /* The V0 visual rounds Continuous note cards; Page cards keep 4 px. */
      radius: '9px',
    });
    assert.deepEqual(geometry.topLevel, { minWidth: '160px', maxWidth: '480px' });
    assert.equal(geometry.edge.width, 1.25);
    assert.equal(geometry.edge.layerZ, 0);

    const spectrum = h
      .activeEditor()
      .locator('[data-block-card]', { hasText: 'Spectrum' })
      .first();
    const spectrumId = await spectrum.getAttribute('data-block-card');
    await spectrum.locator('.nf-block-prose').click();
    await h.waitSelected(spectrumId);
    // Stroke width transitions for 120 ms; measure the settled values.
    await page.waitForFunction(
      () => {
        const scope = document.querySelector('.nf-editor[data-active="true"]');
        const active = scope?.querySelector('.nf-edge-path.nf-edge-active');
        const muted = scope?.querySelector('.nf-edge-path.nf-edge-muted');
        if (active === null || active === undefined || muted === null || muted === undefined) {
          return false;
        }
        return (
          Number.parseFloat(getComputedStyle(active).strokeWidth) >= 1.7499 &&
          Number.parseFloat(getComputedStyle(muted).strokeWidth) <= 1.0001
        );
      },
      undefined,
      { timeout: 5000 },
    );
    const selectionEdges = await page.evaluate(() => {
      const strokeWidth = (selector) => {
        const element = document.querySelector(
          `.nf-editor[data-active="true"] ${selector}`,
        );
        return element === null ? null : Number.parseFloat(getComputedStyle(element).strokeWidth);
      };
      return {
        active: strokeWidth('.nf-edge-path.nf-edge-active'),
        muted: strokeWidth('.nf-edge-path.nf-edge-muted'),
      };
    });
    assert.ok(
      selectionEdges.active !== null && Math.abs(selectionEdges.active - 1.75) < 0.001,
      `selected edge uses --nf-edge-width-active (${selectionEdges.active})`,
    );
    assert.ok(
      selectionEdges.muted !== null && Math.abs(selectionEdges.muted - 1) < 0.001,
      `unselected edge uses --nf-edge-width-muted (${selectionEdges.muted})`,
    );

    await h.setWindowSize(960, 768);
    await h.waitLayout({ blocks: 7, arrows: 3 });
    const narrow = await page.evaluate(() => {
      const canvas = getComputedStyle(
        document.querySelector('.nf-editor[data-active="true"] .nf-canvas'),
      );
      const rootStyle = getComputedStyle(document.documentElement);
      return {
        paddingTop: canvas.paddingTop,
        paddingRight: canvas.paddingRight,
        paddingBottom: canvas.paddingBottom,
        paddingLeft: canvas.paddingLeft,
        mediumBottom: rootStyle.getPropertyValue('--nf-canvas-pad-bottom-medium').trim(),
        compactBottom: rootStyle.getPropertyValue('--nf-canvas-pad-bottom-compact').trim(),
        chapterGap: getComputedStyle(
          document.querySelector('.nf-editor[data-active="true"] .nf-chapter'),
        ).marginBottom,
      };
    });
    assert.deepEqual(narrow, {
      paddingTop: '6px',
      // 960 px wide is the medium step: 20 px lateral inset.
      paddingRight: '20px',
      paddingBottom: '8px',
      paddingLeft: '20px',
      mediumBottom: '8px',
      compactBottom: '8px',
      chapterGap: '28px',
    });
    await h.quit();
  });
});
}

{
// --- m2-shell.test.mjs ---
const tempRoot = artifactsPath('m2f-phase5c-shell-ui');
const screenshotDir = artifactsPath('m2-shell');
const ui = createUiSession({ tempRoot });
const h = ui.harness;
const { isolated } = ui;
let page;

async function launch(overrides = {}) {
  page = await ui.launch(overrides);
}

/** Wait until the block's own TipTap editor is mounted and focused. */
async function waitActiveBlockEditor(blockId) {
  await page.waitForFunction(
    (id) => {
      const card = document.querySelector(
        `.nf-editor[data-active="true"] [data-block-card="${id}"]`,
      );
      const editor = card?.querySelector('.nf-single-block-prosemirror');
      return editor !== null && editor !== undefined && document.activeElement === editor;
    },
    blockId,
    { timeout: 10000 },
  );
}

/** Branch-port and add-child geometry for every visible block that has children. */
async function portGeometry() {
  return page.evaluate(() => {
    const scope = document.querySelector('.nf-editor[data-active="true"]');
    const rows = [];
    for (const card of scope?.querySelectorAll('[data-block-card]') ?? []) {
      if (card.getClientRects().length === 0) continue;
      const port = card.querySelector('[data-branch-port]');
      const add = card.querySelector('[data-add-child]');
      if (port === null || add === null) continue;
      const cardRect = card.getBoundingClientRect();
      const portRect = port.getBoundingClientRect();
      const addRect = add.getBoundingClientRect();
      const dot = port.querySelector('.nf-port-dot');
      const dotRect =
        dot === null || dot.getClientRects().length === 0 ? null : dot.getBoundingClientRect();
      rows.push({
        id: card.getAttribute('data-block-card'),
        collapsed: port.getAttribute('data-collapsed') === 'true',
        portCenter: (portRect.left + portRect.right) / 2,
        addCenter: (addRect.left + addRect.right) / 2,
        portRight: portRect.right,
        portWidth: portRect.width,
        dotLeft: dotRect?.left ?? null,
        dotRight: dotRect?.right ?? null,
        dotWidth: dotRect?.width ?? null,
        cardRight: cardRect.right,
      });
    }
    return rows;
  });
}

/** The port box and the add-child control share one vertical center line. */
function assertPortCentered(rows, label) {
  assert.ok(rows.length > 0, `${label}: at least one block has a branch port`);
  for (const row of rows) {
    assert.ok(
      Math.abs(row.portCenter - row.addCenter) <= 0.5,
      `${label}: branch-port center ${row.portCenter} vs add-child center ${row.addCenter} (${row.id})`,
    );
  }
}

describe('NoteForest M2 shell, layout, and accessibility', () => {
  before(async () => {
    await rm(tempRoot, { recursive: true, force: true });
    await mkdir(tempRoot, { recursive: true });
    await mkdir(screenshotDir, { recursive: true });
    // axe is injected from the app origin; the production CSP blocks inline scripts.
    await copyFile(axePath, resolve(appDir, 'out/renderer/axe.min.js'));
  });

  afterEach(async () => {
    await h.quit();
  });

  after(async () => {
    assert.deepEqual(h.pageErrors, [], `renderer errors: ${h.pageErrors.join('; ')}`);
  });

  it('keeps the E2E window hidden so tests never steal focus', async () => {
    await launch(isolated('hidden'));
    const visible = await h.app.evaluate(
      ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible() ?? null,
    );
    assert.equal(visible, false, 'the E2E window stays hidden');
  });

  it('restores per-tab scroll and focus after relaunch', async () => {
    await launch(isolated('session'));
    await page.evaluate(() => window.__noteforestTest.seed('demo'));
    await page.waitForSelector('.nf-editor[data-active="true"] [data-block-card]');
    // The demo fits in a 900 px window; add filler blocks so there is a real
    // scroll offset to restore after relaunch.
    const chapterId = (await ui.structure()).chapters[0].id;
    for (let index = 0; index < 8; index += 1) {
      await ui.applyCommand({
        type: 'block.create',
        blockId: `session-filler-${index}`,
        content: {
          type: 'doc',
          children: [
            { type: 'paragraph', children: [{ type: 'text', text: `Filler ${index}` }] },
          ],
        },
        placement: { kind: 'top-level', chapterId },
      });
    }
    await page.waitForFunction(
      () => Object.keys(window.__noteforestTest.structure().blocks).length >= 15,
      undefined,
      { timeout: 10000 },
    );
    await h.waitSaved();
    const scope = h.activeEditor();
    // Scroll to the real end of the canvas: the floating-shell canvas is
    // shorter than the old full-height editor, so a literal 420 clamped to the
    // maximum and the restored focus offset then sat outside the tolerance.
    const target = scope.locator('[data-block-card]').last();
    const targetId = await target.getAttribute('data-block-card');
    await target.click();
    await h.waitSelected(targetId);
    const scroller = scope.locator('.nf-editor-scroll');
    await scroller.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await page.waitForFunction(
      () => (document.querySelector('.nf-editor[data-active="true"] .nf-editor-scroll')?.scrollTop ?? 0) > 0,
      undefined,
      { timeout: 10000 },
    );
    await page.evaluate(() => new Promise((resolveFrame) => requestAnimationFrame(() => requestAnimationFrame(resolveFrame))));
    await h.flushSession();
    const before = await page.evaluate(() => {
      const state = window.__noteforestTest.state();
      const active = state.runtimes.find((runtime) => runtime.packagePath === state.activeTab);
      const scroll = document.querySelector('.nf-editor[data-active="true"] .nf-editor-scroll');
      return { selected: active?.selectedBlockId ?? null, scrollTop: scroll?.scrollTop ?? 0 };
    });
    await h.quit();
    await launch(isolated('session'));
    await page.waitForFunction(
      (expected) => {
        const state = window.__noteforestTest.state();
        const active = state.runtimes.find((runtime) => runtime.packagePath === state.activeTab);
        const scroll = document.querySelector('.nf-editor[data-active="true"] .nf-editor-scroll');
        return (
          active !== undefined &&
          active.selectedBlockId === expected.selected &&
          scroll !== null &&
          Math.abs((scroll?.scrollTop ?? 0) - expected.scrollTop) < 80
        );
      },
      before,
      { timeout: 10000 },
    );
    const after = await page.evaluate(() => {
      const state = window.__noteforestTest.state();
      const active = state.runtimes.find((runtime) => runtime.packagePath === state.activeTab);
      const scroll = document.querySelector('.nf-editor[data-active="true"] .nf-editor-scroll');
      return { selected: active?.selectedBlockId ?? null, scrollTop: scroll?.scrollTop ?? 0 };
    });
    assert.equal(after.selected, before.selected, 'selected block restored');
    assert.ok(
      Math.abs(after.scrollTop - before.scrollTop) < 80,
      `scroll restored (${after.scrollTop} vs ${before.scrollTop})`,
    );
    await h.quit();
  });

  it('opens the command palette, tree, and dialogs accessibly', async () => {
    await launch(isolated('a11y'));
    await page.evaluate(() => window.__noteforestTest.seed('demo'));
    await page.waitForSelector('.nf-editor[data-active="true"] [data-block-card]');
    await h.waitSaved();
    await page.addScriptTag({ url: './axe.min.js' });

    const axeReport = [];
    const axeRun = async (label) => {
      const violations = await page.evaluate(async () => {
        const results = await window.axe.run(document, {
          runOnly: {
            type: 'tag',
            values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'],
          },
        });
        return results.violations.map((violation) => ({
          id: violation.id,
          impact: violation.impact,
          tags: violation.tags,
          help: violation.help,
          nodes: violation.nodes.length,
          targets: violation.nodes.slice(0, 3).map((node) => node.target),
        }));
      });
      const serious = violations
        .filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')
        .map((violation) => ({ id: violation.id, nodes: violation.nodes }));
      assert.deepEqual(serious, [], `${label} has serious axe violations`);
      axeReport.push({
        label,
        bestPractice: violations.filter((violation) =>
          violation.tags.includes('best-practice'),
        ),
      });
    };

    await axeRun('shell');

    // 200% zoom: the sidebar yields to the 48 px rail and nothing scrolls horizontally.
    await h.app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(2);
    });
    await page.waitForFunction(
      () => {
        const rail = document.querySelector('.nf-sidebar-rail');
        return rail !== null && Math.abs(rail.getBoundingClientRect().width - 48) < 1;
      },
      undefined,
      { timeout: 10000 },
    );
    const zoomState = await page.evaluate(() => ({
      width: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      hasRail: document.querySelector('.nf-sidebar-rail') !== null,
      hasFullSidebar: document.querySelector('.nf-sidebar-search') !== null,
    }));
    assert.equal(zoomState.hasFullSidebar, false, 'the expanded sidebar yields at 200% zoom');
    assert.equal(zoomState.hasRail, true, 'the sidebar stays as a 48 px rail');
    assert.ok(zoomState.scrollWidth <= zoomState.width, 'no horizontal overflow at 200% zoom');
    await h.app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1);
    });
    await page.waitForFunction(
      () => document.querySelector('.nf-sidebar-search') !== null,
      undefined,
      { timeout: 10000 },
    );

    await page.keyboard.press('Meta+k');
    await page.waitForSelector('.nf-palette');
    await page.waitForFunction(
      () => document.activeElement?.className === 'nf-palette-input',
      undefined,
      { timeout: 10000 },
    );
    await axeRun('command palette');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.nf-palette', { state: 'detached' });

    await ui.showOutline();
    await page.locator('.nf-tree').focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowUp');
    await axeRun('topic tree');

    const block = h.activeEditor().locator('[data-block-card]').first();
    await block.click({ button: 'right' });
    await page.getByRole('menuitem', { name: /Delete block/ }).click();
    await page.waitForSelector('.nf-dialog');
    await axeRun('delete dialog');
    await page.getByRole('button', { name: 'Cancel' }).click();

    // Best-practice findings are recorded, not gated. The hard gate stays on
    // serious/critical WCAG violations above.
    const reportDir = artifactsPath('m2f-phase5a');
    await mkdir(reportDir, { recursive: true });
    await writeFile(
      resolve(reportDir, 'axe-best-practice.json'),
      `${JSON.stringify(axeReport, null, 2)}\n`,
    );
    await h.quit();
  });

  it('places children parent-relative and scrolls horizontally for deep branches', async () => {
    await launch(isolated('layout'));
    await h.setWindowSize(1440, 900);
    await page.locator('.nf-empty-actions .nf-button-primary').click();
    await h.waitBlockCount(1);

    // 4-level empty chain: top → f → ff → fff.
    for (let index = 0; index < 3; index += 1) {
      await page.keyboard.press('Control+Enter');
      await h.waitBlockCount(index + 2);
    }
    await h.waitLayout({ blocks: 4, arrows: 3 });
    const four = await h.layoutSnapshot();
    const chainRootId = four.cards.find((card) => card.depth === 0)?.id;
    assert.ok(chainRootId !== undefined, 'the chain has one top-level root');
    assert.equal(four.cards.length, 4, 'four empty blocks');
    assert.equal(four.overflow, 0, `4 levels fit at 1440 (overflow ${four.overflow})`);
    assert.deepEqual(four.depths.map((depth) => depth.depth), [0, 1, 2, 3]);
    assert.deepEqual(
      four.depths.map((depth) => depth.xs[0]),
      [0, 184, 352, 520],
      'each child starts at its own parent right edge + 24 px',
    );
    assert.ok(
      four.cards.every((card) => card.column === ''),
      'no depth-column custom property remains on the cards',
    );
    assert.ok(Math.abs((four.depths[0]?.width ?? 0) - 160) <= 1, 'empty top-level uses the 160 px minimum');
    for (const depth of four.depths.slice(1)) {
      assert.ok(Math.abs(depth.width - 144) <= 1, 'empty child uses the 144 px minimum');
    }

    // The branch port (collapse chevron / child count) uses the same 18 px
    // circle as the add controls and shares their vertical center line.
    const expandedPorts = await portGeometry();
    assert.equal(expandedPorts.length, 3, 'three parents expose a branch port');
    assert.ok(
      expandedPorts.every((row) => row.collapsed === false),
      'the chain starts expanded',
    );
    assert.ok(
      expandedPorts.every((row) => Math.abs(row.portWidth - 18) <= 0.5),
      `expanded ports are the 18 px circle (${expandedPorts.map((row) => row.portWidth).join(', ')})`,
    );
    assertPortCentered(expandedPorts, 'expanded');
    const portStyle = await page.evaluate(() => {
      const port = document.querySelector('[data-branch-port]');
      const chevron = port?.querySelector('.nf-port-chevron');
      const style = port === null ? null : getComputedStyle(port);
      return {
        border: style?.borderTopWidth ?? null,
        borderColor: style?.borderTopColor ?? null,
        background: style?.backgroundColor ?? null,
        radius: style?.borderRadius ?? null,
        chevron:
          chevron === null || chevron === undefined
            ? null
            : {
                width: chevron.getBoundingClientRect().width,
                stroke: getComputedStyle(chevron).strokeWidth,
              },
      };
    });
    assert.deepEqual(portStyle, {
      border: '1px',
      borderColor: 'rgb(110, 115, 122)',
      background: 'rgb(32, 35, 41)',
      radius: '999px',
      chevron: { width: 12, stroke: '1.5px' },
    });
    // The circle is a hover affordance like the add controls: show it before the
    // evidence screenshot.
    const deepestParent = page.locator(`[data-block-card="${expandedPorts.at(-1).id}"]`);
    await deepestParent.hover();
    await page.waitForFunction(
      (id) => {
        const port = document.querySelector(`[data-branch-port="${id}"]`);
        return port !== null && getComputedStyle(port).opacity === '1';
      },
      expandedPorts.at(-1).id,
      { timeout: 5000 },
    );
    await h.activeEditor().screenshot({ path: join(screenshotDir, 'branch-port-expanded.png') });

    // Collapse the deepest parent: the count replaces the chevron inside the
    // same 18 px circle; the circle itself does not change size.
    await deepestParent.locator('[data-branch-port]').click();
    await page.waitForFunction(
      (id) =>
        document
          .querySelector(`[data-branch-port="${id}"]`)
          ?.getAttribute('data-collapsed') === 'true',
      expandedPorts.at(-1).id,
      { timeout: 10000 },
    );
    await h.waitLayout({ blocks: 4, arrows: 2 });
    const collapsedPorts = await portGeometry();
    assertPortCentered(collapsedPorts, 'collapsed');
    const collapsedPort = collapsedPorts.find((row) => row.collapsed);
    assert.ok(collapsedPort !== undefined, 'one port is collapsed');
    assert.ok(
      Math.abs(collapsedPort.portWidth - 18) <= 0.5,
      `the collapsed port keeps the 18 px circle (${collapsedPort.portWidth})`,
    );
    assert.ok(
      Math.abs(
        collapsedPort.dotLeft +
          collapsedPort.dotWidth / 2 -
          (collapsedPort.addCenter + 0.5),
      ) <= 1.5,
      `the count sits inside the circle (${collapsedPort.dotLeft}..${collapsedPort.dotLeft + collapsedPort.dotWidth} vs ${collapsedPort.portCenter})`,
    );
    assert.ok(
      collapsedPort.dotLeft >= collapsedPort.cardRight - 10 - 0.5,
      `the count does not overlap the card content edge (${collapsedPort.dotLeft} vs ${collapsedPort.cardRight - 10})`,
    );
    assert.equal(
      await page
        .locator(`[data-branch-port="${collapsedPort.id}"] .nf-port-dot`)
        .innerText(),
      '1',
      'the collapsed port keeps the child count',
    );
    await h.activeEditor().screenshot({ path: join(screenshotDir, 'branch-port-collapsed.png') });
    await deepestParent.locator('[data-branch-port]').click();
    await page.waitForFunction(
      (id) =>
        document
          .querySelector(`[data-branch-port="${id}"]`)
          ?.getAttribute('data-collapsed') === 'false',
      expandedPorts.at(-1).id,
      { timeout: 10000 },
    );
    await h.waitLayout({ blocks: 4, arrows: 3 });

    // A second, wider parent places its child at its own right edge, not on a
    // shared depth-1 column.
    await page.locator('[data-chapter-add]').first().click();
    await h.waitBlockCount(5);
    await page.keyboard.type(
      'A wide top-level block whose content deliberately makes this card much wider than the empty chain minimum width.',
    );
    await h.waitEditorText('A wide top-level block');
    await h.waitLayout({ blocks: 5, arrows: 3 });
    await page.keyboard.press('Control+Enter');
    await h.waitBlockCount(6);
    // The child gets its own TipTap editor. Typing before that editor mounts and
    // takes focus is lost, so wait for the empty live editor to be focused.
    await page.waitForFunction(
      () => {
        const editor = document.querySelector(
          '.nf-editor[data-active="true"] .nf-single-block-prosemirror',
        );
        return (
          editor !== null && editor.textContent?.trim() === '' && document.activeElement === editor
        );
      },
      undefined,
      { timeout: 10000 },
    );
    await page.keyboard.type('Parent-relative child');
    await h.waitEditorText('Parent-relative child');
    await h.waitLayout({ blocks: 6, arrows: 4 });
    const withSecondParent = await h.layoutSnapshot();
    const secondParent = withSecondParent.cards.find(
      (card) => card.depth === 0 && card.text.includes('wide top-level'),
    );
    const secondChild = withSecondParent.cards.find(
      (card) => card.depth === 1 && card.text.includes('Parent-relative child'),
    );
    const firstChild = withSecondParent.cards.find(
      (card) => card.depth === 1 && card.id !== secondChild?.id,
    );
    assert.ok(secondParent !== undefined, 'the second top-level parent is measured');
    assert.ok(secondChild !== undefined, 'the second parent has its child');
    assert.ok(firstChild !== undefined, 'the first chain has a child');
    assert.ok(
      Math.abs(secondChild.x - (secondParent.x + secondParent.width + 24)) <= 1.5,
      `child group starts at parent right + 24 (${secondChild.x} vs ${secondParent.x + secondParent.width + 24})`,
    );
    assert.ok(
      Math.abs(firstChild.x - 184) <= 1.5,
      'the first empty parent still places its child at 184 px',
    );
    assert.notEqual(
      Math.round(secondChild.x),
      Math.round(firstChild.x),
      'different parents may place same-depth children at different x',
    );

    // Extend the first chain to eight levels: parent-relative placement now
    // needs horizontal scroll at 1440.
    const deepCard = h.activeEditor().locator('[data-depth="3"]').first();
    const deepId = await deepCard.getAttribute('data-block-card');
    await deepCard.locator('.nf-block-prose p').first().click();
    assert.ok(deepId !== null);
    await h.waitSelected(deepId);
    // Selection is set before the clicked block's live editor mounts. Wait for
    // that editor before pressing the child shortcut, otherwise the key lands
    // in the previously active block and the chain grows from the wrong parent.
    await waitActiveBlockEditor(deepId);
    for (let index = 0; index < 4; index += 1) {
      const beforeIds = new Set(Object.keys((await ui.structure()).blocks));
      await page.keyboard.press('Control+Enter');
      await h.waitBlockCount(7 + index);
      const createdId = Object.keys((await ui.structure()).blocks).find((id) => !beforeIds.has(id));
      assert.ok(createdId !== undefined, 'the child shortcut created a block');
      await waitActiveBlockEditor(createdId);
    }
    await h.waitLayout({ blocks: 10 });
    const deep = await h.layoutSnapshot();
    assert.equal(deep.depths.at(-1)?.depth, 7);
    assert.deepEqual(
      deep.depths.map((depth) => depth.xs[0]),
      [0, 184, 352, 520, 688, 856, 1024, 1192],
      'each level follows the previous card right edge + 24 px',
    );
    assert.ok(deep.overflow > 0, `deep parent-relative chain overflows at 1440 (overflow ${deep.overflow})`);
    await h
      .activeEditor()
      .locator('.nf-editor-scroll')
      .evaluate((element) => {
        element.scrollLeft = 320;
      });
    await page.waitForFunction(
      () => (document.querySelector('.nf-editor[data-active="true"] .nf-editor-scroll')?.scrollLeft ?? 0) > 0,
      undefined,
      { timeout: 10000 },
    );
    const scrolled = await h.layoutSnapshot();
    assert.ok(scrolled.scrollLeft > 0, 'the editor scrolls horizontally');

    // A two-digit count keeps the fixed right edge and grows left.
    const chainRoot = page.locator(`[data-block-card="${chainRootId}"]`);
    for (let index = 0; index < 9; index += 1) {
      await chainRoot.locator('[data-add-child]').click();
      await h.waitBlockCount(11 + index);
    }
    await chainRoot.locator('[data-branch-port]').click();
    await page.waitForFunction(
      (id) =>
        document
          .querySelector(`[data-branch-port="${id}"]`)
          ?.getAttribute('data-collapsed') === 'true',
      chainRootId,
      { timeout: 10000 },
    );
    const twoDigit = (await portGeometry()).find((row) => row.id === chainRootId);
    assert.ok(twoDigit !== undefined && twoDigit.collapsed, 'the root is collapsed with ten children');
    assert.ok(
      twoDigit.dotWidth > 16.5,
      `a two-digit bubble is wider than the 16 px minimum (${twoDigit.dotWidth})`,
    );
    assert.ok(
      Math.abs(twoDigit.dotRight - (twoDigit.addCenter + 8)) <= 0.5,
      `the two-digit bubble keeps the fixed right edge (${twoDigit.dotRight} vs ${twoDigit.addCenter + 8})`,
    );
    assert.ok(
      twoDigit.dotLeft < twoDigit.portRight - 16.5,
      `the two-digit bubble grows to the left (${twoDigit.dotLeft} vs ${twoDigit.portRight - 16})`,
    );
    await chainRoot.locator('[data-branch-port]').click();
    await page.waitForFunction(
      (id) =>
        document
          .querySelector(`[data-branch-port="${id}"]`)
          ?.getAttribute('data-collapsed') === 'false',
      chainRootId,
      { timeout: 10000 },
    );
    await h.quit();
  });
});
}
