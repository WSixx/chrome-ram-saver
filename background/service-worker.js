// =============================================================================
// RAM Saver — Service Worker (Background)
// Manifest V3 | Vanilla JS | Zero dependencies
// =============================================================================

importScripts('../utils/shared.js');

const {
  ALARM_NAME,
  PAUSE_ALARM_NAME,
  RAM_PER_TAB_MB,
  MIN_ALARM_DELAY_MS,
  DIRTY_FORM_COOLDOWN_MS,
  ACTIVE_MEDIA_COOLDOWN_MS,
  MEMORY_RECHECK_DELAY_MS,
  MAX_SNOOZE_MINUTES,
  MAX_WHITELIST_ITEMS,
  OPTIONAL_HOST_ORIGINS,
  DEFAULT_SETTINGS,
  extractHostname,
  normalizeDomain,
  isValidDomain,
  fitsSyncQuota,
  isSystemUrl,
  isPaused,
  isMemoryAboveThreshold,
  getLocalDateKey,
  updateDailyHistory,
  findDuplicateTabs,
  filterDirectionalTabs,
  getTabSnoozeUntil,
  sanitizeSettings,
  compileWhitelist,
  findMatchingDomain,
  isTabEligible,
  computeNextCheckDelayMs
} = globalThis.RamSaverUtils;

const SUPPORTED_LOCALES = ['en', 'pt_BR', 'es'];
const SUSPEND_CONCURRENCY = 5;
const FAVICON_ACK_TIMEOUT_MS = 800;
const SCRIPT_INJECTION_TIMEOUT_MS = 1500;
const BADGE_DEBOUNCE_MS = 150;
const SESSION_WRITE_DEBOUNCE_MS = 50;
const SESSION_REMOVE_DEBOUNCE_MS = 50;
const TAB_LIMIT_DEBOUNCE_MS = 30;
const ALARM_RESCHEDULE_DEBOUNCE_MS = 400;
const BADGE_BG_COLOR = '#2563EB';
const BADGE_PAUSED_BG_COLOR = '#D97706';

function getSuspendedIconUrls() {
  return {
    icon16: chrome.runtime.getURL('icons/suspended16.png'),
    icon32: chrome.runtime.getURL('icons/suspended32.png')
  };
}

let isSuspending = false;
let hasPrunedSessionThisLifetime = false;

// In-memory settings & compiled whitelist cache (kept in sync via storage.onChanged)
let cachedSettings = null;
let compiledWhitelist = null;
let settingsLoadPromise = null;
let settingsVersion = 0;

// In-memory Snooze timestamp & peak stats caches (chrome.storage.local)
let cachedPausedUntil = null;
let pauseLoadPromise = null;
let cachedPeakSuspendedTabs = null;

// In-memory cache of optional <all_urls> host permission (zero IPC while SW is warm)
let cachedHostPermission = null;
let hostPermissionLoadPromise = null;

// In-memory mirror of chrome.storage.session (hydrated once per SW lifetime)
let sessionHydrated = false;
let sessionLoadPromise = null;
const sessionActivityMap = new Map(); // tabId -> lastActiveMs
const sessionExemptSet = new Set();   // tabId
const sessionTabSnoozeMap = new Map();    // tabId -> expiresAtMs
const sessionDomainSnoozeMap = new Map(); // normalizedDomain -> expiresAtMs
const sessionMutatedKeys = new Set(); // keys mutated locally since SW start

// Badge debounce & deduplication state
let badgeTimer = null;
let lastBadgeText = null;
let lastBadgeColor = null;

// Alarm reschedule debounce (for bursty immunity changes)
let alarmRescheduleTimer = null;

// Coalesced activeTabLimit enforcement state
let tabLimitTimer = null;
let isEnforcingTabLimit = false;
let pendingTabLimitRecheck = false;

// Serialized lifetime counter write queue
let statsWriteChain = Promise.resolve();

// Pending favicon acknowledgments: tabId -> { resolve, timer }
const pendingFaviconAcks = new Map();
// Cooldown cache for tabs with unsaved forms: tabId -> expiresAtMs
const dirtyFormCache = new Map();
// Cooldown cache for tabs with PiP / active WebRTC media streams: tabId -> expiresAtMs
const activeMediaCache = new Map();
// In-flight tab discards to prevent duplicate concurrent operations
const discardingTabIds = new Set();
// Last active tab per window so inactivity starts when leaving a tab
const activeTabByWindow = new Map();
// Micro-batched session storage writes & removals on tab-open/close bursts
const pendingSessionWrites = new Map();
let sessionWriteTimer = null;
const pendingSessionRemovals = new Set();
let sessionRemovalTimer = null;

// ---------------------------------------------------------------------------
// Settings & local state caches (zero IPC while Service Worker is warm)
// ---------------------------------------------------------------------------
async function getSettings() {
  if (cachedSettings) return cachedSettings;
  if (!settingsLoadPromise) {
    const versionAtStart = settingsVersion;
    settingsLoadPromise = chrome.storage.sync
      .get(DEFAULT_SETTINGS)
      .then((raw) => {
        const settings = sanitizeSettings(raw);
        if (versionAtStart === settingsVersion) {
          cachedSettings = settings;
          compiledWhitelist = compileWhitelist(settings.whitelist, settings.whitelistUrls);
        }
        settingsLoadPromise = null;
        return cachedSettings || settings;
      })
      .catch((err) => {
        settingsLoadPromise = null;
        throw err;
      });
  }
  return settingsLoadPromise;
}

async function getPausedUntil() {
  if (cachedPausedUntil !== null) return cachedPausedUntil;
  if (!pauseLoadPromise) {
    pauseLoadPromise = chrome.storage.local
      .get('pausedUntil')
      .then(({ pausedUntil = 0 }) => {
        const normalized = typeof pausedUntil === 'number' && Number.isFinite(pausedUntil)
          ? pausedUntil
          : 0;
        cachedPausedUntil = normalized;
        pauseLoadPromise = null;
        return normalized;
      })
      .catch(() => {
        pauseLoadPromise = null;
        return 0;
      });
  }
  return pauseLoadPromise;
}

function isNavigatorOffline() {
  return typeof self !== 'undefined' && Boolean(self.navigator) && self.navigator.onLine === false;
}

async function hasHostPermission() {
  if (cachedHostPermission !== null) return cachedHostPermission;
  if (!chrome.permissions?.contains) {
    cachedHostPermission = true;
    return true;
  }
  if (!hostPermissionLoadPromise) {
    hostPermissionLoadPromise = chrome.permissions
      .contains({ origins: [...OPTIONAL_HOST_ORIGINS] })
      .then((granted) => {
        cachedHostPermission = Boolean(granted);
        hostPermissionLoadPromise = null;
        return cachedHostPermission;
      })
      .catch(() => {
        hostPermissionLoadPromise = null;
        return false;
      });
  }
  return hostPermissionLoadPromise;
}

function refreshHostPermissionCache() {
  cachedHostPermission = null;
  hostPermissionLoadPromise = null;
  hasHostPermission().catch(() => {});
}

if (chrome.permissions?.onAdded) {
  chrome.permissions.onAdded.addListener(() => {
    refreshHostPermissionCache();
  });
}

if (chrome.permissions?.onRemoved) {
  chrome.permissions.onRemoved.addListener(() => {
    refreshHostPermissionCache();
  });
}

async function getSystemMemoryInfo() {
  try {
    if (!chrome.system?.memory?.getInfo) return null;
    return await chrome.system.memory.getInfo();
  } catch {
    return null;
  }
}

async function syncSidePanelBehavior(settings) {
  if (!chrome.sidePanel) return;
  try {
    const resolved = settings || (await getSettings());
    const openOnClick = resolved?.uiMode === 'sidepanel';
    if (chrome.sidePanel.setPanelBehavior) {
      await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: openOnClick });
    }
    if (chrome.sidePanel.setOptions) {
      await chrome.sidePanel.setOptions({
        path: 'popup/popup.html?mode=sidepanel',
        enabled: true
      });
    }
  } catch {
    // Ignore environments without sidePanel support
  }
}

// ---------------------------------------------------------------------------
// In-memory session cache & micro-batched session persistence
// ---------------------------------------------------------------------------
function ensureSessionCache() {
  if (sessionHydrated) return Promise.resolve();
  if (!sessionLoadPromise) {
    sessionLoadPromise = chrome.storage.session
      .get(null)
      .then((data) => {
        if (data && typeof data === 'object') {
          const keys = Object.keys(data);
          for (let i = 0; i < keys.length; i++) {
            const key = keys[i];
            if (sessionMutatedKeys.has(key)) continue;
            const val = data[key];
            if (key.startsWith('tab_')) {
              const id = Number(key.slice(4));
              if (Number.isInteger(id) && typeof val === 'number') {
                sessionActivityMap.set(id, val);
              }
            } else if (key.startsWith('exempt_tab_')) {
              const id = Number(key.slice(11));
              if (Number.isInteger(id) && val) {
                sessionExemptSet.add(id);
              }
            } else if (key.startsWith('active_win_')) {
              const winId = Number(key.slice(11));
              if (Number.isInteger(winId) && typeof val === 'number') {
                activeTabByWindow.set(winId, val);
              }
            } else if (key.startsWith('snooze_tab_')) {
              const id = Number(key.slice(11));
              if (Number.isInteger(id) && typeof val === 'number' && Number.isFinite(val)) {
                sessionTabSnoozeMap.set(id, val);
              }
            } else if (key.startsWith('snooze_domain_')) {
              const domain = normalizeDomain(key.slice(14));
              if (domain && typeof val === 'number' && Number.isFinite(val)) {
                sessionDomainSnoozeMap.set(domain, val);
              }
            }
          }
        }
        sessionHydrated = true;
        sessionLoadPromise = null;
      })
      .catch(() => {
        sessionLoadPromise = null;
      });
  }
  return sessionLoadPromise;
}

function flushSessionWrites() {
  sessionWriteTimer = null;
  if (pendingSessionWrites.size === 0) return;
  const batch = {};
  for (const [k, v] of pendingSessionWrites.entries()) {
    batch[k] = v;
  }
  pendingSessionWrites.clear();
  chrome.storage.session.set(batch).catch(() => {});
}

function queueSessionWrite(key, value) {
  sessionMutatedKeys.add(key);
  pendingSessionRemovals.delete(key);
  pendingSessionWrites.set(key, value);
  if (sessionWriteTimer === null) {
    sessionWriteTimer = setTimeout(flushSessionWrites, SESSION_WRITE_DEBOUNCE_MS);
  }
}

function setTabActivity(tabId, ts) {
  sessionActivityMap.set(tabId, ts);
  queueSessionWrite(`tab_${tabId}`, ts);
}

function flushSessionRemovals() {
  sessionRemovalTimer = null;
  if (pendingSessionRemovals.size === 0) return;
  const keys = Array.from(pendingSessionRemovals);
  pendingSessionRemovals.clear();
  chrome.storage.session.remove(keys).catch(() => {});
}

function queueSessionRemoval(keys) {
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    sessionMutatedKeys.add(key);
    pendingSessionWrites.delete(key);
    pendingSessionRemovals.add(key);
  }
  if (sessionRemovalTimer === null) {
    sessionRemovalTimer = setTimeout(flushSessionRemovals, SESSION_REMOVE_DEBOUNCE_MS);
  }
}

async function pruneOrphanedSessionKeys() {
  try {
    const [allTabs, allWindows] = await Promise.all([
      chrome.tabs.query({}),
      chrome.windows.getAll({}),
      ensureSessionCache()
    ]);

    const validTabIds = new Set();
    for (let i = 0; i < allTabs.length; i++) {
      validTabIds.add(allTabs[i].id);
    }
    const validWindowIds = new Set();
    for (let i = 0; i < allWindows.length; i++) {
      validWindowIds.add(allWindows[i].id);
    }

    const staleKeys = [];
    for (const tabId of sessionActivityMap.keys()) {
      if (!validTabIds.has(tabId)) {
        sessionActivityMap.delete(tabId);
        staleKeys.push(`tab_${tabId}`);
      }
    }
    for (const tabId of sessionExemptSet.values()) {
      if (!validTabIds.has(tabId)) {
        sessionExemptSet.delete(tabId);
        staleKeys.push(`exempt_tab_${tabId}`);
      }
    }
    for (const winId of activeTabByWindow.keys()) {
      if (!validWindowIds.has(winId)) {
        activeTabByWindow.delete(winId);
        staleKeys.push(`active_win_${winId}`);
      }
    }

    const now = Date.now();
    for (const [tabId, expiresAt] of sessionTabSnoozeMap.entries()) {
      if (!validTabIds.has(tabId) || expiresAt <= now) {
        sessionTabSnoozeMap.delete(tabId);
        staleKeys.push(`snooze_tab_${tabId}`);
      }
    }
    for (const [domain, expiresAt] of sessionDomainSnoozeMap.entries()) {
      if (expiresAt <= now) {
        sessionDomainSnoozeMap.delete(domain);
        staleKeys.push(`snooze_domain_${domain}`);
      }
    }

    if (staleKeys.length > 0) {
      await chrome.storage.session.remove(staleKeys);
    }
  } catch {
    // Ignore transient pruning errors
  }
}

function pruneExpiredCooldowns(nowMs) {
  for (const [tabId, expiresAt] of dirtyFormCache.entries()) {
    if (expiresAt <= nowMs) {
      dirtyFormCache.delete(tabId);
    }
  }
  for (const [tabId, expiresAt] of activeMediaCache.entries()) {
    if (expiresAt <= nowMs) {
      activeMediaCache.delete(tabId);
    }
  }
}

// ---------------------------------------------------------------------------
// Single-injection preparation (form + media/PiP detection + 💤 title + favicon)
// and tab discard
// ---------------------------------------------------------------------------
function resolveFaviconAck(tabId, acknowledged) {
  const entry = pendingFaviconAcks.get(tabId);
  if (!entry) return;
  clearTimeout(entry.timer);
  pendingFaviconAcks.delete(tabId);
  entry.resolve(acknowledged);
}

function createFaviconAckWaiter(tabId) {
  resolveFaviconAck(tabId, false);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingFaviconAcks.delete(tabId);
      resolve(false);
    }, FAVICON_ACK_TIMEOUT_MS);
    pendingFaviconAcks.set(tabId, { resolve, timer });
  });
}

function executeScriptWithTimeout(details, timeoutMs = SCRIPT_INJECTION_TIMEOUT_MS) {
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('executeScript timeout')), timeoutMs);
  });
  return Promise.race([
    chrome.scripting.executeScript(details),
    timeoutPromise
  ]).finally(() => {
    if (timer !== null) clearTimeout(timer);
  });
}

/**
 * Checks unsaved forms & active media/PiP (optional), applies visual suspended
 * indicators in a single MAIN-world injection, waits for Chrome's favicon
 * acknowledgment when applicable, and discards the tab.
 *
 * @param {chrome.tabs.Tab} tab
 * @param {object} settings
 * @param {boolean} [checkForms=false]
 * @param {boolean} [bypassCooldowns=false]
 * @param {boolean} [checkMedia=checkForms]
 * @param {boolean} [skipVisualInjection=false]
 * @returns {Promise<{ discarded: boolean, dirtyForm: boolean, activeMedia: boolean }>}
 */
async function prepareAndDiscardTab(
  tab,
  settings,
  checkForms = false,
  bypassCooldowns = false,
  checkMedia = checkForms,
  skipVisualInjection = false
) {
  const tabId = tab?.id;
  if (!tabId || discardingTabIds.has(tabId)) {
    return { discarded: false, dirtyForm: false, activeMedia: false };
  }

  const now = Date.now();
  const shouldCheckForms = Boolean(checkForms && settings.noSuspendForms);
  const shouldCheckMedia = Boolean(checkMedia && settings.noSuspendMedia);

  if (shouldCheckForms && !bypassCooldowns) {
    const dirtyUntil = dirtyFormCache.get(tabId);
    if (dirtyUntil !== undefined && dirtyUntil > now) {
      return { discarded: false, dirtyForm: true, activeMedia: false };
    }
  }
  if (shouldCheckMedia && !bypassCooldowns) {
    const mediaUntil = activeMediaCache.get(tabId);
    if (mediaUntil !== undefined && mediaUntil > now) {
      return { discarded: false, dirtyForm: false, activeMedia: true };
    }
  }

  discardingTabIds.add(tabId);
  const { icon16, icon32 } = getSuspendedIconUrls();
  const alreadyHasSuspendedIcon =
    tab.favIconUrl === icon16 || tab.favIconUrl === icon32;
  const needsVisualUpdate =
    !skipVisualInjection &&
    (Boolean(settings.markSuspendedTitle) || !alreadyHasSuspendedIcon);
  const needsInjection = shouldCheckForms || shouldCheckMedia || needsVisualUpdate;
  let faviconAcknowledged = null;

  try {
    const canInject = needsInjection ? await hasHostPermission() : false;
    if (!needsInjection || !canInject) {
      try {
        await chrome.tabs.discard(tabId);
        dirtyFormCache.delete(tabId);
        activeMediaCache.delete(tabId);
        return { discarded: true, dirtyForm: false, activeMedia: false };
      } catch {
        return { discarded: false, dirtyForm: false, activeMedia: false };
      }
    }

    if (!skipVisualInjection && !alreadyHasSuspendedIcon) {
      faviconAcknowledged = createFaviconAckWaiter(tabId);
    }

    let scriptResult = null;
    try {
      // Single MAIN-world injection bounded by timeout avoids hanging on frozen tabs
      // or hostile page getters, while letting Chrome's favicon observer detect <link> changes.
      const results = await executeScriptWithTimeout({
        target: { tabId },
        world: 'MAIN',
        args: [
          shouldCheckForms,
          shouldCheckMedia,
          Boolean(!skipVisualInjection && settings.markSuspendedTitle),
          Boolean(skipVisualInjection || alreadyHasSuspendedIcon),
          icon16,
          icon32
        ],
        func: (detectForms, detectMedia, markTitle, skipFavicon, iconUrl, icon32Url) => {
          if (detectForms) {
            const hasUserInteracted =
              typeof navigator === 'undefined' ||
              !navigator.userActivation ||
              navigator.userActivation.hasBeenActive;

            if (hasUserInteracted) {
              // Fast path: iterate C++-indexed document.forms collections first for early exit
              const forms = document.forms;
              for (let f = 0; f < forms.length; f++) {
                const elements = forms[f].elements;
                for (let e = 0; e < elements.length; e++) {
                  const el = elements[e];
                  if (el.disabled || el.readOnly) continue;
                  const tag = el.tagName;
                  if (tag === 'TEXTAREA') {
                    if (el.value !== el.defaultValue && el.value && el.value.trim().length > 0) {
                      return { aborted: true, reason: 'form', faviconChanged: false };
                    }
                  } else if (tag === 'INPUT') {
                    const t = el.type;
                    if (
                      t === 'hidden' || t === 'submit' || t === 'button' ||
                      t === 'reset' || t === 'checkbox' || t === 'radio' ||
                      t === 'password' || t === 'file'
                    ) {
                      continue;
                    }
                    if (el.value !== el.defaultValue && el.value && el.value.trim().length > 0) {
                      return { aborted: true, reason: 'form', faviconChanged: false };
                    }
                  } else if (tag === 'SELECT' && el.options) {
                    for (let o = 0; o < el.options.length; o++) {
                      if (el.options[o].selected !== el.options[o].defaultSelected) {
                        return { aborted: true, reason: 'form', faviconChanged: false };
                      }
                    }
                  }
                }
              }

              // Standalone inputs, textareas, and selects outside <form> elements
              const inputs = document.querySelectorAll(
                'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]):not([type="checkbox"]):not([type="radio"]):not([type="password"]):not([type="file"]):not([readonly]):not([disabled]), textarea:not([readonly]):not([disabled]), select:not([disabled])'
              );
              for (let i = 0; i < inputs.length; i++) {
                const input = inputs[i];
                if (input.form) continue;
                if (input.tagName === 'SELECT' && input.options) {
                  for (let o = 0; o < input.options.length; o++) {
                    if (input.options[o].selected !== input.options[o].defaultSelected) {
                      return { aborted: true, reason: 'form', faviconChanged: false };
                    }
                  }
                } else if (
                  input.value !== input.defaultValue &&
                  input.value &&
                  input.value.trim().length > 0
                ) {
                  return { aborted: true, reason: 'form', faviconChanged: false };
                }
              }
              const editables = document.querySelectorAll(
                '[contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]'
              );
              for (let i = 0; i < editables.length; i++) {
                const el = editables[i];
                if (
                  el.getAttribute('aria-readonly') === 'true' ||
                  (typeof el.closest === 'function' && el.closest('[inert]'))
                ) {
                  continue;
                }
                // Fast path avoids synchronous layout/reflow via innerText on empty nodes
                if (
                  el.textContent &&
                  el.textContent.trim().length > 0 &&
                  el.innerText &&
                  el.innerText.trim().length > 0
                ) {
                  return { aborted: true, reason: 'form', faviconChanged: false };
                }
              }
            }
          }

          if (detectMedia) {
            if (document.pictureInPictureElement) {
              return { aborted: true, reason: 'media', faviconChanged: false };
            }
            const mediaElements = document.querySelectorAll('video, audio');
            for (const m of mediaElements) {
              if (m.srcObject && typeof m.srcObject.getTracks === 'function') {
                const tracks = m.srcObject.getTracks();
                for (let i = 0; i < tracks.length; i++) {
                  if (tracks[i].readyState === 'live') {
                    return { aborted: true, reason: 'media', faviconChanged: false };
                  }
                }
              }
              if (!m.paused && !m.ended && m.readyState > 2 && !m.loop) {
                return { aborted: true, reason: 'media', faviconChanged: false };
              }
            }
          }

          if (markTitle && !document.title.startsWith('💤 ')) {
            document.title = `💤 ${document.title}`;
          }

          let faviconChanged = false;
          if (!skipFavicon && document.head) {
            document.querySelectorAll(
              'link[rel="icon"], link[rel="shortcut icon"], link[rel="apple-touch-icon"], link[rel="apple-touch-icon-precomposed"]'
            ).forEach((el) => el.remove());

            const link = document.createElement('link');
            link.rel = 'icon';
            link.type = 'image/png';
            link.href = iconUrl;
            document.head.appendChild(link);

            const link32 = document.createElement('link');
            link32.rel = 'icon';
            link32.type = 'image/png';
            link32.sizes = '32x32';
            link32.href = icon32Url;
            document.head.appendChild(link32);
            faviconChanged = true;
          }

          return { aborted: false, reason: null, faviconChanged };
        }
      });
      const rawResult = results?.[0]?.result;
      if (rawResult && typeof rawResult === 'object') {
        scriptResult = {
          aborted: rawResult.aborted === true,
          reason: rawResult.reason === 'media' ? 'media' : (rawResult.reason === 'form' ? 'form' : null),
          faviconChanged: rawResult.faviconChanged === true
        };
      }
    } catch {
      // Restricted, uninjectable, or hung tab — proceed directly to discard
      resolveFaviconAck(tabId, false);
    }

    if (scriptResult?.aborted) {
      resolveFaviconAck(tabId, false);
      if (scriptResult.reason === 'media') {
        activeMediaCache.set(tabId, Date.now() + ACTIVE_MEDIA_COOLDOWN_MS);
        return { discarded: false, dirtyForm: false, activeMedia: true };
      }
      dirtyFormCache.set(tabId, Date.now() + DIRTY_FORM_COOLDOWN_MS);
      return { discarded: false, dirtyForm: true, activeMedia: false };
    }

    if (faviconAcknowledged) {
      if (scriptResult?.faviconChanged) {
        await faviconAcknowledged;
      } else {
        resolveFaviconAck(tabId, false);
      }
    }

    try {
      await chrome.tabs.discard(tabId);
      dirtyFormCache.delete(tabId);
      activeMediaCache.delete(tabId);
      return { discarded: true, dirtyForm: false, activeMedia: false };
    } catch {
      return { discarded: false, dirtyForm: false, activeMedia: false };
    }
  } finally {
    resolveFaviconAck(tabId, false);
    discardingTabIds.delete(tabId);
  }
}

/**
 * Discards eligible tabs using a bounded concurrency worker pool (avoids
 * head-of-line blocking when a single slow tab hits the favicon ack timeout).
 */
async function suspendTabsWithPool(
  tabs,
  settings,
  checkForms = false,
  bypassCooldowns = false,
  checkMedia = checkForms,
  skipVisualInjection = false
) {
  if (!tabs.length) {
    return { suspended: 0, discardedIds: new Set() };
  }

  let nextIndex = 0;
  let suspended = 0;
  const discardedIds = new Set();
  const workerCount = Math.min(SUSPEND_CONCURRENCY, tabs.length);

  async function worker() {
    while (nextIndex < tabs.length) {
      const tab = tabs[nextIndex++];
      const result = await prepareAndDiscardTab(
        tab,
        settings,
        checkForms,
        bypassCooldowns,
        checkMedia,
        skipVisualInjection
      );
      if (result.discarded) {
        suspended++;
        discardedIds.add(tab.id);
      }
    }
  }

  const workers = [];
  for (let i = 0; i < workerCount; i++) {
    workers.push(worker());
  }
  await Promise.all(workers);

  return { suspended, discardedIds };
}

function recordSuspensions(count, source = 'auto', knownDiscardedCount = null) {
  if (count <= 0) return Promise.resolve(knownDiscardedCount);
  let resolvedDiscardedCount = knownDiscardedCount;
  statsWriteChain = statsWriteChain
    .then(async () => {
      const today = getLocalDateKey();
      const [stored, queriedDiscarded] = await Promise.all([
        chrome.storage.local.get([
          'totalSuspended',
          'autoSuspendedTotal',
          'manualSuspendedTotal',
          'dailyStats',
          'dailyHistory',
          'peakSuspendedTabs'
        ]),
        knownDiscardedCount === null
          ? chrome.tabs.query({ discarded: true }).catch(() => [])
          : Promise.resolve(null)
      ]);

      const currentDiscarded = knownDiscardedCount !== null
        ? knownDiscardedCount
        : queriedDiscarded.length;
      resolvedDiscardedCount = currentDiscarded;

      const totalSuspended = (stored.totalSuspended || 0) + count;
      const autoSuspendedTotal = (stored.autoSuspendedTotal || 0) + (source === 'auto' ? count : 0);
      const manualSuspendedTotal = (stored.manualSuspendedTotal || 0) + (source === 'manual' ? count : 0);
      const prevDaily = stored.dailyStats && stored.dailyStats.date === today
        ? stored.dailyStats.count || 0
        : 0;
      const dailyStats = { date: today, count: prevDaily + count };
      const dailyHistory = updateDailyHistory(stored.dailyHistory, today, count);
      const peakSuspendedTabs = Math.max(
        stored.peakSuspendedTabs || 0,
        currentDiscarded
      );
      cachedPeakSuspendedTabs = peakSuspendedTabs;

      await chrome.storage.local.set({
        totalSuspended,
        autoSuspendedTotal,
        manualSuspendedTotal,
        dailyStats,
        dailyHistory,
        peakSuspendedTabs
      });
    })
    .catch(() => {});
  return statsWriteChain.then(() => resolvedDiscardedCount);
}

function updatePeakSuspendedTabs(currentDiscarded) {
  if (!currentDiscarded || currentDiscarded <= 0) return Promise.resolve();
  if (cachedPeakSuspendedTabs !== null && currentDiscarded <= cachedPeakSuspendedTabs) {
    return Promise.resolve();
  }
  statsWriteChain = statsWriteChain
    .then(async () => {
      const { peakSuspendedTabs = 0 } = await chrome.storage.local.get('peakSuspendedTabs');
      const nextPeak = Math.max(peakSuspendedTabs, currentDiscarded);
      cachedPeakSuspendedTabs = nextPeak;
      if (currentDiscarded > peakSuspendedTabs) {
        await chrome.storage.local.set({ peakSuspendedTabs: currentDiscarded });
      }
    })
    .catch(() => {});
  return statsWriteChain;
}

// ---------------------------------------------------------------------------
// Badge management (debounced + deduplicated)
// ---------------------------------------------------------------------------
function scheduleBadgeUpdate() {
  if (
    cachedSettings &&
    !cachedSettings.showBadge &&
    lastBadgeText === ''
  ) {
    return;
  }
  if (badgeTimer !== null) return;
  badgeTimer = setTimeout(() => {
    badgeTimer = null;
    updateBadge();
  }, BADGE_DEBOUNCE_MS);
}

async function updateBadge(knownDiscardedCount = null) {
  if (badgeTimer !== null) {
    clearTimeout(badgeTimer);
    badgeTimer = null;
  }
  try {
    const [settings, pausedUntil] = await Promise.all([
      getSettings(),
      getPausedUntil()
    ]);

    if (!settings.showBadge) {
      if (lastBadgeText !== '') {
        await chrome.action.setBadgeText({ text: '' });
        lastBadgeText = '';
      }
      return;
    }

    const paused = isPaused(pausedUntil, Date.now());
    let count;
    if (typeof knownDiscardedCount === 'number') {
      count = knownDiscardedCount;
    } else if (paused) {
      // Avoid unnecessary chrome.tabs.query when badge displays pause glyph
      count = 0;
    } else {
      const discardedTabs = await chrome.tabs.query({ discarded: true });
      count = discardedTabs.length;
    }

    if (count > 0 && (cachedPeakSuspendedTabs === null || count > cachedPeakSuspendedTabs)) {
      updatePeakSuspendedTabs(count);
    }

    const text = paused
      ? '⏸'
      : (count > 0 ? (count > 99 ? '99+' : String(count)) : '');
    const color = paused ? BADGE_PAUSED_BG_COLOR : BADGE_BG_COLOR;

    if (text !== lastBadgeText) {
      await chrome.action.setBadgeText({ text });
      lastBadgeText = text;
    }
    if (text && color !== lastBadgeColor) {
      await chrome.action.setBadgeBackgroundColor({ color });
      lastBadgeColor = color;
    }
  } catch {
    // Ignore transient badge update errors
  }
}

// ---------------------------------------------------------------------------
// Adaptive alarm & Snooze resume alarm management
// ---------------------------------------------------------------------------
async function syncPauseAlarm(pausedUntil) {
  const now = Date.now();
  if (isPaused(pausedUntil, now)) {
    await chrome.alarms.create(PAUSE_ALARM_NAME, { when: pausedUntil });
  } else {
    await chrome.alarms.clear(PAUSE_ALARM_NAME);
  }
}

async function scheduleAlarmDelay(delayMs) {
  if (delayMs === null || delayMs === undefined) {
    await chrome.alarms.clear(ALARM_NAME);
    return;
  }
  const clampedDelay = Math.max(MIN_ALARM_DELAY_MS, delayMs);
  await chrome.alarms.create(ALARM_NAME, {
    when: Date.now() + clampedDelay
  });
}

function scheduleAlarmRecompute() {
  if (alarmRescheduleTimer !== null) return;
  alarmRescheduleTimer = setTimeout(() => {
    alarmRescheduleTimer = null;
    setupAlarm().catch(() => {});
  }, ALARM_RESCHEDULE_DEBOUNCE_MS);
}

async function setupAlarm() {
  if (alarmRescheduleTimer !== null) {
    clearTimeout(alarmRescheduleTimer);
    alarmRescheduleTimer = null;
  }

  const [settings, pausedUntil] = await Promise.all([
    getSettings(),
    getPausedUntil()
  ]);

  await syncPauseAlarm(pausedUntil);

  if (!settings.enabled) {
    await chrome.alarms.clear(ALARM_NAME);
    return;
  }

  const now = Date.now();
  pruneExpiredCooldowns(now);

  if (isPaused(pausedUntil, now)) {
    await scheduleAlarmDelay(pausedUntil - now);
    return;
  }

  const [tabs] = await Promise.all([
    chrome.tabs.query({ discarded: false }),
    ensureSessionCache()
  ]);
  const delayMs = computeNextCheckDelayMs(
    tabs,
    settings,
    sessionActivityMap,
    sessionExemptSet,
    now,
    dirtyFormCache,
    compiledWhitelist,
    MIN_ALARM_DELAY_MS,
    {
      pausedUntil,
      activeMediaMap: activeMediaCache,
      tabSnoozeMap: sessionTabSnoozeMap,
      domainSnoozeMap: sessionDomainSnoozeMap
    }
  );
  await scheduleAlarmDelay(delayMs);
}

// ---------------------------------------------------------------------------
// Initialization
// ---------------------------------------------------------------------------
chrome.runtime.onInstalled.addListener(async () => {
  const existing = await chrome.storage.sync.get(Object.keys(DEFAULT_SETTINGS));
  const toSet = {};
  for (const [key, val] of Object.entries(DEFAULT_SETTINGS)) {
    if (existing[key] === undefined) toSet[key] = val;
  }
  if (Object.keys(toSet).length) await chrome.storage.sync.set(toSet);

  const { totalSuspended } = await chrome.storage.local.get('totalSuspended');
  if (totalSuspended === undefined) await chrome.storage.local.set({ totalSuspended: 0 });

  const tabs = await chrome.tabs.query({});
  const now = Date.now();
  const activityMap = {};
  for (let i = 0; i < tabs.length; i++) {
    const tab = tabs[i];
    const ts = tab.active ? now : now - 60000;
    sessionActivityMap.set(tab.id, ts);
    activityMap[`tab_${tab.id}`] = ts;
    sessionMutatedKeys.add(`tab_${tab.id}`);
    if (tab.active && tab.windowId !== undefined) {
      activeTabByWindow.set(tab.windowId, tab.id);
      activityMap[`active_win_${tab.windowId}`] = tab.id;
      sessionMutatedKeys.add(`active_win_${tab.windowId}`);
    }
  }
  sessionHydrated = true;
  await chrome.storage.session.set(activityMap);

  const settings = await getSettings();
  await Promise.all([setupAlarm(), setupContextMenus(), updateBadge(), syncSidePanelBehavior(settings)]);
});

chrome.runtime.onStartup.addListener(async () => {
  const [settings] = await Promise.all([
    getSettings(),
    setupContextMenus(),
    pruneOrphanedSessionKeys()
  ]);
  hasPrunedSessionThisLifetime = true;
  syncSidePanelBehavior(settings).catch(() => {});

  if (!settings.enabled || !settings.lazyLoadStartup) {
    await Promise.all([setupAlarm(), updateBadge()]);
    return;
  }

  // Fast-path discard on startup without injecting scripts into cold restored tabs
  // (avoids spinning up V8 renderer processes only to discard them immediately)
  const tabs = await chrome.tabs.query({ discarded: false });
  const now = Date.now();
  const eligibleTabs = [];
  for (let i = 0; i < tabs.length; i++) {
    const tab = tabs[i];
    if (isTabEligible(tab, settings, now, now, true, false, false, compiledWhitelist).eligible) {
      eligibleTabs.push(tab);
    }
  }

  const { suspended } = await suspendTabsWithPool(eligibleTabs, settings, false, false, false, true);
  const discardedCount = await recordSuspensions(suspended, 'auto');
  await Promise.all([setupAlarm(), updateBadge(discardedCount)]);
});

// ---------------------------------------------------------------------------
// Tab Activity Tracking & Coalesced Active Tab Limit Enforcement
// ---------------------------------------------------------------------------
function scheduleActiveTabLimitCheck() {
  if (tabLimitTimer !== null) return;
  tabLimitTimer = setTimeout(() => {
    tabLimitTimer = null;
    enforceActiveTabLimit().catch(() => {});
  }, TAB_LIMIT_DEBOUNCE_MS);
}

async function enforceActiveTabLimit() {
  if (isEnforcingTabLimit) {
    pendingTabLimitRecheck = true;
    return;
  }
  isEnforcingTabLimit = true;

  try {
    do {
      pendingTabLimitRecheck = false;
      const now = Date.now();
      const [settings, pausedUntil] = await Promise.all([
        getSettings(),
        getPausedUntil(),
        ensureSessionCache()
      ]);

      if (!settings.enabled || !settings.activeTabLimit || isPaused(pausedUntil, now)) return;
      if (settings.noSuspendOffline && isNavigatorOffline()) return;

      const activeTabs = await chrome.tabs.query({ discarded: false });
      const excess = activeTabs.length - settings.activeTabLimitCount;
      if (excess <= 0) return;

      if (excess === 1) {
        // O(N) linear min-scan for the single oldest eligible tab (avoids array alloc + sort)
        let oldestTab = null;
        let oldestTime = Infinity;
        for (let i = 0; i < activeTabs.length; i++) {
          const t = activeTabs[i];
          if (discardingTabIds.has(t.id)) continue;
          const isExempt = sessionExemptSet.has(t.id);
          const snoozedUntil = getTabSnoozeUntil(t, sessionTabSnoozeMap, sessionDomainSnoozeMap, now);
          if (
            !isTabEligible(
              t,
              settings,
              0,
              now,
              true,
              isExempt,
              false,
              compiledWhitelist,
              snoozedUntil > now ? { snoozedUntil } : null
            ).eligible
          ) {
            continue;
          }
          const tTime = sessionActivityMap.get(t.id) ?? 0;
          if (tTime < oldestTime) {
            oldestTime = tTime;
            oldestTab = t;
          }
        }
        if (oldestTab) {
          const { discarded } = await prepareAndDiscardTab(oldestTab, settings, true, false, true);
          if (discarded) {
            await recordSuspensions(1, 'auto');
            scheduleBadgeUpdate();
          }
        }
      } else {
        const candidates = [];
        for (let i = 0; i < activeTabs.length; i++) {
          const t = activeTabs[i];
          if (discardingTabIds.has(t.id)) continue;
          const isExempt = sessionExemptSet.has(t.id);
          const snoozedUntil = getTabSnoozeUntil(t, sessionTabSnoozeMap, sessionDomainSnoozeMap, now);
          if (
            isTabEligible(
              t,
              settings,
              0,
              now,
              true,
              isExempt,
              false,
              compiledWhitelist,
              snoozedUntil > now ? { snoozedUntil } : null
            ).eligible
          ) {
            candidates.push(t);
          }
        }
        candidates.sort((a, b) => {
          const aTime = sessionActivityMap.get(a.id) ?? 0;
          const bTime = sessionActivityMap.get(b.id) ?? 0;
          return aTime - bTime;
        });

        const batch = candidates.slice(0, excess);
        const { suspended } = await suspendTabsWithPool(batch, settings, true, false, true);
        if (suspended > 0) {
          await recordSuspensions(suspended, 'auto');
          scheduleBadgeUpdate();
        }
      }
    } while (pendingTabLimitRecheck);
  } finally {
    isEnforcingTabLimit = false;
  }
}

chrome.tabs.onActivated.addListener(async ({ tabId, windowId }) => {
  const now = Date.now();
  dirtyFormCache.delete(tabId);
  activeMediaCache.delete(tabId);

  let prevTabId = activeTabByWindow.get(windowId);
  if (prevTabId === undefined && !sessionHydrated) {
    await ensureSessionCache();
    prevTabId = activeTabByWindow.get(windowId);
  }

  activeTabByWindow.set(windowId, tabId);
  setTabActivity(tabId, now);
  queueSessionWrite(`active_win_${windowId}`, tabId);
  if (prevTabId !== undefined && prevTabId !== tabId) {
    // Mark when the previously active tab actually became inactive
    setTabActivity(prevTabId, now);
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.favIconUrl && pendingFaviconAcks.has(tabId)) {
    resolveFaviconAck(tabId, true);
  }
  if (changeInfo.status === 'complete') {
    dirtyFormCache.delete(tabId);
    activeMediaCache.delete(tabId);
    setTabActivity(tabId, Date.now());
    scheduleBadgeUpdate();
    if (tab && !tab.active) {
      scheduleAlarmRecompute();
    }
  } else if (changeInfo.discarded !== undefined) {
    scheduleBadgeUpdate();
  }
  if (
    changeInfo.audible === false ||
    changeInfo.pinned === false ||
    changeInfo.groupId === -1 ||
    changeInfo.autoDiscardable === true
  ) {
    scheduleAlarmRecompute();
  }
});

chrome.tabs.onCreated.addListener((tab) => {
  setTabActivity(tab.id, Date.now());
  if (cachedSettings && (!cachedSettings.enabled || !cachedSettings.activeTabLimit)) {
    return;
  }
  scheduleActiveTabLimitCheck();
});

chrome.tabs.onRemoved.addListener((tabId, removeInfo) => {
  resolveFaviconAck(tabId, false);
  dirtyFormCache.delete(tabId);
  activeMediaCache.delete(tabId);
  sessionActivityMap.delete(tabId);
  sessionExemptSet.delete(tabId);
  sessionTabSnoozeMap.delete(tabId);
  if (removeInfo && activeTabByWindow.get(removeInfo.windowId) === tabId) {
    activeTabByWindow.delete(removeInfo.windowId);
  }
  queueSessionRemoval([`tab_${tabId}`, `exempt_tab_${tabId}`, `snooze_tab_${tabId}`]);
  scheduleBadgeUpdate();
});

chrome.tabs.onReplaced.addListener(async (addedTabId, removedTabId) => {
  resolveFaviconAck(removedTabId, false);
  dirtyFormCache.delete(removedTabId);
  activeMediaCache.delete(removedTabId);

  try {
    await ensureSessionCache();
    const oldTs = sessionActivityMap.get(removedTabId);
    const wasExempt = sessionExemptSet.has(removedTabId);
    const oldSnooze = sessionTabSnoozeMap.get(removedTabId);

    sessionActivityMap.delete(removedTabId);
    sessionExemptSet.delete(removedTabId);
    sessionTabSnoozeMap.delete(removedTabId);

    if (wasExempt) {
      sessionExemptSet.add(addedTabId);
      queueSessionWrite(`exempt_tab_${addedTabId}`, true);
    }
    if (oldSnooze !== undefined) {
      sessionTabSnoozeMap.set(addedTabId, oldSnooze);
      queueSessionWrite(`snooze_tab_${addedTabId}`, oldSnooze);
    }
    if (oldTs !== undefined) {
      setTabActivity(addedTabId, oldTs);
    }
    queueSessionRemoval([`tab_${removedTabId}`, `exempt_tab_${removedTabId}`, `snooze_tab_${removedTabId}`]);
  } catch {
    // Ignore transient session storage errors
  }

  for (const [winId, activeId] of activeTabByWindow.entries()) {
    if (activeId === removedTabId) {
      activeTabByWindow.set(winId, addedTabId);
      queueSessionWrite(`active_win_${winId}`, addedTabId);
      break;
    }
  }

  scheduleBadgeUpdate();
});

chrome.windows.onRemoved.addListener((windowId) => {
  activeTabByWindow.delete(windowId);
  queueSessionRemoval([`active_win_${windowId}`]);
});

// ---------------------------------------------------------------------------
// Suspend on window minimize
// ---------------------------------------------------------------------------
chrome.windows.onFocusChanged.addListener(async (windowId) => {
  if (windowId !== chrome.windows.WINDOW_ID_NONE) return;

  const [settings, pausedUntil] = await Promise.all([
    cachedSettings ? Promise.resolve(cachedSettings) : getSettings(),
    getPausedUntil()
  ]);
  if (!settings.suspendOnMinimize || !settings.enabled || isPaused(pausedUntil, Date.now())) return;
  if (settings.noSuspendOffline && isNavigatorOffline()) return;

  try {
    const windows = await chrome.windows.getAll({ windowTypes: ['normal'] });
    const allMinimized = windows.length > 0 && windows.every((w) => w.state === 'minimized');
    if (allMinimized) {
      await suspendInactiveTabs(true, 'auto');
    }
  } catch {
    // Ignore transient window query errors
  }
});

// ---------------------------------------------------------------------------
// Storage change listener (sync cache, local pause state, alarm, badge, menus)
// ---------------------------------------------------------------------------
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session') {
    let exemptChanged = false;
    for (const [key, { newValue }] of Object.entries(changes)) {
      if (key.startsWith('exempt_tab_')) {
        const id = Number(key.slice(11));
        if (Number.isInteger(id)) {
          if (newValue) sessionExemptSet.add(id);
          else sessionExemptSet.delete(id);
          exemptChanged = true;
        }
      } else if (key.startsWith('tab_')) {
        const id = Number(key.slice(4));
        if (Number.isInteger(id)) {
          if (typeof newValue === 'number') sessionActivityMap.set(id, newValue);
          else sessionActivityMap.delete(id);
        }
      } else if (key.startsWith('active_win_')) {
        const winId = Number(key.slice(11));
        if (Number.isInteger(winId)) {
          if (typeof newValue === 'number') activeTabByWindow.set(winId, newValue);
          else activeTabByWindow.delete(winId);
        }
      } else if (key.startsWith('snooze_tab_')) {
        const id = Number(key.slice(11));
        if (Number.isInteger(id)) {
          if (typeof newValue === 'number' && Number.isFinite(newValue)) {
            sessionTabSnoozeMap.set(id, newValue);
          } else {
            sessionTabSnoozeMap.delete(id);
          }
          exemptChanged = true;
        }
      } else if (key.startsWith('snooze_domain_')) {
        const domain = normalizeDomain(key.slice(14));
        if (domain) {
          if (typeof newValue === 'number' && Number.isFinite(newValue)) {
            sessionDomainSnoozeMap.set(domain, newValue);
          } else {
            sessionDomainSnoozeMap.delete(domain);
          }
          exemptChanged = true;
        }
      }
    }
    if (exemptChanged) scheduleAlarmRecompute();
    return;
  }

  if (area === 'local') {
    if (changes.peakSuspendedTabs) {
      const peakVal = changes.peakSuspendedTabs.newValue;
      cachedPeakSuspendedTabs = typeof peakVal === 'number' ? peakVal : 0;
    }
    if (changes.pausedUntil) {
      const val = changes.pausedUntil.newValue;
      cachedPausedUntil = typeof val === 'number' && Number.isFinite(val) ? val : 0;
      setupAlarm().catch(() => {});
      updateBadge();
    }
    return;
  }

  if (area !== 'sync') return;

  settingsVersion++;
  if (cachedSettings) {
    const merged = { ...cachedSettings };
    for (const [key, { newValue }] of Object.entries(changes)) {
      if (!Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS, key)) continue;
      merged[key] = newValue !== undefined ? newValue : DEFAULT_SETTINGS[key];
    }
    cachedSettings = sanitizeSettings(merged);
    if (changes.whitelist || changes.whitelistUrls) {
      compiledWhitelist = compileWhitelist(
        cachedSettings.whitelist,
        cachedSettings.whitelistUrls
      );
    }
  } else {
    settingsLoadPromise = null;
  }

  if (
    changes.enabled ||
    changes.aggressiveMode ||
    changes.thresholdMinutes ||
    changes.whitelist ||
    changes.whitelistUrls ||
    changes.noSuspendAudio ||
    changes.noSuspendPinned ||
    changes.noSuspendForms ||
    changes.noSuspendGrouped ||
    changes.noSuspendOffline ||
    changes.noSuspendMedia ||
    changes.memoryThresholdEnabled ||
    changes.memoryThresholdPercent
  ) {
    setupAlarm().catch(() => {});
  }
  if (changes.showBadge) updateBadge();
  if (changes.userLanguage) setupContextMenus();
  if (changes.uiMode) syncSidePanelBehavior(cachedSettings).catch(() => {});
});

// ---------------------------------------------------------------------------
// Core: Suspend eligible inactive tabs
// ---------------------------------------------------------------------------
async function suspendInactiveTabs(forceAll = false, source = forceAll ? 'manual' : 'auto') {
  if (isSuspending) return { suspended: 0 };
  isSuspending = true;

  try {
    const [settings, pausedUntil] = await Promise.all([
      getSettings(),
      getPausedUntil()
    ]);

    const now = Date.now();

    if (!forceAll) {
      if (!settings.enabled) {
        await scheduleAlarmDelay(null);
        return { suspended: 0, reason: 'disabled' };
      }

      if (isPaused(pausedUntil, now)) {
        await syncPauseAlarm(pausedUntil);
        await scheduleAlarmDelay(pausedUntil - now);
        return { suspended: 0, reason: 'paused' };
      }

      if (settings.noSuspendOffline && isNavigatorOffline()) {
        await scheduleAlarmDelay(MEMORY_RECHECK_DELAY_MS);
        return { suspended: 0, reason: 'offline' };
      }

      if (settings.memoryThresholdEnabled) {
        const memInfo = await getSystemMemoryInfo();
        if (!isMemoryAboveThreshold(memInfo, settings)) {
          await scheduleAlarmDelay(MEMORY_RECHECK_DELAY_MS);
          return { suspended: 0, reason: 'memory_below_threshold' };
        }
      }
    }

    pruneExpiredCooldowns(now);

    const [tabs] = await Promise.all([
      chrome.tabs.query({ discarded: false }),
      ensureSessionCache()
    ]);

    const eligibleTabs = [];

    for (let i = 0; i < tabs.length; i++) {
      const tab = tabs[i];
      let lastActive = sessionActivityMap.get(tab.id);
      if (lastActive === undefined) {
        // Give newly tracked tabs (e.g. after SW/extension reload) a grace period
        lastActive = now;
        setTabActivity(tab.id, now);
      }

      const isExempt = sessionExemptSet.has(tab.id);
      const snoozedUntil = getTabSnoozeUntil(tab, sessionTabSnoozeMap, sessionDomainSnoozeMap, now);
      const check = isTabEligible(
        tab,
        settings,
        lastActive,
        now,
        forceAll,
        isExempt,
        false,
        compiledWhitelist,
        snoozedUntil > now ? { snoozedUntil } : null
      );
      if (check.eligible) {
        eligibleTabs.push(tab);
      }
    }

    const { suspended, discardedIds } = await suspendTabsWithPool(
      eligibleTabs,
      settings,
      true,
      forceAll,
      true
    );

    if (suspended > 0) {
      const discardedCount = await recordSuspensions(suspended, source);
      await updateBadge(discardedCount);
    }

    // Schedule next adaptive check excluding tabs we just discarded
    const remainingTabs = discardedIds.size > 0
      ? tabs.filter((t) => !discardedIds.has(t.id))
      : tabs;
    const nextDelayMs = computeNextCheckDelayMs(
      remainingTabs,
      settings,
      sessionActivityMap,
      sessionExemptSet,
      Date.now(),
      dirtyFormCache,
      compiledWhitelist,
      MIN_ALARM_DELAY_MS,
      {
        pausedUntil,
        activeMediaMap: activeMediaCache,
        tabSnoozeMap: sessionTabSnoozeMap,
        domainSnoozeMap: sessionDomainSnoozeMap
      }
    );
    await scheduleAlarmDelay(nextDelayMs);

    if (!hasPrunedSessionThisLifetime) {
      hasPrunedSessionThisLifetime = true;
      pruneOrphanedSessionKeys();
    }

    return { suspended };
  } finally {
    isSuspending = false;
  }
}

// ---------------------------------------------------------------------------
// Alarm handler
// ---------------------------------------------------------------------------
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === PAUSE_ALARM_NAME) {
    cachedPausedUntil = 0;
    await chrome.storage.local.set({ pausedUntil: 0 });
    await updateBadge();
    await suspendInactiveTabs(false, 'auto');
    return;
  }
  if (alarm.name === ALARM_NAME) {
    await suspendInactiveTabs(false, 'auto');
  }
});

// ---------------------------------------------------------------------------
// Message handler (strict sender authentication & payload validation)
// ---------------------------------------------------------------------------
function isTrustedExtensionSender(sender) {
  if (!sender || typeof sender !== 'object') return false;
  if (sender.id !== chrome.runtime.id) return false;
  if (sender.tab) return false;
  const extOrigin = chrome.runtime.getURL('');
  if (sender.url && (typeof sender.url !== 'string' || !sender.url.startsWith(extOrigin))) {
    return false;
  }
  return true;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!isTrustedExtensionSender(sender)) return false;
  if (!message || typeof message !== 'object' || typeof message.action !== 'string') {
    return false;
  }

  if (message.action === 'suspendAll') {
    suspendInactiveTabs(true, 'manual')
      .then(sendResponse)
      .catch((err) => sendResponse({ suspended: 0, error: err?.message }));
    return true;
  }
  if (message.action === 'getStats') {
    getStats()
      .then(sendResponse)
      .catch((err) => sendResponse({
        sessionSuspended: 0,
        sessionSavedMB: 0,
        totalSuspended: 0,
        totalSavedMB: 0,
        autoSuspendedTotal: 0,
        manualSuspendedTotal: 0,
        suspendedToday: 0,
        peakSuspendedTabs: 0,
        peakSavedMB: 0,
        error: err?.message
      }));
    return true;
  }
  if (message.action === 'updateBadge') {
    updateBadge()
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err?.message }));
    return true;
  }
  if (message.action === 'suspendTab') {
    if (!Number.isInteger(message.tabId) || message.tabId <= 0) {
      sendResponse({ ok: false, error: 'invalid_tab_id' });
      return false;
    }
    chrome.tabs.get(message.tabId)
      .then((tab) => (tab ? suspendSingleTab(tab) : null))
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err?.message }));
    return true;
  }
  if (message.action === 'wakeWindowTabs') {
    const validWindowId =
      message.windowId === undefined ||
      (Number.isInteger(message.windowId) && message.windowId >= 0);
    if (!validWindowId) {
      sendResponse({ woken: 0, error: 'invalid_window_id' });
      return false;
    }
    wakeSuspendedTabsInWindow(message.windowId)
      .then(sendResponse)
      .catch((err) => sendResponse({ woken: 0, error: err?.message }));
    return true;
  }
  if (message.action === 'suspendWindowTabs') {
    const validWindowId =
      message.windowId === undefined ||
      (Number.isInteger(message.windowId) && message.windowId >= 0);
    if (!validWindowId) {
      sendResponse({ suspended: 0, error: 'invalid_window_id' });
      return false;
    }
    suspendWindowTabs(message.windowId)
      .then(sendResponse)
      .catch((err) => sendResponse({ suspended: 0, error: err?.message }));
    return true;
  }
  if (message.action === 'suspendLeftTabs' || message.action === 'suspendRightTabs') {
    const validWindowId =
      message.windowId === undefined ||
      (Number.isInteger(message.windowId) && message.windowId >= 0);
    if (!validWindowId) {
      sendResponse({ suspended: 0, error: 'invalid_window_id' });
      return false;
    }
    const direction = message.action === 'suspendLeftTabs' ? 'left' : 'right';
    suspendDirectionalTabs(message.windowId, direction)
      .then(sendResponse)
      .catch((err) => sendResponse({ suspended: 0, error: err?.message }));
    return true;
  }
  if (message.action === 'snoozeTab') {
    if (!Number.isInteger(message.tabId) || message.tabId <= 0) {
      sendResponse({ ok: false, error: 'invalid_tab_id' });
      return false;
    }
    const rawMinutes = Number(message.minutes);
    const minutes = Number.isFinite(rawMinutes)
      ? Math.max(1, Math.min(MAX_SNOOZE_MINUTES, Math.round(rawMinutes)))
      : 60;
    snoozeTabForMinutes(message.tabId, minutes)
      .then((expiresAt) => sendResponse({ ok: true, expiresAt }))
      .catch((err) => sendResponse({ ok: false, error: err?.message }));
    return true;
  }
  if (message.action === 'clearTabSnooze') {
    if (!Number.isInteger(message.tabId) || message.tabId <= 0) {
      sendResponse({ ok: false, error: 'invalid_tab_id' });
      return false;
    }
    clearTabSnooze(message.tabId)
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err?.message }));
    return true;
  }
  if (message.action === 'snoozeDomain') {
    if (typeof message.domain !== 'string' || !isValidDomain(message.domain)) {
      sendResponse({ ok: false, error: 'invalid_domain' });
      return false;
    }
    const domain = normalizeDomain(message.domain);
    const rawMinutes = Number(message.minutes);
    const minutes = Number.isFinite(rawMinutes)
      ? Math.max(1, Math.min(MAX_SNOOZE_MINUTES, Math.round(rawMinutes)))
      : 60;
    snoozeDomainForMinutes(domain, minutes)
      .then((expiresAt) => sendResponse({ ok: true, domain, expiresAt }))
      .catch((err) => sendResponse({ ok: false, error: err?.message }));
    return true;
  }
  if (message.action === 'clearDomainSnooze') {
    if (typeof message.domain !== 'string' || !isValidDomain(message.domain)) {
      sendResponse({ ok: false, error: 'invalid_domain' });
      return false;
    }
    const domain = normalizeDomain(message.domain);
    clearDomainSnooze(domain)
      .then(() => sendResponse({ ok: true, domain }))
      .catch((err) => sendResponse({ ok: false, error: err?.message }));
    return true;
  }
  if (message.action === 'suspendGroupTabs') {
    if (!Number.isInteger(message.groupId) || message.groupId < 0) {
      sendResponse({ suspended: 0, error: 'invalid_group_id' });
      return false;
    }
    suspendTabsInGroup(message.groupId)
      .then(sendResponse)
      .catch((err) => sendResponse({ suspended: 0, error: err?.message }));
    return true;
  }
  if (message.action === 'wakeGroupTabs') {
    if (!Number.isInteger(message.groupId) || message.groupId < 0) {
      sendResponse({ woken: 0, error: 'invalid_group_id' });
      return false;
    }
    wakeTabsInGroup(message.groupId)
      .then(sendResponse)
      .catch((err) => sendResponse({ woken: 0, error: err?.message }));
    return true;
  }
  if (message.action === 'closeDuplicateTabs') {
    const validWindowId =
      message.windowId === undefined ||
      (Number.isInteger(message.windowId) && message.windowId >= 0);
    if (!validWindowId) {
      sendResponse({ closed: 0, error: 'invalid_window_id' });
      return false;
    }
    closeDuplicateTabsInWindow(message.windowId)
      .then(sendResponse)
      .catch((err) => sendResponse({ closed: 0, error: err?.message }));
    return true;
  }
  if (message.action === 'pauseAutoSuspend') {
    const rawMinutes = Number(message.minutes);
    const minutes = Number.isFinite(rawMinutes)
      ? Math.max(1, Math.min(MAX_SNOOZE_MINUTES, Math.round(rawMinutes)))
      : 30;
    const pausedUntil = Date.now() + minutes * 60 * 1000;
    cachedPausedUntil = pausedUntil;
    chrome.storage.local.set({ pausedUntil })
      .then(() => Promise.all([syncPauseAlarm(pausedUntil), setupAlarm(), updateBadge()]))
      .then(() => sendResponse({ ok: true, pausedUntil }))
      .catch((err) => sendResponse({ ok: false, error: err?.message }));
    return true;
  }
  if (message.action === 'resumeAutoSuspend') {
    cachedPausedUntil = 0;
    chrome.storage.local.set({ pausedUntil: 0 })
      .then(() => Promise.all([syncPauseAlarm(0), setupAlarm(), updateBadge()]))
      .then(() => sendResponse({ ok: true, pausedUntil: 0 }))
      .catch((err) => sendResponse({ ok: false, error: err?.message }));
    return true;
  }
  return false;
});

// ---------------------------------------------------------------------------
// Stats
// ---------------------------------------------------------------------------
async function getStats() {
  const today = getLocalDateKey();
  const [discardedTabs, stored] = await Promise.all([
    chrome.tabs.query({ discarded: true }),
    chrome.storage.local.get([
      'totalSuspended',
      'autoSuspendedTotal',
      'manualSuspendedTotal',
      'dailyStats',
      'dailyHistory',
      'peakSuspendedTabs'
    ])
  ]);
  const discarded = discardedTabs.length;
  const totalSuspended = stored.totalSuspended || 0;
  const suspendedToday = stored.dailyStats && stored.dailyStats.date === today
    ? (stored.dailyStats.count || 0)
    : 0;
  const peakSuspendedTabs = Math.max(stored.peakSuspendedTabs || 0, discarded);

  return {
    sessionSuspended: discarded,
    sessionSavedMB: discarded * RAM_PER_TAB_MB,
    totalSuspended,
    totalSavedMB: totalSuspended * RAM_PER_TAB_MB,
    autoSuspendedTotal: stored.autoSuspendedTotal || 0,
    manualSuspendedTotal: stored.manualSuspendedTotal || 0,
    suspendedToday,
    dailyHistory: stored.dailyHistory || {},
    peakSuspendedTabs,
    peakSavedMB: peakSuspendedTabs * RAM_PER_TAB_MB
  };
}

// ---------------------------------------------------------------------------
// Manual Tab Suspension & Wake (Context Menu, Popup & Keyboard Shortcuts)
// ---------------------------------------------------------------------------
async function suspendSingleTab(tab) {
  if (!tab || !tab.id || tab.discarded || isSystemUrl(tab.url)) return;

  // If tab is active in its window, switch to an adjacent tab before discarding
  if (tab.active) {
    const windowTabs = await chrome.tabs.query({ windowId: tab.windowId });
    const otherTabs = windowTabs.filter((t) => t.id !== tab.id);
    if (otherTabs.length === 0) return; // Cannot discard the only tab in a window

    const nextTab = otherTabs.find((t) => t.index === tab.index + 1) ||
                    otherTabs.find((t) => t.index === tab.index - 1) ||
                    otherTabs[0];
    await chrome.tabs.update(nextTab.id, { active: true });
  }

  const settings = await getSettings();
  const { discarded } = await prepareAndDiscardTab(tab, settings, false, true, false);
  if (discarded) {
    const discardedCount = await recordSuspensions(1, 'manual');
    await updateBadge(discardedCount);
  }
}

async function suspendOtherTabsInWindow(windowId, activeTabId) {
  const [tabs, settings] = await Promise.all([
    chrome.tabs.query({ windowId, discarded: false }),
    getSettings(),
    ensureSessionCache()
  ]);
  const now = Date.now();

  const eligibleTabs = [];
  for (let i = 0; i < tabs.length; i++) {
    const tab = tabs[i];
    if (tab.id === activeTabId) continue;
    const isExempt = sessionExemptSet.has(tab.id);
    const snoozedUntil = getTabSnoozeUntil(tab, sessionTabSnoozeMap, sessionDomainSnoozeMap, now);
    if (
      isTabEligible(
        tab,
        settings,
        now,
        now,
        true,
        isExempt,
        false,
        compiledWhitelist,
        snoozedUntil > now ? { snoozedUntil } : null
      ).eligible
    ) {
      eligibleTabs.push(tab);
    }
  }

  const { suspended } = await suspendTabsWithPool(eligibleTabs, settings, true, true, true);
  if (suspended > 0) {
    const discardedCount = await recordSuspensions(suspended, 'manual');
    await updateBadge(discardedCount);
  }
  return { suspended };
}

async function suspendDirectionalTabsInWindow(windowId, activeTab, direction) {
  if (windowId === undefined || !activeTab || !Number.isInteger(activeTab.index)) {
    return { suspended: 0 };
  }
  const [tabs, settings] = await Promise.all([
    chrome.tabs.query({ windowId, discarded: false }),
    getSettings(),
    ensureSessionCache()
  ]);
  const now = Date.now();
  const candidates = filterDirectionalTabs(tabs, activeTab.index, direction);

  const eligibleTabs = [];
  for (let i = 0; i < candidates.length; i++) {
    const tab = candidates[i];
    if (tab.id === activeTab.id) continue;
    const isExempt = sessionExemptSet.has(tab.id);
    const snoozedUntil = getTabSnoozeUntil(tab, sessionTabSnoozeMap, sessionDomainSnoozeMap, now);
    if (
      isTabEligible(
        tab,
        settings,
        now,
        now,
        true,
        isExempt,
        false,
        compiledWhitelist,
        snoozedUntil > now ? { snoozedUntil } : null
      ).eligible
    ) {
      eligibleTabs.push(tab);
    }
  }

  const { suspended } = await suspendTabsWithPool(eligibleTabs, settings, true, true, true);
  if (suspended > 0) {
    const discardedCount = await recordSuspensions(suspended, 'manual');
    await updateBadge(discardedCount);
  }
  return { suspended };
}

async function suspendDirectionalTabs(windowId, direction) {
  const query = windowId !== undefined
    ? { windowId, active: true }
    : { currentWindow: true, active: true };
  const [activeTab] = await chrome.tabs.query(query);
  const targetWindowId = windowId !== undefined ? windowId : activeTab?.windowId;
  if (targetWindowId === undefined || !activeTab) return { suspended: 0 };
  return suspendDirectionalTabsInWindow(targetWindowId, activeTab, direction);
}

async function snoozeTabForMinutes(tabId, minutes) {
  const expiresAt = Date.now() + minutes * 60 * 1000;
  sessionTabSnoozeMap.set(tabId, expiresAt);
  sessionMutatedKeys.add(`snooze_tab_${tabId}`);
  await chrome.storage.session.set({ [`snooze_tab_${tabId}`]: expiresAt });
  scheduleAlarmRecompute();
  return expiresAt;
}

async function clearTabSnooze(tabId) {
  sessionTabSnoozeMap.delete(tabId);
  sessionMutatedKeys.add(`snooze_tab_${tabId}`);
  await chrome.storage.session.remove(`snooze_tab_${tabId}`);
  scheduleAlarmRecompute();
}

async function snoozeDomainForMinutes(domain, minutes) {
  const expiresAt = Date.now() + minutes * 60 * 1000;
  sessionDomainSnoozeMap.set(domain, expiresAt);
  sessionMutatedKeys.add(`snooze_domain_${domain}`);
  await chrome.storage.session.set({ [`snooze_domain_${domain}`]: expiresAt });
  scheduleAlarmRecompute();
  return expiresAt;
}

async function clearDomainSnooze(domain) {
  sessionDomainSnoozeMap.delete(domain);
  sessionMutatedKeys.add(`snooze_domain_${domain}`);
  await chrome.storage.session.remove(`snooze_domain_${domain}`);
  scheduleAlarmRecompute();
}

async function suspendWindowTabs(windowId) {
  const query = windowId !== undefined
    ? { windowId, active: true }
    : { currentWindow: true, active: true };
  const [activeTab] = await chrome.tabs.query(query);
  const targetWindowId = windowId !== undefined ? windowId : activeTab?.windowId;
  if (targetWindowId === undefined) return { suspended: 0 };
  return suspendOtherTabsInWindow(targetWindowId, activeTab?.id);
}

async function suspendTabsInGroup(groupId) {
  const [tabs, settings] = await Promise.all([
    chrome.tabs.query({ groupId, discarded: false }),
    getSettings(),
    ensureSessionCache()
  ]);
  const now = Date.now();
  // Explicit user request to suspend a specific group overrides noSuspendGrouped
  const groupSettings = settings.noSuspendGrouped
    ? { ...settings, noSuspendGrouped: false }
    : settings;

  const eligibleTabs = [];
  for (let i = 0; i < tabs.length; i++) {
    const tab = tabs[i];
    const isExempt = sessionExemptSet.has(tab.id);
    const snoozedUntil = getTabSnoozeUntil(tab, sessionTabSnoozeMap, sessionDomainSnoozeMap, now);
    if (
      isTabEligible(
        tab,
        groupSettings,
        now,
        now,
        true,
        isExempt,
        false,
        compiledWhitelist,
        snoozedUntil > now ? { snoozedUntil } : null
      ).eligible
    ) {
      eligibleTabs.push(tab);
    }
  }

  const { suspended } = await suspendTabsWithPool(eligibleTabs, groupSettings, true, true, true);
  if (suspended > 0) {
    const discardedCount = await recordSuspensions(suspended, 'manual');
    await updateBadge(discardedCount);
  }
  return { suspended };
}

async function wakeTabsInGroup(groupId) {
  const discardedTabs = await chrome.tabs.query({ groupId, discarded: true });
  if (!discardedTabs.length) return { woken: 0 };

  let woken = 0;
  await Promise.all(
    discardedTabs.map(async (tab) => {
      try {
        await chrome.tabs.reload(tab.id);
        woken++;
      } catch {
        // Ignore tabs closed concurrently
      }
    })
  );

  if (woken > 0) {
    await updateBadge();
  }
  return { woken };
}

async function closeDuplicateTabsInWindow(windowId) {
  const query = windowId !== undefined ? { windowId } : { currentWindow: true };
  const tabs = await chrome.tabs.query(query);
  const { duplicateTabIds } = findDuplicateTabs(tabs);
  if (duplicateTabIds.length === 0) return { closed: 0 };

  try {
    await chrome.tabs.remove(duplicateTabIds);
    await updateBadge();
    return { closed: duplicateTabIds.length };
  } catch {
    let closed = 0;
    await Promise.all(
      duplicateTabIds.map(async (id) => {
        try {
          await chrome.tabs.remove(id);
          closed++;
        } catch {
          // Ignore already closed tabs
        }
      })
    );
    if (closed > 0) await updateBadge();
    return { closed };
  }
}

async function wakeSuspendedTabsInWindow(windowId) {
  const query = windowId !== undefined
    ? { windowId, discarded: true }
    : { currentWindow: true, discarded: true };
  const discardedTabs = await chrome.tabs.query(query);
  if (!discardedTabs.length) return { woken: 0 };

  let woken = 0;
  await Promise.all(
    discardedTabs.map(async (tab) => {
      try {
        await chrome.tabs.reload(tab.id);
        woken++;
      } catch {
        // Ignore tabs that closed concurrently
      }
    })
  );

  if (woken > 0) {
    await updateBadge();
  }
  return { woken };
}

async function whitelistCurrentDomain(tab) {
  if (!tab?.url || isSystemUrl(tab.url)) return;
  const hostname = normalizeDomain(extractHostname(tab.url));
  if (!hostname) return;

  await getSettings();
  if (compiledWhitelist && findMatchingDomain(tab.url, compiledWhitelist)) {
    return;
  }

  const { whitelist = [] } = await chrome.storage.sync.get('whitelist');
  if (whitelist.length >= MAX_WHITELIST_ITEMS) return;
  const alreadyCovered = whitelist.some((entry) => {
    const normalized = normalizeDomain(entry);
    return normalized && (hostname === normalized || hostname.endsWith(`.${normalized}`));
  });
  if (!alreadyCovered) {
    const updated = [...whitelist, hostname];
    if (!fitsSyncQuota('whitelist', updated)) return;
    try {
      await chrome.storage.sync.set({ whitelist: updated });
    } catch {
      // Ignore sync storage quota errors
    }
  }
}

// ---------------------------------------------------------------------------
// Context Menus (localized according to userLanguage setting)
// ---------------------------------------------------------------------------
async function loadLocaleMessages() {
  try {
    const { userLanguage = 'auto' } = await getSettings();
    let lang = userLanguage;
    if (lang === 'auto') {
      const ui = (chrome.i18n.getUILanguage?.() || 'en').toLowerCase();
      if (ui.startsWith('pt')) lang = 'pt_BR';
      else if (ui.startsWith('es')) lang = 'es';
      else lang = 'en';
    }
    if (!SUPPORTED_LOCALES.includes(lang)) lang = 'en';
    const resp = await fetch(chrome.runtime.getURL(`_locales/${lang}/messages.json`));
    return await resp.json();
  } catch {
    return null;
  }
}

async function setupContextMenus() {
  if (!chrome.contextMenus) return;
  const messages = await loadLocaleMessages();
  const msg = (key, fallback) => messages?.[key]?.message || chrome.i18n.getMessage(key) || fallback;

  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'ram-saver-root',
      title: msg('appName', 'RAM Saver'),
      contexts: ['page', 'action']
    });

    chrome.contextMenus.create({
      parentId: 'ram-saver-root',
      id: 'suspend-current-tab',
      title: msg('menuSuspendCurrent', 'Suspend this tab'),
      contexts: ['page', 'action']
    });

    chrome.contextMenus.create({
      parentId: 'ram-saver-root',
      id: 'suspend-other-tabs',
      title: msg('menuSuspendOthers', 'Suspend other tabs in this window'),
      contexts: ['page', 'action']
    });

    chrome.contextMenus.create({
      parentId: 'ram-saver-root',
      id: 'suspend-left-tabs',
      title: msg('menuSuspendLeft', 'Suspend tabs to the left'),
      contexts: ['page', 'action']
    });

    chrome.contextMenus.create({
      parentId: 'ram-saver-root',
      id: 'suspend-right-tabs',
      title: msg('menuSuspendRight', 'Suspend tabs to the right'),
      contexts: ['page', 'action']
    });

    chrome.contextMenus.create({
      parentId: 'ram-saver-root',
      id: 'wake-window-tabs',
      title: msg('menuWakeWindowTabs', 'Wake suspended tabs in this window'),
      contexts: ['page', 'action']
    });

    chrome.contextMenus.create({
      parentId: 'ram-saver-root',
      id: 'separator-1',
      type: 'separator',
      contexts: ['page', 'action']
    });

    chrome.contextMenus.create({
      parentId: 'ram-saver-root',
      id: 'snooze-tab-1h',
      title: msg('menuSnoozeTab1h', 'Snooze this tab for 1 hour'),
      contexts: ['page', 'action']
    });

    chrome.contextMenus.create({
      parentId: 'ram-saver-root',
      id: 'whitelist-domain',
      title: msg('menuWhitelistDomain', 'Never suspend this site'),
      contexts: ['page', 'action']
    });

    chrome.contextMenus.create({
      parentId: 'ram-saver-root',
      id: 'open-side-panel',
      title: msg('menuOpenSidePanel', 'Open Side Panel'),
      contexts: ['page', 'action']
    });
  });
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const targetTab = tab || (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (!targetTab) return;

  if (info.menuItemId === 'suspend-current-tab') {
    await suspendSingleTab(targetTab);
  } else if (info.menuItemId === 'suspend-other-tabs') {
    await suspendOtherTabsInWindow(targetTab.windowId, targetTab.id);
  } else if (info.menuItemId === 'suspend-left-tabs') {
    await suspendDirectionalTabsInWindow(targetTab.windowId, targetTab, 'left');
  } else if (info.menuItemId === 'suspend-right-tabs') {
    await suspendDirectionalTabsInWindow(targetTab.windowId, targetTab, 'right');
  } else if (info.menuItemId === 'wake-window-tabs') {
    await wakeSuspendedTabsInWindow(targetTab.windowId);
  } else if (info.menuItemId === 'snooze-tab-1h') {
    if (targetTab.id && !isSystemUrl(targetTab.url)) {
      await snoozeTabForMinutes(targetTab.id, 60);
    }
  } else if (info.menuItemId === 'whitelist-domain') {
    await whitelistCurrentDomain(targetTab);
  } else if (info.menuItemId === 'open-side-panel') {
    if (chrome.sidePanel?.open && targetTab.windowId !== undefined) {
      try {
        await chrome.sidePanel.open({ windowId: targetTab.windowId });
      } catch {
        // Ignore transient sidePanel open errors
      }
    }
  }
});

// ---------------------------------------------------------------------------
// Keyboard Shortcuts
// ---------------------------------------------------------------------------
chrome.commands.onCommand.addListener(async (command) => {
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!activeTab) return;

  if (command === 'suspend-current-tab') {
    await suspendSingleTab(activeTab);
  } else if (command === 'suspend-other-tabs') {
    await suspendOtherTabsInWindow(activeTab.windowId, activeTab.id);
  } else if (command === 'suspend-left-tabs') {
    await suspendDirectionalTabsInWindow(activeTab.windowId, activeTab, 'left');
  } else if (command === 'suspend-right-tabs') {
    await suspendDirectionalTabsInWindow(activeTab.windowId, activeTab, 'right');
  }
});
