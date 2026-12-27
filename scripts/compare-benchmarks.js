#!/usr/bin/env node
// =============================================================================
// scripts/compare-benchmarks.js
// Compares current benchmark metrics against the saved latest-release baseline,
// generates a Markdown report for PR comments / GitHub Step Summary, and gates
// deterministic IPC regressions.
//
// Run via:
//   node scripts/compare-benchmarks.js --baseline benchmarks/baseline.json [--rounds 3]
// =============================================================================
'use strict';

const fs = require('fs');
const path = require('path');
const { runMedian, buildBaselineSnapshot } = require('./benchmark');

const REPORT_MARKER = '<!-- ram-saver-perf-report -->';

const DEFAULT_THRESHOLDS = Object.freeze({
  fasterPct: -10,
  fasterMinAbsMs: 0.5,
  slowerPct: 25,
  slowerMinAbsMs: 2,
  severePct: 50,
  severeMinAbsMs: 10,
});

function normalizeBenchmarkSnapshot(raw, fallbackLabel = 'unknown') {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Invalid benchmark snapshot payload');
  }
  const metrics = raw.metrics && typeof raw.metrics === 'object' ? raw.metrics : raw;
  if (!metrics.shared || !metrics.serviceWorker || !metrics.i18n) {
    throw new Error('Benchmark snapshot missing shared, serviceWorker, or i18n sections');
  }
  return {
    version: raw.version || fallbackLabel,
    tag: raw.tag || (raw.version ? `v${raw.version}` : fallbackLabel),
    commit: raw.commit || '',
    nodeVersion: raw.nodeVersion || '',
    platform: raw.platform || '',
    rounds: raw.rounds || 1,
    capturedAt: raw.capturedAt || '',
    metrics,
  };
}

function classifyTimingDelta(baseMs, currMs, thresholds = DEFAULT_THRESHOLDS) {
  const deltaMs = Number((currMs - baseMs).toFixed(2));
  const deltaPct = baseMs > 0
    ? Number((((currMs - baseMs) / baseMs) * 100).toFixed(1))
    : (currMs > 0 ? 100 : 0);

  let status = 'same';
  if (deltaPct <= thresholds.fasterPct && Math.abs(deltaMs) >= thresholds.fasterMinAbsMs) {
    status = 'faster';
  } else if (deltaPct >= thresholds.severePct && deltaMs >= thresholds.severeMinAbsMs) {
    status = 'severe';
  } else if (deltaPct >= thresholds.slowerPct && deltaMs >= thresholds.slowerMinAbsMs) {
    status = 'slower';
  }

  return { baseMs, currMs, deltaMs, deltaPct, status };
}

function classifyIpcDelta(baseVal, currVal) {
  const delta = currVal - baseVal;
  let status = 'same';
  if (delta < 0) status = 'faster';
  else if (delta > 0) status = 'regression';
  return { baseVal, currVal, delta, status };
}

function compareSnapshots(rawBaseline, rawCurrent, options = {}) {
  const baseline = normalizeBenchmarkSnapshot(rawBaseline, 'baseline');
  const current = normalizeBenchmarkSnapshot(rawCurrent, 'current');
  const thresholds = { ...DEFAULT_THRESHOLDS, ...(options.thresholds || {}) };

  const sharedRows = [];
  const ipcRows = [];
  const ipcRegressions = [];
  const timingWarnings = [];

  for (const key of Object.keys(current.metrics.shared)) {
    const currItem = current.metrics.shared[key];
    const baseItem = baseline.metrics.shared[key];
    if (!baseItem) continue;
    const timing = classifyTimingDelta(baseItem.elapsedMs, currItem.elapsedMs, thresholds);
    const opsDeltaPct = baseItem.opsPerSec > 0
      ? Number((((currItem.opsPerSec - baseItem.opsPerSec) / baseItem.opsPerSec) * 100).toFixed(1))
      : 0;
    const row = {
      key,
      name: currItem.name || key,
      ...timing,
      baseOps: baseItem.opsPerSec,
      currOps: currItem.opsPerSec,
      opsDeltaPct,
    };
    sharedRows.push(row);
    if (row.status === 'slower' || row.status === 'severe') {
      timingWarnings.push(row);
    }
  }

  const ipcSpecs = [
    {
      label: 'Startup lazy-load (100 tabs) — executeScriptCalls',
      get: (m) => m.serviceWorker.startupLazyLoad100Tabs?.executeScriptCalls,
      type: 'ipc',
    },
    {
      label: 'Startup lazy-load (100 tabs) — elapsedMs',
      get: (m) => m.serviceWorker.startupLazyLoad100Tabs?.elapsedMs,
      type: 'timing',
    },
    {
      label: 'Warm alarm (5x250 tabs) — sessionGetCalls',
      get: (m) => m.serviceWorker.warmAlarm5Cycles250Tabs?.sessionGetCalls,
      type: 'ipc',
    },
    {
      label: 'Warm alarm (5x250 tabs) — tabsQueryCalls',
      get: (m) => m.serviceWorker.warmAlarm5Cycles250Tabs?.tabsQueryCalls,
      type: 'ipc',
    },
    {
      label: 'Warm alarm (5x250 tabs) — localGetCalls',
      get: (m) => m.serviceWorker.warmAlarm5Cycles250Tabs?.localGetCalls,
      type: 'ipc',
    },
    {
      label: 'Warm alarm (5x250 tabs) — elapsedMs',
      get: (m) => m.serviceWorker.warmAlarm5Cycles250Tabs?.elapsedMs,
      type: 'timing',
    },
    {
      label: 'Burst creation (30 tabs) — sessionGetCalls',
      get: (m) => m.serviceWorker.burstTabCreation30Tabs?.sessionGetCalls,
      type: 'ipc',
    },
    {
      label: 'Burst creation (30 tabs) — sessionSetCalls',
      get: (m) => m.serviceWorker.burstTabCreation30Tabs?.sessionSetCalls,
      type: 'ipc',
    },
    {
      label: 'Burst creation (30 tabs) — tabsQueryCalls',
      get: (m) => m.serviceWorker.burstTabCreation30Tabs?.tabsQueryCalls,
      type: 'ipc',
    },
    {
      label: 'I18n init (100 runs) — fetchCalls',
      get: (m) => m.i18n?.fetchCalls,
      type: 'ipc',
    },
    {
      label: 'I18n init (100 runs) — elapsedMs',
      get: (m) => m.i18n?.elapsedMs,
      type: 'timing',
    },
  ];

  for (const spec of ipcSpecs) {
    const baseVal = spec.get(baseline.metrics);
    const currVal = spec.get(current.metrics);
    if (typeof baseVal !== 'number' || typeof currVal !== 'number') continue;

    if (spec.type === 'ipc') {
      const diff = classifyIpcDelta(baseVal, currVal);
      const row = { label: spec.label, type: 'ipc', ...diff };
      ipcRows.push(row);
      if (diff.status === 'regression') {
        ipcRegressions.push(row);
      }
    } else {
      const timing = classifyTimingDelta(baseVal, currVal, thresholds);
      const row = { label: spec.label, type: 'timing', ...timing };
      ipcRows.push(row);
      if (timing.status === 'slower' || timing.status === 'severe') {
        timingWarnings.push(row);
      }
    }
  }

  return {
    baseline,
    current,
    sharedRows,
    ipcRows,
    ipcRegressions,
    timingWarnings,
    hasRegression: ipcRegressions.length > 0,
  };
}

function formatSigned(num, suffix = '') {
  if (num > 0) return `+${num}${suffix}`;
  return `${num}${suffix}`;
}

function statusBadge(status) {
  switch (status) {
    case 'faster': return '🟢 Faster';
    case 'same': return '⚪ ~Same';
    case 'slower': return '🟡 Slower';
    case 'severe': return '🟠 Much slower';
    case 'regression': return '🔴 Regression';
    default: return '⚪';
  }
}

function formatMarkdownReport(comparison, { baselineSource = '' } = {}) {
  const { baseline, current, sharedRows, ipcRows, ipcRegressions, timingWarnings } = comparison;
  const lines = [
    REPORT_MARKER,
    '## ⚡ Performance Benchmark Comparison',
    '',
  ];

  const baseMeta = [
    `\`${baseline.tag}\``,
    baseline.commit ? `(\`${baseline.commit.slice(0, 7)}\`)` : '',
    baseline.nodeVersion ? `Node \`${baseline.nodeVersion}\`` : '',
    baseline.platform ? `\`${baseline.platform}\`` : '',
  ].filter(Boolean).join(' ');

  const currMeta = [
    current.commit ? `\`${current.commit.slice(0, 7)}\`` : 'current',
    current.nodeVersion ? `Node \`${current.nodeVersion}\`` : '',
    current.platform ? `\`${current.platform}\`` : '',
    `median of ${current.rounds} run${current.rounds === 1 ? '' : 's'}`,
  ].filter(Boolean).join(' · ');

  lines.push(`**Baseline:** ${baseMeta}${baselineSource ? ` _(${baselineSource})_` : ''}`);
  lines.push(`**Current:** ${currMeta}`);
  lines.push('');

  if (ipcRegressions.length > 0) {
    lines.push(
      `> [!CAUTION]\n> **${ipcRegressions.length} deterministic IPC regression(s) detected** compared to \`${baseline.tag}\`.`
    );
  } else if (timingWarnings.length > 0) {
    lines.push(
      `> [!WARNING]\n> All deterministic IPC budgets matched or improved vs \`${baseline.tag}\`. **${timingWarnings.length} timing metric(s)** were slower (may reflect CI runner variance).`
    );
  } else {
    lines.push(
      `> [!TIP]\n> **No performance regressions detected** compared to \`${baseline.tag}\`.`
    );
  }

  lines.push('');
  lines.push('### V8 Hot Paths (`utils/shared.js`)');
  lines.push('');
  lines.push('| Benchmark | Baseline | Current | Delta | Throughput | Status |');
  lines.push('| :--- | ---: | ---: | ---: | ---: | :--- |');
  for (const r of sharedRows) {
    const deltaText = `${formatSigned(r.deltaMs, ' ms')} (${formatSigned(r.deltaPct, '%')})`;
    const throughput = `${r.currOps.toLocaleString('en-US')} ops/s (${formatSigned(r.opsDeltaPct, '%')})`;
    lines.push(
      `| ${r.name} | ${r.baseMs} ms | ${r.currMs} ms | ${deltaText} | ${throughput} | ${statusBadge(r.status)} |`
    );
  }

  lines.push('');
  lines.push('### Service Worker IPC, Startup & I18n');
  lines.push('');
  lines.push('| Metric | Baseline | Current | Delta | Status |');
  lines.push('| :--- | ---: | ---: | ---: | :--- |');
  for (const r of ipcRows) {
    if (r.type === 'ipc') {
      lines.push(
        `| ${r.label} | ${r.baseVal} | ${r.currVal} | ${formatSigned(r.delta)} | ${statusBadge(r.status)} |`
      );
    } else {
      const deltaText = `${formatSigned(r.deltaMs, ' ms')} (${formatSigned(r.deltaPct, '%')})`;
      lines.push(
        `| ${r.label} | ${r.baseMs} ms | ${r.currMs} ms | ${deltaText} | ${statusBadge(r.status)} |`
      );
    }
  }

  lines.push('');
  lines.push(
    '_Baseline is automatically refreshed and archived as a GitHub Release asset (`benchmark-baseline.json`) on every release._'
  );
  return `${lines.join('\n')}\n`;
}

function parseCliArgs(argv) {
  const args = {
    baselinePath: 'benchmarks/baseline.json',
    currentPath: null,
    rounds: 3,
    markdownPath: null,
    jsonPath: null,
    baselineSource: '',
    failOnRegression: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--baseline' && argv[i + 1]) args.baselinePath = argv[++i];
    else if (token === '--current' && argv[i + 1]) args.currentPath = argv[++i];
    else if (token === '--rounds' && argv[i + 1]) args.rounds = Math.max(1, Math.min(15, parseInt(argv[++i], 10) || 3));
    else if (token === '--markdown' && argv[i + 1]) args.markdownPath = argv[++i];
    else if (token === '--json' && argv[i + 1]) args.jsonPath = argv[++i];
    else if (token === '--baseline-source' && argv[i + 1]) args.baselineSource = argv[++i];
    else if (token === '--fail-on-regression') args.failOnRegression = true;
  }
  return args;
}

async function main() {
  const cli = parseCliArgs(process.argv.slice(2));
  const absBaseline = path.resolve(process.cwd(), cli.baselinePath);
  if (!fs.existsSync(absBaseline)) {
    throw new Error(`Baseline file not found: ${cli.baselinePath}`);
  }
  const rawBaseline = JSON.parse(fs.readFileSync(absBaseline, 'utf8'));

  let rawCurrent;
  if (cli.currentPath) {
    rawCurrent = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), cli.currentPath), 'utf8'));
  } else {
    const metrics = await runMedian(cli.rounds);
    rawCurrent = buildBaselineSnapshot(metrics, { rounds: cli.rounds });
  }

  const comparison = compareSnapshots(rawBaseline, rawCurrent);
  const markdown = formatMarkdownReport(comparison, {
    baselineSource: cli.baselineSource,
  });

  if (cli.markdownPath) {
    const absMd = path.resolve(process.cwd(), cli.markdownPath);
    fs.mkdirSync(path.dirname(absMd), { recursive: true });
    fs.writeFileSync(absMd, markdown, 'utf8');
  }
  if (cli.jsonPath) {
    const absJson = path.resolve(process.cwd(), cli.jsonPath);
    fs.mkdirSync(path.dirname(absJson), { recursive: true });
    fs.writeFileSync(absJson, `${JSON.stringify(comparison, null, 2)}\n`, 'utf8');
  }

  console.log(markdown);

  if (cli.failOnRegression && comparison.hasRegression) {
    console.error(
      `Performance regression check failed: ${comparison.ipcRegressions.length} IPC regression(s) detected.`
    );
    process.exit(1);
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
}

module.exports = {
  REPORT_MARKER,
  DEFAULT_THRESHOLDS,
  normalizeBenchmarkSnapshot,
  classifyTimingDelta,
  classifyIpcDelta,
  compareSnapshots,
  formatMarkdownReport,
};
