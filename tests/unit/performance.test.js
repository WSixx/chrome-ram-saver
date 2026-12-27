// =============================================================================
// tests/unit/performance.test.js
// Performance & IPC regression tests ensuring algorithmic, IPC, and throughput
// invariants stay within strict budgets across future changes.
// =============================================================================

const {
  runSharedBenchmarks,
  runServiceWorkerBenchmarks,
} = require('../../scripts/benchmark');

describe('Performance regression guards — Service Worker IPC & Startup', () => {
  let swMetrics;

  beforeAll(async () => {
    swMetrics = await runServiceWorkerBenchmarks();
  });

  test('startup lazy-load discards all eligible tabs with ZERO executeScript injections', () => {
    expect(swMetrics.startupLazyLoad100Tabs.discarded).toBeGreaterThanOrEqual(90);
    expect(swMetrics.startupLazyLoad100Tabs.executeScriptCalls).toBe(0);
  });

  test('warm alarm cycles hydrate session storage once and avoid duplicate queries', () => {
    // Hydrated once in memory -> 1 session.get across 5 cycles (was 6)
    expect(swMetrics.warmAlarm5Cycles250Tabs.sessionGetCalls).toBeLessThanOrEqual(1);
    // 5 alarm queries + 1 discarded count + 1 prune query (was 8+)
    expect(swMetrics.warmAlarm5Cycles250Tabs.tabsQueryCalls).toBeLessThanOrEqual(7);
    // Cached pausedUntil + single recordSuspensions read (was 3+)
    expect(swMetrics.warmAlarm5Cycles250Tabs.localGetCalls).toBeLessThanOrEqual(2);
  });

  test('burst tab creation coalesces session writes and activeTabLimit queries', () => {
    // Single session hydration instead of 30 IPC reads
    expect(swMetrics.burstTabCreation30Tabs.sessionGetCalls).toBeLessThanOrEqual(1);
    // Micro-batched writes instead of 60 individual storage.session.set IPCs
    expect(swMetrics.burstTabCreation30Tabs.sessionSetCalls).toBeLessThanOrEqual(4);
    // Coalesced activeTabLimit queries instead of 60 concurrent chrome.tabs.query calls
    expect(swMetrics.burstTabCreation30Tabs.tabsQueryCalls).toBeLessThanOrEqual(6);
    // Actually enforced the tab limit
    expect(swMetrics.burstTabCreation30Tabs.discarded).toBeGreaterThan(0);
  });
});

describe('Performance regression guards — Shared CPU hot paths', () => {
  let sharedMetrics;

  beforeAll(() => {
    sharedMetrics = runSharedBenchmarks();
  });

  test('URL parsing, whitelist matching, eligibility, and alarm scheduling stay within CI-safe budgets', () => {
    // Generous upper bounds catch O(N^2) regressions without flaking on shared CI CPUs
    expect(sharedMetrics.extractHost.elapsedMs).toBeLessThan(1500);
    expect(sharedMetrics.normalize.elapsedMs).toBeLessThan(1500);
    expect(sharedMetrics.domainMatch.elapsedMs).toBeLessThan(2000);
    expect(sharedMetrics.urlMatch.elapsedMs).toBeLessThan(2000);
    expect(sharedMetrics.eligible.elapsedMs).toBeLessThan(2500);
    expect(sharedMetrics.alarmDelay.elapsedMs).toBeLessThan(3000);
  });
});
