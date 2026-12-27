// =============================================================================
// tests/unit/suspension-logic.test.js
// Unit tests for the core tab suspension eligibility & immunity logic.
// =============================================================================

const {
  MIN_ALARM_DELAY_MS,
  compileWhitelist,
  isPaused,
  getRemainingPauseMs,
  calculateMemoryUsage,
  isMemoryAboveThreshold,
  getTabImmunityReason,
  getTabRemainingMs,
  filterDirectionalTabs,
  getDomainSnoozeUntil,
  getTabSnoozeUntil,
  isTabSnoozed,
  getLocalDateKey,
  updateDailyHistory,
  buildRecentDailySeries,
  isTabEligible,
  isTabImmune,
  computeNextCheckDelayMs,
} = require('../../utils/shared');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const NOW = Date.now();
const MINS = (m) => m * 60 * 1000;

/** Creates a minimal tab object with sensible defaults */
function makeTab(overrides = {}) {
  return {
    id: 1,
    url: 'https://example.com',
    active: false,
    discarded: false,
    pinned: false,
    audible: false,
    ...overrides,
  };
}

/** Creates a minimal settings object with sensible defaults */
function makeSettings(overrides = {}) {
  return {
    enabled: true,
    thresholdMinutes: 30,
    whitelist: [],
    whitelistUrls: [],
    noSuspendAudio: true,
    noSuspendPinned: true,
    noSuspendForms: true,
    noSuspendGrouped: false,
    noSuspendOffline: true,
    noSuspendMedia: true,
    aggressiveMode: false,
    memoryThresholdEnabled: false,
    memoryThresholdPercent: 80,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Ineligible — tab state
// ---------------------------------------------------------------------------
describe('isTabEligible() — tab state exclusions', () => {
  const settings = makeSettings();
  const inactiveAgo = NOW - MINS(60); // inactive 60 min ago

  test('active tab is not eligible', () => {
    const tab = makeTab({ active: true });
    const result = isTabEligible(tab, settings, inactiveAgo, NOW);
    expect(result.eligible).toBe(false);
    expect(result.reason).toBe('active');
  });

  test('already discarded tab is not eligible', () => {
    const tab = makeTab({ discarded: true });
    const result = isTabEligible(tab, settings, inactiveAgo, NOW);
    expect(result.eligible).toBe(false);
    expect(result.reason).toBe('already_discarded');
  });

  test('pinned tab is not eligible when noSuspendPinned=true', () => {
    const tab = makeTab({ pinned: true });
    const result = isTabEligible(tab, settings, inactiveAgo, NOW);
    expect(result.eligible).toBe(false);
    expect(result.reason).toBe('pinned');
  });

  test('pinned tab IS eligible when noSuspendPinned=false', () => {
    const tab = makeTab({ pinned: true });
    const s = makeSettings({ noSuspendPinned: false });
    const result = isTabEligible(tab, s, inactiveAgo, NOW);
    expect(result.eligible).toBe(true);
  });

  test('audible tab is not eligible when noSuspendAudio=true', () => {
    const tab = makeTab({ audible: true });
    const result = isTabEligible(tab, settings, inactiveAgo, NOW);
    expect(result.eligible).toBe(false);
    expect(result.reason).toBe('audible');
  });

  test('audible tab IS eligible when noSuspendAudio=false', () => {
    const tab = makeTab({ audible: true });
    const s = makeSettings({ noSuspendAudio: false });
    const result = isTabEligible(tab, s, inactiveAgo, NOW);
    expect(result.eligible).toBe(true);
  });

  test('tab with no URL is not eligible', () => {
    const tab = makeTab({ url: '' });
    const result = isTabEligible(tab, settings, inactiveAgo, NOW);
    expect(result.eligible).toBe(false);
    expect(result.reason).toBe('no_url');
  });

  test('tab with about:blank is not eligible', () => {
    const tab = makeTab({ url: 'about:blank' });
    const result = isTabEligible(tab, settings, inactiveAgo, NOW);
    expect(result.eligible).toBe(false);
    expect(result.reason).toBe('no_url');
  });

  test('exempt tab is not eligible (session tab immunity)', () => {
    const tab = makeTab();
    const result = isTabEligible(tab, settings, inactiveAgo, NOW, false, true);
    expect(result.eligible).toBe(false);
    expect(result.reason).toBe('tab_exempt');
  });

  test('exempt tab is not eligible even when forceAll=true', () => {
    const tab = makeTab();
    const result = isTabEligible(tab, settings, inactiveAgo, NOW, true, true);
    expect(result.eligible).toBe(false);
    expect(result.reason).toBe('tab_exempt');
  });

  test('tab with unsaved form is not eligible when noSuspendForms=true', () => {
    const tab = makeTab();
    const result = isTabEligible(tab, settings, inactiveAgo, NOW, false, false, true);
    expect(result.eligible).toBe(false);
    expect(result.reason).toBe('unsaved_form');
  });

  test('tab with unsaved form IS eligible when noSuspendForms=false', () => {
    const tab = makeTab();
    const s = makeSettings({ noSuspendForms: false });
    const result = isTabEligible(tab, s, inactiveAgo, NOW, false, false, true);
    expect(result.eligible).toBe(true);
  });

  test('tab in a group is not eligible when noSuspendGrouped=true', () => {
    const tab = makeTab({ groupId: 42 });
    const s = makeSettings({ noSuspendGrouped: true });
    const result = isTabEligible(tab, s, inactiveAgo, NOW);
    expect(result.eligible).toBe(false);
    expect(result.reason).toBe('grouped');
  });

  test('tab in a group IS eligible when noSuspendGrouped=false', () => {
    const tab = makeTab({ groupId: 42 });
    const s = makeSettings({ noSuspendGrouped: false });
    const result = isTabEligible(tab, s, inactiveAgo, NOW);
    expect(result.eligible).toBe(true);
  });

  test('tab without a group (groupId: -1) IS eligible even when noSuspendGrouped=true', () => {
    const tab = makeTab({ groupId: -1 });
    const s = makeSettings({ noSuspendGrouped: true });
    const result = isTabEligible(tab, s, inactiveAgo, NOW);
    expect(result.eligible).toBe(true);
  });

  test('tab with autoDiscardable=false is not eligible even when forceAll=true', () => {
    const tab = makeTab({ autoDiscardable: false });
    expect(isTabEligible(tab, settings, inactiveAgo, NOW)).toEqual({
      eligible: false,
      reason: 'not_discardable',
    });
    expect(isTabEligible(tab, settings, inactiveAgo, NOW, true)).toEqual({
      eligible: false,
      reason: 'not_discardable',
    });
  });

  test('loading tab is skipped during auto-suspension but allowed when forceAll=true (e.g. startup lazy-load)', () => {
    const tab = makeTab({ status: 'loading' });
    expect(isTabEligible(tab, settings, inactiveAgo, NOW, false)).toEqual({
      eligible: false,
      reason: 'loading',
    });
    expect(isTabEligible(tab, settings, inactiveAgo, NOW, true)).toEqual({
      eligible: true,
      reason: 'ok',
    });
  });
});

// ---------------------------------------------------------------------------
// Ineligible — system URLs
// ---------------------------------------------------------------------------
describe('isTabEligible() — system URL exclusions', () => {
  const settings = makeSettings();
  const inactiveAgo = NOW - MINS(60);

  test.each([
    'chrome://extensions',
    'chrome://newtab',
    'chrome-extension://abc/popup.html',
    'about:newtab',
    'devtools://devtools/bundled',
    'view-source:https://example.com',
  ])('system URL "%s" is not eligible', (url) => {
    const tab = makeTab({ url });
    const result = isTabEligible(tab, settings, inactiveAgo, NOW);
    expect(result.eligible).toBe(false);
    expect(result.reason).toBe('system_url');
  });
});

// ---------------------------------------------------------------------------
// Ineligible — whitelist
// ---------------------------------------------------------------------------
describe('isTabEligible() — whitelist exclusions', () => {
  const inactiveAgo = NOW - MINS(60);

  test('tab matching whitelisted domain is not eligible', () => {
    const tab = makeTab({ url: 'https://github.com/user/repo' });
    const settings = makeSettings({ whitelist: ['github.com'] });
    const result = isTabEligible(tab, settings, inactiveAgo, NOW);
    expect(result.eligible).toBe(false);
    expect(result.reason).toBe('domain_whitelisted');
  });

  test('tab matching subdomain of whitelisted domain is not eligible', () => {
    const tab = makeTab({ url: 'https://docs.github.com' });
    const settings = makeSettings({ whitelist: ['github.com'] });
    const result = isTabEligible(tab, settings, inactiveAgo, NOW);
    expect(result.eligible).toBe(false);
    expect(result.reason).toBe('domain_whitelisted');
  });

  test('tab matching whitelisted URL is not eligible', () => {
    const tab = makeTab({ url: 'https://app.example.com/dashboard' });
    const settings = makeSettings({ whitelistUrls: ['https://app.example.com/dashboard'] });
    const result = isTabEligible(tab, settings, inactiveAgo, NOW);
    expect(result.eligible).toBe(false);
    expect(result.reason).toBe('url_whitelisted');
  });

  test('tab NOT matching any whitelist IS eligible (after threshold)', () => {
    const tab = makeTab({ url: 'https://news.ycombinator.com' });
    const settings = makeSettings({ whitelist: ['github.com'], whitelistUrls: [] });
    const result = isTabEligible(tab, settings, inactiveAgo, NOW);
    expect(result.eligible).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Inactivity threshold
// ---------------------------------------------------------------------------
describe('isTabEligible() — inactivity threshold', () => {
  const settings = makeSettings({ thresholdMinutes: 30 });

  test('tab inactive for less than threshold is NOT eligible', () => {
    const lastActive = NOW - MINS(15);
    const tab = makeTab({ url: 'https://example.com' });
    const result = isTabEligible(tab, settings, lastActive, NOW);
    expect(result.eligible).toBe(false);
    expect(result.reason).toBe('not_yet_inactive');
  });

  test('tab inactive for exactly threshold IS eligible', () => {
    const lastActive = NOW - MINS(30);
    const tab = makeTab({ url: 'https://example.com' });
    const result = isTabEligible(tab, settings, lastActive, NOW);
    expect(result.eligible).toBe(true);
  });

  test('tab inactive for more than threshold IS eligible', () => {
    const lastActive = NOW - MINS(90);
    const tab = makeTab({ url: 'https://example.com' });
    const result = isTabEligible(tab, settings, lastActive, NOW);
    expect(result.eligible).toBe(true);
  });

  test('forceAll=true bypasses threshold check', () => {
    const lastActive = NOW - MINS(1);
    const tab = makeTab({ url: 'https://example.com' });
    const result = isTabEligible(tab, settings, lastActive, NOW, true);
    expect(result.eligible).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Aggressive mode
// ---------------------------------------------------------------------------
describe('isTabEligible() — aggressiveMode', () => {
  test('aggressive mode caps threshold at 5 min', () => {
    const settings = makeSettings({ thresholdMinutes: 30, aggressiveMode: true });
    const lastActive = NOW - MINS(6);
    const tab = makeTab({ url: 'https://example.com' });
    const result = isTabEligible(tab, settings, lastActive, NOW);
    expect(result.eligible).toBe(true);
  });

  test('aggressive mode: tab inactive for 4 min is still NOT eligible (below 5 min cap)', () => {
    const settings = makeSettings({ thresholdMinutes: 30, aggressiveMode: true });
    const lastActive = NOW - MINS(4);
    const tab = makeTab({ url: 'https://example.com' });
    const result = isTabEligible(tab, settings, lastActive, NOW);
    expect(result.eligible).toBe(false);
  });

  test('non-aggressive mode: tab inactive for 6 min with 30-min threshold is NOT eligible', () => {
    const settings = makeSettings({ thresholdMinutes: 30, aggressiveMode: false });
    const lastActive = NOW - MINS(6);
    const tab = makeTab({ url: 'https://example.com' });
    const result = isTabEligible(tab, settings, lastActive, NOW);
    expect(result.eligible).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// isTabImmune() (used by Window Tabs Manager)
// ---------------------------------------------------------------------------
describe('isTabImmune()', () => {
  const settings = makeSettings();

  test('returns true for pinned, audible, grouped (when enabled), exempt, system, and whitelisted tabs', () => {
    expect(isTabImmune(makeTab({ pinned: true }), settings)).toBe(true);
    expect(isTabImmune(makeTab({ audible: true }), settings)).toBe(true);
    expect(isTabImmune(makeTab({ groupId: 1 }), makeSettings({ noSuspendGrouped: true }))).toBe(true);
    expect(isTabImmune(makeTab(), settings, true)).toBe(true);
    expect(isTabImmune(makeTab({ url: 'chrome://settings' }), settings)).toBe(true);
    expect(isTabImmune(makeTab({ url: 'https://github.com' }), makeSettings({ whitelist: ['github.com'] }))).toBe(true);
  });

  test('returns false for regular background tab', () => {
    expect(isTabImmune(makeTab(), settings, false)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Happy path
// ---------------------------------------------------------------------------
describe('isTabEligible() — happy path (eligible)', () => {
  test('standard inactive tab with no special properties is eligible', () => {
    const tab = makeTab({
      url: 'https://news.example.com/article',
      active: false,
      discarded: false,
      pinned: false,
      audible: false,
    });
    const settings = makeSettings({ thresholdMinutes: 10 });
    const lastActive = NOW - MINS(15);
    const result = isTabEligible(tab, settings, lastActive, NOW);
    expect(result.eligible).toBe(true);
    expect(result.reason).toBe('ok');
  });

  test('compiled whitelist matches identically in isTabEligible() and isTabImmune()', () => {
    const settings = makeSettings({
      whitelist: ['github.com'],
      whitelistUrls: ['https://app.example.com/dashboard'],
    });
    const compiled = compileWhitelist(settings.whitelist, settings.whitelistUrls);
    const inactiveAgo = NOW - MINS(60);

    expect(isTabEligible(makeTab({ url: 'https://docs.github.com' }), settings, inactiveAgo, NOW, false, false, false, compiled))
      .toEqual({ eligible: false, reason: 'domain_whitelisted' });
    expect(isTabEligible(makeTab({ url: 'https://app.example.com/dashboard/sub' }), settings, inactiveAgo, NOW, false, false, false, compiled))
      .toEqual({ eligible: false, reason: 'url_whitelisted' });
    expect(isTabEligible(makeTab({ url: 'https://news.ycombinator.com' }), settings, inactiveAgo, NOW, false, false, false, compiled))
      .toEqual({ eligible: true, reason: 'ok' });

    expect(isTabImmune(makeTab({ url: 'https://docs.github.com' }), settings, false, compiled)).toBe(true);
    expect(isTabImmune(makeTab({ url: 'https://app.example.com/dashboard' }), settings, false, compiled)).toBe(true);
    expect(isTabImmune(makeTab({ url: 'https://news.ycombinator.com' }), settings, false, compiled)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// computeNextCheckDelayMs() — adaptive MV3 alarm scheduler
// ---------------------------------------------------------------------------
describe('computeNextCheckDelayMs()', () => {
  test('returns null when extension is disabled (allows alarm removal)', () => {
    const settings = makeSettings({ enabled: false, thresholdMinutes: 30 });
    const tabs = [makeTab({ id: 1 })];
    expect(computeNextCheckDelayMs(tabs, settings, { tab_1: NOW - MINS(60) }, {}, NOW)).toBeNull();
  });

  test('returns full threshold when no non-immune background tabs exist', () => {
    const settings = makeSettings({ thresholdMinutes: 30, whitelist: ['github.com'] });
    const compiled = compileWhitelist(settings.whitelist, settings.whitelistUrls);
    const tabs = [
      makeTab({ id: 1, active: true }),
      makeTab({ id: 2, discarded: true }),
      makeTab({ id: 3, pinned: true }),
      makeTab({ id: 4, audible: true }),
      makeTab({ id: 5, url: 'https://github.com/repo' }),
      makeTab({ id: 6, url: 'chrome://settings' }),
      makeTab({ id: 7 }), // session-exempt below
    ];
    const delay = computeNextCheckDelayMs(
      tabs,
      settings,
      {},
      { exempt_tab_7: true },
      NOW,
      null,
      compiled
    );
    expect(delay).toBe(MINS(30));
  });

  test('schedules for the earliest expiring background tab', () => {
    const settings = makeSettings({ thresholdMinutes: 30 });
    const tabs = [
      makeTab({ id: 1, active: true }),
      makeTab({ id: 2 }), // inactive 10 min -> 20 min left
      makeTab({ id: 3 }), // inactive 26 min -> 4 min left
    ];
    const activity = {
      tab_1: NOW,
      tab_2: NOW - MINS(10),
      tab_3: NOW - MINS(26),
    };
    const delay = computeNextCheckDelayMs(tabs, settings, activity, {}, NOW);
    expect(delay).toBe(MINS(4));
  });

  test('clamps past-due tabs to MIN_ALARM_DELAY_MS (30s Chrome MV3 floor)', () => {
    const settings = makeSettings({ thresholdMinutes: 30 });
    const tabs = [makeTab({ id: 1 })];
    const delay = computeNextCheckDelayMs(tabs, settings, { tab_1: NOW - MINS(45) }, {}, NOW);
    expect(delay).toBe(MIN_ALARM_DELAY_MS);
  });

  test('caps maximum delay at 5 minutes in aggressiveMode (allows SW hibernation)', () => {
    const settings = makeSettings({ thresholdMinutes: 30, aggressiveMode: true });
    const tabs = [makeTab({ id: 1 })];
    const delay = computeNextCheckDelayMs(tabs, settings, { tab_1: NOW }, {}, NOW);
    expect(delay).toBe(MINS(5));
  });

  test('respects dirty-form cooldown instead of polling every 30s', () => {
    const settings = makeSettings({ thresholdMinutes: 30 });
    const tabs = [makeTab({ id: 1 })];
    const dirtyFormMap = new Map([[1, NOW + MINS(5)]]);
    // Tab 1 is past threshold (45 min inactive), but has an active 5 min dirty-form cooldown
    const delay = computeNextCheckDelayMs(
      tabs,
      settings,
      { tab_1: NOW - MINS(45) },
      {},
      NOW,
      dirtyFormMap
    );
    expect(delay).toBe(MINS(5));
  });

  test('picks earlier normal tab over a dirty-form tab with longer cooldown', () => {
    const settings = makeSettings({ thresholdMinutes: 30 });
    const tabs = [makeTab({ id: 1 }), makeTab({ id: 2 })];
    const dirtyFormMap = new Map([[1, NOW + MINS(5)]]);
    const activity = {
      tab_1: NOW - MINS(45),
      tab_2: NOW - MINS(28), // 2 min remaining
    };
    const delay = computeNextCheckDelayMs(tabs, settings, activity, {}, NOW, dirtyFormMap);
    expect(delay).toBe(MINS(2));
  });

  test('treats expired dirty-form cooldown entries normally', () => {
    const settings = makeSettings({ thresholdMinutes: 30 });
    const tabs = [makeTab({ id: 1 })];
    const dirtyFormMap = new Map([[1, NOW - 1000]]); // already expired
    const delay = computeNextCheckDelayMs(
      tabs,
      settings,
      { tab_1: NOW - MINS(45) },
      {},
      NOW,
      dirtyFormMap
    );
    expect(delay).toBe(MIN_ALARM_DELAY_MS);
  });

  test('sleeps until Snooze expires when pausedUntil is in the future', () => {
    const settings = makeSettings({ thresholdMinutes: 30 });
    const tabs = [makeTab({ id: 1 })];
    const delay = computeNextCheckDelayMs(
      tabs,
      settings,
      { tab_1: NOW - MINS(45) },
      {},
      NOW,
      null,
      null,
      MIN_ALARM_DELAY_MS,
      { pausedUntil: NOW + MINS(90) }
    );
    expect(delay).toBe(MINS(90));
  });

  test('respects active-media cooldown map alongside dirty-form map', () => {
    const settings = makeSettings({ thresholdMinutes: 30 });
    const tabs = [makeTab({ id: 1 })];
    const activeMediaMap = new Map([[1, NOW + MINS(5)]]);
    const delay = computeNextCheckDelayMs(
      tabs,
      settings,
      { tab_1: NOW - MINS(45) },
      {},
      NOW,
      null,
      null,
      MIN_ALARM_DELAY_MS,
      { activeMediaMap }
    );
    expect(delay).toBe(MINS(5));
  });

  test('ignores loading and autoDiscardable=false tabs when computing next check delay', () => {
    const settings = makeSettings({ thresholdMinutes: 30 });
    const tabs = [
      makeTab({ id: 1, status: 'loading' }),
      makeTab({ id: 2, autoDiscardable: false }),
    ];
    const delay = computeNextCheckDelayMs(
      tabs,
      settings,
      { tab_1: NOW - MINS(45), tab_2: NOW - MINS(45) },
      {},
      NOW
    );
    expect(delay).toBe(MINS(30));
  });
});

// ---------------------------------------------------------------------------
// Snooze, System RAM, Immunity Reason, Countdown & New Context Gates
// ---------------------------------------------------------------------------
describe('Snooze & System RAM helpers', () => {
  test('isPaused() and getRemainingPauseMs() handle active, expired, and invalid values', () => {
    expect(isPaused(NOW + MINS(10), NOW)).toBe(true);
    expect(getRemainingPauseMs(NOW + MINS(10), NOW)).toBe(MINS(10));
    expect(isPaused(NOW - 1000, NOW)).toBe(false);
    expect(getRemainingPauseMs(NOW - 1000, NOW)).toBe(0);
    expect(isPaused(0, NOW)).toBe(false);
    expect(isPaused(null, NOW)).toBe(false);
  });

  test('calculateMemoryUsage() computes GB and percent accurately', () => {
    const GB = 1024 * 1024 * 1024;
    const usage = calculateMemoryUsage({ capacity: 16 * GB, availableCapacity: 4 * GB });
    expect(usage).toMatchObject({
      totalGB: 16,
      usedGB: 12,
      availableGB: 4,
      usedPercent: 75,
    });
    expect(calculateMemoryUsage(null)).toBeNull();
    expect(calculateMemoryUsage({ capacity: 0, availableCapacity: 0 })).toBeNull();
  });

  test('isMemoryAboveThreshold() gates auto-suspension only when enabled', () => {
    const GB = 1024 * 1024 * 1024;
    const mem60 = { capacity: 10 * GB, availableCapacity: 4 * GB }; // 60% used
    const mem85 = { capacity: 10 * GB, availableCapacity: 1.5 * GB }; // 85% used

    expect(isMemoryAboveThreshold(mem60, makeSettings({ memoryThresholdEnabled: false }))).toBe(true);
    expect(isMemoryAboveThreshold(mem60, makeSettings({ memoryThresholdEnabled: true, memoryThresholdPercent: 80 }))).toBe(false);
    expect(isMemoryAboveThreshold(mem85, makeSettings({ memoryThresholdEnabled: true, memoryThresholdPercent: 80 }))).toBe(true);
    // Fail-open when API returns null
    expect(isMemoryAboveThreshold(null, makeSettings({ memoryThresholdEnabled: true, memoryThresholdPercent: 80 }))).toBe(true);
  });
});

describe('isTabEligible() — context gates (paused, offline, media, RAM threshold)', () => {
  const inactiveAgo = NOW - MINS(60);

  test('blocks auto-suspension when paused, allows when forceAll=true', () => {
    const settings = makeSettings();
    const tab = makeTab();
    expect(isTabEligible(tab, settings, inactiveAgo, NOW, false, false, false, null, { pausedUntil: NOW + MINS(30) }))
      .toEqual({ eligible: false, reason: 'paused' });
    expect(isTabEligible(tab, settings, inactiveAgo, NOW, true, false, false, null, { pausedUntil: NOW + MINS(30) }))
      .toEqual({ eligible: true, reason: 'ok' });
  });

  test('blocks auto-suspension when offline and noSuspendOffline=true', () => {
    const tab = makeTab();
    expect(isTabEligible(tab, makeSettings({ noSuspendOffline: true }), inactiveAgo, NOW, false, false, false, null, { isOffline: true }))
      .toEqual({ eligible: false, reason: 'offline' });
    expect(isTabEligible(tab, makeSettings({ noSuspendOffline: false }), inactiveAgo, NOW, false, false, false, null, { isOffline: true }))
      .toEqual({ eligible: true, reason: 'ok' });
  });

  test('blocks suspension when tab has active media/PiP and noSuspendMedia=true', () => {
    const tab = makeTab();
    expect(isTabEligible(tab, makeSettings({ noSuspendMedia: true }), inactiveAgo, NOW, false, false, false, null, { hasActiveMedia: true }))
      .toEqual({ eligible: false, reason: 'active_media' });
    expect(isTabEligible(tab, makeSettings({ noSuspendMedia: false }), inactiveAgo, NOW, false, false, false, null, { hasActiveMedia: true }))
      .toEqual({ eligible: true, reason: 'ok' });
  });

  test('blocks auto-suspension when RAM is below threshold', () => {
    const tab = makeTab();
    const s = makeSettings({ memoryThresholdEnabled: true, memoryThresholdPercent: 80 });
    expect(isTabEligible(tab, s, inactiveAgo, NOW, false, false, false, null, { memoryAboveThreshold: false }))
      .toEqual({ eligible: false, reason: 'memory_below_threshold' });
    expect(isTabEligible(tab, s, inactiveAgo, NOW, false, false, false, null, { memoryAboveThreshold: true }))
      .toEqual({ eligible: true, reason: 'ok' });
  });
});

describe('getTabImmunityReason(), getTabRemainingMs() & getLocalDateKey()', () => {
  test('returns specific immunity reason in priority order', () => {
    const s = makeSettings({
      noSuspendGrouped: true,
      whitelist: ['github.com'],
      whitelistUrls: ['https://app.example.com/live'],
    });
    const compiled = compileWhitelist(s.whitelist, s.whitelistUrls);

    expect(getTabImmunityReason(makeTab(), s, true, compiled)).toBe('exempt');
    expect(getTabImmunityReason(makeTab({ pinned: true }), s, false, compiled)).toBe('pinned');
    expect(getTabImmunityReason(makeTab({ audible: true }), s, false, compiled)).toBe('audible');
    expect(getTabImmunityReason(makeTab({ autoDiscardable: false }), s, false, compiled)).toBe('protected');
    expect(getTabImmunityReason(makeTab({ groupId: 7 }), s, false, compiled)).toBe('grouped');
    expect(getTabImmunityReason(makeTab({ url: 'chrome://settings' }), s, false, compiled)).toBe('system');
    expect(getTabImmunityReason(makeTab({ url: 'https://docs.github.com' }), s, false, compiled)).toBe('domain');
    expect(getTabImmunityReason(makeTab({ url: 'https://app.example.com/live/1' }), s, false, compiled)).toBe('url');
    expect(getTabImmunityReason(makeTab({ url: 'https://example.com' }), s, false, compiled)).toBeNull();
  });

  test('getTabRemainingMs() returns remaining ms for background tabs and null for active/discarded/immune', () => {
    const s = makeSettings({ thresholdMinutes: 30 });
    expect(getTabRemainingMs(makeTab({ active: true }), s, NOW, NOW)).toBeNull();
    expect(getTabRemainingMs(makeTab({ discarded: true }), s, NOW, NOW)).toBeNull();
    expect(getTabRemainingMs(makeTab({ pinned: true }), s, NOW, NOW)).toBeNull();
    expect(getTabRemainingMs(makeTab(), s, NOW - MINS(12), NOW)).toBe(MINS(18));
    expect(getTabRemainingMs(makeTab(), s, NOW - MINS(40), NOW)).toBe(0);
    expect(getTabRemainingMs(makeTab(), s, undefined, NOW)).toBe(MINS(30));
  });

  test('getLocalDateKey() formats local YYYY-MM-DD', () => {
    const key = getLocalDateKey(new Date(2026, 0, 5)); // Jan 5, 2026
    expect(key).toBe('2026-01-05');
  });

  test('updateDailyHistory() increments counts and prunes to maxDays', () => {
    let history = {};
    for (let day = 1; day <= 9; day++) {
      history = updateDailyHistory(history, `2026-01-0${day}`, day, 7);
    }
    expect(Object.keys(history)).toEqual([
      '2026-01-03', '2026-01-04', '2026-01-05', '2026-01-06',
      '2026-01-07', '2026-01-08', '2026-01-09',
    ]);
    history = updateDailyHistory(history, '2026-01-09', 4, 7);
    expect(history['2026-01-09']).toBe(13);
  });

  test('buildRecentDailySeries() returns contiguous 7-day series merging legacy dailyStats', () => {
    const ref = new Date(2026, 0, 10); // Jan 10, 2026
    const series = buildRecentDailySeries(
      { '2026-01-08': 5 },
      { date: '2026-01-10', count: 3 },
      7,
      ref
    );
    expect(series).toHaveLength(7);
    expect(series[0]).toEqual({ dateKey: '2026-01-04', count: 0, isToday: false });
    expect(series[4]).toEqual({ dateKey: '2026-01-08', count: 5, isToday: false });
    expect(series[6]).toEqual({ dateKey: '2026-01-10', count: 3, isToday: true });
  });
});

describe('Directional filtering & per-tab/per-domain Snooze helpers', () => {
  test('filterDirectionalTabs() selects tabs strictly to the left or right of active index', () => {
    const tabs = [
      makeTab({ id: 1, index: 0 }),
      makeTab({ id: 2, index: 1 }),
      makeTab({ id: 3, index: 2, active: true }),
      makeTab({ id: 4, index: 3 }),
      makeTab({ id: 5, index: 4 }),
    ];

    expect(filterDirectionalTabs(tabs, 2, 'left').map((t) => t.id)).toEqual([1, 2]);
    expect(filterDirectionalTabs(tabs, 2, 'right').map((t) => t.id)).toEqual([4, 5]);
    expect(filterDirectionalTabs(tabs, 0, 'left')).toEqual([]);
    expect(filterDirectionalTabs(tabs, 4, 'right')).toEqual([]);
    expect(filterDirectionalTabs(tabs, 2, 'invalid')).toEqual([]);
  });

  test('getDomainSnoozeUntil() matches exact and parent domains in Maps and plain session objects', () => {
    const future = NOW + MINS(45);
    const expired = NOW - 1000;
    const map = new Map([
      ['github.com', future],
      ['expired.org', expired],
    ]);
    expect(getDomainSnoozeUntil('https://docs.github.com/en', map, NOW)).toBe(future);
    expect(getDomainSnoozeUntil('https://github.com/repo', map, NOW)).toBe(future);
    expect(getDomainSnoozeUntil('https://expired.org', map, NOW)).toBe(0);
    expect(getDomainSnoozeUntil('https://notgithub.com', map, NOW)).toBe(0);

    const sessionObj = { 'snooze_domain_example.com': future };
    expect(getDomainSnoozeUntil('https://sub.example.com/page', sessionObj, NOW)).toBe(future);
  });

  test('getTabSnoozeUntil(), isTabSnoozed(), getTabImmunityReason(), isTabEligible(), and computeNextCheckDelayMs()', () => {
    const tab = makeTab({ id: 9, url: 'https://docs.github.com/page' });
    const tabSnooze = new Map([[9, NOW + MINS(20)]]);
    const domainSnooze = new Map([['github.com', NOW + MINS(50)]]);

    expect(getTabSnoozeUntil(tab, tabSnooze, domainSnooze, NOW)).toBe(NOW + MINS(50));
    expect(isTabSnoozed(tab, tabSnooze, domainSnooze, NOW)).toBe(true);

    const s = makeSettings({ thresholdMinutes: 30 });
    expect(getTabImmunityReason(tab, s, false, null, NOW + MINS(20), NOW)).toBe('snoozed');
    expect(
      isTabEligible(tab, s, NOW - MINS(60), NOW, false, false, false, null, {
        snoozedUntil: NOW + MINS(20),
      })
    ).toEqual({ eligible: false, reason: 'snoozed' });

    // Adaptive alarm wakes up when snooze expires instead of polling every 30s
    const delay = computeNextCheckDelayMs(
      [tab],
      s,
      { tab_9: NOW - MINS(60) },
      {},
      NOW,
      null,
      null,
      MIN_ALARM_DELAY_MS,
      { tabSnoozeMap: tabSnooze }
    );
    expect(delay).toBe(MINS(20));
  });
});
