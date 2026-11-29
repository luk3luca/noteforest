import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile, chmod } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { artifactsPath } from '../support/harness.mjs';
import { createUiSession } from '../support/ui-session.mjs';
import { pageDocument, textBlock, writePagePackage } from '../support/page-fixtures.mjs';

{
// --- ui-batch-a.test.mjs ---
const tempRoot = artifactsPath('ui-batch-a-temp');
const screenshotDir = artifactsPath('ui-batch-a');
const ui = createUiSession({ tempRoot });
const h = ui.harness;
let page;

async function launch(name, env) {
  page = await ui.launch({ ...(env ?? ui.isolated(name)), NOTEFOREST_E2E_HIDDEN: '1' });
  await h.setWindowSize(1440, 900);
}

async function box(selector) {
  return page.locator(selector).first().evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
    };
  });
}

async function css(selector, property) {
  return page.locator(selector).first().evaluate((element, name) => {
    return getComputedStyle(element).getPropertyValue(name);
  }, property);
}

async function seedPerformance() {
  await page.evaluate(() => window.__noteforestTest.seed('performance'));
  await page.waitForSelector('.nf-editor[data-active="true"] [data-block-card]', {
    timeout: 20000,
  });
  await h.waitSaved();
}

async function openSettings() {
  await page.waitForSelector('[data-settings-dialog="true"]', { state: 'detached' });
  await page.keyboard.press('Meta+,');
  await page.waitForSelector('[data-settings-dialog="true"]');
}

async function closeSettings() {
  await page.getByRole('button', { name: 'Done' }).click();
  await page.waitForSelector('[data-settings-dialog="true"]', { state: 'detached' });
}

async function openPaletteFromButton() {
  await page.locator('.nf-palette-button').focus();
  await page.keyboard.press('Meta+k');
  await page.waitForSelector('.nf-palette');
}

function paletteItem(label) {
  return page
    .locator('.nf-palette-item', {
      has: page.locator('.nf-palette-label', { hasText: label }),
    })
    .first();
}

describe('Batch A UI rework', () => {
  before(async () => {
    await rm(tempRoot, { recursive: true, force: true });
    await mkdir(tempRoot, { recursive: true });
    // Keep screenshots from the export/settings suites that ran earlier.
    await mkdir(screenshotDir, { recursive: true });
  });

  afterEach(async () => {
    await h.quit();
  });

  after(async () => {
    assert.deepEqual(h.pageErrors, [], `renderer errors: ${h.pageErrors.join('; ')}`);
  });

  it('keeps one fixed 34 px canvas header outside the scroll with the S2.2 content inset', async () => {
    await launch('batch-a-header');
    await seedPerformance();
    await page.waitForSelector('.nf-editor[data-active="true"] [data-canvas-header]');
    await page.screenshot({ path: join(screenshotDir, 'expanded-shell.png') });

    const canvas = await box('.nf-canvas-panel');
    const header = await box('.nf-canvas-header');
    assert.equal(header.height, 34, 'the canvas header is 34 px');
    assert.ok(header.top >= canvas.top - 1 && header.bottom <= canvas.bottom + 1);
    assert.equal(
      await page.locator('.nf-canvas-header').evaluate(
        (element) => element.parentElement?.classList.contains('nf-editor-scroll') ?? false,
      ),
      false,
      'the header is a sibling of the scroll container, not inside it',
    );

    // The header stays put while the continuous canvas scrolls.
    await page.locator('.nf-editor-scroll').evaluate((element) => {
      element.scrollTop = 420;
    });
    await page.waitForFunction(
      () => (document.querySelector('.nf-editor-scroll')?.scrollTop ?? 0) > 0,
      undefined,
      { timeout: 10000 },
    );
    const afterScroll = await box('.nf-canvas-header');
    assert.ok(Math.abs(afterScroll.top - header.top) < 0.5, 'the header does not scroll');

    // Shell C insets: 6 px header padding, 8 px bottom. S2.2 widens the lateral
    // canvas inset to 24 px so the 16 px gutter and the drag handle fit.
    assert.equal(await css('.nf-canvas-header', 'padding-left'), '6px');
    assert.equal(await css('.nf-canvas-header', 'padding-right'), '6px');
    assert.equal(await css('.nf-canvas', 'padding-left'), '24px');
    assert.equal(await css('.nf-canvas', 'padding-right'), '24px');
    assert.equal(await css('.nf-canvas', 'padding-top'), '6px');
    assert.equal(await css('.nf-canvas', 'padding-bottom'), '8px');

    // Header content: undo/redo left, icon-only layout/mode right.
    assert.equal(await page.locator('.nf-canvas-header [data-header-undo]').count(), 1);
    assert.equal(await page.locator('.nf-canvas-header [data-header-redo]').count(), 1);
    assert.equal(await page.locator('.nf-canvas-header [data-view-controls]').count(), 1);
    const segmentText = await page
      .locator('.nf-canvas-header .nf-view-segment')
      .allInnerTexts();
    assert.deepEqual(
      segmentText.map((value) => value.trim()),
      ['', '', '', ''],
      'layout/mode are icon-only',
    );
    assert.equal(
      await page
        .locator('.nf-canvas-header .nf-view-segment')
        .evaluateAll((elements) =>
          elements.every((element) => (element.getAttribute('aria-label') ?? '').length > 0),
        ),
      true,
      'icon-only controls keep labels',
    );

    // Toolbar: tabs, +, overflow, palette. No view controls, no global close,
    // and no canvas tools (VH1: zoom and pager live in the canvas header).
    assert.equal(await page.locator('.nf-toolbar [data-view-controls]').count(), 0);
    assert.equal(await page.locator('.nf-toolbar [data-zoom-value]').count(), 0);
    assert.equal(await page.locator('.nf-toolbar [data-zoom-action]').count(), 0);
    assert.equal(await page.locator('.nf-toolbar [data-page-position]').count(), 0);
    assert.equal(await page.locator('.nf-canvas-header [data-zoom-value]').count(), 1);
    assert.equal(await page.locator('.nf-canvas-header [data-zoom-action="out"]').count(), 1);
    assert.equal(await page.locator('.nf-canvas-header [data-zoom-action="in"]').count(), 1);
    assert.equal(await page.locator('[data-zoom-menu]').count(), 0);
    assert.equal(await page.locator('.nf-toolbar [data-toolbar-new]').count(), 1);
    assert.equal(await page.locator('.nf-toolbar [aria-label="All open tabs"]').count(), 1);
    assert.equal(await page.locator('.nf-toolbar [aria-label="Command palette"]').count(), 1);
    assert.equal(await page.locator('[data-close-active-tab]').count(), 0);

    // Undo enables after an edit and is disabled in Read mode with a reason.
    // Continuous mounts one editor only on the active block; clicking a static
    // prose paragraph activates it before the typing/undo assertion.
    await h.activeEditor().locator('[data-block-card] .nf-block-prose p').first().click();
    await h.activeEditor().locator('.nf-single-block-prosemirror').waitFor();
    await page.keyboard.type('x');
    await h.waitSaved();
    assert.equal(await page.locator('[data-header-undo]').isDisabled(), false);
    await page.keyboard.press('Meta+e');
    await page.waitForFunction(
      () => document.querySelector('.nf-editor[data-active="true"]')?.getAttribute('data-interaction-mode') === 'read',
      undefined,
      { timeout: 10000 },
    );
    assert.equal(await page.locator('[data-header-undo]').isDisabled(), true);
    assert.match(await page.locator('[data-header-undo]').getAttribute('title'), /Read mode/);
    await page.keyboard.press('Meta+e');
    await page.waitForFunction(
      () => document.querySelector('.nf-editor[data-active="true"]')?.getAttribute('data-interaction-mode') === 'edit',
      undefined,
      { timeout: 10000 },
    );

    // Page: the header carries Export and the updating status; page
    // navigation moved to the scroll surface and the canvas-header pager (PG1/PP1),
    // the old PageToolbar is gone and the stage is 14/0/8.
    await page.keyboard.press('Meta+3');
    await page.waitForSelector('.nf-editor[data-active="true"] .nf-page-view');
    await page.waitForFunction(
      () => document.querySelector('.nf-editor[data-active="true"] .nf-page-view')?.getAttribute('data-ready') === 'true',
      undefined,
      { timeout: 30000 },
    );
    assert.equal(await page.locator('.nf-page-toolbar').count(), 0);
    assert.equal(await page.locator('.nf-canvas-header [data-page-nav]').count(), 0, 'no pager arrows');
    assert.equal(await page.locator('.nf-canvas-header [data-page-counter]').count(), 0, 'no page badge in the header');
    const pager = page.locator('.nf-canvas-header [data-page-position]');
    const pagerPage = await pager.getAttribute('data-page-position-page');
    assert.match(pagerPage ?? '', /^\d+$/, 'the pager names the page under the viewport centre');
    assert.equal(
      await pager.locator('[data-page-position-input]').inputValue(),
      pagerPage,
      'the field holds that page',
    );
    assert.match(
      await pager.locator('[data-page-position-total]').innerText(),
      /^\/ \d+$/,
      'the label after the field names the total',
    );
    assert.equal(await page.locator('.nf-canvas-header [data-page-export="true"]').count(), 1);
    assert.equal(await css('.nf-page-stage', 'padding-top'), '14px');
    assert.equal(await css('.nf-page-stage', 'padding-left'), '0px');
    assert.equal(await css('.nf-page-stage', 'padding-right'), '0px');
    assert.equal(await css('.nf-page-stage', 'padding-bottom'), '8px');
    const pageHeader = await box('.nf-canvas-header');
    assert.equal(pageHeader.height, 34);
    await page.screenshot({ path: join(screenshotDir, 'page-header.png') });
    await page.keyboard.press('Meta+2');
    await page.waitForSelector('.nf-editor[data-active="true"] .nf-page-view', {
      state: 'detached',
    });
    await page.screenshot({ path: join(screenshotDir, 'continuous-header.png') });
  });

  it('keeps inactive tabs compact at the floor with an expanded active tab and + after the last tab', async () => {
    await launch('batch-a-tabs');
    await ui.seedDemo();
    await page.waitForSelector('.nf-tablist');

    // + is the first action in the tab actions and sits right after the last tab.
    const actions = page.locator('.nf-tab-actions');
    assert.equal(await page.locator('.nf-tab-strip .nf-tab-actions').count(), 1);
    assert.equal(
      await page.locator('.nf-tab-strip').evaluate(
        (element) => {
          const list = element.querySelector('.nf-tablist');
          const actionsElement = element.querySelector('.nf-tab-actions');
          return (
            list !== null &&
            actionsElement !== null &&
            (list.compareDocumentPosition(actionsElement) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
          );
        },
      ),
      true,
      'the tab actions follow the tablist in document order',
    );
    assert.equal(await actions.locator('[data-toolbar-new="true"]').count(), 1);
    const lastTab = await box('.nf-tab:last-of-type');
    const plus = await box('.nf-tab-actions [data-toolbar-new="true"]');
    const overflow = await box('.nf-tab-actions [aria-label="All open tabs"]');
    assert.ok(plus.left >= lastTab.right - 0.5, 'the + follows the last tab');
    assert.ok(plus.left - lastTab.right <= 8, 'the + is immediately after the last tab');
    assert.ok(overflow.left > plus.right, 'the overflow chevron follows +');

    // Add tabs with the toolbar +.
    for (let index = 0; index < 4; index += 1) {
      const before = await page.evaluate(() => window.__noteforestTest.state().tabs.length);
      await page.locator('[data-toolbar-new="true"]').click();
      await page.waitForFunction(
        (count) => window.__noteforestTest.state().tabs.length === count + 1,
        before,
        { timeout: 10000 },
      );
      await h.waitSaved();
    }
    assert.equal(await page.locator('.nf-tab').count(), 5);
    const activeTabWidth = await page
      .locator('.nf-tab[data-active="true"]')
      .evaluate((element) => element.getBoundingClientRect().width);
    assert.ok(
      activeTabWidth >= 169.5 && activeTabWidth <= 220.5,
      `the active tab expands (${activeTabWidth})`,
    );

    // VH1 moved the pager and the zoom out of this bar, and the sidebar rails
    // at ≤1120 px, so the top bar has ~200 px more room at the app minimum. The
    // floor behaviour is unchanged; reach it with three more tabs rather than a
    // narrower window (960 is the app minimum) and keep every assertion.
    for (let index = 0; index < 3; index += 1) {
      await page.locator('[data-toolbar-new="true"]').click();
      await page.waitForFunction(
        (count) => window.__noteforestTest.state().tabs.length === count + 1,
        5 + index,
        { timeout: 10000 },
      );
    }
    await h.waitSaved();
    assert.equal(await page.locator('.nf-tab').count(), 8, 'eight tabs fill the strip');

    // Narrowing shrinks the inactive tabs toward the 80 px floor; the tablist
    // never scrolls and the active tab keeps its expanded priority width. Eight
    // tabs at 960 px exceed the floor budget (tabFloorWidth(8) = 758 px), so the
    // inactives sit on the floor and the visible window still shows them all.
    await h.setWindowSize(960, 800);
    await page.waitForFunction(() => window.innerWidth <= 980, undefined, { timeout: 5000 });
    await page.waitForFunction(
      () => {
        const tabs = [...document.querySelectorAll('.nf-tab')];
        return tabs.length === 8 && tabs.every((tab) => tab.getBoundingClientRect().width <= 220.5);
      },
      undefined,
      { timeout: 10000 },
    );
    const tabInfo = await page.evaluate(() => {
      const tabs = [...document.querySelectorAll('.nf-tab')];
      const list = document.querySelector('.nf-tablist');
      const plusButton = document.querySelector('.nf-tab-actions [data-toolbar-new="true"]');
      return {
        widths: tabs.map((tab) => tab.getBoundingClientRect().width),
        activeIndex: tabs.findIndex((tab) => tab.getAttribute('data-active') === 'true'),
        overflowX: list === null ? null : getComputedStyle(list).overflowX,
        plusVisible: plusButton !== null && plusButton.getClientRects().length > 0,
        pageScroll: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      };
    });
    const activeWidth = tabInfo.widths[tabInfo.activeIndex];
    const inactiveWidths = tabInfo.widths.filter(
      (_, index) => index !== tabInfo.activeIndex,
    );
    assert.ok(
      activeWidth !== undefined && activeWidth >= 169.5 && activeWidth <= 220.5,
      `the active tab keeps its expanded width (${activeWidth})`,
    );
    assert.ok(
      inactiveWidths.every((width) => width >= 79.5 && width <= 96.5),
      `inactive tabs shrink toward the 80 px floor (${inactiveWidths.join(', ')})`,
    );
    assert.ok(
      inactiveWidths.every((width) => activeWidth > width),
      `the active tab stays the widest (${activeWidth})`,
    );
    assert.ok(
      inactiveWidths.some((width) => width < 96),
      'inactive tabs actually shrink under pressure',
    );
    assert.equal(tabInfo.overflowX, 'hidden', 'the tablist does not scroll horizontally');
    assert.equal(tabInfo.plusVisible, true, 'the + stays visible');
    assert.ok(tabInfo.pageScroll <= tabInfo.innerWidth, 'the shell never scrolls horizontally');

    // Overflow still lists every open tab and activates one.
    await page.locator('.nf-tab-actions [aria-label="All open tabs"]').click();
    await page.waitForSelector('.nf-menu');
    const titles = await page.evaluate(() =>
      window.__noteforestTest.state().tabs.map((tab) => tab.title),
    );
    const menuText = await page.locator('.nf-menu').innerText();
    for (const title of new Set(titles)) {
      assert.ok(menuText.includes(title), `overflow lists ${title}`);
    }
    await page.keyboard.press('Escape');
    await page.waitForSelector('.nf-menu', { state: 'detached' });

    // Active Library and Topics rows use a 1 px accent ring, not a left stripe.
    await h.setWindowSize(1440, 900);
    await page.waitForFunction(() => window.innerWidth > 1300, undefined, { timeout: 5000 });
    // The created tabs are drafts and have no library row; activate the seeded
    // document so the Library row assertion has a real package.
    await page.locator('.nf-tab').first().click();
    await page.waitForSelector('.nf-library-row[data-active="true"]');
    const libraryShadow = await css('.nf-library-row[data-active="true"]', 'box-shadow');
    assert.match(libraryShadow, /0px 0px 0px 1px inset/);
    assert.doesNotMatch(libraryShadow, /2px 0px 0px 0px inset/);
    const firstCard = h.activeEditor().locator('[data-block-card]').first();
    await firstCard.click();
    await ui.showOutline();
    await page.waitForSelector('.nf-tree-item[data-selected] .nf-tree-row');
    const topicShadow = await css('.nf-tree-item[data-selected] .nf-tree-row', 'box-shadow');
    assert.match(topicShadow, /0px 0px 0px 1px inset/);
    assert.doesNotMatch(topicShadow, /2px 0px 0px 0px inset/);

    // The Settings nav uses the same ring. ⌘, lands on General.
    await page.keyboard.press('Meta+,');
    await page.waitForSelector('[data-settings-dialog="true"]');
    const navShadow = await css('[data-settings-nav="general"]', 'box-shadow');
    assert.match(navShadow, /0px 0px 0px 1px inset/);
    await closeSettings();
  });

  it('keeps SelectionToolbar icons on the 14 px chrome weight with 26 px targets', async () => {
    await launch('batch-a-selection-toolbar');
    await seedPerformance();
    const prose = page
      .locator('.nf-editor[data-active="true"] [data-block-card] .nf-block-prose p')
      .first();
    await prose.click({ position: { x: 2, y: 6 } });
    // The click activates a static block; its TipTap editor mounts on the next
    // paint. The static click coordinates do not map into the new editor DOM, so
    // place the caret at the start of the live paragraph before extending it.
    const liveProse = page.locator('.nf-single-block-prosemirror p').first();
    await liveProse.waitFor();
    await liveProse.click({ position: { x: 2, y: 6 } });
    await page.keyboard.press('Home');
    await page.keyboard.down('Shift');
    for (let index = 0; index < 6; index += 1) await page.keyboard.press('ArrowRight');
    await page.keyboard.up('Shift');
    await page
      .locator('[data-testid="selection-toolbar"] [data-action="branch-from-selection"]')
      .waitFor({ state: 'visible', timeout: 10000 });

    const bubble = await page.evaluate(() => {
      const toolbar = document.querySelector('[data-testid="selection-toolbar"]');
      const style = getComputedStyle(toolbar);
      const icons = [...toolbar.querySelectorAll('.nf-bubble-button svg')].map((svg) => {
        const box = svg.getBoundingClientRect();
        const button = svg.closest('button').getBoundingClientRect();
        return {
          width: box.width,
          height: box.height,
          strokeWidth: getComputedStyle(svg).strokeWidth,
          targetWidth: button.width,
          targetHeight: button.height,
        };
      });
      return {
        background: style.backgroundColor,
        borderColor: style.borderTopColor,
        icons,
      };
    });
    assert.equal(bubble.icons.length, 6, 'six bubble actions keep their icons');
    for (const icon of bubble.icons) {
      assert.equal(icon.width, 14, 'SelectionToolbar icons are 14 px wide');
      assert.equal(icon.height, 14, 'SelectionToolbar icons are 14 px high');
      assert.equal(icon.strokeWidth, '1.5px', 'SelectionToolbar icons use the 1.5 stroke');
      assert.equal(icon.targetWidth, 26, 'the button target stays 26 px wide');
      assert.equal(icon.targetHeight, 26, 'the button target stays 26 px high');
    }
    assert.equal(bubble.background, 'rgb(38, 42, 48)', 'the bubble keeps surface-3');
    assert.equal(bubble.borderColor, 'rgb(46, 50, 56)', 'the bubble keeps its border');
    await page.screenshot({
      path: join(screenshotDir, 'selection-toolbar-14px.png'),
    });
    // Leave no selection behind for the next launch in this process.
    await page.keyboard.press('Escape');
  });

  it('shows the instant-save Settings shell with only real pages and a read-only document', async () => {
    const env = ui.isolated('batch-a-settings');
    await launch('batch-a-settings', env);
    await openSettings();

    assert.equal(
      await page.locator('.nf-settings').evaluate(
        (element) => element.closest('[role="dialog"]') !== null,
      ),
      true,
      'the Settings surface is a labelled modal dialog',
    );
    const navLabels = await page.locator('.nf-settings-nav-item').allInnerTexts();
    assert.deepEqual(navLabels, [
      'General',
      'Appearance',
      'Continuous',
      'Page',
      'Editor',
      'Export',
      'Data & About',
    ]);
    // Continuous is global: it moved from Document to App; Page is the only
    // Document item.
    const navGroups = await page.evaluate(() =>
      [...document.querySelectorAll('.nf-settings-nav-group')].map((group) => ({
        label: group.querySelector('.nf-settings-nav-label')?.textContent?.trim() ?? '',
        items: [...group.querySelectorAll('.nf-settings-nav-item')].map(
          (item) => item.textContent?.trim() ?? '',
        ),
      })),
    );
    assert.deepEqual(navGroups, [
      { label: 'App', items: ['General', 'Appearance', 'Continuous'] },
      { label: 'Document', items: ['Page'] },
      { label: 'Workflow', items: ['Editor', 'Export'] },
      { label: 'Data', items: ['Data & About'] },
    ]);
    // ⌘, lands on General. Arrow navigation is a real page switch and moves
    // focus with it (the nav steps from the active page).
    assert.equal(
      await page.locator('[data-settings-nav="general"]').getAttribute('aria-current'),
      'page',
    );
    await page.locator('[data-settings-nav="general"]').focus();
    await page.keyboard.press('ArrowDown');
    await page.waitForFunction(
      () => document.activeElement?.id === 'nf-settings-nav-appearance',
      undefined,
      { timeout: 5000 },
    );
    assert.equal(
      await page.locator('[data-settings-nav="appearance"]').getAttribute('aria-current'),
      'page',
    );
    await page.locator('[data-settings-nav="page"]').click();
    assert.doesNotMatch(await page.locator('.nf-settings').innerText(), /coming soon/i);
    assert.equal(await page.locator('[data-page-density-apply]').count(), 0);
    assert.equal(await page.locator('[data-page-density-cancel]').count(), 0);
    assert.equal(await page.locator('[data-settings-dirty]').count(), 0);
    assert.equal(await page.locator('[data-settings-dirty-dot]').count(), 0);
    assert.equal(
      await page.locator('[data-page-scope-option="document"]').isDisabled(),
      true,
    );
    assert.equal(
      await page.locator('[data-page-scope-option="document"]').getAttribute('title'),
      'Open a note to override Page settings.',
      'the disabled document scope explains why in one line',
    );
    assert.equal(await page.locator('[data-page-density-slider]').isEnabled(), true);
    // Continuous is now a global page: it works with no document open and has
    // no per-document zoom control.
    await page.locator('[data-settings-nav="continuous"]').click();
    assert.equal(await page.locator('[data-continuous-no-document]').count(), 0);
    assert.equal(await page.locator('[data-continuous-zoom-slider]').count(), 0);
    assert.equal(await page.locator('[data-continuous-slider="chapterGap"]').isEnabled(), true);
    assert.equal(await page.locator('[data-continuous-preview="true"]').count(), 1);
    await page.locator('[data-settings-nav="page"]').click();
    await page.screenshot({ path: join(screenshotDir, 'settings-no-document.png') });

    // Export page: a real global default folder, a real action, and no fake
    // Advanced controls.
    await page.locator('[data-settings-nav="export"]').click();
    await page.waitForSelector('[data-settings-export-folder]');
    assert.equal(await page.locator('[data-settings-export-now]').isEnabled(), true);
    assert.equal((await page.locator('[data-settings-export-folder]').innerText()).trim(), 'Documents');
    assert.equal(await page.locator('[data-settings-export-choose]').count(), 1);
    assert.equal(await page.locator('[data-settings-export-reset]').isDisabled(), true);
    assert.equal(
      (await page.locator('[data-settings-export-filename]').innerText()).trim(),
      'Untitled.pdf',
    );
    assert.equal(await page.locator('[data-settings-defaults]').count(), 0);
    assert.doesNotMatch(
      await page.locator('.nf-settings-pane').innerText(),
      /do not exist yet|metadata|tagged|page range|coming soon/i,
    );

    // Editor page: a real shortcut list, no fake toggles.
    await page.locator('[data-settings-nav="editor"]').click();
    assert.ok((await page.locator('.nf-shortcut-row').count()) >= 10);
    assert.doesNotMatch(await page.locator('.nf-settings-pane').innerText(), /single-key/i);

    // Data & About has real paths/status/version and a reveal action.
    await page.locator('[data-settings-nav="data"]').click();
    assert.ok((await page.locator('[data-settings-library-path]').innerText()).includes(env.NOTEFOREST_LIBRARY));
    assert.ok((await page.locator('[data-settings-app-data-path]').innerText()).includes(env.NOTEFOREST_APP_SUPPORT));
    assert.match(
      await page.locator('[data-settings-file-status]').innerText(),
      /^(OK|Defaults)/,
    );
    assert.equal(await page.locator('[data-settings-schema-version]').innerText(), '5');
    assert.ok((await page.locator('[data-settings-version]').innerText()).length > 0);
    assert.equal(await page.locator('[data-settings-reveal-library]').count(), 1);
    assert.equal(await page.locator('[data-settings-reveal-app-data]').count(), 1);
    await page.screenshot({ path: join(screenshotDir, 'settings-data.png') });
    await closeSettings();
    await h.quit();

    // Read-only: personal Page overrides are allowed; content is never mutated.
    const readOnlyEnv = ui.isolated('batch-a-readonly');
    const packagePath = await writePagePackage(
      readOnlyEnv.NOTEFOREST_LIBRARY,
      'readonly-settings',
      pageDocument({
        id: 'batch-a-readonly',
        title: 'Read-only settings',
        chapterTitle: 'Read only',
        blocks: [textBlock('intro', 'Intro', 'Read-only content for personal settings.')],
      }),
    );
    const lockDir = join(readOnlyEnv.NOTEFOREST_APP_SUPPORT, 'locks');
    await mkdir(lockDir, { recursive: true });
    const lockPath = join(
      lockDir,
      `${createHash('sha256').update(resolve(packagePath)).digest('hex')}.lock`,
    );
    const now = new Date().toISOString();
    await writeFile(
      lockPath,
      JSON.stringify({
        version: 1,
        documentPath: resolve(packagePath),
        pid: process.pid,
        host: (await import('node:os')).hostname(),
        sessionId: 'batch-a-test',
        token: 'batch-a-test-token',
        acquiredAt: now,
        heartbeatAt: now,
      }),
      'utf8',
    );
    await launch('batch-a-readonly', readOnlyEnv);
    const opened = await page.evaluate(
      (path) => window.__noteforestTest.openPath(path),
      packagePath,
    );
    assert.equal(opened, true);
    await page.waitForFunction(
      (path) => {
        const state = window.__noteforestTest.state();
        const runtime = state.runtimes.find((item) => item.packagePath === path);
        return runtime?.status === 'read-only';
      },
      packagePath,
      { timeout: 10000 },
    );
    const documentHash = createHash('sha256')
      .update(await readFile(join(packagePath, 'document.json')))
      .digest('hex');
    await openSettings();
    await page.locator('[data-settings-nav="page"]').click();
    assert.equal(
      await page.locator('[data-page-scope-option="document"]').isDisabled(),
      false,
      'a read-only document may carry a personal page override',
    );
    await page.locator('[data-page-scope-option="document"]').click();
    await page.locator('[data-page-density-slider]').focus();
    await page.locator('[data-page-density-slider]').press('ArrowLeft');
    await page.waitForFunction(
      (path) => {
        const state = window.__noteforestTest.settings();
        return (
          Math.round((state.pageOverrides[path]?.theme?.density ?? 0) * 100) === 95 &&
          state.saveState.status === 'saved'
        );
      },
      packagePath,
      { timeout: 15000 },
    );
    await closeSettings();
    const durable = JSON.parse(
      await readFile(join(readOnlyEnv.NOTEFOREST_APP_SUPPORT, 'document-settings.json'), 'utf8'),
    );
    assert.equal(durable.entries.length, 1);
    assert.equal(durable.entries[0].page.theme.density, 0.95);
    const afterHash = createHash('sha256')
      .update(await readFile(join(packagePath, 'document.json')))
      .digest('hex');
    assert.equal(afterHash, documentHash, 'the read-only document content was not modified');
  });

  it('commits an open Page Edit before a Page density write', async () => {
    const env = ui.isolated('batch-a-page-edit-settings');
    const packagePath = await writePagePackage(
      env.NOTEFOREST_LIBRARY,
      'page-edit-settings',
      pageDocument({
        id: 'batch-a-page-edit-settings',
        title: 'Page edit settings',
        chapterTitle: 'Chapter',
        blocks: [textBlock('intro', 'Intro', 'Original page text.')],
      }),
    );
    await launch('batch-a-page-edit-settings', env);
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
    await page.waitForSelector('.nf-editor[data-active="true"] [data-block-card]');

    await page.keyboard.press('Meta+3');
    await page.waitForFunction(
      () => document.querySelector('.nf-editor[data-active="true"] .nf-page-view')?.getAttribute('data-ready') === 'true',
      undefined,
      { timeout: 30000 },
    );
    await ui.ensureInteractionMode('edit');
    const fragment = page.locator('.nf-editor[data-active="true"] .nf-page-fragment').first();
    await fragment.dblclick();
    const overlay = page.locator('[data-page-edit-overlay]');
    await overlay.waitFor({ timeout: 5000 });
    await page.waitForFunction(
      () => document.activeElement?.closest('[data-page-edit-overlay]') !== null,
      undefined,
      { timeout: 5000 },
    );
    await page.keyboard.type(' EDITED');

    // The density write must commit the overlay first. Settings opens on
    // General; the density lens lives on the Page page.
    await openSettings();
    await page.locator('[data-settings-nav="page"]').click();
    const slider = page.locator('[data-page-density-slider]');
    await slider.focus();
    await slider.press('ArrowLeft');
    await page.waitForFunction(
      () =>
        Math.round(window.__noteforestTest.settings().app.page.theme.density * 100) === 95 &&
        window.__noteforestTest.settings().saveState.status === 'saved',
      undefined,
      { timeout: 15000 },
    );
    await page.waitForSelector('[data-page-edit-overlay]', { state: 'detached', timeout: 10000 });
    await closeSettings();
    const structure = await page.evaluate(() => window.__noteforestTest.structure());
    assert.match(JSON.stringify(structure.blocks.intro.content), /EDITED/);
  });

  it('navigates the palette by keyboard, groups/search/empty state, and read-mode reasons', async () => {
    await launch('batch-a-palette');
    await ui.seedDemo();

    await openPaletteFromButton();
    const groups = await page.locator('[data-palette-group]').evaluateAll((elements) => [
      ...new Set(elements.map((element) => element.getAttribute('data-palette-group'))),
    ]);
    assert.deepEqual(groups, ['Commands', 'Documents', 'Blocks']);
    // Documents show chapter counts; blocks show their chapter.
    const docRow = page.locator('[data-palette-group="Documents"]').first();
    assert.match(await docRow.innerText(), /chapters?/);
    const blockRow = page.locator('[data-palette-group="Blocks"]').first();
    assert.ok((await blockRow.locator('.nf-palette-hint').innerText()).trim().length > 0);

    // Search matches labels/titles only, never block content.
    const paletteLabels = (await page.locator('.nf-palette-label').allInnerTexts()).map((label) =>
      label.toLowerCase(),
    );
    const contentWord = await page.evaluate((labels) => {
      const structure = window.__noteforestTest.structure();
      const words = new Set();
      const walk = (node) => {
        if (node.type === 'text' && typeof node.text === 'string') {
          for (const word of node.text.match(/[A-Za-z]{9,}/g) ?? []) words.add(word.toLowerCase());
        }
        for (const child of node.children ?? []) walk(child);
      };
      for (const block of Object.values(structure.blocks)) walk(block.content);
      return (
        [...words].find((word) => !labels.some((label) => label.includes(word))) ?? null
      );
    }, paletteLabels);
    if (contentWord !== null) {
      await page.locator('.nf-palette-input').fill(contentWord);
      await page.waitForSelector('[data-palette-empty="true"]');
      assert.match(await page.locator('[data-palette-empty]').innerText(), /No commands or documents match/);
    }
    await page.locator('.nf-palette-input').fill('zzzzz');
    await page.waitForSelector('[data-palette-empty="true"]');
    // The dead "Command palette" entry is gone: no row and the empty state.
    await page.locator('.nf-palette-input').fill('Command palette');
    await page.waitForSelector('[data-palette-empty="true"]');
    await page.screenshot({ path: join(screenshotDir, 'palette-empty.png') });
    // C+D evidence: the palette is unchanged by the copy batch.
    await page.screenshot({ path: join(artifactsPath('copy-cd'), 'palette.png') });

    // Arrow + Enter opens the selected command; Esc restores focus.
    await page.locator('.nf-palette-input').fill('Settings');
    await page.waitForFunction(
      () => document.querySelectorAll('.nf-palette-item').length === 1,
      undefined,
      { timeout: 5000 },
    );
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-settings-dialog="true"]');
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-settings-dialog="true"]', { state: 'detached' });

    // Palette focus restore and ⌘K toggle are independent of the Settings call.
    await page.locator('.nf-palette-button').focus();
    await page.keyboard.press('Meta+k');
    await page.waitForSelector('.nf-palette');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.nf-palette', { state: 'detached' });
    await page.waitForFunction(
      () => document.activeElement?.classList.contains('nf-palette-button') === true,
      undefined,
      { timeout: 5000 },
    );
    // Click opens; ⌘K closes. (A rapid second Meta+K would be the intentional
    // 120 ms same-command dedupe, so the click path separates the two commands.)
    await page.locator('.nf-palette-button').click();
    await page.waitForSelector('.nf-palette');
    await page.keyboard.press('Meta+k');
    await page.waitForSelector('.nf-palette', { state: 'detached' });

    // Read mode leaves mutating commands visible with a reason, skipped by Enter.
    await page.keyboard.press('Meta+e');
    await page.waitForFunction(
      () => document.querySelector('.nf-editor[data-active="true"]')?.getAttribute('data-interaction-mode') === 'read',
      undefined,
      { timeout: 10000 },
    );
    await page.locator('.nf-palette-button').click();
    await page.waitForSelector('.nf-palette');
    await page.locator('.nf-palette-input').fill('New chapter');
    const chapterRow = paletteItem('New chapter');
    await chapterRow.waitFor({ state: 'visible' });
    assert.equal(await chapterRow.getAttribute('aria-disabled'), 'true');
    assert.match(await chapterRow.innerText(), /Read mode/);
    const chaptersBefore = await page.evaluate(() => window.__noteforestTest.structure().chapters.length);
    await page.keyboard.press('Enter');
    await page.waitForSelector('.nf-palette');
    assert.equal(
      await page.evaluate(() => window.__noteforestTest.structure().chapters.length),
      chaptersBefore,
      'Enter on a disabled row changes nothing',
    );
    await page.screenshot({ path: join(screenshotDir, 'palette-read-mode.png') });
    await page.locator('.nf-palette-input').focus();
    await page.keyboard.press('Escape');
    await page.waitForSelector('.nf-palette', { state: 'detached' });
    await page.keyboard.press('Meta+e');
    await page.waitForFunction(
      () => document.querySelector('.nf-editor[data-active="true"]')?.getAttribute('data-interaction-mode') === 'edit',
      undefined,
      { timeout: 10000 },
    );
  });
});
}

{
// --- ui-batch-v.test.mjs ---
const tempRoot = artifactsPath('ui-batch-v-temp');
const screenshotDir = artifactsPath('ui-batch-v');
const ui = createUiSession({ tempRoot });
const h = ui.harness;
let page;

async function launch(name) {
  page = await ui.launch({ ...ui.isolated(name), NOTEFOREST_E2E_HIDDEN: '1' });
  await h.setWindowSize(1440, 900);
}

async function box(selector) {
  return page.locator(selector).first().evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
    };
  });
}

async function css(selector, property) {
  return page.locator(selector).first().evaluate((element, name) => {
    return getComputedStyle(element).getPropertyValue(name);
  }, property);
}

async function openSettings() {
  await page.waitForSelector('[data-settings-dialog="true"]', { state: 'detached' });
  await page.keyboard.press('Meta+,');
  await page.waitForSelector('[data-settings-dialog="true"]');
}

async function closeSettings() {
  await page.getByRole('button', { name: 'Done' }).click();
  await page.waitForSelector('[data-settings-dialog="true"]', { state: 'detached' });
}

async function showSettingsPage(id) {
  await page.locator(`[data-settings-nav="${id}"]`).click();
  await page.locator('.nf-settings-page-title').first().waitFor();
}

async function settingsGeometry() {
  return page.evaluate(() => {
    const rect = (selector) => {
      const element = document.querySelector(selector);
      if (element === null) return null;
      const box = element.getBoundingClientRect();
      return {
        left: box.left,
        right: box.right,
        top: box.top,
        bottom: box.bottom,
        width: box.width,
        height: box.height,
      };
    };
    const rails = document.querySelectorAll(
      '[data-page-preview="true"], [data-continuous-preview="true"], [data-appearance-preview="true"]',
    );
    const rail =
      [...rails].find(
        (element) =>
          element.getClientRects().length > 0 && getComputedStyle(element).display !== 'none',
      ) ?? null;
    return {
      modal: rect('[data-settings-dialog="true"]'),
      dialog: rect('.nf-settings'),
      head: rect('.nf-settings-head'),
      body: rect('.nf-settings-body'),
      nav: rect('.nf-settings-nav'),
      pane: rect('.nf-settings-pane'),
      foot: rect('.nf-settings-foot'),
      rail: rail === null ? null : rect(`.nf-settings-preview`),
      railVisible: rail !== null,
      innerHeight: window.innerHeight,
      footVisible: (() => {
        const element = document.querySelector('.nf-settings-foot');
        if (element === null) return false;
        const box = element.getBoundingClientRect();
        return box.bottom <= window.innerHeight + 0.5 && box.top >= 0;
      })(),
      paneOverflow: getComputedStyle(document.querySelector('.nf-settings-pane')).overflowY,
    };
  });
}

describe('Batch V visual refinement', () => {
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

  it('keeps one fixed Settings width and height for every page and one shared preview rail', async () => {
    await launch('batch-v-settings');
    await ui.seedDemo();
    await openSettings();

    const measurements = [];
    for (const id of ['page', 'general', 'continuous', 'appearance', 'page']) {
      await showSettingsPage(id);
      if (id === 'page') {
        await page.waitForSelector(
          '[data-page-preview="true"][data-page-preview-state="ready"]',
          { timeout: 15000 },
        );
      }
      measurements.push({ id, ...(await settingsGeometry()) });
      if (id === 'page') {
        await page.screenshot({
          path: join(screenshotDir, 'settings-page.png'),
        });
      } else {
        await page.screenshot({
          path: join(screenshotDir, `settings-${id}.png`),
        });
      }
    }

    const previewPages = new Set(['page', 'continuous', 'appearance']);
    for (const entry of measurements) {
      assert.equal(
        Math.round(entry.modal.width),
        1180,
        `${entry.id}: one 1180 px desktop Settings width`,
      );
      const expectedHeight = Math.min(820, entry.innerHeight - 132);
      assert.ok(
        Math.abs(entry.modal.height - expectedHeight) <= 0.5,
        `${entry.id}: the Settings height is min(820, 100vh - 132) (${entry.modal.height} vs ${expectedHeight})`,
      );
      assert.ok(
        Math.abs(entry.dialog.height - (entry.modal.height - 2)) <= 0.5,
        `${entry.id}: the dialog follows the modal height (one height literal)`,
      );
      assert.equal(
        Math.round(entry.pane.width),
        536,
        `${entry.id}: one content column width`,
      );
      assert.equal(
        entry.modal.top,
        108,
        `${entry.id}: the overlay stays top-anchored at the 108 px offset`,
      );
      assert.equal(entry.footVisible, true, `${entry.id}: the footer is always reachable`);
      assert.equal(entry.paneOverflow, 'auto', `${entry.id}: only the page body scrolls`);
      for (const fixed of ['head', 'nav', 'foot']) {
        assert.equal(
          Math.round(entry[fixed].height),
          Math.round(measurements[0][fixed].height),
          `${entry.id}: the ${fixed} keeps its fixed height`,
        );
      }
      assert.equal(
        entry.railVisible,
        previewPages.has(entry.id),
        `${entry.id}: the shared rail exists exactly on the preview pages`,
      );
      if (entry.railVisible) {
        const expectedRail = Math.min(
          400,
          Math.max(320, entry.body.width * 0.34),
        );
        assert.ok(
          Math.abs(entry.rail.width - expectedRail) <= 0.5,
          `${entry.id}: the rail is clamp(320, 34%, 400) (${entry.rail.width} vs ${expectedRail})`,
        );
      }
    }

    // Switching pages never changes the modal width or height.
    for (const entry of measurements) {
      assert.equal(Math.round(entry.modal.width), Math.round(measurements[0].modal.width));
      assert.ok(Math.abs(entry.modal.height - measurements[0].modal.height) <= 0.5);
    }

    const general = measurements.find((entry) => entry.id === 'general');
    const pageEntry = measurements.find((entry) => entry.id === 'page');
    const continuousEntry = measurements.find((entry) => entry.id === 'continuous');
    const appearanceEntry = measurements.find((entry) => entry.id === 'appearance');
    assert.ok(
      general !== undefined &&
        pageEntry !== undefined &&
        continuousEntry !== undefined &&
        appearanceEntry !== undefined,
    );
    assert.equal(
      Math.round(general.pane.width),
      Math.round(pageEntry.pane.width),
      'General and Page use the same content width',
    );

    // Non-preview pages center the content column instead of leaving an empty
    // third column: the free space on both sides of the pane is equal.
    const generalFreeLeft = general.pane.left - general.nav.right;
    const generalFreeRight = general.body.right - general.pane.right;
    assert.ok(
      Math.abs(generalFreeLeft - generalFreeRight) <= 1,
      `General content is centered (${generalFreeLeft} vs ${generalFreeRight})`,
    );

    // The shared rail sits directly after the page section and ends at the
    // body edge; Page, Continuous, and Appearance use the same width.
    for (const entry of [pageEntry, continuousEntry, appearanceEntry]) {
      assert.ok(entry.rail !== null);
      assert.ok(
        Math.abs(entry.rail.right - entry.body.right) <= 1,
        `${entry.id}: the rail fills the right side of the body`,
      );
      assert.ok(Math.abs(entry.rail.height - entry.body.height) <= 0.5);
    }
    assert.ok(
      Math.abs(pageEntry.rail.width - continuousEntry.rail.width) <= 0.5 &&
        Math.abs(pageEntry.rail.width - appearanceEntry.rail.width) <= 0.5,
      'one rail width for Page, Continuous, and Appearance',
    );

    // Above 920 px the preview is a viewport rule only; every page shares the
    // same narrow width once the viewport shrinks. The real window has a
    // 960 px minimum, so drive the layout viewport directly here.
    await page.setViewportSize({ width: 900, height: 800 });
    await page.waitForFunction(() => window.innerWidth <= 920, undefined, { timeout: 5000 });
    for (const id of ['page', 'continuous', 'appearance']) {
      await showSettingsPage(id);
      const narrowPreview = await settingsGeometry();
      assert.equal(narrowPreview.railVisible, false, `${id}: the rail hides under 920 px`);
    }
    await showSettingsPage('page');
    const narrowPage = await settingsGeometry();
    await showSettingsPage('general');
    const narrowGeneral = await settingsGeometry();
    assert.equal(
      Math.round(narrowGeneral.modal.width),
      Math.round(narrowPage.modal.width),
      'the viewport, not the active page, sets the narrow width',
    );
    assert.ok(narrowGeneral.modal.width <= 840, 'the narrow Settings width is bounded');
    assert.equal(narrowPage.footVisible, true, 'the narrow footer is reachable');

    await showSettingsPage('page');
    await closeSettings();
  });

  it('keeps one 320 px Settings control geometry and a symmetric 10 px card inset', async () => {
    await launch('batch-v-controls');
    await ui.seedDemo();
    await openSettings();

    async function controlGeometry() {
      return page.evaluate(() => {
        const rect = (element) => {
          const box = element.getBoundingClientRect();
          return {
            left: box.left,
            right: box.right,
            top: box.top,
            bottom: box.bottom,
            width: box.width,
            height: box.height,
          };
        };
        const groups = [...document.querySelectorAll('.nf-settings-pane .nf-segmented')].map(
          (group) => {
            const items = [...group.querySelectorAll('.nf-segmented-item')];
            return {
              ...rect(group),
              labels: items.map((item) => item.textContent?.trim() ?? ''),
              itemWidths: items.map((item) => item.getBoundingClientRect().width),
              clipped: items
                .filter((item) => item.scrollWidth > item.clientWidth + 0.5)
                .map((item) => item.textContent?.trim() ?? ''),
            };
          },
        );
        const selects = [...document.querySelectorAll('.nf-settings-pane .nf-select')].map(
          (select) => {
            const wrap = select.closest('.nf-select-wrap');
            const chevron = wrap?.querySelector('.nf-select-chevron');
            const selectBox = rect(select);
            const chevronBox = chevron === null || chevron === undefined ? null : rect(chevron);
            return {
              ...selectBox,
              appearance: getComputedStyle(select).appearance,
              paddingRight: getComputedStyle(select).paddingRight,
              chevron: chevronBox,
              chevronInside:
                chevronBox !== null &&
                chevronBox.right <= selectBox.right &&
                chevronBox.left >= selectBox.left &&
                chevronBox.top >= selectBox.top &&
                chevronBox.bottom <= selectBox.bottom,
            };
          },
        );
        return { groups, selects };
      });
    }

    // Page exposes the widest label set (None / Document title / Chapter title).
    await showSettingsPage('page');
    await page.waitForSelector('[data-page-setup-section="true"]');
    const pageControls = await controlGeometry();
    assert.ok(pageControls.groups.length >= 5, 'Page has several segmented groups');
    for (const group of pageControls.groups) {
      assert.ok(Math.abs(group.width - 320) <= 0.5, `segmented group width 320 (${group.width})`);
      assert.equal(group.height, 28, 'segmented group height 28');
      const first = group.itemWidths[0];
      assert.ok(
        group.itemWidths.every((width) => Math.abs(width - first) <= 0.5),
        `equal-width segments (${group.labels.join(' / ')}: ${group.itemWidths.join(', ')})`,
      );
      assert.deepEqual(group.clipped, [], `no clipped segment label (${group.labels.join(' / ')})`);
    }
    await page.screenshot({ path: join(screenshotDir, 'settings-page-controls-100.png') });

    // The brief's worst case is 115% even though the shipped max step is 110.
    await page.evaluate(() => document.documentElement.style.setProperty('--ui-scale', '1.15'));
    const pageControls115 = await controlGeometry();
    for (const group of pageControls115.groups) {
      assert.ok(Math.abs(group.width - 320) <= 0.5, '320 px survives UI scale 115');
      assert.deepEqual(
        group.clipped,
        [],
        `no clipped segment label at 115% (${group.labels.join(' / ')})`,
      );
    }
    await page.screenshot({ path: join(screenshotDir, 'settings-page-controls-115.png') });
    await page.evaluate(() => document.documentElement.style.removeProperty('--ui-scale'));

    await showSettingsPage('appearance');
    const appearanceControls = await controlGeometry();
    // UI font, code font, and code theme (B2) share the one select geometry.
    assert.equal(appearanceControls.selects.length, 3, 'UI font, code font, and code theme selects');
    for (const select of appearanceControls.selects) {
      assert.ok(Math.abs(select.width - 320) <= 0.5, `select width 320 (${select.width})`);
      assert.equal(select.height, 28, 'select height 28');
      assert.equal(select.appearance, 'none', 'native arrow suppressed');
      assert.equal(select.paddingRight, '30px');
      assert.equal(select.chevronInside, true, 'the chevron sits fully inside the select');
      assert.ok(
        select.chevron !== null && Math.abs(select.right - select.chevron.right - 9) <= 0.5,
        'the chevron is 9 px from the select right edge',
      );
      assert.equal(select.chevron.width, 14);
    }
    await page.screenshot({ path: join(screenshotDir, 'settings-typography-100.png') });
    await page.evaluate(() => document.documentElement.style.setProperty('--ui-scale', '1.15'));
    await page.screenshot({ path: join(screenshotDir, 'settings-typography-115.png') });
    await page.evaluate(() => document.documentElement.style.removeProperty('--ui-scale'));
    await closeSettings();

    // Continuous: the React node-view wrapper reset gives both a top-level and
    // a child card the same 10 px content inset at top and bottom.
    const insets = await page.evaluate(() => {
      const cards = [...document.querySelectorAll('.nf-editor[data-active="true"] [data-block-card]')];
      const measure = (card) => {
        const prose = card.querySelector('.nf-block-prose');
        const firstWrapper = prose?.firstElementChild;
        const lastWrapper = prose?.lastElementChild;
        const first = firstWrapper?.firstElementChild ?? firstWrapper;
        const last = lastWrapper?.lastElementChild ?? lastWrapper;
        if (first === null || first === undefined || last === null || last === undefined) {
          return null;
        }
        const cardBox = card.getBoundingClientRect();
        const firstBox = first.getBoundingClientRect();
        const lastBox = last.getBoundingClientRect();
        return {
          top: firstBox.top - cardBox.top,
          bottom: cardBox.bottom - lastBox.bottom,
          firstTag: first.tagName,
          lastTag: last.tagName,
          paddingTop: getComputedStyle(card).paddingTop,
          paddingBottom: getComputedStyle(card).paddingBottom,
        };
      };
      const topLevel = cards.find((card) => card.getAttribute('data-top-level') === 'true');
      const child = cards.find((card) => card.getAttribute('data-top-level') === 'false');
      return {
        topLevel: topLevel === undefined ? null : measure(topLevel),
        child: child === undefined ? null : measure(child),
      };
    });
    assert.ok(insets.topLevel !== null && insets.child !== null);
    for (const [name, value] of Object.entries(insets)) {
      assert.ok(value !== null);
      assert.ok(
        Math.abs(value.top - 10) <= 0.75,
        `${name}: first content sits at the 10 px top inset (${value.top})`,
      );
      assert.ok(
        Math.abs(value.bottom - 10) <= 0.75,
        `${name}: last content ends at the 10 px bottom inset (${value.bottom})`,
      );
      assert.equal(value.paddingTop, '10px');
      assert.equal(value.paddingBottom, '10px');
    }
    await page.screenshot({ path: join(screenshotDir, 'card-inset-top-level-child.png') });
  });

  it('uses the app toast surface, typography, and stroke icons', async () => {
    await launch('batch-v-toast');
    await ui.seedDemo();

    const showToast = async (type, title, description) => {
      await page.evaluate(
        ({ type: toastType, title: toastTitle, description: toastDescription }) => {
          window.__noteforestTest.showToast(toastType, toastTitle, toastDescription);
        },
        { type, title, description },
      );
      const selector = `[data-sonner-toast][data-type="${type}"][data-front="true"]`;
      await page.waitForSelector(`${selector}[data-mounted="true"][data-visible="true"]`);
      await page.waitForFunction(
        (target) => {
          const element = document.querySelector(target);
          return element !== null && getComputedStyle(element).opacity === '1';
        },
        selector,
      );
    };

    await showToast('success', 'Saved', 'The document was saved.');
    const success = await page.evaluate(() => {
      const toast = document.querySelector('[data-sonner-toast][data-type="success"]');
      if (toast === null) return null;
      const style = (element) => (element === null ? null : getComputedStyle(element));
      const title = toast.querySelector('[data-title]');
      const description = toast.querySelector('[data-description]');
      const icon = toast.querySelector('[data-icon]');
      const svg = toast.querySelector('[data-icon] svg');
      const toastStyle = style(toast);
      return {
        width: toast.getBoundingClientRect().width,
        paddingTop: toastStyle.paddingTop,
        paddingLeft: toastStyle.paddingLeft,
        radius: toastStyle.borderRadius,
        background: toastStyle.backgroundColor,
        border: toastStyle.borderTopColor,
        shadow: toastStyle.boxShadow,
        fontFamily: toastStyle.fontFamily,
        titleSize: style(title).fontSize,
        titleWeight: style(title).fontWeight,
        titleLineHeight: style(title).lineHeight,
        titleColor: style(title).color,
        descriptionSize: style(description).fontSize,
        descriptionWeight: style(description).fontWeight,
        descriptionLineHeight: style(description).lineHeight,
        descriptionColor: style(description).color,
        iconWidth: icon === null ? null : icon.getBoundingClientRect().width,
        iconHeight: icon === null ? null : icon.getBoundingClientRect().height,
        iconColor: style(icon).color,
        svgWidth: svg === null ? null : svg.getBoundingClientRect().width,
        svgStrokeWidth: style(svg).strokeWidth,
      };
    });
    assert.ok(success !== null);
    assert.ok(Math.abs(success.width - 340) <= 0.5, `toast width is 340 px (${success.width})`);
    assert.equal(success.paddingTop, '12px');
    assert.equal(success.paddingLeft, '14px');
    assert.equal(success.radius, '8px');
    assert.equal(success.background, 'rgb(38, 42, 48)', 'surface-3 background');
    assert.equal(success.border, 'rgb(46, 50, 56)', 'app border');
    assert.match(success.shadow, /0px 12px 32px/, 'toast shadow token');
    assert.match(success.shadow, /0\.45/, 'toast shadow opacity');
    assert.match(success.fontFamily, /-apple-system|SF Pro Text/, 'app UI font');
    assert.equal(success.titleSize, '12.5px');
    assert.equal(success.titleWeight, '500');
    assert.equal(success.titleLineHeight, '17.5px');
    assert.equal(success.titleColor, 'rgb(231, 232, 234)', 'app text color');
    assert.equal(success.descriptionSize, '11.5px');
    assert.equal(success.descriptionWeight, '400');
    assert.equal(success.descriptionLineHeight, '16.1px');
    assert.equal(success.descriptionColor, 'rgb(166, 171, 178)', 'secondary text');
    assert.equal(success.iconWidth, 16);
    assert.equal(success.iconHeight, 16);
    assert.equal(success.iconColor, 'rgb(143, 191, 159)', 'success icon color');
    assert.equal(success.svgWidth, 16);
    assert.equal(success.svgStrokeWidth, '1.5px');
    await page.screenshot({ path: join(screenshotDir, 'toast-success.png') });

    await showToast('info', 'Read mode', 'Editing is off while you read.');
    const infoColor = await page
      .locator('[data-sonner-toast][data-type="info"] [data-icon]')
      .first()
      .evaluate((element) => getComputedStyle(element).color);
    assert.equal(infoColor, 'rgb(155, 183, 212)', 'info uses the accent');
    await page.screenshot({ path: join(screenshotDir, 'toast-info.png') });

    await showToast('error', 'Could not save', 'The folder is not writable.');
    const errorColor = await page
      .locator('[data-sonner-toast][data-type="error"] [data-icon]')
      .first()
      .evaluate((element) => getComputedStyle(element).color);
    assert.equal(errorColor, 'rgb(217, 139, 139)', 'error uses the danger token');
    await page.screenshot({ path: join(screenshotDir, 'toast-error.png') });

    // Sonner keeps three visible; showing a fourth hides the oldest.
    await showToast('warning', 'Heads up', 'One more toast.');
    await page.waitForFunction(
      () => document.querySelectorAll('[data-sonner-toast]').length === 4,
    );
    const visibility = await page.evaluate(() => ({
      total: document.querySelectorAll('[data-sonner-toast]').length,
      visible: document.querySelectorAll('[data-sonner-toast][data-visible="true"]')
        .length,
      focusedInsideToast:
        document.activeElement?.closest('[data-sonner-toast]') !== null,
    }));
    assert.equal(visibility.total, 4);
    assert.equal(visibility.visible, 3, 'at most three toasts are visible');
    assert.equal(visibility.focusedInsideToast, false, 'a toast never steals focus');
  });

  it('expands tabs when space allows, shrinks inactive tabs first, then windows', async () => {
    await launch('batch-v-tabs');
    // S1 adds the 48 px activity bar to the sidebar card, so the tab strip is
    // 48 px narrower at the same window width. The contract measured here is
    // tab geometry (four 220 px chips fit when space allows), not the default
    // window width, so the scenario gets the space it describes.
    await h.setWindowSize(1600, 900);
    await ui.seedDemo();
    await page.waitForSelector('.nf-tablist');

    const tabCount = async () => page.evaluate(() => window.__noteforestTest.state().tabs.length);
    const addTab = async (expected) => {
      await page.locator('[data-toolbar-new="true"]').click();
      await page.waitForFunction(
        (count) => window.__noteforestTest.state().tabs.length === count,
        expected,
        { timeout: 15000 },
      );
      await h.waitSaved();
    };

    const measure = async () =>
      page.evaluate(() => {
        const tabs = [...document.querySelectorAll('.nf-tab')];
        const active = tabs.find((tab) => tab.getAttribute('data-active') === 'true');
        return {
          widths: tabs.map((tab) => tab.getBoundingClientRect().width),
          activeWidth: active?.getBoundingClientRect().width ?? null,
          activeIndex: tabs.indexOf(active),
        };
      });

    await addTab(2);
    await page.screenshot({ path: join(screenshotDir, 'tabs-2.png') });
    const two = await measure();
    assert.equal(two.widths.length, 2);
    assert.ok(
      two.widths.every((width) => width >= 219.5 && width <= 220.5),
      `all tabs expand to 220 px when space allows (${two.widths.join(', ')})`,
    );

    while ((await tabCount()) < 4) {
      await addTab((await tabCount()) + 1);
    }
    await page.screenshot({ path: join(screenshotDir, 'tabs-4.png') });
    const four = await measure();
    assert.ok(
      four.widths.every((width) => width >= 219.5 && width <= 220.5),
      `four tabs still fit at 220 px (${four.widths.join(', ')})`,
    );

    while ((await tabCount()) < 8) {
      await addTab((await tabCount()) + 1);
    }
    await page.screenshot({ path: join(screenshotDir, 'tabs-8.png') });
    const eight = await measure();
    const inactiveEight = eight.widths.filter((_, index) => index !== eight.activeIndex);
    assert.ok(eight.activeWidth !== null);
    assert.ok(
      eight.activeWidth >= 219.5 && eight.activeWidth <= 220.5,
      `the active tab stays expanded at eight tabs (${eight.activeWidth})`,
    );
    assert.ok(
      inactiveEight.length > 0 &&
        inactiveEight.every((width) => width > 80.5 && width < 219.5),
      `inactive tabs start shrinking before overflow (${inactiveEight.join(', ')})`,
    );
    assert.ok(
      inactiveEight.every((width) => (eight.activeWidth ?? 0) > width),
      'the active tab is wider than every inactive tab',
    );

    while ((await tabCount()) < 14) {
      await addTab((await tabCount()) + 1);
    }
    await h.setWindowSize(1200, 800);
    await page.waitForFunction(
      () => {
        const state = window.__noteforestTest.state();
        return (
          state.tabs.length === 14 &&
          document.querySelectorAll('.nf-tab').length < state.tabs.length
        );
      },
      undefined,
      { timeout: 15000 },
    );
    await page.screenshot({ path: join(screenshotDir, 'tabs-14.png') });

    const stress = await page.evaluate(() => {
      const state = window.__noteforestTest.state();
      const tabs = [...document.querySelectorAll('.nf-tab')];
      const active = tabs.find((tab) => tab.getAttribute('data-active') === 'true');
      const activeBox = active?.getBoundingClientRect() ?? null;
      const list = document.querySelector('.nf-tablist');
      const listBox = list?.getBoundingClientRect() ?? null;
      const plus = document.querySelector('.nf-tab-actions [data-toolbar-new="true"]');
      const last = tabs.at(-1)?.getBoundingClientRect() ?? null;
      const plusBox = plus?.getBoundingClientRect() ?? null;
      return {
        tabCount: state.tabs.length,
        visibleCount: tabs.length,
        activeIndex: tabs.indexOf(active),
        widths: tabs.map((tab) => tab.getBoundingClientRect().width),
        activeWidth: activeBox?.width ?? null,
        activeLeft: activeBox?.left ?? null,
        activeRight: activeBox?.right ?? null,
        listLeft: listBox?.left ?? null,
        listRight: listBox?.right ?? null,
        overflowX: list === null ? null : getComputedStyle(list).overflowX,
        plusVisible: plusBox !== null && plusBox.width > 0,
        plusAfterLast: plusBox !== null && last !== null && plusBox.left >= last.right - 0.5,
        pageScroll: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        closeSizes: tabs.map((tab) => {
          const close = tab.querySelector('.nf-tab-close');
          const icon = tab.querySelector('.nf-tab-close svg');
          return {
            close: close?.getBoundingClientRect().width ?? null,
            closeHeight: close?.getBoundingClientRect().height ?? null,
            icon: icon?.getBoundingClientRect().width ?? null,
          };
        }),
      };
    });

    assert.equal(stress.tabCount, 14);
    assert.ok(stress.visibleCount < 14, 'the overflow window hides tabs beyond the floor');
    assert.ok(stress.activeWidth !== null);
    assert.ok(
      stress.activeWidth >= 169.5 && stress.activeWidth <= 220.5,
      `the active tab stays between 170 and 220 px (${stress.activeWidth})`,
    );
    assert.ok(
      stress.activeLeft !== null &&
        stress.listLeft !== null &&
        stress.activeLeft >= stress.listLeft - 0.5 &&
        stress.activeRight !== null &&
        stress.listRight !== null &&
        stress.activeRight <= stress.listRight + 0.5,
      'the active tab is fully visible in the window',
    );
    const inactive = stress.widths.filter((_, index) => index !== stress.activeIndex);
    assert.ok(
      inactive.length > 0 && inactive.every((width) => width >= 79.5 && width <= 220.5),
      `inactive tabs stay between the 80 px floor and 220 px (${inactive.join(', ')})`,
    );
    assert.ok(
      inactive.every((width) => stress.activeWidth > width),
      'the active tab is wider than every inactive tab',
    );
    assert.ok(
      stress.closeSizes.every(
        (size) => size.close === 20 && size.closeHeight === 20 && size.icon === 12,
      ),
      'tab close controls never shrink',
    );
    assert.equal(stress.overflowX, 'hidden', 'the tablist never scrolls horizontally');
    assert.equal(stress.plusVisible, true, 'the + stays visible');
    assert.equal(stress.plusAfterLast, true, 'the + follows the last visible tab');
    assert.ok(stress.pageScroll <= stress.innerWidth, 'the shell never scrolls horizontally');

    // The overflow menu still lists every open tab.
    await page.locator('.nf-tab-actions [aria-label="All open tabs"]').click();
    await page.waitForSelector('.nf-menu');
    const menuText = await page.locator('.nf-menu').innerText();
    const menuUntitled = menuText
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line === 'Untitled').length;
    assert.ok(
      menuUntitled >= 13,
      `the overflow menu lists the hidden Untitled tabs (${menuUntitled})`,
    );

    // Activate the first tab, which the window hid at 14 tabs.
    await page.getByRole('menuitem', { name: 'Linear algebra', exact: true }).click();
    await page.waitForSelector('.nf-menu', { state: 'detached' });
    await page.waitForFunction(() => {
      const active = document.querySelector('.nf-tab[data-active="true"]');
      return active?.textContent?.includes('Linear algebra') ?? false;
    });
    const afterActivation = await page.evaluate(() => {
      const tab = document.querySelector('.nf-tab[data-active="true"]');
      const list = document.querySelector('.nf-tablist');
      if (tab === null || list === null) return null;
      const tabBox = tab.getBoundingClientRect();
      const listBox = list.getBoundingClientRect();
      return {
        width: tabBox.width,
        left: tabBox.left,
        right: tabBox.right,
        listLeft: listBox.left,
        listRight: listBox.right,
      };
    });
    assert.ok(afterActivation !== null);
    assert.ok(
      afterActivation.left >= afterActivation.listLeft - 0.5 &&
        afterActivation.right <= afterActivation.listRight + 0.5,
      'the newly active tab is always brought into view',
    );
    assert.ok(
      afterActivation.width >= 169.5 && afterActivation.width <= 220.5,
      'the newly active tab expands',
    );
  });

  it('keeps the 24/20/16 px canvas inset and the drag handle fully visible', async () => {
    await launch('batch-v-canvas');
    await ui.seedDemo();
    await page.waitForSelector('.nf-editor[data-active="true"] .nf-chapter-title');

    const measure = async () =>
      page.evaluate(() => {
        const scope = document.querySelector('.nf-editor[data-active="true"]');
        const canvas = scope?.querySelector('.nf-canvas');
        const title = canvas?.querySelector('.nf-chapter-title');
        const card = canvas?.querySelector('[data-block-card]');
        const scroller = scope?.querySelector('.nf-editor-scroll');
        const handle = card?.querySelector('[data-block-actions]');
        if (
          canvas === null ||
          canvas === undefined ||
          title === null ||
          title === undefined ||
          card === null ||
          card === undefined ||
          scroller === null ||
          scroller === undefined ||
          handle === null ||
          handle === undefined
        ) {
          return null;
        }
        const canvasBox = canvas.getBoundingClientRect();
        const scrollerBox = scroller.getBoundingClientRect();
        const handleBox = handle.getBoundingClientRect();
        const noisy =
          document.elementFromPoint(
            handleBox.left + handleBox.width / 2,
            handleBox.top + handleBox.height / 2,
          ) ?? null;
        return {
          paddingLeft: getComputedStyle(canvas).paddingLeft,
          titleMarginLeft: getComputedStyle(title).marginLeft,
          titleInset: title.getBoundingClientRect().left - canvasBox.left,
          cardInset: card.getBoundingClientRect().left - canvasBox.left,
          handleLeft: handleBox.left,
          handleRight: handleBox.right,
          handleWidth: handleBox.width,
          scrollerLeft: scrollerBox.left,
          scrollerRight: scrollerBox.right,
          handleHit: noisy === handle || handle.contains(noisy),
        };
      });

    const assertGutter = (snapshot, expected, label) => {
      assert.ok(snapshot !== null);
      assert.equal(snapshot.paddingLeft, `${expected}px`, label);
      assert.equal(snapshot.titleMarginLeft, '0px');
      assert.ok(
        Math.abs(snapshot.titleInset - expected) <= 0.5,
        `${label}: the chapter title starts at the ${expected} px inset (${snapshot.titleInset})`,
      );
      assert.ok(
        Math.abs(snapshot.cardInset - expected) <= 0.5,
        `${label}: the cards share the same canvas inset (${snapshot.cardInset})`,
      );
      assert.ok(snapshot.handleWidth > 0, `${label}: the drag handle is laid out`);
      assert.ok(
        snapshot.handleLeft >= snapshot.scrollerLeft - 0.5,
        `${label}: the gutter starts inside the visible area (${snapshot.handleLeft} >= ${snapshot.scrollerLeft})`,
      );
      assert.ok(
        snapshot.handleRight <= snapshot.scrollerRight + 0.5,
        `${label}: the gutter ends inside the visible area (${snapshot.handleRight} <= ${snapshot.scrollerRight})`,
      );
      assert.equal(snapshot.handleHit, true, `${label}: the drag handle is clickable`);
    };

    assertGutter(await measure(), 24, 'wide');
    await page.screenshot({ path: join(screenshotDir, 'canvas-chapter-inset.png') });
    // Evidence: hover the first card so the grab handle is at full opacity and
    // sits fully inside the visible canvas edge.
    await page.locator('.nf-editor[data-active="true"] [data-block-card]').first().hover();
    await page.waitForFunction(
      () =>
        Number.parseFloat(
          getComputedStyle(
            document.querySelector('.nf-editor[data-active="true"] .nf-gutter'),
          ).opacity,
        ) === 1,
      undefined,
      { timeout: 5000 },
    );
    await h.screenshot(artifactsPath('chrome', 'canvas-left-edge-gutter-1440x900.png'), {
      width: 1440,
      height: 900,
    });

    // Medium is 20 px, compact 16 px: the gutter plus the handle still fit.
    await h.setWindowSize(1050, 800);
    await page.waitForFunction(() => window.innerWidth <= 1100, undefined, {
      timeout: 5000,
    });
    assertGutter(await measure(), 20, 'medium');

    await page.setViewportSize({ width: 880, height: 800 });
    await page.waitForFunction(() => window.innerWidth <= 900, undefined, {
      timeout: 5000,
    });
    assertGutter(await measure(), 16, 'compact');
  });
});
}

{
// --- ui-dialog-frame.test.mjs ---
const tempRoot = artifactsPath('copy-ab-ui');
const outputRoot = artifactsPath('copy-ab-export');
const screenshotDir = artifactsPath('copy-ab');
const ui = createUiSession({ tempRoot });
const h = ui.harness;
let page;

const A5_PORTRAIT = {
  size: 'A5',
  orientation: 'portrait',
  margins: { top: 12, right: 12, bottom: 12, left: 12 },
};

async function launch(env) {
  page = await ui.launch(env);
  await h.setWindowSize(1440, 900);
}

function dialog() {
  return page.locator('.nf-dialog[data-dialog-frame="true"]');
}

/**
 * The one frame contract. `buttons` is every footer button incl. navigation,
 * in DOM order; `description` is exact when present.
 */
async function assertFrame({
  width,
  title,
  description,
  buttons,
  primary = true,
  focused = null,
}) {
  const frame = dialog();
  await frame.waitFor({ state: 'visible' });
  assert.equal(await frame.count(), 1, 'one frame dialog');
  assert.equal(await frame.locator('h2').count(), 1, 'exactly one h2');
  assert.equal((await frame.locator('h2').innerText()).trim(), title);
  const labelledBy = await frame.getAttribute('aria-labelledby');
  assert.ok(labelledBy !== null && labelledBy.length > 0, 'the title is referenced');
  assert.equal(await frame.locator(`#${labelledBy}`).innerText(), title, 'aria-labelledby hits the h2');
  assert.equal(await frame.getAttribute('aria-label'), null, 'no double label');

  const close = frame.locator('.nf-dialog-close');
  assert.equal(await close.getAttribute('aria-label'), 'Close');
  assert.equal(await close.getAttribute('title'), 'Close (Esc)');
  const closeBox = await close.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { width: rect.width, height: rect.height };
  });
  assert.equal(closeBox.width, 28, 'the header X is 28 px');
  assert.equal(closeBox.height, 28, 'the header X is 28 px');

  const modalWidth = await frame
    .locator('..')
    .evaluate((element) => element.getBoundingClientRect().width);
  assert.equal(Math.round(modalWidth), width, `the frame is ${width} px`);
  assert.equal(await page.locator('.nf-dialog-modal-wide').count(), 0, 'no 640 modifier');
  assert.notEqual(Math.round(modalWidth), 640, 'no dialog is 640');

  if (description === undefined) {
    assert.equal(await frame.locator('.nf-dialog-description').count(), 0, 'no description');
  } else {
    const paragraph = frame.locator('.nf-dialog-description');
    assert.equal((await paragraph.innerText()).trim(), description);
    const metrics = await paragraph.evaluate((element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      const paddingTop = Number.parseFloat(style.paddingTop);
      const paddingBottom = Number.parseFloat(style.paddingBottom);
      return {
        contentHeight: rect.height - paddingTop - paddingBottom,
        fontSize: Number.parseFloat(style.fontSize),
        whiteSpace: style.whiteSpace,
      };
    });
    assert.equal(metrics.whiteSpace, 'nowrap', 'the description is one line');
    assert.ok(
      metrics.contentHeight <= metrics.fontSize * 1.8,
      `the description is one line high (${metrics.contentHeight} <= ${metrics.fontSize * 1.8})`,
    );
  }

  if (buttons !== undefined) {
    assert.deepEqual(
      (await frame.locator('.nf-dialog-actions button').allInnerTexts()).map((value) => value.trim()),
      buttons,
      'footer slots: [navigation] … [secondary] [primary]',
    );
  }  const primaryCount = await frame
    .locator('.nf-dialog-actions .nf-button-primary, .nf-dialog-actions .nf-button-danger')
    .count();
  if (primary === 'optional') {
    assert.ok(primaryCount <= 1, 'at most one primary');
  } else {
    assert.equal(primaryCount, primary ? 1 : 0, primary ? 'one primary' : 'no primary');
  }
  if (primary === true) {
    const lastIsPrimary = await frame
      .locator('.nf-dialog-actions button')
      .last()
      .evaluate(
        (element) =>
          element.classList.contains('nf-button-primary') ||
          element.classList.contains('nf-button-danger'),
      );
    assert.equal(lastIsPrimary, true, 'the primary is the rightmost slot');
  }

  if (focused !== null) {
    assert.match(
      await page.evaluate(() => document.activeElement?.textContent ?? ''),
      new RegExp(focused),
      `${focused} has the default focus`,
    );
  }
  return frame;
}

async function closeWithEsc() {
  await page.keyboard.press('Escape');
  await page.waitForSelector('.nf-dialog', { state: 'detached' });
}

async function closeWithX() {
  await page.locator('.nf-dialog-close').click();
  await page.waitForSelector('.nf-dialog', { state: 'detached' });
}

async function openPaletteCommand(label) {
  await page.keyboard.press('Meta+k');
  await page.waitForSelector('.nf-palette');
  const item = page.locator('.nf-palette-item', { hasText: label }).first();
  await item.waitFor({ state: 'visible' });
  await item.click();
  await page.waitForSelector('.nf-palette', { state: 'detached' });
}

async function openSwitcher() {
  await page.locator('[data-library-switcher]').click();
  await page.locator('.nf-menu').waitFor();
}

async function chooseMenuItem(name) {
  await page.getByRole('menuitem', { name, exact: true }).click();
  await page.locator('.nf-menu').waitFor({ state: 'detached' });
}

async function openRowMenu(title) {
  const row = page.locator('[data-sidebar-panel="library"] .nf-library-row', { hasText: title });
  await row.waitFor();
  await row.locator('.nf-row-menu').click();
  await page.locator('.nf-menu').waitFor();
}

async function mockFolderDialog(folderPath) {
  await h.app.evaluate(({ dialog }, chosen) => {
    globalThis.__nfFolderDialogCalls = [];
    dialog.showOpenDialog = async (_window, options) => {
      globalThis.__nfFolderDialogCalls.push(structuredClone(options));
      return { canceled: false, filePaths: [chosen] };
    };
  }, folderPath);
}

async function invokeAppMenu(id) {
  await h.app.evaluate(
    ({ Menu, BrowserWindow }, menuId) => {
      const item = Menu.getApplicationMenu()?.getMenuItemById(menuId);
      if (item === null || item === undefined) throw new Error(`missing menu item ${menuId}`);
      item.click(item, BrowserWindow.getAllWindows()[0], undefined);
    },
    id,
  );
}

async function exportState() {
  return page.evaluate(() => window.__noteforestTest.exportState());
}

async function waitExportStatus(status, timeout = 180000) {
  await page.waitForFunction(
    (expected) => window.__noteforestTest.exportState().status === expected,
    status,
    { timeout },
  );
  return exportState();
}

describe('Dialog frame and A+B copy', () => {
  before(async () => {
    await rm(tempRoot, { recursive: true, force: true });
    await rm(outputRoot, { recursive: true, force: true });
    await rm(screenshotDir, { recursive: true, force: true });
    await mkdir(tempRoot, { recursive: true });
    await mkdir(outputRoot, { recursive: true });
    await mkdir(screenshotDir, { recursive: true });
  });

  afterEach(async () => {
    await h.quit();
  });

  after(async () => {
    assert.deepEqual(h.pageErrors, [], `renderer errors: ${h.pageErrors.join('; ')}`);
  });

  it('renders the 480 frame for rename, new library, and table size', async () => {
    await launch(ui.isolated('frame-480'));
    await ui.seedDemo();

    // Rename document is a single-field dialog: the field has the focus.
    await page.locator('.nf-tab[data-active="true"]').click({ button: 'right' });
    await page.locator('.nf-menu').waitFor();
    await page.getByRole('menuitem', { name: 'Rename document…' }).click();
    const rename = await assertFrame({
      width: 480,
      title: 'Rename document',
      buttons: ['Cancel', 'Save'],
    });
    const renameInputFocused = await page.evaluate(
      () => document.activeElement?.classList.contains('nf-input') === true,
    );
    assert.equal(renameInputFocused, true, 'the first field has the focus');
    await page.screenshot({ path: resolve(screenshotDir, 'frame-rename-480.png'), scale: 'css' });
    await closeWithX();
    await rename.waitFor({ state: 'detached' });

    // New library keeps the sentence-case title and the empty-error state.
    await openSwitcher();
    await chooseMenuItem('New library…');
    await assertFrame({
      width: 480,
      title: 'New library',
      description: 'Create a folder for a new set of notes.',
      buttons: ['Cancel', 'Create library'],
    });
    assert.equal(
      await page.locator('[data-new-library-create="true"]').isDisabled(),
      true,
      'Create library waits for a parent folder',
    );
    await page.screenshot({
      path: resolve(screenshotDir, 'frame-new-library-480.png'),
      scale: 'css',
    });
    await closeWithEsc();

    // Table size moved onto the frame: title, description, X, footer slots.
    await openPaletteCommand('Insert table');
    await assertFrame({
      width: 480,
      title: 'Insert table',
      description: 'Pick a size. The first row is a header.',
      buttons: ['Cancel', 'Insert 3 × 3'],
    });
    assert.equal(await page.locator('[data-table-size]').count(), 100, 'the 10 × 10 grid stays');
    await page.screenshot({
      path: resolve(screenshotDir, 'frame-table-size-480.png'),
      scale: 'css',
    });
    await closeWithX();
    await h.waitSaved();
  });

  it('renders the 560 record frame for delete block, link as reference, and trash', async () => {
    await launch(ui.isolated('frame-560'));
    await ui.seedDemo();
    const firstBlock = await page
      .locator('.nf-editor[data-active="true"] [data-block-card]')
      .first()
      .getAttribute('data-block-card');
    const packagePath = (await h.state()).activeTab;

    // Delete block: 560, one description for both descendant states, Cancel
    // focused, outlined danger primary.
    await ui.openBlockMenuFromGutter(firstBlock);
    await page.getByRole('menuitem', { name: /^Delete block/ }).click();
    await assertFrame({
      width: 560,
      title: 'Delete block',
      description: 'The block and its content are removed.',
      buttons: ['Cancel', 'Delete'],
      focused: 'Cancel',
    });
    const danger = page.locator('[data-dialog-frame] .nf-dialog-actions .nf-button-danger');
    await danger.waitFor();
    const dangerStyle = await page.evaluate(() => {
      const button = document.querySelector(
        '[data-dialog-frame] .nf-dialog-actions .nf-button-danger',
      );
      const secondary = document.querySelector(
        '[data-dialog-frame] .nf-dialog-actions .nf-button',
      );
      const probe = document.createElement('div');
      probe.style.color = 'var(--danger)';
      document.body.appendChild(probe);
      const dangerColor = getComputedStyle(probe).color;
      probe.style.color = 'var(--danger-border)';
      const dangerBorder = getComputedStyle(probe).color;
      probe.remove();
      const style = getComputedStyle(button);
      return {
        color: style.color,
        border: style.borderTopColor,
        background: style.backgroundColor,
        secondaryBackground: getComputedStyle(secondary).backgroundColor,
        dangerColor,
        dangerBorder,
      };
    });
    assert.equal(dangerStyle.color, dangerStyle.dangerColor, 'danger ink');
    assert.equal(dangerStyle.border, dangerStyle.dangerBorder, '1 px danger border');
    assert.equal(
      dangerStyle.background,
      dangerStyle.secondaryBackground,
      'outlined, never filled with the danger color',
    );
    await page.screenshot({
      path: resolve(screenshotDir, 'frame-delete-block-560.png'),
      scale: 'css',
    });
    await closeWithEsc();

    // Link as reference is a list/record body at 560; the trailing model note
    // is deleted.
    await ui.openBlockMenuFromGutter(firstBlock);
    await page.getByRole('menuitem', { name: 'Organize' }).hover();
    await page.getByRole('menuitem', { name: /^Link as reference/ }).click();
    await assertFrame({
      width: 560,
      title: 'Link as reference',
      description: 'The target keeps its place. This adds a reference link.',
      buttons: ['Cancel', 'Link'],
    });
    assert.doesNotMatch(
      await page.locator('[data-dialog-frame]').innerText(),
      /The target stays once at its primary home/,
    );
    await page.screenshot({
      path: resolve(screenshotDir, 'frame-link-reference-560.png'),
      scale: 'css',
    });
    await closeWithEsc();

    // Move to Trash: the path is only in Details; the disclosure stays closed.
    await openRowMenu('Linear algebra');
    await chooseMenuItem('Move to Trash…');
    const trash = await assertFrame({
      width: 560,
      title: 'Move to Trash?',
      description: 'The note moves to the Trash. You can restore it from there.',
      buttons: ['Cancel', 'Move to Trash'],
      focused: 'Cancel',
    });
    assert.equal(await page.locator('[data-trash-path]').count(), 0, 'no path paragraph');
    const details = trash.locator('[data-details]');
    assert.equal(await details.locator('summary').innerText(), 'Details');
    assert.equal(await details.getAttribute('open'), null, 'closed by default');
    assert.equal(await details.locator('[data-details-value]').textContent(), packagePath);
    await details.locator('summary').click();
    await page.screenshot({ path: resolve(screenshotDir, 'frame-trash-560.png'), scale: 'css' });
    await closeWithX();
  });

  it('focuses Cancel on danger dialogs, copies Details, and restores focus', async () => {
    await launch(ui.isolated('frame-danger'));
    await ui.seedDemo();
    const packagePath = (await h.state()).activeTab;
    const documentPath = resolve(packagePath, 'document.json');
    const external = JSON.parse(await readFile(documentPath, 'utf8'));
    external.title = 'Externally renamed';
    await writeFile(documentPath, JSON.stringify(external, null, 2));

    await h.activeEditor().locator('[data-block-card] .nf-block-prose').first().click();
    await page.keyboard.press('End');
    await page.keyboard.type(' A conflicting edit.');
    await page.waitForFunction(
      () => {
        const current = window.__noteforestTest.state();
        const runtime = current.runtimes.find((item) => item.packagePath === current.activeTab);
        return (
          runtime?.saveState === 'error' &&
          runtime.saveFailure?.code === 'external-modification'
        );
      },
      undefined,
      // A save-completion wait, not a behavioural deadline (PG1 harness hardening).
      { timeout: 30000 },
    );

    // Reload from disk: 480, short description, path in Details, Cancel first.
    await page.locator('[data-save-action="reload"]').click();
    const reload = await assertFrame({
      width: 480,
      title: 'Reload from disk?',
      description:
        'Unsaved changes in this window are discarded. The file on disk is not changed.',
      buttons: ['Cancel', 'Reload from disk'],
      focused: 'Cancel',
    });
    assert.equal(
      await reload.locator('.nf-dialog-description').getAttribute('title'),
      'Unsaved changes in this window are discarded. The file on disk is not changed.',
    );
    assert.equal(await reload.locator('[data-details-value]').textContent(), packagePath);
    await page.screenshot({ path: resolve(screenshotDir, 'frame-reload-480.png'), scale: 'css' });

    // Details copies the verbatim value and toasts Copied (no telemetry).
    await reload.locator('[data-details] summary').click();
    await reload.locator('[data-details-copy]').click();
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll('[data-sonner-toast]')].some((element) =>
          element.textContent?.includes('Copied'),
        ),
      undefined,
      { timeout: 5000 },
    );
    assert.equal(await h.clipboardText(), packagePath, 'Details copies the exact path');

    // Cancel returns focus to the banner action that opened the dialog.
    await reload.getByRole('button', { name: 'Cancel', exact: true }).click();
    await reload.waitFor({ state: 'detached' });
    await page.waitForFunction(
      () => document.activeElement?.getAttribute('data-save-action') === 'reload',
      undefined,
      { timeout: 5000 },
    );

    // Overwrite file on disk: the same 480 danger shape, with Details(path).
    await page.locator('[data-save-action="overwrite"]').click();
    const overwrite = await assertFrame({
      width: 480,
      title: 'Overwrite file on disk?',
      description:
        'This replaces the file on disk; the external changes are lost. Reload instead to keep them.',
      buttons: ['Cancel', 'Overwrite'],
      focused: 'Cancel',
    });
    assert.equal(await overwrite.locator('[data-details-value]').textContent(), packagePath);
    assert.doesNotMatch(
      await overwrite.innerText(),
      /The external changes will be lost\. Reload from disk instead/,
      'the deleted note is gone',
    );
    await page.screenshot({
      path: resolve(screenshotDir, 'frame-overwrite-480.png'),
      scale: 'css',
    });
    await overwrite.getByRole('button', { name: 'Cancel', exact: true }).click();
    await overwrite.waitFor({ state: 'detached' });

    // Clean up by discarding the local edit and reloading the external file.
    await page.locator('[data-save-action="reload"]').click();
    await page.waitForSelector('.nf-dialog');
    await page.getByRole('button', { name: 'Reload from disk', exact: true }).click();
    await page.waitForSelector('[data-save-failure="true"]', { state: 'detached' });
    await h.waitSaved();
  });

  it('renders Restore backup as a 560 record dialog with its short copy', async () => {
    await launch(ui.isolated('frame-restore'));
    await ui.seedDemo();
    const packagePath = (await h.state()).activeTab;
    await chmod(packagePath, 0o555);
    try {
      await h.activeEditor().locator('[data-block-card] .nf-block-prose').first().click();
      await page.keyboard.press('End');
      await page.keyboard.type(' A permission failure.');
      await page.waitForFunction(
        () => {
          const current = window.__noteforestTest.state();
          const runtime = current.runtimes.find((item) => item.packagePath === current.activeTab);
          return runtime?.saveFailure?.code === 'permission';
        },
        undefined,
        { timeout: 10000 },
      );
      await page.locator('[data-save-action="restore-backup"]').click();
      const restore = await assertFrame({
        width: 560,
        title: 'Restore backup',
        description: 'Restores a copy. The current file is not changed.',
        primary: 'optional',
      });
      const footer = (
        await restore.locator('.nf-dialog-actions button').allInnerTexts()
      ).map((value) => value.trim());
      assert.equal(footer[0], 'Cancel', 'Cancel is the safe exit');
      assert.ok(
        footer.length === 1 || (footer.length === 2 && footer[1] === 'Restore copy…'),
        `secondary then optional primary (${footer.join(', ')})`,
      );
      if (footer.length === 2) {
        assert.equal(
          await restore.locator('[data-restore-backup="true"]').count(),
          1,
          'a usable backup shows the list',
        );
      } else {
        assert.equal(
          (await restore.locator('[data-backup-empty]').innerText()).replace(/\s+/g, ' ').trim(),
          'No usable backups No backup yet. Save the note as a copy instead.',
        );
      }
      assert.doesNotMatch(
        await restore.innerText(),
        /The restored copy opens in a new tab/,
        'the deleted trailing note is gone',
      );
      await page.screenshot({
        path: resolve(screenshotDir, 'frame-restore-backup-560.png'),
        scale: 'css',
      });
      await closeWithEsc();
    } finally {
      await chmod(packagePath, 0o755);
    }
    await page.locator('[data-save-action="retry"]').click();
    await h.waitSaved();
    await page.waitForSelector('[data-save-failure="true"]', { state: 'detached' });
  });

  it('completes D25, adopts the Settings header/footer, and exports a failed sheet with Details', async () => {
    const env = ui.isolated('frame-shell');
    await launch(env);
    await ui.seedDemo();
    const detailsValue = '/Users/example/NoteForest/linear-algebra/document.json';

    // Batch C: a toast stays one line and carries one `Details` action that
    // opens D25 (dialogs.md §6.1). No inline disclosure inside the toast.
    await page.evaluate(
      (value) =>
        window.__noteforestTest.showToast('error', 'The file couldn’t be written.', undefined, value),
      detailsValue,
    );
    const toast = page.locator('[data-sonner-toast]').first();
    await toast.waitFor({ state: 'visible' });
    assert.equal(
      await toast.locator('[data-details]').count(),
      0,
      'a toast has no inline Details disclosure',
    );
    assert.equal(await toast.locator('button').count(), 1, 'one Details action');
    assert.equal((await toast.locator('button').innerText()).trim(), 'Details');
    // The toast slides in from below; capture the element itself so the
    // evidence never depends on the enter animation's position.
    await toast.screenshot({ path: resolve(screenshotDir, 'toast-details-action.png') });
    await toast.screenshot({ path: resolve(artifactsPath('copy-cd'), 'toast-details-action.png') });
    await toast.locator('button').click();

    // D25: Details, one code block, Copy … Close.

    const d25 = await assertFrame({
      width: 480,
      title: 'Details',
      buttons: ['Copy', 'Close'],
      primary: false,
    });
    assert.equal(await d25.locator('[data-details-value]').textContent(), detailsValue);
    assert.equal(
      await d25.locator('[data-details-value]').getAttribute('aria-label'),
      'Technical details',
    );
    await page.screenshot({ path: resolve(screenshotDir, 'frame-details-480.png'), scale: 'css' });
    await d25.locator('[data-dialog-navigation] button').click();
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll('[data-sonner-toast]')].some((element) =>
          element.textContent?.includes('Copied'),
        ),
      undefined,
      { timeout: 5000 },
    );
    assert.equal(await h.clipboardText(), detailsValue);
    await d25.locator('.nf-dialog-actions button').filter({ hasText: /^Close$/ }).click();
    await d25.waitFor({ state: 'detached' });
    await page.waitForSelector('[data-sonner-toast]', { state: 'detached', timeout: 8000 });

    // Settings keeps its layout and adopts the header X and footer slots.
    await page.keyboard.press('Meta+,');
    await page.waitForSelector('[data-settings-dialog="true"]');
    assert.equal(
      Math.round(
        await page
          .locator('.nf-settings-modal')
          .evaluate((element) => element.getBoundingClientRect().width),
      ),
      1180,
      'Settings keeps its own 1180 layout',
    );
    assert.equal(await page.locator('.nf-settings-heading').innerText(), 'Settings');
    const settingsClose = page.locator('.nf-settings-head [aria-label="Close"]');
    assert.equal(await settingsClose.count(), 1);
    assert.equal(await settingsClose.getAttribute('title'), 'Close (Esc)');
    assert.equal(
      (await page.locator('.nf-settings-foot').innerText()).replace(/\s+/g, ' ').trim(),
      'Saved Done',
      'footer slots: Saved … Done',
    );
    const pages = [
      ['general', '.nf-settings-page-title'],
      ['appearance', '[data-appearance-description="true"]'],
      ['continuous', '[data-continuous-page-description="true"]'],
      ['page', '[data-page-lens-help="true"]'],
      ['editor', '[data-shortcut-search="true"]'],
      ['export', '[data-settings-export-folder="true"]'],
      ['data', '[data-settings-library-path="true"]'],
    ];
    for (const [id, selector] of pages) {
      await page.locator(`[data-settings-nav="${id}"]`).click();
      await page.waitForSelector(selector);
      await page.screenshot({
        path: resolve(screenshotDir, `settings-${id}.png`),
        scale: 'css',
      });
    }
    await page.locator('.nf-settings-head [aria-label="Close"]').click();
    await page.waitForSelector('[data-settings-dialog="true"]', { state: 'detached' });

    // Export failed: 560, sentence-case title, Close/Retry, one short line,
    // and every raw message plus the code in Details.
    const packagePath = await writePagePackage(
      env.NOTEFOREST_LIBRARY,
      'copy-ab-blocked',
      pageDocument({
        id: 'copy-ab-blocked',
        title: 'Blocked export',
        chapterTitle: 'Blocked',
        blocks: [textBlock('tall', 'Tall block', 'word '.repeat(4000))],
      }),
    );
    assert.equal(
      await page.evaluate((path) => window.__noteforestTest.openPath(path), packagePath),
      true,
    );
    await page.waitForFunction(
      (path) => window.__noteforestTest.state().activeTab === path,
      packagePath,
      { timeout: 20000 },
    );
    await page.evaluate(
      ({ path, value }) => window.__noteforestTest.setPageSettingsOverride(path, value),
      { path: packagePath, value: { setup: A5_PORTRAIT } },
    );
    const folder = resolve(outputRoot, 'blocked');
    await mkdir(folder, { recursive: true });
    await mockFolderDialog(folder);
    await invokeAppMenu('menu-export-pdf');
    await page.waitForSelector('[data-export-status="configure"]', { timeout: 10000 });
    await page.locator('[data-export-choose-folder]').click();
    await page.waitForFunction(
      (expected) =>
        document.querySelector('[data-export-folder]')?.textContent?.trim() === expected,
      folder,
      { timeout: 10000 },
    );
    await page.locator('[data-export-start]').click();
    await waitExportStatus('failed');
    assert.equal(
      Math.round(
        await page
          .locator('.nf-export-modal')
          .evaluate((element) => element.getBoundingClientRect().width),
      ),
      560,
      'the Export sheet is 560',
    );
    assert.equal(await page.locator('.nf-export-title').innerText(), 'Export failed');
    const exportClose = page.locator('[data-export-sheet] [aria-label="Close"]');
    assert.equal(await exportClose.count(), 1);
    assert.equal(await exportClose.getAttribute('title'), 'Close (Esc)');
    assert.deepEqual(
      (await page.locator('.nf-export-actions button').allInnerTexts()).map((value) => value.trim()),
      ['Close', 'Retry'],
      'footer slots: secondary then primary',
    );
    assert.equal(
      await page.locator('[data-export-error-message]').innerText(),
      'A layout problem would break the PDF.',
    );
    const failedDetails = page.locator('[data-export-failed] [data-details]');
    assert.equal(await failedDetails.locator('summary').innerText(), 'Details');
    await failedDetails.locator('summary').click();
    const failedValue = await failedDetails.locator('[data-details-value]').textContent();
    assert.match(failedValue, /preflight-blocked/);
    // C-16.5: the row names the block; the Details line is the short sentence
    // and no longer repeats the title or the defect id.
    assert.match(failedValue, /A block doesn’t fit the page\./);
    assert.doesNotMatch(failedValue, /Tall block/);
    await page.screenshot({
      path: resolve(screenshotDir, 'export-failed-details-560.png'),
      scale: 'css',
    });
    await page.locator('[data-export-dismiss="true"]').click();
    await page.waitForSelector('[data-export-status="failed"]', { state: 'detached' });
    await h.waitSaved();
  });
});
}
