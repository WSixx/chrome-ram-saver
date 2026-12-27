# AGENTS.md

Guidance for AI coding agents working in the **RAM Saver** (`chrome-ram-saver`) repository.

## Project Overview

RAM Saver is a **Chrome Manifest V3** extension built with **Vanilla JavaScript, HTML, and CSS** — with **zero runtime dependencies**, **no bundler/transpiler**, and a strict **100% local / zero outbound network** guarantee.

Dev dependencies (`eslint`, `jest`, `@playwright/test`, `globals`) are strictly for linting and automated testing.

## Architecture & Key Files

- `manifest.json` — MV3 extension manifest (permissions, commands, icons, service worker, popup, options).
- `utils/shared.js` — **Single source of truth** for constants (`ALARM_NAME`, `RAM_PER_TAB_MB`, `SYNC_ITEM_QUOTA_BYTES`, `SUPPORTED_THEMES`, `DEFAULT_SETTINGS`) and pure logic (`normalizeUrl`, `normalizeDomain`, `canonicalizeTabUrl`, `findDuplicateTabs`, `isValidDomain`, `isValidUrl`, `parseBatchDomains`, `parseBatchUrls`, `serializeSettingsBackup`, `parseSettingsBackup`, `estimateSyncItemBytes`, `fitsSyncQuota`, `updateDailyHistory`, `buildRecentDailySeries`, `isSystemUrl`, `isTabInGroup`, `findMatchingDomain`, `isDomainWhitelisted`, `findMatchingUrl`, `isUrlWhitelisted`, `isTabImmune`, `isTabEligible`). Exported universally for Service Worker (`importScripts`), browser pages (`<script>` via `globalThis.RamSaverUtils`), and Node/Jest (`module.exports`).
- `utils/i18n.js` — Custom runtime i18n loader supporting `en`, `pt_BR`, `es`, and `auto` system detection, `{var}` interpolation in `I18n.t(key, vars)`, and `data-i18n`, `data-i18n-placeholder`, `data-i18n-title`, and `data-i18n-aria-label` attributes.
- `background/service-worker.js` — MV3 service worker handling tab activity tracking (`chrome.storage.session`), adaptive alarms (`chrome.alarms`), tab suspension (`chrome.tabs.discard()`), `userActivation`-aware unsaved form & media detection (`chrome.scripting.executeScript`), visual indicators (`💤` title + grayscale favicon), 7-day daily history (`dailyHistory`), window/group suspend & wake, duplicate tab closing, active tab limit, lazy startup, minimize-to-suspend, badge counts, context menus, and keyboard shortcuts.
- `popup/popup.html`, `popup/popup.css`, `popup/popup.js` — Extension popup UI, manual/auto theme support, live storage/tab updates, quick whitelist actions, timer selector, "This window" scope action, duplicate tab closer, color-coded `chrome.tabGroups` bar/badges, and Window Tabs Manager drawer.
- `options/options.html`, `options/options.css`, `options/options.js` — Full settings page (General with theme picker & local JSON backup/restore, Advanced, Whitelist with real-time search & batch paste, Statistics with 7-day history chart, About).
- `_locales/{en,pt_BR,es}/messages.json` — Trilingual localization files. Every key must exist in all three locales.
- `scripts/benchmark.js` — Performance benchmark suite measuring V8 hot paths (`utils/shared.js`), Service Worker IPC & startup costs (`background/service-worker.js`), and `i18n` initialization (`utils/i18n.js`), with 3-round median aggregation and `--save` baseline snapshots.
- `scripts/compare-benchmarks.js` — Compares current benchmark metrics against the saved latest-release baseline (`benchmark-baseline.json` release asset or `benchmarks/baseline.json` fallback), renders the PR Markdown comparison table, and gates deterministic IPC regressions.
- `benchmarks/baseline.json` — Repository fallback performance baseline (CI automatically fetches the latest GitHub Release's `benchmark-baseline.json` asset, which `release-please.yml` refreshes on every release).
- `scripts/extract-changelog.js` — Release note extractor for GitHub Releases.
- `tests/unit/*.test.js` — Jest unit, security, and performance regression tests covering `utils/shared.js`, `utils/i18n.js`, `background/service-worker.js`, `manifest.json`, `_locales/*/messages.json`, `scripts/benchmark.js`, and `scripts/extract-changelog.js`.
- `tests/e2e/extension.test.js` — Playwright end-to-end tests launching Chromium with the unpacked extension loaded.

## Non-Negotiable Rules

1. **Zero Runtime Dependencies & No Bundler**: Do not add runtime `dependencies` to `package.json` or require a build step for extension files. Files in `background/`, `popup/`, `options/`, and `utils/` must run directly in Chrome.
2. **Zero Outbound Network / Zero Telemetry**: Never add external CDNs, Google Fonts, analytics, telemetry, or remote `fetch()` calls. All fonts, icons, and locale files must remain local.
3. **Single Source of Truth**: Pure URL/domain/eligibility logic belongs in `utils/shared.js`. Do not duplicate helper functions across `service-worker.js`, `popup.js`, `options.js`, or test helpers.
4. **Safe DOM Rendering**: Use `document.createElement` and `textContent` when rendering user-supplied or tab-supplied data (titles, URLs, domains) — avoid `innerHTML` with dynamic strings.
5. **Trilingual i18n Parity**: Any new or changed UI string must be added to `_locales/en/messages.json`, `_locales/pt_BR/messages.json`, and `_locales/es/messages.json`. Do not hardcode user-facing copy in JS.
6. **Environment-Scoped ESLint**: `eslint.config.mjs` separates Service Worker, Browser, CommonJS, and Jest environments. Keep runtime extension scripts free of Node globals (`require`, `process`, `module` except the UMD export guard in `utils/shared.js`).
7. **Branching, PRs & Releases**: Never commit or push directly to `main`. Always create a dedicated branch (e.g., `feat/...`, `fix/...`, `perf/...`, `chore/...`), push the branch, and open a Pull Request into `main` so CI validates the changes. Releases are automated via `release-please` (`release-please-config.json`, `.release-please-manifest.json`) once PRs are merged into `main`. Do not manually bump versions in `package.json` or `manifest.json` unless specifically performing a release; follow **Conventional Commits** (`feat:`, `fix:`, `perf:`, `chore:`, `docs:`, `ci:`, `test:`, `refactor:`).

## Common Commands

Requires **Node.js ≥ 22** (Node 26 LTS recommended).

```bash
npm ci                 # Install dev dependencies
npm run lint           # Run ESLint across all JS/MJS files
npm run test:unit      # Run all Jest unit & regression tests
npm run test:perf      # Run performance & IPC regression guards (required CI gate)
npm run bench          # Run full performance benchmark report (-- --json for JSON)
npm run bench:compare  # Compare current branch (3-round median) against saved baseline
npm run bench:save     # Save a new local baseline snapshot to benchmarks/baseline.json
npm run test:coverage  # Run Jest unit tests with coverage report
npm run test:e2e       # Run Playwright E2E tests (requires Chromium installed)
```

## Verification Checklist Before Finishing

- Run `npm run lint` (must pass with 0 errors and 0 warnings).
- Run `npm run test:unit` (all suites must pass, including `i18n.test.js`, `manifest.test.js`, `security.test.js`, `service-worker.test.js`, and `performance.test.js`).
- Run `npm run test:perf` (and `npm run bench` when changing `utils/shared.js`, `utils/i18n.js`, or `background/service-worker.js`) to ensure IPC, startup, and CPU budgets have no regressions.
- Run `npm run test:e2e` whenever UI, manifest, or browser interaction code changes (when a display/Chromium environment is available).
