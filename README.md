# RAM Saver

> An open source Chrome extension that saves RAM by automatically suspending inactive tabs.

[Chrome Web Store](https://chromewebstore.google.com/detail/ram-saver/fjanjppngijeihokglnnhojmmkgojkko) · [Website](https://wsixx.github.io/chrome-ram-saver/) · [Privacy Policy](https://wsixx.github.io/chrome-ram-saver/privacy.html) · [Latest Release](https://github.com/WSixx/chrome-ram-saver/releases/latest)

[![CI](https://github.com/WSixx/chrome-ram-saver/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/WSixx/chrome-ram-saver/actions/workflows/ci.yml)
[![GitHub release](https://img.shields.io/github/v/release/WSixx/chrome-ram-saver?color=2ea44f&logo=github)](https://github.com/WSixx/chrome-ram-saver/releases)
[![Manifest V3](https://img.shields.io/badge/Chrome_MV3-Compliant-blue?logo=googlechrome&logoColor=white)](https://developer.chrome.com/docs/extensions/mv3/)
[![ESLint](https://img.shields.io/badge/Code_Quality-ESLint-4B32C3?logo=eslint&logoColor=white)](https://eslint.org/)
[![Zero Telemetry](https://img.shields.io/badge/Telemetry-0%25_Local-brightgreen?logo=shield&logoColor=white)](https://github.com/WSixx/chrome-ram-saver#-privacy--zero-telemetry)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://github.com/WSixx/chrome-ram-saver/blob/main/LICENSE)

<p align="center">
  <img src=".github/assets/promo-tile.jpg" alt="RAM Saver — Suspend inactive tabs automatically & save Chrome memory" width="440" />
</p>

---

## Features

- ⚡ **Automatic suspension** — tabs inactive for a configurable time are suspended using Chrome's native `tabs.discard()` API
- ⏸ **Temporary pause (Snooze)** — pause auto-suspension for 30 min, 1h, 2h, or 4h with automatic resume via `chrome.alarms`
- 🧠 **Live system RAM monitor & smart threshold** — view real system RAM usage locally (`chrome.system.memory`) and optionally auto-suspend only when RAM pressure exceeds a configurable percentage
- 💾 **Expanded local statistics & 7-day history** — track real-time session savings, daily suspensions, 7-day visual bar chart, simultaneous peak records, and automatic vs. manual breakdown
- 📑 **Window tabs manager** — live-updating tab drawer in popup with status filter pills, color-coded Chrome Tab Groups badges & group suspend/wake bar, duplicate tab detector & one-click closer (`🧹`), per-tab countdown/immunity reason, "This window" vs. "All windows" quick actions, background individual wake (`🔄`), and bulk "Wake all"
- 🎵 **Smart exclusions** — configurable protection for audio, pinned tabs, tab groups, `userActivation`-aware unsaved forms (including `<select>` and modern `contenteditable` editors), browser-protected (`autoDiscardable`) & loading tabs, offline state, and Picture-in-Picture / active calls (camera/mic streams)
- 🛡️ **Whitelist with search & batch add** — exclude domains (including `localhost`, IPv4, and ports) or specific URLs, filter entries in real time, paste multiple items at once, with automatic 8 KB sync quota protection
- 📦 **Local JSON Backup & Restore** — export and import all settings and whitelists locally as a validated JSON file (zero cloud/external servers)
- 🎚️ **Flexible extended timer** — slider and quick presets from 1 minute up to 12 hours
- 💤 **Visual indicators** — suspended tabs show a 💤 in the title and a gray "Z" favicon in Chrome's tab bar
- 🌍 **Trilingual** — English, Português (Brasil), and Español with a language picker
- 🌙 **Manual & System Theme Picker** — choose Light, Dark, or Auto (system) mode with zero-flash persistence
- 🔘 **Global toggle** — pause all auto-suspension without uninstalling
- 🖱️ **Context menu** — right-click anywhere to suspend the current tab, suspend other tabs, wake suspended tabs in the window, or whitelist the domain
- ⌨️ **Keyboard shortcuts** — `Alt+Shift+S` to suspend current tab, `Alt+Shift+O` to suspend other tabs (fully customizable in Chrome)
- 📌 **Suspend on minimize** — suspend tabs when Chrome windows are minimized
- 🚀 **Advanced optimization** — lazy startup loading, active tab limit, aggressive saving mode, and RAM-pressure gating
- 🔒 **100% Privacy & Zero Telemetry** — no tracking, no analytics, no external servers; everything stays local on your machine

## How it works

1. The **service worker** tracks tab activity in memory (backed by `chrome.storage.session`) with micro-batched writes
2. An adaptive **Chrome Alarm** schedules the next wakeup precisely for the earliest eligible background tab — allowing the service worker to sleep with zero idle polling
3. Eligible tabs are suspended via `chrome.tabs.discard()` — Chrome's native, efficient API
4. Suspended tabs stay in your tab bar and reload on click, just like before

## RAM Estimation

RAM savings are estimated at **60 MB per suspended tab** — a conservative average.
Actual savings vary by tab content. There's no Chrome API that exposes per-tab memory usage in Manifest V3.

## Installation (Development)

1. Clone this repo
2. Open Chrome → `chrome://extensions`
3. Enable **Developer Mode** (top right)
4. Click **Load unpacked** → select this folder
5. Done! The RAM Saver icon appears in your toolbar

## Project Structure

```
ram-saver/
├── manifest.json
├── background/
│   └── service-worker.js     # Core logic: tracking, alarms, suspension, advanced features
├── popup/
│   ├── popup.html
│   ├── popup.css
│   └── popup.js
├── options/
│   ├── options.html
│   ├── options.css
│   └── options.js
├── utils/
│   ├── shared.js             # Shared constants & pure logic (SW, UI, Jest)
│   └── i18n.js               # Custom i18n loader (native fast-path + language picker)
├── scripts/
│   ├── benchmark.js          # Performance benchmark suite (V8 hot paths + SW IPC + i18n)
│   ├── compare-benchmarks.js # Compares current benchmarks vs latest release baseline (Markdown + IPC gate)
│   └── extract-changelog.js  # Release note extractor for GitHub Releases
├── benchmarks/
│   └── baseline.json         # Fallback performance baseline (latest release asset overrides in CI)
├── _locales/
│   ├── en/messages.json
│   ├── pt_BR/messages.json
│   └── es/messages.json
└── icons/
    ├── icon16.png
    ├── icon48.png
    ├── icon128.png
    ├── suspended16.png        # Gray "Z" favicon for suspended tabs
    └── suspended32.png
```

## Testing

The project has three automated test layers enforced in CI. **Requires Node.js ≥ 22 (Node 26 LTS recommended).**

### Setup

```bash
npm ci
npx playwright install chromium   # for e2e only
```

### Unit tests (Jest)

Pure logic, Service Worker behavior, manifest integrity, localization parity, and security posture — no browser required. Runs in seconds.

```bash
npm run test:unit          # run all unit & regression suites
npm run test:watch         # watch mode during development
npm run test:coverage      # with coverage report
```

Covers:
- `normalizeUrl`, `extractHostname`, `compileWhitelist`, `isDomainWhitelisted`, `isUrlWhitelisted`, `isSystemUrl`
- Tab eligibility, immunity reasons, snooze, RAM threshold, and adaptive alarm scheduling
- Input validation, CSP/SSRF security hardening, Service Worker lifecycle, manifest structure, and trilingual i18n parity

### Performance benchmarks & regression guards

RAM Saver enforces automated performance regression guards as a **required CI gate** (`Performance Benchmarks & Regression Guards`) before E2E tests run:

- **Automatic release baselines**: Every time a new release is published via `release-please`, CI captures a 3-round median benchmark snapshot and uploads `benchmark-baseline.json` as an official GitHub Release asset.
- **Automatic PR comparison**: Every Pull Request downloads the latest GitHub Release's `benchmark-baseline.json` (falling back to `benchmarks/baseline.json`), compares V8 hot paths and Service Worker IPC budgets against it, posts/updates a sticky comparison table comment on the PR, publishes to the GitHub Step Summary, and fails CI on deterministic IPC regressions.

```bash
npm run test:perf          # run performance & IPC regression guards (CI gate)
npm run bench              # print full benchmark metrics (add `-- --json` for JSON output)
npm run bench:compare      # compare local branch (3-round median) against benchmarks/baseline.json
npm run bench:save         # refresh benchmarks/baseline.json locally
```

Verifies:
- **V8 CPU hot paths**: zero-allocation URL parsing (`extractHostname`, `normalizeUrl`), reversed-label suffix trie whitelist matching, `isTabEligible`, and `computeNextCheckDelayMs` at 300-tab scale
- **Service Worker IPC budgets**: zero `executeScript` injections during startup lazy-load, single-hydration `chrome.storage.session` mirror across warm alarm cycles, and micro-batched/coalesced writes & queries on burst tab creation
- **I18n fast-path**: zero `fetch()` calls when the active language matches Chrome's native UI locale

### End-to-end tests (Playwright)

Opens Chrome with the extension installed and tests the real UI.

```bash
npm run test:e2e
```

Covers popup (toggle, timer, snooze, live system RAM bar, window tabs manager, tab groups, duplicates, window scope, stats, buttons) and options page (slider, presets, theme picker, local JSON backup/restore, all toggles, whitelist search/batch/CRUD, advanced section, 7-day history stats, about) without console or CSP errors.

### Code Quality & Linting

```bash
npm run lint
```

Uses ESLint to catch syntax errors, undeclared variables, and code smell before pushing.

### Test structure

```
tests/
├── unit/
│   ├── tab-utils.test.js         # URL, hostname & compiled whitelist tests
│   ├── suspension-logic.test.js  # Eligibility, immunity, snooze, RAM & alarm tests
│   ├── validation.test.js        # Input validation & normalization tests
│   ├── service-worker.test.js    # Service Worker lifecycle, IPC auth & storage sync tests
│   ├── performance.test.js       # Required CPU, IPC & startup regression guards
│   ├── compare-benchmarks.test.js # Release baseline aggregation, diffing & Markdown report tests
│   ├── security.test.js          # MV3 CSP, anti-fingerprinting, DOM sink & SSRF tests
│   ├── manifest.test.js          # Manifest structure, permissions & asset tests
│   ├── i18n.test.js              # Trilingual parity & HTML key coverage tests
│   ├── i18n-runtime.test.js      # Runtime i18n detection, native fast-path & interpolation tests
│   └── extract-changelog.test.js # Changelog extraction for releases
└── e2e/
    └── extension.test.js         # Playwright UI tests
```

---

## 🔒 Privacy & Zero Telemetry

RAM Saver is built with a strict **privacy-first** design:

- 🚫 **Zero telemetry & analytics**: We do not track, log, or collect any metrics or user behavior.
- 🚫 **No external servers**: The extension makes **zero** outbound network requests. It never communicates with any third-party API or remote server.
- 🚫 **No tracking or cookies**: Your browsing activity, visited URLs, and tab titles remain 100% private on your own device.
- 💻 **100% Local**: All settings, whitelists, and counters are stored exclusively within Chrome's local storage APIs (`chrome.storage.sync` and `chrome.storage.local`).
- 📖 **Open Source & Auditable**: Built with pure Vanilla JS and zero dependencies — fully transparent and auditable by anyone.

---

## Contributing

Contributions are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines on local setup, coding conventions, localization rules, testing, and pull requests.

---

## License

MIT © 2024 [WSixx](https://github.com/WSixx)
