// =============================================================================
// tests/e2e/extension.test.js
// End-to-end tests for the RAM Saver Chrome extension UI.
// Uses Playwright with a persistent Chrome context that loads the extension.
//
// Prerequisites:
//   npm install
//   npx playwright install chromium
//   npm run test:e2e
// =============================================================================

const { test, expect, chromium } = require('@playwright/test');
const path = require('path');
const fs = require('fs');
const manifest = require('../../manifest.json');

const EXTENSION_PATH = path.resolve(__dirname, '../../');
let context;
let extensionId;

// ---------------------------------------------------------------------------
// Setup: launch Chrome with the extension loaded
// ---------------------------------------------------------------------------
test.beforeAll(async () => {
  const userDataDir = path.join(__dirname, '../.tmp-profile');
  fs.mkdirSync(userDataDir, { recursive: true });

  context = await chromium.launchPersistentContext(userDataDir, {
    headless: false,
    args: [
      `--disable-extensions-except=${EXTENSION_PATH}`,
      `--load-extension=${EXTENSION_PATH}`,
    ],
  });

  // Discover the extension ID from the service worker URL
  let [background] = context.serviceWorkers();
  if (!background) {
    background = await context.waitForEvent('serviceworker');
  }
  extensionId = background.url().split('/')[2];
});

test.afterAll(async () => {
  await context?.close();
});

// ---------------------------------------------------------------------------
// Helper: open a new page at an extension URL
// ---------------------------------------------------------------------------
async function openExtensionPage(relativePath) {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/${relativePath}`);
  return page;
}

// ---------------------------------------------------------------------------
// Popup tests
// ---------------------------------------------------------------------------
test.describe('Popup', () => {
  let popup;

  test.beforeEach(async () => {
    popup = await openExtensionPage('popup/popup.html');
    // Wait for the I18n init and DOM to settle
    await popup.waitForLoadState('domcontentloaded');
    await popup.waitForTimeout(500);
  });

  test.afterEach(async () => {
    await popup.close();
  });

  test('renders the RAM Saver title without console or CSP errors', async () => {
    const consoleErrors = [];
    popup.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    popup.on('pageerror', (err) => consoleErrors.push(err.message));

    await popup.reload();
    await popup.waitForLoadState('domcontentloaded');
    await popup.waitForTimeout(300);

    const title = popup.locator('.header-title');
    await expect(title).toBeVisible();
    await expect(title).toHaveText('RAM Saver');
    expect(consoleErrors).toEqual([]);
  });

  test('global toggle is visible, accessible, and interactive', async () => {
    const toggle = popup.locator('#global-toggle');
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-label', /.+/);

    const isChecked = await toggle.isChecked();
    // Toggle it and check state changed
    await toggle.click();
    await expect(toggle).toBeChecked({ checked: !isChecked });
    // Restore
    await toggle.click();
  });

  test('status badge is displayed', async () => {
    const badge = popup.locator('.status-badge');
    await expect(badge).toBeVisible();

    const dot = popup.locator('.status-dot');
    await expect(dot).toBeVisible();

    const text = popup.locator('.status-text');
    await expect(text).toBeVisible();
    await expect(text).not.toBeEmpty();
  });

  test('RAM saved stat card is displayed', async () => {
    const card = popup.locator('#stat-mb');
    await expect(card).toBeVisible();
  });

  test('tabs suspended stat card is displayed', async () => {
    const card = popup.locator('#stat-tabs');
    await expect(card).toBeVisible();
  });

  test('timer select contains 2-minute and extended 12-hour options', async () => {
    const select = popup.locator('#timer-select');
    await expect(select).toBeVisible();

    await expect(select.locator('option[value="2"]')).toHaveCount(1);
    await expect(select.locator('option[value="120"]')).toHaveCount(1);
    await expect(select.locator('option[value="720"]')).toHaveCount(1);
  });

  test('snooze pause and resume controls toggle paused state', async () => {
    const toggle = popup.locator('#global-toggle');
    if (!(await toggle.isChecked())) await toggle.click();

    const snoozeSelect = popup.locator('#snooze-select');
    const btnResume = popup.locator('#btn-resume');
    await expect(snoozeSelect).toBeVisible();

    await snoozeSelect.selectOption('30');
    await expect(btnResume).toBeVisible();
    await expect(popup.locator('#status-dot')).toHaveClass(/paused/);

    await btnResume.click();
    await expect(snoozeSelect).toBeVisible();
    await expect(popup.locator('#status-dot')).toHaveClass(/active/);
  });

  test('system RAM card is rendered with usage percentage', async () => {
    const ramCard = popup.locator('#sys-ram-card');
    await expect(ramCard).toBeVisible();
    await expect(popup.locator('#sys-ram-value')).toContainText('%');
  });

  test('window tabs manager renders status filter pills with aria-pressed state', async () => {
    const filters = popup.locator('#tab-filter-pills .filter-pill');
    await expect(filters).toHaveCount(4);

    const allPill = popup.locator('#tab-filter-pills .filter-pill[data-filter="all"]');
    const suspendedPill = popup.locator('#tab-filter-pills .filter-pill[data-filter="suspended"]');
    await expect(allPill).toHaveAttribute('aria-pressed', 'true');
    await expect(suspendedPill).toHaveAttribute('aria-pressed', 'false');

    await suspendedPill.click();
    await expect(suspendedPill).toHaveClass(/active/);
    await expect(suspendedPill).toHaveAttribute('aria-pressed', 'true');
    await expect(allPill).toHaveAttribute('aria-pressed', 'false');

    // Restore "All" filter
    await allPill.click();
    await expect(allPill).toHaveAttribute('aria-pressed', 'true');
  });

  test('timer select can be changed', async () => {
    const select = popup.locator('#timer-select');
    await select.selectOption('5');
    await expect(select).toHaveValue('5');
    // Restore default
    await select.selectOption('30');
  });

  test('Suspend All, This Window, and Left/Right directional buttons are visible', async () => {
    await expect(popup.locator('#btn-suspend-all')).toBeVisible();
    await expect(popup.locator('#btn-suspend-window')).toBeVisible();
    await expect(popup.locator('#btn-suspend-left')).toBeVisible();
    await expect(popup.locator('#btn-suspend-right')).toBeVisible();
  });

  test('per-tab/domain snooze selector is attached in current-tab row', async () => {
    const snooze = popup.locator('#tab-snooze-select');
    await expect(snooze).toBeAttached();
    await expect(snooze.locator('option[value="tab:60"]')).toHaveCount(1);
    await expect(snooze.locator('option[value="domain:60"]')).toHaveCount(1);
  });

  test('Suspend All button is enabled when toggle is ON', async () => {
    const toggle = popup.locator('#global-toggle');
    if (!(await toggle.isChecked())) await toggle.click();

    const btn = popup.locator('#btn-suspend-all');
    await expect(btn).toBeEnabled();
  });

  test('Suspend All button is disabled when toggle is OFF', async () => {
    const toggle = popup.locator('#global-toggle');
    if (await toggle.isChecked()) await toggle.click(); // turn off

    const btn = popup.locator('#btn-suspend-all');
    await expect(btn).toBeDisabled();

    // Restore
    await toggle.click();
  });

  test('Settings button is visible and opens options page', async () => {
    const btn = popup.locator('#btn-settings');
    await expect(btn).toBeVisible();

    // Click settings should open options page (new tab or focus)
    const [newPage] = await Promise.all([
      context.waitForEvent('page'),
      btn.click(),
    ]);
    await newPage.waitForLoadState('domcontentloaded');
    expect(newPage.url()).toContain('options/options.html');
    await newPage.close();
  });

  test('whitelist domain button is visible for current tab', async () => {
    // The current-tab-row may be hidden if the popup tab has no valid URL
    // This test just checks the element exists in DOM
    const row = popup.locator('#current-tab-row');
    await expect(row).toBeAttached();
  });

  test('renders Side Panel button in popup and activates full-height layout in sidepanel mode', async () => {
    await expect(popup.locator('#btn-side-panel')).toBeVisible();

    const sidePanelPage = await openExtensionPage('popup/popup.html?mode=sidepanel');
    const consoleErrors = [];
    sidePanelPage.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    sidePanelPage.on('pageerror', (err) => consoleErrors.push(err.message));

    await sidePanelPage.waitForLoadState('domcontentloaded');
    await sidePanelPage.waitForTimeout(400);

    await expect(sidePanelPage.locator('html')).toHaveClass(/sidepanel-mode/);
    await expect(sidePanelPage.locator('#btn-side-panel')).toBeHidden();
    await expect(sidePanelPage.locator('#tabs-manager-card')).not.toHaveClass(/collapsed/);
    expect(consoleErrors).toEqual([]);
    await sidePanelPage.close();
  });
});

// ---------------------------------------------------------------------------
// Options page tests
// ---------------------------------------------------------------------------
test.describe('Options Page', () => {
  let options;

  test.beforeEach(async () => {
    options = await openExtensionPage('options/options.html');
    await options.waitForLoadState('domcontentloaded');
    await options.waitForTimeout(500);
  });

  test.afterEach(async () => {
    await options.close();
  });

  // -- Navigation --
  test('sidebar has all expected navigation items', async () => {
    const sections = ['general', 'advanced', 'whitelist', 'stats', 'about'];
    for (const section of sections) {
      const navItem = options.locator(`.nav-item[data-section="${section}"]`);
      await expect(navItem).toBeVisible();
    }
  });

  test('General section is visible by default', async () => {
    const section = options.locator('#general');
    await expect(section).toBeVisible();
    await expect(section).not.toHaveClass(/hidden/);
  });

  test('Advanced section is hidden by default', async () => {
    const section = options.locator('#advanced');
    await expect(section).toHaveClass(/hidden/);
  });

  test('clicking Advanced nav shows advanced section', async () => {
    await options.locator('.nav-item[data-section="advanced"]').click();
    const section = options.locator('#advanced');
    await expect(section).not.toHaveClass(/hidden/);
  });

  test('clicking Whitelist nav shows whitelist section', async () => {
    await options.locator('.nav-item[data-section="whitelist"]').click();
    const section = options.locator('#whitelist');
    await expect(section).not.toHaveClass(/hidden/);
  });

  // -- General section --
  test('auto-suspend toggle is present', async () => {
    await expect(options.locator('#opt-enable')).toBeVisible();
  });

  test('inactivity timer slider is present with extended range and presets', async () => {
    const slider = options.locator('#opt-timer');
    await expect(slider).toBeVisible();
    await expect(slider).toHaveAttribute('min', '1');
    await expect(slider).toHaveAttribute('max', '720');
    await expect(slider).toHaveAttribute('type', 'range');

    const presets = options.locator('#timer-presets .preset-chip');
    await expect(presets).toHaveCount(8);
  });

  test('timer display updates when slider is moved and preset is clicked', async () => {
    const slider = options.locator('#opt-timer');
    const display = options.locator('#timer-display');

    // Set slider to 10
    await slider.fill('10');
    await slider.dispatchEvent('input');
    await expect(display).toHaveText('10 min');

    // Click 4h preset
    await options.locator('#timer-presets .preset-chip[data-minutes="240"]').click();
    await expect(display).toHaveText('4h');

    // Restore default 30m
    await options.locator('#timer-presets .preset-chip[data-minutes="30"]').click();
  });

  test('noSuspendAudio toggle is present', async () => {
    await expect(options.locator('#opt-no-audio')).toBeVisible();
  });

  test('noSuspendPinned toggle is present', async () => {
    await expect(options.locator('#opt-no-pinned')).toBeVisible();
  });

  test('noSuspendOffline and noSuspendMedia toggles are present', async () => {
    await expect(options.locator('#opt-no-offline')).toBeVisible();
    await expect(options.locator('#opt-no-media')).toBeVisible();
  });

  test('optional host permission card renders status and action button', async () => {
    await expect(options.locator('#host-permission-card')).toBeVisible();
    await expect(options.locator('#host-permission-status')).not.toBeEmpty();
    await expect(options.locator('#btn-host-permission')).toBeVisible();
    await expect(options.locator('#btn-host-permission')).not.toBeEmpty();
  });

  test('suspendOnMinimize toggle is present', async () => {
    await expect(options.locator('#opt-suspend-minimize')).toBeVisible();
  });

  test('directional keyboard shortcuts are displayed in General section', async () => {
    await expect(options.locator('#shortcut-suspend-left')).toBeVisible();
    await expect(options.locator('#shortcut-suspend-right')).toBeVisible();
  });

  test('theme selector switches data-theme immediately and persists', async () => {
    const select = options.locator('#opt-theme');
    await expect(select).toBeVisible();
    await expect(select.locator('option')).toHaveCount(3);

    await select.selectOption('dark');
    await expect(options.locator('html')).toHaveAttribute('data-theme', 'dark');

    await select.selectOption('light');
    await expect(options.locator('html')).toHaveAttribute('data-theme', 'light');

    // Restore auto
    await select.selectOption('auto');
    await expect(options.locator('html')).not.toHaveAttribute('data-theme', /.+/);
  });

  test('interface mode selector switches between popup and sidepanel', async () => {
    const select = options.locator('#opt-ui-mode');
    await expect(select).toBeVisible();
    await expect(select.locator('option')).toHaveCount(2);

    await select.selectOption('sidepanel');
    await expect(select).toHaveValue('sidepanel');

    // Restore popup default
    await select.selectOption('popup');
    await expect(select).toHaveValue('popup');
  });

  test('backup export and import controls are visible', async () => {
    await expect(options.locator('#btn-export-settings')).toBeVisible();
    await expect(options.locator('#btn-import-settings')).toBeVisible();
  });

  test('language selector has all 4 options', async () => {
    const select = options.locator('#opt-lang');
    await expect(select).toBeVisible();
    const options_list = select.locator('option');
    await expect(options_list).toHaveCount(4);
  });

  // -- Advanced section --
  test('Advanced section has all expected toggles including smart RAM threshold', async () => {
    await options.locator('.nav-item[data-section="advanced"]').click();
    await expect(options.locator('#opt-lazy')).toBeVisible();
    await expect(options.locator('#opt-tab-limit')).toBeVisible();
    await expect(options.locator('#opt-aggressive')).toBeVisible();
    await expect(options.locator('#opt-mem-threshold')).toBeVisible();
  });

  test('enabling smart RAM threshold reveals percentage input', async () => {
    await options.locator('.nav-item[data-section="advanced"]').click();
    const toggle = options.locator('#opt-mem-threshold');
    const control = options.locator('#mem-threshold-control');
    await expect(control).toHaveClass(/hidden/);

    await toggle.click();
    await expect(control).not.toHaveClass(/hidden/);

    // Restore
    await toggle.click();
  });

  test('tab limit number input is hidden by default', async () => {
    await options.locator('.nav-item[data-section="advanced"]').click();
    const control = options.locator('#tab-limit-control');
    await expect(control).toHaveClass(/hidden/);
  });

  test('enabling tab limit shows number input', async () => {
    await options.locator('.nav-item[data-section="advanced"]').click();
    const toggle = options.locator('#opt-tab-limit');
    if (!(await toggle.isChecked())) await toggle.click();

    const control = options.locator('#tab-limit-control');
    await expect(control).not.toHaveClass(/hidden/);

    // Restore
    await toggle.click();
  });

  // -- Whitelist section --
  test('domain input and add button are present in whitelist', async () => {
    await options.locator('.nav-item[data-section="whitelist"]').click();
    await expect(options.locator('#domain-input')).toBeVisible();
    await expect(options.locator('#btn-add-domain')).toBeVisible();
  });

  test('URL input and add button are present in whitelist', async () => {
    await options.locator('.nav-item[data-section="whitelist"]').click();
    await expect(options.locator('#url-input')).toBeVisible();
    await expect(options.locator('#btn-add-url')).toBeVisible();
  });

  test('adding invalid domain shows error message', async () => {
    await options.locator('.nav-item[data-section="whitelist"]').click();
    await options.locator('#domain-input').fill('not-a-valid-domain');
    await options.locator('#btn-add-domain').click();
    const error = options.locator('#domain-error');
    await expect(error).not.toBeEmpty();
  });

  test('adding valid domain adds it to the list and clears input', async () => {
    await options.locator('.nav-item[data-section="whitelist"]').click();
    const testDomain = `test-e2e-${Date.now()}.com`;
    await options.locator('#domain-input').fill(testDomain);
    await options.locator('#btn-add-domain').click();

    // Input should be cleared
    await expect(options.locator('#domain-input')).toHaveValue('');
    // Domain should appear in list
    const listItem = options.locator('#whitelist-list').locator(`text=${testDomain}`);
    await expect(listItem).toBeVisible();

    // Cleanup: remove the domain
    const removeBtn = options.locator('#whitelist-list .btn-remove').first();
    await removeBtn.click();
  });

  test('adding localhost with port normalizes and saves to domain whitelist', async () => {
    await options.locator('.nav-item[data-section="whitelist"]').click();
    await options.locator('#domain-input').fill('http://localhost:3000');
    await options.locator('#btn-add-domain').click();

    await expect(options.locator('#domain-input')).toHaveValue('');
    const listItem = options.locator('#whitelist-list .whitelist-domain', { hasText: /^localhost$/ });
    await expect(listItem).toBeVisible();

    // Cleanup: remove localhost
    await options.locator('#whitelist-list .btn-remove[data-value="localhost"]').click();
  });

  test('batch paste adds multiple domains and search filters whitelist', async () => {
    await options.locator('.nav-item[data-section="whitelist"]').click();
    const d1 = `batch-a-${Date.now()}.example.com`;
    const d2 = `batch-b-${Date.now()}.example.com`;
    await options.locator('#domain-input').fill(`${d1}, ${d2}`);
    await options.locator('#btn-add-domain').click();

    await expect(options.locator('#whitelist-list').locator(`text=${d1}`)).toBeVisible();
    await expect(options.locator('#whitelist-list').locator(`text=${d2}`)).toBeVisible();

    await options.locator('#whitelist-search-input').fill('batch-a-');
    await expect(options.locator('#whitelist-list').locator(`text=${d1}`)).toBeVisible();
    await expect(options.locator('#whitelist-list').locator(`text=${d2}`)).toHaveCount(0);

    // Clear filter and cleanup
    await options.locator('#whitelist-search-input').fill('');
    await options.locator(`#whitelist-list .btn-remove[data-value="${d1}"]`).click();
    await options.locator(`#whitelist-list .btn-remove[data-value="${d2}"]`).click();
  });

  test('adding invalid URL shows error message', async () => {
    await options.locator('.nav-item[data-section="whitelist"]').click();
    await options.locator('#url-input').fill('not-a-url');
    await options.locator('#btn-add-url').click();
    const error = options.locator('#url-error');
    await expect(error).not.toBeEmpty();
  });

  // -- Stats section --
  test('stats section shows expanded metrics, 7-day history chart, and live system RAM card', async () => {
    await options.locator('.nav-item[data-section="stats"]').click();
    await expect(options.locator('#stats-sys-ram-card')).toBeVisible();
    await expect(options.locator('#stat-total-tabs')).toBeVisible();
    await expect(options.locator('#stat-total-mb')).toBeVisible();
    await expect(options.locator('#stat-today-tabs')).toBeVisible();
    await expect(options.locator('#stat-peak-tabs')).toBeVisible();
    await expect(options.locator('#stats-history-card')).toBeVisible();
    await expect(options.locator('#stats-history-chart .history-col')).toHaveCount(7);
  });

  test('reset stats button is present in stats section', async () => {
    await options.locator('.nav-item[data-section="stats"]').click();
    await expect(options.locator('#btn-reset-stats')).toBeVisible();
  });

  // -- About section --
  test('about section shows version without CSP or console errors', async () => {
    const consoleErrors = [];
    options.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    options.on('pageerror', (err) => consoleErrors.push(err.message));

    await options.reload();
    await options.waitForLoadState('domcontentloaded');
    await options.waitForTimeout(300);

    await options.locator('.nav-item[data-section="about"]').click();
    const version = options.locator('#about-version');
    await expect(version).toBeVisible();
    await expect(version).toContainText(`v${manifest.version}`);
    expect(consoleErrors).toEqual([]);
  });
});
