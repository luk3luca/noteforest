import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, rm, stat, writeFile, rename } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { artifactsPath, root } from '../support/harness.mjs';
import { createUiSession } from '../support/ui-session.mjs';
import { pageDocument, textBlock, writePagePackage, paragraph } from '../support/page-fixtures.mjs';
import { inspectPdfFile, normalizeText, textContains } from '../../scripts/lib/pdf.mjs';
import { addBranch } from '../support/fixtures.mjs';
import { execFileSync } from 'node:child_process';
import { createCanvas, loadImage } from '@napi-rs/canvas';

{
// --- ui-appearance-v3.test.mjs ---
const tempRoot = artifactsPath('ui-appearance-v3-temp');
const screenshotDir = artifactsPath('ui-appearance-v3');
const ui = createUiSession({ tempRoot });
const h = ui.harness;
let page;

const SHELL_FONT = /-apple-system|SF Pro Text|Helvetica Neue/;
const SERIF_FONT = /ui-serif|New York|Iowan Old Style/;

function codeDocument(id) {
  return pageDocument({
    id,
    title: 'Appearance paper',
    chapterTitle: 'Paper',
    blocks: [
      {
        id: 'appearance-intro',
        label: 'Intro',
        content: {
          type: 'doc',
          children: [
            {
              type: 'paragraph',
              children: [
                { type: 'text', text: 'Shell appearance must not change the paper. ' },
                { type: 'text', marks: [{ type: 'code' }], text: 'inlineCode()' },
              ],
            },
          ],
        },
      },
      {
        id: 'appearance-code',
        label: 'Code',
        content: {
          type: 'doc',
          children: [
            {
              type: 'codeBlock',
              attrs: { language: 'ts' },
              children: [{ type: 'text', text: 'const paper = "unchanged";' }],
            },
          ],
        },
      },
    ],
  });
}

async function launch(name, overrides = {}) {
  page = await ui.launch({ ...ui.isolated(name), NOTEFOREST_E2E_HIDDEN: '1', ...overrides });
  await h.setWindowSize(1440, 900);
}

async function openPackage(env, name, document) {
  const packagePath = await writePagePackage(env.NOTEFOREST_LIBRARY, name, document);
  const opened = await page.evaluate((path) => window.__noteforestTest.openPath(path), packagePath);
  assert.equal(opened, true, 'fixture package opens');
  await page.waitForFunction(
    (path) => window.__noteforestTest.state().activeTab === path,
    packagePath,
    { timeout: 20000 },
  );
  await page.waitForSelector('.nf-editor[data-active="true"] [data-block-card]');
  await h.waitSaved();
  return packagePath;
}

async function openSettings(pageId = 'appearance') {
  await page.waitForSelector('[data-settings-dialog="true"]', { state: 'detached' });
  await page.keyboard.press('Meta+,');
  await page.waitForSelector('[data-settings-dialog="true"]');
  await page.locator(`[data-settings-nav="${pageId}"]`).click();
  await page.locator('.nf-settings-page-title').first().waitFor();
}

async function closeSettings() {
  await page.getByRole('button', { name: 'Done' }).click();
  await page.waitForSelector('[data-settings-dialog="true"]', { state: 'detached' });
}

async function appearance() {
  return page.evaluate(() => window.__noteforestTest.settings().app.appearance);
}

async function cssVariable(name) {
  return page.evaluate((variable) => {
    return getComputedStyle(document.documentElement).getPropertyValue(variable).trim();
  }, name);
}

/** Resolve a color role to a computed rgb() through a probe element. */
async function roleColor(name) {
  return page.evaluate((variable) => {
    const probe = document.createElement('div');
    probe.style.color = `var(${variable})`;
    document.body.appendChild(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }, name);
}

async function computed(selector, property) {
  return page.locator(selector).first().evaluate((element, name) => {
    return getComputedStyle(element).getPropertyValue(name);
  }, property);
}

/** Wait for a transitioned background to settle on the expected color. */
async function waitForBackground(selector, expected) {
  await page.waitForFunction(
    ([target, value]) => {
      const element = document.querySelector(target);
      return element !== null && getComputedStyle(element).backgroundColor === value;
    },
    [selector, expected],
    { timeout: 5000 },
  );
}

async function waitTheme(theme) {
  await page.waitForFunction(
    (expected) => document.documentElement.dataset.theme === expected,
    theme,
    { timeout: 10000 },
  );
}

async function waitSavedAppearance(patch) {
  await page.waitForFunction(
    (expected) => {
      const stored = window.__noteforestTest.settings().app.appearance;
      return Object.entries(expected).every(([key, value]) => stored[key] === value);
    },
    patch,
    { timeout: 10000 },
  );
  await page.waitForFunction(
    () => window.__noteforestTest.settings().saveState.status === 'saved',
    undefined,
    { timeout: 10000 },
  );
}

/** Clear the mount-time block selection through the Page Escape contract. */
async function clearSelection() {
  await page.keyboard.press('Meta+3');
  await page.waitForSelector('.nf-editor[data-active="true"] .nf-page-view');
  await page.locator('.nf-page-view').click({ position: { x: 8, y: 8 } });
  await page.keyboard.press('Escape');
  await page.waitForFunction(
    () => {
      const current = window.__noteforestTest.state();
      const runtime = current.runtimes.find((item) => item.packagePath === current.activeTab);
      return runtime?.selectedBlockId === null;
    },
    undefined,
    { timeout: 5000 },
  );
  await page.keyboard.press('Meta+2');
  await page.waitForSelector('.nf-editor[data-active="true"] .nf-page-view', { state: 'detached' });
}

async function waitForPageRead() {
  await page.keyboard.press('Meta+3');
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
    { timeout: 20000 },
  );
  await ui.ensureInteractionMode('read');
}

/** Page-paper fingerprint: geometry, paper colors, and Page typography. */
async function paperSnapshot() {
  return page.evaluate(() => {
    const sheet = document.querySelector('.nf-editor[data-active="true"] .nf-page-sheet');
    if (sheet === null) return null;
    const style = getComputedStyle(sheet);
    const card = sheet.querySelector('.nf-page-card');
    const code = sheet.querySelector('.nf-code-line');
    const inline = sheet.querySelector('.nf-inline-code');
    const header = sheet.querySelector('.nf-page-header');
    const footer = sheet.querySelector('.nf-page-footer');
    const number = sheet.querySelector('[data-page-indicator]');
    return {
      widthPx: sheet.getAttribute('data-page-width-px'),
      heightPx: sheet.getAttribute('data-page-height-px'),
      marginTop: sheet.getAttribute('data-margin-top'),
      marginRight: sheet.getAttribute('data-margin-right'),
      marginBottom: sheet.getAttribute('data-margin-bottom'),
      marginLeft: sheet.getAttribute('data-margin-left'),
      sheetBackground: style.backgroundColor,
      sheetFontFamily: style.fontFamily,
      sheetFontSize: style.fontSize,
      sheetLineHeight: style.lineHeight,
      cardBackground: card === null ? null : getComputedStyle(card).backgroundColor,
      codeFontFamily: code === null ? null : getComputedStyle(code).fontFamily,
      inlineCodeFontFamily: inline === null ? null : getComputedStyle(inline).fontFamily,
      headerFontSize: header === null ? null : getComputedStyle(header).fontSize,
      footerFontSize: footer === null ? null : getComputedStyle(footer).fontSize,
      numberFontSize: number === null ? null : getComputedStyle(number).fontSize,
      pageCount: sheet.getAttribute('data-page-count'),
    };
  });
}

async function chooseTheme(value) {
  await page.locator(`[data-appearance-theme-option="${value}"]`).click();
  await waitSavedAppearance({ theme: value });
}

async function chooseAccent(value) {
  await page.locator(`[data-accent-option="${value}"]`).click();
  await waitSavedAppearance({ accent: value });
}

/**
 * Page-number center against the paper center for one sheet. `ratio` is scale
 * independent (0.5 is the paper center); `offsetPx` is in paper pixels when the
 * sheet exposes its unscaled width.
 */
async function pageNumberCenter(sheetSelector) {
  return page.evaluate((selector) => {
    const sheet = document.querySelector(selector);
    if (sheet === null) return null;
    const number = sheet.querySelector('[data-page-indicator]');
    if (number === null) return null;
    const sheetBox = sheet.getBoundingClientRect();
    const numberBox = number.getBoundingClientRect();
    const numberCenter = numberBox.left + numberBox.width / 2;
    const ratio = (numberCenter - sheetBox.left) / sheetBox.width;
    const widthPx = Number(sheet.getAttribute('data-page-width-px'));
    const offsetPx = Number.isFinite(widthPx)
      ? (numberCenter - (sheetBox.left + sheetBox.width / 2)) / (sheetBox.width / widthPx)
      : null;
    return { ratio, offsetPx, shift: number.getAttribute('data-page-number-shift') };
  }, sheetSelector);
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

/** Simulate the native folder picker with a deterministic choice. */
async function mockFolderDialog(folderPath) {
  await h.app.evaluate(({ dialog }, chosen) => {
    globalThis.__nfFolderDialogCalls = [];
    dialog.showOpenDialog = async (_window, options) => {
      globalThis.__nfFolderDialogCalls.push(structuredClone(options));
      return { canceled: false, filePaths: [chosen] };
    };
  }, folderPath);
}

async function exportPdf(folder, fileName) {
  await invokeAppMenu('menu-export-pdf');
  await page.waitForSelector('[data-export-status="configure"]', { timeout: 10000 });
  await mockFolderDialog(folder);
  await page.locator('[data-export-choose-folder]').click();
  await page.waitForFunction(
    (expected) => document.querySelector('[data-export-folder]')?.textContent?.trim() === expected,
    folder,
    { timeout: 10000 },
  );
  await page.locator('[data-export-filename]').fill(fileName);
  await page.locator('[data-export-start]').click();
  await page.waitForFunction(
    () => window.__noteforestTest.exportState().status === 'done',
    undefined,
    { timeout: 180000 },
  );
  const outputPath = resolve(folder, `${fileName}.pdf`);
  await stat(outputPath);
  await page.locator('[data-export-close="true"]').click();
  await page.waitForSelector('[data-export-sheet="true"]', { state: 'detached', timeout: 10000 });
  return outputPath;
}

/**
 * The paper-centered page number inside a produced PDF.
 *
 * pdf.js may split `Page 1 of 1` into several text items. The footer band is
 * identified from the bottom of the page and the label items are unioned; the
 * left footer text is excluded because it never carries a `Page` token.
 */
function pdfPageNumberCenter(pdf, pageNumber) {
  const pdfPage = pdf.pages[pageNumber - 1];
  const items = pdf.textItems.filter((item) => item.pageNumber === pageNumber);
  const isFooter = (item) => {
    const topPt = pdfPage.heightPt - item.y - item.height;
    return topPt > pdfPage.heightPt * 0.8;
  };
  const footerItems = items.filter(isFooter).sort((left, right) => left.x - right.x);
  const labelItems = footerItems.filter((item) => {
    const text = normalizeText(item.text);
    return text.length > 0 && (/^page\b/.test(text) || text === 'of' || /^\d+$/.test(text));
  });
  if (labelItems.length === 0) return null;
  const left = Math.min(...labelItems.map((item) => item.x));
  const right = Math.max(...labelItems.map((item) => item.x + item.width));
  return {
    centerPt: (left + right) / 2,
    pageCenterPt: pdfPage.widthPt / 2,
    label: labelItems.map((item) => item.text).join(' '),
  };
}

describe('R3 appearance v3', () => {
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

  it('applies and persists theme, accent, UI scale/font, and code font', async () => {
    const env = ui.isolated('appearance-controls');
    await launch('appearance-controls');
    await openPackage(env, 'appearance-controls', codeDocument('appearance-controls'));
    await page.waitForSelector('.nf-tab-title');

    const shell = {
      tabTitle: await computed('.nf-tab-title', 'font-size'),
      sidebarRow: await computed('.nf-sidebar-search', 'font-size'),
      bodyFont: await computed('body', 'font-family'),
    };
    assert.equal(shell.tabTitle, '12px', 'default shell tab title size');
    assert.match(shell.bodyFont, SHELL_FONT);
    // The default appearance is applied before the shell renders.
    assert.equal(await roleColor('--accent'), 'rgb(155, 183, 212)');
    assert.equal(await roleColor('--accent-strong'), 'rgb(185, 208, 230)');
    assert.equal(await cssVariable('--ui-scale'), '1');
    await waitTheme('dark');

    await openSettings('appearance');
    const controls = await page.evaluate(() => {
      const pressed = (attribute) =>
        [...document.querySelectorAll(`[${attribute}]`)]
          .filter((element) => element.getAttribute('aria-pressed') === 'true')
          .map((element) => element.getAttribute(attribute));
      const group = (id) => {
        const element = document.querySelector(`[data-accent-group="${id}"]`);
        return {
          label: element?.querySelector('.nf-accent-group-label')?.textContent?.trim() ?? null,
          options: [...(element?.querySelectorAll('[data-accent-option]') ?? [])].map(
            (option) => option.getAttribute('data-accent-option'),
          ),
        };
      };
      return {
        themes: pressed('data-appearance-theme-option'),
        accents: pressed('data-accent-option'),
        swatches: document.querySelectorAll('[data-accent-option]').length,
        scales: pressed('data-ui-scale-option'),
        uiFont: document.querySelector('[data-ui-font-select]')?.value ?? null,
        codeFont: document.querySelector('[data-code-font-select]')?.value ?? null,
        codeTheme: document.querySelector('[data-code-theme-select]')?.value ?? null,
        themeCount: document.querySelectorAll('[data-appearance-theme-option]').length,
        pastel: group('pastel'),
        vivid: group('vivid'),
      };
    });
    assert.deepEqual(controls.themes, ['dark'], 'Dark is the default theme');
    assert.deepEqual(controls.accents, ['blue'], 'Blue is the default accent');
    assert.equal(controls.swatches, 8, 'eight curated accent swatches');
    assert.deepEqual(controls.pastel, {
      label: 'Pastel',
      options: ['blue', 'teal', 'amber', 'rose'],
    });
    assert.deepEqual(controls.vivid, {
      label: 'Vivid',
      options: ['violet', 'magenta', 'cyan', 'orange'],
    });
    assert.deepEqual(controls.scales, ['1'], 'Default UI text size');
    assert.equal(controls.uiFont, 'system');
    assert.equal(controls.codeFont, 'jetbrains');
    assert.equal(controls.codeTheme, 'auto', 'the code theme defaults to the app theme');
    assert.equal(controls.themeCount, 3, 'Dark / Light / System are real options');
    await page.screenshot({ path: join(screenshotDir, 'appearance-dark-blue.png') });

    // Light theme: the shell flips, the accent uses the light registry set.
    await chooseTheme('light');
    await waitTheme('light');
    assert.equal(await computed('body', 'background-color'), 'rgb(255, 255, 255)');
    assert.equal(await roleColor('--accent'), 'rgb(47, 95, 138)');
    assert.equal(
      await computed('.nf-appearance-preview', 'background-color'),
      'rgb(255, 255, 255)',
      'the preview strip follows the resolved theme',
    );
    await page.screenshot({ path: join(screenshotDir, 'appearance-light-blue.png') });

    // System follows the emulated OS preference and updates on change.
    await page.emulateMedia({ colorScheme: 'light' });
    await chooseTheme('system');
    await waitTheme('light');
    await page.emulateMedia({ colorScheme: 'dark' });
    await waitTheme('dark');
    assert.equal((await appearance()).theme, 'system', 'the stored value stays system');
    await page.emulateMedia({ colorScheme: 'light' });
    await waitTheme('light');

    // Accent switching; the light registry set is applied while light.
    await chooseAccent('amber');
    assert.equal(await roleColor('--accent'), 'rgb(138, 90, 0)');
    assert.equal(await roleColor('--accent-strong'), 'rgb(111, 72, 0)');
    const selected = await page
      .locator('[data-accent-option="amber"]')
      .getAttribute('aria-pressed');
    assert.equal(selected, 'true', 'the selected swatch is pressed');
    await page.screenshot({ path: join(screenshotDir, 'appearance-light-amber.png') });

    // Dark + teal for the remaining checks.
    await chooseTheme('dark');
    await waitTheme('dark');
    await chooseAccent('teal');
    assert.equal(await roleColor('--accent'), 'rgb(137, 192, 186)');

    // Vivid group: a different palette family with the same contract.
    await chooseAccent('violet');
    assert.equal(await roleColor('--accent'), 'rgb(190, 56, 243)');
    assert.equal(await roleColor('--accent-strong'), 'rgb(210, 107, 255)');
    assert.equal(
      await page.locator('[data-accent-group="vivid"] [data-accent-option="violet"]').getAttribute('aria-pressed'),
      'true',
    );
    await page.screenshot({ path: join(screenshotDir, 'appearance-dark-violet.png') });
    await chooseAccent('teal');

    // UI text size scales shell chrome text only.
    await page.locator('[data-ui-scale-option="1.1"]').click();
    await waitSavedAppearance({ uiScale: 1.1 });
    const largeTab = await computed('.nf-tab-title', 'font-size');
    const largeSidebar = await computed('.nf-sidebar-search', 'font-size');
    assert.equal(largeTab, '13.2px', 'the tab title grows by the UI scale');
    assert.ok(
      Number.parseFloat(largeSidebar) > Number.parseFloat(shell.sidebarRow),
      `the sidebar row grows (${largeSidebar} vs ${shell.sidebarRow})`,
    );
    assert.equal(await cssVariable('--ui-scale'), '1.1');
    assert.equal(
      await computed('.nf-settings-nav-item', 'font-size'),
      '13.75px',
      'Settings labels follow the UI scale',
    );

    // UI font changes the shell only.
    await page.locator('[data-ui-font-select]').selectOption('serif');
    await waitSavedAppearance({ uiFont: 'serif' });
    const serifBody = await computed('body', 'font-family');
    assert.match(serifBody, SERIF_FONT);
    await page.screenshot({ path: join(screenshotDir, 'appearance-scale-serif.png') });

    // Code font changes editor code and Page code; the paper body does not.
    await page.locator('[data-code-font-select]').selectOption('system-mono');
    await waitSavedAppearance({ codeFont: 'system-mono' });
    const editorCode = await computed('.nf-block-prose pre', 'font-family');
    assert.match(editorCode, /ui-monospace/);
    assert.doesNotMatch(editorCode, /JetBrains Mono/);

    // The command palette is shell chrome too: 12.5 px at the same 1.1 scale.
    await closeSettings();
    await page.keyboard.press('Meta+k');
    await page.waitForSelector('.nf-palette');
    assert.equal(
      await computed('.nf-palette-item', 'font-size'),
      '13.75px',
      'the command palette follows the UI scale',
    );
    await page.keyboard.press('Escape');
    await page.waitForSelector('.nf-palette', { state: 'detached' });

    // Compact restores the default scale; the controls keep the stored values.
    await openSettings('appearance');
    await page.locator('[data-ui-scale-option="0.9"]').click();
    await waitSavedAppearance({ uiScale: 0.9 });
    assert.equal(await computed('.nf-tab-title', 'font-size'), '10.8px');
    await page.locator('[data-ui-scale-option="1"]').click();
    await waitSavedAppearance({ uiScale: 1 });

    // Reset appearance restores every default.
    await page.locator('[data-appearance-reset="true"]').click();
    await waitSavedAppearance({
      theme: 'dark',
      accent: 'blue',
      uiScale: 1,
      uiFont: 'system',
      codeFont: 'jetbrains',
      codeTheme: 'auto',
    });
    await waitTheme('dark');
    assert.equal(await roleColor('--accent'), 'rgb(155, 183, 212)');
    assert.match(await computed('body', 'font-family'), SHELL_FONT);
    await closeSettings();

    // Persisted file: schema v3 with the appearance namespace.
    const stored = JSON.parse(
      await readFile(resolve(env.NOTEFOREST_APP_SUPPORT, 'settings.json'), 'utf8'),
    );
    assert.equal(stored['settingsVersion'], 5);
    assert.deepEqual(stored['appearance'], {
      theme: 'dark',
      accent: 'blue',
      uiScale: 1,
      uiFont: 'system',
      codeFont: 'jetbrains',
      codeTheme: 'auto',
    });

    // Persistence survives quit/reopen.
    await chooseThemePersisted(env);
  });

  it('works with zero documents and has no document or read-only scope', async () => {
    await launch('appearance-no-document');
    assert.deepEqual((await h.state()).tabs, [], 'the session starts with no documents');
    await openSettings('appearance');
    assert.equal(
      await page.locator('.nf-settings-page-title').first().innerText(),
      'Appearance',
    );
    assert.equal(
      await page.locator('[data-settings-pane] [data-page-scope]').count(),
      0,
      'Appearance is global: there is no Page scope selector',
    );
    for (const selector of [
      '[data-appearance-theme-option]',
      '[data-accent-option]',
      '[data-ui-scale-option]',
      '[data-ui-font-select]',
      '[data-code-font-select]',
      '[data-code-theme-select]',
    ]) {
      const control = page.locator(selector).first();
      assert.equal(await control.isVisible(), true, `${selector} is visible`);
      assert.equal(await control.isEnabled(), true, `${selector} is enabled`);
    }
    await chooseTheme('light');
    await waitTheme('light');
    await page.screenshot({ path: join(screenshotDir, 'appearance-no-document.png') });
    await closeSettings();
  });

  it('keeps the Page paper unchanged across theme, accent, scale, and UI font', async () => {
    const env = ui.isolated('appearance-paper');
    await launch('appearance-paper');
    await openPackage(env, 'appearance-paper', codeDocument('appearance-paper'));
    await waitForPageRead();

    const baseline = await paperSnapshot();
    assert.ok(baseline !== null, 'the Page paper renders');
    assert.equal(baseline.sheetBackground, 'rgb(255, 255, 255)', 'the paper is light');
    assert.match(baseline.sheetFontFamily, SHELL_FONT);
    assert.match(baseline.codeFontFamily, /JetBrains Mono/);
    const baselinePageCount = Number(await page
      .locator('.nf-editor[data-active="true"] .nf-page-view')
      .getAttribute('data-page-count'));
    await page.screenshot({ path: join(screenshotDir, 'paper-baseline-dark.png') });

    await openSettings('appearance');
    await chooseTheme('light');
    await waitTheme('light');
    await chooseAccent('rose');
    await page.locator('[data-ui-scale-option="1.1"]').click();
    await waitSavedAppearance({ uiScale: 1.1 });
    await page.locator('[data-ui-font-select]').selectOption('serif');
    await waitSavedAppearance({ uiFont: 'serif' });
    await closeSettings();
    await page.waitForFunction(
      () => {
        const view = document.querySelector('.nf-editor[data-active="true"] .nf-page-view');
        return view !== null && view.getAttribute('data-updating') !== 'true';
      },
      undefined,
      { timeout: 20000 },
    );

    const afterShell = await paperSnapshot();
    assert.deepEqual(
      afterShell,
      baseline,
      'theme, accent, UI scale, and UI font leave the paper geometry and typography unchanged',
    );
    assert.equal(
      Number(await page.locator('.nf-editor[data-active="true"] .nf-page-view').getAttribute('data-page-count')),
      baselinePageCount,
      'the page count is unchanged',
    );
    await page.screenshot({ path: join(screenshotDir, 'paper-light-rose.png') });

    // The code font is the one appearance value that reaches the paper. It also
    // joins the measured-run identity, so the Page re-measures.
    const runsBefore = Number(
      await page
        .locator('.nf-editor[data-active="true"] .nf-page-view')
        .getAttribute('data-model-runs'),
    );
    await openSettings('appearance');
    await page.locator('[data-code-font-select]').selectOption('system-mono');
    await waitSavedAppearance({ codeFont: 'system-mono' });
    await closeSettings();
    await page.waitForFunction(
      (runs) => {
        const view = document.querySelector('.nf-editor[data-active="true"] .nf-page-view');
        return (
          view !== null &&
          Number(view.getAttribute('data-model-runs')) > runs &&
          view.getAttribute('data-ready') === 'true' &&
          view.getAttribute('data-updating') !== 'true'
        );
      },
      runsBefore,
      { timeout: 30000 },
    );
    const afterCodeFont = await paperSnapshot();
    assert.notEqual(afterCodeFont.codeFontFamily, baseline.codeFontFamily);
    assert.match(afterCodeFont.codeFontFamily, /ui-monospace/);
    assert.doesNotMatch(afterCodeFont.codeFontFamily, /JetBrains Mono/);
    assert.notEqual(afterCodeFont.inlineCodeFontFamily, baseline.inlineCodeFontFamily);
    // Everything except the code family is still the paper's own.
    const { codeFontFamily: _a, inlineCodeFontFamily: _b, ...paperAfterCodeFont } = afterCodeFont;
    const { codeFontFamily: _c, inlineCodeFontFamily: _d, ...paperBaseline } = baseline;
    assert.deepEqual(paperAfterCodeFont, paperBaseline);
    await page.screenshot({ path: join(screenshotDir, 'paper-system-mono.png') });
  });

  it('gives Continuous cards a note surface and visible resting edges in both themes', async () => {
    const env = ui.isolated('appearance-note-surface');
    await launch('appearance-note-surface');
    const document = pageDocument({
      id: 'appearance-note-surface',
      title: 'Note surface',
      blocks: [
        textBlock('surface-root', 'Root', 'A top-level note with one child.'),
        textBlock('surface-child', 'Child', 'A child note card.'),
        textBlock('surface-sibling', 'Sibling', 'A second child that stays muted.'),
        textBlock('surface-reference', 'Referenced', 'A reference target.'),
      ],
      branches: [
        {
          id: 'surface-branch',
          sourceBlockId: 'surface-root',
          targetBlockId: 'surface-child',
        },
        {
          id: 'surface-sibling-branch',
          sourceBlockId: 'surface-root',
          targetBlockId: 'surface-sibling',
        },
        {
          id: 'surface-reference-branch',
          sourceBlockId: 'surface-root',
          targetBlockId: 'surface-reference',
          role: 'reference',
        },
      ],
    });
    await openPackage(env, 'appearance-note-surface', document);
    // SVG stroke paths have no fill area, so Playwright reports them hidden;
    // presence in the layer is what matters.
    await page.waitForSelector('.nf-edge-path', { state: 'attached' });
    await waitTheme('dark');
    await clearSelection();

    // NodeViewWrapper is the card: data-block-card and .nf-block-body are one element.
    const topLevelCard = '.nf-block-body[data-block-card="surface-root"]';
    const childCard = '.nf-block-body[data-block-card="surface-child"]';
    const canvasSelector = '[data-canvas-panel="true"]';

    // Dark: the card surface is the accepted 1b1d20 and top-level cards are no
    // longer transparent.
    assert.equal(await cssVariable('--note-surface'), '#1b1d20');
    assert.equal(await cssVariable('--note-surface-hover'), '#202329');
    const darkCanvas = await computed(canvasSelector, 'background-color');
    assert.equal(darkCanvas, 'rgb(23, 24, 26)');
    assert.equal(await computed(topLevelCard, 'background-color'), 'rgb(27, 29, 32)');
    assert.equal(await computed(childCard, 'background-color'), 'rgb(27, 29, 32)');
    // The resting primary edge is the accent strong color; selection is the
    // same color at the active width, with the other branches muted.
    const darkStrong = await roleColor('--accent-strong');
    assert.equal(darkStrong, 'rgb(185, 208, 230)', 'the default dark accent strong');
    assert.equal(await computed('.nf-edge-path', 'stroke'), darkStrong);
    assert.equal(await computed('.nf-edge-path', 'stroke-width'), '1.25px');
    assert.equal(
      await computed('.nf-edge-path.nf-edge-reference, .nf-edge-reference', 'stroke'),
      'rgb(123, 133, 143)',
      'reference edges keep the neutral stroke',
    );
    const arrowBox = await page.locator('.nf-edge-arrow').first().evaluate((element) => {
      const box = element.getBBox();
      return { width: box.width, height: box.height };
    });
    assert.equal(arrowBox.width, 6, 'the arrowhead is still 6 px long');
    assert.equal(arrowBox.height, 6, 'the arrowhead is still 6 px wide');
    await page.screenshot({ path: join(screenshotDir, 'continuous-note-surface-dark.png') });

    // Selection still changes the edge presentation: the selected path keeps
    // the accent at 1.75 px while every other branch is muted at 1 px. B2: the
    // muted state is a full-opacity colour (no fade).
    await page.locator(childCard).locator('.nf-block-prose').click();
    await h.waitSelected('surface-child');
    await page.waitForFunction(
      () => {
        const active = document.querySelector('.nf-edge-path.nf-edge-active');
        const muted = document.querySelector('.nf-edge-path.nf-edge-muted');
        if (active === null || muted === null) return false;
        return (
          Math.abs(Number.parseFloat(getComputedStyle(active).strokeWidth) - 1.75) < 0.001 &&
          Math.abs(Number.parseFloat(getComputedStyle(muted).strokeWidth) - 1) < 0.001
        );
      },
      undefined,
      { timeout: 5000 },
    );
    assert.equal(await computed('.nf-edge-path.nf-edge-active', 'stroke'), darkStrong);
    assert.equal(await computed('.nf-edge-path.nf-edge-muted', 'stroke'), 'rgb(106, 115, 124)');
    assert.equal(
      await computed('.nf-edge-path.nf-edge-muted', 'opacity'),
      '1',
      'B2: no edge state is carried by a fade',
    );
    await page.screenshot({ path: join(screenshotDir, 'continuous-edges-dark-selected.png') });

    // Hover uses the note-surface-hover role, including a top-level card.
    await page.locator(topLevelCard).hover();
    await waitForBackground(topLevelCard, 'rgb(32, 35, 41)');
    await page.mouse.move(4, 4);
    await waitForBackground(topLevelCard, 'rgb(27, 29, 32)');

    // Light: the card surface is distinct from the white canvas.
    await openSettings('appearance');
    await chooseTheme('light');
    await waitTheme('light');
    await closeSettings();
    assert.equal(await cssVariable('--note-surface'), '#f2f6f9');
    assert.equal(await cssVariable('--note-surface-hover'), '#e9f0f5');
    assert.equal(await computed(canvasSelector, 'background-color'), 'rgb(255, 255, 255)');
    await waitForBackground(topLevelCard, 'rgb(242, 246, 249)');
    await waitForBackground(childCard, 'rgb(242, 246, 249)');
    assert.equal(await roleColor('--edge'), 'rgb(31, 74, 109)', 'light resting edge is accent strong');
    assert.equal(
      await roleColor('--edge-reference'),
      'rgb(108, 120, 130)',
      'light reference edges keep the neutral stroke',
    );
    await page.screenshot({ path: join(screenshotDir, 'continuous-note-surface-light.png') });

    // The Page skin keeps its own edge color while the shell theme changes.
    await waitForPageRead();
    assert.equal(
      await computed('.nf-editor[data-active="true"] .nf-page-edges', 'color'),
      'rgb(63, 111, 143)',
      'Page arrows keep the fixed paper color',
    );
  });

  it('centers the page number on the paper with asymmetric margins', async () => {
    const env = ui.isolated('appearance-page-number');
    const outputRoot = artifactsPath('ui-appearance-v3', 'export');
    await rm(outputRoot, { recursive: true, force: true });
    await mkdir(outputRoot, { recursive: true });
    await launch('appearance-page-number');
    const packagePath = await openPackage(
      env,
      'appearance-page-number',
      codeDocument('appearance-page-number'),
    );
    // Deliberately asymmetric: left 30 mm, right 10 mm.
    await page.evaluate(
      (path) =>
        window.__noteforestTest.setPageSettingsOverride(path, {
          setup: { margins: { top: 20, right: 10, bottom: 20, left: 30 } },
        }),
      packagePath,
    );
    await waitForPageRead();
    await page.waitForSelector('.nf-editor[data-active="true"] [data-page-indicator]');

    const read = await pageNumberCenter('.nf-editor[data-active="true"] .nf-page-sheet');
    assert.ok(read !== null, 'Page Read renders the page number');
    assert.ok(
      Math.abs(read.ratio - 0.5) <= 0.003,
      `Page Read: the number sits at the paper center (ratio ${read.ratio})`,
    );
    assert.ok(
      read.offsetPx !== null && Math.abs(read.offsetPx) <= 1,
      `Page Read: paper-center offset within 1 px (${read.offsetPx})`,
    );
    assert.equal(read.shift, '-37.795', 'the shift is (right - left) / 2 in paper px');
    await page.screenshot({ path: join(screenshotDir, 'page-number-read-asymmetric.png') });

    // Page Edit keeps the same chrome geometry.
    await page.keyboard.press('Meta+e');
    await page.waitForFunction(
      () =>
        document
          .querySelector('.nf-editor[data-active="true"] .nf-page-view')
          ?.getAttribute('data-interaction-mode') === 'edit',
      undefined,
      { timeout: 5000 },
    );
    const fragment = page
      .locator('.nf-editor[data-active="true"] [data-fragment-block]')
      .first();
    await fragment.dblclick();
    await page.waitForSelector('[data-page-edit-overlay]', { timeout: 5000 });
    const edit = await pageNumberCenter('.nf-editor[data-active="true"] .nf-page-sheet');
    assert.ok(edit !== null);
    assert.ok(
      Math.abs(edit.ratio - 0.5) <= 0.003,
      `Page Edit: the number sits at the paper center (ratio ${edit.ratio})`,
    );
    await page.screenshot({ path: join(screenshotDir, 'page-number-edit-asymmetric.png') });
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-page-edit-overlay]', { state: 'detached', timeout: 10000 });

    // The Settings preview uses the same shared chrome geometry.
    await openSettings('page');
    await page.locator('[data-page-scope-option="document"]').click();
    await page.waitForSelector('[data-page-preview="true"][data-page-preview-state="ready"]', {
      timeout: 15000,
    });
    await page.waitForFunction(() => {
      const sheet = document.querySelector('[data-page-preview="true"] .nf-page-sheet');
      return (
        sheet !== null &&
        sheet.querySelector('[data-page-indicator]') !== null &&
        sheet.querySelector('.nf-page-footer-text') !== null
      );
    });
    const preview = await pageNumberCenter('[data-page-preview="true"] .nf-page-sheet');
    assert.ok(preview !== null, 'the preview renders the page number');
    assert.ok(
      Math.abs(preview.ratio - 0.5) <= 0.006,
      `Preview: the number sits at the paper center (ratio ${preview.ratio})`,
    );
    await page.screenshot({ path: join(screenshotDir, 'page-number-preview-asymmetric.png') });
    await closeSettings();

    // The PDF composes the same paper: the number center matches the page center.
    const outputPath = await exportPdf(outputRoot, 'page-number-asymmetric');
    const pdf = await inspectPdfFile(outputPath);
    assert.equal(pdf.pageCount >= 1, true);
    const center = pdfPageNumberCenter(pdf, 1);
    assert.ok(center !== null, 'the produced PDF carries the page number label');
    assert.match(normalizeText(center.label), /page 1 of 1/);
    const deltaMm = (Math.abs(center.centerPt - center.pageCenterPt) * 25.4) / 72;
    assert.ok(
      deltaMm <= 2,
      `PDF: the number center is within 2 mm of the page center (${deltaMm.toFixed(2)} mm)`,
    );
    await writePdfEvidence(outputRoot, {
      read,
      edit,
      preview,
      pdf: {
        pageWidthMm: pdf.pages[0].widthMm,
        pageCenterPt: center.pageCenterPt,
        numberCenterPt: center.centerPt,
        deltaMm,
        label: center.label,
      },
    });
  });

  it('keeps the PDF identical across shell appearance and follows the code font', async () => {
    const env = ui.isolated('appearance-pdf');
    const outputRoot = artifactsPath('ui-appearance-v3', 'export');
    await mkdir(outputRoot, { recursive: true });
    await launch('appearance-pdf');
    await openPackage(env, 'appearance-pdf', codeDocument('appearance-pdf'));

    const summarize = async (path) => {
      const pdf = await inspectPdfFile(path);
      const bytes = await readFile(path, 'latin1');
      const fonts = new Set();
      for (const match of bytes.matchAll(/\/(?:BaseFont|FontName)\s*\/([^\s/\[\]<>()]+)/g)) {
        fonts.add(match[1].replace(/^[A-Z]{6}\+/, ''));
      }
      return {
        pageCount: pdf.pageCount,
        pageWidthMm: pdf.pages[0].widthMm,
        pageHeightMm: pdf.pages[0].heightMm,
        text: normalizeText(pdf.pages.map((pdfPage) => pdfPage.text).join('\n')),
        textItemCount: pdf.textItems.length,
        missingGlyphs: pdf.missingGlyphCount,
        fonts: [...fonts].sort(),
      };
    };

    const baselinePath = await exportPdf(outputRoot, 'appearance-baseline');
    const baseline = await summarize(baselinePath);
    assert.match(baseline.text, /const paper = "unchanged"/, 'the code prints as real text');
    assert.equal(baseline.missingGlyphs, 0);
    assert.ok(
      baseline.fonts.some((font) => /JetBrains/i.test(font)),
      `the default code font is JetBrains Mono (${baseline.fonts.join(', ')})`,
    );

    // Theme, accent, UI scale, and UI font leave the PDF untouched.
    await openSettings('appearance');
    await chooseTheme('light');
    await chooseAccent('rose');
    await page.locator('[data-ui-scale-option="1.1"]').click();
    await waitSavedAppearance({ uiScale: 1.1 });
    await page.locator('[data-ui-font-select]').selectOption('serif');
    await waitSavedAppearance({ uiFont: 'serif' });
    await closeSettings();
    const shellChangedPath = await exportPdf(outputRoot, 'appearance-shell-changed');
    const shellChanged = await summarize(shellChangedPath);
    assert.deepEqual(
      shellChanged,
      baseline,
      'theme, accent, UI scale, and UI font leave the PDF text, size, and fonts unchanged',
    );

    // The code font reaches the PDF: same text and size, different font.
    await openSettings('appearance');
    await page.locator('[data-code-font-select]').selectOption('system-mono');
    await waitSavedAppearance({ codeFont: 'system-mono' });
    await closeSettings();
    const codeChangedPath = await exportPdf(outputRoot, 'appearance-code-changed');
    const codeChanged = await summarize(codeChangedPath);
    assert.equal(codeChanged.pageCount, baseline.pageCount);
    assert.ok(Math.abs(codeChanged.pageWidthMm - baseline.pageWidthMm) <= 0.01);
    assert.equal(codeChanged.text, baseline.text, 'the same real text is exported');
    assert.equal(codeChanged.missingGlyphs, 0);
    assert.notDeepEqual(codeChanged.fonts, baseline.fonts, 'the code font changed in the PDF');
    assert.equal(
      codeChanged.fonts.some((font) => /JetBrains/i.test(font)),
      false,
      'System Mono does not embed JetBrains Mono',
    );
    await writeFile(
      resolve(outputRoot, 'pdf-code-font-evidence.json'),
      JSON.stringify({ baseline, shellChanged, codeChanged }, null, 2),
      'utf8',
    );
  });
});

/** Quit, relaunch with the same app support, and read the persisted values. */
async function chooseThemePersisted(env) {
  await h.quit();
  await launch('appearance-controls', env);
  await page.waitForFunction(
    () => window.__noteforestTest.settings().app.appearance.codeFont === 'jetbrains',
    undefined,
    { timeout: 20000 },
  );
  await waitTheme('dark');
  const restored = await appearance();
  assert.deepEqual(restored, {
    theme: 'dark',
    accent: 'blue',
    uiScale: 1,
    uiFont: 'system',
    codeFont: 'jetbrains',
    codeTheme: 'auto',
  });
  assert.equal(await roleColor('--accent'), 'rgb(155, 183, 212)');
  await openSettings('appearance');
  assert.equal(
    await page.locator('[data-accent-option="blue"]').getAttribute('aria-pressed'),
    'true',
    'the persisted accent is selected after relaunch',
  );
  assert.equal(await page.locator('[data-ui-font-select]').inputValue(), 'system');
  assert.equal(await page.locator('[data-code-font-select]').inputValue(), 'jetbrains');
  await closeSettings();
}

async function writePdfEvidence(directory, evidence) {
  await writeFile(
    resolve(directory, 'page-number-evidence.json'),
    JSON.stringify(evidence, null, 2),
    'utf8',
  );
}
}

{
// --- b2-contrast.test.mjs ---
const tempRoot = artifactsPath('b2-contrast-ui');
const screenshotDir = artifactsPath('b2-contrast');
const ui = createUiSession({ tempRoot });
const h = ui.harness;
let page;

const CODE_THEME_VALUES = ['auto', 'dark-plus', 'light-plus', 'monokai', 'one-light'];

/** The four registry themes with their measured worst label and surface. */
const THEMES = {
  'dark-plus': { surface: '#1e1e1e', text: '#d4d4d4', keyword: '#569cd6', label: 'AA 5.00' },
  'light-plus': { surface: '#ffffff', text: '#000000', keyword: '#0000ff', label: 'AA 4.59' },
  monokai: { surface: '#272822', text: '#f8f8f2', keyword: '#f92672', label: '3.03' },
  'one-light': { surface: '#fafafa', text: '#383a42', keyword: '#a626a4', label: '2.47' },
};

function rgb(hex) {
  const value = hex.replace('#', '');
  return `rgb(${Number.parseInt(value.slice(0, 2), 16)}, ${Number.parseInt(
    value.slice(2, 4),
    16,
  )}, ${Number.parseInt(value.slice(4, 6), 16)})`;
}

/** A code document with one block containing all eight role families. */
function themeCodeDocument(id) {
  return pageDocument({
    id,
    title: 'Code themes',
    chapterTitle: 'Palette',
    blocks: [
      {
        id: `${id}-intro`,
        label: 'Intro',
        content: {
          type: 'doc',
          children: [
            {
              type: 'paragraph',
              children: [
                { type: 'text', text: 'The code block brings its own surface. ' },
                { type: 'text', marks: [{ type: 'code' }], text: 'inlineCode()' },
              ],
            },
          ],
        },
      },
      {
        id: `${id}-code`,
        label: 'Code',
        content: {
          type: 'doc',
          children: [
            {
              type: 'codeBlock',
              attrs: { language: 'ts' },
              children: [
                {
                  type: 'text',
                  text: [
                    '// eight roles on one surface',
                    'const notes: string[] = ["alpha", "beta"];',
                    'function study(count: number): boolean {',
                    '  return count > 3;',
                    '}',
                  ].join('\n'),
                },
              ],
            },
          ],
        },
      },
    ],
  });
}

async function launch(name, overrides = {}) {
  page = await ui.launch({ ...ui.isolated(name), NOTEFOREST_E2E_HIDDEN: '1', ...overrides });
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
    { timeout: 20000 },
  );
  await page.waitForSelector('.nf-editor[data-active="true"] [data-block-card]');
  await h.waitSaved();
  return packagePath;
}

async function openSettings(pageId = 'appearance') {
  await page.waitForSelector('[data-settings-dialog="true"]', { state: 'detached' });
  await page.keyboard.press('Meta+,');
  await page.waitForSelector('[data-settings-dialog="true"]');
  await page.locator(`[data-settings-nav="${pageId}"]`).click();
  await page.locator('.nf-settings-page-title').first().waitFor();
}

async function closeSettings() {
  await page.getByRole('button', { name: 'Done' }).click();
  await page.waitForSelector('[data-settings-dialog="true"]', { state: 'detached' });
}

async function appearance() {
  return page.evaluate(() => window.__noteforestTest.settings().app.appearance);
}

async function waitSavedCodeTheme(expected) {
  await page.waitForFunction(
    (codeTheme) => {
      const state = window.__noteforestTest.settings();
      return state.app.appearance.codeTheme === codeTheme && state.saveState.status === 'saved';
    },
    expected,
    { timeout: 15000 },
  );
}

/** Set one appearance field through the test bridge (a product settings write). */
async function setCodeTheme(codeTheme) {
  await page.evaluate(async (value) => {
    const current = window.__noteforestTest.settings().app;
    await window.__noteforestTest.setSettings({
      ...current,
      appearance: { ...current.appearance, codeTheme: value },
    });
  }, codeTheme);
  await waitSavedCodeTheme(codeTheme);
}

/** Root custom property value, trimmed and hex-normalized (`#ffffff` / `#fff`). */
async function cssVariable(name) {
  const value = await page.evaluate(
    (variable) => getComputedStyle(document.documentElement).getPropertyValue(variable).trim(),
    name,
  );
  const match = /^#([0-9a-f]{3})$/i.exec(value);
  if (match === null) return value;
  const short = match[1];
  return `#${short[0]}${short[0]}${short[1]}${short[1]}${short[2]}${short[2]}`;
}

async function computed(selector, property) {
  return page.evaluate(
    ({ selector: target, property: name }) => {
      const element = document.querySelector(target);
      if (element === null) return null;
      return getComputedStyle(element).getPropertyValue(name);
    },
    { selector, property },
  );
}

/** The rendered code block, its surface and its first keyword span. */
async function codeBlockState() {
  return page.evaluate(() => {
    const block = document.querySelector(
      '.nf-editor[data-active="true"] .nf-code-block',
    );
    const keyword = block?.querySelector('.hljs-keyword');
    const content = block?.querySelector('.nf-code-content');
    return {
      background: block === null ? null : getComputedStyle(block).backgroundColor,
      color: block === null ? null : getComputedStyle(block).color,
      keyword: keyword === null || keyword === undefined ? null : getComputedStyle(keyword).color,
      contentColor:
        content === null || content === undefined ? null : getComputedStyle(content).color,
      inlineCodeBackground: (() => {
        const inline = document.querySelector(
          '.nf-editor[data-active="true"] .nf-inline-code',
        );
        return inline === null ? null : getComputedStyle(inline).backgroundColor;
      })(),
    };
  });
}

/** Wait for the Continuous code block to render its highlighted content. */
async function waitCodeBlock() {
  await page.waitForSelector(
    '.nf-editor[data-active="true"] .nf-code-block .hljs-keyword',
    { timeout: 15000 },
  );
}

/** Switch the Continuous surface to Page Read and wait for the page model. */
async function showPageRead() {
  await page.keyboard.press('Meta+3');
  await page.waitForSelector('.nf-editor[data-active="true"] .nf-page-view');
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
    { timeout: 20000 },
  );
}

async function showContinuous() {
  await page.keyboard.press('Meta+2');
  await page.waitForSelector('.nf-editor[data-active="true"] .nf-page-view', {
    state: 'detached',
  });
  await page.waitForSelector('.nf-editor[data-active="true"] .nf-code-block');
}

async function pageCount() {
  return page.evaluate(() =>
    Number(
      document
        .querySelector('.nf-editor[data-active="true"] .nf-page-view')
        ?.getAttribute('data-page-count') ?? '0',
    ),
  );
}

/** Page code colours: the fixed One Light paper roles. */
async function paperCodeState() {
  return page.evaluate(() => {
    const segment = document.querySelector('.nf-page-scope .nf-seg-code-line');
    const keyword = document.querySelector('.nf-page-scope .hljs-keyword');
    const sheet = document.querySelector('.nf-page-sheet');
    return {
      segmentBackground: segment === null ? null : getComputedStyle(segment).backgroundColor,
      keyword: keyword === null ? null : getComputedStyle(keyword).color,
      sheetBackground: sheet === null ? null : getComputedStyle(sheet).backgroundColor,
    };
  });
}

/**
 * Read the three Continuous edge states and the canvas colour.
 *
 * Contrast is computed here with the WCAG definition so the numbers in the
 * report are reproducible from the DOM the product actually painted.
 */
async function edgeStates() {
  return page.evaluate(() => {
    const channel = (value) => {
      const normalized = value / 255;
      return normalized <= 0.03928
        ? normalized / 12.92
        : ((normalized + 0.055) / 1.055) ** 2.4;
    };
    const parse = (value) => {
      const match = /^rgba?\(([^)]+)\)$/.exec(value.trim());
      if (match === null) throw new Error(`not an rgb colour: ${value}`);
      const parts = match[1].split(/[,/ ]+/).filter((part) => part.length > 0);
      return {
        rgb: [Number(parts[0]), Number(parts[1]), Number(parts[2])],
        alpha: parts.length > 3 ? Number(parts[3]) : 1,
      };
    };
    const luminance = ([red, green, blue]) =>
      0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue);
    const contrast = (left, right) => {
      const first = luminance(left);
      const second = luminance(right);
      const lighter = Math.max(first, second);
      const darker = Math.min(first, second);
      return (lighter + 0.05) / (darker + 0.05);
    };
    const canvasElement = document.querySelector('[data-canvas-panel="true"]');
    const canvas = parse(getComputedStyle(canvasElement).backgroundColor).rgb;
    const scope = '.nf-editor[data-active="true"]';
    const read = (selector) => {
      const element = document.querySelector(`${scope} ${selector}`);
      if (element === null) return null;
      const style = getComputedStyle(element);
      const stroke = style.stroke;
      const colour = parse(stroke);
      return {
        stroke,
        opacity: Number(style.opacity),
        width: Number.parseFloat(style.strokeWidth),
        dash: style.strokeDasharray,
        ratio: contrast(colour.rgb, canvas),
      };
    };
    const role = (name) => {
      const probe = document.createElement('div');
      probe.style.color = `var(${name})`;
      document.body.appendChild(probe);
      const value = getComputedStyle(probe).color;
      probe.remove();
      return value;
    };
    return {
      canvas: getComputedStyle(canvasElement).backgroundColor,
      accentStrong: role('--accent-strong'),
      edgeReference: role('--edge-reference'),
      edgeMuted: role('--edge-muted'),
      resting: read('.nf-edge-path:not(.nf-edge-active):not(.nf-edge-muted)'),
      active: read('.nf-edge-path.nf-edge-active'),
      muted: read('.nf-edge-path.nf-edge-muted'),
      reference: read('.nf-edge-reference'),
      referenceArrow: read('.nf-edge-reference-arrow'),
      referenceEdges: document.querySelectorAll(`${scope} .nf-edge-reference`).length,
      mutedEdges: document.querySelectorAll(`${scope} .nf-edge-path.nf-edge-muted`).length,
      arrowBox: (() => {
        const arrow = document.querySelector(`${scope} .nf-edge-arrow`);
        if (arrow === null) return null;
        const box = arrow.getBBox();
        return { width: box.width, height: box.height };
      })(),
    };
  });
}

async function setDensity(density) {
  await page.evaluate(async (value) => {
    const current = window.__noteforestTest.settings().app;
    await window.__noteforestTest.setSettings({
      ...current,
      page: { ...current.page, theme: { ...current.page.theme, density: value } },
    });
  }, density);
  await page.waitForFunction(
    (expected) =>
      Math.abs(window.__noteforestTest.settings().app.page.theme.density - expected) < 1e-9,
    density,
    { timeout: 10000 },
  );
}

async function setTheme(theme) {
  await page.evaluate(async (value) => {
    const current = window.__noteforestTest.settings().app;
    await window.__noteforestTest.setSettings({
      ...current,
      appearance: { ...current.appearance, theme: value },
    });
  }, theme);
  await page.waitForFunction(
    (expected) => document.documentElement.dataset.theme === expected,
    theme,
    { timeout: 10000 },
  );
}

/** Clear the mount-time editor selection through the Page Escape contract. */
async function clearSelection() {
  await page.keyboard.press('Meta+3');
  await page.waitForSelector('.nf-editor[data-active="true"] .nf-page-view');
  await page.locator('.nf-page-view').click({ position: { x: 8, y: 8 } });
  await page.keyboard.press('Escape');
  await page.waitForFunction(
    () => {
      const current = window.__noteforestTest.state();
      const runtime = current.runtimes.find((item) => item.packagePath === current.activeTab);
      return runtime?.selectedBlockId === null;
    },
    undefined,
    { timeout: 10000 },
  );
  await page.keyboard.press('Meta+2');
  await page.waitForSelector('.nf-editor[data-active="true"] .nf-page-view', {
    state: 'detached',
  });
  await page.waitForSelector('.nf-edge-path', { state: 'attached' });
}

/**
 * Wait for every edge stroke to finish its 120 ms colour transition.
 *
 * The stroke colour animates from the previous value, so a computed-style read
 * taken right after a theme or selection change would sample an interpolation.
 */
async function waitForEdgeColours({ resting, reference, muted }) {
  await page.waitForFunction(
    (expected) => {
      const scope = '.nf-editor[data-active="true"]';
      const read = (selector) => {
        const element = document.querySelector(`${scope} ${selector}`);
        return element === null ? null : getComputedStyle(element).stroke;
      };
      const probe = document.createElement('div');
      probe.style.color = 'var(--accent-strong)';
      document.body.appendChild(probe);
      const accent = getComputedStyle(probe).color;
      probe.remove();
      if (expected.resting === true && read('.nf-edge-path:not(.nf-edge-active):not(.nf-edge-muted)') !== accent) {
        return false;
      }
      if (expected.reference !== null && read('.nf-edge-reference') !== expected.reference) {
        return false;
      }
      if (expected.muted !== null) {
        const paths = [
          ...document.querySelectorAll(`${scope} .nf-edge-path.nf-edge-muted`),
        ];
        if (paths.length === 0) return false;
        if (paths.some((path) => getComputedStyle(path).stroke !== expected.muted)) {
          return false;
        }
        // The width animates on the same 120 ms clock: a colour match without a
        // settled stroke-width would still sample the selection transition.
        if (
          paths.some(
            (path) => Math.abs(Number.parseFloat(getComputedStyle(path).strokeWidth) - 1) >= 0.001,
          )
        ) {
          return false;
        }
      }
      const active = document.querySelector(`${scope} .nf-edge-path.nf-edge-active`);
      if (
        active !== null &&
        Math.abs(Number.parseFloat(getComputedStyle(active).strokeWidth) - 1.75) >= 0.001
      ) {
        return false;
      }
      return true;
    },
    { resting: resting === true, reference: reference ?? null, muted: muted ?? null },
    { timeout: 15000 },
  );
}

/**
 * One reference edge over the seeded demo: "Worked example" cross-links to
 * "Eigenvector", which already has a primary home. No new blocks, so the canvas
 * and the reference route stay inside one viewport.
 */
async function referenceFixture() {
  const ids = await page.evaluate(() => {
    const idOf = (text) => {
      const card = [...document.querySelectorAll('[data-block-card]')].find((element) =>
        element.textContent?.includes(text),
      );
      return card?.getAttribute('data-block-card') ?? null;
    };
    return { source: idOf('Worked example'), target: idOf('Eigenvector') };
  });
  assert.ok(ids.source !== null && ids.target !== null, 'demo blocks resolve');
  await addBranch(ui, {
    branchId: 'b2-reference',
    sourceBlockId: ids.source,
    targetBlockId: ids.target,
    role: 'reference',
  });
  await page.waitForSelector('[data-reference-edge-id="b2-reference"]');
  await page.waitForFunction(
    () => {
      const path = document.querySelector(
        '.nf-editor[data-active="true"] [data-reference-edge-id="b2-reference"] .nf-edge-reference',
      );
      if (path === null) return false;
      const box = path.getBoundingClientRect();
      return box.width > 1 || box.height > 1;
    },
    undefined,
    { timeout: 15000 },
  );
  await h.waitSaved();
}

describe('B2 code themes and edge contrast', () => {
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

  it('offers the four measured code themes and paints each theme surface', async () => {
    const env = ui.isolated('b2-code-themes');
    await launch('b2-code-themes');
    await openPackage(env, 'b2-code-themes', themeCodeDocument('b2-code-themes'));
    await waitCodeBlock();

    await openSettings('appearance');
    const control = await page.evaluate(() => {
      const select = document.querySelector('[data-code-theme-select]');
      return {
        value: select?.value ?? null,
        options: [...(select?.querySelectorAll('option') ?? [])].map((option) => ({
          value: option.value,
          label: option.textContent?.trim() ?? '',
        })),
        help: document
          .querySelector('[data-appearance-code-help]')
          ?.textContent?.trim() ?? null,
        paper: document
          .querySelector('[data-appearance-code-paper]')
          ?.textContent?.trim() ?? null,
        title: document
          .querySelector('[data-appearance-code-section] .nf-settings-section-title')
          ?.textContent?.trim() ?? null,
      };
    });
    assert.equal(control.value, 'auto', 'auto is the stored default and is preselected');
    assert.deepEqual(
      control.options.map((option) => option.value),
      CODE_THEME_VALUES,
      'auto first, then the four registry themes',
    );
    assert.deepEqual(
      control.options.map((option) => option.label),
      [
        'Match app theme',
        `Dark+ (dark) · ${THEMES['dark-plus'].label}`,
        `Light+ (light) · ${THEMES['light-plus'].label}`,
        `Monokai (dark) · ${THEMES.monokai.label}`,
        `One Light (light) · ${THEMES['one-light'].label}`,
      ],
      'every theme carries its computed worst role, never a typed number',
    );
    assert.equal(control.title, 'Code');
    assert.match(control.help ?? '', /Worst colour contrast/);
    assert.equal(control.paper, 'Page and PDF keep One Light.');
    await page.screenshot({ path: join(screenshotDir, 'appearance-code-theme.png') });

    // The picker is a real control: choosing a theme writes it and the root
    // attribute follows.
    await page.locator('[data-code-theme-select]').selectOption('monokai');
    await waitSavedCodeTheme('monokai');
    assert.equal(
      await page.evaluate(() => document.documentElement.dataset.codeTheme),
      'monokai',
    );
    await page.locator('[data-code-theme-select]').selectOption('auto');
    await waitSavedCodeTheme('auto');
    await closeSettings();

    const measured = [];
    for (const [id, theme] of Object.entries(THEMES)) {
      await setCodeTheme(id);
      const state = await codeBlockState();
      assert.equal(
        await page.evaluate(() => document.documentElement.dataset.codeTheme),
        id,
        `${id} is the resolved root attribute`,
      );
      assert.equal(await cssVariable('--code-surface'), theme.surface, `${id} surface token`);
      assert.equal(state.background, rgb(theme.surface), `${id} code block background`);
      assert.equal(state.color, rgb(theme.text), `${id} code block ink`);
      assert.equal(state.contentColor, rgb(theme.text), `${id} code text inherits the ink`);
      assert.equal(state.keyword, rgb(theme.keyword), `${id} keyword role`);
      // Inline code and prose never take the code surface.
      assert.notEqual(
        state.inlineCodeBackground,
        rgb(theme.surface),
        `${id} inline code keeps its own surface`,
      );
      measured.push({ id, ...state });
      await page.screenshot({ path: join(screenshotDir, `code-${id}.png`) });
    }
    // Four distinct surfaces: the registry cannot collapse to one background.
    assert.equal(new Set(measured.map((entry) => entry.background)).size, 4);

    // auto follows the app theme, so the default look is Dark+ / Light+.
    await setCodeTheme('auto');
    assert.equal(await cssVariable('--code-surface'), THEMES['dark-plus'].surface);
    await setTheme('light');
    await page.waitForFunction(
      () => document.documentElement.dataset.codeTheme === 'light-plus',
      undefined,
      { timeout: 10000 },
    );
    const autoLight = await codeBlockState();
    assert.equal(autoLight.background, rgb(THEMES['light-plus'].surface));
    assert.equal(autoLight.keyword, rgb(THEMES['light-plus'].keyword));
    await page.screenshot({ path: join(screenshotDir, 'code-auto-light.png') });
  });

  it('keeps Page and the paper on One Light while the shell theme changes', async () => {
    const env = ui.isolated('b2-paper');
    await launch('b2-paper');
    await openPackage(env, 'b2-paper', themeCodeDocument('b2-paper'));
    await waitCodeBlock();
    await showPageRead();

    const paper = await paperCodeState();
    assert.equal(paper.sheetBackground, 'rgb(255, 255, 255)', 'the paper stays light');
    assert.equal(paper.segmentBackground, 'rgb(245, 247, 249)', 'the paper code surface is fixed');
    assert.equal(paper.keyword, 'rgb(166, 38, 164)', 'the paper keeps One Light keyword');
    const baselinePages = await pageCount();
    assert.ok(baselinePages >= 1, 'the page model renders');

    for (const id of ['dark-plus', 'light-plus', 'monokai', 'one-light']) {
      await setCodeTheme(id);
      const after = await paperCodeState();
      assert.equal(
        await pageCount(),
        baselinePages,
        `${id}: the shell code theme cannot change the page count`,
      );
      assert.deepEqual(after, paper, `${id}: the paper code colours do not move`);
    }
    await page.screenshot({ path: join(screenshotDir, 'page-one-light.png') });

    // Continuous IS following the theme in the same session.
    await showContinuous();
    await waitCodeBlock();
    assert.equal(
      (await codeBlockState()).background,
      rgb(THEMES['one-light'].surface),
      'Continuous follows the chosen code theme',
    );
  });

  it('keeps Page text selection on paper ink in both shell themes (plan #7)', async () => {
    const env = ui.isolated('b2-selection');
    // Visible window: the screenshot is the selection's paint evidence.
    await launch('b2-selection', { NOTEFOREST_E2E_HIDDEN: '0' });
    await openPackage(env, 'b2-selection', themeCodeDocument('b2-selection'));
    await showPageRead();
    await ui.ensureInteractionMode('read');
    await page.waitForFunction(
      () =>
        document
          .querySelector('.nf-editor[data-active="true"] .nf-page-view')
          ?.getAttribute('data-interaction-mode') === 'read',
      undefined,
      { timeout: 10000 },
    );
    await page.waitForSelector(
      '.nf-editor[data-active="true"] .nf-page-fragment .nf-block-content',
      { timeout: 20000 },
    );

    /** Select real page text and read the used ::selection colours. */
    const selectPageText = () =>
      page.evaluate(() => {
        const view = document.querySelector('.nf-editor[data-active="true"] .nf-page-view');
        const content = view?.querySelector('.nf-page-fragment .nf-block-content');
        if (view === null || content === null || content === undefined) return null;
        const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
        let node = walker.nextNode();
        while (node !== null && (node.textContent ?? '').trim().length < 4) {
          node = walker.nextNode();
        }
        if (node === null || node.textContent === null) return null;
        const range = document.createRange();
        range.setStart(node, 0);
        range.setEnd(node, Math.min(node.textContent.length, 12));
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        const pseudo = getComputedStyle(content, '::selection');
        return {
          text: selection.toString(),
          color: pseudo.color,
          background: pseudo.backgroundColor,
        };
      });

    const settleAnimations = () =>
      page.evaluate(async () => {
        const transitions = document
          .getAnimations()
          .filter((animation) => animation.constructor.name === 'CSSTransition');
        await Promise.all(
          transitions.map((animation) => animation.finished.catch(() => undefined)),
        );
      });

    // The paper is fixed light ink under either shell theme; the selection is
    // the paper accent tint, never the shell accent and never near-white ink.
    for (const theme of ['dark', 'light']) {
      await setTheme(theme);
      const selected = await selectPageText();
      assert.ok(selected !== null, `${theme}: a page text node is selectable`);
      assert.ok(selected.text.length > 0, `${theme}: the range selects real text`);
      assert.equal(selected.color, 'rgb(26, 31, 35)', `${theme}: selection uses the paper ink`);
      assert.equal(
        selected.background,
        'rgba(47, 95, 138, 0.2)',
        `${theme}: selection uses the paper accent tint`,
      );
      await settleAnimations();
      await page.screenshot({
        path: join(screenshotDir, `page-selection-${theme}.png`),
      });
    }
  });

  it('keeps resting, reference and muted edges at 3:1 without fading', async () => {
    await launch('b2-edges');
    await ui.seedDemo();
    await clearSelection();
    await referenceFixture();
    await h.waitLayout({ blocks: 7, arrows: 3 });

    for (const [theme, expected] of [
      ['dark', { canvas: 'rgb(23, 24, 26)', muted: 'rgb(106, 115, 124)', reference: 'rgb(123, 133, 143)' }],
      ['light', { canvas: 'rgb(255, 255, 255)', muted: 'rgb(124, 134, 143)', reference: 'rgb(108, 120, 130)' }],
    ]) {
      await setTheme(theme);
      // The stroke colour transitions for 120 ms; measure the settled values.
      await waitForEdgeColours({ resting: true, reference: expected.reference });
      const resting = await edgeStates();
      assert.equal(resting.canvas, expected.canvas, `${theme} canvas`);
      assert.equal(resting.mutedEdges, 0, `${theme}: no selection leaves no muted edge`);
      assert.ok(resting.referenceEdges > 0, `${theme}: the reference edge renders`);
      assert.equal(resting.resting?.stroke, resting.accentStrong, `${theme} resting = accent`);
      assert.equal(resting.reference?.stroke, expected.reference, `${theme} reference token`);
      assert.equal(resting.edgeMuted, expected.muted, `${theme} muted token`);
      assert.equal(resting.reference?.opacity, 1, `${theme}: the reference is not faded`);
      assert.equal(resting.referenceArrow?.opacity, 1, `${theme}: the chevron is not faded`);
      assert.ok(
        (resting.reference?.dash ?? '').length > 0,
        `${theme}: the reference keeps its dash pattern`,
      );
      for (const [state, value] of [
        ['resting', resting.resting],
        ['reference', resting.reference],
      ]) {
        assert.ok(
          value !== null && value.ratio >= 3,
          `${theme} ${state} contrast ${value?.ratio?.toFixed(2)} must be >= 3`,
        );
      }
      // The reference must still read as the quieter neutral: it sits below the
      // resting accent (measured on the accent token itself, since an active
      // path only exists while something is selected).
      assert.ok(
        (await edgeRatio(resting.accentStrong, resting.canvas)) >
          (resting.reference?.ratio ?? 0),
        `${theme}: the resting accent stays above the reference`,
      );
      assert.ok(
        (resting.reference?.ratio ?? 0) > (await edgeRatio(resting.edgeMuted, resting.canvas)),
        `${theme}: the reference stays above the muted grey`,
      );
      await page.screenshot({
        path: join(screenshotDir, `edges-resting-reference-100-${theme}.png`),
      });
      // Selection: the path is active at 1.75 px, the other branches muted.
      // "Spectrum" is neither the reference source nor its target, so the
      // dashed reference keeps its neutral token in this state.
      const child = h
        .activeEditor()
        .locator('[data-block-card]', { hasText: 'Spectrum' })
        .first();
      const childId = await child.getAttribute('data-block-card');
      await child.locator('.nf-block-prose').click();
      await h.waitSelected(childId);
      await page.waitForFunction(
        () =>
          document.querySelectorAll('.nf-editor[data-active="true"] .nf-edge-path.nf-edge-muted')
            .length > 0,
        undefined,
        { timeout: 10000 },
      );
      // Widths and colours both settle after the 120 ms transition.
      await waitForEdgeColours({ muted: expected.muted });
      const selected = await edgeStates();
      // The reference is untouched by the selection elsewhere: still the neutral
      // dashed stroke, still above 3:1.
      assert.equal(selected.reference?.stroke, expected.reference, `${theme}: reference stays neutral`);
      assert.equal(selected.reference?.opacity, 1, `${theme}: reference stays full opacity`);
      assert.ok(
        (selected.reference?.ratio ?? 0) >= 3,
        `${theme} reference contrast ${selected.reference?.ratio?.toFixed(2)}`,
      );
      assert.ok(selected.mutedEdges > 0, `${theme}: unselected branches are muted`);
      assert.equal(selected.muted?.opacity, 1, `${theme}: the muted edge is not faded`);
      assert.equal(selected.muted?.stroke, expected.muted, `${theme}: muted token`);
      assert.ok(
        (selected.muted?.ratio ?? 0) >= 3,
        `${theme} muted contrast ${selected.muted?.ratio?.toFixed(2)} must be >= 3`,
      );
      assert.ok(
        (selected.active?.ratio ?? 0) >= 3,
        `${theme}: the active accent clears 3:1`,
      );
      // R6 owns the widths and the fixed arrowhead.
      assert.ok(Math.abs((selected.muted?.width ?? 0) - 1) < 0.001, `${theme}: muted width 1`);
      assert.ok(
        Math.abs((selected.active?.width ?? 0) - 1.75) < 0.001,
        `${theme}: active width 1.75`,
      );
      assert.deepEqual(selected.arrowBox, { width: 6, height: 6 }, `${theme}: 6 px arrowhead`);
      await page.screenshot({
        path: join(screenshotDir, `edges-muted-100-${theme}.png`),
      });

      if (theme === 'dark') {
        // Before/after of the muted edge: the same DOM with the retired token
        // and the retired 0.35 fade re-applied, then removed again.
        const retired = await page.addStyleTag({
          content:
            '.nf-edge-path.nf-edge-muted, .nf-edge-arrow.nf-edge-muted { stroke: #565f68; fill: #565f68; opacity: 0.35; }',
        });
        await page.waitForFunction(
          () => {
            const path = document.querySelector(
              '.nf-editor[data-active="true"] .nf-edge-path.nf-edge-muted',
            );
            return path !== null && getComputedStyle(path).opacity === '0.35';
          },
          undefined,
          { timeout: 5000 },
        );
        await page.screenshot({ path: join(screenshotDir, 'muted-before-100.png') });
        await retired.evaluate((element) => element.remove());
        await page.waitForFunction(
          () => {
            const path = document.querySelector(
              '.nf-editor[data-active="true"] .nf-edge-path.nf-edge-muted',
            );
            return path !== null && getComputedStyle(path).opacity === '1';
          },
          undefined,
          { timeout: 5000 },
        );
        await page.screenshot({ path: join(screenshotDir, 'muted-after-100.png') });
      }

      // Density is a Page setting: at 60 % the Continuous edge tokens and the
      // R6 widths are identical. The selected and idle shots below are the
      // 60 % evidence: the canvas looks the same by design, and the edges never
      // scale with density.
      await setDensity(0.6);
      await waitForEdgeColours({ muted: expected.muted });
      const dense = await edgeStates();
      assert.equal(dense.muted?.stroke, selected.muted?.stroke, `${theme}: 60 % muted stroke`);
      assert.equal(dense.reference?.stroke, selected.reference?.stroke, `${theme}: 60 % reference`);
      assert.ok(Math.abs((dense.muted?.width ?? 0) - 1) < 0.001, `${theme}: 60 % muted width`);
      assert.ok(
        (dense.muted?.ratio ?? 0) >= 3,
        `${theme}: 60 % muted contrast ${dense.muted?.ratio?.toFixed(2)}`,
      );
      await page.screenshot({
        path: join(screenshotDir, `edges-muted-60-${theme}.png`),
      });
      await clearSelection();
      const idle60 = await edgeStates();
      assert.equal(idle60.mutedEdges, 0, `${theme}: 60 % idle has no muted edge`);
      assert.equal(idle60.resting?.stroke, resting.resting?.stroke, `${theme}: 60 % resting`);
      await page.screenshot({
        path: join(screenshotDir, `edges-resting-reference-60-${theme}.png`),
      });
      await setDensity(1);
    }
  });
});

/** Contrast of one computed colour against the canvas, for the assertions above. */
async function edgeRatio(colour, canvas) {
  return page.evaluate(
    ({ colour: foreground, canvas: background }) => {
      const channel = (value) => {
        const normalized = value / 255;
        return normalized <= 0.03928
          ? normalized / 12.92
          : ((normalized + 0.055) / 1.055) ** 2.4;
      };
      const parse = (value) => {
        const match = /^rgba?\(([^)]+)\)$/.exec(value.trim());
        const parts = match[1].split(/[,/ ]+/).filter((part) => part.length > 0);
        return [Number(parts[0]), Number(parts[1]), Number(parts[2])];
      };
      const luminance = ([red, green, blue]) =>
        0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue);
      const first = luminance(parse(foreground));
      const second = luminance(parse(background));
      return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
    },
    { colour, canvas },
  );
}
}

{
// --- editor-appearance.test.mjs ---
const tempRoot = artifactsPath('editor-appearance-ui');
const outputRoot = artifactsPath('editor-appearance', 'export');
const screenshotDir = artifactsPath('editor-appearance');
const ui = createUiSession({ tempRoot });
const h = ui.harness;
const evidence = [];
let page;

const CODE_TEXT = [
  'def greeting(name):',
  '    message = "hello " + name  # greet',
  '    version = 2',
  '    return message',
].join('\n');
const CODE_FIRST_LINE = 'def greeting(name):';

const MONOKAI = {
  keyword: 'rgb(249, 38, 114)',
  string: 'rgb(230, 219, 116)',
  comment: 'rgb(117, 113, 94)',
  number: 'rgb(174, 129, 255)',
  function: 'rgb(166, 226, 46)',
};

const ONE_LIGHT = {
  keyword: 'rgb(166, 38, 164)',
  string: 'rgb(80, 161, 79)',
  comment: 'rgb(160, 161, 167)',
  number: 'rgb(152, 104, 1)',
  function: 'rgb(64, 120, 242)',
};

/**
 * B2: the default code theme is `auto`, which follows the app theme
 * (dark → Dark+, light → Light+), each on its own code surface. The classics
 * above stay in the registry and on the paper (One Light).
 */
const DARK_PLUS = {
  keyword: 'rgb(86, 156, 214)',
  string: 'rgb(206, 145, 120)',
  comment: 'rgb(106, 153, 85)',
  number: 'rgb(181, 206, 168)',
  function: 'rgb(220, 220, 170)',
};

const LIGHT_PLUS = {
  keyword: 'rgb(0, 0, 255)',
  string: 'rgb(163, 21, 21)',
  comment: 'rgb(0, 128, 0)',
  number: 'rgb(9, 134, 88)',
  function: 'rgb(121, 94, 38)',
};

async function launch(name, overrides = {}) {
  page = await ui.launch({ ...ui.isolated(name), ...overrides });
  await h.setWindowSize(1440, 900);
}

function codeBlock(id, label, text, language = 'python', anchorIds = []) {
  return {
    id,
    label,
    content: {
      type: 'doc',
      children: [
        {
          type: 'codeBlock',
          attrs: { text, language, ...(anchorIds.length === 0 ? {} : { anchorIds }) },
          children: [{ type: 'text', text }],
        },
      ],
    },
  };
}

function cell(type, text) {
  return {
    type,
    children: [paragraph(text)],
  };
}

function tableBlock(id, label) {
  return {
    id,
    label,
    content: {
      type: 'doc',
      children: [
        {
          type: 'table',
          attrs: { headerRow: true },
          children: [
            {
              type: 'tableRow',
              children: [
                cell('tableHeader', 'Name'),
                cell('tableHeader', 'Value'),
                cell('tableHeader', 'Notes'),
              ],
            },
            {
              type: 'tableRow',
              children: [
                cell('tableCell', 'alpha'),
                cell('tableCell', '1'),
                cell('tableCell', 'first row'),
              ],
            },
            {
              type: 'tableRow',
              children: [
                cell('tableCell', 'beta'),
                cell('tableCell', '2'),
                cell('tableCell', 'second row'),
              ],
            },
          ],
        },
      ],
    },
  };
}

function appearanceDocument() {
  return pageDocument({
    id: 'editor-appearance',
    title: 'Editor appearance',
    chapterTitle: 'Syntax and tables',
    blocks: [
      textBlock('ea-intro', 'Intro', 'Syntax colours and a table toolbar.'),
      codeBlock('ea-code', 'Code', CODE_TEXT, 'python', ['a-code-token']),
      textBlock('ea-child', 'Code child', 'Anchored branch from the code token.'),
      tableBlock('ea-table', 'Table'),
    ],
    anchors: [
      {
        id: 'a-code-token',
        blockId: 'ea-code',
        kind: 'code',
        selector: {
          kind: 'code',
          form: 'range',
          quote: 'greeting',
          prefix: 'def ',
          suffix: '(name):',
          occurrenceHint: 1,
          startOffset: 4,
          endOffset: 12,
          lineStart: 1,
          lineEnd: 1,
        },
        quote: 'greeting',
        codeToken: 'greeting',
        codeLine: 1,
        occurrenceHint: 1,
      },
    ],
    branches: [
      {
        id: 'ea-branch',
        sourceBlockId: 'ea-code',
        sourceAnchorId: 'a-code-token',
        targetBlockId: 'ea-child',
      },
    ],
  });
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
    { timeout: 20000 },
  );
  await page.waitForSelector('.nf-editor[data-active="true"] [data-block-card="ea-code"]');
  return packagePath;
}

function activeEditor() {
  return page.locator('.nf-editor[data-active="true"]');
}

async function tokenColors(scopeSelector) {
  return page.evaluate((scope) => {
    const container = document.querySelector(scope);
    if (container === null) return null;
    const read = (className) => {
      const element = container.querySelector(`.${className}`);
      return element === null ? null : getComputedStyle(element).color;
    };
    return {
      keyword: read('hljs-keyword'),
      string: read('hljs-string'),
      comment: read('hljs-comment'),
      number: read('hljs-number'),
      function: read('hljs-title'),
    };
  }, scopeSelector);
}

async function waitContinuousCode() {
  await page.waitForSelector(
    '.nf-editor[data-active="true"] [data-block-card="ea-code"] .hljs-keyword',
    { timeout: 20000 },
  );
  // Fence and copy chrome belong to the active block's node view; an inactive
  // block only renders static highlighted code.
  await page.locator('[data-block-card="ea-code"] .nf-code-pre').click();
  await page.waitForSelector('[data-block-card="ea-code"] .nf-code-fence-open', {
    timeout: 10000,
  });
}

async function waitTheme(theme) {
  await page.waitForFunction(
    (expected) => document.documentElement.dataset.theme === expected,
    theme,
    { timeout: 10000 },
  );
}

/** The four registry themes' own surface and ink (B2). */
const CODE_THEME_CHROME = {
  'dark-plus': { surface: '#1e1e1e', text: '#d4d4d4' },
  'light-plus': { surface: '#ffffff', text: '#000000' },
  monokai: { surface: '#272822', text: '#f8f8f2' },
  'one-light': { surface: '#fafafa', text: '#383a42' },
};

function hexToRgb(hex) {
  const value = hex.replace('#', '');
  return `rgb(${Number.parseInt(value.slice(0, 2), 16)}, ${Number.parseInt(
    value.slice(2, 4),
    16,
  )}, ${Number.parseInt(value.slice(4, 6), 16)})`;
}

/** CSSOM can serialize `#ffffff` as `#fff`; compare the same normalized hex. */
function normalizeHex(value) {
  const hex = value.trim().replace('#', '').toLowerCase();
  const full = hex.length === 3 ? hex.split('').map((char) => char + char).join('') : hex;
  return `#${full}`;
}

/**
 * Select a code theme through the real settings control and wait for the
 * resolved root attribute. `auto` resolves to the app theme's default.
 */
async function chooseCodeTheme(value, resolved) {
  await page.locator('[data-code-theme-select]').selectOption(value);
  await page.waitForFunction(
    (codeTheme) => window.__noteforestTest.settings()?.app?.appearance?.codeTheme === codeTheme,
    value,
    { timeout: 15000 },
  );
  await page.waitForFunction(
    (expected) => document.documentElement.dataset.codeTheme === expected,
    resolved,
    { timeout: 10000 },
  );
}

/** The fence row and copy chip backgrounds and ink, plus the code tokens. */
async function codeChromeState() {
  return page.evaluate(() => {
    const fence = document.querySelector('.nf-editor[data-active="true"] .nf-code-fence');
    const chip = document.querySelector('.nf-editor[data-active="true"] .nf-code-copy');
    const root = getComputedStyle(document.documentElement);
    return {
      surface: root.getPropertyValue('--code-surface').trim(),
      ink: root.getPropertyValue('--code-text').trim(),
      fenceBackground: fence === null ? null : getComputedStyle(fence).backgroundColor,
      fenceColor: fence === null ? null : getComputedStyle(fence).color,
      chipBackground: chip === null ? null : getComputedStyle(chip).backgroundColor,
      chipColor: chip === null ? null : getComputedStyle(chip).color,
      shellSurface2: root.getPropertyValue('--surface-2').trim(),
    };
  });
}

/**
 * Plan #3: in a mixed polarity pair the fence row and the copy chip follow the
 * code theme's own surface and ink, not the app-theme surface/text chrome.
 */
async function assertMixedPolarityChrome(themeId, appTheme, screenshotName) {
  const expected = CODE_THEME_CHROME[themeId];
  assert.equal(
    await page.evaluate(() => document.documentElement.dataset.theme),
    appTheme,
    `${themeId} runs on the ${appTheme} app`,
  );
  assert.equal(
    await page.evaluate(() => document.documentElement.dataset.codeTheme),
    themeId,
    `${themeId} is the resolved code theme`,
  );
  const state = await codeChromeState();
  assert.equal(
    normalizeHex(state.surface),
    normalizeHex(expected.surface),
    `${themeId} surface token`,
  );
  assert.equal(normalizeHex(state.ink), normalizeHex(expected.text), `${themeId} ink token`);
  assert.equal(
    state.fenceBackground,
    hexToRgb(expected.surface),
    `${themeId} fence sits on the code surface`,
  );
  assert.equal(
    state.fenceColor,
    hexToRgb(expected.text),
    `${themeId} fence uses the code ink`,
  );
  assert.equal(
    state.chipColor,
    hexToRgb(expected.text),
    `${themeId} copy chip uses the code ink`,
  );
  assert.notEqual(
    state.chipBackground,
    hexToRgb(state.shellSurface2),
    `${themeId} copy chip leaves the shell surface`,
  );
  await h.screenshot(resolve(screenshotDir, screenshotName), { width: 1440, height: 900 });
  return { appTheme, themeId, ...state, screenshot: screenshotName };
}

async function openSettings(pageId = 'appearance') {
  await page.waitForSelector('[data-settings-dialog="true"]', { state: 'detached' });
  await page.keyboard.press('Meta+,');
  await page.waitForSelector('[data-settings-dialog="true"]');
  await page.locator(`[data-settings-nav="${pageId}"]`).click();
  await page.locator('.nf-settings-page-title').first().waitFor();
}

async function chooseTheme(value) {
  await page.locator(`[data-appearance-theme-option="${value}"]`).click();
  await page.waitForFunction(
    (expected) => window.__noteforestTest.settings()?.app?.appearance?.theme === expected,
    value,
    { timeout: 5000 },
  );
  await waitTheme(value);
}

async function closeSettings() {
  await page.getByRole('button', { name: 'Done' }).click();
  await page.waitForSelector('[data-settings-dialog="true"]', { state: 'detached' });
}

function activePageView() {
  return page.locator('.nf-editor[data-active="true"] .nf-page-view');
}

async function waitPageRead() {
  await page.keyboard.press('Meta+3');
  await page.waitForSelector('.nf-editor[data-active="true"] .nf-page-view');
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

async function pageCount() {
  return Number(await activePageView().getAttribute('data-page-count'));
}

async function enterPageEdit() {
  await page.keyboard.press('Meta+e');
  await page.waitForFunction(
    () => document.querySelector('.nf-editor[data-active="true"] .nf-page-view')?.getAttribute('data-interaction-mode') === 'edit',
    undefined,
    { timeout: 5000 },
  );
}

function table() {
  return activeEditor().locator('.nf-block-prose table').first();
}

async function toolbarGeometry() {
  return page.evaluate(() => {
    const toolbar = document.querySelector('[data-testid="table-toolbar"]');
    if (toolbar === null) return null;
    const tableElement = document.querySelector(
      '.nf-editor[data-active="true"] .nf-block-prose table',
    );
    const headerRow = tableElement?.querySelector('tr');
    const selection = window.getSelection();
    const anchor = selection?.anchorNode ?? null;
    const cell =
      anchor === null
        ? null
        : anchor instanceof Element
          ? anchor.closest('td, th')
          : anchor.parentElement?.closest('td, th') ?? null;
    const rect = (element) =>
      element === null || element === undefined
        ? null
        : (() => {
            const bounds = element.getBoundingClientRect();
            return {
              top: bounds.top,
              bottom: bounds.bottom,
              left: bounds.left,
              right: bounds.right,
              width: bounds.width,
              height: bounds.height,
            };
          })();
    return {
      toolbar: rect(toolbar),
      table: rect(tableElement),
      headerRow: rect(headerRow),
      cell: rect(cell),
      viewport: { width: window.innerWidth, height: window.innerHeight },
      buttons: [...toolbar.querySelectorAll('button')].map((button) => ({
        action: button.dataset['action'] ?? '',
        label: button.getAttribute('aria-label') ?? '',
        pressed: button.getAttribute('aria-pressed'),
      })),
      role: toolbar.querySelector('[role="toolbar"]')?.getAttribute('role') ?? null,
      toolbarLabel: toolbar
        .querySelector('[role="toolbar"]')
        ?.getAttribute('aria-label') ?? null,
    };
  });
}

/** Wait until the toolbar is fully below the table (header caret placement). */
async function waitToolbarBelowTable() {
  await page.waitForFunction(
    () => {
      const toolbar = document.querySelector('[data-testid="table-toolbar"]');
      const tableElement = document.querySelector(
        '.nf-editor[data-active="true"] .nf-block-prose table',
      );
      if (toolbar === null || tableElement === null) return false;
      return toolbar.getBoundingClientRect().top >= tableElement.getBoundingClientRect().bottom - 1;
    },
    undefined,
    { timeout: 10000 },
  );
}

async function mockFolderDialog(folderPath) {
  await h.app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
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

async function exportPdf(folder) {
  await mockFolderDialog(folder);
  await invokeAppMenu('menu-export-pdf');
  await page.waitForSelector('[data-export-status="configure"]', { timeout: 10000 });
  await page.locator('[data-export-filename]').fill('Code palette');
  await page.locator('[data-export-choose-folder]').click();
  await page.waitForFunction(
    (expected) =>
      document.querySelector('[data-export-folder]')?.textContent?.trim() === expected,
    folder,
    { timeout: 10000 },
  );
  await page.locator('[data-export-start]').click();
  return waitExportStatus('done');
}

async function rasterizePageOne(pdfPath, prefix) {
  execFileSync(
    process.execPath,
    [resolve(root, 'scripts/raster-pdf.mjs'), pdfPath, prefix, '150', '1'],
    { stdio: 'pipe' },
  );
  const generated = `${prefix}-001.png`;
  const target = resolve(screenshotDir, 'pdf-page-1.png');
  await rename(generated, target);
  return target;
}

async function countPixelsNear(pngPath, hex, tolerance) {
  const image = await loadImage(pngPath);
  const canvas = createCanvas(image.width, image.height);
  const context = canvas.getContext('2d');
  context.drawImage(image, 0, 0);
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  const channels = [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ];
  let count = 0;
  for (let index = 0; index < data.length; index += 4) {
    const difference =
      Math.abs((data[index] ?? 0) - channels[0]) +
      Math.abs((data[index + 1] ?? 0) - channels[1]) +
      Math.abs((data[index + 2] ?? 0) - channels[2]);
    if (difference <= tolerance) count += 1;
  }
  return count;
}

function record(entry) {
  evidence.push({ at: new Date().toISOString(), ...entry });
}

describe('editor appearance phase 1', () => {
  before(async () => {
    await rm(tempRoot, { recursive: true, force: true });
    await rm(outputRoot, { recursive: true, force: true });
    await rm(screenshotDir, { recursive: true, force: true });
    await mkdir(outputRoot, { recursive: true });
    await mkdir(screenshotDir, { recursive: true });
  });

  afterEach(async () => {
    await h.quit();
  });

  after(async () => {
    await writeFile(
      resolve(outputRoot, 'editor-appearance-evidence.json'),
      JSON.stringify(evidence, null, 2),
      'utf8',
    );
    assert.deepEqual(h.pageErrors, [], `renderer errors: ${h.pageErrors.join('; ')}`);
  });

  it('keeps the code theme, the One Light paper, and the table toolbar contracted end to end', async () => {
    const env = ui.isolated('editor-appearance');
    await launch('editor-appearance');
    await openPackage(env, 'Editor appearance', appearanceDocument());
    await waitContinuousCode();

    // Dark Continuous: the auto theme is Dark+ on its own surface, and no code
    // colour reaches table text.
    const dark = await tokenColors('.nf-editor[data-active="true"]');
    assert.deepEqual(dark, DARK_PLUS);
    const tableTextColor = await page.evaluate(() => {
      const cellElement = document.querySelector(
        '.nf-editor[data-active="true"] .nf-block-prose table th',
      );
      return cellElement === null ? null : getComputedStyle(cellElement).color;
    });
    for (const color of [...Object.values(MONOKAI), ...Object.values(DARK_PLUS)]) {
      assert.notEqual(tableTextColor, color, 'table text never reads a syntax role');
    }
    await h.screenshot(resolve(screenshotDir, 'continuous-dark.png'), {
      width: 1440,
      height: 900,
    });

    // Table toolbar: a header caret places the compact bar below the table.
    await table().locator('th').first().click();
    await waitToolbarBelowTable();
    const headerGeometry = await toolbarGeometry();
    assert.ok(headerGeometry !== null);
    assert.ok(
      headerGeometry.toolbar.top >= headerGeometry.table.bottom - 1,
      `header toolbar ${headerGeometry.toolbar.top} is below the table ${headerGeometry.table.bottom}`,
    );
    assert.ok(
      headerGeometry.toolbar.height <= headerGeometry.headerRow.height + 1,
      `toolbar height ${headerGeometry.toolbar.height} <= header row ${headerGeometry.headerRow.height}`,
    );
    assert.ok(
      headerGeometry.toolbar.top >= 8 - 1 &&
        headerGeometry.toolbar.bottom <= headerGeometry.viewport.height - 8 + 1,
      'header toolbar is inside the viewport',
    );
    assert.equal(headerGeometry.role, 'toolbar');
    assert.equal(headerGeometry.toolbarLabel, 'Table');
    assert.equal(headerGeometry.buttons.length, 13, 'every table command stays reachable');
    assert.ok(
      headerGeometry.buttons.every((button) => button.label.length > 0),
      'every table command keeps an accessible name',
    );
    await h.screenshot(resolve(screenshotDir, 'table-toolbar-header.png'), {
      width: 1440,
      height: 900,
    });

    // The first body row would put an above-caret bar over the header row, so
    // it stays below the table; the keyboard path still works.
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await waitToolbarBelowTable();
    const firstBodyGeometry = await toolbarGeometry();
    assert.ok(firstBodyGeometry !== null);
    assert.ok(
      firstBodyGeometry.toolbar.top >= firstBodyGeometry.headerRow.bottom - 1,
      'a first-body-row caret keeps the bar clear of the header row',
    );
    assert.ok(
      firstBodyGeometry.toolbar.top >= 8 - 1 &&
        firstBodyGeometry.toolbar.bottom <= firstBodyGeometry.viewport.height - 8 + 1,
      'first body toolbar is inside the viewport',
    );

    // The bar is anchored to the table bottom edge, not the active cell: moving
    // the caret to a deeper body row leaves its table-relative rect unchanged.
    // (The header and first-body-row checks above already prove it is below the
    // table; this is the anti-jump assertion the old above-cell rule used to
    // express.)
    const stableOffset = firstBodyGeometry.toolbar.top - firstBodyGeometry.table.bottom;
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await waitToolbarBelowTable();
    const bodyGeometry = await toolbarGeometry();
    assert.ok(bodyGeometry !== null);
    const movedOffset = bodyGeometry.toolbar.top - bodyGeometry.table.bottom;
    assert.ok(
      Math.abs(movedOffset - stableOffset) <= 1,
      `body toolbar moved with the cell: ${movedOffset} vs ${stableOffset}`,
    );
    assert.ok(
      bodyGeometry.toolbar.top >= bodyGeometry.table.bottom - 1,
      'body toolbar stays below the table',
    );
    assert.ok(
      bodyGeometry.toolbar.top >= 8 - 1 &&
        bodyGeometry.toolbar.bottom <= bodyGeometry.viewport.height - 8 + 1,
      'body toolbar is inside the viewport',
    );

    // The source panel expands below the table and still never covers the cell.
    await table().locator('th').first().click();
    await waitToolbarBelowTable();
    await page.locator('[data-testid="table-toolbar"] [data-action="toggle-source"]').click();
    await page.waitForSelector('[data-table-source]');
    await waitToolbarBelowTable();
    assert.equal(
      await page
        .locator('[data-testid="table-toolbar"] [data-action="toggle-source"]')
        .getAttribute('aria-expanded'),
      'true',
    );
    await page.locator('[data-testid="table-toolbar"] [data-action="toggle-source"]').click();
    await page.waitForSelector('[data-table-source]', { state: 'detached' });

    // Mixed polarity on the dark app: Light+ and One Light are light code
    // themes, so the fence row and the copy chip follow their white surface and
    // dark ink instead of the dark shell chrome (plan #3).
    const mixedOnDark = [];
    for (const [id, screenshot] of [
      ['light-plus', 'mixed-light-plus-dark-app.png'],
      ['one-light', 'mixed-one-light-dark-app.png'],
    ]) {
      await openSettings();
      await chooseCodeTheme(id, id);
      await closeSettings();
      await waitContinuousCode();
      mixedOnDark.push(await assertMixedPolarityChrome(id, 'dark', screenshot));
    }
    // Back to auto: Dark+ on the dark app, the same-polarity look.
    await openSettings();
    await chooseCodeTheme('auto', 'dark-plus');
    await closeSettings();
    await waitContinuousCode();

    // Light Continuous: the auto theme is Light+ on its own white surface.
    await openSettings();
    await chooseTheme('light');
    await closeSettings();
    await waitContinuousCode();
    const light = await tokenColors('.nf-editor[data-active="true"]');
    assert.deepEqual(light, LIGHT_PLUS);
    await h.screenshot(resolve(screenshotDir, 'continuous-light.png'), {
      width: 1440,
      height: 900,
    });

    // Mixed polarity on the light app: Dark+ and Monokai are dark code themes,
    // so the fence row and the copy chip follow their dark surface and light
    // ink instead of the light shell chrome (plan #3).
    const mixedOnLight = [];
    for (const [id, screenshot] of [
      ['monokai', 'mixed-monokai-light-app.png'],
      ['dark-plus', 'mixed-dark-plus-light-app.png'],
    ]) {
      await openSettings();
      await chooseCodeTheme(id, id);
      await closeSettings();
      await waitContinuousCode();
      mixedOnLight.push(await assertMixedPolarityChrome(id, 'light', screenshot));
    }
    // Back to auto: Light+ on the light app, the same-polarity look.
    await openSettings();
    await chooseCodeTheme('auto', 'light-plus');
    await closeSettings();
    await waitContinuousCode();

    // Page Read renders the same highlighted segments, the code-token anchor,
    // and real selectable text.
    await waitPageRead();
    const pagesLight = await pageCount();
    assert.ok(pagesLight >= 1);
    assert.ok((await activePageView().locator('.hljs-keyword').count()) > 0);
    const pageColors = await tokenColors('.nf-editor[data-active="true"] .nf-page-view');
    assert.deepEqual(pageColors, ONE_LIGHT);
    const anchorSpan = activePageView().locator('[data-anchor-id="a-code-token"]');
    await anchorSpan.first().waitFor();
    assert.equal(await anchorSpan.count(), 1, 'one anchor span per code token occurrence');
    assert.equal((await anchorSpan.first().innerText()).trim(), 'greeting');
    assert.ok(
      (await anchorSpan.first().boundingBox())?.width > 0,
      'the Page code anchor has a real rectangle',
    );
    assert.match(
      await activePageView().locator('.nf-code-line').first().innerText(),
      /def greeting\(name\):/,
      'Page code keeps real text',
    );
    assert.equal(await activePageView().locator('[data-code-block]').count(), 0);
    await h.screenshot(resolve(screenshotDir, 'page-read.png'), {
      width: 1440,
      height: 900,
    });

    // Page Edit uses the same One Light roles on the paper.
    await enterPageEdit();
    const codeFragment = activePageView().locator(
      '.nf-page-fragment[data-fragment-block="ea-code"]',
    ).first();
    await codeFragment.dblclick();
    const overlay = page.locator('[data-page-edit-overlay]');
    await overlay.waitFor({ timeout: 5000 });
    await overlay.locator('.hljs-keyword').first().waitFor();
    const editColors = await tokenColors('[data-page-edit-overlay]');
    assert.deepEqual(editColors, ONE_LIGHT);
    await page.keyboard.press('Escape');
    await overlay.waitFor({ state: 'detached' });

    // Switching the app back to dark never recolours the paper.
    await ui.ensureInteractionMode('read');
    await openSettings();
    await chooseTheme('dark');
    await closeSettings();
    await waitTheme('dark');
    await waitPageRead();
    assert.equal(await pageCount(), pagesLight, 'theme switching leaves pagination unchanged');
    const paperOnDark = await tokenColors('.nf-editor[data-active="true"] .nf-page-view');
    assert.deepEqual(paperOnDark, ONE_LIGHT, 'the fixed-light paper stays One Light');

    // PDF: same page count, real text, and One Light colour in the raster.
    const folder = resolve(outputRoot, 'pdf');
    await mkdir(folder, { recursive: true });
    const state = await exportPdf(folder);
    assert.equal(state.status, 'done');
    assert.equal(state.pageCount, pagesLight, 'PDF page count equals the Page model');
    const outputPath = resolve(folder, 'Code palette.pdf');
    assert.equal(state.outputPath, outputPath);
    const pdf = await inspectPdfFile(outputPath);
    assert.equal(pdf.pageCount, pagesLight);
    assert.ok(textContains(pdf.text, CODE_FIRST_LINE), 'code text is real in the PDF');
    assert.ok(textContains(pdf.text, 'Anchored branch from the code token.'));
    const rasterPath = await rasterizePageOne(resolve(outputPath), resolve(screenshotDir, 'raw-page'));
    const oneLightKeywordPixels = await countPixelsNear(rasterPath, '#a626a4', 60);
    const monokaiKeywordPixels = await countPixelsNear(rasterPath, '#f92672', 20);
    assert.ok(
      oneLightKeywordPixels > 20,
      `the PDF prints One Light keyword colour (${oneLightKeywordPixels} px)`,
    );
    assert.equal(monokaiKeywordPixels, 0, 'the fixed-light PDF never prints Monokai');
    record({
      case: 'appearance',
      pages: pagesLight,
      pdfPages: pdf.pageCount,
      oneLightKeywordPixels,
      monokaiKeywordPixels,
      dark,
      light,
      pageColors,
      editColors,
      paperOnDark,
      mixedOnDark,
      mixedOnLight,
      headerToolbar: headerGeometry,
      bodyToolbar: bodyGeometry,
    });
  });
});
}
