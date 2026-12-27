// =============================================================================
// RAM Saver — Options Page Script
// =============================================================================

const {
  DEFAULT_SETTINGS,
  RAM_PER_TAB_MB,
  MAX_WHITELIST_ITEMS,
  OPTIONAL_HOST_ORIGINS,
  SUPPORTED_THEMES,
  SUPPORTED_UI_MODES,
  isValidDomain,
  normalizeDomain,
  isValidUrl,
  normalizeUrl,
  parseBatchDomains,
  parseBatchUrls,
  serializeSettingsBackup,
  parseSettingsBackup,
  fitsSyncQuota,
  sanitizeSettings,
  calculateMemoryUsage,
  getLocalDateKey,
  buildRecentDailySeries
} = globalThis.RamSaverUtils;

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

// ---------------------------------------------------------------------------
// DOM refs
// ---------------------------------------------------------------------------
const optEnable              = document.getElementById('opt-enable');
const optTimer               = document.getElementById('opt-timer');
const timerDisplay           = document.getElementById('timer-display');
const timerPresets           = document.getElementById('timer-presets');
const optNoAudio             = document.getElementById('opt-no-audio');
const optNoPinned            = document.getElementById('opt-no-pinned');
const optNoForms             = document.getElementById('opt-no-forms');
const hostPermissionStatus   = document.getElementById('host-permission-status');
const btnHostPermission      = document.getElementById('btn-host-permission');
const optNoGrouped           = document.getElementById('opt-no-grouped');
const optNoOffline           = document.getElementById('opt-no-offline');
const optNoMedia             = document.getElementById('opt-no-media');
const optSuspendMin          = document.getElementById('opt-suspend-minimize');
const optShowBadge           = document.getElementById('opt-show-badge');
const optMarkTitle           = document.getElementById('opt-mark-title');
const optTheme               = document.getElementById('opt-theme');
const optUiMode              = document.getElementById('opt-ui-mode');
const optLang                = document.getElementById('opt-lang');
const btnExportSettings      = document.getElementById('btn-export-settings');
const btnImportSettings      = document.getElementById('btn-import-settings');
const importSettingsFile     = document.getElementById('import-settings-file');
const backupError            = document.getElementById('backup-error');
const optLazy                = document.getElementById('opt-lazy');
const optTabLimit            = document.getElementById('opt-tab-limit');
const optTabLimitCount       = document.getElementById('opt-tab-limit-count');
const tabLimitControl        = document.getElementById('tab-limit-control');
const optAggressive          = document.getElementById('opt-aggressive');
const optMemThreshold        = document.getElementById('opt-mem-threshold');
const optMemThresholdPct     = document.getElementById('opt-mem-threshold-pct');
const memThresholdControl    = document.getElementById('mem-threshold-control');
const advSysRamHint          = document.getElementById('adv-sys-ram-hint');
const whitelistSearchInput   = document.getElementById('whitelist-search-input');
const domainInput            = document.getElementById('domain-input');
const btnAddDomain           = document.getElementById('btn-add-domain');
const domainError            = document.getElementById('domain-error');
const whitelistList          = document.getElementById('whitelist-list');
const whitelistEmpty         = document.getElementById('whitelist-empty');
const urlInput               = document.getElementById('url-input');
const btnAddUrl              = document.getElementById('btn-add-url');
const urlError               = document.getElementById('url-error');
const whitelistUrlList       = document.getElementById('whitelist-url-list');
const whitelistUrlEmp        = document.getElementById('whitelist-url-empty');
const statsSysRamCard        = document.getElementById('stats-sys-ram-card');
const statsSysRamDetail      = document.getElementById('stats-sys-ram-detail');
const statsSysRamPct         = document.getElementById('stats-sys-ram-pct');
const statsSysRamBar         = document.getElementById('stats-sys-ram-progressbar');
const statsSysRamFill        = document.getElementById('stats-sys-ram-fill');
const statTotalTabs          = document.getElementById('stat-total-tabs');
const statTotalMb            = document.getElementById('stat-total-mb');
const statBreakdown          = document.getElementById('stat-breakdown');
const statSessionSummary     = document.getElementById('stat-session-summary');
const statTodayTabs          = document.getElementById('stat-today-tabs');
const statPeakTabs           = document.getElementById('stat-peak-tabs');
const statPeakMb             = document.getElementById('stat-peak-mb');
const statsHistoryTotal      = document.getElementById('stats-history-total');
const statsHistoryChart      = document.getElementById('stats-history-chart');
const statsEstimationNote    = document.getElementById('stats-estimation-note');
const btnResetStats          = document.getElementById('btn-reset-stats');
const brandVersion           = document.getElementById('brand-version');
const aboutVersion           = document.getElementById('about-version');
const shortcutSuspendCurrent = document.getElementById('shortcut-suspend-current');
const shortcutSuspendOthers  = document.getElementById('shortcut-suspend-others');
const shortcutSuspendLeft    = document.getElementById('shortcut-suspend-left');
const shortcutSuspendRight   = document.getElementById('shortcut-suspend-right');
const toast                  = document.getElementById('toast');

// ---------------------------------------------------------------------------
// Toast
// ---------------------------------------------------------------------------
let toastTimer = null;
function showToast(msg, duration = 2500) {
  toast.textContent = msg;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), duration);
}

// ---------------------------------------------------------------------------
// Section navigation (SPA-like)
// ---------------------------------------------------------------------------
const navItems = document.querySelectorAll('.nav-item');
const sections = document.querySelectorAll('.section');

function showSection(id, updateHash = true) {
  sections.forEach((s) => s.classList.toggle('hidden', s.id !== id));
  navItems.forEach((n) => n.classList.toggle('active', n.dataset.section === id));
  if (updateHash && window.location.hash !== `#${id}`) {
    history.replaceState(null, '', `#${id}`);
  }
  if (id === 'stats') loadStats();
  if (id === 'advanced') refreshAdvancedRamHint();
}

navItems.forEach((item) => {
  item.addEventListener('click', (e) => {
    e.preventDefault();
    showSection(item.dataset.section);
  });
});

function handleHash() {
  const id = window.location.hash.replace('#', '') || 'general';
  if (document.getElementById(id)) showSection(id, false);
}
window.addEventListener('hashchange', handleHash);

// ---------------------------------------------------------------------------
// Slider & Extended Timer Presets (1 min – 12 hours)
// ---------------------------------------------------------------------------
function formatTimerBadge(minutes) {
  if (minutes < 60) {
    return I18n.t('minutesShort', { min: minutes });
  }
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  if (mins === 0) {
    return I18n.t('timeHoursCompact', { hours });
  }
  return I18n.t('timeHoursMinutesCompact', { hours, min: mins });
}

function updateSlider(val) {
  const min = parseInt(optTimer.min, 10);
  const max = parseInt(optTimer.max, 10);
  const clamped = Math.max(min, Math.min(max, val));
  const pct = ((clamped - min) / (max - min)) * 100;
  optTimer.style.setProperty('--fill', `${pct}%`);
  timerDisplay.textContent = formatTimerBadge(clamped);

  timerPresets?.querySelectorAll('.preset-chip').forEach((chip) => {
    chip.classList.toggle('active', Number(chip.dataset.minutes) === clamped);
  });
}

optTimer.addEventListener('input', () => {
  const val = parseInt(optTimer.value, 10);
  updateSlider(val);
});

optTimer.addEventListener('change', async () => {
  await chrome.storage.sync.set({ thresholdMinutes: parseInt(optTimer.value, 10) });
  showToast(I18n.t('toastTimerUpdated'));
});

timerPresets?.addEventListener('click', async (e) => {
  const chip = e.target.closest('.preset-chip');
  if (!chip) return;
  const mins = parseInt(chip.dataset.minutes, 10);
  if (!mins || Number.isNaN(mins)) return;
  optTimer.value = String(mins);
  updateSlider(mins);
  await chrome.storage.sync.set({ thresholdMinutes: mins });
  showToast(I18n.t('toastTimerUpdated'));
});

// ---------------------------------------------------------------------------
// Apply i18n to select options
// ---------------------------------------------------------------------------
function applySelectI18n(selectEl) {
  selectEl.querySelectorAll('option[data-i18n]').forEach((opt) => {
    const key = opt.getAttribute('data-i18n');
    const v = I18n.t(key);
    if (v && v !== key) opt.textContent = v;
  });
}

let _whitelistDomains = [];
let _whitelistUrls = [];
let _whitelistFilter = '';

// ---------------------------------------------------------------------------
// Render: domain whitelist (DocumentFragment + Event Delegation + Live Filter)
// ---------------------------------------------------------------------------
function renderWhitelist(list) {
  _whitelistDomains = Array.isArray(list) ? list : [];
  const q = _whitelistFilter.toLowerCase();
  const filtered = q
    ? _whitelistDomains.filter((d) => d.toLowerCase().includes(q))
    : _whitelistDomains;

  if (!filtered.length) {
    whitelistList.replaceChildren();
    whitelistEmpty.classList.remove('hidden');
    return;
  }
  whitelistEmpty.classList.add('hidden');

  const fragment = document.createDocumentFragment();
  for (let i = 0; i < filtered.length; i++) {
    const domain = filtered[i];
    const li = document.createElement('li');
    li.className = 'whitelist-item';

    const span = document.createElement('span');
    span.className = 'whitelist-domain';
    span.textContent = domain;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn-remove';
    btn.dataset.value = domain;
    btn.textContent = '✕';
    btn.setAttribute('aria-label', I18n.t('removeItemLabel', { item: domain }));

    li.appendChild(span);
    li.appendChild(btn);
    fragment.appendChild(li);
  }
  whitelistList.replaceChildren(fragment);
}

whitelistList.addEventListener('click', async (e) => {
  const btn = e.target.closest('.btn-remove');
  if (!btn) return;
  const domain = btn.dataset.value;
  if (!domain) return;

  const { whitelist: wl = [] } = await chrome.storage.sync.get('whitelist');
  const updated = wl.filter((d) => d !== domain);
  await chrome.storage.sync.set({ whitelist: updated });
  renderWhitelist(updated);
  showToast(I18n.t('toastDomainRemoved', { domain }));
});

// ---------------------------------------------------------------------------
// Render: URL whitelist (DocumentFragment + Event Delegation + Live Filter)
// ---------------------------------------------------------------------------
function renderUrlWhitelist(urls) {
  _whitelistUrls = Array.isArray(urls) ? urls : [];
  const q = _whitelistFilter.toLowerCase();
  const filtered = q
    ? _whitelistUrls.filter((u) => u.toLowerCase().includes(q))
    : _whitelistUrls;

  if (!filtered.length) {
    whitelistUrlList.replaceChildren();
    whitelistUrlEmp.classList.remove('hidden');
    return;
  }
  whitelistUrlEmp.classList.add('hidden');

  const fragment = document.createDocumentFragment();
  for (let i = 0; i < filtered.length; i++) {
    const url = filtered[i];
    const display = url.replace(/^https?:\/\//, '');
    const li = document.createElement('li');
    li.className = 'whitelist-item';

    const span = document.createElement('span');
    span.className = 'whitelist-domain url-entry';
    span.title = url;
    span.textContent = display;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn-remove';
    btn.dataset.value = url;
    btn.textContent = '✕';
    btn.setAttribute('aria-label', I18n.t('removeItemLabel', { item: display }));

    li.appendChild(span);
    li.appendChild(btn);
    fragment.appendChild(li);
  }
  whitelistUrlList.replaceChildren(fragment);
}

whitelistSearchInput?.addEventListener('input', (e) => {
  _whitelistFilter = e.target.value.trim();
  renderWhitelist(_whitelistDomains);
  renderUrlWhitelist(_whitelistUrls);
});

whitelistUrlList.addEventListener('click', async (e) => {
  const btn = e.target.closest('.btn-remove');
  if (!btn) return;
  const url = btn.dataset.value;
  if (!url) return;

  const { whitelistUrls: wl = [] } = await chrome.storage.sync.get('whitelistUrls');
  const updated = wl.filter((u) => u !== url);
  await chrome.storage.sync.set({ whitelistUrls: updated });
  renderUrlWhitelist(updated);
  showToast(I18n.t('toastUrlRemoved'));
});

// ---------------------------------------------------------------------------
// Add domain
// ---------------------------------------------------------------------------
btnAddDomain.addEventListener('click', addDomain);
domainInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') addDomain(); });

async function addDomain() {
  const raw = domainInput.value.trim();
  domainError.textContent = '';
  if (!raw) return;

  const isBatch = /[\r\n,;\s]/.test(raw);
  if (!isBatch) {
    if (!isValidDomain(raw)) { domainError.textContent = I18n.t('invalidDomain'); return; }
    const domain = normalizeDomain(raw);
    const { whitelist = [] } = await chrome.storage.sync.get('whitelist');
    if (whitelist.length >= MAX_WHITELIST_ITEMS) {
      domainError.textContent = I18n.t('whitelistQuotaExceeded');
      return;
    }
    if (whitelist.some((d) => d.toLowerCase() === domain)) {
      domainError.textContent = I18n.t('domainExists'); return;
    }
    const updated = [...whitelist, domain];
    if (!fitsSyncQuota('whitelist', updated)) {
      domainError.textContent = I18n.t('whitelistQuotaExceeded');
      return;
    }
    try {
      await chrome.storage.sync.set({ whitelist: updated });
    } catch {
      domainError.textContent = I18n.t('whitelistQuotaExceeded');
      return;
    }
    domainInput.value = '';
    renderWhitelist(updated);
    showToast(I18n.t('toastDomainAdded', { domain }));
    return;
  }

  const { valid, invalid } = parseBatchDomains(raw);
  if (valid.length === 0) {
    domainError.textContent = I18n.t('invalidDomain');
    return;
  }
  const { whitelist = [] } = await chrome.storage.sync.get('whitelist');
  const existing = new Set(whitelist.map((d) => d.toLowerCase()));
  const toAdd = valid.filter((d) => !existing.has(d));
  if (toAdd.length === 0) {
    domainError.textContent = I18n.t('domainExists');
    return;
  }
  const updated = [...whitelist, ...toAdd];
  if (updated.length > MAX_WHITELIST_ITEMS || !fitsSyncQuota('whitelist', updated)) {
    domainError.textContent = I18n.t('whitelistQuotaExceeded');
    return;
  }
  try {
    await chrome.storage.sync.set({ whitelist: updated });
  } catch {
    domainError.textContent = I18n.t('whitelistQuotaExceeded');
    return;
  }
  domainInput.value = '';
  renderWhitelist(updated);
  if (invalid.length > 0) {
    domainError.textContent = I18n.t('batchSkippedInvalid', { count: invalid.length });
  }
  showToast(I18n.t('toastBatchAdded', { count: toAdd.length }));
}

// ---------------------------------------------------------------------------
// Add URL (supports single or batch comma/space/newline paste)
// ---------------------------------------------------------------------------
btnAddUrl.addEventListener('click', addUrl);
urlInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') addUrl(); });

async function addUrl() {
  const raw = urlInput.value.trim();
  urlError.textContent = '';
  if (!raw) return;

  const isBatch = /[\r\n,;\s]/.test(raw);
  if (!isBatch) {
    if (!isValidUrl(raw)) { urlError.textContent = I18n.t('invalidUrl'); return; }
    const normalized = normalizeUrl(raw);
    const { whitelistUrls = [] } = await chrome.storage.sync.get('whitelistUrls');
    if (whitelistUrls.length >= MAX_WHITELIST_ITEMS) {
      urlError.textContent = I18n.t('whitelistQuotaExceeded');
      return;
    }
    if (whitelistUrls.some((u) => normalizeUrl(u) === normalized)) {
      urlError.textContent = I18n.t('urlExists'); return;
    }
    const updated = [...whitelistUrls, normalized];
    if (!fitsSyncQuota('whitelistUrls', updated)) {
      urlError.textContent = I18n.t('whitelistQuotaExceeded');
      return;
    }
    try {
      await chrome.storage.sync.set({ whitelistUrls: updated });
    } catch {
      urlError.textContent = I18n.t('whitelistQuotaExceeded');
      return;
    }
    urlInput.value = '';
    renderUrlWhitelist(updated);
    showToast(I18n.t('toastUrlAdded'));
    return;
  }

  const { valid, invalid } = parseBatchUrls(raw);
  if (valid.length === 0) {
    urlError.textContent = I18n.t('invalidUrl');
    return;
  }
  const { whitelistUrls = [] } = await chrome.storage.sync.get('whitelistUrls');
  const existing = new Set(whitelistUrls.map((u) => normalizeUrl(u)));
  const toAdd = valid.filter((u) => !existing.has(u));
  if (toAdd.length === 0) {
    urlError.textContent = I18n.t('urlExists');
    return;
  }
  const updated = [...whitelistUrls, ...toAdd];
  if (updated.length > MAX_WHITELIST_ITEMS || !fitsSyncQuota('whitelistUrls', updated)) {
    urlError.textContent = I18n.t('whitelistQuotaExceeded');
    return;
  }
  try {
    await chrome.storage.sync.set({ whitelistUrls: updated });
  } catch {
    urlError.textContent = I18n.t('whitelistQuotaExceeded');
    return;
  }
  urlInput.value = '';
  renderUrlWhitelist(updated);
  if (invalid.length > 0) {
    urlError.textContent = I18n.t('batchSkippedInvalid', { count: invalid.length });
  }
  showToast(I18n.t('toastBatchAdded', { count: toAdd.length }));
}

const HOST_PERMISSION_DEPENDENT_KEYS = new Set([
  'noSuspendForms',
  'noSuspendMedia',
  'markSuspendedTitle'
]);

let _hasHostPermission = false;

async function refreshHostPermissionUI() {
  if (!hostPermissionStatus || !btnHostPermission) return;
  try {
    _hasHostPermission = chrome.permissions?.contains
      ? Boolean(await chrome.permissions.contains({ origins: [...OPTIONAL_HOST_ORIGINS] }))
      : false;
  } catch {
    _hasHostPermission = false;
  }

  hostPermissionStatus.classList.toggle('granted', _hasHostPermission);
  hostPermissionStatus.textContent = I18n.t(
    _hasHostPermission ? 'hostPermGranted' : 'hostPermNotGranted'
  );
  btnHostPermission.textContent = I18n.t(
    _hasHostPermission ? 'revokeHostPermBtn' : 'grantHostPermBtn'
  );
}

btnHostPermission?.addEventListener('click', async () => {
  if (!chrome.permissions) return;
  btnHostPermission.disabled = true;
  try {
    if (_hasHostPermission) {
      const removed = await chrome.permissions.remove({ origins: [...OPTIONAL_HOST_ORIGINS] });
      await refreshHostPermissionUI();
      if (removed) showToast(I18n.t('toastHostPermRevoked'));
    } else {
      const granted = await chrome.permissions.request({ origins: [...OPTIONAL_HOST_ORIGINS] });
      await refreshHostPermissionUI();
      showToast(I18n.t(granted ? 'toastHostPermGranted' : 'toastHostPermDenied'));
    }
  } catch {
    showToast(I18n.t('toastHostPermDenied'));
  } finally {
    btnHostPermission.disabled = false;
  }
});

// ---------------------------------------------------------------------------
// Simple toggle factory
// ---------------------------------------------------------------------------
function makeToggle(el, key) {
  el.addEventListener('change', async () => {
    await chrome.storage.sync.set({ [key]: el.checked });
    if (el.checked && HOST_PERMISSION_DEPENDENT_KEYS.has(key) && !_hasHostPermission) {
      showToast(I18n.t('toastHostPermNeeded'), 3200);
    } else {
      showToast(I18n.t('toastSaved'));
    }
  });
}

// ---------------------------------------------------------------------------
// System RAM & Stats
// ---------------------------------------------------------------------------
async function fetchSystemMemory() {
  try {
    if (!chrome.system?.memory?.getInfo) return null;
    return await chrome.system.memory.getInfo();
  } catch {
    return null;
  }
}

async function refreshAdvancedRamHint() {
  if (!advSysRamHint) return;
  const memInfo = await fetchSystemMemory();
  const usage = calculateMemoryUsage(memInfo);
  if (!usage) {
    advSysRamHint.textContent = '';
    return;
  }
  advSysRamHint.textContent = I18n.t('memoryCurrentHint', {
    pct: usage.usedPercent,
    used: usage.usedGB.toFixed(1),
    total: usage.totalGB.toFixed(1)
  });
}

function formatEstimatedRam(mb) {
  if (mb >= 1024) {
    return `${(mb / 1024).toFixed(1)} GB`;
  }
  return `${mb.toLocaleString()} MB`;
}

function renderDailyHistoryChart(history, dailyStats) {
  if (!statsHistoryChart) return;
  const series = buildRecentDailySeries(history, dailyStats);
  let maxCount = 0;
  let totalWeek = 0;
  for (let i = 0; i < series.length; i++) {
    if (series[i].count > maxCount) maxCount = series[i].count;
    totalWeek += series[i].count;
  }

  if (statsHistoryTotal) {
    statsHistoryTotal.textContent = totalWeek.toLocaleString();
  }

  const locale = document.documentElement.lang || 'en';
  const fmt = new Intl.DateTimeFormat(locale, { weekday: 'short' });
  const fragment = document.createDocumentFragment();

  for (let i = 0; i < series.length; i++) {
    const entry = series[i];
    const [y, m, d] = entry.dateKey.split('-').map(Number);
    const label = entry.isToday
      ? I18n.t('historyToday')
      : fmt.format(new Date(y, m - 1, d)).replace(/\.$/, '');
    const pct = maxCount > 0 ? Math.max(6, Math.round((entry.count / maxCount) * 100)) : 6;

    const col = document.createElement('div');
    col.className = entry.isToday ? 'history-col is-today' : 'history-col';
    col.title = `${entry.dateKey}: ${entry.count}`;

    const countEl = document.createElement('span');
    countEl.className = 'history-count';
    countEl.textContent = String(entry.count);

    const track = document.createElement('div');
    track.className = 'history-bar-track';

    const fill = document.createElement('div');
    fill.className = entry.count === 0 ? 'history-bar-fill is-empty' : 'history-bar-fill';
    fill.style.height = `${pct}%`;

    const labelEl = document.createElement('span');
    labelEl.className = 'history-label';
    labelEl.textContent = label;

    track.appendChild(fill);
    col.appendChild(countEl);
    col.appendChild(track);
    col.appendChild(labelEl);
    fragment.appendChild(col);
  }

  statsHistoryChart.replaceChildren(fragment);
}

async function loadStats() {
  const today = getLocalDateKey();
  const [stored, discardedTabs, memInfo] = await Promise.all([
    chrome.storage.local.get([
      'totalSuspended',
      'autoSuspendedTotal',
      'manualSuspendedTotal',
      'dailyStats',
      'dailyHistory',
      'peakSuspendedTabs'
    ]),
    chrome.tabs.query({ discarded: true }).catch(() => []),
    fetchSystemMemory()
  ]);

  const totalSuspended = stored.totalSuspended || 0;
  const autoTotal = stored.autoSuspendedTotal || 0;
  const manualTotal = stored.manualSuspendedTotal || 0;
  const suspendedToday = stored.dailyStats && stored.dailyStats.date === today
    ? (stored.dailyStats.count || 0)
    : 0;
  const sessionCount = discardedTabs.length;
  const peakTabs = Math.max(stored.peakSuspendedTabs || 0, sessionCount);

  statTotalTabs.textContent = totalSuspended.toLocaleString();
  statTotalMb.textContent = formatEstimatedRam(totalSuspended * RAM_PER_TAB_MB);
  if (statBreakdown) {
    statBreakdown.textContent = I18n.t('statsBreakdown', {
      auto: autoTotal.toLocaleString(),
      manual: manualTotal.toLocaleString()
    });
  }
  if (statSessionSummary) {
    statSessionSummary.textContent = I18n.t('statsSessionNow', {
      tabs: sessionCount.toLocaleString(),
      mb: (sessionCount * RAM_PER_TAB_MB).toLocaleString()
    });
  }
  if (statTodayTabs) {
    statTodayTabs.textContent = suspendedToday.toLocaleString();
  }
  if (statPeakTabs) {
    statPeakTabs.textContent = peakTabs.toLocaleString();
  }
  if (statPeakMb) {
    statPeakMb.textContent = formatEstimatedRam(peakTabs * RAM_PER_TAB_MB);
  }

  renderDailyHistoryChart(stored.dailyHistory, stored.dailyStats);

  const usage = calculateMemoryUsage(memInfo);
  if (statsSysRamCard && usage) {
    statsSysRamCard.classList.remove('hidden');
    statsSysRamPct.textContent = `${usage.usedPercent}%`;
    statsSysRamDetail.textContent = I18n.t('systemRamDetail', {
      used: usage.usedGB.toFixed(1),
      total: usage.totalGB.toFixed(1),
      free: usage.availableGB.toFixed(1)
    });
    statsSysRamFill.style.width = `${usage.usedPercent}%`;
    statsSysRamFill.classList.remove('level-warn', 'level-high');
    if (usage.usedPercent >= 85) {
      statsSysRamFill.classList.add('level-high');
    } else if (usage.usedPercent >= 70) {
      statsSysRamFill.classList.add('level-warn');
    }
    statsSysRamBar?.setAttribute('aria-valuenow', String(usage.usedPercent));
  } else {
    statsSysRamCard?.classList.add('hidden');
  }
}

btnResetStats.addEventListener('click', async () => {
  if (!confirm(I18n.t('confirmResetStats'))) return;
  await chrome.storage.local.set({
    totalSuspended: 0,
    autoSuspendedTotal: 0,
    manualSuspendedTotal: 0,
    dailyStats: { date: getLocalDateKey(), count: 0 },
    dailyHistory: {},
    peakSuspendedTabs: 0
  });
  loadStats();
  showToast(I18n.t('toastStatsReset'));
});

// ---------------------------------------------------------------------------
// Theme selector (instant apply, zero reload)
// ---------------------------------------------------------------------------
optTheme?.addEventListener('change', async () => {
  const theme = SUPPORTED_THEMES.includes(optTheme.value) ? optTheme.value : 'auto';
  applyTheme(theme);
  await chrome.storage.sync.set({ theme });
  showToast(I18n.t('toastSaved'));
});

optUiMode?.addEventListener('change', async () => {
  const uiMode = SUPPORTED_UI_MODES.includes(optUiMode.value) ? optUiMode.value : 'popup';
  await chrome.storage.sync.set({ uiMode });
  showToast(I18n.t('toastSaved'));
});

// ---------------------------------------------------------------------------
// Local JSON Backup & Restore (zero network, strictly sanitized)
// ---------------------------------------------------------------------------
function applySettingsToForm(settings) {
  optEnable.checked        = settings.enabled;
  optNoAudio.checked       = settings.noSuspendAudio;
  optNoPinned.checked      = settings.noSuspendPinned;
  optNoForms.checked       = settings.noSuspendForms;
  optNoGrouped.checked     = settings.noSuspendGrouped;
  if (optNoOffline) optNoOffline.checked = settings.noSuspendOffline;
  if (optNoMedia) optNoMedia.checked = settings.noSuspendMedia;
  optSuspendMin.checked    = settings.suspendOnMinimize;
  optShowBadge.checked     = settings.showBadge;
  optMarkTitle.checked     = settings.markSuspendedTitle;
  optLazy.checked          = settings.lazyLoadStartup;
  optTabLimit.checked      = settings.activeTabLimit;
  optTabLimitCount.value   = settings.activeTabLimitCount;
  optAggressive.checked    = settings.aggressiveMode;
  if (optMemThreshold) optMemThreshold.checked = settings.memoryThresholdEnabled;
  if (optMemThresholdPct) optMemThresholdPct.value = settings.memoryThresholdPercent;

  optTimer.value = settings.thresholdMinutes;
  updateSlider(settings.thresholdMinutes);

  if (optTheme) {
    optTheme.value = settings.theme;
    applyTheme(settings.theme);
  }
  if (optUiMode) {
    optUiMode.value = settings.uiMode;
  }

  const langOpt = optLang.querySelector(`option[value="${settings.userLanguage}"]`);
  if (langOpt) langOpt.selected = true;

  updateTabLimitVisibility();
  updateMemThresholdVisibility();
  renderWhitelist(settings.whitelist);
  renderUrlWhitelist(settings.whitelistUrls);
}

btnExportSettings?.addEventListener('click', async () => {
  if (backupError) backupError.textContent = '';
  const raw = await chrome.storage.sync.get(DEFAULT_SETTINGS);
  const { version } = chrome.runtime.getManifest();
  const payload = serializeSettingsBackup(raw, version);
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `ram-saver-backup-${getLocalDateKey()}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast(I18n.t('toastBackupExported'));
});

btnImportSettings?.addEventListener('click', () => {
  if (backupError) backupError.textContent = '';
  if (importSettingsFile) {
    importSettingsFile.value = '';
    importSettingsFile.click();
  }
});

importSettingsFile?.addEventListener('change', async () => {
  const file = importSettingsFile.files?.[0];
  if (!file) return;
  if (backupError) backupError.textContent = '';

  if (file.size > 1024 * 1024) {
    if (backupError) backupError.textContent = I18n.t('backupInvalidFile');
    return;
  }

  let text = '';
  try {
    text = await file.text();
  } catch {
    if (backupError) backupError.textContent = I18n.t('backupInvalidFile');
    return;
  }

  const parsed = parseSettingsBackup(text);
  if (!parsed.ok) {
    if (backupError) {
      backupError.textContent = parsed.error === 'quota_exceeded'
        ? I18n.t('whitelistQuotaExceeded')
        : I18n.t('backupInvalidFile');
    }
    return;
  }

  const prevLang = optLang.value;
  try {
    await chrome.storage.sync.set(parsed.settings);
  } catch {
    if (backupError) backupError.textContent = I18n.t('whitelistQuotaExceeded');
    return;
  }

  applySettingsToForm(parsed.settings);
  showToast(I18n.t('toastBackupImported'));
  if (parsed.settings.userLanguage !== prevLang) {
    setTimeout(() => window.location.reload(), 400);
  }
});

// ---------------------------------------------------------------------------
// Language selector
// ---------------------------------------------------------------------------
optLang.addEventListener('change', async () => {
  await chrome.storage.sync.set({ userLanguage: optLang.value });
  window.location.reload();
});

// ---------------------------------------------------------------------------
// Active tab limit & Smart RAM threshold — show/hide sub-controls
// ---------------------------------------------------------------------------
function updateTabLimitVisibility() {
  tabLimitControl.classList.toggle('hidden', !optTabLimit.checked);
}

optTabLimit.addEventListener('change', async () => {
  await chrome.storage.sync.set({ activeTabLimit: optTabLimit.checked });
  updateTabLimitVisibility();
  showToast(I18n.t('toastSaved'));
});

optTabLimitCount.addEventListener('change', async () => {
  const count = Math.max(1, Math.min(100, parseInt(optTabLimitCount.value, 10) || 20));
  optTabLimitCount.value = count;
  await chrome.storage.sync.set({ activeTabLimitCount: count });
  showToast(I18n.t('toastSaved'));
});

function updateMemThresholdVisibility() {
  memThresholdControl?.classList.toggle('hidden', !optMemThreshold?.checked);
}

optMemThreshold?.addEventListener('change', async () => {
  await chrome.storage.sync.set({ memoryThresholdEnabled: optMemThreshold.checked });
  updateMemThresholdVisibility();
  if (optMemThreshold.checked) refreshAdvancedRamHint();
  showToast(I18n.t('toastSaved'));
});

optMemThresholdPct?.addEventListener('change', async () => {
  const pct = Math.max(50, Math.min(95, parseInt(optMemThresholdPct.value, 10) || 80));
  optMemThresholdPct.value = pct;
  await chrome.storage.sync.set({ memoryThresholdPercent: pct });
  showToast(I18n.t('toastSaved'));
});

// ---------------------------------------------------------------------------
// Keyboard shortcuts display (live from Chrome)
// ---------------------------------------------------------------------------
function renderShortcuts(commands) {
  if (!commands) return;
  const byName = new Map(commands.map((c) => [c.name, c.shortcut]));
  if (shortcutSuspendCurrent) {
    shortcutSuspendCurrent.textContent = byName.get('suspend-current-tab') || I18n.t('shortcutNotSet');
  }
  if (shortcutSuspendOthers) {
    shortcutSuspendOthers.textContent = byName.get('suspend-other-tabs') || I18n.t('shortcutNotSet');
  }
  if (shortcutSuspendLeft) {
    shortcutSuspendLeft.textContent = byName.get('suspend-left-tabs') || I18n.t('shortcutNotSet');
  }
  if (shortcutSuspendRight) {
    shortcutSuspendRight.textContent = byName.get('suspend-right-tabs') || I18n.t('shortcutNotSet');
  }
}

// ---------------------------------------------------------------------------
// Version
// ---------------------------------------------------------------------------
function loadVersion() {
  const { version } = chrome.runtime.getManifest();
  const ver = `v${version}`;
  if (brandVersion) brandVersion.textContent = ver;
  if (aboutVersion) aboutVersion.textContent = `${I18n.t('aboutVersion')} ${ver}`;
}

// ---------------------------------------------------------------------------
// Initialize (parallelized settings + commands, single sync.get)
// ---------------------------------------------------------------------------
async function init() {
  const [rawSettings, commands] = await Promise.all([
    chrome.storage.sync.get(DEFAULT_SETTINGS),
    chrome.commands?.getAll ? chrome.commands.getAll().catch(() => null) : Promise.resolve(null)
  ]);
  const settings = sanitizeSettings(rawSettings);

  await I18n.init(settings.userLanguage);
  I18n.apply();
  applySelectI18n(optLang);
  if (optTheme) applySelectI18n(optTheme);
  if (optUiMode) applySelectI18n(optUiMode);
  document.title = I18n.t('settingsTitle');
  if (statsEstimationNote) {
    statsEstimationNote.textContent = I18n.t('statsEstimationNote', { mb: RAM_PER_TAB_MB });
  }
  loadVersion();
  renderShortcuts(commands);
  handleHash();

  applySettingsToForm(settings);
  await refreshHostPermissionUI();

  chrome.permissions?.onAdded?.addListener(() => {
    refreshHostPermissionUI().catch(() => {});
  });
  chrome.permissions?.onRemoved?.addListener(() => {
    refreshHostPermissionUI().catch(() => {});
  });

  // Wire up toggles
  makeToggle(optEnable, 'enabled');
  makeToggle(optNoAudio, 'noSuspendAudio');
  makeToggle(optNoPinned, 'noSuspendPinned');
  makeToggle(optNoForms, 'noSuspendForms');
  makeToggle(optNoGrouped, 'noSuspendGrouped');
  if (optNoOffline) makeToggle(optNoOffline, 'noSuspendOffline');
  if (optNoMedia) makeToggle(optNoMedia, 'noSuspendMedia');
  makeToggle(optSuspendMin, 'suspendOnMinimize');
  makeToggle(optShowBadge, 'showBadge');
  makeToggle(optMarkTitle, 'markSuspendedTitle');
  makeToggle(optLazy, 'lazyLoadStartup');
  makeToggle(optAggressive, 'aggressiveMode');

  // Configure shortcuts button
  document.getElementById('btn-configure-shortcuts')?.addEventListener('click', () => {
    chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
  });

  // Keep Statistics live while Options page is open on the #stats tab
  chrome.storage?.onChanged?.addListener((changes, area) => {
    if (area === 'sync') {
      if (changes.theme) {
        const nextTheme = SUPPORTED_THEMES.includes(changes.theme.newValue)
          ? changes.theme.newValue
          : 'auto';
        applyTheme(nextTheme);
        if (optTheme) optTheme.value = nextTheme;
      }
      if (changes.uiMode && optUiMode) {
        optUiMode.value = SUPPORTED_UI_MODES.includes(changes.uiMode.newValue)
          ? changes.uiMode.newValue
          : 'popup';
      }
      return;
    }
    if (area !== 'local') return;
    const statsSection = document.getElementById('stats');
    if (!statsSection || statsSection.classList.contains('hidden')) return;
    if (
      changes.totalSuspended ||
      changes.autoSuspendedTotal ||
      changes.manualSuspendedTotal ||
      changes.dailyStats ||
      changes.dailyHistory ||
      changes.peakSuspendedTabs
    ) {
      loadStats();
    }
  });
}

document.addEventListener('DOMContentLoaded', init);
