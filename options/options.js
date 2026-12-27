// =============================================================================
// RAM Saver — Options Page Script
// =============================================================================

const {
  DEFAULT_SETTINGS,
  RAM_PER_TAB_MB,
  MAX_WHITELIST_ITEMS,
  isValidDomain,
  normalizeDomain,
  isValidUrl,
  normalizeUrl,
  fitsSyncQuota,
  sanitizeSettings,
  calculateMemoryUsage,
  getLocalDateKey
} = globalThis.RamSaverUtils;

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
const optNoGrouped           = document.getElementById('opt-no-grouped');
const optNoOffline           = document.getElementById('opt-no-offline');
const optNoMedia             = document.getElementById('opt-no-media');
const optSuspendMin          = document.getElementById('opt-suspend-minimize');
const optShowBadge           = document.getElementById('opt-show-badge');
const optMarkTitle           = document.getElementById('opt-mark-title');
const optLang                = document.getElementById('opt-lang');
const optLazy                = document.getElementById('opt-lazy');
const optTabLimit            = document.getElementById('opt-tab-limit');
const optTabLimitCount       = document.getElementById('opt-tab-limit-count');
const tabLimitControl        = document.getElementById('tab-limit-control');
const optAggressive          = document.getElementById('opt-aggressive');
const optMemThreshold        = document.getElementById('opt-mem-threshold');
const optMemThresholdPct     = document.getElementById('opt-mem-threshold-pct');
const memThresholdControl    = document.getElementById('mem-threshold-control');
const advSysRamHint          = document.getElementById('adv-sys-ram-hint');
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
const statsEstimationNote    = document.getElementById('stats-estimation-note');
const btnResetStats          = document.getElementById('btn-reset-stats');
const brandVersion           = document.getElementById('brand-version');
const aboutVersion           = document.getElementById('about-version');
const shortcutSuspendCurrent = document.getElementById('shortcut-suspend-current');
const shortcutSuspendOthers  = document.getElementById('shortcut-suspend-others');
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

// ---------------------------------------------------------------------------
// Render: domain whitelist (DocumentFragment + Event Delegation)
// ---------------------------------------------------------------------------
function renderWhitelist(list) {
  if (!list?.length) {
    whitelistList.replaceChildren();
    whitelistEmpty.classList.remove('hidden');
    return;
  }
  whitelistEmpty.classList.add('hidden');

  const fragment = document.createDocumentFragment();
  for (let i = 0; i < list.length; i++) {
    const domain = list[i];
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
// Render: URL whitelist (DocumentFragment + Event Delegation)
// ---------------------------------------------------------------------------
function renderUrlWhitelist(urls) {
  if (!urls?.length) {
    whitelistUrlList.replaceChildren();
    whitelistUrlEmp.classList.remove('hidden');
    return;
  }
  whitelistUrlEmp.classList.add('hidden');

  const fragment = document.createDocumentFragment();
  for (let i = 0; i < urls.length; i++) {
    const url = urls[i];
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
}

// ---------------------------------------------------------------------------
// Add URL
// ---------------------------------------------------------------------------
btnAddUrl.addEventListener('click', addUrl);
urlInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') addUrl(); });

async function addUrl() {
  const raw = urlInput.value.trim();
  urlError.textContent = '';
  if (!raw) return;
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
}

// ---------------------------------------------------------------------------
// Simple toggle factory
// ---------------------------------------------------------------------------
function makeToggle(el, key) {
  el.addEventListener('change', async () => {
    await chrome.storage.sync.set({ [key]: el.checked });
    showToast(I18n.t('toastSaved'));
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

async function loadStats() {
  const today = getLocalDateKey();
  const [stored, discardedTabs, memInfo] = await Promise.all([
    chrome.storage.local.get([
      'totalSuspended',
      'autoSuspendedTotal',
      'manualSuspendedTotal',
      'dailyStats',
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
    peakSuspendedTabs: 0
  });
  loadStats();
  showToast(I18n.t('toastStatsReset'));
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
  document.title = I18n.t('settingsTitle');
  if (statsEstimationNote) {
    statsEstimationNote.textContent = I18n.t('statsEstimationNote', { mb: RAM_PER_TAB_MB });
  }
  loadVersion();
  renderShortcuts(commands);
  handleHash();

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

  // Timer slider
  const mins = settings.thresholdMinutes;
  optTimer.value = mins;
  updateSlider(mins);

  // Language
  const langOpt = optLang.querySelector(`option[value="${settings.userLanguage}"]`);
  if (langOpt) langOpt.selected = true;

  // Sub-control visibility
  updateTabLimitVisibility();
  updateMemThresholdVisibility();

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

  renderWhitelist(settings.whitelist);
  renderUrlWhitelist(settings.whitelistUrls);

  // Configure shortcuts button
  document.getElementById('btn-configure-shortcuts')?.addEventListener('click', () => {
    chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
  });

  // Keep Statistics live while Options page is open on the #stats tab
  chrome.storage?.onChanged?.addListener((changes, area) => {
    if (area !== 'local') return;
    const statsSection = document.getElementById('stats');
    if (!statsSection || statsSection.classList.contains('hidden')) return;
    if (
      changes.totalSuspended ||
      changes.autoSuspendedTotal ||
      changes.manualSuspendedTotal ||
      changes.dailyStats ||
      changes.peakSuspendedTabs
    ) {
      loadStats();
    }
  });
}

document.addEventListener('DOMContentLoaded', init);
