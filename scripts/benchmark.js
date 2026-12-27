#!/usr/bin/env node
// =============================================================================
// scripts/benchmark.js
// Performance benchmark suite for RAM Saver (CPU hot paths + MV3 SW IPC costs).
// Run via: npm run bench [-- --json]
// =============================================================================
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { performance } = require('perf_hooks');

const ROOT_DIR = path.resolve(__dirname, '..');
const shared = require(path.join(ROOT_DIR, 'utils/shared'));

const SW_PATH = path.join(ROOT_DIR, 'background/service-worker.js');
const I18N_PATH = path.join(ROOT_DIR, 'utils/i18n.js');

// ---------------------------------------------------------------------------
// Deterministic synthetic workload generators (power-user scale: 300-500 tabs)
// ---------------------------------------------------------------------------
function generateSampleUrls(count) {
  const hosts = [
    'github.com',
    'docs.github.com',
    'api.docs.github.com',
    'www.google.com',
    'mail.google.com',
    'app.slack.com',
    'notion.so',
    'linear.app',
    'news.ycombinator.com',
    'developer.mozilla.org',
    'stackoverflow.com',
    'en.wikipedia.org',
    'youtube.com',
    'music.youtube.com',
    'figma.com',
    'vercel.com',
    'aws.amazon.com',
    'console.cloud.google.com',
    'jira.company.internal.org',
    'www.reddit.com',
  ];
  const paths = [
    '/',
    '/dashboard/overview?tab=metrics&sort=desc#top',
    '/org/repo/pull/1428/files?w=1',
    '/docs/en-US/Web/API/URL#examples',
    '/projects/42/issues/991?filter=open',
    '/watch?v=dQw4w9WgXcQ&t=42s',
    '/search?q=chrome+manifest+v3+performance',
    '/settings/billing/invoices/',
  ];
  const urls = new Array(count);
  for (let i = 0; i < count; i++) {
    const h = hosts[i % hosts.length];
    const p = paths[i % paths.length];
    urls[i] = `https://${h}${p}`;
  }
  return urls;
}

function generateWhitelist(domainCount = 250, urlCount = 150) {
  const domains = [];
  for (let i = 0; i < domainCount; i++) {
    if (i === 0) domains.push('github.com');
    else if (i === 1) domains.push('www.google.com');
    else if (i === 2) domains.push('slack.com');
    else domains.push(`service-${i}.corp-domain-${i % 25}.example.com`);
  }
  const urls = [];
  for (let i = 0; i < urlCount; i++) {
    if (i === 0) urls.push('https://linear.app/projects/42');
    else if (i === 1) urls.push('https://notion.so/dashboard/overview');
    else urls.push(`https://app-${i % 30}.example.org/workspace/${i}/board`);
  }
  return { domains, urls };
}

function generateTabs(count, urls) {
  const tabs = new Array(count);
  for (let i = 0; i < count; i++) {
    tabs[i] = {
      id: i + 1,
      windowId: (i % 3) + 1,
      index: i,
      active: i === 0,
      discarded: false,
      pinned: i > 0 && i < 5,
      audible: i === 6,
      groupId: i % 10 === 0 ? 1 : -1,
      url: urls[i % urls.length],
      title: `Tab Title ${i + 1}`,
      favIconUrl: `https://example.com/fav-${i % 10}.png`,
    };
  }
  return tabs;
}

function measureSync(name, iterations, fn) {
  // Warmup for V8 TurboFan/Maglev JIT compilation
  for (let i = 0; i < Math.min(200, Math.max(20, Math.floor(iterations / 10))); i++) {
    fn();
  }
  const start = performance.now();
  let sink = 0;
  for (let i = 0; i < iterations; i++) {
    sink += fn() ? 1 : 0;
  }
  const elapsedMs = performance.now() - start;
  const opsPerSec = Math.round((iterations / Math.max(elapsedMs, 0.001)) * 1000);
  return {
    name,
    iterations,
    elapsedMs: Number(elapsedMs.toFixed(2)),
    opsPerSec,
    sink,
  };
}

// ---------------------------------------------------------------------------
// 1. CPU Hot-Path Microbenchmarks (utils/shared.js)
// ---------------------------------------------------------------------------
function runSharedBenchmarks() {
  const urls = generateSampleUrls(200);
  const { domains, urls: wlUrls } = generateWhitelist(250, 150);
  const compiled = shared.compileWhitelist(domains, wlUrls);
  const tabs = generateTabs(300, urls);
  const now = Date.now();
  const settings = {
    ...shared.DEFAULT_SETTINGS,
    whitelist: domains,
    whitelistUrls: wlUrls,
    noSuspendGrouped: false,
  };
  const activityMap = new Map();
  const exemptSet = new Set();
  const activityData = {};
  const exemptData = {};
  for (let i = 0; i < tabs.length; i++) {
    const ts = now - ((i % 45) * 60 * 1000);
    activityMap.set(tabs[i].id, ts);
    activityData[`tab_${tabs[i].id}`] = ts;
    if (i % 50 === 0) {
      exemptSet.add(tabs[i].id);
      exemptData[`exempt_tab_${tabs[i].id}`] = true;
    }
  }

  let idx = 0;
  const extractHost = measureSync('extractHostname (50k)', 50000, () => {
    const res = shared.extractHostname(urls[idx++ % urls.length]);
    return res.length;
  });

  idx = 0;
  const normalize = measureSync('normalizeUrl (50k)', 50000, () => {
    const res = shared.normalizeUrl(urls[idx++ % urls.length]);
    return res.length;
  });

  idx = 0;
  const domainMatch = measureSync('findMatchingDomain compiled (100k)', 100000, () => {
    return shared.findMatchingDomain(urls[idx++ % urls.length], compiled) !== null;
  });

  idx = 0;
  const urlMatch = measureSync('findMatchingUrl compiled (100k)', 100000, () => {
    return shared.findMatchingUrl(urls[idx++ % urls.length], compiled) !== null;
  });

  idx = 0;
  const eligible = measureSync('isTabEligible compiled (100k)', 100000, () => {
    const tab = tabs[idx++ % tabs.length];
    return shared.isTabEligible(
      tab,
      settings,
      activityMap.get(tab.id),
      now,
      false,
      exemptSet.has(tab.id),
      false,
      compiled
    ).eligible;
  });

  const alarmDelay = measureSync('computeNextCheckDelayMs (300 tabs x 1000)', 1000, () => {
    return shared.computeNextCheckDelayMs(
      tabs,
      settings,
      activityMap,
      exemptSet,
      now,
      null,
      compiled
    );
  });

  return {
    extractHost,
    normalize,
    domainMatch,
    urlMatch,
    eligible,
    alarmDelay,
  };
}

// ---------------------------------------------------------------------------
// 2. Service Worker IPC & Startup Workload Benchmarks
// ---------------------------------------------------------------------------
function createMockSwEnv({ sync = {}, local = {}, session = {}, tabs = [] } = {}) {
  const swSource = fs.readFileSync(SW_PATH, 'utf8');
  const counters = {
    sessionGet: 0,
    sessionSet: 0,
    localGet: 0,
    localSet: 0,
    tabsQuery: 0,
    executeScript: 0,
    tabsDiscard: 0,
  };

  const makeArea = (initial, getCounterKey, setCounterKey) => {
    const store = { ...initial };
    return {
      _data: store,
      get: async (keys) => {
        if (getCounterKey) counters[getCounterKey]++;
        if (keys === null || keys === undefined) return { ...store };
        if (typeof keys === 'string') return { [keys]: store[keys] };
        if (Array.isArray(keys)) {
          const res = {};
          for (const k of keys) {
            if (Object.prototype.hasOwnProperty.call(store, k)) res[k] = store[k];
          }
          return res;
        }
        const res = { ...keys };
        for (const k of Object.keys(keys)) {
          if (Object.prototype.hasOwnProperty.call(store, k)) res[k] = store[k];
        }
        return res;
      },
      set: async (items) => {
        if (setCounterKey) counters[setCounterKey]++;
        Object.assign(store, items);
      },
      remove: async (keys) => {
        const list = Array.isArray(keys) ? keys : [keys];
        for (const k of list) delete store[k];
      },
    };
  };

  const makeEvent = () => {
    const listeners = [];
    return {
      addListener: (fn) => listeners.push(fn),
      emit: (...args) => listeners.map((fn) => fn(...args)),
    };
  };

  const tabState = tabs.map((t) => ({ ...t }));
  const events = {
    onInstalled: makeEvent(),
    onStartup: makeEvent(),
    onAlarm: makeEvent(),
    onMessage: makeEvent(),
    onActivated: makeEvent(),
    onUpdated: makeEvent(),
    onCreated: makeEvent(),
    onRemoved: makeEvent(),
    onReplaced: makeEvent(),
    onWindowRemoved: makeEvent(),
    onFocusChanged: makeEvent(),
    onStorageChanged: makeEvent(),
    onContextMenuClicked: makeEvent(),
    onCommand: makeEvent(),
  };

  const chromeMock = {
    runtime: {
      id: 'bench-id',
      getURL: (p) => `chrome-extension://bench-id/${p}`,
      onInstalled: events.onInstalled,
      onStartup: events.onStartup,
      onMessage: events.onMessage,
    },
    storage: {
      sync: makeArea({ ...shared.DEFAULT_SETTINGS, ...sync }, null, null),
      local: makeArea({ ...local }, 'localGet', 'localSet'),
      session: makeArea({ ...session }, 'sessionGet', 'sessionSet'),
      onChanged: events.onStorageChanged,
    },
    alarms: {
      create: async () => {},
      clear: async () => true,
      onAlarm: events.onAlarm,
    },
    action: {
      setBadgeText: async () => {},
      setBadgeBackgroundColor: async () => {},
    },
    tabs: {
      query: async (q = {}) => {
        counters.tabsQuery++;
        return tabState.filter((t) => {
          if (q.discarded !== undefined && Boolean(t.discarded) !== q.discarded) return false;
          if (q.windowId !== undefined && t.windowId !== q.windowId) return false;
          if (q.active !== undefined && Boolean(t.active) !== q.active) return false;
          return true;
        });
      },
      get: async (id) => tabState.find((t) => t.id === id) || null,
      discard: async (id) => {
        counters.tabsDiscard++;
        const t = tabState.find((x) => x.id === id);
        if (t) t.discarded = true;
        return t;
      },
      reload: async () => {},
      update: async () => {},
      onActivated: events.onActivated,
      onUpdated: events.onUpdated,
      onCreated: events.onCreated,
      onRemoved: events.onRemoved,
      onReplaced: events.onReplaced,
    },
    windows: {
      WINDOW_ID_NONE: -1,
      getAll: async () => [{ id: 1, state: 'normal' }],
      onRemoved: events.onWindowRemoved,
      onFocusChanged: events.onFocusChanged,
    },
    scripting: {
      executeScript: async () => {
        counters.executeScript++;
        return [{ result: { aborted: false, reason: null, faviconChanged: false } }];
      },
    },
    system: {
      memory: {
        getInfo: async () => ({ capacity: 16 * 1024 ** 3, availableCapacity: 2 * 1024 ** 3 }),
      },
    },
    contextMenus: {
      removeAll: (cb) => cb && cb(),
      create: () => {},
      onClicked: events.onContextMenuClicked,
    },
    commands: { onCommand: events.onCommand },
    i18n: {
      getUILanguage: () => 'en',
      getMessage: (k) => k,
    },
  };

  const sandbox = {
    chrome: chromeMock,
    importScripts: () => {},
    fetch: async () => ({ json: async () => ({}) }),
    navigator: { onLine: true },
    setTimeout,
    clearTimeout,
    Date,
    Math,
    Map,
    Set,
    Promise,
    Array,
    Object,
    Number,
    String,
    Boolean,
    console,
  };
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.RamSaverUtils = shared;

  vm.createContext(sandbox);
  vm.runInContext(swSource, sandbox);

  return { counters, events, tabState };
}

async function runServiceWorkerBenchmarks() {
  const urls = generateSampleUrls(200);
  const now = Date.now();

  // Scenario A: Startup lazy-load with 100 restored tabs
  const startupTabs = generateTabs(100, urls);
  const swStartup = createMockSwEnv({
    sync: { lazyLoadStartup: true, markSuspendedTitle: true },
    tabs: startupTabs,
  });
  const startA = performance.now();
  await Promise.all(swStartup.events.onStartup.emit());
  const startupMs = Number((performance.now() - startA).toFixed(2));

  // Scenario B: 5 consecutive warm alarm cycles with 250 tabs (10 eligible each time)
  const alarmTabs = generateTabs(250, urls);
  const sessionInit = {};
  for (let i = 0; i < alarmTabs.length; i++) {
    sessionInit[`tab_${alarmTabs[i].id}`] = i >= 10 && i < 20
      ? now - 60 * 60 * 1000
      : now - 5 * 60 * 1000;
  }
  const swAlarm = createMockSwEnv({
    sync: { thresholdMinutes: 30 },
    session: sessionInit,
    tabs: alarmTabs,
  });
  const startB = performance.now();
  for (let round = 0; round < 5; round++) {
    await Promise.all(swAlarm.events.onAlarm.emit({ name: shared.ALARM_NAME }));
  }
  const alarmMs = Number((performance.now() - startB).toFixed(2));

  // Scenario C: Burst opening 30 tabs with activeTabLimit=true over 100 existing tabs
  const burstTabs = generateTabs(100, urls);
  const burstSession = {};
  for (let i = 0; i < burstTabs.length; i++) {
    burstSession[`tab_${burstTabs[i].id}`] = now - (100 - i) * 60 * 1000;
  }
  const swBurst = createMockSwEnv({
    sync: { activeTabLimit: true, activeTabLimitCount: 20 },
    session: burstSession,
    tabs: burstTabs,
  });
  const startC = performance.now();
  const createdPromises = [];
  for (let i = 0; i < 30; i++) {
    const newTab = {
      id: 1000 + i,
      windowId: 1,
      active: false,
      discarded: false,
      url: urls[i % urls.length],
    };
    swBurst.tabState.push(newTab);
    createdPromises.push(...swBurst.events.onCreated.emit(newTab));
    swBurst.events.onUpdated.emit(newTab.id, { status: 'complete' });
  }
  await Promise.all(createdPromises);
  // Wait for micro-batched timers to flush cleanly
  await new Promise((r) => setTimeout(r, 120));
  const burstMs = Number((performance.now() - startC).toFixed(2));

  return {
    startupLazyLoad100Tabs: {
      elapsedMs: startupMs,
      discarded: swStartup.counters.tabsDiscard,
      executeScriptCalls: swStartup.counters.executeScript,
    },
    warmAlarm5Cycles250Tabs: {
      elapsedMs: alarmMs,
      sessionGetCalls: swAlarm.counters.sessionGet,
      tabsQueryCalls: swAlarm.counters.tabsQuery,
      localGetCalls: swAlarm.counters.localGet,
    },
    burstTabCreation30Tabs: {
      elapsedMs: burstMs,
      sessionGetCalls: swBurst.counters.sessionGet,
      sessionSetCalls: swBurst.counters.sessionSet,
      tabsQueryCalls: swBurst.counters.tabsQuery,
      discarded: swBurst.counters.tabsDiscard,
    },
  };
}

// ---------------------------------------------------------------------------
// 3. I18n Init Benchmark
// ---------------------------------------------------------------------------
async function runI18nBenchmark() {
  const source = fs.readFileSync(I18N_PATH, 'utf8');
  let fetchCalls = 0;
  const enMessages = JSON.parse(
    fs.readFileSync(path.join(ROOT_DIR, '_locales/en/messages.json'), 'utf8')
  );

  const sandbox = {
    window: {},
    navigator: { language: 'en-US' },
    document: { documentElement: { lang: 'en' }, querySelectorAll: () => [] },
    chrome: {
      storage: { sync: { get: async () => ({ userLanguage: 'auto' }) } },
      runtime: { getURL: (p) => `chrome-extension://bench/${p}` },
      i18n: {
        getUILanguage: () => 'en-US',
        getMessage: (k) => enMessages[k]?.message || '',
      },
    },
    fetch: async () => {
      fetchCalls++;
      return { json: async () => enMessages };
    },
    Object,
    String,
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);

  const iterations = 100;
  const start = performance.now();
  for (let i = 0; i < iterations; i++) {
    await sandbox.I18n.init('auto');
  }
  const elapsedMs = Number((performance.now() - start).toFixed(2));
  return { iterations, elapsedMs, fetchCalls };
}

async function runAll() {
  const sharedMetrics = runSharedBenchmarks();
  const swMetrics = await runServiceWorkerBenchmarks();
  const i18nMetrics = await runI18nBenchmark();
  return { shared: sharedMetrics, serviceWorker: swMetrics, i18n: i18nMetrics };
}

function computeMedian(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

function aggregateBenchmarkRuns(runs) {
  if (!Array.isArray(runs) || runs.length === 0) {
    throw new Error('At least one benchmark run is required');
  }
  if (runs.length === 1) return runs[0];

  const first = runs[0];
  const sharedAgg = {};
  for (const key of Object.keys(first.shared)) {
    const sample = first.shared[key];
    sharedAgg[key] = {
      name: sample.name,
      iterations: sample.iterations,
      elapsedMs: Number(computeMedian(runs.map((r) => r.shared[key].elapsedMs)).toFixed(2)),
      opsPerSec: Math.round(computeMedian(runs.map((r) => r.shared[key].opsPerSec))),
      sink: sample.sink,
    };
  }

  const swAgg = {};
  for (const scenario of Object.keys(first.serviceWorker)) {
    const sample = first.serviceWorker[scenario];
    const agg = {};
    for (const field of Object.keys(sample)) {
      const vals = runs.map((r) => r.serviceWorker[scenario][field]);
      agg[field] = field === 'elapsedMs'
        ? Number(computeMedian(vals).toFixed(2))
        : Math.round(computeMedian(vals));
    }
    swAgg[scenario] = agg;
  }

  const i18nAgg = {
    iterations: first.i18n.iterations,
    elapsedMs: Number(computeMedian(runs.map((r) => r.i18n.elapsedMs)).toFixed(2)),
    fetchCalls: Math.round(computeMedian(runs.map((r) => r.i18n.fetchCalls))),
  };

  return { shared: sharedAgg, serviceWorker: swAgg, i18n: i18nAgg };
}

async function runMedian(rounds = 3) {
  const safeRounds = Math.max(1, Math.min(15, Math.round(Number(rounds) || 1)));
  const runs = [];
  for (let i = 0; i < safeRounds; i++) {
    runs.push(await runAll());
  }
  return aggregateBenchmarkRuns(runs);
}

function buildBaselineSnapshot(metrics, { tag, commit, rounds = 1 } = {}) {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
  const version = pkg.version || '0.0.0';
  const resolvedTag = tag || `v${version}`;
  return {
    schemaVersion: 1,
    version,
    tag: resolvedTag,
    commit: commit || process.env.GITHUB_SHA || '',
    nodeVersion: process.version,
    platform: `${process.platform}-${process.arch}`,
    rounds,
    capturedAt: new Date().toISOString(),
    metrics,
  };
}

function parseCliArgs(argv) {
  const args = { json: false, rounds: null, savePath: null, tag: null };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--json') {
      args.json = true;
    } else if (token === '--rounds' && argv[i + 1]) {
      args.rounds = Math.max(1, Math.min(15, parseInt(argv[++i], 10) || 1));
    } else if (token === '--save' && argv[i + 1]) {
      args.savePath = argv[++i];
    } else if (token === '--tag' && argv[i + 1]) {
      args.tag = argv[++i];
    }
  }
  if (args.rounds === null) {
    args.rounds = args.savePath ? 3 : 1;
  }
  return args;
}

if (require.main === module) {
  const cli = parseCliArgs(process.argv.slice(2));
  runMedian(cli.rounds).then((results) => {
    if (cli.savePath) {
      const snapshot = buildBaselineSnapshot(results, {
        tag: cli.tag,
        rounds: cli.rounds,
      });
      const absPath = path.resolve(process.cwd(), cli.savePath);
      fs.mkdirSync(path.dirname(absPath), { recursive: true });
      fs.writeFileSync(absPath, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
      if (cli.json) {
        console.log(JSON.stringify(snapshot, null, 2));
      } else {
        console.log(`Saved benchmark baseline (${snapshot.tag}, ${cli.rounds} rounds) to ${cli.savePath}`);
      }
      return;
    }

    if (cli.json) {
      console.log(JSON.stringify(results, null, 2));
      return;
    }
    console.log('=== RAM Saver Performance Benchmark ===\n');
    console.log('[1] Shared V8 Hot Paths:');
    for (const m of Object.values(results.shared)) {
      console.log(`  - ${m.name}: ${m.elapsedMs} ms (${m.opsPerSec.toLocaleString()} ops/sec)`);
    }
    console.log('\n[2] Service Worker IPC & Startup:');
    console.log('  - Startup lazy-load (100 tabs):', JSON.stringify(results.serviceWorker.startupLazyLoad100Tabs));
    console.log('  - Warm alarm (5 cycles x 250 tabs):', JSON.stringify(results.serviceWorker.warmAlarm5Cycles250Tabs));
    console.log('  - Burst tab creation (30 tabs, activeTabLimit):', JSON.stringify(results.serviceWorker.burstTabCreation30Tabs));
    console.log('\n[3] I18n Init (auto, 100 runs):', JSON.stringify(results.i18n));
  });
}

module.exports = {
  runAll,
  runMedian,
  runSharedBenchmarks,
  runServiceWorkerBenchmarks,
  runI18nBenchmark,
  aggregateBenchmarkRuns,
  buildBaselineSnapshot,
};
