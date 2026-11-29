import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, readFile, rm, stat, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { artifactsPath, waitUntil } from '../support/harness.mjs';
import { createUiSession } from '../support/ui-session.mjs';
import { multiPageBlocksDocument, writePagePackage } from '../support/page-fixtures.mjs';

{
// --- m4e1-settings-platform.test.mjs ---
const tempRoot = artifactsPath('m4e1-ui');
const screenshotDir = artifactsPath('m4e1-settings');
const ui = createUiSession({ tempRoot });
const h = ui.harness;
let page;

async function launch(name, env) {
  page = await ui.launch({ ...(env ?? ui.isolated(name)), NOTEFOREST_E2E_HIDDEN: '1' });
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
    { timeout: 30000 },
  );
  await ui.ensureInteractionMode('read');
}

async function openSettingsWithShortcut() {
  await page.waitForSelector('[data-settings-dialog="true"]', { state: 'detached' });
  await page.keyboard.press('Meta+,');
  await page.waitForSelector('[data-settings-dialog="true"]');
  assert.equal(await page.locator('.nf-settings-heading').innerText(), 'Settings');
  // ⌘, opens General; the density lens lives on the Page page.
  assert.equal(
    await page.locator('[data-settings-nav="general"]').getAttribute('aria-current'),
    'page',
    '⌘, lands on General',
  );
  await page.locator('[data-settings-nav="page"]').click();
  await page.waitForSelector('[data-page-density-section="true"]');
}

async function openSettingsFromPalette() {
  await page.waitForSelector('[data-settings-dialog="true"]', { state: 'detached' });
  await page.keyboard.press('Meta+k');
  await page.waitForSelector('.nf-palette');
  await page.getByRole('option', { name: /Settings/ }).click();
  await page.waitForSelector('[data-settings-dialog="true"]');
  await page.locator('[data-settings-nav="page"]').click();
  await page.waitForSelector('[data-page-density-section="true"]');
}

async function closeSettings() {
  await page.getByRole('button', { name: 'Done' }).click();
  await page.waitForSelector('[data-settings-dialog="true"]', { state: 'detached' });
}

async function densityDraftValue() {
  return (await page.locator('[data-page-density-value]').textContent())?.trim();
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

async function settingsOnDisk(env) {
  return JSON.parse(
    await readFile(join(env.NOTEFOREST_APP_SUPPORT, 'settings.json'), 'utf8'),
  );
}

async function documentSettingsOnDisk(env) {
  return JSON.parse(
    await readFile(join(env.NOTEFOREST_APP_SUPPORT, 'document-settings.json'), 'utf8'),
  );
}

async function sessionOnDisk(env) {
  return JSON.parse(
    await readFile(join(env.NOTEFOREST_APP_SUPPORT, 'shell-session.json'), 'utf8'),
  );
}

function activePageView() {
  return page.locator('.nf-editor[data-active="true"] .nf-page-view');
}

async function pageDensity() {
  return Number(await activePageView().getAttribute('data-page-density'));
}

async function viewZoom(packagePath) {
  return page.evaluate(
    (path) => window.__noteforestTest.viewState()[path]?.zoom ?? null,
    packagePath,
  );
}

async function appSettings() {
  return page.evaluate(() => window.__noteforestTest.settings());
}

describe('M4e1 settings platform', () => {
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

  it('opens Settings with zero documents and keeps global controls usable (S2-1)', async () => {
    const env = ui.isolated('m4e1-no-document');
    await launch('m4e1-no-document', env);
    assert.deepEqual((await h.state()).tabs, [], 'the session starts with no documents');

    await openSettingsWithShortcut();
    const documentScope = page.locator('[data-page-scope-option="document"]');
    assert.equal(await documentScope.isDisabled(), true, 'document scope is disabled');
    assert.equal(
      await documentScope.getAttribute('title'),
      'Open a note to override Page settings.',
      'the disabled document scope explains why in one line',
    );
    assert.equal(
      await page.locator('[data-page-density-slider]').isEnabled(),
      true,
      'the global density control is usable',
    );

    // Instant save: the slider writes the global default with no Apply button.
    const slider = page.locator('[data-page-density-slider]');
    await slider.focus();
    await slider.press('ArrowLeft');
    await slider.press('ArrowLeft');
    await slider.press('ArrowLeft');
    assert.equal(await densityDraftValue(), '85%');
    assert.equal(await page.locator('[data-page-density-apply]').count(), 0);
    assert.equal(await page.locator('[data-page-density-cancel]').count(), 0);
    await waitSavedGlobal(85);
    assert.equal(
      await page.locator('[data-settings-status]').getAttribute('data-settings-status'),
      'saved',
    );
    await page.screenshot({ path: join(screenshotDir, 'settings-no-document.png') });
    await closeSettings();
    const stored = await settingsOnDisk(env);
    assert.equal(stored.page.theme.density, 0.85, 'the global default was written');
    assert.equal(stored.settingsVersion, 5);

    // The palette path reaches the same app-level Settings surface.
    await openSettingsFromPalette();
    assert.equal(await densityDraftValue(), '85%');
    await closeSettings();

    // A document opened later inherits the global default.
    const packagePath = await openPackage(env, 'settings-inherit', multiPageBlocksDocument(12));
    await showPageRead();
    await page.waitForFunction(
      () =>
        document
          .querySelector('.nf-editor[data-active="true"] .nf-page-view')
          ?.getAttribute('data-page-density') === '85',
      undefined,
      { timeout: 30000 },
    );
    assert.equal(await pageDensity(), 85, 'a new document uses the global default');
    assert.equal(packagePath, (await h.state()).activeTab);
  });

  it('keeps a per-document override across close, quit, and reopen (S2-2)', async () => {
    const env = ui.isolated('m4e1-override');
    await launch('m4e1-override', env);
    const packagePath = await openPackage(env, 'settings-override', multiPageBlocksDocument(24));
    await showPageRead();
    assert.equal(await pageDensity(), 100);

    // S2-6: Continuous zoom still works, per document, and no settings zoom
    // control exists alongside it.
    await page.keyboard.press('Meta+2');
    await page.keyboard.press('Meta+=');
    assert.equal(await viewZoom(packagePath), 1.1, 'Continuous zoom changed for this document');
    const continuousSettings = (await appSettings()).app.continuous;
    assert.equal(continuousSettings.zoom, undefined, 'no global zoom setting');
    assert.equal(continuousSettings.viewState, undefined, 'no global view state');
    await showPageRead();

    await openSettingsWithShortcut();
    // Switching scope alone is not a write and creates no override.
    await page.locator('[data-page-scope-option="document"]').click();
    assert.equal(
      (await appSettings()).pageOverrides[packagePath],
      undefined,
      'scope switch creates no override',
    );
    const slider = page.locator('[data-page-density-slider]');
    await slider.focus();
    await slider.press('ArrowLeft');
    await slider.press('ArrowLeft');
    await slider.press('ArrowLeft');
    await slider.press('ArrowLeft');
    assert.equal(await densityDraftValue(), '80%');
    await waitSavedOverride(packagePath, 80);
    assert.equal(
      await page.locator('[data-page-density-override]').count(),
      1,
      'the override dot appears in document scope',
    );
    await closeSettings();
    await page.waitForFunction(
      () =>
        document
          .querySelector('.nf-editor[data-active="true"] .nf-page-view')
          ?.getAttribute('data-page-density') === '80',
      undefined,
      { timeout: 30000 },
    );
    assert.equal(
      (await appSettings()).app.page.theme.density,
      1,
      'the global default is unchanged',
    );

    const documentId = JSON.parse(
      await readFile(join(packagePath, 'document.json'), 'utf8'),
    ).id;
    const durable = await documentSettingsOnDisk(env);
    assert.deepEqual(
      durable.entries.find((entry) => entry.documentId === documentId)?.page,
      { theme: { density: 0.8 } },
    );
    await page.evaluate(() => window.__noteforestTest.flushSession());
    assert.equal(
      (await sessionOnDisk(env)).tabs.find((tab) => tab.packagePath === packagePath)
        ?.pageSettingsOverride,
      undefined,
      'the override is not in the session',
    );

    // Close the tab, quit, relaunch with the same app-support, reopen.
    await page.keyboard.press('Meta+w');
    await page.waitForFunction(
      () => window.__noteforestTest.state().tabs.length === 0,
      undefined,
      { timeout: 10000 },
    );
    await h.quit();

    await launch('m4e1-override', env);
    assert.deepEqual((await h.state()).tabs, [], 'the reopened app starts with no tabs');
    // Open the exact original package (not a freshly written fixture).
    const reopened = await page.evaluate(
      (path) => window.__noteforestTest.openPath(path),
      packagePath,
    );
    assert.equal(reopened, true, 'the original package reopens');
    await page.waitForFunction(
      (path) => window.__noteforestTest.state().activeTab === path,
      packagePath,
      { timeout: 10000 },
    );
    await showPageRead();
    await page.waitForFunction(
      () =>
        document
          .querySelector('.nf-editor[data-active="true"] .nf-page-view')
          ?.getAttribute('data-page-density') === '80',
      undefined,
      { timeout: 30000 },
    );
    assert.equal(await pageDensity(), 80, 'the per-document override survived restart');
    const restored = await appSettings();
    assert.equal(restored.pageOverrides[packagePath]?.theme?.density, 0.8);
    assert.deepEqual(
      restored.documentSettings.find((entry) => entry.documentId === documentId)?.page,
      { theme: { density: 0.8 } },
    );
  });

  it('backs up a corrupt settings.json and warns in Settings', async () => {
    const env = ui.isolated('m4e1-corrupt');
    await mkdir(env.NOTEFOREST_APP_SUPPORT, { recursive: true });
    await writeFile(
      join(env.NOTEFOREST_APP_SUPPORT, 'settings.json'),
      '{not json',
      'utf8',
    );
    await launch('m4e1-corrupt', env);
    await openSettingsWithShortcut();
    await page.waitForSelector('[data-settings-warning="corrupt"]');
    const warning = await page.locator('[data-settings-warning="corrupt"]').innerText();
    assert.match(warning, /couldn’t be read/i);
    const entries = await import('node:fs/promises').then((fs) =>
      fs.readdir(env.NOTEFOREST_APP_SUPPORT),
    );
    const backup = entries.find((name) => /^settings\.corrupt-.*\.json$/.test(name));
    assert.ok(backup, `a corrupt backup exists: ${entries.join(', ')}`);
    assert.equal(
      await readFile(join(env.NOTEFOREST_APP_SUPPORT, backup), 'utf8'),
      '{not json',
    );
    // The damaged file was not replaced by the read.
    assert.equal(
      await readFile(join(env.NOTEFOREST_APP_SUPPORT, 'settings.json'), 'utf8'),
      '{not json',
    );

    // UI Sentinel F3: an ordinary change must not overwrite the corrupt file.
    // The write is refused, the footer never claims success, and the warning and
    // backup stay exactly as they were.
    const slider = page.locator('[data-page-density-slider]');
    await slider.focus();
    await slider.press('ArrowLeft');
    await page.waitForSelector('[data-settings-save-error="true"]', { timeout: 15000 });
    assert.equal(
      await page.locator('[data-settings-status]').getAttribute('data-settings-status'),
      'error',
      'a refused write is never reported as saved',
    );
    assert.equal(
      (
        await page.locator('[data-settings-save-error="true"]').innerText()
      ).trim(),
      'Settings couldn’t be read. Reset them to the defaults.',
      'the refusal says the settings cannot be read and what to do',
    );
    assert.equal(
      await page.locator('[data-settings-warning="corrupt"]').isVisible(),
      true,
      'the corrupt warning stays visible',
    );
    assert.equal(
      await readFile(join(env.NOTEFOREST_APP_SUPPORT, 'settings.json'), 'utf8'),
      '{not json',
      'the ordinary change left the corrupt bytes untouched',
    );
    assert.equal(
      await readFile(join(env.NOTEFOREST_APP_SUPPORT, backup), 'utf8'),
      '{not json',
      'the corrupt backup is untouched',
    );

    // The explicit Reset is the only path that replaces the file.
    await page.locator('[data-settings-reset="true"]').click();
    await page.waitForSelector('[data-settings-warning="corrupt"]', { state: 'detached' });
    await page.waitForFunction(
      () => window.__noteforestTest.settings().saveState.status === 'saved',
      undefined,
      { timeout: 15000 },
    );
    assert.equal(
      await page.locator('[data-settings-status]').getAttribute('data-settings-status'),
      'saved',
      'the successful reset reports saved',
    );
    const resetBytes = await readFile(join(env.NOTEFOREST_APP_SUPPORT, 'settings.json'), 'utf8');
    const resetFile = JSON.parse(resetBytes);
    assert.equal(resetFile.settingsVersion, 5, 'the reset writes a valid current file');
    assert.equal(resetFile.page.theme.density, 1, 'the reset restores the product defaults');
    assert.equal(
      await readFile(join(env.NOTEFOREST_APP_SUPPORT, backup), 'utf8'),
      '{not json',
      'a successful reset keeps the corrupt evidence',
    );

    // Once the file is valid again, ordinary changes save.
    await slider.focus();
    await slider.press('ArrowLeft');
    await waitUntil(async () => {
      try {
        const stored = JSON.parse(
          await readFile(join(env.NOTEFOREST_APP_SUPPORT, 'settings.json'), 'utf8'),
        );
        return stored.page?.theme?.density === 0.95;
      } catch {
        return false;
      }
    }, 'the post-reset change is written', 15000);
    assert.equal(await page.locator('[data-settings-warning="corrupt"]').count(), 0);
    await closeSettings();
  });

  it('shows a failed settings write instead of a false saved state', async () => {
    const env = ui.isolated('m4e1-write-failure');
    await launch('m4e1-write-failure', env);
    await openSettingsWithShortcut();
    const slider = page.locator('[data-page-density-slider]');
    await slider.focus();

    // Make the app-support directory read-only so the atomic temp file cannot
    // be created before the debounced write starts. The UI must not claim
    // success.
    const before = (await stat(env.NOTEFOREST_APP_SUPPORT)).mode & 0o777;
    await chmod(env.NOTEFOREST_APP_SUPPORT, 0o500);
    try {
      await slider.press('ArrowLeft');
      await page.waitForSelector('[data-settings-save-error="true"]', { timeout: 15000 });
      assert.equal(
        await page.locator('[data-page-density-saved="true"]').count(),
        0,
        'no success note after a failed write',
      );
      assert.equal(
        await page.locator('[data-settings-status]').getAttribute('data-settings-status'),
        'error',
      );
    } finally {
      await chmod(env.NOTEFOREST_APP_SUPPORT, before);
    }

    // Retry succeeds once the directory is writable again.
    await page.locator('[data-settings-retry="true"]').click();
    await waitSavedGlobal(95);
    assert.equal(
      await page.locator('[data-settings-save-error="true"]').count(),
      0,
      'the error clears after the retry',
    );
    await closeSettings();
    const stored = await settingsOnDisk(env);
    assert.equal(stored.page.theme.density, 0.95);
  });
});
}

{
// --- ui-settings-recovery.test.mjs ---
const tempRoot = artifactsPath('ui-settings-recovery-ui');
const screenshotDir = artifactsPath('ui-settings-recovery');
const ui = createUiSession({ tempRoot });
const h = ui.harness;
let page;

async function launch(name, env) {
  page = await ui.launch({ ...(env ?? ui.isolated(name)), NOTEFOREST_E2E_HIDDEN: '1' });
  await h.setWindowSize(1440, 900);
}

function appSupport(env, name) {
  return join(env.NOTEFOREST_APP_SUPPORT, name);
}

async function openSettings() {
  await page.waitForSelector('[data-settings-dialog="true"]', { state: 'detached' });
  await page.keyboard.press('Meta+,');
  await page.waitForSelector('[data-settings-dialog="true"]');
  assert.equal(await page.locator('.nf-settings-heading').innerText(), 'Settings');
}

async function openDataPage() {
  await page.locator('[data-settings-nav="data"]').click();
  await page.waitForSelector('[data-settings-file-status]');
}

async function closeSettings() {
  await page.locator('[data-settings-done="true"]').click();
  await page.waitForSelector('[data-settings-dialog="true"]', { state: 'detached' });
}

async function appSettings() {
  return page.evaluate(() => window.__noteforestTest.settings());
}

async function waitSettingsState(key, state) {
  await page.waitForFunction(
    ({ key: field, state: expected }) =>
      window.__noteforestTest.settings()[field]?.state === expected,
    { key, state },
    { timeout: 15000 },
  );
}

async function fileNames(directory) {
  return readdir(directory);
}

describe('settings data recovery', () => {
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

  it('keeps global recovery reachable after Dismiss and resets a corrupt file (S3-2)', async () => {
    const env = ui.isolated('recovery-global-corrupt');
    await mkdir(env.NOTEFOREST_APP_SUPPORT, { recursive: true });
    await writeFile(appSupport(env, 'settings.json'), '{not json', 'utf8');
    await launch('recovery-global-corrupt', env);

    await openSettings();
    await page.waitForSelector('[data-settings-warning="corrupt"]');
    assert.match(
      await page.locator('[data-settings-warning="corrupt"]').innerText(),
      /couldn’t be read/i,
    );

    // Dismiss hides the banner only; the status stays corrupt in the store.
    await page.locator('[data-settings-dismiss-warning="true"]').click();
    await page.waitForSelector('[data-settings-warning="corrupt"]', { state: 'detached' });
    const dismissed = await appSettings();
    assert.equal(dismissed.settingsStatus.state, 'corrupt');
    assert.equal(dismissed.dismissedWarnings.global, true);

    // Data & About always exposes the real state and the recovery action.
    await openDataPage();
    assert.equal(
      await page.locator('[data-settings-file-status]').getAttribute('data-settings-file-status'),
      'corrupt',
    );
    await page.locator('[data-settings-file-message="true"] summary').click();
    assert.match(
      await page.locator('[data-settings-file-message="true"] [data-details-value]').innerText(),
      /JSON|Unexpected|Unexpected token/i,
    );
    assert.match(
      await page.locator('[data-settings-backup-path="true"]').innerText(),
      /settings\.corrupt-/,
    );
    assert.equal(await page.locator('[data-settings-reset-file="true"]').count(), 1);
    await h.screenshot(join(screenshotDir, 'global-corrupt-data-page.png'));

    // Repairing the file while the banner is dismissed must not be the only
    // path: reopening Settings keeps the status and Reset.
    await closeSettings();
    await openSettings();
    assert.equal(await page.locator('[data-settings-warning="corrupt"]').count(), 0);
    await openDataPage();
    assert.equal(
      await page.locator('[data-settings-file-status]').getAttribute('data-settings-file-status'),
      'corrupt',
    );

    const backupsBefore = (await fileNames(env.NOTEFOREST_APP_SUPPORT)).filter((name) =>
      /^settings\.corrupt-.*\.json$/.test(name),
    );
    assert.equal(backupsBefore.length, 1);

    await page.locator('[data-settings-reset-file="true"]').click();
    await waitSettingsState('settingsStatus', 'ok');
    assert.equal(
      await page.locator('[data-settings-file-status]').getAttribute('data-settings-file-status'),
      'ok',
    );
    assert.equal(await page.locator('[data-settings-reset-file="true"]').count(), 0);
    assert.equal((await appSettings()).saveState.status, 'saved');

    const stored = JSON.parse(await readFile(appSupport(env, 'settings.json'), 'utf8'));
    assert.equal(stored.settingsVersion, 5, 'the reset writes a valid current file');
    assert.equal(stored.page.theme.density, 1, 'the reset restores the product defaults');
    assert.equal(
      await readFile(appSupport(env, backupsBefore[0]), 'utf8'),
      '{not json',
      'the successful reset keeps the damaged copy',
    );
  });

  it('offers Reset for an unreadable settings.json and replaces it (S3-2)', async () => {
    const env = ui.isolated('recovery-global-unreadable');
    await mkdir(env.NOTEFOREST_APP_SUPPORT, { recursive: true });
    const settingsPath = appSupport(env, 'settings.json');
    await writeFile(settingsPath, JSON.stringify({ settingsVersion: 2 }), 'utf8');
    await chmod(settingsPath, 0o000);
    await launch('recovery-global-unreadable', env);

    await openSettings();
    await page.waitForSelector('[data-settings-warning="unreadable"]');
    assert.match(
      await page.locator('[data-settings-warning="unreadable"]').innerText(),
      /couldn’t be read/i,
    );
    await openDataPage();
    assert.equal(
      await page.locator('[data-settings-file-status]').getAttribute('data-settings-file-status'),
      'unreadable',
    );
    assert.equal(await page.locator('[data-settings-reset-file="true"]').count(), 1);

    await page.locator('[data-settings-reset-file="true"]').click();
    await waitSettingsState('settingsStatus', 'ok');
    const stored = JSON.parse(await readFile(settingsPath, 'utf8'));
    assert.equal(stored.settingsVersion, 5);
    assert.equal(stored.page.theme.density, 1);
    assert.deepEqual(stored.appearance, {
      theme: 'dark',
      accent: 'blue',
      uiScale: 1,
      uiFont: 'system',
      codeFont: 'jetbrains',
      // B2: the code theme is part of the appearance namespace and the reset
      // writes the product default (`auto`).
      codeTheme: 'auto',
    });
  });

  it('keeps the warning and shows the error when a global reset fails (S3-2)', async () => {
    const env = ui.isolated('recovery-global-failure');
    await mkdir(env.NOTEFOREST_APP_SUPPORT, { recursive: true });
    // A directory at the settings path is unreadable and cannot be replaced by
    // the atomic rename, so the explicit reset must report failure.
    await mkdir(appSupport(env, 'settings.json'));
    await launch('recovery-global-failure', env);

    await openSettings();
    await page.waitForSelector('[data-settings-warning="unreadable"]');
    await openDataPage();
    await page.locator('[data-settings-reset-file="true"]').click();
    await page.waitForSelector('[data-settings-file-recovery-error="true"]', {
      timeout: 15000,
    });
    assert.match(
      await page.locator('[data-settings-file-recovery-error="true"]').innerText(),
      /Settings weren’t reset\./,
    );
    // Not a false success: status, banner, and file are unchanged.
    assert.equal(
      await page.locator('[data-settings-file-status]').getAttribute('data-settings-file-status'),
      'unreadable',
    );
    assert.equal(await page.locator('[data-settings-warning="unreadable"]').count(), 1);
    assert.equal((await stat(appSupport(env, 'settings.json'))).isDirectory(), true);
    assert.equal((await appSettings()).saveState.status, 'error');

    // The warning and action survive: once the cause is gone the same Reset
    // succeeds, so the failure never left a false "saved" state behind.
    await rm(appSupport(env, 'settings.json'), { recursive: true, force: true });
    await page.locator('[data-settings-reset-file="true"]').click();
    await waitSettingsState('settingsStatus', 'ok');
    const stored = JSON.parse(await readFile(appSupport(env, 'settings.json'), 'utf8'));
    assert.equal(stored.settingsVersion, 5);
    assert.equal((await appSettings()).saveState.status, 'saved');
  });

  it('resets a corrupt document map with confirmation and leaves note content intact (S3-13)', async () => {
    const env = ui.isolated('recovery-map-reset');
    await mkdir(env.NOTEFOREST_APP_SUPPORT, { recursive: true });
    const packagePath = await writePagePackage(
      env.NOTEFOREST_LIBRARY,
      'recovery-map-reset',
      multiPageBlocksDocument(8),
    );
    const noteBefore = await readFile(join(packagePath, 'document.json'), 'utf8');
    const documentId = JSON.parse(noteBefore).id;
    await writeFile(appSupport(env, 'document-settings.json'), '{broken', 'utf8');
    await launch('recovery-map-reset', env);

    const opened = await page.evaluate(
      (path) => window.__noteforestTest.openPath(path),
      packagePath,
    );
    assert.equal(opened, true, 'the fixture package opens');
    await page.waitForFunction(
      (path) => window.__noteforestTest.state().activeTab === path,
      packagePath,
      { timeout: 10000 },
    );
    await page.waitForSelector('.nf-editor[data-active="true"] [data-block-card]');

    await openSettings();
    await page.waitForSelector('[data-document-settings-warning="corrupt"]');
    await page.locator('[data-document-settings-dismiss-warning="true"]').click();
    await page.waitForSelector('[data-document-settings-warning="corrupt"]', {
      state: 'detached',
    });
    assert.equal((await appSettings()).documentSettingsStatus.state, 'corrupt');
    assert.equal((await appSettings()).dismissedWarnings.document, true);

    await openDataPage();
    assert.equal(
      await page
        .locator('[data-document-settings-file-status]')
        .getAttribute('data-document-settings-file-status'),
      'corrupt',
    );
    // No valid backup exists, so Restore is not offered; Reset is.
    assert.equal(await page.locator('[data-document-settings-restore="true"]').count(), 0);
    assert.equal(await page.locator('[data-document-settings-reset="true"]').count(), 1);

    // While the map is corrupt an ordinary override is refused on disk.
    await page.evaluate(
      (path) =>
        window.__noteforestTest.setPageSettingsOverride(path, {
          theme: { density: 0.8 },
        }),
      packagePath,
    );
    assert.equal((await appSettings()).saveState.status, 'error');
    assert.equal(
      await readFile(appSupport(env, 'document-settings.json'), 'utf8'),
      '{broken',
      'an ordinary override never overwrites a corrupt map',
    );

    // Reset is never implicit: it needs the in-app confirmation and names scope.
    await page.locator('[data-document-settings-reset="true"]').click();
    await page.waitForSelector('[data-document-settings-confirm-panel="reset"]');
    assert.match(
      await page.locator('[data-document-settings-confirm-panel="reset"]').innerText(),
      /This removes every Page override\. The note is not changed\./,
    );
    await h.screenshot(join(screenshotDir, 'document-map-reset-confirm.png'));
    await page.locator('[data-document-settings-confirm="reset"]').click();
    await waitSettingsState('documentSettingsStatus', 'ok');

    const store = await appSettings();
    assert.deepEqual(store.documentSettings, [], 'in-memory entries are cleared');
    assert.deepEqual(store.pageOverrides, {}, 'in-memory overrides are cleared');
    assert.deepEqual(store.dismissedWarnings.document, false);
    assert.equal(store.saveState.status, 'saved');

    const map = JSON.parse(await readFile(appSupport(env, 'document-settings.json'), 'utf8'));
    assert.equal(map.version, 1);
    assert.deepEqual(map.entries, [], 'the on-disk map is empty');
    const names = await fileNames(env.NOTEFOREST_APP_SUPPORT);
    const backup = names.find((name) => /^document-settings\.backup-.*\.json$/.test(name));
    assert.ok(backup, `a backup of the corrupt map exists: ${names.join(', ')}`);
    assert.equal(
      await readFile(appSupport(env, backup), 'utf8'),
      '{broken',
      'the corrupt bytes are preserved',
    );
    const corrupt = names.find((name) => /^document-settings\.corrupt-.*\.json$/.test(name));
    assert.ok(corrupt, 'the read-time corrupt copy is kept too');

    // Note content is untouched.
    assert.equal(await readFile(join(packagePath, 'document.json'), 'utf8'), noteBefore);

    // Saves work again after the explicit reset.
    await page.evaluate(
      (path) =>
        window.__noteforestTest.setPageSettingsOverride(path, {
          theme: { density: 0.8 },
        }),
      packagePath,
    );
    await page.waitForFunction(
      () => window.__noteforestTest.settings().saveState.status === 'saved',
      undefined,
      { timeout: 15000 },
    );
    const saved = JSON.parse(
      await readFile(appSupport(env, 'document-settings.json'), 'utf8'),
    );
    assert.equal(saved.entries.length, 1);
    assert.equal(saved.entries[0].documentId, documentId);
    assert.deepEqual(saved.entries[0].page, { theme: { density: 0.8 } });
  });

  it('restores the newest valid document map backup over a corrupt map (S3-13)', async () => {
    const env = ui.isolated('recovery-map-restore');
    await mkdir(env.NOTEFOREST_APP_SUPPORT, { recursive: true });
    await writeFile(appSupport(env, 'document-settings.json'), '{broken', 'utf8');
    const backupName = 'document-settings.backup-2026-01-01T00-00-00-000Z.json';
    const restoredEntry = {
      documentId: 'restored-doc',
      packagePath: '/restored/doc',
      page: { theme: { density: 0.85 } },
    };
    await writeFile(
      appSupport(env, backupName),
      JSON.stringify({ version: 1, entries: [restoredEntry] }),
      'utf8',
    );
    await launch('recovery-map-restore', env);

    await openSettings();
    await page.waitForSelector('[data-document-settings-warning="corrupt"]');
    await openDataPage();
    assert.equal(
      await page
        .locator('[data-document-settings-file-status]')
        .getAttribute('data-document-settings-file-status'),
      'corrupt',
    );
    // A valid backup exists, so Restore is offered (and points at that file).
    assert.equal(await page.locator('[data-document-settings-restore="true"]').count(), 1);
    assert.match(
      await page.locator('[data-document-settings-backup-path="true"]').innerText(),
      new RegExp(backupName.replaceAll('.', '\\.')),
    );

    await page.locator('[data-document-settings-restore="true"]').click();
    await page.waitForSelector('[data-document-settings-confirm-panel="restore"]');
    await page.locator('[data-document-settings-confirm="restore"]').click();
    await waitSettingsState('documentSettingsStatus', 'ok');

    const store = await appSettings();
    assert.deepEqual(store.documentSettings, [restoredEntry]);
    assert.equal(store.pageOverrides['/restored/doc']?.theme?.density, 0.85);
    assert.equal(store.dismissedWarnings.document, false);

    const map = JSON.parse(await readFile(appSupport(env, 'document-settings.json'), 'utf8'));
    assert.deepEqual(map.entries, [restoredEntry], 'the restored map is on disk');
    const names = await fileNames(env.NOTEFOREST_APP_SUPPORT);
    const backups = names.filter((name) =>
      /^document-settings\.backup-.*\.json$/.test(name),
    );
    assert.ok(backups.length >= 2, `the current map was backed up first: ${names.join(', ')}`);
    const corruptCopies = await Promise.all(
      backups
        .filter((name) => name !== backupName)
        .map((name) => readFile(appSupport(env, name), 'utf8')),
    );
    assert.ok(
      corruptCopies.includes('{broken'),
      'the replaced corrupt bytes are preserved',
    );
  });

  it('resets an unreadable document map and clears the in-memory override (S3-13)', async () => {
    const env = ui.isolated('recovery-map-unreadable');
    await mkdir(env.NOTEFOREST_APP_SUPPORT, { recursive: true });
    const mapPath = appSupport(env, 'document-settings.json');
    await writeFile(
      mapPath,
      JSON.stringify({
        version: 1,
        entries: [
          { documentId: 'doc', packagePath: '/doc', page: { theme: { density: 0.8 } } },
        ],
      }),
      'utf8',
    );
    await chmod(mapPath, 0o000);
    await launch('recovery-map-unreadable', env);

    await openSettings();
    await openDataPage();
    assert.equal(
      await page
        .locator('[data-document-settings-file-status]')
        .getAttribute('data-document-settings-file-status'),
      'unreadable',
    );
    assert.equal(await page.locator('[data-document-settings-reset="true"]').count(), 1);

    await page.locator('[data-document-settings-reset="true"]').click();
    await page.waitForSelector('[data-document-settings-confirm-panel="reset"]');
    await page.locator('[data-document-settings-confirm="reset"]').click();
    await waitSettingsState('documentSettingsStatus', 'ok');
    const map = JSON.parse(await readFile(mapPath, 'utf8'));
    assert.deepEqual(map.entries, []);
    assert.deepEqual((await appSettings()).pageOverrides, {});
  });
});
}
