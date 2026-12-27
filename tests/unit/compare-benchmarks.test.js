// =============================================================================
// tests/unit/compare-benchmarks.test.js
// Unit tests for scripts/benchmark.js aggregation/baseline and
// scripts/compare-benchmarks.js diffing, IPC regression gating, and Markdown report.
// =============================================================================

const { aggregateBenchmarkRuns, buildBaselineSnapshot } = require('../../scripts/benchmark');
const {
  REPORT_MARKER,
  normalizeBenchmarkSnapshot,
  compareSnapshots,
  formatMarkdownReport,
} = require('../../scripts/compare-benchmarks');

function makeMetrics(overrides = {}) {
  return {
    shared: {
      extractHost: { name: 'extractHostname (50k)', iterations: 50000, elapsedMs: 10, opsPerSec: 5000000, sink: 1 },
      normalize: { name: 'normalizeUrl (50k)', iterations: 50000, elapsedMs: 8, opsPerSec: 6250000, sink: 1 },
      domainMatch: { name: 'findMatchingDomain compiled (100k)', iterations: 100000, elapsedMs: 25, opsPerSec: 4000000, sink: 1 },
      urlMatch: { name: 'findMatchingUrl compiled (100k)', iterations: 100000, elapsedMs: 20, opsPerSec: 5000000, sink: 1 },
      eligible: { name: 'isTabEligible compiled (100k)', iterations: 100000, elapsedMs: 40, opsPerSec: 2500000, sink: 1 },
      alarmDelay: { name: 'computeNextCheckDelayMs (300 tabs x 1000)', iterations: 1000, elapsedMs: 100, opsPerSec: 10000, sink: 1 },
      ...(overrides.shared || {}),
    },
    serviceWorker: {
      startupLazyLoad100Tabs: { elapsedMs: 5, discarded: 94, executeScriptCalls: 0 },
      warmAlarm5Cycles250Tabs: { elapsedMs: 2, sessionGetCalls: 1, tabsQueryCalls: 7, localGetCalls: 2 },
      burstTabCreation30Tabs: { elapsedMs: 120, sessionGetCalls: 1, sessionSetCalls: 1, tabsQueryCalls: 2, discarded: 110 },
      ...(overrides.serviceWorker || {}),
    },
    i18n: {
      iterations: 100,
      elapsedMs: 0.4,
      fetchCalls: 0,
      ...(overrides.i18n || {}),
    },
  };
}

describe('scripts/benchmark.js — aggregation & baseline snapshot', () => {
  test('aggregateBenchmarkRuns() computes median across runs', () => {
    const r1 = makeMetrics({ shared: { extractHost: { name: 'extractHostname (50k)', iterations: 50000, elapsedMs: 8, opsPerSec: 6250000, sink: 1 } } });
    const r2 = makeMetrics({ shared: { extractHost: { name: 'extractHostname (50k)', iterations: 50000, elapsedMs: 15, opsPerSec: 3333333, sink: 1 } } });
    const r3 = makeMetrics({ shared: { extractHost: { name: 'extractHostname (50k)', iterations: 50000, elapsedMs: 10, opsPerSec: 5000000, sink: 1 } } });

    const agg = aggregateBenchmarkRuns([r1, r2, r3]);
    expect(agg.shared.extractHost.elapsedMs).toBe(10);
    expect(agg.shared.extractHost.opsPerSec).toBe(5000000);
    expect(agg.serviceWorker.warmAlarm5Cycles250Tabs.tabsQueryCalls).toBe(7);
  });

  test('buildBaselineSnapshot() wraps metrics with release metadata', () => {
    const snap = buildBaselineSnapshot(makeMetrics(), { tag: 'v1.12.5', commit: 'abc1234567', rounds: 3 });
    expect(snap.schemaVersion).toBe(1);
    expect(snap.tag).toBe('v1.12.5');
    expect(snap.commit).toBe('abc1234567');
    expect(snap.rounds).toBe(3);
    expect(snap.metrics.shared.extractHost.elapsedMs).toBe(10);
  });
});

describe('scripts/compare-benchmarks.js', () => {
  test('normalizeBenchmarkSnapshot() accepts both wrapped baselines and raw metrics', () => {
    const raw = makeMetrics();
    const wrapped = buildBaselineSnapshot(raw, { tag: 'v1.12.5', rounds: 3 });
    expect(normalizeBenchmarkSnapshot(wrapped).tag).toBe('v1.12.5');
    expect(normalizeBenchmarkSnapshot(raw, 'local').tag).toBe('local');
  });

  test('detects faster, neutral, and slower timing deltas without false IPC regressions', () => {
    const base = buildBaselineSnapshot(makeMetrics(), { tag: 'v1.12.5', commit: '1111111', rounds: 3 });
    const curr = buildBaselineSnapshot(
      makeMetrics({
        shared: {
          extractHost: { name: 'extractHostname (50k)', iterations: 50000, elapsedMs: 7, opsPerSec: 7142857, sink: 1 }, // -30% faster
          alarmDelay: { name: 'computeNextCheckDelayMs (300 tabs x 1000)', iterations: 1000, elapsedMs: 135, opsPerSec: 7407, sink: 1 }, // +35% slower
        },
      }),
      { tag: 'pr', commit: '2222222', rounds: 3 }
    );

    const comp = compareSnapshots(base, curr);
    expect(comp.hasRegression).toBe(false);
    expect(comp.sharedRows.find((r) => r.key === 'extractHost').status).toBe('faster');
    expect(comp.sharedRows.find((r) => r.key === 'alarmDelay').status).toBe('slower');
    expect(comp.timingWarnings).toHaveLength(1);
  });

  test('flags deterministic IPC and i18n fetch increases as hard regressions', () => {
    const base = buildBaselineSnapshot(makeMetrics(), { tag: 'v1.12.5', rounds: 3 });
    const curr = buildBaselineSnapshot(
      makeMetrics({
        serviceWorker: {
          startupLazyLoad100Tabs: { elapsedMs: 5, discarded: 94, executeScriptCalls: 2 },
          warmAlarm5Cycles250Tabs: { elapsedMs: 2, sessionGetCalls: 1, tabsQueryCalls: 8, localGetCalls: 2 },
          burstTabCreation30Tabs: { elapsedMs: 120, sessionGetCalls: 1, sessionSetCalls: 1, tabsQueryCalls: 2, discarded: 110 },
        },
        i18n: { iterations: 100, elapsedMs: 0.4, fetchCalls: 1 },
      }),
      { tag: 'pr', rounds: 3 }
    );

    const comp = compareSnapshots(base, curr);
    expect(comp.hasRegression).toBe(true);
    expect(comp.ipcRegressions).toHaveLength(3);

    const md = formatMarkdownReport(comp, { baselineSource: 'latest GitHub Release asset' });
    expect(md.startsWith(REPORT_MARKER)).toBe(true);
    expect(md).toContain('`v1.12.5`');
    expect(md).toContain('🔴 Regression');
    expect(md).toContain('deterministic IPC regression(s) detected');
  });

  test('formatMarkdownReport() emits clean pass report when no regressions occur', () => {
    const base = buildBaselineSnapshot(makeMetrics(), { tag: 'v1.12.5', commit: 'aaaaaaa', rounds: 3 });
    const curr = buildBaselineSnapshot(makeMetrics(), { tag: 'pr', commit: 'bbbbbbb', rounds: 3 });
    const md = formatMarkdownReport(compareSnapshots(base, curr));
    expect(md.startsWith(REPORT_MARKER)).toBe(true);
    expect(md).toContain('No performance regressions detected');
    expect(md).toContain('### V8 Hot Paths');
    expect(md).toContain('### Service Worker IPC, Startup & I18n');
  });
});
