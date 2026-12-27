// =============================================================================
// RAM Saver — Popup Script
// =============================================================================

const {
  DEFAULT_SETTINGS,
  RAM_PER_TAB_MB,
  MAX_WHITELIST_ITEMS,
  SUPPORTED_THEMES,
  normalizeUrl,
  extractHostname,
  fitsSyncQuota,
  findDuplicateTabs,
  isSystemUrl,
  isTabInGroup,
  isPaused,
  getRemainingPauseMs,
  calculateMemoryUsage,
  sanitizeFaviconUrl,
  sanitizeSettings,
  compileWhitelist,
  findMatchingDomain,
  findMatchingUrl,
  getDomainSnoozeUntil,
  getTabSnoozeUntil,
  getTabImmunityReason,
  getTabRemainingMs
} = globalThis.RamSaverUtils;

const EXTENSION_ORIGIN = chrome.runtime.getURL('');
const VALID_GROUP_COLORS = new Set([
  'grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'
]);

function applyTheme(theme) {
  const safeTheme = SUPPORTED_THEMES.includes(theme) ? theme : 'auto';
  if (safeTheme === 'auto') {
    document.documentElement.removeAttribute('data-theme');
  } else {
    document.documentElement.dataset.theme = safeTheme;
  }
  try {
    localStorage.setItem('ramSaverTheme', safeTheme);
  } catch {
    // Ignore storage restrictions
  }
}

// Synchronous theme hint before first paint (zero flash)
try {
  const cachedTheme = localStorage.getItem('ramSaverTheme');
  if (cachedTheme) applyTheme(cachedTheme);
} catch {
  // Ignore storage restrictions
}

/**
 * Resolves a tab's favicon using Chrome's local MV3 `_favicon` C++/SQLite cache
 * (zero outbound network traffic) while preserving own-extension suspended icons.
 * @param {chrome.tabs.Tab} tab
 * @returns {string}
 */
function getLocalFaviconUrl(tab) {
  if (tab.favIconUrl && tab.favIconUrl.startsWith(EXTENSION_ORIGIN)) {
    const safeOwn = sanitizeFaviconUrl(tab.favIconUrl, EXTENSION_ORIGIN);
    if (safeOwn) return safeOwn;
  }
  if (tab.discarded) {
    return '../icons/suspended16.png';
  }
  if (tab.url && !isSystemUrl(tab.url) && (tab.url.startsWith('https://') || tab.url.startsWith('http://'))) {
    return `${EXTENSION_ORIGIN}_favicon/?pageUrl=${encodeURIComponent(tab.url)}&size=16`;
  }
  return '../icons/icon16.png';
}

// ---------------------------------------------------------------------------
// DOM refs
// ---------------------------------------------------------------------------
const globalToggle      = document.getElementById('global-toggle');
const btnSidePanel      = document.getElementById('btn-side-panel');
const statusDot         = document.getElementById('status-dot');
const statusText        = document.getElementById('status-text');
const snoozeControls    = document.getElementById('snooze-controls');
const snoozeSelect      = document.getElementById('snooze-select');
const btnResume         = document.getElementById('btn-resume');
const statMb            = document.getElementById('stat-mb');
const statTabs          = document.getElementById('stat-tabs');
const sysRamCard        = document.getElementById('sys-ram-card');
const sysRamValue       = document.getElementById('sys-ram-value');
const sysRamProgressbar = document.getElementById('sys-ram-progressbar');
const sysRamBarFill     = document.getElementById('sys-ram-bar-fill');
const timerSelect       = document.getElementById('timer-select');
const btnSuspendAll     = document.getElementById('btn-suspend-all');
const btnSuspendWindow  = document.getElementById('btn-suspend-window');
const btnSuspendLeft    = document.getElementById('btn-suspend-left');
const btnSuspendRight   = document.getElementById('btn-suspend-right');
const btnSettings       = document.getElementById('btn-settings');
const btnWlDomain       = document.getElementById('btn-wl-domain');
const btnWlUrl          = document.getElementById('btn-wl-url');
const btnWlTab          = document.getElementById('btn-wl-tab');
const tabSnoozeSelect   = document.getElementById('tab-snooze-select');
const btnClearTabSnooze = document.getElementById('btn-clear-tab-snooze');
const currentDomain     = document.getElementById('current-tab-domain');
const currentTabRow     = document.getElementById('current-tab-row');
const toast             = document.getElementById('toast');
const tabsManagerCard   = document.getElementById('tabs-manager-card');
const tabsManagerHeader = document.getElementById('tabs-manager-header');
const tabsCountBadge    = document.getElementById('tabs-count-badge');
const tabSearchInput    = document.getElementById('tab-search-input');
const btnCloseDuplicates = document.getElementById('btn-close-duplicates');
const duplicatesCountLabel = document.getElementById('duplicates-count-label');
const btnWakeAll        = document.getElementById('btn-wake-all');
const tabGroupsBar      = document.getElementById('tab-groups-bar');
const tabFilterPills    = document.getElementById('tab-filter-pills');
const tabsList          = document.getElementById('tabs-list');
const tabsEmpty         = document.getElementById('tabs-empty');
const tabItemTemplate   = document.getElementById('tab-item-template');

let _isSidePanel = new URLSearchParams(window.location.search).get('mode') === 'sidepanel';
if (_isSidePanel) {
  document.documentElement.classList.add('sidepanel-mode');
}

// Apply synchronous localStorage hint before first paint to prevent layout shift
try {
  if (!_isSidePanel && localStorage.getItem('popupTabsCollapsed') === '1') {
    tabsManagerCard?.classList.add('collapsed');
    tabsManagerHeader?.setAttribute('aria-expanded', 'false');
  }
} catch {
  // Ignore storage restrictions
}

// Cached popup state
let _settings = { ...DEFAULT_SETTINGS };
let _compiledWhitelist = compileWhitelist([], []);
let _pausedUntil = 0;
let _currentTab = null;
let _currentHostname = '';
let _currentNormalizedUrl = '';
let _rawWindowTabs = [];
let _windowGroups = new Map();
let _windowTabs = [];
let _filterQuery = '';
let _statusFilter = 'all';
let _groupFilterId = null;
let _isCollapsed = false;
let _tabsRendered = false;

// ---------------------------------------------------------------------------
// Animated counter (cancels in-flight animations & respects reduced motion)
// ---------------------------------------------------------------------------
const activeAnimations = new WeakMap();
const prefersReducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

function animateValue(el, from, to, duration = 500) {
  const prevRaf = activeAnimations.get(el);
  if (prevRaf !== undefined) {
    cancelAnimationFrame(prevRaf);
    activeAnimations.delete(el);
  }

  if (from === to || prefersReducedMotion) {
    el.textContent = to;
    return;
  }

  const start = performance.now();
  function update(now) {
    const elapsed = Math.min(now - start, duration);
    const ease = 1 - Math.pow(1 - elapsed / duration, 3);
    el.textContent = Math.round(from + (to - from) * ease);
    if (elapsed < duration) {
      activeAnimations.set(el, requestAnimationFrame(update));
    } else {
      el.textContent = to;
      activeAnimations.delete(el);
    }
  }
  activeAnimations.set(el, requestAnimationFrame(update));
}

// ---------------------------------------------------------------------------
// Toast
// ---------------------------------------------------------------------------
let toastTimer = null;
function showToast(msg, duration = 2200) {
  toast.textContent = msg;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), duration);
}

// ---------------------------------------------------------------------------
// Duration formatting helper
// ---------------------------------------------------------------------------
function formatCompactRemaining(ms) {
  if (ms <= 0) return I18n.t('timeSoon');
  const totalMinutes = Math.ceil(ms / 60000);
  if (totalMinutes < 60) {
    return I18n.t('timeMinutesCompact', { min: totalMinutes });
  }
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (mins === 0) {
    return I18n.t('timeHoursCompact', { hours });
  }
  return I18n.t('timeHoursMinutesCompact', { hours, min: mins });
}

function formatTimerOptionLabel(minutes) {
  if (minutes < 60) return I18n.t('minutesShort', { min: minutes });
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  if (mins === 0) return I18n.t('timeHoursCompact', { hours });
  return I18n.t('timeHoursMinutesCompact', { hours, min: mins });
}

// ---------------------------------------------------------------------------
// Status & Snooze UI
// ---------------------------------------------------------------------------
function updateStatusUI(enabled, pausedUntil = _pausedUntil) {
  const now = Date.now();
  const paused = Boolean(enabled) && isPaused(pausedUntil, now);

  if (!enabled) {
    statusDot.className = 'status-dot';
    statusText.textContent = I18n.t('toggleDisabled');
    snoozeControls?.classList.add('hidden');
  } else if (paused) {
    const remaining = formatCompactRemaining(getRemainingPauseMs(pausedUntil, now));
    statusDot.className = 'status-dot paused';
    statusText.textContent = I18n.t('statusPausedRemaining', { time: remaining });
    snoozeControls?.classList.remove('hidden');
    snoozeSelect?.classList.add('hidden');
    btnResume?.classList.remove('hidden');
  } else {
    statusDot.className = 'status-dot active';
    statusText.textContent = I18n.t('toggleEnabled');
    snoozeControls?.classList.remove('hidden');
    snoozeSelect?.classList.remove('hidden');
    if (snoozeSelect) snoozeSelect.value = '';
    btnResume?.classList.add('hidden');
  }

  btnSuspendAll.disabled = !enabled;
  if (btnSuspendWindow) btnSuspendWindow.disabled = !enabled;
  if (btnSuspendLeft) btnSuspendLeft.disabled = !enabled;
  if (btnSuspendRight) btnSuspendRight.disabled = !enabled;
}

// ---------------------------------------------------------------------------
// System RAM live bar (chrome.system.memory — zero SW wake-up)
// ---------------------------------------------------------------------------
function renderSystemMemory(memInfo) {
  if (!sysRamCard) return;
  const usage = calculateMemoryUsage(memInfo);
  if (!usage) {
    sysRamCard.classList.add('hidden');
    return;
  }

  sysRamCard.classList.remove('hidden');
  sysRamValue.textContent = I18n.t('systemRamUsage', {
    used: usage.usedGB.toFixed(1),
    total: usage.totalGB.toFixed(1),
    pct: usage.usedPercent
  });
  sysRamBarFill.style.width = `${usage.usedPercent}%`;
  sysRamBarFill.classList.remove('level-warn', 'level-high');
  if (usage.usedPercent >= 85) {
    sysRamBarFill.classList.add('level-high');
  } else if (usage.usedPercent >= 70) {
    sysRamBarFill.classList.add('level-warn');
  }
  sysRamProgressbar?.setAttribute('aria-valuenow', String(usage.usedPercent));
}

async function fetchSystemMemory() {
  try {
    if (!chrome.system?.memory?.getInfo) return null;
    return await chrome.system.memory.getInfo();
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Stats (queried directly without waking up the Service Worker)
// ---------------------------------------------------------------------------
let prevMb = 0;
let prevTabs = 0;
function updateStats(stats) {
  animateValue(statMb, prevMb, stats.sessionSavedMB, 600);
  animateValue(statTabs, prevTabs, stats.sessionSuspended, 600);
  prevMb = stats.sessionSavedMB;
  prevTabs = stats.sessionSuspended;
}

// ---------------------------------------------------------------------------
// Current tab quick-whitelist row
// ---------------------------------------------------------------------------
function renderWlButton(btn, isActive, labelKey, activeLabel, titleKey) {
  if (isActive) {
    btn.textContent = `✓ ${I18n.t(activeLabel)}`;
    btn.classList.add('active');
  } else {
    btn.textContent = `+ ${I18n.t(labelKey)}`;
    btn.classList.remove('active');
  }
  btn.title = I18n.t(titleKey);
}

function renderCurrentTabRow(activeTab, exemptData) {
  if (!currentTabRow) return;
  if (!activeTab || !activeTab.url || isSystemUrl(activeTab.url)) {
    currentTabRow.style.display = 'none';
    _currentTab = null;
    _currentHostname = '';
    _currentNormalizedUrl = '';
    return;
  }

  const hostname = extractHostname(activeTab.url);
  if (!hostname) {
    currentTabRow.style.display = 'none';
    _currentTab = null;
    _currentHostname = '';
    _currentNormalizedUrl = '';
    return;
  }

  currentTabRow.style.display = 'flex';
  _currentTab = activeTab;
  _currentHostname = hostname;
  _currentNormalizedUrl = normalizeUrl(activeTab.url);
  currentDomain.textContent = hostname;

  const matchedDomain = findMatchingDomain(activeTab.url, _compiledWhitelist);
  const isDomainWL = matchedDomain !== null;

  const matchedUrl = findMatchingUrl(activeTab.url, _compiledWhitelist);
  const isUrlWL = matchedUrl !== null;

  const isTabExempt = Boolean(exemptData[`exempt_tab_${activeTab.id}`]);

  renderWlButton(btnWlDomain, isDomainWL, 'excludeDomain', 'currentTabWhitelistedDomain', 'wlDomainTitle');
  renderWlButton(btnWlUrl, isUrlWL, 'excludeUrl', 'currentTabWhitelistedUrl', 'wlUrlTitle');
  renderWlButton(btnWlTab, isTabExempt, 'excludeTab', 'currentTabWhitelistedTab', 'wlTabTitle');

  btnWlDomain.dataset.action = isDomainWL ? 'remove' : 'add';
  btnWlDomain.dataset.matchedEntry = matchedDomain || '';
  btnWlUrl.dataset.action = isUrlWL ? 'remove' : 'add';
  btnWlUrl.dataset.matchedEntry = matchedUrl || '';
  btnWlTab.dataset.action = isTabExempt ? 'remove' : 'add';

  if (btnClearTabSnooze) {
    const now = Date.now();
    const tabUntil = Number(exemptData[`snooze_tab_${activeTab.id}`]) || 0;
    const domainUntil = getDomainSnoozeUntil(activeTab.url, exemptData, now);
    const activeUntil = Math.max(tabUntil > now ? tabUntil : 0, domainUntil > now ? domainUntil : 0);
    if (activeUntil > now) {
      const rem = formatCompactRemaining(activeUntil - now);
      btnClearTabSnooze.textContent = `⏰ ${rem} ✕`;
      btnClearTabSnooze.dataset.clearTab = tabUntil > now ? '1' : '';
      btnClearTabSnooze.dataset.clearDomain = domainUntil > now ? hostname : '';
      btnClearTabSnooze.classList.remove('hidden');
    } else {
      btnClearTabSnooze.classList.add('hidden');
      btnClearTabSnooze.dataset.clearTab = '';
      btnClearTabSnooze.dataset.clearDomain = '';
    }
  }
}

// ---------------------------------------------------------------------------
// Window Tabs Manager (DocumentFragment + Event Delegation + Zero-alloc Filter)
// ---------------------------------------------------------------------------
async function fetchWindowTabGroups(windowId) {
  const map = new Map();
  if (!chrome.tabGroups?.query) return map;
  try {
    const query = windowId !== undefined ? { windowId } : {};
    const groups = await chrome.tabGroups.query(query);
    if (Array.isArray(groups)) {
      for (let i = 0; i < groups.length; i++) {
        const g = groups[i];
        if (typeof g?.id !== 'number') continue;
        const color = VALID_GROUP_COLORS.has(g.color) ? g.color : 'grey';
        map.set(g.id, { id: g.id, title: g.title || '', color });
      }
    }
  } catch {
    // Ignore environments without tabGroups support
  }
  return map;
}

function updateDuplicateButton(tabs) {
  if (!btnCloseDuplicates) return;
  const { duplicateTabIds } = findDuplicateTabs(tabs);
  const count = duplicateTabIds.length;
  btnCloseDuplicates.classList.toggle('hidden', count === 0);
  btnCloseDuplicates.disabled = count === 0;
  if (duplicatesCountLabel) {
    duplicatesCountLabel.textContent = String(count);
  }
  btnCloseDuplicates.title = I18n.t('closeDuplicatesTitle', { count });
}

function renderTabGroupsBar(tabs) {
  if (!tabGroupsBar) return;
  const counts = new Map();
  const suspendedCounts = new Map();
  for (let i = 0; i < tabs.length; i++) {
    const t = tabs[i];
    if (!isTabInGroup(t)) continue;
    counts.set(t.groupId, (counts.get(t.groupId) || 0) + 1);
    if (t.discarded) {
      suspendedCounts.set(t.groupId, (suspendedCounts.get(t.groupId) || 0) + 1);
    }
  }

  if (counts.size === 0) {
    _groupFilterId = null;
    tabGroupsBar.replaceChildren();
    tabGroupsBar.classList.add('hidden');
    return;
  }

  if (_groupFilterId !== null && !counts.has(_groupFilterId)) {
    _groupFilterId = null;
  }

  const fragment = document.createDocumentFragment();
  const labelFallback = I18n.t('untitledGroup');
  const titleSuspendGroup = I18n.t('suspendGroupTitle');
  const titleWakeGroup = I18n.t('wakeGroupTitle');

  for (const [groupId, total] of counts.entries()) {
    const info = _windowGroups.get(groupId) || { id: groupId, title: '', color: 'grey' };
    const name = info.title || labelFallback;
    const susp = suspendedCounts.get(groupId) || 0;

    const chip = document.createElement('div');
    chip.className = _groupFilterId === groupId ? 'group-chip active' : 'group-chip';
    chip.dataset.groupId = String(groupId);

    const filterBtn = document.createElement('button');
    filterBtn.type = 'button';
    filterBtn.className = 'group-chip-filter';
    filterBtn.dataset.groupAction = 'filter';
    filterBtn.setAttribute('aria-pressed', String(_groupFilterId === groupId));
    filterBtn.title = name;

    const dot = document.createElement('span');
    dot.className = `group-chip-dot group-color-${info.color}`;

    const label = document.createElement('span');
    label.textContent = `${name} (${total})`;

    filterBtn.appendChild(dot);
    filterBtn.appendChild(label);
    chip.appendChild(filterBtn);

    if (total > susp) {
      const suspBtn = document.createElement('button');
      suspBtn.type = 'button';
      suspBtn.className = 'group-chip-btn';
      suspBtn.dataset.groupAction = 'suspend';
      suspBtn.title = titleSuspendGroup;
      suspBtn.setAttribute('aria-label', `${titleSuspendGroup}: ${name}`);
      suspBtn.textContent = '💤';
      chip.appendChild(suspBtn);
    }

    if (susp > 0) {
      const wakeBtn = document.createElement('button');
      wakeBtn.type = 'button';
      wakeBtn.className = 'group-chip-btn';
      wakeBtn.dataset.groupAction = 'wake';
      wakeBtn.title = titleWakeGroup;
      wakeBtn.setAttribute('aria-label', `${titleWakeGroup}: ${name}`);
      wakeBtn.textContent = '🔄';
      chip.appendChild(wakeBtn);
    }

    fragment.appendChild(chip);
  }

  tabGroupsBar.replaceChildren(fragment);
  tabGroupsBar.classList.remove('hidden');
}

function updateTabsCountBadge(tabs) {
  let suspendedCount = 0;
  for (let i = 0; i < tabs.length; i++) {
    if (tabs[i].discarded) suspendedCount++;
  }
  if (tabsCountBadge) {
    tabsCountBadge.textContent = `${tabs.length} • ${suspendedCount} 💤`;
  }
  if (btnWakeAll) {
    btnWakeAll.classList.toggle('hidden', suspendedCount === 0);
    btnWakeAll.disabled = suspendedCount === 0;
  }
  updateDuplicateButton(tabs);
}

function getImmunityReasonLabel(reason) {
  switch (reason) {
    case 'pinned': return I18n.t('immunityPinned');
    case 'audible': return I18n.t('immunityAudio');
    case 'protected': return I18n.t('immunityProtected');
    case 'grouped': return I18n.t('immunityGrouped');
    case 'domain': return I18n.t('immunityDomain');
    case 'url': return I18n.t('immunityUrl');
    case 'exempt': return I18n.t('immunityExempt');
    case 'snoozed': return I18n.t('immunitySnoozed');
    case 'system': return I18n.t('immunitySystem');
    default: return '';
  }
}

function buildWindowTabsDOM(tabs, sessionData) {
  if (!tabsList) return;

  const now = Date.now();
  const autoActive = Boolean(_settings.enabled) && !isPaused(_pausedUntil, now);
  const labelActive = I18n.t('tabStatusActive');
  const labelSuspended = I18n.t('tabStatusSuspended');
  const labelImmune = I18n.t('tabStatusImmune');
  const labelInactive = I18n.t('tabStatusInactive');
  const labelUntitled = I18n.t('untitledTab');
  const labelWake = I18n.t('actionWake');
  const labelSuspend = I18n.t('actionSuspend');

  const fragment = document.createDocumentFragment();
  const templateRoot = tabItemTemplate?.content?.firstElementChild || null;
  _windowTabs = new Array(tabs.length);

  for (let i = 0; i < tabs.length; i++) {
    const tab = tabs[i];
    const hostname = extractHostname(tab.url) || tab.url || '';
    const isExempt = Boolean(sessionData[`exempt_tab_${tab.id}`]);
    const snoozedUntil = getTabSnoozeUntil(tab, sessionData, sessionData, now);
    const immunityReason = getTabImmunityReason(
      tab,
      _settings,
      isExempt,
      _compiledWhitelist,
      snoozedUntil,
      now
    );
    const immune = immunityReason !== null;

    let statusClass = 'pill-inactive';
    let statusLabel = labelInactive;
    let statusCategory = 'loaded';
    let pillTooltip = '';
    let domainSuffix = '';
    let countdownText = '';

    if (tab.active) {
      statusClass = 'pill-active';
      statusLabel = labelActive;
      statusCategory = 'loaded';
    } else if (tab.discarded) {
      statusClass = 'pill-suspended';
      statusLabel = labelSuspended;
      statusCategory = 'suspended';
    } else if (immune) {
      statusClass = 'pill-immune';
      statusLabel = labelImmune;
      statusCategory = 'immune';
      const reasonLabel = getImmunityReasonLabel(immunityReason);
      if (reasonLabel) {
        const extraTime = immunityReason === 'snoozed' && snoozedUntil > now
          ? ` (${formatCompactRemaining(snoozedUntil - now)})`
          : '';
        domainSuffix = ` • ${reasonLabel}${extraTime}`;
        pillTooltip = `${labelImmune}: ${reasonLabel}${extraTime}`;
      }
    } else if (autoActive) {
      const remainingMs = getTabRemainingMs(
        tab,
        _settings,
        sessionData[`tab_${tab.id}`],
        now,
        isExempt,
        _compiledWhitelist
      );
      if (remainingMs !== null) {
        countdownText = formatCompactRemaining(remainingMs);
      }
    }

    const titleText = tab.title || labelUntitled;
    const displayTitle = tab.discarded && titleText.startsWith('💤 ')
      ? titleText.slice(3).trim() || titleText
      : titleText;
    const urlText = tab.url || '';

    let item;
    let fav;
    let titleEl;
    let groupBadgeEl;
    let domainEl;
    let cd;
    let pill;
    let actionBtn;

    if (templateRoot) {
      // Fast path: single C++ cloneNode(true) + zero-selector child traversal
      item = templateRoot.cloneNode(true);
      const info = item.firstElementChild;
      fav = info.firstElementChild;
      const textWrap = fav.nextElementSibling;
      titleEl = textWrap.firstElementChild;
      const subRow = titleEl.nextElementSibling;
      groupBadgeEl = subRow.firstElementChild;
      domainEl = groupBadgeEl.nextElementSibling;
      const meta = info.nextElementSibling;
      cd = meta.firstElementChild;
      pill = cd.nextElementSibling;
      actionBtn = pill.nextElementSibling;
    } else {
      item = document.createElement('div');
      item.className = 'tab-item';
      const info = document.createElement('div');
      info.className = 'tab-info';
      fav = document.createElement('img');
      fav.className = 'tab-favicon';
      fav.loading = 'lazy';
      fav.decoding = 'async';
      fav.referrerPolicy = 'no-referrer';
      const textWrap = document.createElement('div');
      textWrap.className = 'tab-text-wrap';
      titleEl = document.createElement('span');
      titleEl.className = 'tab-title';
      const subRow = document.createElement('div');
      subRow.className = 'tab-sub-row';
      groupBadgeEl = document.createElement('span');
      groupBadgeEl.className = 'tab-group-badge hidden';
      domainEl = document.createElement('span');
      domainEl.className = 'tab-domain';
      subRow.appendChild(groupBadgeEl);
      subRow.appendChild(domainEl);
      textWrap.appendChild(titleEl);
      textWrap.appendChild(subRow);
      info.appendChild(fav);
      info.appendChild(textWrap);
      item.appendChild(info);
      const meta = document.createElement('div');
      meta.className = 'tab-meta';
      cd = document.createElement('span');
      cd.className = 'tab-countdown hidden';
      pill = document.createElement('span');
      actionBtn = document.createElement('button');
      actionBtn.type = 'button';
      actionBtn.className = 'btn-tab-action hidden';
      meta.appendChild(cd);
      meta.appendChild(pill);
      meta.appendChild(actionBtn);
      item.appendChild(meta);
    }

    const groupInfo = isTabInGroup(tab) ? _windowGroups.get(tab.groupId) : null;
    const groupName = groupInfo ? (groupInfo.title || I18n.t('untitledGroup')) : '';

    if (tab.active) item.className = 'tab-item active-tab';
    item.dataset.tabId = String(tab.id);
    item.dataset.discarded = tab.discarded ? 'true' : 'false';

    fav.src = getLocalFaviconUrl(tab);
    titleEl.textContent = displayTitle;
    titleEl.title = titleText;
    if (groupInfo) {
      groupBadgeEl.className = `tab-group-badge group-color-${groupInfo.color}`;
      groupBadgeEl.textContent = groupName;
      groupBadgeEl.title = groupName;
    }
    domainEl.textContent = domainSuffix ? `${hostname}${domainSuffix}` : hostname;

    if (countdownText) {
      cd.className = 'tab-countdown';
      cd.textContent = countdownText;
      cd.title = I18n.t('tabCountdownTitle', { time: countdownText });
    }

    pill.className = `tab-status-pill ${statusClass}`;
    pill.textContent = statusLabel;
    if (pillTooltip) pill.title = pillTooltip;

    if (tab.discarded) {
      actionBtn.className = 'btn-tab-action';
      actionBtn.dataset.action = 'wake';
      actionBtn.title = labelWake;
      actionBtn.setAttribute('aria-label', labelWake);
      actionBtn.textContent = '🔄';
    } else if (!tab.active && !isSystemUrl(tab.url)) {
      actionBtn.className = 'btn-tab-action';
      actionBtn.dataset.action = 'suspend';
      actionBtn.title = labelSuspend;
      actionBtn.setAttribute('aria-label', labelSuspend);
      actionBtn.textContent = '💤';
    }

    fragment.appendChild(item);

    _windowTabs[i] = {
      el: item,
      category: statusCategory,
      groupId: isTabInGroup(tab) ? tab.groupId : -1,
      isLoaded: !tab.discarded,
      hidden: false,
      searchText: `${titleText}\n${hostname}\n${urlText}\n${groupName}`.toLowerCase()
    };
  }

  renderTabGroupsBar(tabs);
  tabsList.replaceChildren(fragment);
  _tabsRendered = true;
  applyTabsFilter();
}

function applyTabsFilter() {
  if (!_tabsRendered) return;
  const q = _filterQuery.toLowerCase();
  let visibleCount = 0;

  for (let i = 0; i < _windowTabs.length; i++) {
    const entry = _windowTabs[i];
    let matchesStatus = true;
    if (_statusFilter === 'loaded') {
      matchesStatus = entry.isLoaded;
    } else if (_statusFilter === 'suspended') {
      matchesStatus = entry.category === 'suspended';
    } else if (_statusFilter === 'immune') {
      matchesStatus = entry.category === 'immune';
    }
    const matchesGroup = _groupFilterId === null || entry.groupId === _groupFilterId;
    const matchesText = !q || entry.searchText.includes(q);
    const shouldHide = !(matchesStatus && matchesGroup && matchesText);
    if (entry.hidden !== shouldHide) {
      entry.hidden = shouldHide;
      entry.el.classList.toggle('hidden', shouldHide);
    }
    if (!shouldHide) visibleCount++;
  }

  tabsEmpty?.classList.toggle('hidden', visibleCount > 0);
}

/**
 * Refreshes current tab whitelist state, window tabs drawer (if expanded),
 * and optionally session stats in a single batched pass.
 */
async function refreshTabState({ reloadSettings = false, reloadStats = false } = {}) {
  try {
    const [windowTabs, settings, discardedTabs, memInfo] = await Promise.all([
      chrome.tabs.query({ currentWindow: true }),
      reloadSettings ? chrome.storage.sync.get(DEFAULT_SETTINGS) : Promise.resolve(_settings),
      reloadStats ? chrome.tabs.query({ discarded: true }) : Promise.resolve(null),
      reloadStats ? fetchSystemMemory() : Promise.resolve(null)
    ]);

    _rawWindowTabs = windowTabs;
    if (reloadSettings) {
      _settings = sanitizeSettings(settings);
      _compiledWhitelist = compileWhitelist(_settings.whitelist, _settings.whitelistUrls);
    }

    if (discardedTabs) {
      updateStats({
        sessionSuspended: discardedTabs.length,
        sessionSavedMB: discardedTabs.length * RAM_PER_TAB_MB
      });
    }
    if (memInfo) {
      renderSystemMemory(memInfo);
    }

    const activeTab = windowTabs.find((t) => t.active) || null;
    updateTabsCountBadge(windowTabs);

    const [sessionData, groupsMap] = await Promise.all([
      chrome.storage.session.get(null).catch(() => ({})),
      !_isCollapsed ? fetchWindowTabGroups(windowTabs[0]?.windowId) : Promise.resolve(_windowGroups)
    ]);
    _windowGroups = groupsMap;

    renderCurrentTabRow(activeTab, sessionData);

    if (!_isCollapsed) {
      buildWindowTabsDOM(windowTabs, sessionData);
    } else {
      _tabsRendered = false;
    }
  } catch (err) {
    console.error('Error refreshing tabs state:', err);
  }
}

// Single delegated capture-phase error listener for all tab favicons (zero per-row closures)
tabsList?.addEventListener('error', (e) => {
  const target = e.target;
  if (target && target.tagName === 'IMG' && !target.dataset.fallbackApplied) {
    target.dataset.fallbackApplied = '1';
    target.src = '../icons/icon16.png';
  }
}, true);

// Single delegated click listener for all tab rows and action buttons
tabsList?.addEventListener('click', async (e) => {
  const item = e.target.closest('.tab-item');
  if (!item) return;

  const tabId = Number(item.dataset.tabId);
  if (!tabId) return;

  const actionBtn = e.target.closest('.btn-tab-action');
  if (actionBtn) {
    e.stopPropagation();
    const action = actionBtn.dataset.action;
    if (action === 'wake') {
      actionBtn.disabled = true;
      actionBtn.textContent = '⏳';
      try {
        await chrome.tabs.reload(tabId);
        showToast(I18n.t('toastTabWoken'));
      } catch {
        // Ignore tab reload errors
      }
      await refreshTabState({ reloadStats: true });
    } else if (action === 'suspend') {
      actionBtn.disabled = true;
      actionBtn.textContent = '⏳';
      chrome.runtime.sendMessage({ action: 'suspendTab', tabId }, async () => {
        showToast(I18n.t('toastTabSuspended'));
        await refreshTabState({ reloadStats: true });
      });
    }
    return;
  }

  const isDiscarded = item.dataset.discarded === 'true';
  await chrome.tabs.update(tabId, { active: true });
  if (isDiscarded) {
    try { await chrome.tabs.reload(tabId); } catch { /* ignore */ }
  }
  if (!_isSidePanel) {
    window.close();
  }
});

// Filter pills
tabFilterPills?.addEventListener('click', (e) => {
  const pill = e.target.closest('.filter-pill');
  if (!pill) return;
  const filter = pill.dataset.filter || 'all';
  if (filter === _statusFilter) return;
  _statusFilter = filter;
  tabFilterPills.querySelectorAll('.filter-pill').forEach((btn) => {
    const isActive = btn === pill;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-pressed', String(isActive));
  });
  applyTabsFilter();
});

// Tab Groups quick bar (filter / suspend group / wake group)
tabGroupsBar?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-group-action]');
  if (!btn) return;
  const chip = btn.closest('.group-chip');
  const groupId = Number(chip?.dataset.groupId);
  if (!Number.isInteger(groupId) || groupId < 0) return;

  const action = btn.dataset.groupAction;
  if (action === 'filter') {
    _groupFilterId = _groupFilterId === groupId ? null : groupId;
    renderTabGroupsBar(_rawWindowTabs);
    applyTabsFilter();
  } else if (action === 'suspend') {
    btn.disabled = true;
    chrome.runtime.sendMessage({ action: 'suspendGroupTabs', groupId }, async (response) => {
      const count = !chrome.runtime.lastError ? (response?.suspended ?? 0) : 0;
      if (count === 0) {
        showToast(I18n.t('toastNoEligibleTabs'));
      } else if (count === 1) {
        showToast(I18n.t('toastOneTabSuspended'));
      } else {
        showToast(I18n.t('toastManyTabsSuspended', { count }));
      }
      await refreshTabState({ reloadStats: true });
    });
  } else if (action === 'wake') {
    btn.disabled = true;
    chrome.runtime.sendMessage({ action: 'wakeGroupTabs', groupId }, async (response) => {
      const woken = !chrome.runtime.lastError ? (response?.woken ?? 0) : 0;
      if (woken > 0) {
        showToast(I18n.t(woken === 1 ? 'toastOneTabWoken' : 'toastManyTabsWoken', { count: woken }));
      }
      await refreshTabState({ reloadStats: true });
    });
  }
});

// Close duplicate tabs in current window
btnCloseDuplicates?.addEventListener('click', () => {
  btnCloseDuplicates.disabled = true;
  const currentWindowId = _rawWindowTabs[0]?.windowId;
  chrome.runtime.sendMessage({ action: 'closeDuplicateTabs', windowId: currentWindowId }, async (response) => {
    const closed = !chrome.runtime.lastError ? (response?.closed ?? 0) : 0;
    if (closed > 0) {
      showToast(I18n.t(closed === 1 ? 'toastOneDuplicateClosed' : 'toastManyDuplicatesClosed', { count: closed }));
    }
    await refreshTabState({ reloadStats: true });
  });
});

// Wake all suspended tabs in current window (in background, keeping popup open)
btnWakeAll?.addEventListener('click', async () => {
  btnWakeAll.disabled = true;
  const currentWindowId = _rawWindowTabs[0]?.windowId;
  chrome.runtime.sendMessage({ action: 'wakeWindowTabs', windowId: currentWindowId }, async (response) => {
    const woken = !chrome.runtime.lastError ? (response?.woken ?? 0) : 0;
    if (woken > 0) {
      showToast(I18n.t(woken === 1 ? 'toastOneTabWoken' : 'toastManyTabsWoken', { count: woken }));
    }
    await refreshTabState({ reloadStats: true });
  });
});

// ---------------------------------------------------------------------------
// Snooze / Temporary Pause controls
// ---------------------------------------------------------------------------
snoozeSelect?.addEventListener('change', () => {
  const minutes = parseInt(snoozeSelect.value, 10);
  if (!minutes || Number.isNaN(minutes)) return;
  snoozeSelect.value = '';
  chrome.runtime.sendMessage({ action: 'pauseAutoSuspend', minutes }, async (response) => {
    const pausedUntil = !chrome.runtime.lastError && response?.pausedUntil
      ? response.pausedUntil
      : Date.now() + minutes * 60 * 1000;
    _pausedUntil = pausedUntil;
    updateStatusUI(_settings.enabled, _pausedUntil);
    showToast(I18n.t('toastPaused', { time: formatTimerOptionLabel(minutes) }));
    await refreshTabState();
  });
});

btnResume?.addEventListener('click', () => {
  chrome.runtime.sendMessage({ action: 'resumeAutoSuspend' }, async () => {
    _pausedUntil = 0;
    updateStatusUI(_settings.enabled, 0);
    showToast(I18n.t('toastResumed'));
    await refreshTabState();
  });
});

// ---------------------------------------------------------------------------
// Whitelist domain button
// ---------------------------------------------------------------------------
btnWlDomain.addEventListener('click', async () => {
  if (!_currentHostname) return;
  const isAdding = btnWlDomain.dataset.action === 'add';
  const targetDomain = btnWlDomain.dataset.matchedEntry || _currentHostname;
  const { whitelist = [] } = await chrome.storage.sync.get('whitelist');

  let updated;
  if (isAdding) {
    if (whitelist.length >= MAX_WHITELIST_ITEMS) {
      showToast(I18n.t('toastWhitelistQuotaExceeded'));
      return;
    }
    updated = whitelist.some((d) => d.toLowerCase() === _currentHostname)
      ? whitelist
      : [...whitelist, _currentHostname];
    if (!fitsSyncQuota('whitelist', updated)) {
      showToast(I18n.t('toastWhitelistQuotaExceeded'));
      return;
    }
  } else {
    updated = whitelist.filter((d) => d !== targetDomain && d.toLowerCase() !== _currentHostname);
  }

  try {
    await chrome.storage.sync.set({ whitelist: updated });
  } catch {
    showToast(I18n.t('toastWhitelistQuotaExceeded'));
    return;
  }
  _settings.whitelist = updated;
  _compiledWhitelist = compileWhitelist(_settings.whitelist, _settings.whitelistUrls);
  await refreshTabState();
  showToast(I18n.t(isAdding ? 'toastDomainExcluded' : 'toastDomainRemoved', {
    domain: isAdding ? _currentHostname : targetDomain
  }));
});

// ---------------------------------------------------------------------------
// Whitelist URL button
// ---------------------------------------------------------------------------
btnWlUrl.addEventListener('click', async () => {
  if (!_currentNormalizedUrl) return;
  const isAdding = btnWlUrl.dataset.action === 'add';
  const targetUrl = btnWlUrl.dataset.matchedEntry || _currentNormalizedUrl;
  const { whitelistUrls = [] } = await chrome.storage.sync.get('whitelistUrls');

  let updated;
  if (isAdding) {
    if (whitelistUrls.length >= MAX_WHITELIST_ITEMS) {
      showToast(I18n.t('toastWhitelistQuotaExceeded'));
      return;
    }
    updated = whitelistUrls.includes(_currentNormalizedUrl)
      ? whitelistUrls
      : [...whitelistUrls, _currentNormalizedUrl];
    if (!fitsSyncQuota('whitelistUrls', updated)) {
      showToast(I18n.t('toastWhitelistQuotaExceeded'));
      return;
    }
  } else {
    updated = whitelistUrls.filter((u) => u !== targetUrl && u !== _currentNormalizedUrl);
  }

  try {
    await chrome.storage.sync.set({ whitelistUrls: updated });
  } catch {
    showToast(I18n.t('toastWhitelistQuotaExceeded'));
    return;
  }
  _settings.whitelistUrls = updated;
  _compiledWhitelist = compileWhitelist(_settings.whitelist, _settings.whitelistUrls);
  await refreshTabState();
  const shortUrl = _currentNormalizedUrl.replace(/^https?:\/\//, '').slice(0, 30);
  showToast(isAdding
    ? I18n.t('toastUrlExcluded', { url: shortUrl })
    : I18n.t('toastUrlRemoved'));
});

// ---------------------------------------------------------------------------
// Whitelist Tab button (session immunity)
// ---------------------------------------------------------------------------
btnWlTab.addEventListener('click', async () => {
  if (!_currentTab?.id) return;
  const key = `exempt_tab_${_currentTab.id}`;
  const isAdding = btnWlTab.dataset.action === 'add';
  if (isAdding) {
    await chrome.storage.session.set({ [key]: true });
  } else {
    await chrome.storage.session.remove(key);
  }
  await refreshTabState();
  showToast(I18n.t(isAdding ? 'toastTabProtected' : 'toastProtectionRemoved'));
});

// ---------------------------------------------------------------------------
// Per-tab & Per-domain Snooze controls
// ---------------------------------------------------------------------------
tabSnoozeSelect?.addEventListener('change', () => {
  const val = tabSnoozeSelect.value;
  tabSnoozeSelect.value = '';
  if (!val || !_currentTab?.id) return;
  const [scope, minsRaw] = val.split(':');
  const minutes = parseInt(minsRaw, 10);
  if (!minutes || Number.isNaN(minutes)) return;

  if (scope === 'tab') {
    chrome.runtime.sendMessage({ action: 'snoozeTab', tabId: _currentTab.id, minutes }, async () => {
      showToast(I18n.t('toastTabSnoozed', { time: formatTimerOptionLabel(minutes) }));
      await refreshTabState();
    });
  } else if (scope === 'domain' && _currentHostname) {
    chrome.runtime.sendMessage({ action: 'snoozeDomain', domain: _currentHostname, minutes }, async () => {
      showToast(I18n.t('toastDomainSnoozed', { domain: _currentHostname, time: formatTimerOptionLabel(minutes) }));
      await refreshTabState();
    });
  }
});

btnClearTabSnooze?.addEventListener('click', async () => {
  if (!_currentTab?.id) return;
  const clearTab = btnClearTabSnooze.dataset.clearTab === '1';
  const clearDomain = btnClearTabSnooze.dataset.clearDomain || '';
  const tasks = [];
  if (clearTab) {
    tasks.push(
      new Promise((resolve) => {
        chrome.runtime.sendMessage({ action: 'clearTabSnooze', tabId: _currentTab.id }, resolve);
      })
    );
  }
  if (clearDomain) {
    tasks.push(
      new Promise((resolve) => {
        chrome.runtime.sendMessage({ action: 'clearDomainSnooze', domain: clearDomain }, resolve);
      })
    );
  }
  await Promise.all(tasks);
  showToast(I18n.t('toastTabSnoozeCleared'));
  await refreshTabState();
});

// ---------------------------------------------------------------------------
// Global toggle
// ---------------------------------------------------------------------------
globalToggle.addEventListener('change', async () => {
  const enabled = globalToggle.checked;
  _settings.enabled = enabled;
  await chrome.storage.sync.set({ enabled });
  updateStatusUI(enabled, _pausedUntil);
  await refreshTabState();
});

// ---------------------------------------------------------------------------
// Timer selector
// ---------------------------------------------------------------------------
timerSelect.addEventListener('change', async () => {
  const thresholdMinutes = parseInt(timerSelect.value, 10);
  _settings.thresholdMinutes = thresholdMinutes;
  await chrome.storage.sync.set({ thresholdMinutes });
  showToast(I18n.t('toastTimerUpdated'));
  await refreshTabState();
});

// ---------------------------------------------------------------------------
// Suspend All
// ---------------------------------------------------------------------------
btnSuspendAll.addEventListener('click', () => {
  btnSuspendAll.disabled = true;
  btnSuspendAll.querySelector('span:last-child').textContent = I18n.t('suspendingStatus');

  chrome.runtime.sendMessage({ action: 'suspendAll' }, async (response) => {
    const count = !chrome.runtime.lastError ? (response?.suspended ?? 0) : 0;
    if (count === 0) {
      showToast(I18n.t('toastNoEligibleTabs'));
    } else if (count === 1) {
      showToast(I18n.t('toastOneTabSuspended'));
    } else {
      showToast(I18n.t('toastManyTabsSuspended', { count }));
    }
    await refreshTabState({ reloadStats: true });
    btnSuspendAll.querySelector('span:last-child').textContent = I18n.t('suspendAll');
    btnSuspendAll.disabled = !globalToggle.checked;
  });
});

// ---------------------------------------------------------------------------
// Suspend This Window Only
// ---------------------------------------------------------------------------
btnSuspendWindow?.addEventListener('click', () => {
  btnSuspendWindow.disabled = true;
  const currentWindowId = _rawWindowTabs[0]?.windowId;
  chrome.runtime.sendMessage({ action: 'suspendWindowTabs', windowId: currentWindowId }, async (response) => {
    const count = !chrome.runtime.lastError ? (response?.suspended ?? 0) : 0;
    if (count === 0) {
      showToast(I18n.t('toastNoEligibleTabs'));
    } else if (count === 1) {
      showToast(I18n.t('toastOneTabSuspended'));
    } else {
      showToast(I18n.t('toastManyTabsSuspended', { count }));
    }
    await refreshTabState({ reloadStats: true });
    btnSuspendWindow.disabled = !globalToggle.checked;
  });
});

// ---------------------------------------------------------------------------
// Open in Chrome Side Panel
// ---------------------------------------------------------------------------
btnSidePanel?.addEventListener('click', async () => {
  if (!chrome.sidePanel?.open) return;
  try {
    let windowId = _rawWindowTabs[0]?.windowId;
    if (windowId === undefined && chrome.windows?.getCurrent) {
      const win = await chrome.windows.getCurrent();
      windowId = win?.id;
    }
    if (windowId !== undefined) {
      await chrome.sidePanel.open({ windowId });
      window.close();
    }
  } catch {
    // Ignore transient sidePanel open errors
  }
});

// ---------------------------------------------------------------------------
// Suspend Left / Right Tabs
// ---------------------------------------------------------------------------
function runDirectionalSuspend(button, action) {
  if (!button) return;
  button.disabled = true;
  const currentWindowId = _rawWindowTabs[0]?.windowId;
  chrome.runtime.sendMessage({ action, windowId: currentWindowId }, async (response) => {
    const count = !chrome.runtime.lastError ? (response?.suspended ?? 0) : 0;
    if (count === 0) {
      showToast(I18n.t('toastNoEligibleTabs'));
    } else if (count === 1) {
      showToast(I18n.t('toastOneTabSuspended'));
    } else {
      showToast(I18n.t('toastManyTabsSuspended', { count }));
    }
    await refreshTabState({ reloadStats: true });
    button.disabled = !globalToggle.checked;
  });
}

btnSuspendLeft?.addEventListener('click', () => runDirectionalSuspend(btnSuspendLeft, 'suspendLeftTabs'));
btnSuspendRight?.addEventListener('click', () => runDirectionalSuspend(btnSuspendRight, 'suspendRightTabs'));

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------
btnSettings.addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
});

// ---------------------------------------------------------------------------
// Apply i18n to select options (timer & snooze)
// ---------------------------------------------------------------------------
function applySelectI18n(selectEl) {
  selectEl?.querySelectorAll('option[data-i18n]').forEach((opt) => {
    const v = I18n.t(opt.getAttribute('data-i18n'));
    if (v) opt.textContent = v;
  });
}

// ---------------------------------------------------------------------------
// Collapsible Window Tabs Manager toggle
// ---------------------------------------------------------------------------
async function toggleTabsManager() {
  tabsManagerCard?.classList.toggle('collapsed');
  _isCollapsed = Boolean(tabsManagerCard?.classList.contains('collapsed'));
  tabsManagerHeader?.setAttribute('aria-expanded', String(!_isCollapsed));
  try {
    localStorage.setItem('popupTabsCollapsed', _isCollapsed ? '1' : '0');
  } catch {
    // Ignore storage restrictions
  }
  chrome.storage.local.set({ popupTabsCollapsed: _isCollapsed }).catch(() => {});

  if (!_isCollapsed && !_tabsRendered) {
    const tabs = _rawWindowTabs.length > 0
      ? _rawWindowTabs
      : await chrome.tabs.query({ currentWindow: true });
    const [sessionData, groupsMap] = await Promise.all([
      chrome.storage.session.get(null).catch(() => ({})),
      fetchWindowTabGroups(tabs[0]?.windowId)
    ]);
    _windowGroups = groupsMap;
    buildWindowTabsDOM(tabs, sessionData);
  }
}

tabsManagerHeader?.addEventListener('click', toggleTabsManager);
tabsManagerHeader?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    toggleTabsManager();
  }
});

// Instant in-memory search filter (zero DOM churn)
tabSearchInput?.addEventListener('input', (e) => {
  _filterQuery = e.target.value.trim();
  applyTabsFilter();
});

function syncTimerSelectValue(thresholdMinutes) {
  let opt = timerSelect.querySelector(`option[value="${thresholdMinutes}"]`);
  if (!opt) {
    opt = document.createElement('option');
    opt.value = String(thresholdMinutes);
    opt.textContent = formatTimerOptionLabel(thresholdMinutes);
    timerSelect.appendChild(opt);
  }
  opt.selected = true;
}

// ---------------------------------------------------------------------------
// Live reactivity while Popup stays open (debounced, zero SW wake-up)
// ---------------------------------------------------------------------------
let liveRefreshTimer = null;
let liveRefreshReloadSettings = false;
let liveRefreshReloadStats = false;
let liveTickInterval = null;

function scheduleLiveRefresh({ reloadSettings = false, reloadStats = false } = {}) {
  liveRefreshReloadSettings = liveRefreshReloadSettings || reloadSettings;
  liveRefreshReloadStats = liveRefreshReloadStats || reloadStats;
  if (liveRefreshTimer !== null) return;
  liveRefreshTimer = setTimeout(() => {
    const opts = {
      reloadSettings: liveRefreshReloadSettings,
      reloadStats: liveRefreshReloadStats
    };
    liveRefreshTimer = null;
    liveRefreshReloadSettings = false;
    liveRefreshReloadStats = false;
    refreshTabState(opts);
  }, 150);
}

function setupLiveListeners() {
  chrome.storage?.onChanged?.addListener((changes, area) => {
    if (area === 'sync') {
      const merged = { ..._settings };
      for (const [key, { newValue }] of Object.entries(changes)) {
        if (!Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS, key)) continue;
        merged[key] = newValue !== undefined ? newValue : DEFAULT_SETTINGS[key];
      }
      _settings = sanitizeSettings(merged);
      _compiledWhitelist = compileWhitelist(_settings.whitelist, _settings.whitelistUrls);
      applyTheme(_settings.theme);
      globalToggle.checked = _settings.enabled;
      syncTimerSelectValue(_settings.thresholdMinutes);
      updateStatusUI(_settings.enabled, _pausedUntil);
      scheduleLiveRefresh();
    } else if (area === 'local' && changes.pausedUntil) {
      const val = changes.pausedUntil.newValue;
      _pausedUntil = typeof val === 'number' && Number.isFinite(val) ? val : 0;
      updateStatusUI(_settings.enabled, _pausedUntil);
      scheduleLiveRefresh();
    } else if (area === 'session') {
      scheduleLiveRefresh();
    }
  });

  chrome.tabs?.onUpdated?.addListener((_tabId, changeInfo) => {
    if (
      changeInfo.discarded !== undefined ||
      changeInfo.status === 'complete' ||
      changeInfo.audible !== undefined ||
      changeInfo.pinned !== undefined ||
      changeInfo.autoDiscardable !== undefined ||
      changeInfo.title !== undefined
    ) {
      scheduleLiveRefresh({ reloadStats: changeInfo.discarded !== undefined });
    }
  });

  chrome.tabs?.onCreated?.addListener(() => scheduleLiveRefresh({ reloadStats: true }));
  chrome.tabs?.onRemoved?.addListener(() => scheduleLiveRefresh({ reloadStats: true }));
  chrome.tabs?.onActivated?.addListener(() => scheduleLiveRefresh());

  liveTickInterval = setInterval(() => {
    if (document.hidden) return;
    updateStatusUI(_settings.enabled, _pausedUntil);
    scheduleLiveRefresh({ reloadStats: true });
  }, 30 * 1000);

  window.addEventListener('pagehide', () => {
    if (liveRefreshTimer !== null) {
      clearTimeout(liveRefreshTimer);
      liveRefreshTimer = null;
    }
    if (liveTickInterval !== null) {
      clearInterval(liveTickInterval);
      liveTickInterval = null;
    }
  });
}

// ---------------------------------------------------------------------------
// Initialize (2 parallel phases, zero Service Worker wake-up)
// ---------------------------------------------------------------------------
async function init() {
  // Phase 1: Parallel read of settings, local UI/pause state, tabs, discarded count, and system RAM
  const [settings, localState, windowTabs, discardedTabs, memInfo] = await Promise.all([
    chrome.storage.sync.get(DEFAULT_SETTINGS),
    chrome.storage.local.get(['popupTabsCollapsed', 'pausedUntil']),
    chrome.tabs.query({ currentWindow: true }),
    chrome.tabs.query({ discarded: true }),
    fetchSystemMemory()
  ]);

  // Detect Side Panel context even if opened via default_path without query param
  if (!_isSidePanel && chrome.runtime?.getContexts) {
    try {
      const contexts = await chrome.runtime.getContexts({ contextTypes: ['SIDE_PANEL', 'POPUP'] });
      const hasSidePanel = contexts.some((c) => c.contextType === 'SIDE_PANEL');
      const hasPopup = contexts.some((c) => c.contextType === 'POPUP');
      if (hasSidePanel && !hasPopup) {
        _isSidePanel = true;
        document.documentElement.classList.add('sidepanel-mode');
      }
    } catch {
      // Ignore if getContexts is unavailable
    }
  }

  if (btnSidePanel && (_isSidePanel || !chrome.sidePanel?.open)) {
    btnSidePanel.classList.add('hidden');
  }

  _settings = sanitizeSettings(settings);
  applyTheme(_settings.theme);
  _compiledWhitelist = compileWhitelist(_settings.whitelist, _settings.whitelistUrls);
  _pausedUntil = typeof localState.pausedUntil === 'number' ? localState.pausedUntil : 0;
  _rawWindowTabs = windowTabs;
  _isCollapsed = _isSidePanel ? false : Boolean(localState.popupTabsCollapsed);
  if (!_isSidePanel) {
    try {
      localStorage.setItem('popupTabsCollapsed', _isCollapsed ? '1' : '0');
    } catch {
      // Ignore storage restrictions
    }
  }

  tabsManagerCard?.classList.toggle('collapsed', _isCollapsed);
  tabsManagerHeader?.setAttribute('aria-expanded', String(!_isCollapsed));

  const activeTab = windowTabs.find((t) => t.active) || null;

  // Phase 2: Parallel load of locale JSON + session timestamps/exemptions/snoozes + tab groups
  const [, sessionData, groupsMap] = await Promise.all([
    I18n.init(_settings.userLanguage),
    chrome.storage.session.get(null).catch(() => ({})),
    !_isCollapsed ? fetchWindowTabGroups(windowTabs[0]?.windowId) : Promise.resolve(new Map())
  ]);
  _windowGroups = groupsMap;

  I18n.apply();
  applySelectI18n(timerSelect);
  applySelectI18n(snoozeSelect);
  applySelectI18n(tabSnoozeSelect);

  globalToggle.checked = _settings.enabled;
  updateStatusUI(_settings.enabled, _pausedUntil);
  syncTimerSelectValue(_settings.thresholdMinutes);

  updateStats({
    sessionSuspended: discardedTabs.length,
    sessionSavedMB: discardedTabs.length * RAM_PER_TAB_MB
  });

  renderSystemMemory(memInfo);
  renderCurrentTabRow(activeTab, sessionData);
  updateTabsCountBadge(windowTabs);

  if (!_isCollapsed) {
    buildWindowTabsDOM(windowTabs, sessionData);
  }

  setupLiveListeners();
}

document.addEventListener('DOMContentLoaded', init);
